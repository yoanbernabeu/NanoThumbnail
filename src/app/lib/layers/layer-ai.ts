/**
 * AI per layer (Nano Banana 3 on the Gemini API): edit one image layer, swap the
 * background plate, add a new element, upscale a layer, or edit the whole
 * thumbnail and get layers back.
 *
 * Every function takes a LayerDoc and returns a NEW one: the untouched layers
 * keep their object identity, so the editor's caches and undo stay cheap.
 *
 * Model outputs never come back at exact pixel sizes (16:9 at 2K is ≈ 2752×1536),
 * so everything is mapped by ratios, never by assumed dimensions. The pure
 * helpers at the top are unit-tested; the rest needs a browser (canvas, Konva).
 */

import { blobToDataUrl, highlightRegion, prepareReference } from '../images';
import { buildBackgroundPrompt, buildElementPrompt, buildLayerEditPrompt, buildLayeredEditPrompt, buildLayerRegionEditPrompt, type ImageRole as PromptImageRole } from '../prompt';
import { generateImage, generateLayered, upscaleImage } from '../providers';
import type { AspectRatio, GenerationParams, SafetyLevel } from '../types';
import { DEFAULT_LAYER_BASE, type Effects, type ImageLayer, type Layer, type LayerDoc } from './types';

export interface LayerAiContext {
  apiKey: string; // Gemini key
  signal?: AbortSignal;
  onProgress?: (elapsedMs: number) => void;
  /** Flattened current thumbnail (gen.blob), used as visual context. */
  composite: Blob;
  /** Persona photos to keep faces consistent, already in order with their roles. */
  people?: Array<{ blob: Blob; role: PromptImageRole }>;
  safety?: SafetyLevel;
}

// ─── Pure helpers ────────────────────────────────────────

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const ASPECTS: Array<[AspectRatio, number]> = [
  ['16:9', 16 / 9],
  ['9:16', 9 / 16],
  ['4:3', 4 / 3],
  ['1:1', 1],
  ['21:9', 21 / 9],
];

/** Supported aspect ratio closest to width/height (compared in log space, so 2:1 and 1:2 are symmetric). */
export function closestAspectRatio(width: number, height: number): AspectRatio {
  const target = Math.log(width / height);
  let best = ASPECTS[0];
  for (const a of ASPECTS) if (Math.abs(Math.log(a[1]) - target) < Math.abs(Math.log(best[1]) - target)) best = a;
  return best[0];
}

/** Relative difference between two aspect ratios (0 = identical). */
export function aspectMismatch(w1: number, h1: number, w2: number, h2: number): number {
  return Math.abs((w1 / h1) / (w2 / h2) - 1);
}

/** Beyond this the model framed the canvas differently from ours: mapping back would misplace the layer. */
export const MAX_ASPECT_MISMATCH = 0.05;

/**
 * Map a crop box in output pixels to document units. The model fills the whole
 * requested frame, so each axis maps on its own (the output aspect is only ≈ ours).
 */
export function mapBoxToDoc(
  box: { sx: number; sy: number; sw: number; sh: number },
  output: { width: number; height: number },
  doc: { width: number; height: number },
): Box {
  if (aspectMismatch(output.width, output.height, doc.width, doc.height) > MAX_ASPECT_MISMATCH) {
    throw new Error(`The model returned an unexpected framing (${output.width}×${output.height}).`);
  }
  const kx = doc.width / output.width;
  const ky = doc.height / output.height;
  return { x: box.sx * kx, y: box.sy * ky, width: box.sw * kx, height: box.sh * ky };
}

/** Centred crop of a `width × height` image to `aspect` (cover): the largest rectangle of that aspect. */
export function coverCrop(width: number, height: number, aspect: number): { sx: number; sy: number; sw: number; sh: number } {
  if (width / height > aspect) {
    const sw = Math.round(height * aspect);
    return { sx: Math.round((width - sw) / 2), sy: 0, sw, sh: height };
  }
  const sh = Math.round(width / aspect);
  return { sx: 0, sy: Math.round((height - sh) / 2), sw: width, sh };
}

