/**
 * Agent view of layered thumbnails (`Generation.doc`): a compact JSON summary of
 * each layer, and the validation of `update_layer` arguments into a layer patch.
 * Pure (no store, no DOM) so it can be unit-tested.
 */
import { FONT_CATALOG, findFont, type FontSpec } from '../lib/layers/fonts';
import type { BlendMode, Effects, GlowEffect, Layer, LayerDoc, ShadowEffect, StrokeEffect, TextLayer, TextLine } from '../lib/layers/types';

/** An error whose message is returned to the agent as-is. */
export class ToolError extends Error {}

type Args = Record<string, unknown>;

export const BLEND_MODES: BlendMode[] = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'luminosity',
];

const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;

// ─── Summary ─────────────────────────────────────────────

/** Average glyph advance as a fraction of the font size, per font category (rough). */
const ADVANCE: Record<FontSpec['category'], number> = {
  condensed: 0.45,
  heavy: 0.68,
  geometric: 0.66,
  neutral: 0.6,
  comic: 0.55,
  handwritten: 0.6,
};

/** Rough bounding box of a text layer in document units (ignores rotation). */
export function textBBox(layer: TextLayer): { x: number; y: number; width: number; height: number } | undefined {
  if (!layer.lines.length) return undefined;
  const advance = ADVANCE[findFont(layer.fontFamily)?.category ?? 'neutral'];
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const line of layer.lines) {
    const chars = [...line.text].length;
    const width = chars * line.fontSize * advance + Math.max(0, chars - 1) * line.letterSpacing;
    const start = line.anchor === 'middle' ? line.dx - width / 2 : line.anchor === 'end' ? line.dx - width : line.dx;
    left = Math.min(left, start);
    right = Math.max(right, start + width);
    top = Math.min(top, line.dy - line.fontSize * 0.8);
    bottom = Math.max(bottom, line.dy + line.fontSize * 0.2);
  }
  return {
    x: round(layer.x + left * layer.scaleX),
    y: round(layer.y + top * layer.scaleY),
    width: round((right - left) * layer.scaleX),
    height: round((bottom - top) * layer.scaleY),
  };
}

export function summarizeLayer(layer: Layer, index: number) {
  const base = {
    id: layer.id,
    index,
    name: layer.name,
    kind: layer.kind,
    role: layer.kind === 'image' ? layer.role : undefined,
    visible: layer.visible,
    locked: layer.locked,
    opacity: round(layer.opacity, 2),
    blend: layer.blend,
    x: round(layer.x),
    y: round(layer.y),
    scale: layer.scaleX === layer.scaleY ? round(layer.scaleX, 3) : undefined,
    scaleX: layer.scaleX === layer.scaleY ? undefined : round(layer.scaleX, 3),
    scaleY: layer.scaleX === layer.scaleY ? undefined : round(layer.scaleY, 3),
    rotation: layer.rotation ? round(layer.rotation) : undefined,
    effects: Object.keys(layer.effects).length ? layer.effects : undefined,
  };
  if (layer.kind === 'image') {
    return { ...base, width: round(layer.width * layer.scaleX), height: round(layer.height * layer.scaleY) };
  }
  return {
    ...base,
    lines: layer.lines.map((l) => ({ text: l.text, fontSize: round(l.fontSize), dx: round(l.dx), dy: round(l.dy), anchor: l.anchor })),
    font: layer.fontFamily,
    weight: layer.fontWeight,
    italic: layer.italic || undefined,
    uppercase: layer.uppercase || undefined,
    letterSpacing: layer.lines[0]?.letterSpacing || undefined,
    fill: typeof layer.fill === 'string' ? layer.fill : { from: layer.fill.gradient[0], to: layer.fill.gradient[1], angle: layer.fill.angle },
    bboxApprox: textBBox(layer),
  };
}

export function summarizeDoc(doc: LayerDoc) {
  return {
    width: doc.width,
    height: doc.height,
    order: 'bottom → top (index 0 is drawn first)',
    layers: doc.layers.map(summarizeLayer),
  };
}

// ─── update_layer ────────────────────────────────────────

function num(args: Args, key: string, min: number, max: number): number | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new ToolError(`"${key}" must be a number`);
  if (v < min || v > max) throw new ToolError(`"${key}" must be between ${min} and ${max}`);
  return v;
}
function bool(args: Args, key: string): boolean | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'boolean') throw new ToolError(`"${key}" must be a boolean`);
  return v;
}
function text(args: Args, key: string): string | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new ToolError(`"${key}" must be a string`);
  return v;
}
function record(args: Args, key: string): Args | null | undefined {
  const v = args[key];
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) throw new ToolError(`"${key}" must be an object or null`);
  return v as Args;
}

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
function color(args: Args, key: string, label = key): string | undefined {
  const v = text(args, key);
  if (v === undefined) return undefined;
  if (!HEX.test(v.trim())) throw new ToolError(`"${label}" must be a hex color like "#ffd400"`);
  return v.trim().toLowerCase();
}

