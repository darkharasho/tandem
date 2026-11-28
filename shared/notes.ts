// Pure helpers for anchored notes, shared by the renderer and tests.

import type { LocatedAnchor, NoteAnchor } from './types';

const norm = (s: string | null | undefined) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** A short description of a spot, for the pin's tooltip and the AI. */
export function anchorLabel(a: NoteAnchor & { tag?: string }): string | undefined {
  const quote = norm(a.textQuote);
  if (quote) return `“${quote.length > 32 ? quote.slice(0, 31) + '…' : quote}”`;
  if (a.tag) return `${/^[aeiou]/.test(a.tag) ? 'an' : 'a'} ${a.tag} element`;
  return undefined;
}

/** Where the pin goes inside a located box, kept inside the body. */
export function pinPoint(
  loc: LocatedAnchor,
  at: NoteAnchor['at'],
  body: { w: number; h: number },
): { x: number; y: number; clipped: boolean } {
  const fx = at?.x ?? 0;
  const fy = at?.y ?? 0;
  const x = loc.x + fx * loc.w;
  const y = loc.y + fy * loc.h;
  const m = 10;
  const cx = Math.min(body.w - m, Math.max(m, x));
  const cy = Math.min(body.h - m, Math.max(m, y));
  return { x: cx, y: cy, clipped: cx !== x || cy !== y };
}
