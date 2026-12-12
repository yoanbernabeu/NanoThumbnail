// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { dataUrlToBlob } from '../raster';
import { normalizeColor, parseSvgLayers, svgToDoc, type ParsedImageLayer, type ParsedLayer, type ParsedRasterLayer } from '../svg-import';
import type { TextLayer } from '../types';

// happy-dom replaces the global URL (no file: scheme), so resolve from the repo root.
const fixture = (name: string) => readFileSync(join(process.cwd(), 'src/app/lib/layers/__tests__/fixtures', name), 'utf8');

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const svg = (body: string, defs = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1280 720"><defs>${defs}</defs>${body}</svg>`;

const images = (layers: ParsedLayer[]) => layers.filter((l): l is ParsedImageLayer => l.kind === 'image' && !l.needsRaster);
const texts = (layers: ParsedLayer[]) => layers.filter((l): l is TextLayer => l.kind === 'text');

describe('parseSvgLayers: model fixtures', () => {
  it('generated.svg → background, laptop with cast shadow, one 3-line title', () => {
    const doc = parseSvgLayers(fixture('generated.svg'));
    expect(doc.width).toBe(1280);
    expect(doc.height).toBe(720);
    expect(doc.layers.map((l) => l.kind)).toEqual(['image', 'image', 'text']);

    const [bg, laptop] = images(doc.layers);
    expect(bg).toMatchObject({ role: 'background', name: 'Background', x: 0, y: 0, width: 1280, height: 720, href: PNG });
    expect(bg.effects).toEqual({});
    expect(laptop).toMatchObject({ role: 'subject', name: 'Laptop', x: 0, y: 0, width: 1280, height: 720, blend: 'normal', opacity: 1 });
    expect(laptop.effects.shadow).toEqual({ dx: 0, dy: 22, blur: 36, color: '#020914', opacity: 0.72 });

    const [title] = texts(doc.layers);
    expect(title).toMatchObject({ fontFamily: 'Montserrat', fontWeight: 900, italic: false, uppercase: false, fill: '#ffd600', x: 72, y: 242 });
    expect(title.lines).toEqual([
      { text: '10', dx: 0, dy: 0, fontSize: 156, letterSpacing: -3, anchor: 'start' },
      { text: 'ASTUCES', dx: 0, dy: 130, fontSize: 98, letterSpacing: -1, anchor: 'start' },
      { text: 'GIT', dx: 0, dy: 286, fontSize: 156, letterSpacing: -2, anchor: 'start' },
    ]);
    expect(title.effects.shadow).toEqual({ dx: 0, dy: 10, blur: 28, color: '#020814', opacity: 0.65 });
    expect(title.name).toBe('10 ASTUCES GIT');
    for (const l of doc.layers) {
      expect(l.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(l).toMatchObject({ visible: true, locked: false, scaleX: 1, scaleY: 1, rotation: 0 });
    }
  });

  it('decomposed.svg → font from CSS class, blur-then-offset shadow, filter on the <use>', () => {
    const doc = parseSvgLayers(fixture('decomposed.svg'));
    expect(doc.layers.map((l) => l.kind)).toEqual(['image', 'image', 'text']);
    const [bg, laptop] = images(doc.layers);
    expect(bg).toMatchObject({ role: 'background', name: 'Background' });
    expect(laptop).toMatchObject({ role: 'subject', name: 'Laptop' });
    expect(laptop.effects.shadow).toEqual({ dx: -6, dy: 16, blur: 32, color: '#02070e', opacity: 0.8 });

    const [title] = texts(doc.layers);
    expect(title).toMatchObject({ fontFamily: 'Montserrat', fontWeight: 900, fill: '#ffd500', x: 72, y: 242 });
    expect(title.lines.map((l) => l.text)).toEqual(['10', 'ASTUCES', 'GIT']);
    expect(title.lines[2]).toMatchObject({ dx: 1, dy: 287, fontSize: 162, letterSpacing: -2 });
    expect(title.effects.shadow).toEqual({ dx: 4, dy: 8, blur: 16, color: '#020810', opacity: 0.72 });
  });
});

describe('parseSvgLayers: inline cases', () => {
  it('falls back to width/height attributes, then 1280×720', () => {
    expect(parseSvgLayers('<svg xmlns="http://www.w3.org/2000/svg" width="640px" height="360"/>')).toMatchObject({ width: 640, height: 360 });
    expect(parseSvgLayers('<svg xmlns="http://www.w3.org/2000/svg"/>')).toMatchObject({ width: 1280, height: 720, layers: [] });
  });

  it('composes translate / scale / matrix and use x/y', () => {
    const doc = parseSvgLayers(
      svg(
        `<image href="${PNG}" width="1280" height="720"/>
         <g id="layer-cat-face" transform="translate(100, 50) scale(2)">
           <image href="${PNG}" x="10" y="5" width="100" height="50"/>
         </g>
         <g transform="matrix(0.5 0 0 0.5 20 30)"><use xlink:href="#dog" x="40" y="20"/></g>`,
        `<image id="dog" href="${PNG}" width="200" height="100"/>`,
      ),
    );
    const [bg, cat, dog] = images(doc.layers);
    expect(bg.role).toBe('background');
    expect(cat).toMatchObject({ name: 'Cat face', role: 'subject', x: 120, y: 60, width: 200, height: 100 });
    expect(dog).toMatchObject({ name: 'Dog', x: 40, y: 40, width: 100, height: 50 });
  });

  it('a full-canvas image that is not bottom-most is a subject; names stay unique', () => {
    const doc = parseSvgLayers(svg(`<text x="0" y="40">Hi</text><image href="${PNG}" width="1280" height="720"/><image href="${PNG}" width="1280" height="720"/>`));
    expect(images(doc.layers).map((l) => [l.role, l.name])).toEqual([
      ['subject', 'Subject'],
      ['subject', 'Subject 2'],
    ]);
  });

  it('gradient fill, stroke, opacity, blend, uppercase, italic, anchor', () => {
    const doc = parseSvgLayers(
      svg(
        `<g id="title-big-promo" opacity="0.5" style="mix-blend-mode:screen">
           <text x="640" y="300" font-family="Anton, Impact" font-weight="400" font-size="120" font-style="italic"
             text-anchor="middle" fill="url(#g)" stroke="black" stroke-width="12" paint-order="stroke"
             style="text-transform: uppercase; letter-spacing: 0.1em">Promo <tspan>now</tspan></text>
         </g>`,
        `<linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" style="stop-color: rgb(255, 128, 0)"/></linearGradient>`,
      ),
    );
    const [t] = texts(doc.layers);
    expect(t).toMatchObject({
      name: 'Big promo',
      fontFamily: 'Anton',
      fontWeight: 400,
      italic: true,
      uppercase: true,
      opacity: 0.5,
      blend: 'screen',
      fill: { gradient: ['#ffffff', '#ff8000'], angle: 90 },
    });
    // stroke-width 12 → 6 visible outside the glyphs
    expect(t.effects.stroke).toEqual({ color: '#000000', width: 6 });
    expect(t.lines).toEqual([{ text: 'Promo now', dx: 0, dy: 0, fontSize: 120, letterSpacing: 12, anchor: 'middle' }]);
  });

  it('splits lines on positioned tspans and separates differently styled texts', () => {
    const doc = parseSvgLayers(
      svg(
        `<g><text x="50" y="100" font-size="80" fill="#f00"><tspan x="50" y="100">ONE</tspan><tspan x="50" dy="90" font-size="60">TWO</tspan></text>
         <text x="50" y="400" font-size="40" fill="#0f0">other</text></g>`,
      ),
    );
    const [a, b] = texts(doc.layers);
    expect(a.lines).toEqual([
      { text: 'ONE', dx: 0, dy: 0, fontSize: 80, letterSpacing: 0, anchor: 'start' },
      { text: 'TWO', dx: 0, dy: 90, fontSize: 60, letterSpacing: 0, anchor: 'start' },
    ]);
    expect(a.fill).toBe('#ff0000');
    expect(b).toMatchObject({ fill: '#00ff00', x: 50, y: 400, name: 'other' });
  });

  it('feMorphology dilate → stroke, blur + flood without offset → glow', () => {
    const doc = parseSvgLayers(
      svg(
        `<g id="layer-sticker" filter="url(#outline)"><image href="${PNG}" x="10" y="10" width="100" height="100"/></g>
         <g id="layer-neon" filter="url(#glow)"><text x="10" y="10" fill="cyan">NEON</text></g>`,
        `<filter id="outline"><feMorphology in="SourceAlpha" operator="dilate" radius="6"/><feFlood flood-color="white"/><feComposite operator="in" in2="x"/><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>
         <filter id="glow"><feGaussianBlur stdDeviation="10"/><feFlood flood-color="#0ff" flood-opacity="0.8"/><feComposite operator="in"/></filter>`,
      ),
    );
    expect(images(doc.layers)[0].effects).toEqual({ stroke: { width: 6, color: '#ffffff' } });
    expect(texts(doc.layers)[0].effects).toEqual({ glow: { color: '#00ffff', opacity: 0.8, blur: 20 } });
    expect(texts(doc.layers)[0].name).toBe('Neon');
  });

  it('vector shapes → needsRaster group with referenced defs; full-canvas rect at the bottom = background', () => {
    const doc = parseSvgLayers(
      svg(
        `<rect width="100%" height="100%" fill="#123456"/>
         <g id="layer-badge" filter="url(#sh)"><circle cx="100" cy="100" r="50" fill="url(#grad)"/><text x="80" y="110" fill="#fff">NEW</text></g>`,
        `<filter id="sh"><feDropShadow dx="2" dy="2" stdDeviation="3"/></filter><linearGradient id="grad"><stop stop-color="red"/></linearGradient><linearGradient id="unused"/>`,
      ),
    );
    expect(doc.layers.map((l) => l.kind)).toEqual(['image', 'image', 'text']);
    const [bg, badge] = doc.layers as ParsedRasterLayer[];
    expect(bg).toMatchObject({ needsRaster: true, role: 'background', name: 'Background', width: 1280, height: 720 });
    expect(badge).toMatchObject({ needsRaster: true, role: 'element', name: 'Badge', x: 0, y: 0, effects: {} });
    expect(badge.svg).toContain('<circle');
    expect(badge.svg).toContain('id="sh"');
    expect(badge.svg).toContain('id="grad"');
    expect(badge.svg).not.toContain('id="unused"');
    expect(badge.svg).not.toContain('NEW'); // the text stays an editable layer
    expect(badge.svg).toContain('viewBox="0 0 1280 720"');
    // The markup must be standalone, parseable SVG.
    expect(new DOMParser().parseFromString(badge.svg, 'image/svg+xml').documentElement.localName).toBe('svg');
  });

  it('throws on garbage', () => {
    expect(() => parseSvgLayers('definitely not svg <<')).toThrow();
    expect(() => parseSvgLayers('<html><body/></html>')).toThrow();
  });
});

describe('normalizeColor', () => {
  it('normalizes common notations', () => {
    expect(normalizeColor('#ABC')).toBe('#aabbcc');
    expect(normalizeColor('#FFD600')).toBe('#ffd600');
    expect(normalizeColor('#11223344')).toBe('#112233');
    expect(normalizeColor('rgb(255, 0, 128)')).toBe('#ff0080');
    expect(normalizeColor('rgba(100%,0%,0%,0.5)')).toBe('#ff0000');
    expect(normalizeColor('White')).toBe('#ffffff');
    expect(normalizeColor(undefined)).toBe('#000000');
    expect(normalizeColor('hsl(0 100% 50%)')).toBe('hsl(0 100% 50%)');
  });
});

describe('dataUrlToBlob', () => {
  it('decodes base64 and percent-encoded payloads', async () => {
    const png = dataUrlToBlob(PNG);
    expect(png.type).toBe('image/png');
    const bytes = new Uint8Array(await png.arrayBuffer());
    expect([...bytes.slice(1, 4)].map((c) => String.fromCharCode(c)).join('')).toBe('PNG');

    const txt = dataUrlToBlob('data:image/svg+xml,%3Csvg%2F%3E');
    expect(txt.type).toBe('image/svg+xml');
    expect(await txt.text()).toBe('<svg/>');
    expect(() => dataUrlToBlob('https://example.com/a.png')).toThrow();
  });
});

describe('svgToDoc', () => {
  const stubDeps = () => ({
    dataUrlToBlob: vi.fn(() => new Blob(['x'], { type: 'image/png' })),
    // Pretend every subject is 1280×720 with visible pixels in (128,72)-(640,432).
    trimTransparent: vi.fn(async () => ({ blob: new Blob(['t']), sx: 128, sy: 72, sw: 512, sh: 360, naturalWidth: 1280, naturalHeight: 720 })),
    rasterizeSvg: vi.fn(async () => new Blob(['r'], { type: 'image/png' })),
  });

  it('decodes, trims subjects (never the background) and keeps text', async () => {
    const deps = stubDeps();
    const doc = await svgToDoc(fixture('generated.svg'), { deps });
    expect(doc).toMatchObject({ version: 1, width: 1280, height: 720 });
    expect(doc.layers.map((l) => l.kind)).toEqual(['image', 'image', 'text']);
    const [bg, laptop] = doc.layers;
    expect(bg).toMatchObject({ role: 'background', x: 0, y: 0, width: 1280, height: 720 });
    expect(laptop).toMatchObject({ role: 'subject', x: 128, y: 72, width: 512, height: 360 });
    expect(deps.trimTransparent).toHaveBeenCalledTimes(1);
    expect(deps.dataUrlToBlob).toHaveBeenCalledTimes(2);
    expect('href' in bg).toBe(false);
  });

  it('rasterizes vector groups at 2× and trims them', async () => {
    const deps = stubDeps();
    const doc = await svgToDoc(svg(`<image href="${PNG}" width="1280" height="720"/><g id="layer-arrow"><path d="M0 0L10 10"/></g>`), { deps });
    expect(deps.rasterizeSvg).toHaveBeenCalledWith(expect.stringContaining('<path'), 1280, 720, 2);
    expect(doc.layers[1]).toMatchObject({ kind: 'image', role: 'element', name: 'Arrow', x: 128, width: 512 });
    expect('svg' in doc.layers[1]).toBe(false);
  });

  it('drops fully transparent and failing layers', async () => {
    const deps = stubDeps();
    deps.trimTransparent.mockResolvedValueOnce({ blob: new Blob([]), sx: 0, sy: 0, sw: 0, sh: 0, naturalWidth: 1, naturalHeight: 1 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const doc = await svgToDoc(
      svg(`<image href="${PNG}" width="1280" height="720"/><image href="${PNG}" x="5" width="10" height="10"/><image href="https://x.test/a.png" width="9" height="9"/><text y="10">Ok</text>`),
      { deps },
    );
    expect(doc.layers.map((l) => l.kind)).toEqual(['image', 'text']);
    warn.mockRestore();
  });

  it('falls back to a single background layer on garbage or empty SVG', async () => {
    const fallback = new Blob(['flat'], { type: 'image/png' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const input of ['garbage', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080"/>']) {
      const doc = await svgToDoc(input, { fallback, deps: stubDeps() });
      expect(doc.layers).toHaveLength(1);
      expect(doc.layers[0]).toMatchObject({ kind: 'image', role: 'background', name: 'Background', x: 0, y: 0, blob: fallback });
    }
    expect((await svgToDoc('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080"/>', { fallback, deps: stubDeps() })).width).toBe(1920);
    await expect(svgToDoc('garbage', { deps: stubDeps() })).rejects.toThrow();
    warn.mockRestore();
  });
});
