import { describe, expect, it } from 'vitest';
import { cleanRun, firstSentence, mergeChanges, nextStep, parsePlan, progress } from '../shared/plan';

describe('parsePlan', () => {
  it('accepts strings and objects, keeping good ids and filling the rest', () => {
    const r = parsePlan(JSON.stringify({ goal: ' Ship it ', steps: ['First', { id: 's1', title: 'Second', detail: 'more' }, { id: 's1', title: 'Third' }, { id: 'bad id!', title: 'Fourth' }] }));
    expect(r.error).toBeUndefined();
    expect(r.plan!.goal).toBe('Ship it');
    expect(r.plan!.steps).toEqual([
      { id: 's2', title: 'First' },
      { id: 's1', title: 'Second', detail: 'more' },
      { id: 's3', title: 'Third' },
      { id: 's4', title: 'Fourth' },
    ]);
  });

  it('takes a bare array of steps', () => {
    expect(parsePlan('["a","b"]').plan!.steps.map((s) => s.id)).toEqual(['s1', 's2']);
  });

  it('explains what is wrong', () => {
    expect(parsePlan('nope').error).toMatch(/not valid JSON/);
    expect(parsePlan('{"steps": []}').error).toMatch(/at least one/);
    expect(parsePlan('{"steps": [{"detail": "x"}]}').error).toMatch(/step 1 has no title/);
    expect(parsePlan('{}').error).toMatch(/expected/);
  });
});

describe('plan runs', () => {
  const plan = { steps: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' }] };

  it('finds the next step and the progress', () => {
    const run = { state: 'running' as const, steps: { a: { status: 'done' as const }, b: { status: 'skipped' as const } } };
    expect(nextStep(plan, run)?.id).toBe('c');
    expect(progress(plan, run)).toEqual({ done: 1, skipped: 1, total: 3, finished: false });
    expect(nextStep(plan, undefined)?.id).toBe('a');
  });

  it('merges changes: earliest from, latest to', () => {
    const m = mergeChanges([{ artifactId: 'x', title: 'X', from: 2, to: 3 }], [
      { artifactId: 'x', title: 'X2', from: 3, to: 4 },
      { artifactId: 'y', title: 'Y', from: 0, to: 1 },
    ]);
    expect(m).toEqual([
      { artifactId: 'x', title: 'X2', from: 2, to: 4 },
      { artifactId: 'y', title: 'Y', from: 0, to: 1 },
    ]);
  });

  it('cleans untrusted run state', () => {
    const r = cleanRun({ state: 'weird', pausing: true, steps: { ok: { status: 'done', summary: '  hi ', changes: [{ artifactId: 'x', from: 1, to: 2 }, { artifactId: 'y', from: -1, to: 2 }] }, 'bad id': { status: 'done' }, z: { status: 'nope' } } });
    expect(r).toEqual({ state: 'draft', pausing: true, steps: { ok: { status: 'done', summary: 'hi', changes: [{ artifactId: 'x', title: '', from: 1, to: 2 }] } } });
  });

  it('keeps valid item changes and drops malformed ones', () => {
    const sticky = { id: 'a', type: 'sticky', text: 'x' };
    const r = cleanRun({
      steps: {
        s1: {
          status: 'done',
          itemChanges: [{ id: 'n', before: null }, { id: 'a', before: sticky }, { id: 'b', before: { id: 'b', type: 'weird' } }, { id: 'c', before: { id: 'other', type: 'sticky' } }, { id: 5, before: null }, { id: 'd' }, null],
        },
      },
    });
    expect(r.steps.s1.itemChanges).toEqual([{ id: 'n', before: null }, { id: 'a', before: sticky }]);
  });

  it('keeps up to a full board of item changes', () => {
    const itemChanges = Array.from({ length: 500 }, (_, i) => ({ id: `i${i}`, before: null }));
    expect(cleanRun({ steps: { s1: { status: 'done', itemChanges } } }).steps.s1.itemChanges).toHaveLength(500);
  });

  it('takes a first sentence for summaries', () => {
    expect(firstSentence('Added the form. It validates too.')).toBe('Added the form.');
    expect(firstSentence('no stop here')).toBe('no stop here');
    expect(firstSentence('x'.repeat(300)).length).toBe(160);
  });
});