/** Axis-aligned box of an image layer as displayed (rotation ignored: a placement heuristic only). */
export function layerBox(layer: Pick<ImageLayer, 'x' | 'y' | 'width' | 'height' | 'scaleX' | 'scaleY'>): Box {
  const w = layer.width * layer.scaleX;
  const h = layer.height * layer.scaleY;
  return { x: Math.min(layer.x, layer.x + w), y: Math.min(layer.y, layer.y + h), width: Math.abs(w), height: Math.abs(h) };
}

function overlap(a: Box, b: Box): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Third (left or right) the visible subjects cover least. Ties go right, where thumbnails usually have room. */
export function pickFreeThird(doc: Pick<LayerDoc, 'width' | 'height' | 'layers'>): 'left' | 'right' {
  const third = doc.width / 3;
  const left: Box = { x: 0, y: 0, width: third, height: doc.height };
  const right: Box = { x: doc.width - third, y: 0, width: third, height: doc.height };
  let l = 0;
  let r = 0;
  for (const layer of doc.layers) {
    if (layer.kind !== 'image' || layer.role !== 'subject' || !layer.visible) continue;
    const box = layerBox(layer);
    l += overlap(box, left);
    r += overlap(box, right);
  }
  return l < r ? 'left' : 'right';
}

/**
 * Where a new element goes: ≈ 38% of the doc height (keeping its ratio, width
 * capped at 45% of the doc), centred vertically, centred in the free third.
 */
export function placeElement(doc: Pick<LayerDoc, 'width' | 'height' | 'layers'>, naturalWidth: number, naturalHeight: number): Box {
  const ratio = naturalWidth / naturalHeight;
  let height = doc.height * 0.38;
  let width = height * ratio;
  const maxWidth = doc.width * 0.45;
  if (width > maxWidth) {
    width = maxWidth;
    height = width / ratio;
  }
  const third = pickFreeThird(doc);
  const cx = third === 'left' ? doc.width / 6 : (doc.width * 5) / 6;
  const x = Math.min(Math.max(cx - width / 2, 0), doc.width - width);
  return { x, y: (doc.height - height) / 2, width, height };
}

/** Index to insert a new image layer at: just above the top-most image layer (so below the titles). */
export function elementInsertIndex(layers: Layer[]): number {
  for (let i = layers.length - 1; i >= 0; i--) if (layers[i].kind === 'image') return i + 1;
  return 0;
}

/** "a big red arrow pointing left" → "A big red". */
export function nameFromDescription(description: string, maxWords = 3): string {
  const words = description
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(Boolean)
    .slice(0, maxWords);
  const name = words.join(' ').slice(0, 40);
  return name ? name[0].toUpperCase() + name.slice(1) : 'Element';
}

export const ELEMENT_EFFECTS: Effects = { shadow: { color: '#000000', opacity: 0.45, blur: 30, dx: 0, dy: 12 } };

/** Replace one layer by id, every other layer kept by reference. */
export function replaceLayer(doc: LayerDoc, id: string, next: Layer): LayerDoc {
  return { ...doc, layers: doc.layers.map((l) => (l.id === id ? next : l)) };
}

/** Clean copy of the layer for an isolated render: no effects, fully opaque, normal blend, visible. */
export function isolatedDoc(doc: LayerDoc, layer: ImageLayer): LayerDoc {
  return { ...doc, layers: [{ ...layer, effects: {}, opacity: 1, blend: 'normal', visible: true }] };
}

function findImageLayer(doc: LayerDoc, layerId: string): ImageLayer {
  const layer = doc.layers.find((l) => l.id === layerId);
  if (!layer) throw new Error('Layer not found.');
  if (layer.kind !== 'image') throw new Error('This action only works on image layers, not text.');
  return layer;
}

// ─── Canvas helpers (browser) ────────────────────────────

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;
type AnyContext = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

