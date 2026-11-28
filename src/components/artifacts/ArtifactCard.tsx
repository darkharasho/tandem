import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Code2, FileText, Maximize2, Network, RotateCw, Trash2, Workflow, Zap } from 'lucide-react';
import type { Artifact, ArtifactKind, Frame } from '../../../shared/types';
import { InlineEdit } from '../InlineEdit';
import { DiagramArtifact } from './DiagramArtifact';
import { HtmlArtifact } from './HtmlArtifact';
import { MarkdownArtifact } from './MarkdownArtifact';
import { MermaidArtifact } from './MermaidArtifact';

export const HEADER_H = 32;

export type ResizeEdge = 'r' | 'b' | 'rb';

interface Props {
  workspaceId: string;
  boardId: string;
  artifact: Artifact;
  frame: Frame;
  z: number;
  selected: boolean;
  /** True while any card is being dragged or resized. */
  inert: boolean;
  /** Fit to content as soon as the content reports its size (new cards). */
  autoFit: boolean;
  onHeaderPointerDown(e: React.PointerEvent, id: string): void;
  onResizePointerDown(e: React.PointerEvent, id: string, edge: ResizeEdge): void;
  onSelect(id: string, additive: boolean): void;
  onRename(id: string, title: string): void;
  onDelete(id: string): void;
  onFit(id: string, content: { w: number; h: number }): void;
  onZoomWheel(deltaY: number, clientX: number, clientY: number): void;
}

const KIND_ICON: Record<ArtifactKind, ReactNode> = {
  html: <Code2 size={13} />,
  markdown: <FileText size={13} />,
  mermaid: <Workflow size={13} />,
  diagram: <Network size={13} />,
};

