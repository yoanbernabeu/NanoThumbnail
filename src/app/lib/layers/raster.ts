/**
 * Canvas-dependent helpers for the SVG import (browser only, except
 * `dataUrlToBlob`). Kept apart from `svg-import.ts` so the structural parser
 * stays pure and the import can be tested with these stubbed.
 */

/** Decode a `data:` URI (base64 or percent-encoded) into a Blob. */
export function dataUrlToBlob(url: string): Blob {
  if (!url.startsWith('data:')) throw new Error('Not a data URI');
  const comma = url.indexOf(',');
  if (comma < 0) throw new Error('Malformed data URI');
  const meta = url.slice(5, comma);
  const parts = meta.split(';');
  const type = parts[0] || 'text/plain';
  const payload = url.slice(comma + 1);
  if (parts.includes('base64')) {
    // Whitespace may survive from pretty-printed SVG; atob rejects it.
    const bin = atob(/\s/.test(payload.slice(0, 200)) ? payload.replace(/\s+/g, '') : payload);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type });
  }
  return new Blob([decodeURIComponent(payload)], { type });
}

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;
type AnyContext = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

function makeCanvas(width: number, height: number): { canvas: AnyCanvas; ctx: AnyContext } {
  const canvas: AnyCanvas =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(width, height)
      : Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as AnyContext | null;
  if (!ctx) throw new Error('Canvas 2D unavailable');
  return { canvas, ctx };
}

async function canvasToPng(canvas: AnyCanvas): Promise<Blob> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type: 'image/png' });
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Canvas export failed'))), 'image/png'),
  );
}

export interface TrimResult {
  /** Cropped PNG (empty Blob when the image is fully transparent, sw = sh = 0). */
  blob: Blob;
  /** Crop rectangle in source pixels. */
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  naturalWidth: number;
  naturalHeight: number;
}

/** Pixels at or below this alpha are treated as empty (anti-aliasing / matting noise). */
const ALPHA_THRESHOLD = 8;

/**
 * Crop an image to the bounding box of its visible pixels. Model subjects come
 * as full-canvas transparent PNGs; trimming gives the editor a tight selection
 * box. Returns null when there is nothing to crop (already tight).
 */
export async function trimTransparent(blob: Blob): Promise<TrimResult | null> {
  const bitmap = await createImageBitmap(blob);
  try {
    const { width: w, height: h } = bitmap;
    const { ctx } = makeCanvas(w, h);
    ctx.drawImage(bitmap, 0, 0);
    const data = ctx.getImageData(0, 0, w, h).data;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      const row = y * w * 4;
      for (let x = 0; x < w; x++) {
        if (data[row + x * 4 + 3] > ALPHA_THRESHOLD) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          maxY = y;
        }
      }
    }
    const base = { naturalWidth: w, naturalHeight: h };
    if (maxX < 0) return { blob: new Blob([], { type: 'image/png' }), sx: 0, sy: 0, sw: 0, sh: 0, ...base };
    const sw = maxX - minX + 1;
    const sh = maxY - minY + 1;
    if (sw === w && sh === h) return null;
    const out = makeCanvas(sw, sh);
    out.ctx.drawImage(bitmap, minX, minY, sw, sh, 0, 0, sw, sh);
    return { blob: await canvasToPng(out.canvas), sx: minX, sy: minY, sw, sh, ...base };
  } finally {
    bitmap.close();
  }
}

/** Render standalone SVG markup to a PNG of `width × height × pixelRatio` pixels. */
export async function rasterizeSvg(markup: string, width: number, height: number, pixelRatio = 2): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('SVG rasterization failed'));
      img.src = url;
    });
    const cw = Math.max(1, Math.round(width * pixelRatio));
    const ch = Math.max(1, Math.round(height * pixelRatio));
    const { canvas, ctx } = makeCanvas(cw, ch);
    ctx.drawImage(img, 0, 0, cw, ch);
    return await canvasToPng(canvas);
  } finally {
    URL.revokeObjectURL(url);
  }
}
