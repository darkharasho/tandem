// What the title bar's branch pill shows for a workspace's project folder.

import type { BranchPlan, RepoStatus } from '../../shared/branchStatus';
import { stepRun } from '../../shared/plan';
import { repoStatus } from './planGit';
import type { WorkspaceStore } from './workspaceStore';

/** The plan committing to `branch`, on any of the workspace's boards (the most recently changed one if several). */
export async function findBranchPlan(store: WorkspaceStore, wsId: string, branch: string): Promise<BranchPlan | undefined> {
  const ws = await store.get(wsId);
  let best: { at: string; plan: BranchPlan } | undefined;
  for (const ref of ws.boards) {
    const board = await store.getBoard(wsId, ref.id).catch(() => null);
    for (const a of board?.artifacts ?? []) {
      if (a.kind !== 'plan' || a.plan?.branch?.name !== branch) continue;
      if (best && best.at >= a.updatedAt) continue;
      const { plan, run } = await store.readPlan(wsId, ref.id, a.id).catch(() => ({ plan: null, run: null }));
      if (!plan || !run?.branch) continue;
      const steps = plan.steps.map((s) => {
        const r = stepRun(run, s.id);
        return { id: s.id, title: s.title, status: r.status, ...(r.commit ? { commit: r.commit } : {}) };
      });
      best = { at: a.updatedAt, plan: { boardId: ref.id, planId: a.id, title: a.title, branch: run.branch, state: run.state, steps } };
    }
  }
  return best?.plan;
}

/** The pill's status, or null when the workspace has no folder or it isn't a git repo. */
export async function workspaceRepoStatus(store: WorkspaceStore, wsId: string): Promise<RepoStatus | null> {
  const { folder } = await store.get(wsId);
  if (!folder) return null;
  const s = await repoStatus(folder);
  if (!s) return null;
  const plan = s.branch ? await findBranchPlan(store, wsId, s.branch) : undefined;
  return plan ? { ...s, plan } : s;
}
