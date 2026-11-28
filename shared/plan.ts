// Pure helpers for plan artifacts, shared by the main process, renderer and tests.

import { MAX_ITEMS } from './items';
import type { ItemChange, PlanDoc, PlanRun, PlanStep, StepChange, StepRun, StepStatus } from './types';

export const MAX_STEPS = 40;
const MAX_TITLE = 200;
const MAX_DETAIL = 2000;
const MAX_GOAL = 1000;
const MAX_SUMMARY = 400;
const STEP_ID = /^[A-Za-z0-9_-]{1,40}$/;
const STATUSES: StepStatus[] = ['todo', 'running', 'done', 'failed', 'skipped'];

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/[ \t]+/g, ' ').slice(0, max) : '');

/**
 * Reads a plan's JSON source. Steps may be strings or {id?, title, detail?};
 * missing or clashing ids get fresh ones (s1, s2…) so status can follow a step
 * through edits and reordering. `reserved` ids (steps the run remembers) are
 * never handed out, so a new step can't inherit a deleted one's status.
 */
export function parsePlan(source: string, reserved: Iterable<string> = []): { plan: PlanDoc; error?: undefined } | { plan?: undefined; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch (err) {
    return { error: `not valid JSON (${err instanceof Error ? err.message : String(err)})` };
  }
  const obj = Array.isArray(raw) ? { steps: raw } : raw;
  if (!obj || typeof obj !== 'object' || !Array.isArray((obj as { steps?: unknown }).steps)) {
    return { error: 'expected {"goal": "...", "steps": [{"title": "..."}]}' };
  }
  const { goal, steps } = obj as { goal?: unknown; steps: unknown[] };
  if (steps.length === 0) return { error: 'a plan needs at least one step' };
  if (steps.length > MAX_STEPS) return { error: `a plan can have at most ${MAX_STEPS} steps` };
  const used = new Set<string>();
  const out: PlanStep[] = [];
  const pending: number[] = [];
  for (const [i, s] of steps.entries()) {
    const item = typeof s === 'string' ? { title: s } : (s as Record<string, unknown>);
    const title = text(item?.title, MAX_TITLE);
    if (!title) return { error: `step ${i + 1} has no title` };
    const step: PlanStep = { id: '', title };
    const detail = text(item.detail, MAX_DETAIL);
    if (detail) step.detail = detail;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (STEP_ID.test(id) && !used.has(id)) {
      step.id = id;
      used.add(id);
    } else pending.push(i);
    out.push(step);
  }
  const taken = new Set([...used, ...reserved]);
  let n = 1;
  for (const i of pending) {
    while (taken.has(`s${n}`)) n++;
    taken.add(`s${n}`);
    out[i].id = `s${n}`;
    used.add(`s${n}`);
  }
  const plan: PlanDoc = { steps: out };
  const g = text(goal, MAX_GOAL);
  if (g) plan.goal = g;
  return { plan };
}

export const serializePlan = (plan: PlanDoc) => JSON.stringify(plan, null, 2) + '\n';

export const newRun = (): PlanRun => ({ state: 'draft', steps: {} });

export const stepRun = (run: PlanRun | undefined, id: string): StepRun => run?.steps[id] ?? { status: 'todo' };

/** First step still to do, in order. */
export function nextStep(plan: PlanDoc, run: PlanRun | undefined): PlanStep | undefined {
  return plan.steps.find((s) => stepRun(run, s.id).status === 'todo');
}

export function progress(plan: PlanDoc, run: PlanRun | undefined) {
  let done = 0;
  let skipped = 0;
  for (const s of plan.steps) {
    const st = stepRun(run, s.id).status;
    if (st === 'done') done++;
    else if (st === 'skipped') skipped++;
  }
  return { done, skipped, total: plan.steps.length, finished: done + skipped === plan.steps.length };
}

/** Combines a step's earlier changes with new ones: earliest `from`, latest `to` per artifact. */
export function mergeChanges(prev: StepChange[] | undefined, next: StepChange[]): StepChange[] {
  const by = new Map((prev ?? []).map((c) => [c.artifactId, { ...c }]));
  for (const c of next) {
    const p = by.get(c.artifactId);
    by.set(c.artifactId, p ? { ...p, title: c.title, to: c.to } : { ...c });
  }
  return [...by.values()];
}

const ITEM_TYPES = ['sticky', 'shape', 'arrow'];

function validItemChange(c: unknown): c is ItemChange {
  if (!c || typeof c !== 'object') return false;
  const { id, before } = c as { id?: unknown; before?: unknown };
  if (typeof id !== 'string') return false;
  if (before === null) return true;
  if (!before || typeof before !== 'object') return false;
  const b = before as { id?: unknown; type?: unknown };
  return b.id === id && typeof b.type === 'string' && ITEM_TYPES.includes(b.type);
}

/** Keeps a run well-formed (it round-trips through board.json and IPC). */
export function cleanRun(r: unknown): PlanRun {
  const run = (r && typeof r === 'object' ? r : {}) as Partial<PlanRun>;
  const state = (['draft', 'running', 'paused', 'done'] as const).includes(run.state as never) ? run.state! : 'draft';
  const steps: Record<string, StepRun> = {};
  for (const [id, s] of Object.entries(run.steps && typeof run.steps === 'object' ? run.steps : {})) {
    if (!STEP_ID.test(id) || !s || !STATUSES.includes(s.status)) continue;
    const out: StepRun = { status: s.status };
    const summary = text(s.summary, MAX_SUMMARY);
    if (summary) out.summary = summary;
    if (Array.isArray(s.changes)) {
      out.changes = s.changes
        .filter((c) => c && typeof c.artifactId === 'string' && Number.isInteger(c.from) && Number.isInteger(c.to) && c.from >= 0 && c.to >= 1)
        .slice(0, 50)
        .map((c) => ({ artifactId: c.artifactId, title: text(c.title, 120), from: c.from, to: c.to }));
    }
    if (Array.isArray(s.itemChanges)) {
      const kept = s.itemChanges.filter(validItemChange).slice(0, MAX_ITEMS);
      if (kept.length) out.itemChanges = kept;
    }
    if (typeof s.finishedAt === 'string') out.finishedAt = s.finishedAt;
    steps[id] = out;
  }
  return { state, ...(run.pausing ? { pausing: true } : {}), steps };
}

/** A reply's first sentence, as a fallback step summary. */
export function firstSentence(reply: string, max = 160): string {
  const t = reply.replace(/\s+/g, ' ').trim();
  const m = t.match(/^.+?[.!?](?=\s|$)/);
  const s = m ? m[0] : t;
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
