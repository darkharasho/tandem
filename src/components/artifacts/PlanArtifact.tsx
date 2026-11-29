import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, CircleDashed, GripVertical, Loader2, Pause, Play, Plus, RotateCcw, Square, Trash2, X, Ban, Undo2, ShieldCheck, ShieldOff } from 'lucide-react';
import type { Artifact, PlanDoc, PlanStep, StepRun } from '../../../shared/types';
import { parsePlan, progress, stepRun } from '../../../shared/plan';
import { revealArtifact } from '../BoardView';
import { showChanges } from './ArtifactCard';

const api = window.tandem;

interface Props {
  workspaceId: string;
  /** Steps run the project's checks, so each can opt out. */
  hasFolder: boolean;
  boardId: string;
  artifact: Artifact;
  source: string;
  onContentSize(s: { w: number; h: number }): void;
  onUpdate(a: Artifact): void;
  onError(err: unknown): void;
}

/**
 * A plan the AI proposed: the user edits, reorders and strikes steps, then
 * approves it, and Tandem runs it one step per turn. Content edits amend the
 * plan's source; progress lives on the artifact (artifact.plan).
 */
export function PlanArtifact({ workspaceId, hasFolder, boardId, artifact: a, source, onContentSize, onUpdate, onError }: Props) {
  const parsed = useMemo(() => parsePlan(source), [source]);
  // Local copy for instant edits; replaced whenever the saved source changes.
  const [doc, setDoc] = useState<PlanDoc | null>(parsed.plan ?? null);
  useEffect(() => setDoc(parsed.plan ?? null), [parsed]);
  const run = a.plan;
  const state = run?.state ?? 'draft';
  const running = state === 'running';
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Report the natural height (steps + footer, not the stretch between) so the card can fit it.
  const body = useRef<HTMLDivElement>(null);
  const footer = useRef<HTMLDivElement>(null);
  const report = useRef(onContentSize);
  report.current = onContentSize;
  useLayoutEffect(() => {
    const b = body.current;
    const f = footer.current;
    if (!b || !f) return;
    const ro = new ResizeObserver(() => report.current({ w: b.clientWidth, h: b.offsetHeight + f.offsetHeight + 1 })); // +1 for sub-pixel rounding
    ro.observe(b);
    ro.observe(f);
    return () => ro.disconnect();
  }, [!!doc]); // eslint-disable-line react-hooks/exhaustive-deps

  const call = async <T,>(p: Promise<T>) => {
    try {
      return await p;
    } catch (err) {
      onError(err);
      return undefined;
    }
  };
  const save = async (next: PlanDoc) => {
    setDoc(next);
    const res = await call(api.plans.edit(workspaceId, boardId, a.id, next));
    if (res) onUpdate(res);
    else setDoc(parsed.plan ?? null);
  };
  const setStep = async (id: string, status: 'todo' | 'skipped') => {
    const res = await call(api.plans.setStep(workspaceId, boardId, a.id, id, status));
    if (res) onUpdate(res);
  };
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    await call(fn());
    setBusy(false);
  };

  if (!doc) {
    return <div className="p-4 text-[12.5px] text-danger">This plan can't be read: {parsed.error}</div>;
  }

  const prog = progress(doc, run);
  const hasWork = doc.steps.some((s) => ['todo', 'failed'].includes(stepRun(run, s.id).status));
  const failed = doc.steps.some((s) => stepRun(run, s.id).status === 'failed');
  const current = doc.steps.findIndex((s) => stepRun(run, s.id).status === 'running');

  const updateStep = (id: string, patch: Partial<PlanStep> | null) => {
    const steps = patch === null ? doc.steps.filter((s) => s.id !== id) : doc.steps.map((s) => (s.id === id ? { ...s, ...patch } : s));
    if (steps.length === 0) return;
    void save({ ...doc, steps });
  };
  const move = (from: number, to: number) => {
    if (from === to || from + 1 === to) return;
    const steps = [...doc.steps];
    const [s] = steps.splice(from, 1);
    steps.splice(to > from ? to - 1 : to, 0, s);
    void save({ ...doc, steps });
  };

  return (
    <div data-canvas-scroll className="h-full overflow-auto select-text">
      <div className="flex min-h-full flex-col">
        <div ref={body} className="flex flex-col">
        <div className="space-y-2.5 px-4 pt-3.5 pb-2">
          {doc.goal && <p className="text-[12.5px] leading-relaxed text-fg-2">{doc.goal}</p>}
          <ProgressBar done={prog.done} skipped={prog.skipped} total={prog.total} running={current >= 0} />
        </div>

        <StepList
          steps={doc.steps}
          run={run}
          planRunning={running}
          editing={editing}
          setEditing={setEditing}
          onEdit={updateStep}
          hasFolder={hasFolder}
          onMove={move}
          onSkip={(id, skip) => void setStep(id, skip ? 'skipped' : 'todo')}
          onUndo={(id) => void act(() => api.plans.undoStep(workspaceId, boardId, a.id, id))}
          undoDisabled={running || busy}
        />

        {editing === 'new' ? (
          <div className="px-3 pb-2">
            <StepEditor
              step={{ id: '', title: '' }}
              onDone={(s) => {
                setEditing(null);
                if (s) void save({ ...doc, steps: [...doc.steps, s] });
              }}
            />
          </div>
        ) : (
          <button
            data-export-skip
            className="mx-3 mb-2 flex items-center gap-1.5 self-start rounded-md px-2 py-1 text-[12px] text-fg-3 hover:bg-s3 hover:text-fg-2"
            onClick={() => setEditing('new')}
          >
            <Plus size={12} /> Add step
          </button>
        )}
        </div>

        <div ref={footer} data-export-skip className="sticky bottom-0 mt-auto flex items-center gap-2 border-t border-hairline bg-s1/95 px-3 py-2 backdrop-blur">
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-fg-3" aria-live="polite">
            {running
              ? run?.pausing
                ? 'Pausing after this step…'
                : current >= 0
                  ? `Running step ${current + 1} of ${doc.steps.length}`
                  : 'Running…'
              : state === 'draft'
                ? 'Review the steps, then approve'
                : prog.finished
                  ? 'All steps done'
                  : failed
                    ? 'A step failed. Fix it up or retry'
                    : `Paused · ${prog.done + prog.skipped} of ${prog.total} done`}
          </span>
          {running ? (
            <>
              {!run?.pausing && (
                <FooterButton onClick={() => void act(() => api.plans.pause(workspaceId, boardId))} title="Stop after the current step">
                  <Pause size={12} /> Pause
                </FooterButton>
              )}
              <FooterButton onClick={() => void act(() => api.agent.stop(workspaceId, boardId))} title="Stop now">
                <Square size={11} /> Stop
              </FooterButton>
            </>
          ) : hasWork ? (
            <FooterButton primary disabled={busy} onClick={() => void act(() => api.plans.run(workspaceId, boardId, a.id))}>
              {state === 'draft' ? (
                <>
                  <Check size={13} strokeWidth={2.4} /> Approve &amp; run
                </>
              ) : failed ? (
                <>
                  <RotateCcw size={12} /> Retry
                </>
              ) : (
                <>
                  <Play size={12} /> Resume
                </>
              )}
            </FooterButton>
          ) : prog.finished ? (
            <span className="flex items-center gap-1 text-[11.5px] text-ok">
              <Check size={13} strokeWidth={2.4} />
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function ProgressBar({ done, skipped, total, running }: { done: number; skipped: number; total: number; running: boolean }) {
  const pct = (n: number) => `${(n / Math.max(1, total)) * 100}%`;
  return (
    <div className="flex items-center gap-2.5">
      <div className="relative h-1 flex-1 overflow-hidden rounded-full bg-s3">
        <div className="absolute inset-y-0 left-0 rounded-full bg-accent transition-[width] duration-500" style={{ width: pct(done) }} />
        <div className="absolute inset-y-0 rounded-full bg-fg-3/40" style={{ left: pct(done), width: pct(skipped) }} />
        {running && <div className="absolute inset-y-0 w-8 animate-pulse rounded-full bg-accent/50" style={{ left: pct(done + skipped) }} />}
      </div>
      <span className="font-mono text-[10.5px] text-fg-3">
        {done}/{total - skipped}
      </span>
    </div>
  );
}

interface ListProps {
  steps: PlanStep[];
  run: Artifact['plan'];
  planRunning: boolean;
  editing: string | null;
  setEditing(id: string | null): void;
  onEdit(id: string, patch: Partial<PlanStep> | null): void;
  hasFolder: boolean;
  onMove(from: number, to: number): void;
  onSkip(id: string, skip: boolean): void;
  onUndo(id: string): void;
  undoDisabled: boolean;
}

/** Steps, reordered by dragging the grip (pointer events: native DnD misbehaves under the canvas transform). */
function StepList(p: ListProps) {
  const list = useRef<HTMLOListElement>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);

  const targetAt = (clientY: number) => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>(':scope > li') ?? [])];
    const i = rows.findIndex((r) => {
      const b = r.getBoundingClientRect();
      return clientY < b.top + b.height / 2;
    });
    return i < 0 ? rows.length : i;
  };

  return (
    <ol ref={list} className="relative flex flex-col px-2 pb-1">
      {p.steps.map((s, i) => {
        const st = stepRun(p.run, s.id);
        return (
          <li key={s.id || `new-${i}`} className="relative">
            {drag && drag.to === i && drag.from !== i && drag.from + 1 !== i && <DropLine top />}
            <StepRow
              n={i + 1}
              step={s}
              st={st}
              editing={p.editing === s.id}
              dragging={drag?.from === i}
              locked={st.status === 'running'}
              onStartEdit={() => p.setEditing(s.id)}
              onDone={(next) => {
                p.setEditing(null);
                if (next) p.onEdit(s.id, next);
              }}
              onDelete={() => p.onEdit(s.id, null)}
              onChecks={p.hasFolder ? (on) => p.onEdit(s.id, { checks: on ? undefined : [] }) : undefined}
              onSkip={(skip) => p.onSkip(s.id, skip)}
              onUndo={() => p.onUndo(s.id)}
              undoDisabled={p.undoDisabled}
              grip={{
                onPointerDown: (e) => {
                  if (e.button !== 0) return;
                  e.stopPropagation();
                  e.preventDefault();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDrag({ from: i, to: i });
                },
                onPointerMove: (e) => drag && setDrag({ ...drag, to: targetAt(e.clientY) }),
                onPointerUp: () => {
                  if (drag) p.onMove(drag.from, drag.to);
                  setDrag(null);
                },
                onPointerCancel: () => setDrag(null),
              }}
            />
            {drag && i === p.steps.length - 1 && drag.to === p.steps.length && drag.from !== i && <DropLine />}
          </li>
        );
      })}
    </ol>
  );
}

