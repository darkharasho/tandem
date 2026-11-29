import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceStore } from '../electron/services/workspaceStore';
import { findBranchPlan } from '../electron/services/repoStatus';
import { pillView, type BranchPlan, type RepoStatus } from '../shared/branchStatus';

const frame = { x: 0, y: 0, w: 300, h: 200 };
const branch = { name: 'feat/x', base: 'main', baseCommit: 'abc1234' };

describe('findBranchPlan', () => {
  it('finds the plan running on a branch, on any board, with its steps', async () => {
    const s = new WorkspaceStore(await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-bs-')));
    const w = await s.create('W');
    const other = await s.createBoard(w.id, 'Other');
    const source = JSON.stringify({ steps: [{ title: 'One' }, { title: 'Two' }] });
    await s.createArtifact(w.id, w.boards[0].id, { kind: 'plan', title: 'Unrelated', source, frame });
    const p = await s.createArtifact(w.id, other.id, { kind: 'plan', title: 'Plan: X', source, frame });
    await s.updatePlanRun(w.id, other.id, p.id, (run) => ({ ...run, state: 'running', branch, steps: { s1: { status: 'done', commit: 'def5678' }, s2: { status: 'running' } } }));

    expect(await findBranchPlan(s, w.id, 'feat/x')).toEqual({
      boardId: other.id,
      planId: p.id,
      title: 'Plan: X',
      branch,
      state: 'running',
      steps: [
        { id: 's1', title: 'One', status: 'done', commit: 'def5678' },
        { id: 's2', title: 'Two', status: 'running' },
      ],
    });
    expect(await findBranchPlan(s, w.id, 'main')).toBeUndefined();
  });
});

const plan = (state: BranchPlan['state'], statuses: BranchPlan['steps'][number]['status'][]): BranchPlan => ({
  boardId: 'b',
  planId: 'p',
  title: 'P',
  branch,
  state,
  steps: statuses.map((status, i) => ({ id: `s${i + 1}`, title: `S${i + 1}`, status })),
});
const st = (o: Partial<RepoStatus>): RepoStatus => ({ branch: 'main', changed: 0, ...o });

describe('pillView', () => {
  it('is neutral on a plain branch, and counts uncommitted files', () => {
    expect(pillView(st({}))).toEqual({ tone: 'idle', name: 'main' });
    expect(pillView(st({ changed: 3 }))).toEqual({ tone: 'idle', name: 'main', changed: 3 });
    expect(pillView(st({ branch: null }))).toEqual({ tone: 'idle', name: 'detached HEAD' });
  });

  it('shows the step count while a plan runs, and the failed step when it stops', () => {
    expect(pillView(st({ branch: 'feat/x', plan: plan('running', ['done', 'done', 'running', 'todo']) }))).toEqual({ tone: 'run', name: 'feat/x', badge: '2 / 4' });
    expect(pillView(st({ branch: 'feat/x', plan: plan('paused', ['done', 'done', 'failed', 'todo']) }))).toEqual({ tone: 'fail', name: 'feat/x', badge: 'step 3 failed' });
  });

  it('marks a paused or finished plan without the accent', () => {
    expect(pillView(st({ branch: 'feat/x', plan: plan('paused', ['done', 'todo']) }))).toEqual({ tone: 'idle', name: 'feat/x', badge: 'paused 1 / 2' });
    expect(pillView(st({ branch: 'feat/x', plan: plan('done', ['done', 'skipped']) }))).toEqual({ tone: 'idle', name: 'feat/x', badge: 'done' });
  });
});
