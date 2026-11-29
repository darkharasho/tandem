import { useEffect, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, LogOut } from 'lucide-react';
import type { GitHubState } from '../../shared/types';

const api = window.tandem;

/** Title-bar GitHub sign-in: the AI uses it for git and gh in project workspaces. */
export function GitHubButton() {
  const [s, setS] = useState<GitHubState>({ configured: false });
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void api.github.state().then(setS);
    return api.github.onState((next) => {
      setS(next);
      if (next.user && !next.pending) setBusy(false);
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const act = (fn: () => Promise<GitHubState>) => {
    setBusy(true);
    fn()
      .then(setS)
      .catch((err: unknown) => setS((cur) => ({ ...cur, error: err instanceof Error ? err.message : String(err) })))
      .finally(() => setBusy(false));
  };

  const copy = (code: string) => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div ref={ref} className="no-drag relative">
      <button
        className={`flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] hover:bg-s2 ${s.user ? 'text-fg' : 'text-fg-2 hover:text-fg'}`}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={s.user ? `Signed in to GitHub as ${s.user.login}` : 'Sign in to GitHub'}
      >
        <GitHubMark />
        {s.user ? s.user.login : 'Sign in'}
      </button>

      {open && (
        <div
          className="absolute right-0 top-9 z-50 w-72 rounded-xl border border-subtle bg-s3 p-3 text-[12.5px] text-fg-2 shadow-2xl shadow-black/50"
          role="dialog"
          aria-label="GitHub"
        >
          {s.pending ? (
            <div className="space-y-2.5">
              <div>Enter this code on GitHub to let Tandem commit, push and release for you:</div>
              <button
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-accent/40 bg-s1 py-2 font-mono text-[18px] tracking-[0.2em] text-fg hover:border-accent"
                onClick={() => copy(s.pending!.userCode)}
                title="Copy the code"
              >
                {s.pending.userCode}
                {copied ? <Check size={14} className="text-ok" /> : <Copy size={13} className="text-fg-3" />}
              </button>
              <div className="flex items-center gap-1.5">
                <a
                  href={s.pending.verificationUri}
                  target="_blank"
                  rel="noreferrer"
                  className="flex h-7 items-center gap-1.5 rounded-md bg-accent px-2.5 font-medium text-s0 hover:bg-accent-hover"
                  onClick={() => copy(s.pending!.userCode)}
                >
                  <ExternalLink size={12} />
                  Open GitHub
                </a>
                <button className="h-7 rounded-md px-2.5 text-fg-3 hover:bg-s4 hover:text-fg" onClick={() => act(api.github.cancel)}>
                  Cancel
                </button>
              </div>
              <div className="flex items-center gap-1.5 text-[11.5px] text-fg-3">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
                Waiting for GitHub…
              </div>
            </div>
          ) : s.user ? (
            <div className="space-y-2.5">
              <div>
                Signed in as <span className="text-fg">{s.user.login}</span>. In project workspaces the AI can commit, push, open pull
                requests and make releases with this account, when you ask it to.
              </div>
              <button
                className="flex h-7 items-center gap-1.5 rounded-md px-2 text-fg-3 hover:bg-s4 hover:text-danger"
                onClick={() => act(api.github.signOut)}
              >
                <LogOut size={12} />
                Sign out
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div>Sign in so the AI can commit, push, open pull requests and make releases in project workspaces.</div>
              {s.configured ? (
                <button
                  className="flex h-7 items-center gap-1.5 rounded-md bg-accent px-2.5 font-medium text-s0 hover:bg-accent-hover disabled:opacity-50"
                  disabled={busy}
                  onClick={() => act(api.github.signIn)}
                >
                  <GitHubMark />
                  {busy ? 'Starting…' : 'Sign in with GitHub'}
                </button>
              ) : (
                <div className="text-fg-3">GitHub sign-in isn't set up in this build.</div>
              )}
            </div>
          )}
          {s.error && <div className="mt-2 text-[11.5px] text-danger select-text">{s.error}</div>}
        </div>
      )}
    </div>
  );
}

function GitHubMark() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}
