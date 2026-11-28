import { History, RotateCcw, Sparkles, User, X } from 'lucide-react';
import type { VersionInfo } from '../../../shared/types';

interface Props {
  versions: VersionInfo[] | null;
  latest: number;
  viewing: number;
  height: number;
  onPick(version: number): void;
  onClose(): void;
}

/** The card's timeline, floating beside it on the canvas. Newest first. */
export function HistoryPanel(p: Props) {
  const list = p.versions ? [...p.versions].reverse() : null;
  return (
    <div
      className="absolute flex w-[244px] flex-col overflow-hidden rounded-[10px] border border-subtle bg-s1 shadow-[0_8px_30px_rgba(0,0,0,0.35)]"
      style={{ left: 'calc(100% + 12px)', top: 0, maxHeight: Math.max(260, p.height), zIndex: 30 }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-hairline bg-s2 px-2.5">
        <History size={13} className="text-fg-3" />
        <span className="flex-1 text-[12px] font-medium text-fg">History</span>
        <button className="flex h-6 w-6 items-center justify-center rounded text-fg-3 hover:bg-s4 hover:text-fg" onClick={p.onClose} title="Close" aria-label="Close history">
          <X size={12} />
        </button>
      </div>
      <div data-canvas-scroll className="min-h-0 flex-1 overflow-auto p-1">
        {list === null ? (
          <div className="p-3 text-[12px] text-fg-3">Loading…</div>
        ) : (
          list.map((v, i) => {
            const selected = v.version === p.viewing;
            const prev = list[i + 1];
            return (
              <button
                key={v.version}
                className={`group relative flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left ${
                  selected ? 'bg-accent-dim' : 'hover:bg-s3'
                }`}
                onClick={() => p.onPick(v.version)}
              >
                {/* The timeline's spine. */}
                {prev && <span className="absolute left-[19px] top-[22px] h-[calc(100%-10px)] w-px bg-hairline" aria-hidden />}
                <span
                  className={`relative z-[1] mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border ${
                    selected ? 'border-accent bg-accent text-s0' : 'border-subtle bg-s2 text-fg-3'
                  }`}
                >
                  {AUTHOR_ICON[v.by ?? 'unknown']}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className={`font-mono text-[11px] ${selected ? 'text-accent' : 'text-fg-2'}`}>v{v.version}</span>
                    {v.version === p.latest && <span className="rounded bg-s3 px-1 text-[10px] text-fg-3">current</span>}
                    <span className="ml-auto shrink-0 text-[10.5px] text-fg-3" title={new Date(v.at).toLocaleString()}>
                      {ago(v.at)}
                    </span>
                  </span>
                  <span className="block truncate text-[11.5px] text-fg-2" title={describe(v)}>
                    {describe(v)}
                  </span>
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

const AUTHOR_ICON: Record<string, React.ReactNode> = {
  ai: <Sparkles size={10} />,
  you: <User size={10} />,
  restore: <RotateCcw size={10} />,
  unknown: <span className="h-1.5 w-1.5 rounded-full bg-current" />,
};

function describe(v: VersionInfo): string {
  if (v.note) return v.note;
  if (v.version === 1) return v.by === 'ai' ? 'Created by Claude' : 'Created';
  if (v.by === 'ai') return 'Edited by Claude';
  if (v.by === 'you') return 'Edited by you';
  if (v.by === 'restore') return 'Restored';
  return 'Edited';
}

export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
