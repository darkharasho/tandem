import { describe, expect, it } from 'vitest';
import type { AgentEvent, ConversationMessage, Frame } from '../shared/types';
import {
  EMPTY_PRESENCE,
  bubbleTail,
  cursorPoint,
  cursorSpot,
  edgeMarker,
  followFrame,
  reducePresence,
  resumeFollowing,
  userMoved,
  type Presence,
} from '../src/lib/presence';

type Body = AgentEvent extends infer E ? (E extends unknown ? Omit<E, 'workspaceId' | 'boardId'> : never) : never;
const base = { workspaceId: 'w', boardId: 'b' };
const user: ConversationMessage = { id: 'u', role: 'user', text: 'hi', at: 't' };
const run = (...evs: (Body | ((p: Presence) => Presence))[]) =>
  evs.reduce<Presence>((p, e) => (typeof e === 'function' ? e(p) : reducePresence(p, { ...base, ...e } as AgentEvent)), EMPTY_PRESENCE);
const start: Body = { type: 'start', user, assistantId: 'a' };
const done: Body = { type: 'done', message: { id: 'a', role: 'assistant', text: '', at: 't' } };
const A: Frame = { x: 0, y: 0, w: 100, h: 50 };
const B: Frame = { x: 200, y: 100, w: 300, h: 200 };

describe('presence sessions', () => {
  it('a plan run is one session and user panning sticks', () => {
    const p = run({ type: 'busy', busy: true }, start, userMoved, done, start);
    expect(p.active).toBe(true);
    expect(p.following).toBe(false);
    expect(reducePresence(p, { ...base, type: 'busy', busy: false }).active).toBe(false);
  });

  it('a chat turn starts following and done ends it', () => {
    const p = run(start);
    expect(p.active && p.following).toBe(true);
    expect(run(start, done).active).toBe(false);
  });

  it('resumes following on request', () => {
    expect(run(start, userMoved, resumeFollowing).following).toBe(true);
  });

  it('starts the cursor at the selection', () => {
    const p = run({ type: 'start', user: { ...user, refs: ['a1'] }, assistantId: 'a' });
    expect(p.target).toEqual({ id: 'a1' });
  });
});

describe('drafts', () => {
  it('merge and settle', () => {
    const p = run(
      start,
      { type: 'draft', id: 'd', phase: 'start', tool: 'create', frame: A },
      { type: 'draft', id: 'd', phase: 'delta', tool: 'create', frame: B, source: 'x', title: 'T' },
    );
    expect(p.drafts.d).toMatchObject({ frame: B, source: 'x', title: 'T' });
    const art = { id: 'a1' } as Extract<AgentEvent, { type: 'artifact' }>['artifact'];
    expect(reducePresence(p, { ...base, type: 'artifact', op: 'created', artifact: art, draftId: 'd' }).drafts.d).toBeUndefined();
  });

  it('end and cancel remove a draft', () => {
    const open: Body = { type: 'draft', id: 'd', phase: 'start', tool: 'create', frame: A };
    expect(run(start, open, { type: 'draft', id: 'd', phase: 'cancel', tool: 'create' }).drafts).toEqual({});
    expect(run(start, open, { type: 'draft', id: 'd', phase: 'end', tool: 'create' }).drafts).toEqual({});
  });

  it('session end clears drafts', () => {
    expect(run(start, { type: 'draft', id: 'd', phase: 'start', tool: 'create', frame: A }, done).drafts).toEqual({});
  });
});

describe('progress and bubble', () => {
  it('bubble clears when a tool starts', () => {
    const p = run(start, { type: 'text', delta: 'Making it bigger.' });
    expect(p.bubble).toBe('Making it bigger.');
    expect(reducePresence(p, { ...base, type: 'progress', label: 'Updating…', tool: 'update_artifact' }).bubble).toBe('');
  });

  it('keeps spaces between streamed chunks', () => {
    const p = run(start, { type: 'text', delta: 'Making ' }, { type: 'text', delta: 'it bigger.' });
    expect(bubbleTail(p.bubble)).toBe('Making it bigger.');
  });

  it('keeps the last target when progress has none', () => {
    const p = run(start, { type: 'progress', label: 'Reading', tool: 'read_artifact', target: { id: 'a1' } }, { type: 'progress', label: null });
    expect(p.target).toEqual({ id: 'a1' });
    expect(p.label).toBeNull();
  });
});

