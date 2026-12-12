import { describe, expect, it } from 'vitest';
import {
  aspectMismatch,
  closestAspectRatio,
  coverCrop,
  elementInsertIndex,
  isolatedDoc,
  layerBox,
  mapBoxToDoc,
  nameFromDescription,
  pickFreeThird,
  placeElement,
  replaceLayer,
} from '../layer-ai';
import { DEFAULT_LAYER_BASE, type ImageLayer, type ImageRole, type Layer, type LayerDoc, type TextLayer } from '../types';

const blob = new Blob([]);
const img = (id: string, role: ImageRole, box: Partial<ImageLayer> = {}): ImageLayer => ({
  ...DEFAULT_LAYER_BASE,
  id,
  name: id,
  kind: 'image',
  role,
  blob,
  width: 100,
  height: 100,
  ...box,
});
const text = (id: string): TextLayer => ({
  ...DEFAULT_LAYER_BASE,
  id,
  name: id,
  kind: 'text',
  lines: [],
  fontFamily: 'Anton',
  fontWeight: 400,
  italic: false,
  uppercase: true,
  fill: '#fff',
});
const doc = (layers: Layer[]): LayerDoc => ({ version: 1, width: 1280, height: 720, layers });

describe('closestAspectRatio', () => {
  it('picks the supported ratio nearest to the doc', () => {
    expect(closestAspectRatio(1280, 720)).toBe('16:9');
    expect(closestAspectRatio(2752, 1536)).toBe('16:9');
    expect(closestAspectRatio(720, 1280)).toBe('9:16');
    expect(closestAspectRatio(1000, 1000)).toBe('1:1');
    expect(closestAspectRatio(1024, 768)).toBe('4:3');
    expect(closestAspectRatio(2560, 1080)).toBe('21:9');
  });
});

describe('mapBoxToDoc', () => {
  it('maps output pixels to doc units by ratio, not by assumed size', () => {
    const box = mapBoxToDoc({ sx: 688, sy: 384, sw: 1376, sh: 768 }, { width: 2752, height: 1536 }, { width: 1280, height: 720 });
    expect(box.x).toBeCloseTo(320);
    expect(box.y).toBeCloseTo(180);
    expect(box.width).toBeCloseTo(640);
    expect(box.height).toBeCloseTo(360);
  });

  it('rejects an output framed with another aspect', () => {
    expect(() => mapBoxToDoc({ sx: 0, sy: 0, sw: 10, sh: 10 }, { width: 1024, height: 1024 }, { width: 1280, height: 720 })).toThrow(/framing/);
  });

  it('tolerates the small aspect drift of real outputs', () => {
    expect(aspectMismatch(2752, 1536, 1280, 720)).toBeLessThan(0.01);
  });
});

describe('coverCrop', () => {
  it('crops the sides of a wider image', () => {
    expect(coverCrop(2752, 1536, 16 / 9)).toEqual({ sx: 11, sy: 0, sw: 2731, sh: 1536 });
  });
  it('crops top and bottom of a taller image', () => {
    expect(coverCrop(1000, 1000, 2)).toEqual({ sx: 0, sy: 250, sw: 1000, sh: 500 });
  });
  it('is a no-op at the exact aspect', () => {
    expect(coverCrop(1280, 720, 16 / 9)).toEqual({ sx: 0, sy: 0, sw: 1280, sh: 720 });
  });
});

describe('layerBox', () => {
  it('applies scale, including flips', () => {
    expect(layerBox({ x: 100, y: 50, width: 200, height: 100, scaleX: -1, scaleY: 2 })).toEqual({ x: -100, y: 50, width: 200, height: 200 });
  });
});

