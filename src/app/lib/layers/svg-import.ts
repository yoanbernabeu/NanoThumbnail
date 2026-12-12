/**
 * One-shot conversion of a Nano Banana 3 `SVG_LAYERING` output into a LayerDoc.
 *
 * Two stages: `parseSvgLayers` is a pure, synchronous structural pass over the
 * DOM (no canvas, testable in happy-dom); `svgToDoc` then decodes the embedded
 * rasters, trims transparent margins and rasterizes vector groups through the
 * injectable `ImportDeps` (see raster.ts).
 *
 * The model's markup varies between calls (content in <defs> referenced by
 * <use>, style on the <use> or on the parent <g>, font via attribute or CSS
 * class), so everything is resolved the way an SVG renderer would: presentation
 * inherits through ancestors and <use>, transforms compose, filters accumulate.
 */

import { matchFont } from './fonts';
import { dataUrlToBlob, rasterizeSvg, trimTransparent, type TrimResult } from './raster';
import {
  DEFAULT_LAYER_BASE,
  type BlendMode,
  type Effects,
  type ImageLayer,
  type Layer,
  type LayerDoc,
  type TextAnchor,
  type TextFill,
  type TextLayer,
  type TextLine,
} from './types';

// ---------------------------------------------------------------------------
// Parsed (pre-blob) document

/** An image layer whose bitmap is still the SVG's data URI. */
export interface ParsedImageLayer extends Omit<ImageLayer, 'blob'> {
  href: string;
  needsRaster?: false;
}

/** Vector shapes we can't edit: rasterized as one full-canvas image by `svgToDoc`. */
export interface ParsedRasterLayer extends Omit<ImageLayer, 'blob'> {
  needsRaster: true;
  /** Standalone SVG (group + the defs/styles it references) at the document size. */
  svg: string;
}

export type ParsedLayer = ParsedImageLayer | ParsedRasterLayer | TextLayer;

export interface ParsedDoc {
  width: number;
  height: number;
  /** Bottom → top. */
  layers: ParsedLayer[];
}

// ---------------------------------------------------------------------------
// Small parsing helpers

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

const CONTAINERS = new Set(['g', 'a', 'switch', 'svg', 'symbol']);
const SHAPES = new Set(['rect', 'path', 'circle', 'ellipse', 'polygon', 'polyline', 'line']);

/** Inherited presentation properties (CSS inheritance, also through <use>). */
const INHERITED = [
  'fill',
  'stroke',
  'stroke-width',
  'paint-order',
  'font-family',
  'font-weight',
  'font-size',
  'font-style',
  'letter-spacing',
  'text-anchor',
  'text-transform',
  'color',
  'visibility',
  'pointer-events',
] as const;
const OWN = ['opacity', 'filter', 'mix-blend-mode', 'display'] as const;
const PROPS: readonly string[] = [...INHERITED, ...OWN];

const BLENDS: readonly BlendMode[] = [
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

type Props = Record<string, string>;
/** 2D affine matrix [a, b, c, d, e, f]. */
type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

function numbers(s: string | null | undefined): number[] {
  if (!s) return [];
  return (s.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? []).map(Number);
}

/** translate / scale / matrix only: rotation and skew are dropped on purpose (the doc model can't map them reliably). */
function parseTransform(value: string | null): Matrix {
  let m = IDENTITY;
  if (!value) return m;
  for (const [, fn, args] of value.matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const n = numbers(args);
    let t: Matrix | null = null;
    if (fn === 'translate') t = [1, 0, 0, 1, n[0] ?? 0, n[1] ?? 0];
    else if (fn === 'scale') t = [n[0] ?? 1, 0, 0, n[1] ?? n[0] ?? 1, 0, 0];
    else if (fn === 'matrix' && n.length === 6) t = [n[0], 0, 0, n[3], n[4], n[5]];
    if (t) m = multiply(m, t);
  }
  return m;
}

/** Length → number; percentages resolve against `ref`, em against `em`. */
function length(value: string | null | undefined, ref = 0, em = 16): number | undefined {
  if (value == null) return undefined;
  const v = value.trim();
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return undefined;
  if (v.endsWith('%')) return (n / 100) * ref;
  if (v.endsWith('em')) return n * em;
  return n;
}

const NAMED_COLORS: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  lime: '#00ff00',
  blue: '#0000ff',
  yellow: '#ffff00',
  orange: '#ffa500',
  purple: '#800080',
  magenta: '#ff00ff',
  fuchsia: '#ff00ff',
  cyan: '#00ffff',
  aqua: '#00ffff',
  gray: '#808080',
  grey: '#808080',
  silver: '#c0c0c0',
  navy: '#000080',
  pink: '#ffc0cb',
  gold: '#ffd700',
  brown: '#a52a2a',
};

