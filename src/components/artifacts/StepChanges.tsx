import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, CircleDashed, FileCode2, GitBranch, Loader2, Undo2, X } from 'lucide-react';
import type { Artifact, CheckResult, PlanStep, StepFile, StepFileDiff } from '../../../shared/types';
import { parsePlan, stepRun, unplannedFiles } from '../../../shared/plan';
import { DiffView } from './DiffView';

const api = window.tandem;

interface Props {
  workspaceId: string;
  boardId: string;
  plan: Artifact;
  source: string;
  /** The plan card's height, so the panel lines up with it. */
  height: number;
  onUpdate(a: Artifact): void;
  onError(err: unknown): void;
}

const KIND_MARK: Record<StepFile['kind'], { mark: string; tone: string; label: string }> = {
  added: { mark: 'A', tone: 'text-ok', label: 'Added' },
  modified: { mark: 'M', tone: 'text-accent', label: 'Modified' },
  deleted: { mark: 'D', tone: 'text-danger', label: 'Deleted' },
  renamed: { mark: 'R', tone: 'text-fg-2', label: 'Renamed' },
};

/**
 * The code a plan's steps committed and how its checks went, floating beside
 * the plan card: one tab per step, each file's diff on demand, per-file or
 * whole-step revert. Shown once a step has landed code or run checks.
 */
