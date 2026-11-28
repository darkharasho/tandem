import type { Direction } from '../../shared/diagram';

/** A node box, centred on (x, y). */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Pt {
  x: number;
  y: number;
}

export interface Route {
  /** SVG path: one cubic Bézier. */
  d: string;
  /** Point halfway along the curve, for the label. */
  mid: Pt;
  /** Start, control points and end — a conservative hull for bounds. */
  hull: Pt[];
}

type Side = 'l' | 'r' | 't' | 'b';

export function sidePoint(b: Box, s: Side): Pt {
  switch (s) {
    case 'l':
      return { x: b.x - b.w / 2, y: b.y };
    case 'r':
      return { x: b.x + b.w / 2, y: b.y };
    case 't':
      return { x: b.x, y: b.y - b.h / 2 };
    case 'b':
      return { x: b.x, y: b.y + b.h / 2 };
  }
}

const horizontalAxis = (d: Direction) => d === 'LR' || d === 'RL';
const forward = (d: Direction) => (d === 'LR' || d === 'TB' ? 1 : -1);

function bezier(p0: Pt, c1: Pt, c2: Pt, p3: Pt): Route {
  const r = (n: number) => Math.round(n * 10) / 10;
  return {
    d: `M${r(p0.x)},${r(p0.y)} C${r(c1.x)},${r(c1.y)} ${r(c2.x)},${r(c2.y)} ${r(p3.x)},${r(p3.y)}`,
    mid: { x: (p0.x + 3 * c1.x + 3 * c2.x + p3.x) / 8, y: (p0.y + 3 * c1.y + 3 * c2.y + p3.y) / 8 },
    hull: [p0, c1, c2, p3],
  };
}

interface Plan {
  from: Side;
  to: Side;
  /** Backwards against the flow and roughly in line: swing around instead of cutting through. */
  loop: boolean;
}

/**
 * Picks the sides a connector leaves `a` and enters `b` through: whichever pair
 * faces the other node across the larger gap, so edges follow nodes naturally
 * as they're dragged. An edge running backwards against the diagram's flow (a
 * retry loop) leaves and enters underneath (or beside, for vertical flows).
 */
export function chooseSides(a: Box, b: Box, dir: Direction): Plan {
  const horiz = horizontalAxis(dir);
  const sign = forward(dir);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const along = (horiz ? dx : dy) * sign;
  const across = Math.abs(horiz ? dy : dx);
  const span = horiz ? (a.h + b.h) / 2 : (a.w + b.w) / 2;
  if (along < -(horiz ? a.w : a.h) / 2 && across < span + 40) {
    return horiz ? { from: 'b', to: 'b', loop: true } : { from: 'r', to: 'r', loop: true };
  }
  const gapX = Math.abs(dx) - (a.w + b.w) / 2;
  const gapY = Math.abs(dy) - (a.h + b.h) / 2;
  // A small bias toward the diagram's own axis keeps near-diagonal edges tidy.
  const useHoriz = horiz ? gapX >= gapY - 24 : gapX > gapY + 24;
  if (useHoriz) return dx >= 0 ? { from: 'r', to: 'l', loop: false } : { from: 'l', to: 'r', loop: false };
  return dy >= 0 ? { from: 'b', to: 't', loop: false } : { from: 't', to: 'b', loop: false };
}

const NORMAL: Record<Side, Pt> = { l: { x: -1, y: 0 }, r: { x: 1, y: 0 }, t: { x: 0, y: -1 }, b: { x: 0, y: 1 } };

/** A point on side `s`, shifted `offset` along it (ports spread out when a side is shared). */
function port(b: Box, s: Side, offset: number): Pt {
  const p = sidePoint(b, s);
  return s === 'l' || s === 'r' ? { x: p.x, y: p.y + offset } : { x: p.x + offset, y: p.y };
}