const hex2 = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0');

/** Normalize a CSS color to lowercase `#rrggbb` when we can; otherwise return it trimmed (still valid CSS). */
export function normalizeColor(value: string | undefined | null, fallback = '#000000'): string {
  if (!value) return fallback;
  const v = value.trim().toLowerCase();
  if (!v) return fallback;
  if (NAMED_COLORS[v]) return NAMED_COLORS[v];
  let m = /^#([0-9a-f]{3,4})$/.exec(v);
  if (m) return '#' + [...m[1].slice(0, 3)].map((c) => c + c).join('');
  m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(v);
  if (m) return '#' + m[1];
  m = /^rgba?\(([^)]*)\)$/.exec(v);
  if (m) {
    const parts = m[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3);
    if (parts.length === 3) {
      return '#' + parts.map((p) => hex2(p.endsWith('%') ? (parseFloat(p) / 100) * 255 : parseFloat(p))).join('');
    }
  }
  return value.trim();
}

function parseDeclarations(text: string | null | undefined): Props {
  const out: Props = {};
  if (!text) return out;
  for (const decl of text.split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const key = decl.slice(0, i).trim().toLowerCase();
    const value = decl.slice(i + 1).replace(/!important/i, '').trim();
    if (key && value) out[key] = value;
  }
  return out;
}

interface CssRule {
  tag?: string;
  id?: string;
  classes: string[];
  specificity: number;
  order: number;
  decls: Props;
}