const DEFAULT_SHADOW: ShadowEffect = { color: '#000000', opacity: 0.6, blur: 16, dx: 0, dy: 6 };
const DEFAULT_STROKE: StrokeEffect = { color: '#000000', width: 6 };
const DEFAULT_GLOW: GlowEffect = { color: '#ffffff', opacity: 0.8, blur: 24 };

/** Fields given in an effect object, merged over the layer's current effect (or a default). */
function effect<T extends object>(value: Args, current: T | undefined, fallback: T, fields: Record<string, [number, number] | 'color'>, name: string): T {
  const known = Object.keys(fields);
  const extra = Object.keys(value).filter((k) => !known.includes(k));
  if (extra.length) throw new ToolError(`Unknown ${name} field(s): ${extra.join(', ')} (allowed: ${known.join(', ')})`);
  const out = { ...(current ?? fallback) } as Record<string, unknown>;
  for (const [key, range] of Object.entries(fields)) {
    const v = range === 'color' ? color(value, key, `${name}.${key}`) : num(value, key, range[0], range[1]);
    if (v !== undefined) out[key] = v;
  }
  return out as T;
}

function snapWeight(spec: FontSpec, weight: number): number {
  return spec.weights.reduce((best, w) => (Math.abs(w - weight) < Math.abs(best - weight) ? w : best), spec.weights[0]);
}

/** New lines: existing lines keep their size/offset; extra ones copy the last line and stack below it. */
export function relines(lines: TextLine[], texts: string[]): TextLine[] {
  if (!lines.length) throw new ToolError('This text layer has no line to copy the style from.');
  const out: TextLine[] = texts.map((t, i) => (i < lines.length ? { ...lines[i], text: t } : { ...lines[lines.length - 1], text: t }));
  for (let i = lines.length; i < out.length; i++) {
    const prev = out[i - 1];
    const gap = lines.length > 1 ? lines[lines.length - 1].dy - lines[lines.length - 2].dy : prev.fontSize * 1.05;
    out[i] = { ...out[i], dy: prev.dy + (gap > 0 ? gap : prev.fontSize * 1.05) };
  }
  return out;
}

/** Resize lines; a line's gap to the one above scales with its new size so the stack stays tight. */
export function resize(lines: TextLine[], sizes: number[]): TextLine[] {
  if (sizes.length > lines.length) throw new ToolError(`"line_sizes" has ${sizes.length} values for ${lines.length} line(s).`);
  const out = lines.map((l) => ({ ...l }));
  for (let i = 0; i < out.length; i++) {
    const size = sizes[i] ?? lines[i].fontSize;
    out[i].fontSize = size;
    if (i > 0) {
      const gap = lines[i].dy - lines[i - 1].dy;
      out[i].dy = out[i - 1].dy + gap * (size / lines[i].fontSize);
    }
  }
  return out;
}

const COMMON_KEYS = ['name', 'visible', 'locked', 'opacity', 'blend', 'x', 'y', 'scale', 'rotation', 'shadow', 'stroke', 'glow'];
const TEXT_KEYS = ['lines', 'line_sizes', 'font', 'weight', 'fill', 'gradient', 'uppercase', 'italic', 'letter_spacing'];
/** Keys of update_layer that are not part of the patch. */
const CALL_KEYS = ['id', 'layer_id', 'previews'];

/** Validate update_layer arguments against a layer and turn them into a patch for `useEditor.updateLayer`. */
export function buildLayerPatch(layer: Layer, args: Args): Partial<Layer> {
  const unknown = Object.keys(args).filter((k) => ![...COMMON_KEYS, ...TEXT_KEYS, ...CALL_KEYS].includes(k));
  if (unknown.length) throw new ToolError(`Unknown field(s): ${unknown.join(', ')}`);
  if (layer.kind !== 'text') {
    const textOnly = TEXT_KEYS.filter((k) => args[k] !== undefined);
    if (textOnly.length) throw new ToolError(`${textOnly.join(', ')} only apply to text layers; "${layer.name}" is an image layer.`);
  }

  const patch: Record<string, unknown> = {};
  const name = text(args, 'name');
  if (name !== undefined) {
    if (!name.trim()) throw new ToolError('"name" cannot be empty');
    patch.name = name.trim();
  }
  for (const key of ['visible', 'locked'] as const) {
    const v = bool(args, key);
    if (v !== undefined) patch[key] = v;
  }
  const opacity = num(args, 'opacity', 0, 1);
  if (opacity !== undefined) patch.opacity = opacity;
  const blend = text(args, 'blend');
  if (blend !== undefined) {
    if (!BLEND_MODES.includes(blend as BlendMode)) throw new ToolError(`"blend" must be one of ${BLEND_MODES.join(', ')}`);
    patch.blend = blend;
  }
  const x = num(args, 'x', -10_000, 10_000);
  if (x !== undefined) patch.x = x;
  const y = num(args, 'y', -10_000, 10_000);
  if (y !== undefined) patch.y = y;
  const scale = num(args, 'scale', 0.05, 20);
  if (scale !== undefined) patch.scaleX = patch.scaleY = scale;
  const rotation = num(args, 'rotation', -360, 360);
  if (rotation !== undefined) patch.rotation = rotation;

  // Effects: an object sets (merged over the current values), null removes.
  const effects: Effects = { ...layer.effects };
  let effectsChanged = false;
  const shadow = record(args, 'shadow');
  if (shadow !== undefined) {
    effectsChanged = true;
    if (shadow === null) delete effects.shadow;
    else
      effects.shadow = effect(shadow, layer.effects.shadow, DEFAULT_SHADOW, { color: 'color', opacity: [0, 1], blur: [0, 200], dx: [-200, 200], dy: [-200, 200] }, 'shadow');
  }
  const stroke = record(args, 'stroke');
  if (stroke !== undefined) {
    effectsChanged = true;
    if (stroke === null) delete effects.stroke;
    else effects.stroke = effect(stroke, layer.effects.stroke, DEFAULT_STROKE, { color: 'color', width: [0, 100] }, 'stroke');
  }
  const glow = record(args, 'glow');
  if (glow !== undefined) {
    effectsChanged = true;
    if (glow === null) delete effects.glow;
    else effects.glow = effect(glow, layer.effects.glow, DEFAULT_GLOW, { color: 'color', opacity: [0, 1], blur: [0, 300] }, 'glow');
  }
  if (effectsChanged) patch.effects = effects;

  if (layer.kind === 'text') Object.assign(patch, textPatch(layer, args));
  if (!Object.keys(patch).length) throw new ToolError('Nothing to change: pass at least one field.');
  return patch as Partial<Layer>;
}

