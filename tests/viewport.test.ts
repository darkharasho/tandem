import { describe, expect, it } from 'vitest';
import { MAX_ZOOM, MIN_ZOOM, clampZoom, panBy, screenToWorld, wheelZoomFactor, zoomAt } from '../src/lib/viewport';

describe('viewport math', () => {
  it('keeps the point under the cursor fixed while zooming', () => {
    const vp = { x: 120, y: -40, zoom: 0.8 };
    const before = screenToWorld(vp, 500, 300);
    const next = zoomAt(vp, 2, 500, 300);
    const after = screenToWorld(next, 500, 300);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it('clamps zoom', () => {
    expect(clampZoom(100)).toBe(MAX_ZOOM);
    expect(clampZoom(0)).toBe(MIN_ZOOM);
    expect(zoomAt({ x: 0, y: 0, zoom: 1 }, 99, 0, 0).zoom).toBe(MAX_ZOOM);
  });

  it('wheel up zooms in, wheel down zooms out, symmetric', () => {
    expect(wheelZoomFactor(-100)).toBeGreaterThan(1);
    expect(wheelZoomFactor(100)).toBeLessThan(1);
    expect(wheelZoomFactor(100) * wheelZoomFactor(-100)).toBeCloseTo(1);
  });

  it('pans', () => {
    expect(panBy({ x: 1, y: 2, zoom: 3 }, 10, -5)).toEqual({ x: 11, y: -3, zoom: 3 });
  });
});

import { revealViewport } from '../src/lib/viewport';

describe('revealViewport', () => {
  const vp = { x: 0, y: 0, zoom: 1 };
  it('leaves the view alone when the rect is visible', () => {
    expect(revealViewport(vp, { x: 100, y: 100, w: 200, h: 200 }, 1000, 800)).toBe(vp);
  });
  it('centres an offscreen rect at the current zoom', () => {
    expect(revealViewport(vp, { x: 2000, y: 0, w: 200, h: 200 }, 1000, 800)).toEqual({ zoom: 1, x: -1600, y: 300 });
  });
  it('zooms out to fit a rect that is too big', () => {
    const r = revealViewport(vp, { x: 0, y: 0, w: 1808, h: 200 }, 1000, 800);
    expect(r.zoom).toBeCloseTo(0.5);
  });
});

describe('visibleWorld', () => {
  it('is the world rect between the canvas corners', async () => {
    const { visibleWorld, screenToWorld } = await import('../src/lib/viewport');
    const vp = { x: 100, y: 50, zoom: 2 };
    const tl = screenToWorld(vp, 0, 0);
    const br = screenToWorld(vp, 800, 600);
    expect(visibleWorld(vp, { w: 800, h: 600 })).toEqual({ x: tl.x, y: tl.y, w: br.x - tl.x, h: br.y - tl.y });
    expect(visibleWorld(vp, { w: 800, h: 600 })).toEqual({ x: -50, y: -25, w: 400, h: 300 });
  });
});
