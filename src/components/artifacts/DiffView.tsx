import { useMemo, useState } from 'react';
import { diffStats, foldDiff, lineDiff, type DiffLine } from '../../../shared/diff';

/** Unified line diff of two versions' source, unchanged runs folded. */
export function DiffView({ before, after }: { before: string; after: string }) {
  const hunks = useMemo(() => foldDiff(lineDiff(before, after)), [before, after]);
  const stats = useMemo(() => diffStats(hunks.flatMap((h) => h.lines)), [hunks]);
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const width = String(Math.max(before.split('\n').length, after.split('\n').length)).length;

  if (stats.added === 0 && stats.removed === 0) {
    return <div className="flex h-full items-center justify-center text-[12px] text-fg-3">No changes to the source.</div>;
  }
  return (
    <div data-canvas-scroll className="h-full overflow-auto bg-s0/40 py-1 font-mono text-[11.5px] leading-[18px] select-text">
      {hunks.map((h, i) =>
        h.kind === 'gap' && !open.has(i) ? (
          <button
            key={i}
            className="my-0.5 block w-full bg-s2/70 px-3 py-0.5 text-left text-[11px] text-fg-3 hover:bg-s3 hover:text-fg-2"
            onClick={() => setOpen((s) => new Set(s).add(i))}
          >
            ⋯ {h.lines.length} unchanged line{h.lines.length === 1 ? '' : 's'}
          </button>
        ) : (
          h.lines.map((l, k) => <Row key={`${i}:${k}`} line={l} width={width} />)
        ),
      )}
    </div>
  );
}

const TONE: Record<DiffLine['op'], string> = {
  same: 'text-fg-3',
  add: 'bg-[color-mix(in_srgb,var(--green)_14%,transparent)] text-fg',
  del: 'bg-[color-mix(in_srgb,var(--red)_14%,transparent)] text-fg-2',
};
const MARK: Record<DiffLine['op'], string> = { same: ' ', add: '+', del: '−' };

function Row({ line, width }: { line: DiffLine; width: number }) {
  const n = (v?: number) => (v === undefined ? ''.padStart(width) : String(v).padStart(width));
  return (
    <div className={`flex min-w-max whitespace-pre ${TONE[line.op]}`}>
      <span className="select-none px-2 text-fg-3/60">{n(line.a)}</span>
      <span className="select-none pr-2 text-fg-3/60">{n(line.b)}</span>
      <span className={`select-none pr-2 ${line.op === 'add' ? 'text-ok' : line.op === 'del' ? 'text-danger' : 'text-fg-3/50'}`}>
        {MARK[line.op]}
      </span>
      <span className="pr-4">{line.text || ' '}</span>
    </div>
  );
}

export function useDiffStats(before: string | null, after: string | null) {
  return useMemo(() => (before === null || after === null ? null : diffStats(lineDiff(before, after))), [before, after]);
}
