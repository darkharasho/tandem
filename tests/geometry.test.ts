import { describe, expect, it } from 'vitest';
import { boundsOf, routeAll, routeEdge } from '../src/diagram/geometry';
import { SHAPES } from '../src/diagram/shapes';
import { SHAPES as SHAPE_NAMES } from '../shared/diagram';

const box = (x: number, y: number, w = 100, h = 50) => ({ x, y, w, h });
const start = (d: string) => d.match(/^M([-\d.]+),([-\d.]+)/)!.slice(1).map(Number);
const end = (d: string) => d.match(/ ([-\d.]+),([-\d.]+)$/)!.slice(1).map(Number);

describe('routeEdge', () => {
  it('goes right-side to left-side for a forward LR edge', () => {
    const r = routeEdge(box(0, 0), box(300, 0), 'LR');
    expect(start(r.d)).toEqual([50, 0]);
    expect(end(r.d)).toEqual([250, 0]);
    expect(r.mid).toEqual({ x: 150, y: 0 });
  });

  it('uses top/bottom when the other node is mostly below', () => {
    const r = routeEdge(box(0, 0), box(20, 300), 'LR');
    expect(start(r.d)).toEqual([0, 25]);
    expect(end(r.d)).toEqual([20, 275]);
  });

  it('flips sides when the target is to the left but far off-row', () => {
    const r = routeEdge(box(300, 0), box(0, 400), 'LR');
    expect(start(r.d)).toEqual([300, 25]);
    expect(end(r.d)).toEqual([0, 375]);
  });

  it('loops a back-edge underneath in LR', () => {
    const r = routeEdge(box(600, 0), box(0, 10), 'LR');
    expect(start(r.d)).toEqual([600, 25]);
    expect(end(r.d)).toEqual([0, 35]);
    expect(r.mid.y).toBeGreaterThan(35);
  });

  it('loops a back-edge to the right in TB', () => {
    const r = routeEdge(box(0, 600), box(10, 0), 'TB');
    expect(start(r.d)).toEqual([50, 600]);
    expect(end(r.d)).toEqual([60, 0]);
    expect(r.mid.x).toBeGreaterThan(60);
  });
});

describe('boundsOf', () => {
  it('covers boxes and points with a margin', () => {
    expect(boundsOf([box(0, 0)], [{ x: 200, y: 100 }], 10)).toEqual({ x: -60, y: -35, w: 270, h: 145 });
    expect(boundsOf([], [], 10)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });
});

describe('shape registry', () => {
  it('has a definition for every shape name, each producing a path and a sane size', () => {
    for (const name of SHAPE_NAMES) {
      const s = SHAPES[name];
      expect(s, name).toBeDefined();
      const size = s.size(80, { sub: true, icon: true });
      expect(size.w, name).toBeGreaterThan(50);
      expect(size.h, name).toBeGreaterThan(30);
      expect(s.path(size.w, size.h), name).toMatch(/^M/);
      expect(s.path(size.w, size.h), name).not.toMatch(/NaN|undefined/);
      expect(s.labelWidth(size.w, { icon: true }), name).toBeGreaterThan(20);
    }
  });
});

describe('routeAll', () => {
  const start = (d: string) => d.match(/^M([-\d.]+),([-\d.]+)/)!.slice(1).map(Number);
  const end = (d: string) => d.match(/ ([-\d.]+),([-\d.]+)$/)!.slice(1).map(Number);

  it('spreads ends that share a side, ordered to avoid crossings', () => {
    const boxes = new Map([
      ['hub', box(0, 0, 100, 60)],
      ['up', box(300, -200)],
      ['down', box(300, 200)],
    ]);
    const [toDown, toUp] = routeAll([{ from: 'hub', to: 'down' }, { from: 'hub', to: 'up' }], boxes, 'LR');
    // Both leave the right side; the one going up leaves higher.
    expect(start(toUp!.d)[0]).toBe(50);
    expect(start(toDown!.d)[0]).toBe(50);
    expect(start(toUp!.d)[1]).toBeLessThan(start(toDown!.d)[1]);
  });

  it('separates an incoming and an outgoing edge on the same side', () => {
    const boxes = new Map([
      ['a', box(0, 0)],
      ['b', box(300, 0)],
      ['c', box(600, 160)],
    ]);
    const [ab, ca] = routeAll([{ from: 'a', to: 'b' }, { from: 'c', to: 'a' }], boxes, 'LR');
    expect(start(ab!.d)).not.toEqual(end(ca!.d));
  });

  it('returns null for edges with missing nodes or self-loops', () => {
    const boxes = new Map([['a', box(0, 0)]]);
    expect(routeAll([{ from: 'a', to: 'zzz' }, { from: 'a', to: 'a' }], boxes, 'LR')).toEqual([null, null]);
  });
});
