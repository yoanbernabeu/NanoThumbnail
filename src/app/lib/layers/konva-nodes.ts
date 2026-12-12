import Konva from 'konva';
import type { Context } from 'konva/lib/Context';
import { assetInfo, type LayerAssets } from './assets';
import { cssFont } from './fonts';
import type { BlendMode, ImageLayer, Layer, LayerDoc, ShadowEffect, GlowEffect, TextAnchor, TextLayer } from './types';

/**
 * Konva nodes for a LayerDoc. The same nodes are drawn by the editor stage and,
 * offscreen, by the exporter (render.ts), so what the editor shows is what gets
 * exported. Konva is only imported from lib/layers/{konva-nodes,render}.ts,
 * which callers lazy-load.
 *
 * Each layer is a Konva.Group (id = layer.id, name 'layer') carrying the
 * transform, opacity and blend; its children are an optional 'glow' node and
 * the 'content' node.
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested)

/**
 * Linear gradient endpoints for `angle` (degrees, 0 = left→right, 90 =
 * top→bottom) over `bounds`. Like CSS, the gradient line goes through the
 * center and is long enough for the corners to get the first and last stop.
 */
export function gradientPoints(angle: number, bounds: Rect): { start: { x: number; y: number }; end: { x: number; y: number } } {
  const a = (angle * Math.PI) / 180;
  const dx = Math.cos(a);
  const dy = Math.sin(a);
  const half = (Math.abs(bounds.width * dx) + Math.abs(bounds.height * dy)) / 2;
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  return {
    start: { x: cx - dx * half, y: cy - dy * half },
    end: { x: cx + dx * half, y: cy + dy * half },
  };
}

/** How far left of the anchor point a line of `advance` width starts. */
export function anchorOffset(advance: number, anchor: TextAnchor): number {
  return anchor === 'middle' ? advance / 2 : anchor === 'end' ? advance : 0;
}

/**
 * Visual advance of a line: canvas `letterSpacing` also adds the spacing after
 * the last glyph, which would push middle/end-anchored lines off their anchor.
 */
export function visualAdvance(measuredWidth: number, text: string, letterSpacing: number, spacingApplied: boolean): number {
  return spacingApplied && text.length > 0 ? measuredWidth - letterSpacing : measuredWidth;
}

export function unionRects(rects: Rect[]): Rect {
  if (!rects.length) return { x: 0, y: 0, width: 0, height: 0 };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.width);
    y1 = Math.max(y1, r.y + r.height);
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function blendToComposite(blend: BlendMode): GlobalCompositeOperation {
  return blend === 'normal' ? 'source-over' : blend;
}

export interface RatioSource {
  /** Native bitmap size in pixels. */
  nativeWidth: number;
  nativeHeight: number;
  /** Displayed size in document units (scale included). */
  displayWidth: number;
  displayHeight: number;
}

/**
 * Export pixel ratio: enough for the largest displayed image to be rendered at
 * its native resolution (no point going further), clamped to 1..3.
 */
export function pickPixelRatio(sources: RatioSource[], min = 1, max = 3): number {
  let best: RatioSource | undefined;
  for (const s of sources) {
    if (!(s.displayWidth > 0 && s.displayHeight > 0 && s.nativeWidth > 0 && s.nativeHeight > 0)) continue;
    if (!best || s.displayWidth * s.displayHeight > best.displayWidth * best.displayHeight) best = s;
  }
  if (!best) return min;
  const ratio = Math.max(best.nativeWidth / best.displayWidth, best.nativeHeight / best.displayHeight);
  // Rounded so that 2560 px shown at 1280 units gives exactly 2.
  return Math.min(max, Math.max(min, Math.round(ratio * 100) / 100));
}

/** Displayed text of a line. */
export function lineText(text: string, uppercase: boolean): string {
  return uppercase ? text.toUpperCase() : text;
}

// ---------------------------------------------------------------------------
// Text

type TextSpec = Pick<TextLayer, 'lines' | 'fontFamily' | 'fontWeight' | 'italic' | 'uppercase' | 'fill'>;

interface LineLayout {
  text: string;
  font: string;
  letterSpacing: number;
  /** Left end of the alphabetic baseline. */
  x: number;
  y: number;
  ink: Rect;
}

let measureCtx: CanvasRenderingContext2D | null = null;
function getMeasureContext(): CanvasRenderingContext2D {
  return (measureCtx ??= Konva.Util.createCanvasElement().getContext('2d')!);
}

/**
 * Multi-line text drawn like the SVG it comes from: each line sits on its own
 * alphabetic baseline point with its own size, spacing and anchor. All strokes
 * are painted before all fills (paint-order: stroke), so a line's outline never
 * covers the line above it.
 */
export class TextLines extends Konva.Shape {
  private spec: TextSpec = { lines: [], fontFamily: 'sans-serif', fontWeight: 400, italic: false, uppercase: false, fill: '#000' };
  private layout: LineLayout[] = [];
  private bounds: Rect = { x: 0, y: 0, width: 0, height: 0 };
  private layoutVersion = 0;

