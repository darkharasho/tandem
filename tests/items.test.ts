import { describe, expect, it } from 'vitest';
import { arrowPoints, cleanEditorText, describeItem, diffItems, freeEnds, mergeItemChanges, mergeItemReply, nearestTo, resolveEnd } from '../shared/items';
import type { ArrowItem, Frame, StickyItem } from '../shared/types';

const sticky = (id: string, text = 'hi', updatedAt = 't1'): StickyItem => ({
  id, type: 'sticky', text, color: 'yellow', x: 0, y: 0, w: 200, h: 200, by: 'you', createdAt: 't0', updatedAt,
});

describe('arrowPoints', () => {
  it('snaps to facing side midpoints horizontally', () => {
    const r = arrowPoints({ x: 50, y: 50, box: { x: 0, y: 0, w: 100, h: 100 } }, { x: 350, y: 50, box: { x: 300, y: 0, w: 100, h: 100 } });
    expect(r).toEqual({ a: { x: 100, y: 50 }, b: { x: 300, y: 50 } });
  });
  it('snaps vertically', () => {
    const r = arrowPoints({ x: 50, y: 50, box: { x: 0, y: 0, w: 100, h: 100 } }, { x: 50, y: 350, box: { x: 0, y: 300, w: 100, h: 100 } });
    expect(r).toEqual({ a: { x: 50, y: 100 }, b: { x: 50, y: 300 } });
  });
  it('uses a free end as-is', () => {
    const r = arrowPoints({ x: 50, y: 50, box: { x: 0, y: 0, w: 100, h: 100 } }, { x: 500, y: 50 });
    expect(r.a).toEqual({ x: 100, y: 50 });
    expect(r.b).toEqual({ x: 500, y: 50 });
  });
});

describe('resolveEnd', () => {
  it('flags a missing id', () => {
    expect(resolveEnd({ id: 'gone' }, () => undefined)).toEqual({ x: 0, y: 0, missing: true });
  });
  it('passes a free point through', () => {
    expect(resolveEnd({ x: 5, y: 6 }, () => undefined)).toEqual({ x: 5, y: 6 });
  });
  it('centres on an attached box', () => {
    const box = { x: 0, y: 0, w: 100, h: 40 };
    expect(resolveEnd({ id: 'a' }, () => box)).toEqual({ x: 50, y: 20, box });
  });
});

describe('nearestTo', () => {
  const f = { x: 0, y: 0, w: 100, h: 100 };
  it('picks the closer candidate', () => {
    expect(nearestTo(f, [
      { id: 'far', frame: { x: 200, y: 0, w: 50, h: 50 } },
      { id: 'near', frame: { x: 120, y: 0, w: 50, h: 50 } },
    ])).toBe('near');
  });
  it('returns undefined beyond the radius', () => {
    expect(nearestTo(f, [{ id: 'a', frame: { x: 251, y: 0, w: 50, h: 50 } }])).toBeUndefined();
    expect(nearestTo(f, [{ id: 'a', frame: { x: 250, y: 0, w: 50, h: 50 } }])).toBe('a');
  });
  it('treats overlap as gap 0', () => {
    expect(nearestTo(f, [
      { id: 'a', frame: { x: 110, y: 0, w: 50, h: 50 } },
      { id: 'overlap', frame: { x: 50, y: 50, w: 50, h: 50 } },
    ])).toBe('overlap');
  });
});

describe('diffItems', () => {
  it('lists added, removed and changed, not updatedAt-only', () => {
    const a = sticky('a'); const b = sticky('b'); const c = sticky('c');
    const before = [a, b, c];
    const after = [sticky('a', 'hi', 't9'), { ...b, text: 'new' }, sticky('d')];
    const d = diffItems(before, after);
    expect(d).toHaveLength(3);
    expect(d).toContainEqual({ id: 'b', before: b });
    expect(d).toContainEqual({ id: 'c', before: c });
    expect(d).toContainEqual({ id: 'd', before: null });
  });
});

describe('mergeItemChanges', () => {
  it('keeps the earliest before per id', () => {
    const X = sticky('a', 'x'); const Y = sticky('b', 'y');
    expect(mergeItemChanges([{ id: 'a', before: null }], [{ id: 'a', before: X }, { id: 'b', before: Y }]))
      .toEqual([{ id: 'a', before: null }, { id: 'b', before: Y }]);
  });
  it('handles no previous', () => {
    expect(mergeItemChanges(undefined, [{ id: 'a', before: null }])).toEqual([{ id: 'a', before: null }]);
  });
});

