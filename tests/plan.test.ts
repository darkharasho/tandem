import { describe, expect, it } from 'vitest';
import { cleanPath, cleanRun, firstSentence, mergeChanges, nextStep, parsePlan, progress, serializePlan, unplannedFiles, validBranchName } from '../shared/plan';
import type { StepFile } from '../shared/types';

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

  it('keeps the files and checks a step expects, dropping unsafe or duplicate ones', () => {
    const r = parsePlan(
      JSON.stringify({
        steps: [
          { title: 'Code', files: ['src/a.ts', './src/a.ts', '/etc/passwd', '../up.ts', 'b\\c.ts', 7, ''], checks: ['typecheck', 'test', 'test', 'rm -rf', ''] },
          { title: 'Plain', files: 'src/a.ts', checks: 'test' },
          { title: 'Junk only', checks: ['rm -rf', 7] },
        ],
      }),
    );
    expect(r.plan!.steps[0]).toEqual({ id: 's1', title: 'Code', files: ['src/a.ts', 'b/c.ts'], checks: ['typecheck', 'test'] });
    expect(r.plan!.steps[1]).toEqual({ id: 's2', title: 'Plain' });
    expect(r.plan!.steps[2]).toEqual({ id: 's3', title: 'Junk only' });
  });

  it('keeps an empty checks list: the step runs no checks', () => {
    const r = parsePlan(JSON.stringify({ steps: [{ title: 'Docs', checks: [] }, { title: 'Code' }] }));
    expect(r.plan!.steps[0]).toEqual({ id: 's1', title: 'Docs', checks: [] });
    expect(r.plan!.steps[1]).toEqual({ id: 's2', title: 'Code' });
    expect(parsePlan(serializePlan(r.plan!)).plan!.steps[0].checks).toEqual([]);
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

  it('keeps git results: commit, files, checks, fix attempts and the branch', () => {
    const r = cleanRun({
      state: 'running',
      branch: { name: 'tandem/guest-checkout', base: 'main', baseCommit: '47a384c' },
      steps: {
        s1: {
          status: 'done',
          commit: 'a1f3c2e9',
          files: [
            { path: 'src/api/orders.ts', kind: 'modified', added: 5, removed: 2 },
            { path: 'src/new.ts', kind: 'renamed', added: 0, removed: 0, from: 'src/old.ts' },
            { path: 'src/x.ts', kind: 'added', added: -3, removed: 1.5, from: 'ignored.ts' },
            { path: '../escape.ts', kind: 'added', added: 1, removed: 0 },
            { path: 'src/y.ts', kind: 'exploded', added: 1, removed: 0 },
          ],
          checks: [
            { name: 'test', command: 'npm test', status: 'fail', durationMs: 6400.4, output: 'x'.repeat(5000) + 'FAIL here' },
            { name: 'lint', command: 'npm run lint', status: 'pass' },
            { name: 'bad name!', command: 'x', status: 'pass' },
            { name: 'typecheck', command: '  ', status: 'pass' },
            { name: 'odd', command: 'x', status: 'meh' },
          ],
          fixAttempts: 1,
        },
        s2: { status: 'todo', commit: 'not-a-sha', fixAttempts: 0 },
      },
    });
    expect(r.branch).toEqual({ name: 'tandem/guest-checkout', base: 'main', baseCommit: '47a384c' });
    const s1 = r.steps.s1;
    expect(s1.commit).toBe('a1f3c2e9');
    expect(s1.files).toEqual([
      { path: 'src/api/orders.ts', kind: 'modified', added: 5, removed: 2 },
      { path: 'src/new.ts', kind: 'renamed', added: 0, removed: 0, from: 'src/old.ts' },
      { path: 'src/x.ts', kind: 'added', added: 0, removed: 0 },
    ]);
    expect(s1.checks!.map((c) => c.name)).toEqual(['test', 'lint']);
    expect(s1.checks![0].durationMs).toBe(6400);
    expect(s1.checks![0].output!.length).toBe(4000);
    expect(s1.checks![0].output!.endsWith('FAIL here')).toBe(true);
    expect(s1.fixAttempts).toBe(1);
    expect(r.steps.s2).toEqual({ status: 'todo' });
  });

  it('drops a malformed branch', () => {
    expect(cleanRun({ branch: { name: 'feat/x', base: 'main', baseCommit: 'zzz' }, steps: {} }).branch).toBeUndefined();
    expect(cleanRun({ branch: { name: '-x', base: 'main', baseCommit: 'abcdef1' }, steps: {} }).branch).toBeUndefined();
    expect(cleanRun({ branch: 'main', steps: {} })).toEqual({ state: 'draft', steps: {} });
  });

  it('keeps the approved check commands, dropping anything that is not one', () => {
    expect(cleanRun({ checksApproved: ['npm run test', 3, '', 'npm run lint'], steps: {} }).checksApproved).toEqual(['npm run test', 'npm run lint']);
    expect(cleanRun({ checksApproved: 'npm run test', steps: {} })).toEqual({ state: 'draft', steps: {} });
  });

  it('validates paths and branch names', () => {
    expect(cleanPath('src/a.ts')).toBe('src/a.ts');
    expect(cleanPath('C:/x')).toBeUndefined();
    expect(cleanPath('a//b')).toBeUndefined();
    expect(cleanPath('a\0b')).toBeUndefined();
    for (const ok of ['main', 'feat/guest-checkout', 'tandem/plan-1.2']) expect(validBranchName(ok)).toBe(true);
    for (const bad of ['', '-rf', 'a..b', 'a/', 'a.lock', 'a b', 'a~1', 'x'.repeat(201)]) expect(validBranchName(bad)).toBe(false);
  });

  it('takes a first sentence for summaries', () => {
    expect(firstSentence('Added the form. It validates too.')).toBe('Added the form.');
    expect(firstSentence('no stop here')).toBe('no stop here');
    expect(firstSentence('x'.repeat(300)).length).toBe(160);
  });
});

describe('unplannedFiles', () => {
  const f = (path: string, extra: Partial<StepFile> = {}): StepFile => ({ path, kind: 'modified', added: 1, removed: 0, ...extra });
  it('flags committed files the step never listed', () => {
    expect([...unplannedFiles(['src/a.ts'], [f('src/a.ts'), f('package-lock.json')])]).toEqual(['package-lock.json']);
  });
  it('treats a listed folder as covering everything under it, but not look-alike names', () => {
    expect([...unplannedFiles(['src/components'], [f('src/components/A.tsx'), f('src/components2/B.tsx')])]).toEqual(['src/components2/B.tsx']);
  });
  it('accepts a rename when either its old or new path was listed', () => {
    expect(unplannedFiles(['old.ts'], [f('new.ts', { kind: 'renamed', from: 'old.ts' })]).size).toBe(0);
  });
  it('flags nothing when the step listed no files, or the file was reverted', () => {
    expect(unplannedFiles(undefined, [f('x.ts')]).size).toBe(0);
    expect(unplannedFiles([], [f('x.ts')]).size).toBe(0);
    expect(unplannedFiles(['a.ts'], [f('x.ts', { reverted: true })]).size).toBe(0);
  });
});