function build(a: Box, b: Box, plan: Plan, offA: number, offB: number): Route {
  const p0 = port(a, plan.from, offA);
  const p3 = port(b, plan.to, offB);
  if (plan.loop) {
    const span = Math.abs(plan.from === 'b' ? p3.x - p0.x : p3.y - p0.y);
    const depth = 48 + span * 0.12;
    if (plan.from === 'b') {
      const y = Math.max(p0.y, p3.y) + depth;
      return bezier(p0, { x: p0.x, y }, { x: p3.x, y }, p3);
    }
    const x = Math.max(p0.x, p3.x) + depth;
    return bezier(p0, { x, y: p0.y }, { x, y: p3.y }, p3);
  }
  // Controls pull straight out of each side, so curves leave and arrive square-on.
  const n0 = NORMAL[plan.from];
  const n3 = NORMAL[plan.to];
  const dist = Math.abs(n0.x !== 0 ? p3.x - p0.x : p3.y - p0.y);
  const k = Math.max(24, dist * 0.45);
  return bezier(p0, { x: p0.x + n0.x * k, y: p0.y + n0.y * k }, { x: p3.x + n3.x * k, y: p3.y + n3.y * k }, p3);
}

/** One connector on its own (ports centred). */
export function routeEdge(a: Box, b: Box, dir: Direction): Route {
  return build(a, b, chooseSides(a, b, dir), 0, 0);
}

const PORT_GAP = 16;

/**
 * Routes every edge, spreading the ends that share a node side so connectors
 * don't stack on one point. Ends are ordered by where their other node sits
 * along that side, which keeps neighbouring connectors from crossing.
 * Returns null for edges whose nodes are missing.
 */
export function routeAll(edges: { from: string; to: string }[], boxes: Map<string, Box>, dir: Direction): (Route | null)[] {
  const plans = edges.map((e) => {
    const a = boxes.get(e.from);
    const b = boxes.get(e.to);
    return a && b && e.from !== e.to ? { a, b, plan: chooseSides(a, b, dir) } : null;
  });

  type End = { edge: number; which: 'from' | 'to'; key: number };
  const bySide = new Map<string, End[]>();
  plans.forEach((p, i) => {
    if (!p) return;
    const add = (node: string, side: Side, which: 'from' | 'to', other: Box) => {
      const k = `${node}\u0000${side}`;
      const list = bySide.get(k) ?? [];
      list.push({ edge: i, which, key: side === 'l' || side === 'r' ? other.y : other.x });
      bySide.set(k, list);
    };
    add(edges[i].from, p.plan.from, 'from', p.b);
    add(edges[i].to, p.plan.to, 'to', p.a);
  });

  const offsets = plans.map(() => ({ from: 0, to: 0 }));
  for (const [k, ends] of bySide) {
    if (ends.length < 2) continue;
    const [node, side] = k.split('\u0000') as [string, Side];
    const box = boxes.get(node)!;
    const room = (side === 'l' || side === 'r' ? box.h : box.w) * 0.7;
    const gap = Math.min(PORT_GAP, room / (ends.length - 1));
    ends.sort((x, y) => x.key - y.key || x.edge - y.edge);
    ends.forEach((end, i) => (offsets[end.edge][end.which] = (i - (ends.length - 1) / 2) * gap));
  }

  return plans.map((p, i) => (p ? build(p.a, p.b, p.plan, offsets[i].from, offsets[i].to) : null));
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Top-left based bounding rect of boxes (centred) and loose points, plus a margin. */
export function boundsOf(boxes: Box[], points: Pt[], margin: number): Rect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const b of boxes) {
    x0 = Math.min(x0, b.x - b.w / 2);
    y0 = Math.min(y0, b.y - b.h / 2);
    x1 = Math.max(x1, b.x + b.w / 2);
    y1 = Math.max(y1, b.y + b.h / 2);
  }
  for (const p of points) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  if (!Number.isFinite(x0)) return { x: 0, y: 0, w: 1, h: 1 };
  return { x: x0 - margin, y: y0 - margin, w: x1 - x0 + margin * 2, h: y1 - y0 + margin * 2 };
}
