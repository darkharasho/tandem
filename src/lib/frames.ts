import type { Frame } from '../../shared/types';
import { ITEM_MIN, STICKY_MIN } from '../../shared/items';

export { ITEM_MIN, STICKY_MIN };

export const MIN_W = 180;
export const MIN_H = 110;
export const MAX_FIT = 2400;

export type Edge = 'r' | 'b' | 'rb';

/** Offsets every start frame by (dx, dy) world units. */
export function moveFrames(start: Record<string, Frame>, dx: number, dy: number): Record<string, Frame> {
  const out: Record<string, Frame> = {};
  for (const [id, f] of Object.entries(start)) out[id] = { ...f, x: Math.round(f.x + dx), y: Math.round(f.y + dy) };
  return out;
}

export function resizeFrame(
  f: Frame,
  edge: Edge,
  dx: number,
  dy: number,
  min: { w: number; h: number } = { w: MIN_W, h: MIN_H },
): Frame {
  return {
    ...f,
    w: edge === 'b' ? f.w : Math.round(Math.max(min.w, f.w + dx)),
    h: edge === 'r' ? f.h : Math.round(Math.max(min.h, f.h + dy)),
  };
}

/**
 * The shared stacking order of cards and board items, bottom to top. Ids missing
 * from `order` are appended in `allIds` order; `raised` ids move to the top, keeping
 * their stack order; ids not in `allIds` are dropped.
 */
export function raiseOrder(order: string[], allIds: string[], raised: string[]): string[] {
  const known = new Set(allIds);
  const base = order.filter((id) => known.has(id));
  const present = new Set(base);
  for (const id of allIds) if (!present.has(id)) base.push(id);
  const top = new Set(raised);
  return [...base.filter((id) => !top.has(id)), ...base.filter((id) => top.has(id))];
}

/**
 * Looks up 1-based positions on the stack in O(1); build it once per order.
 * Unknown ids sit on top of everything (and among themselves, in DOM order).
 */
export function zIndexMap(order: string[]): (id: string) => number {
  const at = new Map<string, number>();
  order.forEach((id, i) => {
    if (!at.has(id)) at.set(id, i + 1);
  });
  return (id) => at.get(id) ?? order.length + 1;
}

/** 1-based position on the stack; unknown ids sit on top of everything. */
export function zIndexOf(order: string[], id: string): number {
  return zIndexMap(order)(id);
}

/** Sizes a card so its body fits the reported content size. */
export function fitFrame(f: Frame, content: { w: number; h: number }, headerH: number): Frame {
  return {
    ...f,
    w: Math.round(Math.min(MAX_FIT, Math.max(MIN_W, content.w))),
    h: Math.round(Math.min(MAX_FIT, Math.max(MIN_H, content.h + headerH))),
  };
}

/** Only ever makes a card taller, so the content fits; leaves width (and hand-made extra room) alone. */
export function growFrame(f: Frame, contentH: number, headerH: number): Frame {
  const want = Math.round(Math.min(MAX_FIT, contentH + headerH));
  return want > f.h ? { ...f, h: want } : f;
}

/**
 * What a press on card `id` selects. A plain press on an already-selected card
 * keeps the group (so it can be dragged together); shift toggles membership.
 */
export function pressSelection(current: string[], id: string, additive: boolean): string[] {
  if (additive) return current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
  return current.includes(id) ? current : [id];
}

/** Where to drop a new card: centred on `center`, nudged so repeated inserts don't stack exactly. */
export function placeNew(center: { x: number; y: number }, size: { w: number; h: number }, existing: number): Frame {
  const nudge = (existing % 6) * 28;
  return { x: Math.round(center.x - size.w / 2 + nudge), y: Math.round(center.y - size.h / 2 + nudge), w: size.w, h: size.h };
}
