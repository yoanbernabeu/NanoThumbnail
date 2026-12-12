import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYER_BASE, type ImageLayer, type LayerDoc, type TextLayer } from '../../lib/layers/types';
import { buildLayerPatch, relines, reorderIndex, resize, summarizeDoc, textBBox, ToolError } from '../layers';

const image: ImageLayer = {
  ...DEFAULT_LAYER_BASE,
  id: 'bg',
  name: 'Background',
  kind: 'image',
  role: 'background',
  blob: new Blob(),
  width: 1280,
  height: 720,
};

const title: TextLayer = {
  ...DEFAULT_LAYER_BASE,
  id: 't1',
  name: 'Title',
  kind: 'text',
  x: 100,
  y: 200,
  lines: [
    { text: '10', dx: 0, dy: 0, fontSize: 100, letterSpacing: 0, anchor: 'start' },
    { text: 'ASTUCES', dx: 0, dy: 80, fontSize: 60, letterSpacing: 0, anchor: 'start' },
  ],
  fontFamily: 'Montserrat',
  fontWeight: 900,
  italic: false,
  uppercase: true,
  fill: '#ffffff',
  effects: { stroke: { color: '#000000', width: 8 } },
};

const doc: LayerDoc = { version: 1, width: 1280, height: 720, layers: [image, { ...image, id: 'p', name: 'Person', role: 'subject' }, title] };

describe('summarizeDoc', () => {
  it('lists layers bottom to top with sizes in document units', () => {
    const s = summarizeDoc({ ...doc, layers: [{ ...image, scaleX: 0.5, scaleY: 0.5 }, title] });
    expect(s.width).toBe(1280);
    expect(s.layers[0]).toMatchObject({ id: 'bg', index: 0, kind: 'image', role: 'background', width: 640, height: 360, scale: 0.5 });
    expect(s.layers[1]).toMatchObject({ id: 't1', kind: 'text', font: 'Montserrat', weight: 900, fill: '#ffffff', uppercase: true });
    expect(s.layers[1]).toHaveProperty('lines.1.text', 'ASTUCES');
  });

  it('gives a rough text bbox around all lines', () => {
    const box = textBBox(title)!;
    expect(box.x).toBe(100);
    expect(box.y).toBe(120); // first baseline 200 − 0.8 × 100
    expect(box.height).toBeCloseTo(80 + 12 + 80, 0);
    expect(box.width).toBeGreaterThan(200);
  });
});

describe('buildLayerPatch', () => {
  it('keeps existing line styles and stacks extra lines below', () => {
    const patch = buildLayerPatch(title, { layer_id: 't1', lines: ['5', 'TRUCS', 'GIT'] }) as Partial<TextLayer>;
    expect(patch.lines?.map((l) => [l.text, l.fontSize, l.dy])).toEqual([
      ['5', 100, 0],
      ['TRUCS', 60, 80],
      ['GIT', 60, 160],
    ]);
  });

  it('drops lines beyond the new count', () => {
    expect(relines(title.lines, ['ONE'])).toHaveLength(1);
  });

  it('rescales line gaps with new sizes', () => {
    const lines = resize(title.lines, [100, 120]);
    expect(lines[1].fontSize).toBe(120);
    expect(lines[1].dy).toBe(160);
  });

  it('validates fonts and snaps the weight', () => {
    expect(buildLayerPatch(title, { font: 'anton' })).toEqual({ fontFamily: 'Anton', fontWeight: 400 });
    expect(buildLayerPatch(title, { weight: 760 })).toEqual({ fontFamily: 'Montserrat', fontWeight: 800 });
    expect(() => buildLayerPatch(title, { font: 'Comic Sans' })).toThrow(/Unknown font.*Bebas Neue/);
  });

  it('sets fills and gradients', () => {
    expect(buildLayerPatch(title, { fill: '#FFD400' })).toEqual({ fill: '#ffd400' });
    expect(buildLayerPatch(title, { gradient: { from: '#fff', to: '#f00' } })).toEqual({ fill: { gradient: ['#fff', '#f00'], angle: 90 } });
    expect(() => buildLayerPatch(title, { fill: 'red' })).toThrow(ToolError);
    expect(() => buildLayerPatch(title, { fill: '#fff', gradient: { from: '#fff', to: '#000' } })).toThrow(/not both/);
  });

  it('merges, adds and removes effects', () => {
    const patch = buildLayerPatch(title, { stroke: { width: 12 }, shadow: { dy: 10 }, glow: null });
    expect(patch.effects).toEqual({
      stroke: { color: '#000000', width: 12 },
      shadow: { color: '#000000', opacity: 0.6, blur: 16, dx: 0, dy: 10 },
    });
    expect(buildLayerPatch(title, { stroke: null }).effects).toEqual({});
    expect(() => buildLayerPatch(title, { shadow: { size: 3 } })).toThrow(/Unknown shadow field/);
  });

  it('applies uniform scale and common fields', () => {
    expect(buildLayerPatch(image, { scale: 1.5, x: 10, visible: false, blend: 'screen' })).toEqual({
      scaleX: 1.5,
      scaleY: 1.5,
      x: 10,
      visible: false,
      blend: 'screen',
    });
  });

  it('rejects text fields on image layers, bad ranges and empty patches', () => {
    expect(() => buildLayerPatch(image, { lines: ['A'] })).toThrow(/only apply to text layers/);
    expect(() => buildLayerPatch(image, { opacity: 2 })).toThrow(/between 0 and 1/);
    expect(() => buildLayerPatch(image, { colour: '#fff' })).toThrow(/Unknown field/);
    expect(() => buildLayerPatch(image, { layer_id: 'bg' })).toThrow(/Nothing to change/);
    expect(() => buildLayerPatch(title, { lines: [] })).toThrow(/cannot be empty/);
  });
});

describe('reorderIndex', () => {
  it('maps named positions and clamps indexes', () => {
    expect(reorderIndex(doc, 'p', 'front')).toBe(2);
    expect(reorderIndex(doc, 'p', 'back')).toBe(0);
    expect(reorderIndex(doc, 'p', 'forward')).toBe(2);
    expect(reorderIndex(doc, 't1', 'forward')).toBe(2);
    expect(reorderIndex(doc, 'p', 'backward')).toBe(0);
    expect(reorderIndex(doc, 'p', 9)).toBe(2);
    expect(() => reorderIndex(doc, 'p', 'top')).toThrow(ToolError);
  });
});