function textPatch(layer: TextLayer, args: Args): Partial<TextLayer> {
  const patch: Partial<TextLayer> = {};
  let lines = layer.lines;

  const texts = args.lines;
  if (texts !== undefined && texts !== null) {
    if (!Array.isArray(texts) || texts.some((t) => typeof t !== 'string')) throw new ToolError('"lines" must be an array of strings');
    const clean = (texts as string[]).map((t) => t.replace(/\s*\n\s*/g, ' '));
    if (!clean.length || clean.every((t) => !t.trim())) throw new ToolError('"lines" cannot be empty: hide the layer (visible: false) or remove_layer instead.');
    lines = relines(lines, clean);
  }
  const sizes = args.line_sizes;
  if (sizes !== undefined && sizes !== null) {
    if (!Array.isArray(sizes) || sizes.some((s) => typeof s !== 'number' || !Number.isFinite(s) || s < 4 || s > 1000)) {
      throw new ToolError('"line_sizes" must be an array of font sizes between 4 and 1000 (document units).');
    }
    lines = resize(lines, sizes as number[]);
  }
  const spacing = num(args, 'letter_spacing', -50, 200);
  if (spacing !== undefined) lines = lines.map((l) => ({ ...l, letterSpacing: spacing }));
  if (lines !== layer.lines) patch.lines = lines;

  const family = text(args, 'font');
  const weight = num(args, 'weight', 100, 1000);
  if (family !== undefined || weight !== undefined) {
    const spec = family !== undefined ? FONT_CATALOG.find((f) => f.family.toLowerCase() === family.trim().toLowerCase()) : findFont(layer.fontFamily);
    if (!spec) throw new ToolError(`Unknown font "${family}". Available: ${FONT_CATALOG.map((f) => `${f.family} (${f.weights.join('/')})`).join(', ')}.`);
    patch.fontFamily = spec.family;
    patch.fontWeight = snapWeight(spec, weight ?? layer.fontWeight);
  }

  if (args.fill !== undefined && args.gradient !== undefined && args.fill !== null && args.gradient !== null) {
    throw new ToolError('Pass either "fill" (solid color) or "gradient", not both.');
  }
  const fill = color(args, 'fill');
  if (fill !== undefined) patch.fill = fill;
  const gradient = record(args, 'gradient');
  if (gradient) {
    const from = color(gradient, 'from', 'gradient.from');
    const to = color(gradient, 'to', 'gradient.to');
    if (!from || !to) throw new ToolError('"gradient" needs "from" and "to" hex colors.');
    patch.fill = { gradient: [from, to], angle: num(gradient, 'angle', -360, 360) ?? 90 };
  }

  for (const [key, field] of [
    ['uppercase', 'uppercase'],
    ['italic', 'italic'],
  ] as const) {
    const v = bool(args, key);
    if (v !== undefined) patch[field] = v;
  }
  return patch;
}

/** Target index of reorder_layer, bottom → top. */
export function reorderIndex(doc: LayerDoc, layerId: string, position: unknown): number {
  const from = doc.layers.findIndex((l) => l.id === layerId);
  const last = doc.layers.length - 1;
  switch (position) {
    case 'front':
      return last;
    case 'back':
      return 0;
    case 'forward':
      return Math.min(last, from + 1);
    case 'backward':
      return Math.max(0, from - 1);
  }
  if (typeof position === 'number' && Number.isInteger(position)) return Math.max(0, Math.min(last, position));
  throw new ToolError('"position" must be "front", "back", "forward", "backward" or an index (0 = bottom).');
}
