import type { Frame } from '../../shared/types';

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

export function resizeFrame(f: Frame, edge: Edge, dx: number, dy: number): Frame {
  return {
    ...f,
    w: edge === 'b' ? f.w : Math.round(Math.max(MIN_W, f.w + dx)),
    h: edge === 'r' ? f.h : Math.round(Math.max(MIN_H, f.h + dy)),
  };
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