/** Simple compound selectors only (`text`, `.a`, `text.a.b`, `#id`, `*`): enough for model output. */
function parseCss(text: string): CssRule[] {
  const rules: CssRule[] = [];
  const css = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@import[^;]*;/g, '');
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decls = parseDeclarations(body);
    for (const raw of selectors.split(',')) {
      const sel = raw.trim();
      const m = /^(\*|[a-z][\w-]*)?((?:[.#][\w-]+)*)$/i.exec(sel);
      if (!sel || sel.startsWith('@') || !m) continue;
      const tag = m[1] && m[1] !== '*' ? m[1].toLowerCase() : undefined;
      const classes = [...m[2].matchAll(/\.([\w-]+)/g)].map((c) => c[1]);
      const id = /#([\w-]+)/.exec(m[2])?.[1];
      rules.push({ tag, id, classes, specificity: (id ? 100 : 0) + classes.length * 10 + (tag ? 1 : 0), order: rules.length, decls });
    }
  }
  return rules.sort((a, b) => a.specificity - b.specificity || a.order - b.order);
}

function humanize(id: string): string {
  const s = id
    .replace(/^(layer|subject|title|text|image|img|element|el|group|grp)[-_]/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}

const GENERIC_NAME = /^(main|title|text|headline|heading|group|layer|layers|content|primary|secondary|image|img|subject|element|root|svg|g|defs|\d+|[a-z]?\d+)$/i;

function meaningfulName(ids: string[]): string | undefined {
  for (let i = ids.length - 1; i >= 0; i--) {
    const name = humanize(ids[i]);
    if (name && !GENERIC_NAME.test(name.replace(/\s+\d+$/, ''))) return name;
  }
  return undefined;
}

function firstWords(text: string): string {
  const words = text.split(/\s+/).filter(Boolean);
  let out = '';
  for (const w of words) {
    if (out && (out + ' ' + w).length > 24) break;
    out = out ? `${out} ${w}` : w;
  }
  return out || 'Text';
}

function fontWeight(value: string | undefined): number {
  if (!value) return 400;
  const v = value.trim().toLowerCase();
  if (v === 'bold' || v === 'bolder') return v === 'bolder' ? 900 : 700;
  if (v === 'normal' || v === 'lighter') return 400;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : 400;
}

function urlRef(value: string | undefined): string | undefined {
  return value ? /url\(\s*['"]?#([^'")\s]+)['"]?\s*\)/.exec(value)?.[1] : undefined;
}

function hrefOf(el: Element): string | null {
  return el.getAttribute('href') ?? el.getAttributeNS(XLINK_NS, 'href') ?? el.getAttribute('xlink:href');
}

// ---------------------------------------------------------------------------
// Walk

interface Ctx {
  inherited: Props;
  matrix: Matrix;
  opacity: number;
  /** Filter ids, outermost first. */
  filters: string[];
  blend: BlendMode;
  /** Ancestor ids (through <use>), outermost first. */
  ids: string[];
  /** Effects lifted from a cast-shadow duplicate. */
  extra: Effects;
  depth: number;
}

interface ImageLeaf {
  kind: 'image';
  ctx: Ctx;
  href: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface RawLine {
  text: string;
  x: number;
  y: number;
  fontSize: number;
  letterSpacing: number;
  anchor: TextAnchor;
}

interface TextLeaf {
  kind: 'text';
  ctx: Ctx;
  props: Props;
  lines: RawLine[];
}

interface VectorLeaf {
  kind: 'vector';
  el: Element;
  ctx: Ctx;
}

type Leaf = ImageLeaf | TextLeaf | VectorLeaf;

class Parser {
  readonly width: number;
  readonly height: number;
  private readonly root: Element;
  private readonly viewBox: string;
  private readonly byId = new Map<string, Element>();
  private readonly rules: CssRule[];
  private readonly filterCache = new Map<string, Effects>();
  private readonly shadowOf = new WeakMap<Element, Effects>();
  private readonly skipped = new WeakSet<Element>();

  constructor(svg: string) {
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const root = doc.documentElement;
    if (!root || root.localName !== 'svg' || doc.getElementsByTagName('parsererror').length) {
      throw new Error('Not a valid SVG document');
    }
    this.root = root;
    for (const el of doc.querySelectorAll('[id]')) if (!this.byId.has(el.id)) this.byId.set(el.id, el);
    this.rules = parseCss([...doc.getElementsByTagName('style')].map((s) => s.textContent ?? '').join('\n'));

    const vb = numbers(root.getAttribute('viewBox'));
    if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
      this.width = vb[2];
      this.height = vb[3];
      this.viewBox = vb.join(' ');
    } else {
      this.width = length(root.getAttribute('width')) || 1280;
      this.height = length(root.getAttribute('height')) || 720;
      this.viewBox = `0 0 ${this.width} ${this.height}`;
    }
  }

  parse(): ParsedDoc {
    const vb = numbers(this.viewBox);
    const ctx: Ctx = {
      inherited: {},
      matrix: [1, 0, 0, 1, -vb[0], -vb[1]],
      opacity: 1,
      filters: [],
      blend: 'normal',
      ids: [],
      extra: {},
      depth: 0,
    };
    const rootProps = this.props(this.root);
    for (const k of INHERITED) if (rootProps[k] != null) ctx.inherited[k] = rootProps[k];

    const layers: ParsedLayer[] = [];
    const children = [...this.root.children];
    this.markShadows(children);
    for (const child of children) {
      if (this.skipped.has(child)) continue;
      const leaves: Leaf[] = [];
      this.walk(child, this.withExtra(ctx, child), leaves);
      this.emitGroup(child, leaves, layers);
    }
    this.assignRoles(layers);
    return { width: this.width, height: this.height, layers };
  }

  // -- style resolution --------------------------------------------------

  /** Element attribute > style attribute > CSS rules (by specificity). */
  private props(el: Element): Props {
    const out: Props = {};
    const tag = el.localName.toLowerCase();
    const classes = (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
    for (const r of this.rules) {
      if (r.tag && r.tag !== tag) continue;
      if (r.id && r.id !== el.id) continue;
      if (!r.classes.every((c) => classes.includes(c))) continue;
      Object.assign(out, r.decls);
    }
    Object.assign(out, parseDeclarations(el.getAttribute('style')));
    for (const p of PROPS) {
      const v = el.getAttribute(p);
      if (v != null && v.trim()) out[p] = v.trim();
    }
    for (const k of Object.keys(out)) if (out[k] === 'inherit') delete out[k];
    return out;
  }

  private childCtx(el: Element, ctx: Ctx, props: Props): Ctx {
    const inherited = { ...ctx.inherited };
    for (const k of INHERITED) if (props[k] != null) inherited[k] = props[k];
    let matrix = multiply(ctx.matrix, parseTransform(el.getAttribute('transform')));
    const tag = el.localName;
    if (tag === 'use' || (tag === 'svg' && el !== this.root)) {
      const tx = length(el.getAttribute('x'), this.width) ?? 0;
      const ty = length(el.getAttribute('y'), this.height) ?? 0;
      if (tx || ty) matrix = multiply(matrix, [1, 0, 0, 1, tx, ty]);
    }
    const op = props.opacity != null ? parseFloat(props.opacity) : 1;
    const filter = urlRef(props.filter);
    const blend = props['mix-blend-mode'] as BlendMode | undefined;
    return {
      inherited,
      matrix,
      opacity: ctx.opacity * (Number.isFinite(op) ? Math.min(1, Math.max(0, op)) : 1),
      filters: filter ? [...ctx.filters, filter] : ctx.filters,
      blend: blend && BLENDS.includes(blend) && blend !== 'normal' ? blend : ctx.blend,
      ids: el.id ? [...ctx.ids, el.id] : ctx.ids,
      extra: ctx.extra,
      depth: ctx.depth + 1,
    };
  }

  private withExtra(ctx: Ctx, el: Element): Ctx {
    const extra = this.shadowOf.get(el);
    return extra ? { ...ctx, extra: { ...ctx.extra, ...extra } } : ctx;
  }

  // -- cast-shadow duplicates -------------------------------------------

  private refKey(el: Element): string | undefined {
    if (el.localName === 'use') return hrefOf(el) ?? undefined;
    if (el.localName === 'image') return 'img:' + (hrefOf(el) ?? '');
    return undefined;
  }

  /**
   * The model draws a subject's shadow as a second, filtered copy of it
   * (`<use filter=… pointer-events="none" style="mix-blend-mode:multiply">`)
   * under the real one. That copy is not a layer: its filter becomes the
   * subject's shadow effect.
   */
  private markShadows(children: Element[]): void {
    const keys = children.map((c) => this.refKey(c));
    const shadowLike = children.map((c) => {
      const p = this.props(c);
      return !!urlRef(p.filter) || p['pointer-events'] === 'none' || p['mix-blend-mode'] === 'multiply';
    });
    children.forEach((c, i) => {
      if (!keys[i] || !shadowLike[i]) return;
      const j = children.findIndex((_, k) => k !== i && keys[k] === keys[i] && !shadowLike[k]);
      if (j < 0) return;
      this.skipped.add(c);
      const filter = urlRef(this.props(c).filter);
      if (filter) this.shadowOf.set(children[j], { ...this.shadowOf.get(children[j]), ...this.filterEffects(filter) });
    });
  }

  // -- traversal --------------------------------------------------------

  private walk(el: Element, parent: Ctx, out: Leaf[]): void {
    if (parent.depth > 32) return; // <use> cycles
    const tag = el.localName;
    const renderable = CONTAINERS.has(tag) || SHAPES.has(tag) || tag === 'use' || tag === 'image' || tag === 'text';
    if (!renderable) return;
    const props = this.props(el);
    if (props.display === 'none') return;
    const ctx = this.childCtx(el, parent, props);

    if (tag === 'use') {
      const id = hrefOf(el)?.replace(/^#/, '');
      const target = id ? this.byId.get(id) : undefined;
      if (target && !target.contains(el)) this.walk(target, ctx, out);
      return;
    }
    if (ctx.inherited.visibility === 'hidden') return;
    if (tag === 'image') {
      const href = hrefOf(el);
      if (!href) return;
      out.push({
        kind: 'image',
        ctx,
        href,
        x: length(el.getAttribute('x'), this.width) ?? 0,
        y: length(el.getAttribute('y'), this.height) ?? 0,
        width: length(el.getAttribute('width'), this.width) ?? this.width,
        height: length(el.getAttribute('height'), this.height) ?? this.height,
      });
      return;
    }
    if (tag === 'text') {
      const lines = this.textLines(el, ctx.inherited);
      if (lines.length) out.push({ kind: 'text', ctx, props: ctx.inherited, lines });
      return;
    }
    if (SHAPES.has(tag)) {
      out.push({ kind: 'vector', el, ctx });
      return;
    }
    const children = [...el.children];
    this.markShadows(children);
    for (const child of children) if (!this.skipped.has(child)) this.walk(child, this.withExtra(ctx, child), out);
  }

  private textLines(el: Element, inherited: Props): RawLine[] {
    const lineOf = (p: Props, x: number, y: number): RawLine => {
      const fontSize = length(p['font-size']) ?? 16;
      return {
        text: '',
        x,
        y,
        fontSize,
        letterSpacing: p['letter-spacing'] && p['letter-spacing'] !== 'normal' ? length(p['letter-spacing'], fontSize, fontSize) ?? 0 : 0,
        anchor: (['start', 'middle', 'end'] as const).find((a) => a === p['text-anchor']) ?? 'start',
      };
    };
    const first = (name: string, node: Element) => numbers(node.getAttribute(name))[0];
    const x0 = (first('x', el) ?? 0) + (first('dx', el) ?? 0);
    const y0 = (first('y', el) ?? 0) + (first('dy', el) ?? 0);
    const lines: RawLine[] = [lineOf(inherited, x0, y0)];

    // A <tspan> with its own x/y (or a vertical dy) starts a new line; others are inline runs.
    const visit = (node: Element, props: Props) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) {
          lines[lines.length - 1].text += child.textContent ?? '';
        } else if (child.nodeType === 1 && (child as Element).localName === 'tspan') {
          const span = child as Element;
          const own = this.props(span);
          const sp: Props = { ...props };
          for (const k of INHERITED) if (own[k] != null) sp[k] = own[k];
          const cur = lines[lines.length - 1];
          const sx = first('x', span);
          const sy = first('y', span);
          const sdy = first('dy', span) ?? 0;
          if (sx != null || sy != null || sdy) {
            const dyPx = length(span.getAttribute('dy')?.split(/[\s,]+/)[0], 0, length(sp['font-size']) ?? 16) ?? 0;
            const line = lineOf(sp, (sx ?? cur.x) + (first('dx', span) ?? 0), (sy ?? cur.y) + dyPx);
            if (cur.text.trim()) lines.push(line);
            else lines[lines.length - 1] = line;
          } else if (!cur.text.trim() && own['font-size']) {
            lines[lines.length - 1] = { ...lineOf(sp, cur.x, cur.y), text: cur.text };
          }
          visit(span, sp);
        }
      }
    };
    visit(el, inherited);
    return lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() })).filter((l) => l.text);
  }

  // -- filters → effects -------------------------------------------------

  private filterEffects(id: string): Effects {
    const cached = this.filterCache.get(id);
    if (cached) return cached;
    const effects: Effects = {};
    const filter = this.byId.get(id);
    if (filter && filter.localName === 'filter') {
      let dx = 0, dy = 0, std = 0, dilate = 0;
      let color: string | undefined;
      let opacity: number | undefined;
      for (const p of filter.children) {
        const a = this.props(p);
        const attr = (n: string) => p.getAttribute(n) ?? a[n];
        switch (p.localName) {
          case 'feDropShadow':
            effects.shadow = {
              dx: parseFloat(attr('dx') ?? '2') || 0,
              dy: parseFloat(attr('dy') ?? '2') || 0,
              blur: 2 * (numbers(attr('stdDeviation'))[0] ?? 2),
              color: normalizeColor(attr('flood-color')),
              opacity: num(attr('flood-opacity'), 1),
            };
            break;
          case 'feOffset':
            dx += parseFloat(attr('dx') ?? '0') || 0;
            dy += parseFloat(attr('dy') ?? '0') || 0;
            break;
          case 'feGaussianBlur':
            std = Math.max(std, numbers(attr('stdDeviation'))[0] ?? 0);
            break;
          case 'feFlood':
            color = normalizeColor(attr('flood-color'));
            opacity = num(attr('flood-opacity'), 1);
            break;
          case 'feMorphology':
            if ((attr('operator') ?? 'erode') === 'dilate') dilate = Math.max(dilate, numbers(attr('radius'))[0] ?? 0);
            break;
          case 'feColorMatrix': {
            // SourceAlpha recolored by a matrix: the constant column is the color, row 4 the alpha gain.
            const v = numbers(attr('values'));
            if ((attr('type') ?? 'matrix') === 'matrix' && v.length === 20 && color == null) {
              color = '#' + [v[4], v[9], v[14]].map((c) => hex2(c * 255)).join('');
              opacity = Math.min(1, Math.max(0, v[18] || v[19] || 1));
            }
            break;
          }
        }
      }
      if (dilate > 0) effects.stroke = { width: dilate, color: color ?? '#000000' };
      if (!effects.shadow && (dx || dy)) {
        effects.shadow = { dx, dy, blur: 2 * std, color: color ?? '#000000', opacity: opacity ?? 1 };
      } else if (!effects.shadow && !dilate && std > 0 && color) {
        effects.glow = { color, opacity: opacity ?? 1, blur: 2 * std };
      }
    }
    this.filterCache.set(id, effects);
    return effects;
  }

  private effectsOf(ctx: Ctx): Effects {
    const out: Effects = {};
    for (const id of ctx.filters) Object.assign(out, this.filterEffects(id));
    return { ...out, ...ctx.extra };
  }

  // -- leaves → layers ---------------------------------------------------

  private base(name: string, ctx: Ctx | null, x: number, y: number) {
    return {
      ...DEFAULT_LAYER_BASE,
      id: crypto.randomUUID(),
      name,
      x,
      y,
      opacity: ctx ? round(ctx.opacity) : 1,
      blend: ctx?.blend ?? 'normal',
      effects: ctx ? this.effectsOf(ctx) : {},
    };
  }

  private emitGroup(group: Element, leaves: Leaf[], layers: ParsedLayer[]): void {
    const texts = new Map<string, TextLayer>();
    let rasterDone = false;
    for (const leaf of leaves) {
      if (leaf.kind === 'image') {
        const [a, b, c, d, e, f] = leaf.ctx.matrix;
        const sx = Math.hypot(a, b);
        const sy = Math.hypot(c, d);
        layers.push({
          ...this.base(meaningfulName(leaf.ctx.ids) ?? '', leaf.ctx, round(sx * leaf.x + e), round(sy * leaf.y + f)),
          kind: 'image',
          role: 'subject',
          href: leaf.href,
          width: round(sx * leaf.width),
          height: round(sy * leaf.height),
        });
      } else if (leaf.kind === 'text') {
        const layer = this.textLayer(leaf);
        const key = JSON.stringify([layer.fontFamily, layer.fontWeight, layer.italic, layer.uppercase, layer.fill, layer.effects, layer.opacity, layer.blend]);
        const existing = texts.get(key);
        if (existing) {
          for (const l of layer.lines) existing.lines.push({ ...l, dx: round(l.dx + layer.x - existing.x), dy: round(l.dy + layer.y - existing.y) });
        } else {
          texts.set(key, layer);
          layers.push(layer);
        }
      } else if (!rasterDone) {
        rasterDone = true;
        layers.push({
          ...this.base(meaningfulName(leaf.ctx.ids) ?? '', null, 0, 0),
          kind: 'image',
          role: this.coversCanvas(leaf) ? 'background' : 'element',
          needsRaster: true,
          svg: this.rasterMarkup(group),
          width: this.width,
          height: this.height,
        });
      }
    }
    for (const t of texts.values()) {
      if (!t.name) t.name = firstWords(t.lines.map((l) => l.text).join(' '));
    }
  }

  private textLayer(leaf: TextLeaf): TextLayer {
    const p = leaf.props;
    const [a, b, c, d, e, f] = leaf.ctx.matrix;
    const sx = Math.hypot(a, b);
    const sy = Math.hypot(c, d);
    const font = matchFont(p['font-family'], fontWeight(p['font-weight']));
    const origin = leaf.lines[0];
    const ox = sx * origin.x + e;
    const oy = sy * origin.y + f;
    const lines: TextLine[] = leaf.lines.map((l) => ({
      text: l.text,
      dx: round(sx * (l.x - origin.x)),
      dy: round(sy * (l.y - origin.y)),
      fontSize: round(l.fontSize * sy),
      letterSpacing: round(l.letterSpacing * sx),
      anchor: l.anchor,
    }));
    const effects = this.effectsOf(leaf.ctx);
    const stroke = p.stroke && p.stroke !== 'none' ? this.paint(p.stroke, p) : undefined;
    const strokeWidth = length(p['stroke-width']) ?? 1;
    if (stroke && strokeWidth > 0) {
      // Only half of an SVG stroke shows outside the glyphs; our width is that visible outline.
      effects.stroke = { color: typeof stroke === 'string' ? stroke : stroke.gradient[0], width: round((strokeWidth * sy) / 2) };
    }
    return {
      ...this.base(meaningfulName(leaf.ctx.ids) ?? '', leaf.ctx, round(ox), round(oy)),
      effects,
      kind: 'text',
      lines,
      fontFamily: font.family,
      fontWeight: font.weight,
      italic: /italic|oblique/i.test(p['font-style'] ?? ''),
      uppercase: (p['text-transform'] ?? '').toLowerCase() === 'uppercase',
      fill: p.fill === 'none' ? 'transparent' : this.paint(p.fill ?? '#ffffff', p),
    };
  }

  /** Solid color or `url(#gradient)` → TextFill. */
  private paint(value: string, p: Props): TextFill {
    const ref = urlRef(value);
    if (!ref) {
      if (value.trim().toLowerCase() === 'currentcolor') return normalizeColor(p.color, '#000000');
      return normalizeColor(value, '#ffffff');
    }
    const grad = this.byId.get(ref);
    const stops = grad ? this.gradientStops(grad) : [];
    // `url(#x) #fallback` form
    const fallback = normalizeColor(value.replace(/url\([^)]*\)/, '').trim() || undefined, '#ffffff');
    if (!stops.length) return fallback;
    if (grad?.localName !== 'linearGradient' || stops.length === 1) return stops[0];
    const coord = (n: string, def: number) => {
      const v = grad.getAttribute(n);
      if (v == null) return def;
      return v.trim().endsWith('%') ? parseFloat(v) / 100 : parseFloat(v);
    };
    const gx = coord('x2', 1) - coord('x1', 0);
    const gy = coord('y2', 0) - coord('y1', 0);
    const angle = gx || gy ? (Math.atan2(gy, gx) * 180) / Math.PI : 90;
    return { gradient: [stops[0], stops[stops.length - 1]], angle: round(angle) };
  }

  private gradientStops(grad: Element, depth = 0): string[] {
    const stops = [...grad.children]
      .filter((s) => s.localName === 'stop')
      .map((s) => normalizeColor(this.props(s)['stop-color'] ?? s.getAttribute('stop-color') ?? parseDeclarations(s.getAttribute('style'))['stop-color']));
    if (stops.length || depth > 4) return stops;
    const parent = hrefOf(grad)?.replace(/^#/, '');
    const target = parent ? this.byId.get(parent) : undefined;
    return target ? this.gradientStops(target, depth + 1) : [];
  }

  private coversCanvas(leaf: VectorLeaf): boolean {
    if (leaf.el.localName !== 'rect') return false;
    const [a, b, c, d, e, f] = leaf.ctx.matrix;
    const sx = Math.hypot(a, b);
    const sy = Math.hypot(c, d);
    const x = sx * (length(leaf.el.getAttribute('x'), this.width) ?? 0) + e;
    const y = sy * (length(leaf.el.getAttribute('y'), this.height) ?? 0) + f;
    const w = sx * (length(leaf.el.getAttribute('width'), this.width) ?? 0);
    const h = sy * (length(leaf.el.getAttribute('height'), this.height) ?? 0);
    return x <= 1 && y <= 1 && x + w >= this.width - 1 && y + h >= this.height - 1;
  }

  /** Standalone SVG of a group's vector shapes: images and text are removed (they become their own layers). */
  private rasterMarkup(group: Element): string {
    const clone = group.cloneNode(true) as Element;
    const drop: Element[] = [];
    const visitClone = (el: Element) => {
      for (const child of el.children) {
        const tag = child.localName;
        if (tag === 'image' || tag === 'text') drop.push(child);
        else if (tag === 'use' && !this.hasShapes(hrefOf(child)?.replace(/^#/, ''), 0)) drop.push(child);
        else visitClone(child);
      }
    };
    if (clone.localName === 'image' || clone.localName === 'text') return this.wrap('', '');
    visitClone(clone);
    for (const el of drop) el.remove();

    // Pull in referenced defs (filters, gradients, clip paths, <use> targets).
    const needed = new Map<string, Element>();
    const collect = (el: Element) => {
      const refs: string[] = [];
      const visitRefs = (node: Element) => {
        for (const attr of node.attributes) {
          if (attr.name === 'href' || attr.name === 'xlink:href') {
            if (attr.value.startsWith('#')) refs.push(attr.value.slice(1));
          } else if (attr.value.includes('url(')) {
            for (const m of attr.value.matchAll(/url\(\s*['"]?#([^'")\s]+)/g)) refs.push(m[1]);
          }
        }
        for (const child of node.children) visitRefs(child);
      };
      visitRefs(el);
      for (const id of refs) {
        const target = this.byId.get(id);
        if (target && !needed.has(id) && !group.contains(target)) {
          needed.set(id, target);
          collect(target);
        }
      }
    };
    collect(clone);
    const ser = new XMLSerializer();
    const defs = [...needed.values()].map((el) => ser.serializeToString(el)).join('');
    return this.wrap(defs, ser.serializeToString(clone));
  }

  private hasShapes(id: string | undefined, depth: number): boolean {
    const el = id ? this.byId.get(id) : undefined;
    if (!el || depth > 8) return false;
    if (SHAPES.has(el.localName)) return true;
    for (const node of el.querySelectorAll('*')) {
      if (SHAPES.has(node.localName)) return true;
      if (node.localName === 'use' && this.hasShapes(hrefOf(node)?.replace(/^#/, ''), depth + 1)) return true;
    }
    return false;
  }

  private wrap(defs: string, body: string): string {
    const css = [...this.root.ownerDocument.getElementsByTagName('style')]
      .map((s) => (s.textContent ?? '').replace(/@import[^;]*;/g, ''))
      .join('\n')
      .trim();
    const style = css ? `<style><![CDATA[${css.replace(/]]>/g, ']]]]><![CDATA[>')}]]></style>` : '';
    return (
      `<svg xmlns="${SVG_NS}" xmlns:xlink="${XLINK_NS}" viewBox="${this.viewBox}" width="${this.width}" height="${this.height}">` +
      `<defs>${style}${defs}</defs>${body}</svg>`
    );
  }

  // -- roles & names -----------------------------------------------------

  private assignRoles(layers: ParsedLayer[]): void {
    const first = layers[0];
    if (first && first.kind === 'image' && !first.needsRaster) {
      const covers = first.x <= 1 && first.y <= 1 && first.x + first.width >= this.width - 1 && first.y + first.height >= this.height - 1;
      if (covers) first.role = 'background';
    }
    // A raster layer is only a background if it is the bottom-most layer.
    layers.forEach((l, i) => {
      if (i > 0 && l.kind === 'image' && l.needsRaster && l.role === 'background') l.role = 'element';
    });
    const seen = new Map<string, number>();
    for (const l of layers) {
      if (l.kind === 'image') {
        if (l.role === 'background') l.name = 'Background';
        else if (!l.name) l.name = l.role === 'element' ? 'Shape' : 'Subject';
      }
      const n = (seen.get(l.name) ?? 0) + 1;
      seen.set(l.name, n);
      if (n > 1) l.name = `${l.name} ${n}`;
    }
  }
}

function num(value: string | undefined, def: number): number {
  const n = value == null ? NaN : parseFloat(value);
  return Number.isFinite(n) ? (value!.trim().endsWith('%') ? n / 100 : n) : def;
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Pure structural pass: SVG markup → layers (images still as data URIs). Throws on invalid markup. */
export function parseSvgLayers(svg: string): ParsedDoc {
  return new Parser(svg).parse();
}

// ---------------------------------------------------------------------------
// Async finalize

export interface ImportDeps {
  dataUrlToBlob: (url: string) => Blob;
  trimTransparent: (blob: Blob) => Promise<TrimResult | null>;
  rasterizeSvg: (markup: string, width: number, height: number, pixelRatio?: number) => Promise<Blob>;
}

const DEFAULT_DEPS: ImportDeps = { dataUrlToBlob, trimTransparent, rasterizeSvg };

/** Vector groups are rendered at 2× so they stay crisp at the 1280×720 export and when zoomed. */
const RASTER_PIXEL_RATIO = 2;

async function finalizeLayer(layer: ParsedLayer, doc: ParsedDoc, deps: ImportDeps): Promise<Layer | null> {
  if (layer.kind === 'text') return layer;
  let blob: Blob;
  if (layer.needsRaster) {
    const { svg: _svg, needsRaster: _n, ...rest } = layer;
    blob = await deps.rasterizeSvg(layer.svg, doc.width, doc.height, RASTER_PIXEL_RATIO);
    const out: ImageLayer = { ...rest, blob };
    return layer.role === 'background' ? out : trimmed(out, deps);
  }
  if (!layer.href.startsWith('data:')) return null; // external images: blocked by CSP and not self-contained
  const { href, needsRaster: _n, ...rest } = layer;
  blob = deps.dataUrlToBlob(href);
  const out: ImageLayer = { ...rest, blob };
  return layer.role === 'background' ? out : trimmed(out, deps);
}

async function trimmed(layer: ImageLayer, deps: ImportDeps): Promise<ImageLayer | null> {
  const t = await deps.trimTransparent(layer.blob);
  if (!t) return layer;
  if (t.sw <= 0 || t.sh <= 0) return null; // fully transparent
  const kx = layer.width / t.naturalWidth;
  const ky = layer.height / t.naturalHeight;
  return {
    ...layer,
    blob: t.blob,
    x: round(layer.x + t.sx * kx),
    y: round(layer.y + t.sy * ky),
    width: round(t.sw * kx),
    height: round(t.sh * ky),
  };
}

function fallbackDoc(blob: Blob, width: number, height: number): LayerDoc {
  return {
    version: 1,
    width,
    height,
    layers: [
      {
        ...DEFAULT_LAYER_BASE,
        effects: {},
        id: crypto.randomUUID(),
        name: 'Background',
        kind: 'image',
        role: 'background',
        blob,
        width,
        height,
      },
    ],
  };
}

/**
 * Convert a layered SVG into a LayerDoc. With `fallback` (the flat render of the
 * same thumbnail), never throws: anything unusable yields a one-layer document.
 * A layer that fails to decode is dropped rather than failing the whole import.
 */
export async function svgToDoc(svg: string, opts: { fallback?: Blob; deps?: Partial<ImportDeps> } = {}): Promise<LayerDoc> {
  const deps: ImportDeps = { ...DEFAULT_DEPS, ...opts.deps };
  let width = 1280;
  let height = 720;
  try {
    const parsed = parseSvgLayers(svg);
    width = parsed.width;
    height = parsed.height;
    const results = await Promise.all(
      parsed.layers.map((l) =>
        finalizeLayer(l, parsed, deps).catch((err: unknown) => {
          console.warn('[svg-import] layer dropped', l.name, err);
          return null;
        }),
      ),
    );
    const layers = results.filter((l): l is Layer => l !== null);
    if (!layers.length) throw new Error('No usable layer in SVG');
    return { version: 1, width, height, layers };
  } catch (err) {
    if (!opts.fallback) throw err;
    console.warn('[svg-import] falling back to flat image', err);
    return fallbackDoc(opts.fallback, width, height);
  }
}
