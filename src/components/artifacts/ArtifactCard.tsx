import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Code2, FileText, ListChecks, Maximize2, Network, RotateCw, Trash2, Workflow, Zap } from 'lucide-react';
import type { Artifact, ArtifactKind, Frame, LocatedAnchor, Note, PickedAnchor } from '../../../shared/types';
import { anchorLabel, locateInBody, pickInBody } from '../../lib/anchors';
import { notes as noteStore, useNotes } from '../../lib/notesStore';
import { useCanvasZoom } from '../BoardCanvas';
import { InlineEdit } from '../InlineEdit';
import { NoteLayer } from '../notes/NoteLayer';
import { DiagramArtifact } from './DiagramArtifact';
import { HtmlArtifact, type CanvasWheel } from './HtmlArtifact';
import { MarkdownArtifact } from './MarkdownArtifact';
import { MermaidArtifact } from './MermaidArtifact';
import { PlanArtifact } from './PlanArtifact';

export const HEADER_H = 32;
/** Card chrome around the body: the header plus the 1px top and bottom borders. */
export const CHROME_H = HEADER_H + 2;

export type ResizeEdge = 'r' | 'b' | 'rb';
export type FitMode = 'exact' | 'grow';
export interface FitRequest {
  token: number;
  mode: FitMode;
}

interface Props {
  workspaceId: string;
  boardId: string;
  artifact: Artifact;
  frame: Frame;
  z: number;
  selected: boolean;
  /** True while any card is being dragged or resized. */
  inert: boolean;
  /** Fit once the content next reports its size: exactly for new cards, height-only growth after updates. */
  fitRequest?: FitRequest;
  onHeaderPointerDown(e: React.PointerEvent, id: string): void;
  onResizePointerDown(e: React.PointerEvent, id: string, edge: ResizeEdge): void;
  onSelect(id: string, additive: boolean): void;
  onRename(id: string, title: string): void;
  onDelete(id: string): void;
  onFit(id: string, content: { w: number; h: number }, mode: FitMode): void;
  onCanvasWheel(w: CanvasWheel): void;
  /** Placing a note: the next click on the card pins one. */
  placing: boolean;
  onError(err: unknown): void;
  /** A card's own edit came back from the store (plans). */
  onUpdate(a: Artifact): void;
}

const KIND_ICON: Record<ArtifactKind, ReactNode> = {
  html: <Code2 size={13} />,
  markdown: <FileText size={13} />,
  mermaid: <Workflow size={13} />,
  diagram: <Network size={13} />,
  plan: <ListChecks size={13} />,
};