  setSpec(spec: TextSpec): this {
    this.spec = {
      lines: spec.lines.map((l) => ({ ...l })),
      fontFamily: spec.fontFamily,
      fontWeight: spec.fontWeight,
      italic: spec.italic,
      uppercase: spec.uppercase,
      fill: typeof spec.fill === 'string' ? spec.fill : { gradient: [...spec.fill.gradient] as [string, string], angle: spec.fill.angle },
    };
    this.relayout();
    return this;
  }

  /** Re-measure (call after fonts finish loading). */
  relayout(): void {
    const ctx = getMeasureContext();
    const { spec } = this;
    const spacingSupported = 'letterSpacing' in ctx;
    ctx.save();
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    this.layout = [];
    for (const line of spec.lines) {
      const text = lineText(line.text, spec.uppercase);
      if (!text) continue;
      const font = cssFont(spec.fontFamily, spec.fontWeight, line.fontSize, spec.italic);
      ctx.font = font;
      if (spacingSupported) ctx.letterSpacing = `${line.letterSpacing}px`;
      const m = ctx.measureText(text);
      const advance = visualAdvance(m.width, text, line.letterSpacing, spacingSupported && line.letterSpacing !== 0);
      const x = line.dx - anchorOffset(advance, line.anchor);
      const left = x - m.actualBoundingBoxLeft;
      const top = line.dy - m.actualBoundingBoxAscent;
      this.layout.push({
        text,
        font,
        letterSpacing: line.letterSpacing,
        x,
        y: line.dy,
        ink: { x: left, y: top, width: x + m.actualBoundingBoxRight - left, height: line.dy + m.actualBoundingBoxDescent - top },
      });
    }
    ctx.restore();
    this.bounds = unionRects(this.layout.map((l) => l.ink));

    const fill = spec.fill;
    if (typeof fill === 'string') {
      this.setAttrs({ fill, fillLinearGradientColorStops: undefined });
    } else {
      const { start, end } = gradientPoints(fill.angle, this.bounds);
      this.setAttrs({
        fill: undefined,
        fillLinearGradientStartPoint: start,
        fillLinearGradientEndPoint: end,
        fillLinearGradientColorStops: [0, fill.gradient[0], 1, fill.gradient[1]],
      });
    }
    // Bumping an attr requests a redraw and lets listeners (Transformer) refresh.
    this.setAttr('layoutVersion', ++this.layoutVersion);
  }

  /** Union of the glyph ink boxes; Konva adds the stroke (strokeWidth / 2) and the shadow around it. */
  getSelfRect(): Rect {
    return { ...this.bounds };
  }

  /** Ink boxes grown by the visible outline, for hit testing. */
  hitRects(): Rect[] {
    const pad = this.hasStroke() ? this.strokeWidth() / 2 : 0;
    return this.layout.map(({ ink }) => ({ x: ink.x - pad, y: ink.y - pad, width: ink.width + 2 * pad, height: ink.height + 2 * pad }));
  }

  // Konva draws fill + stroke + shadow through a buffer canvas so the shadow is
  // cast once by the composite. Several filled lines are also several draw
  // calls, whose shadows would overlap the lines above: buffer those too.
  _useBufferCanvas(forceFill?: boolean, opacity?: number): boolean {
    if (super._useBufferCanvas(forceFill, opacity)) return true;
    return this.attrs.perfectDrawEnabled !== false && this.hasShadow() && this.layout.length > 1;
  }

  _sceneFunc(context: Context): void {
    if (!this.layout.length) return;
    context.setAttr('textBaseline', 'alphabetic');
    context.setAttr('textAlign', 'left');
    // Stroke behind the fill, whatever fillAfterStrokeEnabled says.
    context.strokeShape(this);
    context.fillShape(this);
  }

  _hitFunc(context: Context): void {
    context.beginPath();
    for (const r of this.hitRects()) context.rect(r.x, r.y, r.width, r.height);
    context.closePath();
    context.fillShape(this);
  }

  drawLines(context: Context, mode: 'fill' | 'stroke'): void {
    for (const line of this.layout) {
      context.setAttr('font', line.font);
      context.setAttr('letterSpacing', `${line.letterSpacing}px`);
      if (mode === 'fill') context.fillText(line.text, line.x, line.y);
      else context.strokeText(line.text, line.x, line.y);
    }
  }
}

TextLines.prototype._fillFunc = function (this: TextLines, context: Context) {
  this.drawLines(context, 'fill');
};
TextLines.prototype._strokeFunc = function (this: TextLines, context: Context) {
  this.drawLines(context, 'stroke');
};
TextLines.prototype.className = 'TextLines';

// ---------------------------------------------------------------------------
// Images

/** Konva.Image with high-quality smoothing: subjects are often drawn well below their native size. */
export class SmoothImage extends Konva.Image {
  _sceneFunc(context: Context): void {
    context.setAttr('imageSmoothingQuality', 'high');
    super._sceneFunc(context);
  }
}
SmoothImage.prototype.className = 'SmoothImage';

// ---------------------------------------------------------------------------
// Nodes

