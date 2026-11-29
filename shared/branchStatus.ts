// The title bar's branch pill: what the linked folder has checked out, and
// the plan (if any) that's committing to it.

import type { PlanBranch, PlanState, StepStatus } from './types';

/** A plan whose branch is checked out, with what the pill's popover lists. */
export interface BranchPlan {
  boardId: string;
  planId: string;
  title: string;
  branch: PlanBranch;
  state: PlanState;
  steps: { id: string; title: string; status: StepStatus; commit?: string }[];
}

export interface RepoStatus {
  /** Null when HEAD is detached or has no commits. */
  branch: string | null;
  /** Files that differ from HEAD, untracked ones included. */
  changed: number;
  plan?: BranchPlan;
}

export interface PillView {
  /** run: accent, a plan is committing now. fail: a step failed and the plan stopped. */
  tone: 'idle' | 'run' | 'fail';
  name: string;
  /** Step counter or plan state, beside the name. */
  badge?: string;
  /** Uncommitted files, shown when no plan is on the branch. */
  changed?: number;
}

export function pillView(s: RepoStatus): PillView {
  const name = s.branch ?? 'detached HEAD';
  const p = s.plan;
  if (!p) return s.changed > 0 ? { tone: 'idle', name, changed: s.changed } : { tone: 'idle', name };
  const done = p.steps.filter((x) => x.status === 'done').length;
  const count = `${done} / ${p.steps.length}`;
  const failed = p.steps.findIndex((x) => x.status === 'failed');
  if (p.state === 'running') return { tone: 'run', name, badge: count };
  if (failed >= 0) return { tone: 'fail', name, badge: `step ${failed + 1} failed` };
  if (p.state === 'done' || p.steps.every((x) => x.status === 'done' || x.status === 'skipped')) return { tone: 'idle', name, badge: 'done' };
  return { tone: 'idle', name, badge: `paused ${count}` };
}
