// Pure helpers for board items (stickies, shapes, arrows). All frames are
// top-left {x, y, w, h} in world coordinates.

import type { ArrowEnd, ArrowItem, BoardItem, Frame, ItemChange, ShapeItem, StickyItem } from './types';

/** Smallest sticky, and smallest shape. */
export const STICKY_MIN = { w: 120, h: 80 } as const;
export const ITEM_MIN = { w: 60, h: 40 } as const;
/** The longest text an item holds; the editor cuts at it and the store rejects beyond it. */
export const MAX_ITEM_TEXT = 2000;

/**
 * Normalises text read from a contentEditable's innerText: drops the single
 * trailing newline a trailing <br> adds, and turns a result of only newlines
 * into "". One Enter at the end of "a" reads "a\n\n" and is kept as "a\n".
 */
export function cleanEditorText(raw: string): string {
  const text = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
  return /^\n*$/.test(text) ? '' : text;
}

interface Pt {
  x: number;
  y: number;
}

export interface ResolvedEnd extends Pt {
  box?: Frame;
  missing?: true;
}

export function isFramed(i: BoardItem): i is StickyItem | ShapeItem {
  return i.type !== 'arrow';
}

/** The frame of an artifact or framed item with this id. */
export function boxOf(id: string, artifacts: (Frame & { id: string })[], items: BoardItem[]): Frame | undefined {
  const a = artifacts.find((x) => x.id === id);
  if (a) return { x: a.x, y: a.y, w: a.w, h: a.h };
  const i = items.find((x) => x.id === id);
  return i && isFramed(i) ? { x: i.x, y: i.y, w: i.w, h: i.h } : undefined;
}

export function resolveEnd(end: ArrowEnd, lookup: (id: string) => Frame | undefined): ResolvedEnd {
  if (!('id' in end)) return { x: end.x, y: end.y };
  const box = lookup(end.id);
  if (!box) return { x: 0, y: 0, missing: true };
  return { x: box.x + box.w / 2, y: box.y + box.h / 2, box };
}

function sideMidpoint(box: Frame, toward: Pt): Pt {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (Math.abs(dx) >= Math.abs(dy)) return { x: dx >= 0 ? box.x + box.w : box.x, y: cy };
  return { x: cx, y: dy >= 0 ? box.y + box.h : box.y };
}

/** Each boxed end snaps to the side midpoint of its box facing the other end. */
export function arrowPoints(from: Pt & { box?: Frame }, to: Pt & { box?: Frame }): { a: Pt; b: Pt } {
  const a = from.box ? sideMidpoint(from.box, to) : { x: from.x, y: from.y };
  const b = to.box ? sideMidpoint(to.box, from) : { x: to.x, y: to.y };
  return { a, b };
}

/**
 * Frees arrow ends attached to `removedIds`: each becomes the (rounded) point it
 * was drawn at. `lookup` must still see the removed boxes. Returns only the
 * arrows it changed; arrows that are themselves removed are skipped.
 */
export function freeEnds(items: BoardItem[], removedIds: Set<string>, lookup: (id: string) => Frame | undefined): ArrowItem[] {
  const attached = (e: ArrowEnd) => 'id' in e && removedIds.has(e.id);
  const pt = (p: Pt) => ({ x: Math.round(p.x), y: Math.round(p.y) });
  const out: ArrowItem[] = [];
  for (const it of items) {
    if (it.type !== 'arrow' || removedIds.has(it.id)) continue;
    if (!attached(it.from) && !attached(it.to)) continue;
    const { a, b } = arrowPoints(resolveEnd(it.from, lookup), resolveEnd(it.to, lookup));
    out.push({ ...it, from: attached(it.from) ? pt(a) : it.from, to: attached(it.to) ? pt(b) : it.to });
  }
  return out;
}

/** How far from the other end a free point is put when an end has nowhere to go. */
const LOOSE_END = 120;

/**
 * An arrow whose attached ends all resolve via `lookup`. An end attached to a
 * missing id takes `live`'s end (the same arrow as it is on the board now) when
 * that one resolves, else becomes a free point beside the other end. Returns
 * `arrow` itself when nothing needed fixing.
 */
