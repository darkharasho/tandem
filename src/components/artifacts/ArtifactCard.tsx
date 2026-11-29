import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Check, Code2, Download, FileDiff, FileText, GitFork, History, ListChecks, Maximize2, Network, RotateCcw, RotateCw, Trash2, Workflow, X, Zap } from 'lucide-react';
import type { Artifact, ArtifactKind, Frame, LocatedAnchor, Note, PickedAnchor, VersionInfo } from '../../../shared/types';
import { snapshotBody } from '../../lib/snapshot';
import { revealArtifact } from '../BoardView';
import { DiffView, useDiffStats } from './DiffView';
import { HistoryPanel } from './HistoryPanel';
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
import { StepChanges } from './StepChanges';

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
  hasFolder: boolean;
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
  /** A card's own edit came back from the store (plans, restores). */
  onUpdate(a: Artifact): void;
  /** A new card made from this one (fork). */
  onAdd(a: Artifact): void;
}

/** Dispatch on window to open a card's history at a version, showing its changes since `base`. */
export const HISTORY_EVENT = 'tandem:history';
export const showChanges = (artifactId: string, version: number, base?: number) =>
  window.dispatchEvent(new CustomEvent(HISTORY_EVENT, { detail: { artifactId, version, base } }));

/** What the card is showing instead of its latest version as is. */
interface View {
  version: number;
  /** Compare against this version (0 = empty; default the one before). */
  base?: number;
  diff: boolean;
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
    if (viewRef.current) return;
    contentSize.current = s;
    if (pendingFit.current && s.w > 0 && s.h > 0) {
      const mode = pendingFit.current;
      pendingFit.current = null;
      p.onFit(a.id, s, mode);
    }
  };
  // ── History ──
  const [historyOpen, setHistoryOpen] = useState(false);
  const [view, setView] = useState<View | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const [versions, setVersions] = useState<VersionInfo[] | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const viewed = Math.min(view?.version ?? a.version, a.version);
  const old = viewed !== a.version;
  const shown = old ? { ...a, version: viewed } : a;
  const base = view ? (view.base ?? viewed - 1) : 0;
  useEffect(() => {
    if (!historyOpen) return;
    let alive = true;
    window.tandem.artifacts
      .versions(p.workspaceId, p.boardId, a.id)
      .then((v) => alive && setVersions(v))
      .catch(p.onError);
    return () => {
      alive = false;
    };
  }, [historyOpen, a.version, a.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const on = (ev: Event) => {
      const d = (ev as CustomEvent<{ artifactId: string; version: number; base?: number }>).detail;
      if (d?.artifactId !== a.id) return;
      setHistoryOpen(true);
      setView({ version: d.version, base: d.base, diff: true });
    };
    window.addEventListener(HISTORY_EVENT, on);
    return () => window.removeEventListener(HISTORY_EVENT, on);
  }, [a.id]);
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(null), 3000);
    return () => clearTimeout(t);
  }, [saved]);
  const closeHistory = () => {
    setHistoryOpen(false);
    setView(null);
  };
  const pickVersion = (v: number) =>
    setView((cur) => (v === a.version && !cur?.diff ? null : { version: v, diff: cur?.diff ?? false }));
  const after = useVersionSource(p.workspaceId, p.boardId, a.id, view?.diff ? viewed : null, a.updatedAt);
  const before = useVersionSource(p.workspaceId, p.boardId, a.id, view?.diff && base > 0 ? base : null, a.updatedAt);
  const beforeText = view?.diff && base === 0 ? '' : before;
  const stats = useDiffStats(view?.diff ? beforeText : null, after);
  const restore = () =>
    window.tandem.artifacts
      .restore(p.workspaceId, p.boardId, a.id, viewed)
      .then((next) => {
        p.onUpdate(next);
        setView(null);
      })
      .catch(p.onError);
  const fork = () =>
    window.tandem.artifacts
      .fork(p.workspaceId, p.boardId, a.id, viewed)
      .then((next) => {
        p.onAdd(next);
        closeHistory();
        requestAnimationFrame(() => requestAnimationFrame(() => revealArtifact(next.id)));
      })
      .catch(p.onError);
  const exportHtml = () => {
    const body = bodyRef.current;
    const snapshot = a.kind === 'html' || !body ? undefined : snapshotBody(body);
    window.tandem.artifacts
      .exportHtml(p.workspaceId, p.boardId, a.id, viewed, snapshot)
      .then((path) => path && setSaved(path))
      .catch(p.onError);
  };

  const source = useSource(p.workspaceId, p.boardId, shown);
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
  const rev = `${viewed}-${a.updatedAt}-${reload}`;
  const src = a.kind === 'html' ? `${window.tandem.artifacts.url(p.workspaceId, p.boardId, a.id, viewed)}?r=${encodeURIComponent(rev)}` : '';
  const placing = p.placing && !view;
  const info = versions?.find((v) => v.version === viewed);

  return (
    // Outer box positions the card and holds the resize handles, which straddle
    // the edge; the inner box clips the content to the rounded corners.
    <div
      className="pointer-events-auto absolute"
      style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h, zIndex: historyOpen ? 100000 + p.z : p.z }}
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
          if (placing && e.button === 0) {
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
        {saved && (
          <span className="flex items-center gap-1 rounded bg-s3 px-1.5 py-0.5 text-[10px] text-ok" title={saved}>
            <Check size={10} /> exported
          </span>
        )}

        <div className="flex items-center" onPointerDown={(e) => e.stopPropagation()}>
          <button
            className={`flex h-6 items-center gap-1 rounded px-1.5 font-mono text-[10px] hover:bg-s4 hover:text-fg ${
              historyOpen ? 'bg-s4 text-accent' : 'text-fg-3'
            }`}
            onClick={() => (historyOpen ? closeHistory() : setHistoryOpen(true))}
            title="History"
            aria-label="History"
          >
            <History size={12} />
            {a.version > 1 && <span>v{a.version}</span>}
          </button>
          <HeaderButton label={view?.diff ? 'Hide changes to export' : 'Export as HTML'} onClick={() => !view?.diff && exportHtml()}>
            <Download size={12} />
          </HeaderButton>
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

      {view && (
        <VersionBar
          version={viewed}
          latest={a.version}
          info={info}
          base={base}
          diff={view.diff}
          stats={stats}
          onToggleDiff={() => setView({ ...view, diff: !view.diff, base: view.diff ? undefined : view.base })}
          onRestore={restore}
          onFork={fork}
          onClose={() => setView(null)}
        />
      )}
      <div
        ref={bodyRef}
        className={`relative min-h-0 flex-1 ${placing && a.kind !== 'html' ? 'cursor-crosshair [&_*]:!cursor-crosshair' : ''}`}
        onPointerMoveCapture={(e) => {
          if (placing && a.kind !== 'html') setHover(nativePick(e)?.box ?? null);
        }}
        onPointerLeave={() => setHover(null)}
        onPointerDownCapture={(e) => {
          if (!placing || a.kind === 'html' || e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          const pick = nativePick(e);
          setHover(null);
          if (pick) noteStore.startDraft({ artifactId: a.id, anchor: pick.anchor, point: pick.point });
        }}
        onClickCapture={(e) => {
          if (placing) e.preventDefault();
        }}
      >
        {view?.diff ? (
          after === null || beforeText === null ? (
            <div className="p-4 text-fg-3">Loading…</div>
          ) : (
            <DiffView before={beforeText} after={after} />
          )
        ) : (
        // Old versions of editable cards are for looking at; restore one to work on it.
        <div className="h-full" inert={old && a.kind !== 'html' && a.kind !== 'markdown' ? true : undefined}>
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
            picking={placing}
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
            artifact={shown}
            source={source}
            onContentSize={onContent}
          />
        ) : a.kind === 'plan' ? (
          <PlanArtifact
            workspaceId={p.workspaceId}
            hasFolder={p.hasFolder}
            boardId={p.boardId}
            artifact={shown}
            source={source}
            onContentSize={onContent}
            onUpdate={p.onUpdate}
            onError={p.onError}
          />
        ) : (
          <MermaidArtifact source={source} />
        )}
        </div>
        )}
      </div>
    </div>

      {historyOpen && (
        <HistoryPanel versions={versions} latest={a.version} viewing={viewed} height={frame.h} onPick={pickVersion} onClose={closeHistory} />
      )}

      {/* The code a plan's steps committed, beside the plan (history takes the spot while it's open). */}
      {a.kind === 'plan' && !historyOpen && !view && source !== null && (
        <StepChanges workspaceId={p.workspaceId} boardId={p.boardId} plan={a} source={source} height={frame.h} onUpdate={p.onUpdate} onError={p.onError} />
      )}

      {!view && (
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
      )}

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