function DropLine({ top }: { top?: boolean }) {
  return <div className={`pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-accent ${top ? '-top-px' : '-bottom-px'}`} />;
}

interface RowProps {
  n: number;
  step: PlanStep;
  st: StepRun;
  editing: boolean;
  dragging: boolean;
  locked: boolean;
  onStartEdit(): void;
  onDone(step: PlanStep | null): void;
  onDelete(): void;
  /** Turns the project's checks on or off for this step; absent without a project folder. */
  onChecks?(on: boolean): void;
  onSkip(skip: boolean): void;
  onUndo(): void;
  undoDisabled: boolean;
  grip: React.HTMLAttributes<HTMLSpanElement>;
}

function StepRow(p: RowProps) {
  const { step: s, st } = p;
  if (p.editing) {
    return (
      <div className="py-1">
        <StepEditor step={s} onDone={p.onDone} />
      </div>
    );
  }
  const skipped = st.status === 'skipped';
  const done = st.status === 'done';
  const noChecks = !!p.onChecks && s.checks?.length === 0;
  return (
    <div
      className={`group flex gap-2 rounded-lg px-1.5 py-2 transition-colors ${p.dragging ? 'bg-s3 opacity-70' : st.status === 'running' ? 'bg-accent-dim' : 'hover:bg-s2'}`}
    >
      <span
        {...p.grip}
        data-export-skip
        className="mt-0.5 -ml-0.5 flex h-5 w-3.5 shrink-0 cursor-grab items-center justify-center text-fg-3 opacity-0 group-hover:opacity-100 active:cursor-grabbing"
        title="Drag to reorder"
      >
        <GripVertical size={12} />
      </span>
      <StatusIcon status={st.status} n={p.n} />
      <div className="min-w-0 flex-1" onDoubleClick={() => !p.locked && p.onStartEdit()}>
        <div className={`text-[13px] leading-snug ${skipped ? 'text-fg-3 line-through' : done ? 'text-fg-2' : 'text-fg'}`}>{s.title}</div>
        {s.detail && <div className={`mt-0.5 text-[12px] leading-relaxed text-fg-3 ${skipped ? 'line-through' : ''}`}>{s.detail}</div>}
        {noChecks && (
          <div className="mt-1 flex items-center gap-1 text-[11px] text-fg-3" title="Tandem won't run the project's checks after this step">
            <ShieldOff size={11} /> No checks
          </div>
        )}
        {st.summary && st.status !== 'running' && (
          <div className={`mt-1 text-[12px] leading-relaxed ${st.status === 'failed' ? 'text-danger' : 'text-ok'}`}>{st.summary}</div>
        )}
        {st.changes && st.changes.length > 0 && st.status !== 'running' && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {st.changes.map((c) => (
              <button
                key={c.artifactId}
                className="rounded border border-subtle px-1.5 py-px text-[11px] text-fg-2 hover:border-strong hover:text-fg"
                onClick={() => {
                  revealArtifact(c.artifactId);
                  if (c.from > 0) showChanges(c.artifactId, c.to, c.from);
                }}
                title={c.from === 0 ? 'Show on the board' : 'Show what this step changed'}
              >
                {c.title} <span className="font-mono text-[10px] text-fg-3">{c.from === 0 ? 'new' : `v${c.from}→v${c.to}`}</span>
              </button>
            ))}
            <button
              data-export-skip
              className="flex items-center gap-1 rounded px-1.5 py-px text-[11px] text-fg-3 hover:bg-s3 hover:text-fg disabled:pointer-events-none disabled:opacity-40"
              onClick={p.onUndo}
              disabled={p.undoDisabled}
              title="Put these cards back as they were before this step (as new versions; cards it created go to the trash)"
            >
              <Undo2 size={11} /> Undo step
            </button>
          </div>
        )}
      </div>
      {!p.locked && (
        <div data-export-skip className="flex shrink-0 items-start gap-0.5 opacity-0 group-hover:opacity-100">
          {(st.status === 'todo' || skipped) && (
            <RowButton label={skipped ? 'Include this step' : 'Skip this step'} onClick={() => p.onSkip(!skipped)}>
              {skipped ? <RotateCcw size={11} /> : <Ban size={11} />}
            </RowButton>
          )}
          {p.onChecks && st.status !== 'done' && (
            <RowButton label={noChecks ? 'Run the checks after this step' : "Don't run the checks after this step"} onClick={() => p.onChecks!(noChecks)}>
              {noChecks ? <ShieldCheck size={11} /> : <ShieldOff size={11} />}
            </RowButton>
          )}
          <RowButton label="Delete step" onClick={p.onDelete} danger>
            <Trash2 size={11} />
          </RowButton>
        </div>
      )}
    </div>
  );
}

