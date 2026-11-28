import { describe, expect, it } from 'vitest';
import {
  ITEM_MIN,
  MIN_H,
  MIN_W,
  STICKY_MIN,
  fitFrame,
  growFrame,
  moveFrames,
  placeNew,
  pressSelection,
  raiseOrder,
  resizeFrame,
  zIndexMap,
  zIndexOf,
} from '../src/lib/frames';

const f = { x: 10, y: 20, w: 400, h: 300 };

describe('frames', () => {
  it('moves every frame by the same delta, rounded', () => {
    expect(moveFrames({ a: f, b: { ...f, x: 0 } }, 5.4, -10.6)).toEqual({
      a: { x: 15, y: 9, w: 400, h: 300 },
      b: { x: 5, y: 9, w: 400, h: 300 },
    });
  });

  it('resizes only along the grabbed edge, with a minimum', () => {
    expect(resizeFrame(f, 'r', 50, 999)).toEqual({ ...f, w: 450 });
    expect(resizeFrame(f, 'b', 999, 50)).toEqual({ ...f, h: 350 });
    expect(resizeFrame(f, 'rb', -9999, -9999)).toEqual({ ...f, w: MIN_W, h: MIN_H });
  });

  it('resizes to a caller-supplied minimum (items and stickies)', () => {
    expect(resizeFrame(f, 'rb', -9999, -9999, ITEM_MIN)).toEqual({ ...f, w: ITEM_MIN.w, h: ITEM_MIN.h });
    expect(resizeFrame(f, 'rb', -9999, -9999, STICKY_MIN)).toEqual({ ...f, w: STICKY_MIN.w, h: STICKY_MIN.h });
    expect(resizeFrame(f, 'r', 50, 0, ITEM_MIN)).toEqual({ ...f, w: 450 });
  });

  it('orders cards and items on one stack', () => {
    expect(raiseOrder(['a', 'b'], ['a', 'b', 'c', 'd'], [])).toEqual(['a', 'b', 'c', 'd']);
    expect(raiseOrder(['a', 'b'], ['a', 'b', 'c'], ['a', 'c'])).toEqual(['b', 'a', 'c']);
    expect(raiseOrder(['x', 'a', 'b'], ['a', 'b'], ['b'])).toEqual(['a', 'b']);
    const order = ['a', 'b'];
    expect(raiseOrder(order, ['a', 'b'], [])).toEqual(order);
    expect(zIndexOf(['a', 'b'], 'a')).toBe(1);
    expect(zIndexOf(['a', 'b'], 'b')).toBe(2);
    expect(zIndexOf(['a', 'b'], 'z')).toBe(3);
    const z = zIndexMap(['a', 'b', 'a']);
    expect([z('a'), z('b'), z('z')]).toEqual([1, 2, 4]);
  });

  it('fits to content plus header', () => {
    expect(fitFrame(f, { w: 200, h: 500 }, 32)).toEqual({ ...f, w: 200, h: 532 });
    expect(fitFrame(f, { w: 20, h: 500 }, 32)).toMatchObject({ w: MIN_W });
    expect(fitFrame(f, { w: 640, h: 10 }, 32)).toEqual({ ...f, w: 640, h: MIN_H });
    expect(fitFrame(f, { w: 99999, h: 99999 }, 32)).toMatchObject({ w: 2400, h: 2400 });
  });

  it('grows height only, never shrinks', () => {
    expect(growFrame(f, 400, 34)).toEqual({ ...f, h: 434 });
    expect(growFrame(f, 100, 34)).toBe(f);
    expect(growFrame(f, 99999, 34).h).toBe(2400);
  });

  it('selects on press', () => {
    expect(pressSelection([], 'a', false)).toEqual(['a']);
    expect(pressSelection(['a', 'b'], 'b', false)).toEqual(['a', 'b']);
    expect(pressSelection(['a', 'b'], 'c', false)).toEqual(['c']);
    expect(pressSelection(['a'], 'b', true)).toEqual(['a', 'b']);
    expect(pressSelection(['a', 'b'], 'a', true)).toEqual(['b']);
  });

  it('places new cards centred, nudging repeats', () => {
    expect(placeNew({ x: 0, y: 0 }, { w: 200, h: 100 }, 0)).toEqual({ x: -100, y: -50, w: 200, h: 100 });
    expect(placeNew({ x: 0, y: 0 }, { w: 200, h: 100 }, 1)).toEqual({ x: -72, y: -22, w: 200, h: 100 });
    expect(placeNew({ x: 0, y: 0 }, { w: 200, h: 100 }, 6)).toEqual({ x: -100, y: -50, w: 200, h: 100 });
  });
});