export const ArtifactCard = memo(function ArtifactCard(p: Props) {
  const { artifact: a, frame } = p;
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emitted, setEmitted] = useState<{ n: number; data: string } | null>(null);
  const [reload, setReload] = useState(0);
  const contentSize = useRef<{ w: number; h: number } | null>(null);
  const autoFitPending = useRef(p.autoFit);
  const onContent = (s: { w: number; h: number }) => {
    contentSize.current = s;
    if (autoFitPending.current && s.w > 0 && s.h > 0) {
      autoFitPending.current = false;
      p.onFit(a.id, s);
    }
  };
  const source = useSource(p.workspaceId, p.boardId, a);

  // A new version or a reload starts with a clean slate.
  useEffect(() => setError(null), [a.version, reload]);

  // Flash the event pill briefly after each tandem.emit().
  useEffect(() => {
    if (!emitted) return;
    const t = setTimeout(() => setEmitted(null), 2500);
    return () => clearTimeout(t);
  }, [emitted]);

  const src = a.kind === 'html' ? `${window.tandem.artifacts.url(p.workspaceId, p.boardId, a.id, a.version)}?r=${reload}` : '';

  return (
    // Outer box positions the card and holds the resize handles, which straddle
    // the edge; the inner box clips the content to the rounded corners.
    <div
      className="pointer-events-auto absolute"
      style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h, zIndex: p.z }}
      data-artifact-id={a.id}
      onPointerDownCapture={(e) => {
        // Select on any press inside the card (the iframe reports its own presses).
        if (e.button === 0) p.onSelect(a.id, e.shiftKey);
      }}
    >
    <div
      className={`flex h-full w-full flex-col overflow-hidden rounded-[10px] border bg-s1 shadow-[0_8px_30px_rgba(0,0,0,0.35)] ${
        p.selected ? 'border-accent ring-1 ring-accent/60' : 'border-subtle'
      }`}
    >
      <div
        className={`flex shrink-0 cursor-grab items-center gap-2 border-b border-hairline px-2.5 active:cursor-grabbing ${
          p.selected ? 'bg-s3' : 'bg-s2'
        }`}
        style={{ height: HEADER_H }}
        onPointerDown={(e) => p.onHeaderPointerDown(e, a.id)}
        onDoubleClick={() => setEditing(true)}
      >
        <span className={p.selected ? 'text-accent' : 'text-fg-3'}>{KIND_ICON[a.kind]}</span>
        {editing ? (
          <InlineEdit
            initial={a.title}
            className="h-6 min-w-0 flex-1 text-[12px]"
            onCommit={(t) => {
              setEditing(false);
              p.onRename(a.id, t);
            }}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-fg" title="Double-click to rename">
            {a.title}
          </span>
        )}

        {emitted && (
          <span
            className="flex items-center gap-1 rounded bg-accent-dim px-1.5 py-0.5 font-mono text-[10px] text-accent"
            title={emitted.data}
          >
            <Zap size={10} /> event
          </span>
        )}
        {error && (
          <span className="flex items-center text-danger" title={error} aria-label={`Error: ${error}`}>
            <AlertTriangle size={13} />
          </span>
        )}
        {a.version > 1 && <span className="font-mono text-[10px] text-fg-3">v{a.version}</span>}

        <div className="flex items-center" onPointerDown={(e) => e.stopPropagation()}>
          {(a.kind === 'html' || a.kind === 'diagram') && (
            <HeaderButton label="Fit to content" onClick={() => contentSize.current && p.onFit(a.id, contentSize.current)}>
              <Maximize2 size={12} />
            </HeaderButton>
          )}
          {a.kind === 'html' && (
            <HeaderButton label="Reload" onClick={() => setReload((r) => r + 1)}>
              <RotateCw size={12} />
            </HeaderButton>
          )}
          <HeaderButton label="Delete (Del)" onClick={() => p.onDelete(a.id)} danger>
            <Trash2 size={12} />
          </HeaderButton>
        </div>
      </div>

      <div className="relative min-h-0 flex-1">
        {a.kind === 'html' ? (
          <HtmlArtifact
            key={`${a.version}-${reload}`}
            src={src}
            title={a.title}
            inert={p.inert}
            onFocus={() => p.onSelect(a.id, false)}
            onSize={onContent}
            onError={setError}
            onEmit={(data) => setEmitted((prev) => ({ n: (prev?.n ?? 0) + 1, data: JSON.stringify(data) }))}
            onZoomWheel={p.onZoomWheel}
          />
        ) : source === null ? (
          <div className="p-4 text-fg-3">Loading…</div>
        ) : a.kind === 'markdown' ? (
          <MarkdownArtifact source={source} />
        ) : a.kind === 'diagram' ? (
          <DiagramArtifact
            workspaceId={p.workspaceId}
            boardId={p.boardId}
            artifact={a}
            source={source}
            onContentSize={onContent}
          />
        ) : (
          <MermaidArtifact source={source} />
        )}
      </div>
    </div>

      <ResizeHandle className="-right-[5px] top-2 h-[calc(100%-16px)] w-[10px] cursor-ew-resize" onPointerDown={(e) => p.onResizePointerDown(e, a.id, 'r')} />
      <ResizeHandle className="-bottom-[5px] left-2 h-[10px] w-[calc(100%-16px)] cursor-ns-resize" onPointerDown={(e) => p.onResizePointerDown(e, a.id, 'b')} />
      <ResizeHandle
        className="-bottom-[5px] -right-[5px] h-[18px] w-[18px] cursor-nwse-resize"
        onPointerDown={(e) => p.onResizePointerDown(e, a.id, 'rb')}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" className="absolute bottom-[8px] right-[8px] text-fg-3" aria-hidden>
          <path d="M9 3 3 9M9 6 6 9" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
      </ResizeHandle>
    </div>
  );
});

/** Loads the source of a native (non-iframe) artifact, refetching when the version changes. */
function useSource(workspaceId: string, boardId: string, a: Artifact): string | null {
  const [source, setSource] = useState<string | null>(null);
  useEffect(() => {
    if (a.kind === 'html') return;
    let alive = true;
    window.tandem.artifacts
      .source(workspaceId, boardId, a.id, a.version)
      .then((s) => alive && setSource(s))
      .catch((err: unknown) => alive && setSource(`**Could not load:** ${err instanceof Error ? err.message : String(err)}`));
    return () => {
      alive = false;
    };
  }, [workspaceId, boardId, a.id, a.kind, a.version]);
  return source;
}

function HeaderButton({ label, onClick, danger, children }: { label: string; onClick: () => void; danger?: boolean; children: ReactNode }) {
  return (
    <button
      className={`flex h-6 w-6 items-center justify-center rounded text-fg-3 hover:bg-s4 ${danger ? 'hover:text-danger' : 'hover:text-fg'}`}
      onClick={onClick}
      title={label}
      aria-label={label}
    >
      {children}
    </button>
  );
}

function ResizeHandle({ className, onPointerDown, children }: { className: string; onPointerDown: (e: React.PointerEvent) => void; children?: ReactNode }) {
  return (
    <div className={`absolute z-10 ${className}`} onPointerDown={onPointerDown}>
      {children}
    </div>
  );
}