describe('mergeItemReply', () => {
  const local = [sticky('a', 'typed more', 't1'), sticky('b', 'b', 't1'), sticky('c', 'c', 't1')];
  it('takes the reply for items not edited since the request', () => {
    const out = mergeItemReply(local, [sticky('b', 'B!', 't2')], () => false);
    expect(out).toEqual([local[0], sticky('b', 'B!', 't2'), local[2]]);
  });
  it('keeps the local copy of an item edited since, taking only updatedAt', () => {
    const out = mergeItemReply(local, [{ ...sticky('a', 'typed', 't2'), x: 99 }], (id) => id === 'a');
    expect(out[0]).toEqual(sticky('a', 'typed more', 't2'));
  });
  it('ignores reply items that are no longer on the board', () => {
    const out = mergeItemReply(local, [sticky('gone', 'x', 't2')], () => false);
    expect(out).toEqual(local);
  });
});

describe('freeEnds', () => {
  const arrow = (id: string, from: ArrowItem['from'], to: ArrowItem['to']): ArrowItem => ({
    id, type: 'arrow', from, to, by: 'you', createdAt: 't0', updatedAt: 't1',
  });
  const boxes: Record<string, Frame> = {
    a: { x: 0, y: 0, w: 100, h: 100 },
    b: { x: 300, y: 0, w: 100, h: 100 },
  };
  const lookup = (id: string) => boxes[id];

  it('turns an end attached to a removed id into the snapped point it was drawn at', () => {
    const out = freeEnds([arrow('x', { id: 'a' }, { id: 'b' })], new Set(['b']), lookup);
    expect(out).toEqual([arrow('x', { id: 'a' }, { x: 300, y: 50 })]);
  });
  it('returns only the arrows it changed', () => {
    const items = [arrow('x', { id: 'a' }, { x: 900, y: 9 }), arrow('y', { id: 'a' }, { id: 'b' }), sticky('s')];
    const out = freeEnds(items, new Set(['b']), lookup);
    expect(out.map((i) => i.id)).toEqual(['y']);
  });
  it('frees both ends when both are removed', () => {
    const out = freeEnds([arrow('x', { id: 'a' }, { id: 'b' })], new Set(['a', 'b']), lookup);
    expect(out).toEqual([arrow('x', { x: 100, y: 50 }, { x: 300, y: 50 })]);
  });
  it('skips arrows that are themselves removed, and rounds', () => {
    const odd = { a: { x: 0.4, y: 0, w: 100, h: 100.6 } } as Record<string, Frame>;
    const items = [arrow('x', { id: 'a' }, { x: 500, y: 50 }), arrow('gone', { id: 'a' }, { x: 0, y: 0 })];
    const out = freeEnds(items, new Set(['a', 'gone']), (id) => odd[id]);
    expect(out).toEqual([arrow('x', { x: 100, y: 50 }, { x: 500, y: 50 })]);
  });
});

describe('describeItem', () => {
  const ctx = { label: (id: string) => (id === 'art' ? 'artifact "Tip"' : undefined) };
  it('describes a framed item with its place, rounded', () => {
    expect(describeItem({ ...sticky('s1', 'yo'), x: 10.4, y: 20.6 }, ctx)).toBe('sticky s1 (yellow, you, at 10,21): "yo"');
    expect(describeItem(sticky('s1', 'yo'), { ...ctx, near: 'near "Tip"' })).toBe('sticky s1 (yellow, you, near "Tip"): "yo"');
  });
  it('describes arrows with labelled and free ends', () => {
    const a: ArrowItem = { id: 'a1', type: 'arrow', from: { id: 's1' }, to: { id: 'art' }, by: 'you', createdAt: 't', updatedAt: 't' };
    expect(describeItem(a, ctx)).toBe('arrow a1: s1 → artifact "Tip"');
    expect(describeItem({ ...a, from: { x: 1.2, y: 3.7 }, to: { id: 's9' } }, ctx)).toBe('arrow a1: 1,4 → s9');
  });
  it('marks done items, with the resolution when there is one', () => {
    expect(describeItem({ ...sticky('s1', 'yo'), done: true }, ctx)).toMatch(/: "yo" \[done\]$/);
    expect(describeItem({ ...sticky('s1', 'yo'), done: true, resolution: 'bigger' }, ctx)).toMatch(/\[done: bigger\]$/);
  });
});

describe('cleanEditorText', () => {
  it('keeps one intentional line break from a single Enter', () => {
    expect(cleanEditorText('a\n\n')).toBe('a\n');
  });
  it('drops the lone trailing newline of a <br> placeholder', () => {
    expect(cleanEditorText('a\n')).toBe('a');
  });
  it('collapses newline-only text to empty', () => {
    expect(cleanEditorText('\n')).toBe('');
    expect(cleanEditorText('\n\n')).toBe('');
    expect(cleanEditorText('')).toBe('');
  });
  it('keeps internal newlines', () => {
    expect(cleanEditorText('a\nb')).toBe('a\nb');
  });
});
