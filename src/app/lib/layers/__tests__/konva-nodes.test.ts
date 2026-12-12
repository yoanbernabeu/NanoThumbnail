import { describe, expect, it } from 'vitest';
import { distanceTransform, outlineCoverage, outlineRadiusPx } from '../assets';
import { resolveFace } from '../font-loader';
import { anchorOffset, blendToComposite, gradientPoints, lineText, pickPixelRatio, unionRects, visualAdvance } from '../konva-nodes';

describe('gradientPoints', () => {
  const box = { x: 10, y: 20, width: 200, height: 100 };

  it('90° runs top → bottom through the center', () => {
    const { start, end } = gradientPoints(90, box);
    expect(start.x).toBeCloseTo(110);
    expect(start.y).toBeCloseTo(20);
    expect(end.x).toBeCloseTo(110);
    expect(end.y).toBeCloseTo(120);
  });

  it('0° runs left → right, 180° the other way', () => {
    const a = gradientPoints(0, box);
    expect(a.start).toEqual({ x: 10, y: 70 });
    expect(a.end).toEqual({ x: 210, y: 70 });
    const b = gradientPoints(180, box);
    expect(b.start.x).toBeCloseTo(210);
    expect(b.end.x).toBeCloseTo(10);
  });

  it('diagonals reach the corners (CSS gradient length)', () => {
    const { start, end } = gradientPoints(45, { x: 0, y: 0, width: 100, height: 100 });
    // Projections of the corners (0,0) and (100,100) onto the gradient line are its ends.
    const len = Math.hypot(end.x - start.x, end.y - start.y);
    expect(len).toBeCloseTo(100 * Math.SQRT2);
    expect(start.x).toBeCloseTo(0);
    expect(start.y).toBeCloseTo(0);
  });

  it('handles an empty box', () => {
    const { start, end } = gradientPoints(30, { x: 5, y: 5, width: 0, height: 0 });
    expect(start).toEqual(end);
  });
});

describe('text helpers', () => {
  it('anchorOffset', () => {
    expect(anchorOffset(100, 'start')).toBe(0);
    expect(anchorOffset(100, 'middle')).toBe(50);
    expect(anchorOffset(100, 'end')).toBe(100);
  });

  it('visualAdvance drops the trailing letter spacing only when the canvas applied it', () => {
    expect(visualAdvance(110, 'ABC', 5, true)).toBe(105);
    expect(visualAdvance(110, 'ABC', 5, false)).toBe(110);
    expect(visualAdvance(110, 'ABC', -4, true)).toBe(114);
    expect(visualAdvance(0, '', 5, true)).toBe(0);
  });

  it('lineText uppercases French accents', () => {
    expect(lineText('déjà vu', true)).toBe('DÉJÀ VU');
    expect(lineText('déjà vu', false)).toBe('déjà vu');
  });

  it('unionRects', () => {
    expect(unionRects([])).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(
      unionRects([
        { x: 0, y: -50, width: 100, height: 60 },
        { x: -20, y: 20, width: 50, height: 30 },
      ]),
    ).toEqual({ x: -20, y: -50, width: 120, height: 100 });
  });

  it('blendToComposite', () => {
    expect(blendToComposite('normal')).toBe('source-over');
    expect(blendToComposite('multiply')).toBe('multiply');
  });
});

describe('pickPixelRatio', () => {
  it('defaults to 1 without images', () => {
    expect(pickPixelRatio([])).toBe(1);
  });

  it('follows the largest displayed image', () => {
    expect(
      pickPixelRatio([
        { nativeWidth: 2560, nativeHeight: 1440, displayWidth: 1280, displayHeight: 720 },
        // Small element, very dense: must not drive the ratio.
        { nativeWidth: 1024, nativeHeight: 1024, displayWidth: 200, displayHeight: 200 },
      ]),
    ).toBe(2);
  });

  it('takes the scale into account and clamps to 1..3', () => {
    expect(pickPixelRatio([{ nativeWidth: 1024, nativeHeight: 1024, displayWidth: 2048, displayHeight: 2048 }])).toBe(1);
    expect(pickPixelRatio([{ nativeWidth: 8000, nativeHeight: 4500, displayWidth: 1280, displayHeight: 720 }])).toBe(3);
    expect(pickPixelRatio([{ nativeWidth: 1600, nativeHeight: 900, displayWidth: 1280, displayHeight: 720 }])).toBe(1.25);
  });

  it('ignores degenerate entries', () => {
    expect(pickPixelRatio([{ nativeWidth: 0, nativeHeight: 0, displayWidth: 1280, displayHeight: 720 }])).toBe(1);
  });
});

describe('sticker outline math', () => {
  it('distanceTransform gives squared Euclidean distances', () => {
    const w = 7;
    const h = 5;
    const inside = new Uint8Array(w * h);
    inside[2 * w + 3] = 1; // single pixel at (3, 2)
    const d = distanceTransform(inside, w, h);
    expect(d[2 * w + 3]).toBe(0);
    expect(d[2 * w + 4]).toBe(1);
    expect(d[0]).toBe(9 + 4);
    expect(d[4 * w + 6]).toBe(9 + 4);
  });

  it('distanceTransform without any inside pixel stays far', () => {
    const d = distanceTransform(new Uint8Array(9), 3, 3);
    expect(d.every((v) => v > 1e10)).toBe(true);
  });

  it('outlineCoverage antialiases the edge over one pixel', () => {
    expect(outlineCoverage(0, 4)).toBe(1);
    expect(outlineCoverage(16, 4)).toBe(0.5);
    expect(outlineCoverage(25, 4)).toBe(0);
  });

  it('outlineRadiusPx converts document units to bitmap pixels', () => {
    expect(outlineRadiusPx({ width: 500, height: 500 }, 1000, 1000, 8)).toBe(16);
  });
});

describe('resolveFace', () => {
  it('snaps onto shipped weights and italic files', () => {
    expect(resolveFace({ family: 'Montserrat', weight: 600 })).toEqual({ family: 'Montserrat', weight: 700, italic: false });
    expect(resolveFace({ family: 'Inter', weight: 800, italic: true })?.italic).toBe(true);
    expect(resolveFace({ family: 'Anton', weight: 900, italic: true })).toEqual({ family: 'Anton', weight: 400, italic: false });
    expect(resolveFace({ family: 'Comic Sans', weight: 400 })).toBeUndefined();
  });
});
