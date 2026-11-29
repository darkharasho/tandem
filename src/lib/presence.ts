// The AI's presence on the board while it works: live draft cards, where its
// cursor is, what it's saying, and whether the view follows it. Pure state; the
// board renders it (see components/presence).

import type { AgentEvent, ArtifactKind, DraftTool, Frame, ProgressTarget } from '../../shared/types';

/** The AI's colour on the board: its cursor, drafts and highlights. Distinct from the gold accent the user's selection uses. */
export const AI_COLOR = '#a78bfa';

export interface Draft {
  id: string;
  tool: DraftTool;
  artifactId?: string;
  kind?: ArtifactKind;
  title?: string;
  frame?: Frame;
  source: string;
}

export interface Presence {
  /** A session is running: one chat turn, or a whole plan run. */
  active: boolean;
  /** The board's last busy event (set for the length of a plan run). */
  busy: boolean;
  following: boolean;
  drafts: Record<string, Draft>;
  label: string | null;
  target: ProgressTarget | null;
  /** The tail of the text the AI is writing right now, raw; display it with bubbleTail. */
  bubble: string;
}

export const EMPTY_PRESENCE: Presence = { active: false, busy: false, following: false, drafts: {}, label: null, target: null, bubble: '' };

const begin = (p: Presence): Presence => (p.active ? p : { ...p, active: true, following: true, bubble: '', label: null });
const end = (p: Presence): Presence => ({ ...p, active: false, drafts: {}, label: null });

const without = (drafts: Record<string, Draft>, id: string) => {
  if (!(id in drafts)) return drafts;
  const next = { ...drafts };
  delete next[id];
  return next;
};

/** Applies one agent event, already filtered to this board. */
export function reducePresence(p: Presence, e: AgentEvent): Presence {
  switch (e.type) {
    case 'start': {
      const next = begin(p);
      const first = e.user.refs?.[0];
      return first ? { ...next, target: { id: first } } : next;
    }
    case 'busy':
      return e.busy ? begin({ ...p, busy: true }) : end({ ...p, busy: false });
    case 'done':
      return p.busy ? p : end(p);
    case 'draft': {
      if (e.phase === 'end' || e.phase === 'cancel') return { ...p, drafts: without(p.drafts, e.id) };
      const cur = p.drafts[e.id] ?? { id: e.id, tool: e.tool, source: '' };
      const d: Draft = {
        ...cur,
        ...(e.artifactId ? { artifactId: e.artifactId } : {}),
        ...(e.kind ? { kind: e.kind } : {}),
        ...(e.title !== undefined ? { title: e.title } : {}),
        ...(e.frame ? { frame: e.frame } : {}),
        ...(e.source !== undefined ? { source: e.source } : {}),
      };
      return { ...p, drafts: { ...p.drafts, [e.id]: d } };
    }
    case 'artifact':
      return e.draftId ? { ...p, drafts: without(p.drafts, e.draftId) } : p;
    case 'progress':
      return { ...p, label: e.label, target: e.target ?? p.target, bubble: e.tool ? '' : p.bubble };
    case 'text':
      // Raw (spacing intact across chunks), kept short; shown through bubbleTail.
      return { ...p, bubble: (p.bubble + e.delta).slice(-BUBBLE_KEEP) };
    default:
      return p;
  }
}

/** The user panned, zoomed, dragged or typed on the board: stop following for this session. */
export const userMoved = (p: Presence): Presence => (p.following ? { ...p, following: false } : p);
export const resumeFollowing = (p: Presence): Presence => (p.following ? p : { ...p, following: true });

/**
 * World point the cursor should sit at, or null to stay where it is. `find`
 * looks up a frame by id: artifacts, items, and drafts as currently measured.
 */
export function cursorPoint(p: Presence, find: (id: string) => Frame | undefined): { x: number; y: number } | null {
  const t = p.target;
  if (!t) return null;
  if (t.draftId) {
    const d = p.drafts[t.draftId];
    const f = find(t.draftId) ?? d?.frame ?? (d?.artifactId ? find(d.artifactId) : undefined);
    return f ? { x: f.x + f.w / 2, y: f.y + f.h } : null;
  }
  if (t.id) {
    const f = find(t.id);
    return f ? { x: f.x + f.w, y: f.y } : null;
  }
  return t.point ?? null;
}

/**
 * Where to draw the cursor: at its target, else where it last was. Null
 * (hidden) until the AI first works on something on the board, so it never
 * floats in empty space while the AI reads files or prepares a command.
 */
export function cursorSpot(p: Presence, find: (id: string) => Frame | undefined, last: { x: number; y: number } | null): { x: number; y: number } | null {
  return cursorPoint(p, find) ?? last;
}

/** How much of a growing draft's bottom to keep in view: where the writing is. */
const DRAFT_STRIP = 240;
/** Half the box kept in view around a free point. */
const POINT_PAD = 60;

/**
 * The world rect to keep in view while following: the card or item the AI is
 * working on, the bottom of the draft it's writing, or a box around a free
 * point. Null when there's nothing to follow. (Bringing the work into view
 * rather than centring the cursor keeps the board still while it's visible.)
 */
export function followFrame(p: Presence, find: (id: string) => Frame | undefined): Frame | null {
  const t = p.target;
  if (!t) return null;
  if (t.draftId) {
    const d = p.drafts[t.draftId];
    const f = find(t.draftId) ?? d?.frame ?? (d?.artifactId ? find(d.artifactId) : undefined);
    if (!f) return null;
    const h = Math.min(f.h, DRAFT_STRIP);
    return { x: f.x, y: f.y + f.h - h, w: f.w, h };
  }
  if (t.id) return find(t.id) ?? null;
  return t.point ? { x: t.point.x - POINT_PAD, y: t.point.y - POINT_PAD, w: POINT_PAD * 2, h: POINT_PAD * 2 } : null;
}

/**
 * Where to put the off-screen marker: on the view's edge (inset by `inset`)
 * along the line from the centre to `pt`, and the angle in radians to point.
 * Null when `pt` is inside the view. `view`, `pt` and `inset` share one unit.
 */
export function edgeMarker(view: Frame, pt: { x: number; y: number }, inset: number): { x: number; y: number; angle: number } | null {
  if (pt.x >= view.x && pt.x <= view.x + view.w && pt.y >= view.y && pt.y <= view.y + view.h) return null;
  const cx = view.x + view.w / 2;
  const cy = view.y + view.h / 2;
  const dx = pt.x - cx;
  const dy = pt.y - cy;
  const tx = dx === 0 ? Infinity : (view.w / 2 - inset) / Math.abs(dx);
  const ty = dy === 0 ? Infinity : (view.h / 2 - inset) / Math.abs(dy);
  const t = Math.min(tx, ty);
  return { x: cx + dx * t, y: cy + dy * t, angle: Math.atan2(dy, dx) };
}

const BUBBLE_MAX = 140;
/** Raw text kept for the bubble: enough for bubbleTail to cut at a word. */
const BUBBLE_KEEP = 400;

/** The last couple of lines of what the AI is saying: at most 140 characters, cut at a word. */
export function bubbleTail(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= BUBBLE_MAX) return t;
  const tail = t.slice(-(BUBBLE_MAX - 1));
  const cut = tail.indexOf(' ');
  return `…${cut >= 0 ? tail.slice(cut + 1) : tail}`;
}