function shadowAttrs(effect: ShadowEffect | GlowEffect | undefined, glow = false): Konva.ShapeConfig {
  if (!effect || effect.opacity <= 0) return { shadowEnabled: false };
  const dx = glow ? 0 : (effect as ShadowEffect).dx;
  const dy = glow ? 0 : (effect as ShadowEffect).dy;
  return {
    shadowEnabled: true,
    shadowColor: effect.color,
    shadowOpacity: effect.opacity,
    shadowBlur: effect.blur,
    shadowOffset: { x: dx, y: dy },
  };
}

function imageAttrs(layer: ImageLayer, assets: LayerAssets): Konva.ImageConfig {
  const source = assets.get(layer.id);
  const info = source ? assetInfo(source) : undefined;
  // The outlined variant is padded: extend the node so the bitmap itself still
  // lands exactly on 0,0 → width×height.
  const padX = info && info.pad ? (info.pad * layer.width) / info.width : 0;
  const padY = info && info.pad ? (info.pad * layer.height) / info.height : 0;
  return {
    image: source as Konva.ImageConfig['image'],
    x: -padX,
    y: -padY,
    width: layer.width + 2 * padX,
    height: layer.height + 2 * padY,
  };
}

function textAttrs(layer: TextLayer): Konva.ShapeConfig {
  const stroke = layer.effects.stroke;
  const width = stroke && stroke.width > 0 ? stroke.width : 0;
  return {
    stroke: width ? stroke!.color : undefined,
    // Half of a centered stroke hides under the fill.
    strokeWidth: width * 2,
    strokeEnabled: width > 0,
    lineJoin: 'round',
    fillAfterStrokeEnabled: true,
  };
}

function textSpec(layer: TextLayer): TextSpec {
  return layer;
}

/** Shape of the group's children; a change means rebuilding them. */
function structureKey(layer: Layer): string {
  return `${layer.kind}|${layer.effects.glow && layer.effects.glow.opacity > 0 ? 'glow' : ''}`;
}

function makeContent(layer: Layer, assets: LayerAssets, glow: boolean): Konva.Shape {
  const name = glow ? 'glow' : 'content';
  // Attributes are set by updateContent.
  return layer.kind === 'image' ? new SmoothImage({ name, image: undefined }) : new TextLines({ name });
}

function updateContent(node: Konva.Shape, layer: Layer, assets: LayerAssets, glow: boolean) {
  if (layer.kind === 'image') node.setAttrs(imageAttrs(layer, assets));
  else {
    node.setAttrs(textAttrs(layer));
    (node as TextLines).setSpec(textSpec(layer));
  }
  node.setAttrs(glow ? shadowAttrs(layer.effects.glow, true) : shadowAttrs(layer.effects.shadow));
  // Only the content answers clicks; the glow is a halo.
  node.listening(!glow);
}

function applyGroupAttrs(group: Konva.Group, layer: Layer) {
  const composite = blendToComposite(layer.blend);
  group.setAttrs({
    x: layer.x,
    y: layer.y,
    scaleX: layer.scaleX,
    scaleY: layer.scaleY,
    rotation: layer.rotation,
    opacity: layer.opacity,
    visible: layer.visible,
    globalCompositeOperation: composite,
    // With a glow, the content sits on a copy of itself: opacity and blend must
    // apply to the flattened pair, not to each node.
    isolated: group.children.length > 1 && (layer.opacity < 1 || composite !== 'source-over'),
  });
}

function buildChildren(group: Konva.Group, layer: Layer, assets: LayerAssets) {
  group.destroyChildren();
  if (layer.effects.glow && layer.effects.glow.opacity > 0) {
    const glow = makeContent(layer, assets, true);
    group.add(glow);
    updateContent(glow, layer, assets, true);
  }
  const content = makeContent(layer, assets, false);
  group.add(content);
  updateContent(content, layer, assets, false);
  group.setAttr('structure', structureKey(layer));
}

export function createLayerNode(layer: Layer, assets: LayerAssets): Konva.Group {
  const group = new Konva.Group({ id: layer.id, name: 'layer' });
  buildChildren(group, layer, assets);
  applyGroupAttrs(group, layer);
  return group;
}

export function updateLayerNode(group: Konva.Group, layer: Layer, assets: LayerAssets): void {
  group.id(layer.id);
  if (group.getAttr('structure') !== structureKey(layer)) {
    buildChildren(group, layer, assets);
  } else {
    for (const child of group.getChildren()) {
      updateContent(child as Konva.Shape, layer, assets, child.name() === 'glow');
    }
  }
  applyGroupAttrs(group, layer);
}

/** One Konva.Layer for the whole document: blend modes must see the layers below, so they share a canvas. */
export function buildDocLayer(doc: LayerDoc, assets: LayerAssets): Konva.Layer {
  const layer = new Konva.Layer();
  for (const l of doc.layers) layer.add(createLayerNode(l, assets));
  return layer;
}

/** Re-measure every text node under `node` (e.g. once `ensureFonts` resolves). */
export function relayoutText(node: Konva.Container): void {
  node.find((n: Konva.Node) => n instanceof TextLines).forEach((n) => (n as TextLines).relayout());
}