export function StepChanges({ workspaceId, boardId, plan, source, height, onUpdate, onError }: Props) {
  const doc = useMemo(() => parsePlan(source).plan, [source]);
  const run = plan.plan;
  const landed = useMemo(
    () => (doc ? doc.steps.map((s, i) => ({ step: s, n: i + 1, st: stepRun(run, s.id) })).filter((x) => (x.st.commit && x.st.files?.length) || x.st.checks?.length) : []),
    [doc, run],
  );
  const running = run?.state === 'running';
  const runningStep = doc?.steps.findIndex((s) => stepRun(run, s.id).status === 'running') ?? -1;
  const [picked, setPicked] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);
  // Follow the newest step as steps land, unless the user picked one.
  const latest = landed.at(-1)?.step.id ?? null;
  useEffect(() => setPicked(null), [latest]);
  const current = landed.find((x) => x.step.id === picked) ?? landed.at(-1);

  if (!doc || landed.length === 0) return null;
  if (closed) {
    return (
      <button
        className="absolute flex items-center gap-1.5 rounded-r-md border border-l-0 border-subtle bg-s2 px-2 py-1 text-[11.5px] text-fg-2 shadow-lg hover:bg-s3 hover:text-fg"
        style={{ left: '100%', top: 44, zIndex: 25 }}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => setClosed(false)}
        title="Show the code this plan changed and its checks"
      >
        <FileCode2 size={12} /> Changes
      </button>
    );
  }

  return (
    <div
      className="absolute flex w-[540px] flex-col overflow-hidden rounded-[10px] border border-subtle bg-s1 shadow-[0_8px_30px_rgba(0,0,0,0.35)]"
      style={{ left: 'calc(100% + 12px)', top: 0, maxHeight: Math.max(320, height), zIndex: 25 }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-hairline bg-s2 px-2.5">
        <FileCode2 size={13} className="text-fg-3" />
        <span className="text-[12px] font-medium text-fg">Changes</span>
        {run?.branch && (
          <span className="flex min-w-0 items-center gap-1 truncate font-mono text-[11px] text-accent" title={`From ${run.branch.base} @ ${run.branch.baseCommit.slice(0, 7)}`}>
            <GitBranch size={11} className="shrink-0" />
            <span className="truncate">{run.branch.name}</span>
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          {landed.map((x) => (
            <button
              key={x.step.id}
              className={`flex h-[22px] min-w-[22px] items-center justify-center rounded-full border px-1 font-mono text-[10.5px] ${
                x === current ? 'border-accent bg-accent-dim text-accent' : 'border-subtle text-fg-3 hover:border-strong hover:text-fg-2'
              }`}
              onClick={() => setPicked(x.step.id)}
              title={`Step ${x.n}: ${x.step.title}${unplannedFiles(x.step.files, x.st.files ?? []).size ? ' (changed files it didn\'t plan to)' : ''}`}
            >
              {x.n}
              {unplannedFiles(x.step.files, x.st.files ?? []).size > 0 && <span className="ml-0.5 h-1.5 w-1.5 rounded-full" style={{ background: 'var(--accent-2)' }} />}
            </button>
          ))}
          <button className="ml-1 flex h-6 w-6 items-center justify-center rounded text-fg-3 hover:bg-s4 hover:text-fg" onClick={() => setClosed(true)} title="Hide" aria-label="Hide changes">
            <X size={12} />
          </button>
        </div>
      </div>

      {current && (
        <StepBody
          key={current.step.id}
          workspaceId={workspaceId}
          boardId={boardId}
          planId={plan.id}
          step={current.step}
          n={current.n}
          commit={current.st.commit}
          files={current.st.files ?? []}
          checks={current.st.checks ?? []}
          fixAttempts={current.st.fixAttempts ?? 0}
          locked={running}
          onUpdate={onUpdate}
          onError={onError}
        />
      )}

      {running && runningStep >= 0 && (
        <div className="flex shrink-0 items-center gap-2 border-t border-hairline px-3 py-2 text-[11.5px] text-fg-3">
          <Loader2 size={12} className="animate-spin text-accent" /> Step {runningStep + 1} is running; its changes land here when it finishes.
        </div>
      )}
    </div>
  );
}

interface BodyProps {
  workspaceId: string;
  boardId: string;
  planId: string;
  step: PlanStep;
  n: number;
  commit?: string;
  files: StepFile[];
  checks: CheckResult[];
  fixAttempts: number;
  locked: boolean;
  onUpdate(a: Artifact): void;
  onError(err: unknown): void;
}

function StepBody(p: BodyProps) {
  // The first file starts open when the step changed only a few.
  const [open, setOpen] = useState<Set<string>>(() => new Set(p.files.length && p.files.length <= 3 ? [p.files[0].path] : []));
  const [busy, setBusy] = useState<string | null>(null);
  const unplanned = useMemo(() => unplannedFiles(p.step.files, p.files), [p.step.files, p.files]);
  const added = p.files.reduce((n, f) => n + (f.reverted ? 0 : f.added), 0);
  const removed = p.files.reduce((n, f) => n + (f.reverted ? 0 : f.removed), 0);
  const toggle = (path: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      p.onError(err);
    } finally {
      setBusy(null);
    }
  };
  const revertFile = (f: StepFile) =>
    act(f.path, async () => p.onUpdate(await api.plans.revertFile(p.workspaceId, p.boardId, p.planId, p.step.id, f.path)));
  const revertStep = () => act('step', () => api.plans.undoStep(p.workspaceId, p.boardId, p.planId, p.step.id));

  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-hairline px-3 py-2">
        <span className="min-w-0 truncate text-[12.5px] font-medium text-fg" title={p.step.title}>
          Step {p.n} · {p.step.title}
        </span>
        {p.commit && (
          <span className="shrink-0 rounded border border-hairline bg-s2 px-1.5 font-mono text-[10.5px] text-fg-2 select-text" title={p.commit}>
            {p.commit.slice(0, 7)}
          </span>
        )}
        <span className="ml-auto shrink-0 font-mono text-[11px]">
          <span className="text-ok">+{added}</span> <span className="text-danger">−{removed}</span>
          <span className="text-fg-3"> · {p.files.length} file{p.files.length === 1 ? '' : 's'}</span>
        </span>
      </div>

      {unplanned.size > 0 && (
        <div className="shrink-0 border-b border-hairline px-3 py-1.5 text-[11.5px]" style={{ color: 'var(--accent-2)' }}>
          {unplanned.size} file{unplanned.size === 1 ? '' : 's'} this step wasn't planned to change. Check {unplanned.size === 1 ? 'it' : 'them'} before you keep the step.
        </div>
      )}

      <div data-canvas-scroll className="min-h-0 flex-1 overflow-auto">
        {p.checks.length > 0 && <Checks checks={p.checks} fixAttempts={p.fixAttempts} />}
        {p.files.map((f) => (
          <FileRow
            key={f.path}
            {...p}
            file={f}
            unplanned={unplanned.has(f.path)}
            open={open.has(f.path)}
            onToggle={() => toggle(f.path)}
            reverting={busy === f.path}
            onRevert={p.locked || busy !== null ? undefined : () => void revertFile(f)}
          />
        ))}
      </div>

      {p.commit && (
      <div className="flex shrink-0 items-center gap-2 border-t border-hairline px-3 py-2">
        <button
          className="flex items-center gap-1.5 rounded-md border border-subtle bg-s2 px-2.5 py-1 text-[12px] text-[#e48a70] hover:border-strong disabled:cursor-default disabled:opacity-40"
          disabled={p.locked || busy !== null}
          onClick={() => void revertStep()}
          title="Revert this step's commit and undo what it did on the board"
        >
          {busy === 'step' ? <Loader2 size={12} className="animate-spin" /> : <Undo2 size={12} />} Revert step
        </button>
        <span className="ml-auto text-[11px] text-fg-3">{p.locked ? 'Reverting waits until the plan stops' : 'Reverts add commits; nothing is rewritten'}</span>
      </div>
      )}
    </>
  );
}