function makeCanvas(width: number, height: number): [AnyCanvas, AnyContext] {
  const c: AnyCanvas =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(width, height)
      : Object.assign(document.createElement('canvas'), { width, height });
  const ctx = c.getContext('2d', { willReadFrequently: true }) as AnyContext | null;
  if (!ctx) throw new Error('Canvas 2D unavailable');
  return [c, ctx];
}

function encode(c: AnyCanvas, type: 'image/png' | 'image/jpeg', quality?: number): Promise<Blob> {
  if ('convertToBlob' in c) return c.convertToBlob({ type, quality });
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('Canvas export failed'))), type, quality));
}

async function sizeOf(blob: Blob): Promise<{ width: number; height: number }> {
  const bmp = await createImageBitmap(blob);
  const size = { width: bmp.width, height: bmp.height };
  bmp.close();
  return size;
}

/**
 * A cut-out must have transparent surroundings. If the four corners are opaque the
 * model ignored the transparent background and returned a whole picture.
 */
async function assertCutout(blob: Blob): Promise<void> {
  const bmp = await createImageBitmap(blob);
  try {
    const [, ctx] = makeCanvas(bmp.width, bmp.height);
    ctx.drawImage(bmp, 0, 0);
    const corners = [
      [0, 0],
      [bmp.width - 1, 0],
      [0, bmp.height - 1],
      [bmp.width - 1, bmp.height - 1],
    ];
    if (corners.every(([x, y]) => ctx.getImageData(x, y, 1, 1).data[3] > 250)) {
      throw new Error('The model returned a full picture instead of a cut-out. Try again.');
    }
  } finally {
    bmp.close();
  }
}

/**
 * Masked layer edit: original × (1 − m) + edited × m with a feathered mask, in
 * premultiplied space ('lighter' adds them). Unlike `mergeWithMask` (which paints
 * the edit OVER the original) this lets an edit erase pixels of a cut-out.
 */
async function mergeCutout(original: Blob, edited: Blob, mask: HTMLCanvasElement, feather = 12): Promise<Blob> {
  const [orig, edit] = await Promise.all([createImageBitmap(original), createImageBitmap(edited)]);
  try {
    const { width, height } = orig;
    const [c, ctx] = makeCanvas(width, height);
    ctx.drawImage(orig, 0, 0);
    ctx.globalCompositeOperation = 'destination-out';
    ctx.filter = `blur(${feather}px)`;
    ctx.drawImage(mask, 0, 0, width, height);
    ctx.filter = 'none';

    const [layer, lctx] = makeCanvas(width, height);
    lctx.drawImage(edit, 0, 0, width, height);
    lctx.globalCompositeOperation = 'destination-in';
    lctx.filter = `blur(${feather}px)`;
    lctx.drawImage(mask, 0, 0, width, height);
    lctx.filter = 'none';

    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(layer, 0, 0);
    return encode(c, 'image/png');
  } finally {
    orig.close();
    edit.close();
  }
}

/** Cover-crop a background to the doc aspect, re-encoded as JPEG (opaque plates don't need PNG). */
async function cropToAspect(blob: Blob, aspect: number): Promise<Blob> {
  const bmp = await createImageBitmap(blob);
  try {
    const { sx, sy, sw, sh } = coverCrop(bmp.width, bmp.height, aspect);
    const [c, ctx] = makeCanvas(sw, sh);
    ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
    return encode(c, 'image/jpeg', 0.92);
  } finally {
    bmp.close();
  }
}

/** Trim a full-canvas cut-out and map it to doc units. */
async function cutoutToBox(blob: Blob, output: { width: number; height: number }, doc: LayerDoc): Promise<{ blob: Blob; box: Box }> {
  const { trimTransparent } = await import('./raster');
  const trim = await trimTransparent(blob);
  if (trim && trim.sw === 0) throw new Error('The model returned an empty image. Try again or rephrase.');
  const crop = trim ?? { sx: 0, sy: 0, sw: output.width, sh: output.height };
  return { blob: trim?.blob ?? blob, box: mapBoxToDoc(crop, output, doc) };
}

// ─── Requests ────────────────────────────────────────────