describe('cursorPoint', () => {
  const find = (id: string) => (id === 'a1' ? B : undefined);
  it('sits at the bottom centre of a draft', () => {
    const p = run(start, { type: 'draft', id: 'd', phase: 'start', tool: 'create', frame: A }, { type: 'progress', label: 'x', tool: 'create_artifact', target: { draftId: 'd' } });
    expect(cursorPoint(p, find)).toEqual({ x: 50, y: 50 });
  });
  it("sits at a card's top-right", () => {
    const p = run(start, { type: 'progress', label: 'x', tool: 'read_artifact', target: { id: 'a1' } });
    expect(cursorPoint(p, find)).toEqual({ x: 500, y: 100 });
  });
  it('uses a free point as is, and null for unknown ids', () => {
    expect(cursorPoint(run(start, { type: 'progress', label: 'x', tool: 'add_sticky', target: { point: { x: 3, y: 4 } } }), find)).toEqual({ x: 3, y: 4 });
    expect(cursorPoint(run(start, { type: 'progress', label: 'x', tool: 'read_artifact', target: { id: 'nope' } }), find)).toBeNull();
  });
  it('goes to an update draft on its card', () => {
    const p = run(
      start,
      { type: 'draft', id: 'd', phase: 'delta', tool: 'update', artifactId: 'a1', source: 'x' },
      { type: 'progress', label: 'x', tool: 'update_artifact', target: { id: 'a1' } },
    );
    expect(cursorPoint(p, find)).toEqual({ x: 500, y: 100 });
  });
});

describe('cursorSpot', () => {
  const find = (id: string) => (id === 'a1' ? B : undefined);
  it('has no spot while the AI has not touched anything on the board', () => {
    expect(cursorSpot(run(start, { type: 'progress', label: 'Preparing a command', tool: 'Bash' }), find, null)).toBeNull();
  });
  it('stays at its last real spot when the target goes away', () => {
    const p = run(start, { type: 'progress', label: 'Preparing a command', tool: 'Bash' });
    expect(cursorSpot(p, find, { x: 5, y: 6 })).toEqual({ x: 5, y: 6 });
    expect(cursorSpot(run(start, { type: 'progress', label: 'x', tool: 'read_artifact', target: { id: 'a1' } }), find, { x: 5, y: 6 })).toEqual({ x: 500, y: 100 });
  });
});

describe('followFrame', () => {
  const find = (id: string) => (id === 'a1' ? B : undefined);
  it('is the whole card the AI is working on', () => {
    expect(followFrame(run(start, { type: 'progress', label: 'x', tool: 'read_artifact', target: { id: 'a1' } }), find)).toEqual(B);
  });
  it('is the bottom strip of a draft, where the writing is', () => {
    const tall: Frame = { x: 0, y: 0, w: 400, h: 900 };
    const p = run(start, { type: 'draft', id: 'd', phase: 'start', tool: 'create', frame: tall }, { type: 'progress', label: 'x', tool: 'create_artifact', target: { draftId: 'd' } });
    expect(followFrame(p, find)).toEqual({ x: 0, y: 900 - 240, w: 400, h: 240 });
    const short = run(start, { type: 'draft', id: 'd', phase: 'start', tool: 'create', frame: A }, { type: 'progress', label: 'x', tool: 'create_artifact', target: { draftId: 'd' } });
    expect(followFrame(short, find)).toEqual(A);
  });
  it('is a small box around a free point, and null with nothing to follow', () => {
    expect(followFrame(run(start, { type: 'progress', label: 'x', tool: 'add_sticky', target: { point: { x: 100, y: 100 } } }), find)).toEqual({ x: 40, y: 40, w: 120, h: 120 });
    expect(followFrame(run(start), find)).toBeNull();
  });
});

describe('view math', () => {
  const view: Frame = { x: 0, y: 0, w: 1000, h: 800 };
  it('edgeMarker is null when visible and sits on the edge otherwise', () => {
    expect(edgeMarker(view, { x: 10, y: 10 }, 24)).toBeNull();
    const m = edgeMarker(view, { x: 5000, y: 400 }, 24)!;
    expect(m.x).toBeGreaterThanOrEqual(1000 - 24 - 0.001);
    expect(m.x).toBeLessThanOrEqual(1000);
    expect(m.y).toBeCloseTo(400);
    expect(m.angle).toBeCloseTo(0);
    const up = edgeMarker(view, { x: 500, y: -5000 }, 24)!;
    expect(up.y).toBeCloseTo(24);
    expect(up.angle).toBeCloseTo(-Math.PI / 2);
  });
  it('bubbleTail keeps short text and caps long text at a word', () => {
    expect(bubbleTail('Making it bigger.')).toBe('Making it bigger.');
    const long = 'word '.repeat(60);
    const t = bubbleTail(long);
    expect(t.length).toBeLessThanOrEqual(140);
    expect(t.startsWith('…')).toBe(true);
    expect(t.endsWith('word')).toBe(true);
  });
});
