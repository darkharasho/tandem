import { useEffect, useState } from 'react';
import { CircleAlert, Download, RotateCw, X } from 'lucide-react';
import type { UpdateState } from '../../shared/types';

/** Title-bar status for auto-updates: quiet while downloading, a Restart button once ready. */
export function UpdatePill() {
  const [s, setS] = useState<UpdateState>({ phase: 'idle' });
  const [dismissed, setDismissed] = useState<string | null>(null);

  useEffect(() => {
    void window.tandem.updates.state().then(setS);
    return window.tandem.updates.onState(setS);
  }, []);

  const key = `${s.phase}:${s.version}`;
  if (s.phase === 'idle' || s.phase === 'checking' || s.phase === 'latest' || s.phase === 'off' || dismissed === key) return null;

  const base = 'no-drag flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2 text-[11.5px]';
  if (s.phase === 'downloading') {
    return (
      <div className={`${base} border-subtle bg-s2 text-fg-2`} title={`Downloading Tandem ${s.version ?? ''}`}>
        <Download size={12} className="text-accent" />
        <span>Updating{s.version ? ` to v${s.version}` : ''}</span>
        <span className="h-1 w-14 overflow-hidden rounded-full bg-s4">
          <span className="block h-full rounded-full bg-accent transition-[width]" style={{ width: `${s.percent ?? 0}%` }} />
        </span>
      </div>
    );
  }
  if (s.phase === 'ready') {
    return (
      <div className={`${base} border-ok/30 bg-ok/10 pr-1 text-ok`}>
        <span>v{s.version} ready</span>
        <button
          className="flex h-5 items-center gap-1 rounded bg-ok/20 px-1.5 font-medium hover:bg-ok/30"
          onClick={() => void window.tandem.updates.install()}
        >
          <RotateCw size={11} />
          Restart
        </button>
        <button className="flex h-5 w-5 items-center justify-center rounded hover:bg-ok/20" onClick={() => setDismissed(key)} aria-label="Later" title="Later (installs when you quit)">
          <X size={11} />
        </button>
      </div>
    );
  }
  return (
    <div className={`${base} border-danger/30 bg-danger/10 pr-1 text-danger`} title={s.message}>
      <CircleAlert size={12} />
      <span className="max-w-[220px] truncate">Update failed{s.message ? `: ${s.message}` : ''}</span>
      <button className="flex h-5 w-5 items-center justify-center rounded hover:bg-danger/20" onClick={() => setDismissed(key)} aria-label="Dismiss">
        <X size={11} />
      </button>
    </div>
  );
}
