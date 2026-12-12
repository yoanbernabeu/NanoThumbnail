import Konva from 'konva';
import { assetInfo, loadAssets, type LayerAssets } from './assets';
import { ensureFonts, fontsOf } from './font-loader';
import { buildDocLayer, pickPixelRatio, type RatioSource } from './konva-nodes';
import type { LayerDoc } from './types';

/**
 * Flattens a LayerDoc with the very nodes the editor shows (konva-nodes.ts),
 * on an offscreen stage. Lazy-load this module: it pulls Konva in.
 */

export function defaultPixelRatio(doc: LayerDoc, assets?: LayerAssets): number {
  // Without decoded assets the native sizes are unknown: plain document size.
  if (!assets) return 1;
  const sources: RatioSource[] = [];
  for (const layer of doc.layers) {
    if (layer.kind !== 'image' || !layer.visible) continue;
    const source = assets.get(layer.id);
    if (!source) continue;
    const info = assetInfo(source);
    sources.push({
      nativeWidth: info.width,
      nativeHeight: info.height,
      displayWidth: layer.width * Math.abs(layer.scaleX),
      displayHeight: layer.height * Math.abs(layer.scaleY),
    });
  }
  return pickPixelRatio(sources);
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Canvas export failed'))), mimeType, quality);
  });
}

export async function renderDoc(
  doc: LayerDoc,
  opts: { pixelRatio?: number; mimeType?: 'image/png' | 'image/jpeg'; quality?: number } = {},
): Promise<{ blob: Blob; width: number; height: number }> {
  // Fonts first: text nodes measure themselves when they are built.
  await ensureFonts(fontsOf(doc));
  const assets = await loadAssets(doc);
  const pixelRatio = opts.pixelRatio ?? defaultPixelRatio(doc, assets);
  const mimeType = opts.mimeType ?? 'image/png';

  const container = document.createElement('div');
  const stage = new Konva.Stage({ container, width: doc.width, height: doc.height, listening: false });
  try {
    if (mimeType === 'image/jpeg') {
      // JPEG has no alpha: give transparent areas white instead of black.
      const bg = new Konva.Layer({ listening: false });
      bg.add(new Konva.Rect({ width: doc.width, height: doc.height, fill: '#fff' }));
      stage.add(bg);
    }
    const layer = buildDocLayer(doc, assets);
    layer.listening(false);
    stage.add(layer);
    const canvas = stage.toCanvas({ pixelRatio });
    try {
      const blob = await canvasToBlob(canvas, mimeType, opts.quality);
      return { blob, width: canvas.width, height: canvas.height };
    } finally {
      Konva.Util.releaseCanvas(canvas);
    }
  } finally {
    stage.destroy();
  }
}