/** Any one version's source, for the diff view (null = not wanted, or still loading). */
function useVersionSource(workspaceId: string, boardId: string, id: string, version: number | null, key: string): string | null {
  const [state, setState] = useState<{ v: number; text: string } | null>(null);
  useEffect(() => {
    if (version === null) return;
    let alive = true;
    window.tandem.artifacts
      .source(workspaceId, boardId, id, version)
      .then((text) => alive && setState({ v: version, text }))
      .catch((err: unknown) => alive && setState({ v: version, text: `Could not load v${version}: ${err instanceof Error ? err.message : String(err)}` }));
    return () => {
      alive = false;
    };
  }, [workspaceId, boardId, id, version, key]);
  return version !== null && state?.v === version ? state.text : null;
}

/** Sits above the body while looking at history: which version, and what you can do with it. */
function VersionBar(p: {
  version: number;
  latest: number;
  info?: VersionInfo;
  base: number;
  diff: boolean;
  stats: { added: number; removed: number } | null;
  onToggleDiff(): void;
  onRestore(): void;
  onFork(): void;
  onClose(): void;
}) {
  const old = p.version !== p.latest;
  return (
    <div
      className={`flex h-8 shrink-0 items-center gap-1.5 border-b border-hairline px-2 text-[11.5px] ${old ? 'bg-[color-mix(in_srgb,var(--accent)_10%,var(--surface-2))]' : 'bg-s2'}`}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span className="font-mono text-[11px] text-accent">v{p.version}</span>
      <span className="text-fg-3">of {p.latest}</span>
      {p.diff && (
        <span className="ml-1 truncate text-fg-3">
          {p.base === 0 ? 'vs empty' : `vs v${p.base}`}
          {p.stats && (
            <>
              {' · '}
              <span className="text-ok">+{p.stats.added}</span> <span className="text-danger">−{p.stats.removed}</span>
            </>
          )}
        </span>
      )}
      {!p.diff && p.info?.note && <span className="ml-1 min-w-0 truncate text-fg-3">{p.info.note}</span>}
      <span className="flex-1" />
      <BarButton active={p.diff} onClick={p.onToggleDiff} label={p.diff ? 'Show the version' : 'Show what changed'}>
        <FileDiff size={12} /> Changes
      </BarButton>
      {old && (
        <BarButton onClick={p.onRestore} label="Make this the latest version again (as a new version)">
          <RotateCcw size={12} /> Restore
        </BarButton>
      )}
      <BarButton onClick={p.onFork} label="Copy this version into a new card">
        <GitFork size={12} /> Fork
      </BarButton>
      <button className="flex h-6 w-6 items-center justify-center rounded text-fg-3 hover:bg-s4 hover:text-fg" onClick={p.onClose} title="Back to the latest" aria-label="Back to the latest">
        <X size={12} />
      </button>
    </div>
  );
}

function BarButton({ active, onClick, label, children }: { active?: boolean; onClick(): void; label: string; children: ReactNode }) {
  return (
    <button
      className={`flex h-6 shrink-0 items-center gap-1 rounded px-1.5 ${active ? 'bg-accent-dim text-accent' : 'text-fg-2 hover:bg-s4 hover:text-fg'}`}
      onClick={onClick}
      title={label}
    >
      {children}
    </button>
  );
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