describe('element placement', () => {
  it('goes to the right third when the subject is on the left', () => {
    const d = doc([img('bg', 'background', { width: 1280, height: 720 }), img('host', 'subject', { x: 0, y: 100, width: 500, height: 620 })]);
    expect(pickFreeThird(d)).toBe('right');
    const box = placeElement(d, 400, 400);
    expect(box.height).toBeCloseTo(720 * 0.38);
    expect(box.width).toBeCloseTo(720 * 0.38);
    expect(box.x + box.width / 2).toBeCloseTo((1280 * 5) / 6);
    expect(box.y + box.height / 2).toBeCloseTo(360);
  });

  it('goes to the left third when the subject is on the right', () => {
    const d = doc([img('host', 'subject', { x: 800, y: 0, width: 480, height: 720 })]);
    expect(pickFreeThird(d)).toBe('left');
    const box = placeElement(d, 100, 100);
    expect(box.x + box.width / 2).toBeCloseTo(1280 / 6);
  });

  it('ignores backgrounds, elements and hidden subjects', () => {
    const d = doc([
      img('bg', 'background', { width: 1280, height: 720 }),
      img('arrow', 'element', { x: 900, width: 300, height: 300 }),
      img('ghost', 'subject', { x: 900, width: 300, height: 300, visible: false }),
    ]);
    expect(pickFreeThird(d)).toBe('right');
  });

  it('caps a wide element at 45% of the doc width and keeps it in frame', () => {
    const box = placeElement(doc([]), 1000, 100);
    expect(box.width).toBeCloseTo(1280 * 0.45);
    expect(box.height).toBeCloseTo((1280 * 0.45) / 10);
    expect(box.x + box.width).toBeLessThanOrEqual(1280);
    expect(box.x).toBeGreaterThanOrEqual(0);
  });
});

describe('elementInsertIndex', () => {
  it('inserts above the top-most image layer, below the titles', () => {
    expect(elementInsertIndex([img('bg', 'background'), img('host', 'subject'), text('t1'), text('t2')])).toBe(2);
  });
  it('stays above an image that sits over a text layer', () => {
    expect(elementInsertIndex([img('bg', 'background'), text('t1'), img('sticker', 'element'), text('t2')])).toBe(3);
  });
  it('goes at the bottom when there is no image layer', () => {
    expect(elementInsertIndex([text('t1')])).toBe(0);
    expect(elementInsertIndex([])).toBe(0);
  });
});

describe('nameFromDescription', () => {
  it('keeps the first three words, capitalised, without punctuation', () => {
    expect(nameFromDescription('  a big red arrow pointing left')).toBe('A big red');
    expect(nameFromDescription('“gold” trophy!')).toBe('Gold trophy');
    expect(nameFromDescription('éclair de feu')).toBe('Éclair de feu');
  });
  it('falls back to a generic name', () => {
    expect(nameFromDescription('  !! ')).toBe('Element');
  });
});

describe('immutable helpers', () => {
  it('replaceLayer keeps the other layers by reference', () => {
    const a = img('a', 'background');
    const b = img('b', 'subject');
    const t = text('t');
    const d = doc([a, b, t]);
    const b2 = { ...b, x: 42 };
    const next = replaceLayer(d, 'b', b2);
    expect(next).not.toBe(d);
    expect(next.layers[0]).toBe(a);
    expect(next.layers[1]).toBe(b2);
    expect(next.layers[2]).toBe(t);
    expect(d.layers[1]).toBe(b);
  });

  it('isolatedDoc renders the layer alone, clean, without touching it', () => {
    const b = img('b', 'subject', { opacity: 0.5, blend: 'multiply', visible: false, effects: { glow: { color: '#fff', opacity: 1, blur: 10 } } });
    const d = doc([img('a', 'background'), b]);
    const iso = isolatedDoc(d, b);
    expect(iso.layers).toHaveLength(1);
    expect(iso.layers[0]).toMatchObject({ id: 'b', effects: {}, opacity: 1, blend: 'normal', visible: true });
    expect(b.opacity).toBe(0.5);
    expect(d.layers).toHaveLength(2);
  });
});