export const ArtifactCard = memo(function ArtifactCard(p: Props) {
  const { artifact: a, frame } = p;
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emitted, setEmitted] = useState<{ n: number; data: string } | null>(null);
  const [reload, setReload] = useState(0);
  const contentSize = useRef<{ w: number; h: number } | null>(null);
  const pendingFit = useRef<FitMode | null>(null);
  useEffect(() => {
    if (p.fitRequest) pendingFit.current = p.fitRequest.mode;
  }, [p.fitRequest?.token]); // eslint-disable-line react-hooks/exhaustive-deps
  const onContent = (s: { w: number; h: number }) => {
    contentSize.current = s;
    if (pendingFit.current && s.w > 0 && s.h > 0) {
      const mode = pendingFit.current;
      pendingFit.current = null;
      p.onFit(a.id, s, mode);
    }
  };
  const source = useSource(p.workspaceId, p.boardId, a);
  const zoom = useCanvasZoom();
  const bodyRef = useRef<HTMLDivElement>(null);

  // ── Notes ──
  const allNotes = useNotes((s) => s.notes);
  const myNotes = useMemo(() => allNotes.filter((n) => n.artifactId === a.id), [allNotes, a.id]);
  const [htmlLocated, setHtmlLocated] = useState<Record<string, LocatedAnchor | null>>({});
  const nativeLocated = useNativeLocate(bodyRef, a.kind === 'html' ? [] : myNotes, `${a.version}-${a.updatedAt}-${source?.length}`);
  const located = a.kind === 'html' ? htmlLocated : nativeLocated;
  const anchors = useMemo(() => myNotes.map((n) => ({ id: n.id, ...n.anchor })), [myNotes]);
  const [hover, setHover] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  useEffect(() => {
    if (!p.placing) setHover(null);
  }, [p.placing]);

  const bodyPoint = (clientX: number, clientY: number) => {
    const r = bodyRef.current?.getBoundingClientRect();
    return r ? { x: (clientX - r.left) / zoom, y: (clientY - r.top) / zoom } : { x: 20, y: 20 };
  };
  const onPicked = (raw: PickedAnchor) => {
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    const anchor = {
      selector: typeof raw?.selector === 'string' ? raw.selector.slice(0, 600) : undefined,
      textQuote: typeof raw?.textQuote === 'string' ? raw.textQuote.slice(0, 200) : undefined,
      rect: raw?.rect ? { x: num(raw.rect.x), y: num(raw.rect.y), w: num(raw.rect.w), h: num(raw.rect.h) } : undefined,
      at: raw?.at ? { x: num(raw.at.x), y: num(raw.at.y) } : undefined,
    };
    const label = anchorLabel({ ...anchor, tag: typeof raw?.tag === 'string' ? raw.tag.slice(0, 20) : undefined });
    p.onSelect(a.id, false);
    noteStore.startDraft({ artifactId: a.id, anchor: { ...anchor, label }, point: { x: num(raw?.point?.x), y: num(raw?.point?.y) } });
  };
  const nativePick = (e: React.PointerEvent | React.MouseEvent) =>
    bodyRef.current ? pickInBody(bodyRef.current, e.target as Element, e.clientX, e.clientY, zoom) : null;

  // A new version or a reload starts with a clean slate.
  useEffect(() => setError(null), [a.version, a.updatedAt, reload]);

  // Flash the event pill briefly after each tandem.emit().
  useEffect(() => {
    if (!emitted) return;
    const t = setTimeout(() => setEmitted(null), 2500);
    return () => clearTimeout(t);
  }, [emitted]);

  // updatedAt changes when a version is amended, so the frame reloads even though the number didn't.
  const rev = `${a.version}-${a.updatedAt}-${reload}`;
  const src = a.kind === 'html' ? `${window.tandem.artifacts.url(p.workspaceId, p.boardId, a.id, a.version)}?r=${encodeURIComponent(rev)}` : '';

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
        onPointerDown={(e) => {
          if (p.placing && e.button === 0) {
            // A note about the whole card.
            e.preventDefault();
            e.stopPropagation();
            noteStore.startDraft({ artifactId: a.id, anchor: {}, point: { x: bodyPoint(e.clientX, 0).x, y: 6 } });
            return;
          }
          p.onHeaderPointerDown(e, a.id);
        }}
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
          {(a.kind === 'html' || a.kind === 'diagram' || a.kind === 'plan') && (
            <HeaderButton label="Fit to content" onClick={() => contentSize.current && p.onFit(a.id, contentSize.current, 'exact')}>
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

      <div
        ref={bodyRef}
        className={`relative min-h-0 flex-1 ${p.placing && a.kind !== 'html' ? 'cursor-crosshair [&_*]:!cursor-crosshair' : ''}`}
        onPointerMoveCapture={(e) => {
          if (p.placing && a.kind !== 'html') setHover(nativePick(e)?.box ?? null);
        }}
        onPointerLeave={() => setHover(null)}
        onPointerDownCapture={(e) => {
          if (!p.placing || a.kind === 'html' || e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          const pick = nativePick(e);
          setHover(null);
          if (pick) noteStore.startDraft({ artifactId: a.id, anchor: pick.anchor, point: pick.point });
        }}
        onClickCapture={(e) => {
          if (p.placing) e.preventDefault();
        }}
      >
        {a.kind === 'html' ? (
          <HtmlArtifact
            key={rev}
            src={src}
            title={a.title}
            inert={p.inert}
            onFocus={() => p.onSelect(a.id, false)}
            onSize={onContent}
            onError={setError}
            onEmit={(data) => setEmitted((prev) => ({ n: (prev?.n ?? 0) + 1, data: JSON.stringify(data) }))}
            onCanvasWheel={p.onCanvasWheel}
            picking={p.placing}
            anchors={anchors}
            onLocated={setHtmlLocated}
            onPicked={onPicked}
            onPickCancel={() => noteStore.setPlacing(false)}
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
        ) : a.kind === 'plan' ? (
          <PlanArtifact
            workspaceId={p.workspaceId}
            boardId={p.boardId}
            artifact={a}
            source={source}
            onContentSize={onContent}
            onUpdate={p.onUpdate}
            onError={p.onError}
          />
        ) : (
          <MermaidArtifact source={source} />
        )}
      </div>
    </div>

      <div
        className="pointer-events-none absolute"
        style={{ left: 1, top: HEADER_H + 1, width: frame.w - 2, height: frame.h - CHROME_H, zIndex: 20 }}
      >
        <NoteLayer
          workspaceId={p.workspaceId}
          boardId={p.boardId}
          artifactId={a.id}
          body={{ w: frame.w - 2, h: frame.h - CHROME_H }}
          located={located}
          hover={hover}
          zoom={zoom}
          onError={p.onError}
        />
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

/** Keeps note anchors located in a native card body as it renders, scrolls and resizes. */
function useNativeLocate(bodyRef: React.RefObject<HTMLDivElement | null>, list: Note[], contentKey: string) {
  const [located, setLocated] = useState<Record<string, LocatedAnchor | null>>({});
  const zoom = useCanvasZoom();
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const listKey = JSON.stringify(list.map((n) => [n.id, n.anchor]));
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || list.length === 0) {
      setLocated({});
      return;
    }
    let raf = 0;
    let last = '';
    const run = () => {
      raf = 0;
      const out: Record<string, LocatedAnchor | null> = {};
      for (const n of list) out[n.id] = locateInBody(body, n.anchor, zoomRef.current);
      const key = JSON.stringify(out);
      if (key !== last) {
        last = key;
        setLocated(out);
      }
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(run);
    };
    schedule();
    // Content renders async (Mermaid, ELK layout), so watch for it.
    const ro = new ResizeObserver(schedule);
    ro.observe(body);
    const mo = new MutationObserver(schedule);
    mo.observe(body, { subtree: true, childList: true, attributes: true, characterData: true });
    body.addEventListener('scroll', schedule, true);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      body.removeEventListener('scroll', schedule, true);
    };
  }, [listKey, contentKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return located;
}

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
  }, [workspaceId, boardId, a.id, a.kind, a.version, a.updatedAt]);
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
