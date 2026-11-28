import type { ShapeName } from '../../shared/diagram';

/**
 * A diagram shape. All geometry is centred on (0, 0) in a w×h box; edges
 * attach to the midpoints of that box's sides, so a new shape only has to
 * draw itself and say how big it wants to be.
 */
export interface ShapeDef {
  /** Outline (filled and stroked). */
  path(w: number, h: number): string;
  /** Extra strokes drawn on top: a cylinder's rim, a note's fold… */
  detail?(w: number, h: number): string;
  /** Filled outline drawn underneath the main one (a stack's back page). */
  behind?(w: number, h: number): string;
  /** Size for a label of width `text` (px), optionally with a subtitle / icon. */
  size(text: number, opts: { sub: boolean; icon: boolean }): { w: number; h: number };
  /** Horizontal room available for the label, for truncation. */
  labelWidth(w: number, opts: { icon: boolean }): number;
  /** Centre of the label block (default 0, 0). */
  labelX?(w: number): number;
  labelY?(h: number): number;
  /** Slight tilt, for shapes that should feel hand-placed. */
  rotate?: number;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function roundRect(w: number, h: number, r: number): string {
  r = Math.min(r, w / 2, h / 2);
  const x = -w / 2;
  const y = -h / 2;
  return `M${x + r},${y}H${-x - r}A${r},${r} 0 0 1 ${-x},${y + r}V${-y - r}A${r},${r} 0 0 1 ${-x - r},${-y}H${x + r}A${r},${r} 0 0 1 ${x},${-y - r}V${y + r}A${r},${r} 0 0 1 ${x + r},${y}Z`;
}

const ICON_ROOM = 34;
const cardSize = (text: number, o: { sub: boolean; icon: boolean }, extra = 0) => ({
  w: Math.round(clamp(text + 44 + (o.icon ? ICON_ROOM : 0) + extra, 132, 300)),
  h: o.sub ? 64 : 48,
});
const cardLabel = (w: number, o: { icon: boolean }, inset = 0) => w - 32 - (o.icon ? ICON_ROOM : 0) - inset;

export const SHAPES: Record<ShapeName, ShapeDef> = {
  card: {
    path: (w, h) => roundRect(w, h, 12),
    size: (t, o) => cardSize(t, o),
    labelWidth: (w, o) => cardLabel(w, o),
  },
  pill: {
    path: (w, h) => roundRect(w, h, h / 2),
    size: (t, o) => ({ w: Math.round(clamp(t + 52 + (o.icon ? ICON_ROOM : 0), 108, 300)), h: o.sub ? 58 : 44 }),
    labelWidth: (w, o) => cardLabel(w, o, 16),
  },
  circle: {
    path: (w, h) => `M0,${-h / 2}A${w / 2},${h / 2} 0 1 1 0,${h / 2}A${w / 2},${h / 2} 0 1 1 0,${-h / 2}Z`,
    size: (t) => {
      const d = Math.round(clamp(t + 30, 76, 150));
      return { w: d, h: d };
    },
    labelWidth: (w) => w - 20,
  },
  diamond: {
    path: (w, h) => `M0,${-h / 2}Q${w * 0.04},${-h / 2 + h * 0.03} ${w / 2},0Q${w * 0.04},${h / 2 - h * 0.03} 0,${h / 2}Q${-w * 0.04},${h / 2 - h * 0.03} ${-w / 2},0Q${-w * 0.04},${-h / 2 + h * 0.03} 0,${-h / 2}Z`,
    size: (t, o) => {
      const w = Math.round(clamp(t * 1.7 + 40, 112, 260));
      return { w, h: Math.round(clamp(w * 0.72, 84, 150) + (o.sub ? 10 : 0)) };
    },
    labelWidth: (w) => w * 0.55,
  },
  hexagon: {
    path: (w, h) => {
      const k = Math.min(20, w / 6);
      return `M${-w / 2 + k},${-h / 2}H${w / 2 - k}L${w / 2},0L${w / 2 - k},${h / 2}H${-w / 2 + k}L${-w / 2},0Z`;
    },
    size: (t, o) => cardSize(t, o, 28),
    labelWidth: (w, o) => cardLabel(w, o, 34),
  },
  cylinder: {
    path: (w, h) => {
      const e = Math.min(12, h / 6);
      return `M${-w / 2},${-h / 2 + e}A${w / 2},${e} 0 0 1 ${w / 2},${-h / 2 + e}V${h / 2 - e}A${w / 2},${e} 0 0 1 ${-w / 2},${h / 2 - e}Z`;
    },
    detail: (w, h) => {
      const e = Math.min(12, h / 6);
      return `M${-w / 2},${-h / 2 + e}A${w / 2},${e} 0 0 0 ${w / 2},${-h / 2 + e}`;
    },
    size: (t, o) => ({ w: Math.round(clamp(t + 40, 96, 220)), h: o.sub ? 86 : 76 }),
    labelWidth: (w) => w - 24,
    labelY: () => 6,
  },
  document: {
    path: (w, h) =>
      `M${-w / 2 + 6},${-h / 2}H${w / 2 - 6}Q${w / 2},${-h / 2} ${w / 2},${-h / 2 + 6}V${h / 2 - 8}C${w / 4},${h / 2 + 7} ${-w / 4},${h / 2 - 14} ${-w / 2},${h / 2 - 3}V${-h / 2 + 6}Q${-w / 2},${-h / 2} ${-w / 2 + 6},${-h / 2}Z`,
    size: (t, o) => {
      const s = cardSize(t, o);
      return { w: s.w, h: s.h + 8 };
    },
    labelWidth: (w, o) => cardLabel(w, o),
    labelY: () => -3,
  },
  person: {
    // Head and shoulders in the top part, label underneath inside the box.
    path: (w, h) => {
      const top = -h / 2;
      const r = 13;
      const sw = Math.min(w - 8, 60) / 2;
      return `M0,${top + 2}a${r},${r} 0 1,0 0.01,0Z M${-sw},${top + 56}C${-sw},${top + 32} ${sw},${top + 32} ${sw},${top + 56}Z`;
    },
    size: (t, o) => ({ w: Math.round(clamp(t + 16, 72, 200)), h: o.sub ? 98 : 84 }),
    labelWidth: (w) => w - 4,
    labelY: (h) => h / 2 - (h > 90 ? 22 : 14),
  },
  note: {
    path: (w, h) => `M${-w / 2},${-h / 2}H${w / 2 - 16}L${w / 2},${-h / 2 + 16}V${h / 2}H${-w / 2}Z`,
    detail: (w, h) => `M${w / 2 - 16},${-h / 2}V${-h / 2 + 16}H${w / 2}`,
    size: (t, o) => ({ w: Math.round(clamp(t + 40, 140, 260)), h: o.sub ? 84 : 72 }),
    labelWidth: (w) => w - 34,
    rotate: -2,
  },
  parallelogram: {
    path: (w, h) => {
      const k = 16;
      return `M${-w / 2 + k},${-h / 2}H${w / 2}L${w / 2 - k},${h / 2}H${-w / 2}Z`;
    },
    size: (t, o) => cardSize(t, o, 30),
    labelWidth: (w, o) => cardLabel(w, o, 32),
  },
  cloud: {
    path: (w, h) => {
      const x = w / 2;
      const y = h / 2;
      return `M${-x * 0.62},${y * 0.82}C${-x * 1.08},${y * 0.82} ${-x * 1.06},${y * 0.02} ${-x * 0.66},${-y * 0.06}C${-x * 0.74},${-y * 0.82} ${-x * 0.06},${-y * 1.06} ${x * 0.08},${-y * 0.5}C${x * 0.3},${-y * 1.0} ${x * 0.92},${-y * 0.72} ${x * 0.7},${-y * 0.04}C${x * 1.08},${y * 0.08} ${x * 1.04},${y * 0.82} ${x * 0.6},${y * 0.82}Z`;
    },
    size: (t) => ({ w: Math.round(clamp(t + 70, 130, 280)), h: 80 }),
    labelWidth: (w) => w - 70,
    labelY: () => 8,
  },
  stack: {
    // Front page shifted down-left; `behind` draws the page peeking out top-right.
    path: (w, h) => shiftPath(roundRect(w - 8, h - 8, 10), -4, 4),
    behind: (w, h) => shiftPath(roundRect(w - 8, h - 8, 10), 4, -4),
    size: (t, o) => {
      const s = cardSize(t, o, 8);
      return { w: s.w, h: s.h + 8 };
    },
    labelWidth: (w, o) => cardLabel(w, o, 8),
    labelX: () => -4,
    labelY: () => 4,
  },
};

/** Translates every absolute coordinate pair in a path made by roundRect (M/H/V/A only). */
function shiftPath(d: string, dx: number, dy: number): string {
  return d
    .replace(/([MA])([^A-Z]*)/g, (_m, cmd: string, args: string) => {
      const n = args.split(/[ ,]+/).filter(Boolean).map(Number);
      if (cmd === 'M') return `M${n[0] + dx},${n[1] + dy}`;
      // A rx,ry rot large sweep x,y
      return `A${n[0]},${n[1]} ${n[2]} ${n[3]} ${n[4]} ${n[5] + dx},${n[6] + dy}`;
    })
    .replace(/H([-\d.]+)/g, (_m, v: string) => `H${+v + dx}`)
    .replace(/V([-\d.]+)/g, (_m, v: string) => `V${+v + dy}`);
}

export function shapeOf(name: ShapeName): ShapeDef {
  return SHAPES[name] ?? SHAPES.card;
}