export function repairArrowEnds(arrow: ArrowItem, lookup: (id: string) => Frame | undefined, live?: ArrowItem): ArrowItem {
  const ok = (e: ArrowEnd) => !('id' in e) || lookup(e.id) !== undefined;
  if (ok(arrow.from) && ok(arrow.to)) return arrow;
  const fix = (e: ArrowEnd, liveEnd: ArrowEnd | undefined, other: ArrowEnd, dir: 1 | -1): ArrowEnd => {
    if (ok(e)) return e;
    if (liveEnd && ok(liveEnd)) return liveEnd;
    const o = ok(other) ? resolveEnd(other, lookup) : { x: 0, y: 0 };
    const edge = o.box ? (dir === 1 ? o.box.x + o.box.w : o.box.x) : o.x;
    return { x: Math.round(edge + dir * LOOSE_END), y: Math.round(o.y) };
  };
  return { ...arrow, from: fix(arrow.from, live?.from, arrow.to, -1), to: fix(arrow.to, live?.to, arrow.from, 1) };
}

function gap(a: Frame, b: Frame): number {
  const dx = Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w));
  const dy = Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h));
  return Math.hypot(dx, dy);
}

/** The candidate closest to `f` by edge-to-edge gap, if within `radius`. */
export function nearestTo(f: Frame, candidates: { id: string; frame: Frame }[], radius = 150): string | undefined {
  let best: string | undefined;
  let bestGap = Infinity;
  for (const c of candidates) {
    const g = gap(f, c.frame);
    if (g <= radius && g < bestGap) {
      best = c.id;
      bestGap = g;
    }
  }
  return best;
}

/** Longest item text shown to the AI. */
const DESCRIBE_TEXT_MAX = 200;

function oneLine(text: string): string {
  const t = text.replace(/\s*\n\s*/g, ' ').trim();
  return t.length > DESCRIBE_TEXT_MAX ? `${t.slice(0, DESCRIBE_TEXT_MAX - 1)}…` : t;
}

function endText(e: ArrowEnd, ctx: { label(id: string): string | undefined }): string {
  if ('id' in e) return ctx.label(e.id) ?? e.id;
  return `${Math.round(e.x)},${Math.round(e.y)}`;
}

/**
 * One line describing an item for the AI. `ctx.label` names an arrow end's
 * target (an artifact as `artifact "Title"`, else the id); `ctx.near` is the
 * placement already worded, e.g. `near "Tip calculator"`; without it a framed
 * item is placed `at x,y`.
 */
export function describeItem(i: BoardItem, ctx: { label(id: string): string | undefined; near?: string }): string {
  const state = i.done ? ` [done${i.resolution ? `: ${oneLine(i.resolution)}` : ''}]` : '';
  if (i.type === 'arrow') {
    const text = i.text ? `: "${oneLine(i.text)}"` : '';
    return `arrow ${i.id}: ${endText(i.from, ctx)} → ${endText(i.to, ctx)}${text}${state}`;
  }
  const place = ctx.near ?? `at ${Math.round(i.x)},${Math.round(i.y)}`;
  const kind = i.type === 'sticky' ? `sticky ${i.id} (${i.color}, ${i.by}, ${place})` : `shape ${i.id} (${i.shape}, ${i.by}, ${place})`;
  return `${kind}: "${oneLine(i.text)}"${state}`;
}

/** Combines change lists; the earliest `before` for each id wins. */
export function mergeItemChanges(prev: ItemChange[] | undefined, next: ItemChange[]): ItemChange[] {
  const out = [...(prev ?? [])];
  const have = new Set(out.map((c) => c.id));
  for (const c of next) {
    if (!have.has(c.id)) {
      have.add(c.id);
      out.push(c);
    }
  }
  return out;
}

/**
 * Applies a store reply. An item edited locally since the request went out
 * (`stale`) keeps its local copy and takes only the server's `updatedAt`, so a
 * late reply can't roll back newer typing or moves. Ids not in `list` are ignored.
 */
export function mergeItemReply(list: BoardItem[], reply: BoardItem[], stale: (id: string) => boolean): BoardItem[] {
  if (reply.length === 0) return list;
  const byId = new Map(reply.map((i) => [i.id, i]));
  return list.map((i) => {
    const r = byId.get(i.id);
    if (!r) return i;
    return stale(i.id) ? { ...i, updatedAt: r.updatedAt } : r;
  });
}

/** The most items one board holds. */
export const MAX_ITEMS = 500;
