import type { ImageLayer, LayerDoc } from './types';

/**
 * Decoded bitmaps for image layers, keyed by layer id. Decoding is cached per
 * Blob (layers are immutable snapshots, so the same Blob comes back after each
 * edit), and so is the derived "sticker outline" variant.
 */
export type LayerAssets = Map<string /* layer id */, CanvasImageSource>;

/** Geometry of a source as drawn by the nodes. */
export interface AssetInfo {
  /** Size of the original bitmap, in pixels. */
  width: number;
  height: number;
  /** Transparent margin (pixels of the original bitmap) added around it for the outline. */
  pad: number;
}

const decoded = new WeakMap<Blob, Promise<ImageBitmap>>();
const outlines = new WeakMap<Blob, Map<string, Promise<HTMLCanvasElement>>>();
const infos = new WeakMap<object, AssetInfo>();

/** Size and outline padding of an asset returned by `loadAssets`. */
export function assetInfo(source: CanvasImageSource): AssetInfo {
  const known = infos.get(source as object);
  if (known) return known;
  const s = source as { width?: number; height?: number; naturalWidth?: number; naturalHeight?: number };
  return { width: s.naturalWidth || s.width || 0, height: s.naturalHeight || s.height || 0, pad: 0 };
}

export function decodeBlob(blob: Blob): Promise<ImageBitmap> {
  let p = decoded.get(blob);
  if (!p) {
    p = createImageBitmap(blob).then((bmp) => {
      infos.set(bmp, { width: bmp.width, height: bmp.height, pad: 0 });
      return bmp;
    });
    p.catch(() => decoded.delete(blob));
    decoded.set(blob, p);
  }
  return p;
}

/** Outline radius in bitmap pixels for an outline of `width` document units. */
export function outlineRadiusPx(layer: Pick<ImageLayer, 'width' | 'height'>, bitmapWidth: number, bitmapHeight: number, width: number): number {
  const ppu = Math.max(bitmapWidth / Math.max(layer.width, 1e-6), bitmapHeight / Math.max(layer.height, 1e-6));
  return Math.max(0, width * ppu);
}

function outlineFor(layer: ImageLayer, bmp: ImageBitmap, color: string, width: number): Promise<HTMLCanvasElement> {
  const radius = outlineRadiusPx(layer, bmp.width, bmp.height, width);
  // Same bitmap + same pixel radius gives the same outline, whatever the layer size.
  const key = `${color}|${radius.toFixed(2)}`;
  let byKey = outlines.get(layer.blob);
  if (!byKey) outlines.set(layer.blob, (byKey = new Map()));
  let p = byKey.get(key);
  if (!p) {
    p = Promise.resolve().then(() => renderOutline(bmp, color, radius));
    byKey.set(key, p);
  }
  return p;
}

export async function loadAssets(doc: LayerDoc): Promise<LayerAssets> {
  const assets: LayerAssets = new Map();
  await Promise.all(
    doc.layers.map(async (layer) => {
      if (layer.kind !== 'image') return;
      try {
        const bmp = await decodeBlob(layer.blob);
        const stroke = layer.effects.stroke;
        assets.set(layer.id, stroke && stroke.width > 0 ? await outlineFor(layer, bmp, stroke.color, stroke.width) : bmp);
      } catch (err) {
        console.warn(`[layers] could not decode image layer ${layer.id}`, err);
      }
    }),
  );
  return assets;
}

// ---------------------------------------------------------------------------
// Sticker outline: an exact Euclidean dilation of the alpha mask, so thin parts
// (hair, fingers) get the same outline thickness as the rest, unlike the
// "draw the silhouette N times around a circle" trick.

/** Largest side the distance transform runs at; bigger bitmaps are outlined at a lower resolution and upscaled. */
const OUTLINE_MAX_SIDE = 2048;
const INF = 1e20;

/** 1-D squared distance transform (Felzenszwalb & Huttenlocher), in place over `f` with stride. */
function edt1d(f: Float32Array, offset: number, stride: number, n: number, d: Float64Array, v: Int32Array, z: Float64Array) {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    const fq = f[offset + q * stride] + q * q;
    let r = v[k];
    let s = (fq - (f[offset + r * stride] + r * r)) / (2 * q - 2 * r);
    // z[0] is -INF, so this stops at k = 0.
    while (s <= z[k]) {
      k--;
      r = v[k];
      s = (fq - (f[offset + r * stride] + r * r)) / (2 * q - 2 * r);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const r = v[k];
    d[q] = (q - r) * (q - r) + f[offset + r * stride];
  }
  for (let q = 0; q < n; q++) f[offset + q * stride] = d[q];
}

/** Squared Euclidean distance from each cell to the nearest `inside` cell. */
export function distanceTransform(inside: ArrayLike<number>, width: number, height: number): Float32Array {
  const f = new Float32Array(width * height);
  for (let i = 0; i < f.length; i++) f[i] = inside[i] ? 0 : INF;
  const n = Math.max(width, height);
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  for (let x = 0; x < width; x++) edt1d(f, x, width, height, d, v, z);
  for (let y = 0; y < height; y++) edt1d(f, y * width, 1, width, d, v, z);
  return f;
}

/** Coverage (0..1) of an outline of `radius` at squared distance `d2`, with a 1px antialiased edge. */
export function outlineCoverage(d2: number, radius: number): number {
  return Math.min(1, Math.max(0, radius + 0.5 - Math.sqrt(d2)));
}

function canvas(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(width));
  c.height = Math.max(1, Math.ceil(height));
  return c;
}

function parseColor(color: string): [number, number, number] {
  const ctx = canvas(1, 1).getContext('2d')!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

/** The bitmap over its outline, on a canvas padded by the outline radius (see `assetInfo`). */
function renderOutline(bmp: ImageBitmap, color: string, radius: number): HTMLCanvasElement {
  const pad = Math.ceil(radius) + 1;
  const out = canvas(bmp.width + 2 * pad, bmp.height + 2 * pad);
  const ctx = out.getContext('2d')!;
  infos.set(out, { width: bmp.width, height: bmp.height, pad });

  if (radius > 0) {
    const s = Math.min(1, OUTLINE_MAX_SIDE / Math.max(bmp.width + 2 * pad, bmp.height + 2 * pad));
    const w = Math.max(1, Math.round((bmp.width + 2 * pad) * s));
    const h = Math.max(1, Math.round((bmp.height + 2 * pad) * s));
    const work = canvas(w, h);
    const wctx = work.getContext('2d', { willReadFrequently: true })!;
    wctx.drawImage(bmp, pad * s, pad * s, bmp.width * s, bmp.height * s);
    const img = wctx.getImageData(0, 0, w, h);
    const px = img.data;
    const inside = new Uint8Array(w * h);
    for (let i = 0; i < inside.length; i++) inside[i] = px[i * 4 + 3] >= 128 ? 1 : 0;
    const dist = distanceTransform(inside, w, h);
    const [r, g, b] = parseColor(color);
    const rs = radius * s;
    for (let i = 0; i < inside.length; i++) {
      px[i * 4] = r;
      px[i * 4 + 1] = g;
      px[i * 4 + 2] = b;
      px[i * 4 + 3] = Math.round(outlineCoverage(dist[i], rs) * 255);
    }
    wctx.putImageData(img, 0, 0);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(work, 0, 0, out.width, out.height);
  }
  ctx.drawImage(bmp, pad, pad);
  return out;
}