function StatusIcon({ status, n }: { status: StepRun['status']; n: number }) {
  const base = 'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full';
  switch (status) {
    case 'running':
      return (
        <span className={`${base} text-accent`}>
          <Loader2 size={15} className="animate-spin" />
        </span>
      );
    case 'done':
      return (
        <span className={`${base} bg-ok/15 text-ok`}>
          <Check size={12} strokeWidth={2.6} />
        </span>
      );
    case 'failed':
      return (
        <span className={`${base} bg-danger/15 text-danger`}>
          <X size={12} strokeWidth={2.6} />
        </span>
      );
    case 'skipped':
      return (
        <span className={`${base} text-fg-3`}>
          <CircleDashed size={15} />
        </span>
      );
    default:
      return <span className={`${base} border border-strong font-mono text-[10px] text-fg-2`}>{n}</span>;
  }
}

/** Title + optional detail. Enter saves (Shift+Enter in the detail for a new line), Esc cancels. */
function StepEditor({ step, onDone }: { step: PlanStep; onDone(s: PlanStep | null): void }) {
  const [title, setTitle] = useState(step.title);
  const [detail, setDetail] = useState(step.detail ?? '');
  const root = useRef<HTMLDivElement>(null);
  const finished = useRef(false);
  const finish = (commit: boolean) => {
    if (finished.current) return;
    finished.current = true;
    const t = title.trim();
    const d = detail.trim();
    if (!commit || !t || (t === step.title && d === (step.detail ?? ''))) return onDone(null);
    onDone({ id: step.id, title: t, ...(d ? { detail: d } : {}) });
  };
  const keys = (e: React.KeyboardEvent, multiline: boolean) => {
    e.stopPropagation();
    if (e.key === 'Escape') finish(false);
    else if (e.key === 'Enter' && !(multiline && e.shiftKey)) {
      e.preventDefault();
      finish(true);
    }
  };
  return (
    <div
      ref={root}
      className="space-y-1.5 rounded-lg border border-strong bg-s2 p-2"
      onBlur={(e) => !root.current?.contains(e.relatedTarget as Node) && finish(true)}
    >
      <input
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => keys(e, false)}
        placeholder="Step"
        maxLength={200}
        className="w-full bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-3"
      />
      <textarea
        value={detail}
        onChange={(e) => setDetail(e.target.value)}
        onKeyDown={(e) => keys(e, true)}
        placeholder="Details (optional)"
        rows={2}
        maxLength={2000}
        className="w-full resize-none bg-transparent text-[12px] leading-relaxed text-fg-2 outline-none placeholder:text-fg-3"
      />
    </div>
  );
}

function RowButton({ label, onClick, danger, children }: { label: string; onClick(): void; danger?: boolean; children: React.ReactNode }) {
  return (
    <button
      className={`flex h-5 w-5 items-center justify-center rounded text-fg-3 hover:bg-s4 ${danger ? 'hover:text-danger' : 'hover:text-fg'}`}
      onClick={onClick}
      title={label}
      aria-label={label}
    >
      {children}
    </button>
  );
}

function FooterButton({ primary, disabled, onClick, title, children }: { primary?: boolean; disabled?: boolean; onClick(): void; title?: string; children: React.ReactNode }) {
  return (
    <button
      className={`flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium whitespace-nowrap transition-colors disabled:opacity-40 ${
        primary ? 'bg-accent text-s0 hover:bg-accent-hover' : 'border border-subtle text-fg-2 hover:border-strong hover:text-fg'
      }`}
      onClick={onClick}
      disabled={disabled}
      title={title}
    >
      {children}
    </button>
  );
}
