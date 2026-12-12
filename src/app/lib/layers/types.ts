/**
 * Layered thumbnail document. This is our own format: the SVG that Nano Banana 3
 * returns (`task: SVG_LAYERING`) is only an import source, converted once by
 * `svg-import.ts`. Everything else (editor, renderer, store, agent) works on this.
 *
 * Coordinates are document units (the SVG viewBox, typically 1280×720), not
 * pixels: image layers keep their full-resolution bitmap and are scaled to fit.
 */

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'luminosity';

export interface ShadowEffect {
  color: string; // CSS color, usually #rrggbb
  opacity: number; // 0..1
  /** Canvas-style blur radius (≈ 2 × SVG stdDeviation). */
  blur: number;
  dx: number;
  dy: number;
}

export interface StrokeEffect {
  color: string;
  /** Outline width in document units. Text: drawn behind the fill (paint-order stroke). Images: alpha-contour "sticker" outline. */
  width: number;
}

export interface GlowEffect {
  color: string;
  opacity: number;
  blur: number;
}

export interface Effects {
  shadow?: ShadowEffect;
  stroke?: StrokeEffect;
  glow?: GlowEffect;
}

export interface LayerBase {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  opacity: number; // 0..1
  blend: BlendMode;
  /** Image layers: top-left corner. Text layers: origin the line offsets are relative to. */
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number; // degrees
  effects: Effects;
}

export type ImageRole = 'background' | 'subject' | 'element';

export interface ImageLayer extends LayerBase {
  kind: 'image';
  role: ImageRole;
  /** PNG (RGBA) or JPEG for opaque backgrounds, at full resolution. */
  blob: Blob;
  /** Display size in document units (before scaleX/scaleY). */
  width: number;
  height: number;
}

export type TextAnchor = 'start' | 'middle' | 'end';

export interface TextLine {
  text: string;
  /** Baseline point of the line, relative to the layer origin (x, y). */
  dx: number;
  dy: number;
  fontSize: number;
  letterSpacing: number;
  anchor: TextAnchor;
}

export type TextFill = string | { gradient: [string, string]; /** degrees, 90 = top→bottom */ angle: number };

export interface TextLayer extends LayerBase {
  kind: 'text';
  /** Thumbnail titles often stack lines of different sizes ("10" / "ASTUCES" / "GIT"). */
  lines: TextLine[];
  fontFamily: string; // a family from FONT_CATALOG (lib/layers/fonts.ts)
  fontWeight: number;
  italic: boolean;
  uppercase: boolean;
  fill: TextFill;
}

export type Layer = ImageLayer | TextLayer;

export interface LayerDoc {
  version: 1;
  width: number;
  height: number;
  /** Bottom → top. */
  layers: Layer[];
}

export const DEFAULT_LAYER_BASE: Omit<LayerBase, 'id' | 'name'> = {
  visible: true,
  locked: false,
  opacity: 1,
  blend: 'normal',
  x: 0,
  y: 0,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  effects: {},
};

/**
 * Pixel ratio of the flattened image stored in `Generation.blob`: a 1280×720
 * document becomes 2560×1440, plenty for YouTube (1280×720) and for zooming,
 * without multi-megabyte PNGs on every save. The embedded rasters are ≤ 2K anyway.
 */
export const FLATTEN_RATIO = 2;