function nb3Params(aspectRatio: AspectRatio, safety: SafetyLevel = 'block_only_high'): GenerationParams {
  return { provider: 'gemini', model: 'nano-banana-3', aspectRatio, resolution: '2K', format: 'png', safety };
}

/** The flattened thumbnail as context. */
const contextImage = (blob: Blob) => prepareReference(blob);
/** Layers keep more detail (and their alpha: WebP keeps transparency). */
const layerImage = (blob: Blob) => prepareReference(blob, 2048, 2_500_000);

async function peopleImages(ctx: LayerAiContext): Promise<{ images: string[]; roles: PromptImageRole[] }> {
  const people = ctx.people ?? [];
  return { images: await Promise.all(people.map((p) => prepareReference(p.blob))), roles: people.map((p) => p.role) };
}

async function renderIsolated(doc: LayerDoc, layer: ImageLayer, mimeType: 'image/png' | 'image/jpeg' = 'image/png') {
  const { renderDoc } = await import('./render');
  return renderDoc(isolatedDoc(doc, layer), { pixelRatio: 2, mimeType, quality: 0.92 });
}

// ─── Public API ──────────────────────────────────────────

/**
 * Edit one image layer (subject or element) with an instruction. The layer is
 * rendered alone on a transparent canvas of the doc size, edited by the model at
 * the same framing, then trimmed back into a layer. Its transform is baked into
 * the render, so the result has scale 1 and rotation 0.
 */
export async function editLayer(
  doc: LayerDoc,
  layerId: string,
  instruction: string,
  ctx: LayerAiContext,
  opts: { mask?: HTMLCanvasElement } = {},
): Promise<LayerDoc> {
  const layer = findImageLayer(doc, layerId);
  if (layer.role === 'background') return regenerateBackground(doc, instruction, ctx);
  if (!instruction.trim()) throw new Error('Describe the change to make.');

  const isolated = await renderIsolated(doc, layer);
  const people = await peopleImages(ctx);
  const params = nb3Params(closestAspectRatio(doc.width, doc.height), ctx.safety);
  const common = { params, background: 'transparent' as const, apiKey: ctx.apiKey, signal: ctx.signal, onProgress: ctx.onProgress };

  let result: Blob;
  let output: { width: number; height: number };
  if (opts.mask) {
    const marked = await highlightRegion(ctx.composite, opts.mask);
    const edited = await generateImage({
      ...common,
      prompt: buildLayerRegionEditPrompt(layer.name, instruction, people.roles),
      images: [await contextImage(marked), await layerImage(isolated.blob), ...people.images],
    });
    const size = await sizeOf(edited);
    if (aspectMismatch(size.width, size.height, doc.width, doc.height) > MAX_ASPECT_MISMATCH) {
      throw new Error(`The model returned an unexpected framing (${size.width}×${size.height}).`);
    }
    // Outside the painted area the original pixels win, so the layer can't drift.
    result = await mergeCutout(isolated.blob, edited, opts.mask);
    output = { width: isolated.width, height: isolated.height };
  } else {
    result = await generateImage({
      ...common,
      prompt: buildLayerEditPrompt(layer.name, instruction, people.roles),
      images: [await contextImage(ctx.composite), await layerImage(isolated.blob), ...people.images],
    });
    await assertCutout(result);
    output = await sizeOf(result);
  }

  const { blob, box } = await cutoutToBox(result, output, doc);
  const next: ImageLayer = { ...layer, blob, ...box, scaleX: 1, scaleY: 1, rotation: 0 };
  return replaceLayer(doc, layer.id, next);
}

/**
 * New background plate behind the same subjects. Without a background layer,
 * one is added at the bottom.
 */
