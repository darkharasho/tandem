import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, GitBranch, Undo2, Workflow } from 'lucide-react';
import { pillView, type RepoStatus } from '../../shared/branchStatus';

/** How often the branch is re-read while the window is focused (it can change outside Tandem). */
const POLL_MS = 10_000;
/** Agent events come in bursts; refresh once they settle. */
const EVENT_DEBOUNCE_MS = 400;

interface Props {
  workspaceId: string;
  /** Brings a plan into view, switching boards if needed. */
  onShowPlan: (boardId: string, planId: string) => void;
}

/** The linked folder's git branch, and the plan committing to it. Hidden when the folder isn't a git repo. */
export function BranchPill({ workspaceId, onShowPlan }: Props) {
  const [status, setStatus] = useState<RepoStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const refresh = useCallback(() => {
    window.tandem.repo
      .status(workspaceId)
      .then(setStatus)
      .catch(() => setStatus(null));
  }, [workspaceId]);

  useEffect(() => {
    setStatus(null);
    refresh();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = window.tandem.agent.onEvent((e) => {
      if (e.workspaceId !== workspaceId) return;
      clearTimeout(timer);
      timer = setTimeout(refresh, EVENT_DEBOUNCE_MS);
    });
    const poll = setInterval(() => document.hasFocus() && refresh(), POLL_MS);
    window.addEventListener('focus', refresh);
    return () => {
      off();
      clearTimeout(timer);
      clearInterval(poll);
      window.removeEventListener('focus', refresh);
    };
  }, [workspaceId, refresh]);

  useEffect(() => {
    if (!open) return;
    refresh();
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, refresh]);

  if (!status) return null;
  const v = pillView(status);
  const plan = status.plan;
  const running = plan?.state === 'running';

  const tone =
    v.tone === 'run'
      ? 'border-accent/45 bg-accent-dim text-accent'
      : v.tone === 'fail'
        ? 'border-danger/50 bg-danger/10 text-danger'
        : 'border-subtle text-fg-2 hover:border-strong hover:text-fg';
  const title = v.changed ? `${v.changed} uncommitted change${v.changed === 1 ? '' : 's'}` : 'Branch of the linked folder';

  const copy = () => {
    if (!status.branch) return;
    void navigator.clipboard.writeText(status.branch).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  };
  const switchBack = () => {
    setError(null);
    window.tandem.repo
      .switchToBase(workspaceId)
      .then(() => {
        refresh();
        setOpen(false);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };

  return (
    <div ref={ref} className="no-drag relative shrink-0">
      <button
        className={`flex h-6 max-w-[300px] items-center gap-1.5 rounded-full border px-2 font-mono text-[11.5px] ${tone}`}
        onClick={() => {
          setError(null);
          setOpen((o) => !o);
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={title}
      >
        {v.tone === 'run' && <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-current" />}
        <GitBranch size={12} className="shrink-0" />
        <span className="truncate">{v.name}</span>
        {v.badge && <span className="shrink-0 rounded-full bg-black/25 px-1.5 py-px font-sans text-[10.5px]">{v.badge}</span>}
        {v.changed !== undefined && (
          <span className="flex shrink-0 items-center gap-1 font-sans text-[11px]" style={{ color: 'var(--accent-2)' }}>
            <span className="h-1.5 w-1.5 rounded-full bg-current" />
            {v.changed} changed
          </span>
        )}
      </button>

      {open && (
        <div className="absolute left-0 top-8 z-50 w-[330px] overflow-hidden rounded-xl border border-subtle bg-s3 shadow-2xl shadow-black/50" role="dialog" aria-label="Branch">
          <div className="border-b border-hairline px-3 pb-2 pt-2.5">
            <div className="truncate font-mono text-[12px] text-fg">{v.name}</div>
            <div className="mt-0.5 text-[11px] text-fg-3">
              {plan ? (
                <>
                  from {plan.branch.base} @ <span className="font-mono">{plan.branch.baseCommit.slice(0, 7)}</span> · made for “{plan.title}”
                </>
              ) : status.changed ? (
                `${status.changed} uncommitted change${status.changed === 1 ? '' : 's'}. Approving a plan commits only the files its steps change.`
              ) : (
                'No uncommitted changes.'
              )}
            </div>
          </div>

          {plan && (
            <ol className="max-h-64 overflow-y-auto py-1">
              {plan.steps.map((s, i) => (
                <li key={s.id} className="flex items-center gap-2 px-3 py-1.5 text-[12px]">
                  <StepMark status={s.status} n={i + 1} />
                  <span className={`min-w-0 flex-1 truncate ${s.status === 'todo' || s.status === 'skipped' ? 'text-fg-3' : 'text-fg-2'}`}>{s.title}</span>
                  <span className={`shrink-0 font-mono text-[10.5px] ${s.status === 'failed' ? 'text-danger' : 'text-fg-3'}`}>
                    {s.commit ? s.commit.slice(0, 7) : s.status === 'running' ? 'running…' : s.status === 'failed' ? 'failed' : s.status === 'skipped' ? 'skipped' : ''}
                  </span>
                </li>
              ))}
            </ol>
          )}

          <div className="border-t border-hairline p-1.5">
            {plan && (
              <Action
                icon={<Workflow size={12} />}
                label="Show plan on board"
                onClick={() => {
                  setOpen(false);
                  onShowPlan(plan.boardId, plan.planId);
                }}
              />
            )}
            {status.branch && <Action icon={copied ? <Check size={12} /> : <Copy size={12} />} label={copied ? 'Copied' : 'Copy branch name'} onClick={copy} />}
            {plan && (
              <Action
                icon={<Undo2 size={12} />}
                label={`Switch back to ${plan.branch.base}`}
                hint={running ? 'after the run' : undefined}
                disabled={running}
                onClick={switchBack}
              />
            )}
            {error && <div className="px-2 pb-1 pt-1.5 text-[11.5px] text-danger">{error}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

function StepMark({ status, n }: { status: string; n: number }) {
  const cls =
    status === 'done'
      ? 'border-ok/50 bg-ok/15 text-ok'
      : status === 'running'
        ? 'border-accent/60 bg-accent-dim text-accent'
        : status === 'failed'
          ? 'border-danger/50 bg-danger/10 text-danger'
          : 'border-subtle text-fg-3';
  return (
    <span className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border text-[10px] ${cls}`}>
      {status === 'done' ? '✓' : status === 'failed' ? '!' : n}
    </span>
  );
}

function Action({ icon, label, hint, disabled, onClick }: { icon: React.ReactNode; label: string; hint?: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] ${disabled ? 'cursor-default text-fg-3' : 'text-fg-2 hover:bg-s4 hover:text-fg'}`}
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
    >
      <span className="flex w-3.5 justify-center">{icon}</span>
      <span className="flex-1">{label}</span>
      {hint && <span className="text-[11px] text-fg-3">{hint}</span>}
    </button>
  );
}
