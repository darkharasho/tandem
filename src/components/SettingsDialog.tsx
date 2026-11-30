import { useEffect, useRef, useState } from 'react';
import { CircleAlert, Download, RefreshCw, RotateCw, X } from 'lucide-react';
import type { UpdateState, Workspace } from '../../shared/types';
import { EFFORTS, MODELS, type AppSettings } from '../../shared/settings';

interface Props {
  workspace: Workspace;
  onSetAutoApproveShell: (on: boolean) => void;
  onClose: () => void;
}

/** App settings: the AI's model and effort, when it asks first, and updates. */
export function SettingsDialog({ workspace, onSetAutoApproveShell, onClose }: Props) {
  const [s, setS] = useState<AppSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void window.tandem.settings.get().then(setS, (e: Error) => setError(e.message));
  }, []);

  // Keys stay in the dialog: the board's shortcuts (Delete, tool letters) listen on the window.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);

  const change = (patch: Partial<AppSettings>) => {
    if (s) setS({ ...s, ...patch });
    window.tandem.settings.update(patch).then(setS, (e: Error) => setError(e.message));
  };

  return (
    <div className="no-drag fixed inset-0 z-[100] flex items-start justify-center bg-black/50 pt-[10vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') onClose();
        }}
        className="outline-none w-[480px] max-w-[92vw] overflow-hidden rounded-xl border border-subtle bg-s3 shadow-2xl shadow-black/50">
        <div className="flex items-center justify-between border-b border-hairline px-4 py-3">
          <h2 className="text-[13.5px] font-semibold text-fg">Settings</h2>
          <button className="flex h-6 w-6 items-center justify-center rounded-md text-fg-3 hover:bg-s4 hover:text-fg" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        </div>

        <div className="max-h-[70vh] space-y-5 overflow-y-auto px-4 py-4">
          {error && <p className="rounded-md bg-danger/10 px-2.5 py-1.5 text-[12px] text-danger">{error}</p>}

          <Section title="AI" hint="Applies to every workspace, from the AI's next reply.">
            <Row label="Model">
              <select
                className="h-7 rounded-md border border-subtle bg-s2 px-2 text-[12.5px] text-fg outline-none focus:border-accent"
                value={s?.model ?? ''}
                disabled={!s}
                onChange={(e) => change({ model: e.target.value as AppSettings['model'] })}
              >
                {MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} — {m.hint}
                  </option>
                ))}
              </select>
            </Row>
            <Row label="Effort" sub="Higher thinks longer before answering.">
              <div className="flex overflow-hidden rounded-md border border-subtle" role="radiogroup" aria-label="Effort">
                {EFFORTS.map((e) => (
                  <button
                    key={e.id}
                    role="radio"
                    aria-checked={s?.effort === e.id}
                    disabled={!s}
                    className={`h-7 px-2 text-[11.5px] ${s?.effort === e.id ? 'bg-accent/20 text-fg' : 'text-fg-2 hover:bg-s4 hover:text-fg'}`}
                    onClick={() => change({ effort: e.id })}
                  >
                    {e.label}
                  </button>
                ))}
              </div>
            </Row>
            <Row label="Show its thinking" sub="The AI's reasoning, live in the conversation.">
              <Toggle on={s?.showThinking ?? false} disabled={!s} label="Show its thinking" onChange={(on) => change({ showThinking: on })} />
            </Row>
          </Section>

          <Section title="Permissions">
            {workspace.folder && (
              <Row label="Ask first in this workspace" sub="Before running commands or changing files outside the project folder.">
                <Toggle
                  on={!workspace.autoApproveShell}
                  disabled={s?.neverAsk}
                  label="Ask first in this workspace"
                  onChange={(on) => onSetAutoApproveShell(!on)}
                />
              </Row>
            )}
            <Row label="Never ask, in any workspace" sub="Commands and changes outside the folder run without an approval card.">
              <Toggle on={s?.neverAsk ?? false} disabled={!s} label="Never ask, in any workspace" onChange={(on) => change({ neverAsk: on })} />
            </Row>
            {s?.neverAsk && (
              <p className="flex items-start gap-1.5 rounded-md bg-danger/10 px-2.5 py-1.5 text-[11.5px] text-danger">
                <CircleAlert size={12} className="mt-px shrink-0" />
                The AI can run any command and change any file your account can, without checking with you.
              </p>
            )}
          </Section>

          <Section title="Updates">
            <Updates />
          </Section>
        </div>
      </div>
    </div>
  );
}

function Updates() {
  const [version, setVersion] = useState('');
  const [u, setU] = useState<UpdateState>({ phase: 'idle' });

  useEffect(() => {
    void window.tandem.updates.version().then(setVersion);
    void window.tandem.updates.state().then(setU);
    return window.tandem.updates.onState(setU);
  }, []);

  const status =
    u.phase === 'off'
      ? version === 'dev'
        ? 'Updates are off in development builds.'
        : "This copy of Tandem can't update itself."
      : u.phase === 'checking'
        ? 'Checking…'
        : u.phase === 'latest'
          ? "You're on the latest version."
          : u.phase === 'downloading'
            ? `Downloading v${u.version ?? ''}… ${u.percent ?? 0}%`
            : u.phase === 'ready'
              ? `v${u.version} is ready to install.`
              : u.phase === 'error'
                ? `Update failed${u.message ? `: ${u.message}` : ''}`
                : '';

  return (
    <Row label={`Tandem ${version === 'dev' ? '(dev build)' : version ? `v${version}` : ''}`} sub={status || undefined} subTone={u.phase === 'error' ? 'danger' : u.phase === 'latest' || u.phase === 'ready' ? 'ok' : undefined}>
      {u.phase === 'ready' ? (
        <button className="flex h-7 items-center gap-1.5 rounded-md bg-ok/20 px-2.5 text-[12px] font-medium text-ok hover:bg-ok/30" onClick={() => void window.tandem.updates.install()}>
          <RotateCw size={12} />
          Restart
        </button>
      ) : (
        <button
          className="flex h-7 items-center gap-1.5 rounded-md border border-subtle px-2.5 text-[12px] text-fg-2 hover:bg-s4 hover:text-fg disabled:opacity-50 disabled:hover:bg-transparent"
          disabled={u.phase === 'off' || u.phase === 'checking' || u.phase === 'downloading'}
          onClick={() => void window.tandem.updates.check()}
        >
          {u.phase === 'downloading' ? <Download size={12} /> : <RefreshCw size={12} className={u.phase === 'checking' ? 'animate-spin' : ''} />}
          Check for updates
        </button>
      )}
    </Row>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-fg-3">{title}</h3>
      {hint && <p className="mt-0.5 text-[11.5px] text-fg-3">{hint}</p>}
      <div className="mt-2 space-y-3">{children}</div>
    </section>
  );
}

function Row({ label, sub, subTone, children }: { label: string; sub?: string; subTone?: 'ok' | 'danger'; children: React.ReactNode }) {
  const tone = subTone === 'ok' ? 'text-ok' : subTone === 'danger' ? 'text-danger' : 'text-fg-3';
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="text-[12.5px] text-fg">{label}</div>
        {sub && <div className={`text-[11.5px] ${tone}`}>{sub}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function Toggle({ on, disabled, label, onChange }: { on: boolean; disabled?: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      className={`relative h-[18px] w-8 rounded-full transition-colors disabled:opacity-40 ${on ? 'bg-accent' : 'bg-s4'}`}
      onClick={() => onChange(!on)}
    >
      <span className={`absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white transition-[left] ${on ? 'left-[16px]' : 'left-[2px]'}`} />
    </button>
  );
}