function FileRow(p: BodyProps & { file: StepFile; unplanned: boolean; open: boolean; onToggle(): void; reverting: boolean; onRevert?: () => void }) {
  const f = p.file;
  const k = KIND_MARK[f.kind];
  const [diff, setDiff] = useState<StepFileDiff | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!p.open || diff) return;
    let live = true;
    api.plans
      .stepDiff(p.workspaceId, p.boardId, p.planId, p.step.id, f.path)
      .then((d) => live && setDiff(d))
      .catch((err) => live && setFailed(err instanceof Error ? err.message : String(err)));
    return () => {
      live = false;
    };
  }, [p.open]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={`border-b border-hairline ${f.reverted ? 'opacity-50' : ''}`}>
      <div className="group flex cursor-pointer items-center gap-2 px-3 py-1.5 hover:bg-s2" onClick={p.onToggle}>
        <span className="w-3 text-fg-3">{p.open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
        <span className={`w-3 font-mono text-[11px] font-semibold ${k.tone}`} title={k.label}>
          {k.mark}
        </span>
        <span className={`min-w-0 truncate font-mono text-[11.5px] ${f.reverted ? 'text-fg-3 line-through' : 'text-fg'}`} title={f.from ? `${f.from} → ${f.path}` : f.path}>
          {f.from ? <span className="text-fg-3">{f.from} → </span> : null}
          {f.path}
        </span>
        {p.unplanned && (
          <span className="shrink-0 rounded border px-1 text-[10.5px]" style={{ color: 'var(--accent-2)', borderColor: 'color-mix(in srgb, var(--accent-2) 45%, transparent)' }} title={`Not in this step's planned files${p.step.files?.length ? `: ${p.step.files.join(', ')}` : ''}`}>
            not planned
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          <span className="font-mono text-[11px]">
            <span className="text-ok">+{f.added}</span> <span className="text-danger">−{f.removed}</span>
          </span>
          {f.reverted ? (
            <span className="rounded bg-s3 px-1.5 text-[10.5px] text-fg-3">reverted</span>
          ) : p.reverting ? (
            <Loader2 size={12} className="animate-spin text-fg-3" />
          ) : p.onRevert ? (
            <button
              className="rounded px-1.5 py-0.5 text-[11px] text-fg-3 opacity-0 hover:bg-s4 hover:text-fg group-hover:opacity-100"
              onClick={(e) => {
                e.stopPropagation();
                p.onRevert?.();
              }}
              title="Revert just this file (a new commit)"
            >
              Revert file
            </button>
          ) : null}
        </span>
      </div>
      {p.open && (
        <div className="max-h-[360px] overflow-hidden border-t border-hairline">
          {failed ? (
            <div className="px-3 py-2 text-[12px] text-danger">{failed}</div>
          ) : !diff ? (
            <div className="flex items-center gap-2 px-3 py-2 text-[12px] text-fg-3">
              <Loader2 size={12} className="animate-spin" /> Loading the diff…
            </div>
          ) : diff.binary ? (
            <div className="px-3 py-2 text-[12px] text-fg-3">Binary file; no text to compare.</div>
          ) : (
            <div style={{ height: Math.min(360, 20 + 18 * Math.max(diff.before.split('\n').length, diff.after.split('\n').length)) }}>
              <DiffView before={diff.before} after={diff.after} />
            </div>
          )}
          {diff?.truncated && <div className="border-t border-hairline px-3 py-1 text-[11px] text-fg-3">Very large file: only the start is shown.</div>}
        </div>
      )}
    </div>
  );
}

const CHECK_ICON: Record<CheckResult['status'], React.ReactNode> = {
  queued: <CircleDashed size={13} className="text-fg-3" />,
  running: <Loader2 size={13} className="animate-spin text-accent" />,
  pass: <Check size={13} strokeWidth={2.6} className="text-ok" />,
  fail: <X size={13} strokeWidth={2.6} className="text-danger" />,
  error: <X size={13} strokeWidth={2.6} className="text-danger" />,
  skipped: <CircleDashed size={13} className="text-fg-3" />,
};

/** The step's checks: one row each, failures with the end of their output. */
function Checks({ checks, fixAttempts }: { checks: CheckResult[]; fixAttempts: number }) {
  const failed = checks.filter((c) => c.status === 'fail' || c.status === 'error');
  const live = checks.some((c) => c.status === 'running' || c.status === 'queued');
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="border-b border-hairline">
      <div className="flex items-center gap-2 px-3 pt-2 pb-1 text-[10.5px] uppercase tracking-[0.08em] text-fg-3">
        Checks
        {fixAttempts > 0 && <span className="normal-case tracking-normal">· after {fixAttempts} fix attempt{fixAttempts === 1 ? '' : 's'}</span>}
        <span className={`ml-auto normal-case tracking-normal ${live ? 'text-accent' : failed.length ? 'text-danger' : 'text-ok'}`}>
          {live ? 'running…' : failed.length ? `${failed.length} failing` : 'all passing'}
        </span>
      </div>
      {checks.map((c) => {
        const bad = c.status === 'fail' || c.status === 'error';
        const shown = bad && (open === c.name || (open === null && c === failed[0]));
        return (
          <div key={c.name}>
            <div
              className={`flex items-center gap-2 px-3 py-1 ${bad && c.output ? 'cursor-pointer hover:bg-s2' : ''}`}
              onClick={() => bad && c.output && setOpen(shown ? '' : c.name)}
            >
              <span className="flex w-4 justify-center">{CHECK_ICON[c.status]}</span>
              <span className="text-[12px] text-fg">{c.name}</span>
              <span className="min-w-0 truncate font-mono text-[10.5px] text-fg-3">{c.command}</span>
              <span className={`ml-auto shrink-0 font-mono text-[10.5px] ${bad ? 'text-danger' : 'text-fg-3'}`}>
                {c.status === 'queued' ? 'queued' : c.status === 'running' ? '' : c.status === 'skipped' ? 'skipped' : c.status === 'error' ? 'error' : c.durationMs !== undefined ? `${(c.durationMs / 1000).toFixed(1)}s` : ''}
              </span>
            </div>
            {shown && c.output && (
              <pre data-canvas-scroll className="mx-3 mb-2 max-h-[180px] overflow-auto rounded-md border border-hairline bg-s0 px-2.5 py-2 font-mono text-[10.5px] leading-[1.55] text-fg-2 select-text">
                {c.output}
              </pre>
            )}
          </div>
        );
      })}
      <div className="h-1.5" />
    </div>
  );
}
