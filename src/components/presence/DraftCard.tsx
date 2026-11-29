import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { PenLine } from 'lucide-react';
import type { Frame } from '../../../shared/types';
import { AI_COLOR, type Draft } from '../../lib/presence';
import { draftDocument } from '../../lib/draftDocument';

interface Props {
  draft: Draft;
  frame: Frame;
  /** Drawn over an existing card the AI is rewriting. */
  over?: boolean;
  /** The card's rendered height, so the cursor can ride its bottom edge. */
  onHeight?(id: string, h: number): void;
}

const HEADER_H = 32;
const MAX_H = 1200;
const PREVIEW_MS = 1000;
const TAIL_LINES = 6;
/** Source lines shown in the body of a draft that has no preview. */
const BODY_LINES = 60;

/** The latest value at most once per `ms` (and always the final one, `ms` after it stops changing). */
function useThrottled<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  const at = useRef(0);
  useEffect(() => {
    const wait = Math.max(0, at.current + ms - Date.now());
    const t = setTimeout(() => {
      at.current = Date.now();
      setShown(value);
    }, wait);
    return () => clearTimeout(t);
  }, [value, ms]);
  return shown;
}

const tail = (s: string, lines = TAIL_LINES) => s.split('\n').slice(-lines).join('\n');

/** A card the AI is still writing: never saved, replaced by the real card when the tool finishes. */
export function DraftCard({ draft, frame, over, onHeight }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const kind = draft.kind ?? 'html';
  const preview = useThrottled(draft.source, PREVIEW_MS);
  // HTML can't be measured from a script-less frame, so it keeps its frame's height; the rest grow with content.
  const grows = kind !== 'html' && !over;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !onHeight) return;
    const report = () => onHeight(draft.id, el.offsetHeight);
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [draft.id, onHeight]);

  return (
    <div
      ref={ref}
      className="pointer-events-none absolute flex flex-col overflow-hidden rounded-[10px] border-2 bg-s1 shadow-[0_8px_30px_rgba(0,0,0,0.35)] animate-[draft-in_220ms_ease-out]"
      style={{
        left: frame.x,
        top: frame.y,
        width: frame.w,
        ...(grows ? { minHeight: frame.h, maxHeight: MAX_H } : { height: frame.h }),
        borderColor: AI_COLOR,
        zIndex: 150000,
      }}
      aria-label={`Tandem is writing ${draft.title ?? 'a card'}`}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-hairline bg-s2 px-2.5" style={{ height: HEADER_H }}>
        <PenLine size={13} style={{ color: AI_COLOR }} />
        <span className="min-w-0 flex-1 truncate text-[12px] text-fg">{draft.title || 'Untitled'}</span>
        <span className="flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10.5px] font-medium" style={{ color: AI_COLOR, background: `${AI_COLOR}1f` }}>
          <span className="h-1.5 w-1.5 animate-pulse rounded-full" style={{ background: AI_COLOR }} />
          {over ? 'Rewriting…' : 'Writing…'}
        </span>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {kind === 'html' ? (
          <iframe title={`Draft of ${draft.title ?? 'a card'}`} sandbox="" srcDoc={draftDocument(preview)} className="h-full w-full border-0 bg-s1" />
        ) : kind === 'markdown' ? (
          <div className="md-body px-5 py-4">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{draft.source}</ReactMarkdown>
          </div>
        ) : (
          // Newest lines at the bottom, like a terminal, so the writing stays in view.
          <div className="flex h-full flex-col justify-end overflow-hidden px-4 py-3">
            <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-fg-2">{tail(draft.source, BODY_LINES)}</pre>
          </div>
        )}
      </div>
      {kind === 'html' && draft.source && (
        <pre className="shrink-0 overflow-hidden whitespace-pre-wrap break-all border-t border-hairline bg-s0/90 px-3 py-2 font-mono text-[10.5px] leading-snug text-fg-3" style={{ maxHeight: 96 }}>
          {tail(draft.source)}
        </pre>
      )}
    </div>
  );
}