export async function regenerateBackground(doc: LayerDoc, instruction: string, ctx: LayerAiContext): Promise<LayerDoc> {
  const background = doc.layers.find((l): l is ImageLayer => l.kind === 'image' && l.role === 'background');
  const foreground = doc.layers.filter((l) => l.kind === 'image' && l.role !== 'background' && l.visible).map((l) => l.name);

  const images = [await contextImage(ctx.composite)];
  if (background) images.push(await layerImage((await renderIsolated(doc, background, 'image/jpeg')).blob));
  const generated = await generateImage({
    prompt: buildBackgroundPrompt(instruction, foreground, !!background),
    images,
    params: nb3Params(closestAspectRatio(doc.width, doc.height), ctx.safety),
    apiKey: ctx.apiKey,
    signal: ctx.signal,
    onProgress: ctx.onProgress,
  });
  const blob = await cropToAspect(generated, doc.width / doc.height);
  const plate = { x: 0, y: 0, width: doc.width, height: doc.height, scaleX: 1, scaleY: 1, rotation: 0 };

  if (background) return replaceLayer(doc, background.id, { ...background, blob, ...plate });
  const layer: ImageLayer = { ...DEFAULT_LAYER_BASE, id: crypto.randomUUID(), name: 'Background', kind: 'image', role: 'background', blob, ...plate };
  return { ...doc, layers: [layer, ...doc.layers] };
}

/** Generate a new isolated element in the thumbnail's style and place it in the free third. */
export async function addElement(doc: LayerDoc, description: string, ctx: LayerAiContext): Promise<{ doc: LayerDoc; layerId: string }> {
  if (!description.trim()) throw new Error('Describe the element to add.');
  const generated = await generateImage({
    prompt: buildElementPrompt(description),
    images: [await contextImage(ctx.composite)],
    params: nb3Params('1:1', ctx.safety),
    background: 'transparent',
    apiKey: ctx.apiKey,
    signal: ctx.signal,
    onProgress: ctx.onProgress,
  });
  await assertCutout(generated);

  const { trimTransparent } = await import('./raster');
  const trim = await trimTransparent(generated);
  if (trim && trim.sw === 0) throw new Error('The model returned an empty image. Try again or rephrase.');
  const blob = trim?.blob ?? generated;
  const natural = trim ? { width: trim.sw, height: trim.sh } : await sizeOf(generated);

  const layer: ImageLayer = {
    ...DEFAULT_LAYER_BASE,
    id: crypto.randomUUID(),
    name: nameFromDescription(description),
    kind: 'image',
    role: 'element',
    blob,
    ...placeElement(doc, natural.width, natural.height),
    effects: ELEMENT_EFFECTS,
  };
  const at = elementInsertIndex(doc.layers);
  return { doc: { ...doc, layers: [...doc.layers.slice(0, at), layer, ...doc.layers.slice(at)] }, layerId: layer.id };
}

/** Sharper bitmap for one image layer; its display size doesn't change. */
export async function upscaleLayer(doc: LayerDoc, layerId: string, ctx: Omit<LayerAiContext, 'composite' | 'people'>): Promise<LayerDoc> {
  const layer = findImageLayer(doc, layerId);
  const blob = await upscaleImage({
    image: await blobToDataUrl(layer.blob),
    size: '4K',
    apiKey: ctx.apiKey,
    signal: ctx.signal,
    onProgress: ctx.onProgress,
  });
  if (!blob.size) throw new Error('The upscale returned an empty image.');
  return replaceLayer(doc, layer.id, { ...layer, blob });
}

/** Whole-thumbnail edit that keeps layers: SVG_LAYERING on the composite + instruction, then svgToDoc. */
export async function editLayered(doc: LayerDoc, instruction: string, ctx: LayerAiContext): Promise<LayerDoc> {
  if (!instruction.trim()) throw new Error('Describe the change to make.');
  const people = await peopleImages(ctx);
  const { svg, preview } = await generateLayered({
    prompt: buildLayeredEditPrompt(instruction, people.roles),
    images: [await layerImage(ctx.composite), ...people.images],
    params: nb3Params(closestAspectRatio(doc.width, doc.height), ctx.safety),
    apiKey: ctx.apiKey,
    signal: ctx.signal,
    onProgress: ctx.onProgress,
  });
  const { svgToDoc } = await import('./svg-import');
  return svgToDoc(svg, { fallback: preview });
}
