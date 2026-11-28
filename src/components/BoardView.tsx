import { useCallback, useEffect, useRef, useState } from 'react';
import type { Artifact, Board, Frame, Viewport } from '../../shared/types';
import { wheelZoomFactor } from '../lib/viewport';
import { fitFrame, growFrame, moveFrames, placeNew, pressSelection, resizeFrame, type Edge } from '../lib/frames';
import type { Sample } from '../lib/samples';
import { ArtifactCard, CHROME_H, type FitMode, type FitRequest } from './artifacts/ArtifactCard';
import type { CanvasWheel } from './artifacts/HtmlArtifact';
import { BoardCanvas, useCanvasZoom, type CanvasControls } from './BoardCanvas';
import { Toolbar } from './Toolbar';
import { isPanning, spacePans, toolForKey, tools, useTool } from '../lib/toolStore';
import { notes, useNotes } from '../lib/notesStore';

const api = window.tandem;
const DRAG_SLOP = 3;

/** Dispatch on window with `{ artifactId }` to select an artifact and bring it into view. */
export const REVEAL_EVENT = 'tandem:reveal';
export const revealArtifact = (artifactId: string) =>
  window.dispatchEvent(new CustomEvent(REVEAL_EVENT, { detail: { artifactId } }));
/** Brings a note's card into view and opens the note. */
export const revealNote = (noteId: string) => {
  const n = notes.get().notes.find((x) => x.id === noteId);
  if (!n) return;
  revealArtifact(n.artifactId);
  notes.open(noteId);
};

interface Props {
  workspaceId: string;
  board: Board;
  onBoardChange: (update: (b: Board) => Board) => void;
  onError: (err: unknown) => void;
}

export function BoardView({ workspaceId, board, onBoardChange, onError }: Props) {
  const controls = useRef<CanvasControls | null>(null);
  const noteKey = `${workspaceId}/${board.id}`;
  const placing = useNotes((s) => s.placing);
  const tool = useTool((s) => s.tool);
  const panning = useTool(isPanning);
  // The board's notes move into the shared store (the rail reads them too).
  useEffect(() => {
    notes.load(noteKey, board.notes ?? []);
    return () => notes.load('', []);
  }, [noteKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [selection, setSelection] = useState<string[]>([]);
  // Cards fit themselves once their content has a size: new ones exactly,
  // ones the agent just revised by growing taller if they need to.
  const [fits, setFits] = useState<Record<string, FitRequest>>({});
  const requestFit = useCallback(
    (id: string, mode: FitMode) => setFits((f) => ({ ...f, [id]: { token: (f[id]?.token ?? 0) + 1, mode } })),
    [],
  );

  // The agent edits the board from the main process; mirror its changes here.
  const boardRef = useRef(board);
  boardRef.current = board;
  useEffect(
    () =>
      api.agent.onEvent((e) => {
        if (e.workspaceId !== workspaceId || e.boardId !== board.id) return;
        if (e.type === 'artifact' && e.op === 'created') {
          onBoardChange((b) => (b.artifacts.some((a) => a.id === e.artifact.id) ? b : { ...b, artifacts: [...b.artifacts, e.artifact] }));
          requestFit(e.artifact.id, 'exact');
          // Let the card mount before panning to it.
          requestAnimationFrame(() => controls.current?.reveal(e.artifact));
        } else if (e.type === 'artifact') {
          onBoardChange((b) => ({ ...b, artifacts: b.artifacts.map((a) => (a.id === e.artifact.id ? e.artifact : a)) }));
          requestFit(e.artifact.id, 'grow');
        } else if (e.type === 'removed') {
          const gone = new Set(e.ids);
          onBoardChange((b) => ({ ...b, artifacts: b.artifacts.filter((a) => !gone.has(a.id)) }));
          setSelection((sel) => sel.filter((id) => !gone.has(id)));
          notes.removeForArtifacts(`${workspaceId}/${board.id}`, e.ids);
        } else if (e.type === 'note') {
          notes.upsert(`${workspaceId}/${board.id}`, e.note);
        }
      }),
    [workspaceId, board.id, onBoardChange, requestFit],
  );

  // "Show me" requests (e.g. clicking an activity chip in the conversation).
  useEffect(() => {
    const onReveal = (ev: Event) => {
      const id = (ev as CustomEvent<{ artifactId: string }>).detail?.artifactId;
      const a = boardRef.current.artifacts.find((x) => x.id === id);
      if (!a) return;
      setSelection([a.id]);
      controls.current?.reveal(a);
    };
    window.addEventListener(REVEAL_EVENT, onReveal);
    return () => window.removeEventListener(REVEAL_EVENT, onReveal);
  }, []);

  const saveViewport = (vp: Viewport) => {
    api.boards.saveViewport(workspaceId, board.id, vp).catch(onError);
  };

  const insert = async (s: Sample) => {
    const center = controls.current?.worldCenter() ?? { x: 0, y: 0 };
    try {
      const a = await api.artifacts.create(workspaceId, board.id, {
        kind: s.kind,
        title: s.title,
        source: s.source,
        frame: placeNew(center, s.size, board.artifacts.length),
      });
      onBoardChange((b) => ({ ...b, artifacts: [...b.artifacts, a] }));
      requestFit(a.id, 'exact');
      setSelection([a.id]);
    } catch (err) {
      onError(err);
    }
  };

  const remove = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const doomed = new Set(ids);
      onBoardChange((b) => ({ ...b, artifacts: b.artifacts.filter((a) => !doomed.has(a.id)) }));
      setSelection((sel) => sel.filter((id) => !doomed.has(id)));
      notes.removeForArtifacts(`${workspaceId}/${board.id}`, ids);
      api.artifacts.remove(workspaceId, board.id, ids).catch(onError);
    },
    [workspaceId, board.id, onBoardChange, onError],
  );

  /** Toggles note pick mode; it needs the Select tool (Hand's overlay would swallow the click). */
  function enterNotePlacing() {
    const on = !notes.get().placing;
    if (on) tools.set('select');
    notes.setPlacing(on);
  }

  // Delete/Backspace removes the selection (it goes to .trash, not oblivion); Escape clears it.
  const selRef = useRef(selection);
  selRef.current = selection;
  useEffect(() => {
    const isEditing = (t: HTMLElement | null) => !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    const onKey = (e: KeyboardEvent) => {
      const editing = isEditing(e.target as HTMLElement | null);
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (e.key === ' ') {
        // Hold Space to pan, unless a focused control owns the key. No page scroll, no key-repeat churn.
        const target = el && {
          tagName: el.tagName,
          isContentEditable: el.isContentEditable,
          role: el.getAttribute('role'),
          href: el.hasAttribute('href'),
          inRail: !!el.closest('aside'),
        };
        if (spacePans(e, target)) {
          e.preventDefault();
          if (!e.repeat) tools.setSpace(true);
        }
        return;
      }
      if (editing) return;
      const next = toolForKey(e, editing);
      if ((e.key === 'Delete' || e.key === 'Backspace') && selRef.current.length) {
        e.preventDefault();
        remove(selRef.current);
      } else if (e.key === 'Escape') {
        const s = notes.get();
        if (s.placing) notes.setPlacing(false);
        else if (s.draft) notes.startDraft(null);
        else if (s.openId) notes.open(null);
        else {
          if (tools.get().tool !== 'select') tools.set('select');
          setSelection([]);
        }
      } else if (next) {
        e.preventDefault();
        notes.setPlacing(false);
        tools.set(next);
      } else if ((e.key === 'n' || e.key === 'N') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        enterNotePlacing();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key !== ' ') return;
      if (tools.get().spaceHeld) e.preventDefault();
      tools.setSpace(false);
    };
    const onBlur = () => tools.setSpace(false);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      tools.setSpace(false);
    };
  }, [remove]);

  return (
    <BoardCanvas
      initialViewport={board.viewport}
      onViewportChange={saveViewport}
      isEmpty={board.artifacts.length === 0}
      panAnywhere={panning}
      cursorClass={tool === 'sticky' || tool === 'shape' || tool === 'arrow' ? 'cursor-crosshair' : 'cursor-default'}
      controlRef={controls}
      onBackgroundPointerDown={() => {
        setSelection([]);
        const s = notes.get();
        if (s.placing) notes.setPlacing(false);
        else if (s.draft) notes.startDraft(null);
        else if (s.openId) notes.open(null);
      }}
      overlay={
        <>
          <Toolbar
            controls={controls}
            placingNote={placing}
            onToggleNote={enterNotePlacing}
            onInsert={(s) => void insert(s)}
            disabledNote={board.artifacts.length === 0}
          />
          {placing && (
            <div className="pointer-events-none absolute left-1/2 top-4 z-30 -translate-x-1/2 rounded-full border border-accent/40 bg-s2/95 px-3.5 py-1.5 text-[12px] text-fg-2 shadow-lg backdrop-blur">
              Click any part of a card to pin a note there, or its title bar for the whole card.{' '}
              <span className="text-fg-3">Esc to cancel</span>
            </div>
          )}
        </>
      }
    >
      <ArtifactLayer
        workspaceId={workspaceId}
        board={board}
        selection={selection}
        setSelection={setSelection}
        onBoardChange={onBoardChange}
        onRemove={remove}
        onError={onError}
        controls={controls}
        fits={fits}
      />
    </BoardCanvas>
  );
}

interface LayerProps {
  workspaceId: string;
  board: Board;
  selection: string[];
  setSelection: React.Dispatch<React.SetStateAction<string[]>>;
  onBoardChange: (update: (b: Board) => Board) => void;
  onRemove: (ids: string[]) => void;
  onError: (err: unknown) => void;
  controls: React.RefObject<CanvasControls | null>;
  fits: Record<string, FitRequest>;
}

/** Lives inside the canvas so it can read the zoom for pointer → world conversion. */
function ArtifactLayer({ workspaceId, board, selection, setSelection, onBoardChange, onRemove, onError, controls, fits }: LayerProps) {
  const zoom = useCanvasZoom();
  const placing = useNotes((s) => s.placing);
  const [live, setLive] = useState<Record<string, Frame> | null>(null);
  const [interacting, setInteracting] = useState(false);
  const [zOrder, setZOrder] = useState<string[]>([]);

  // Callbacks below are stable (cards are memoised); they read current values from here.
  const cur = useRef({ zoom, board, selection });
  cur.current = { zoom, board, selection };

  const raise = useCallback((ids: string[]) => {
    setZOrder((z) => {
      if (ids.length && z.slice(-ids.length).join() === ids.join()) return z;
      return [...z.filter((id) => !ids.includes(id)), ...ids];
    });
  }, []);

  const commitFrames = useCallback(
    (frames: Record<string, Frame>) => {
      onBoardChange((b) => ({ ...b, artifacts: b.artifacts.map((a) => (frames[a.id] ? { ...a, ...frames[a.id] } : a)) }));
      api.artifacts.setFrames(workspaceId, cur.current.board.id, frames).catch(onError);
    },
    [workspaceId, onBoardChange, onError],
  );

  const select = useCallback(
    (id: string, additive: boolean) => {
      const next = pressSelection(cur.current.selection, id, additive);
      setSelection(next);
      raise(next.includes(id) ? [id] : []);
    },
    [setSelection, raise],
  );

  /** Shared pointer loop for moving a group or resizing one card. */
  const gesture = useCallback(
    (e: React.PointerEvent, ids: string[], update: (dx: number, dy: number, start: Record<string, Frame>) => Record<string, Frame>) => {
      if (e.button !== 0 || ids.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const start: Record<string, Frame> = {};
      for (const a of cur.current.board.artifacts) if (ids.includes(a.id)) start[a.id] = { x: a.x, y: a.y, w: a.w, h: a.h };
      const { zoom } = cur.current;
      const sx = e.clientX;
      const sy = e.clientY;
      let latest: Record<string, Frame> | null = null;

      const move = (ev: PointerEvent) => {
        if (!latest && Math.hypot(ev.clientX - sx, ev.clientY - sy) < DRAG_SLOP) return;
        if (!latest) setInteracting(true);
        latest = update((ev.clientX - sx) / zoom, (ev.clientY - sy) / zoom, start);
        setLive(latest);
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        setInteracting(false);
        setLive(null);
        if (latest) commitFrames(latest);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    },
    [commitFrames],
  );

  const onHeaderPointerDown = useCallback(
    (e: React.PointerEvent, id: string) => {
      // Same rule the card's capture handler used to update the selection.
      const group = pressSelection(cur.current.selection, id, e.shiftKey);
      if (!group.includes(id)) return; // shift-click that deselected: nothing to drag
      gesture(e, group, (dx, dy, start) => moveFrames(start, dx, dy));
    },
    [gesture],
  );

  const onResizePointerDown = useCallback(
    (e: React.PointerEvent, id: string, edge: Edge) => {
      gesture(e, [id], (dx, dy, start) => ({ [id]: resizeFrame(start[id], edge, dx, dy) }));
    },
    [gesture],
  );

  const onRename = useCallback(
    (id: string, title: string) => {
      api.artifacts
        .rename(workspaceId, cur.current.board.id, id, title)
        .then((a) => onBoardChange((b) => ({ ...b, artifacts: b.artifacts.map((x) => (x.id === id ? a : x)) })))
        .catch(onError);
    },
    [workspaceId, onBoardChange, onError],
  );

  const onDelete = useCallback((id: string) => onRemove([id]), [onRemove]);

  const onUpdate = useCallback(
    (a: Artifact) => onBoardChange((b) => ({ ...b, artifacts: b.artifacts.map((x) => (x.id === a.id ? a : x)) })),
    [onBoardChange],
  );

  const onAdd = useCallback(
    (a: Artifact) => {
      onBoardChange((b) => (b.artifacts.some((x) => x.id === a.id) ? b : { ...b, artifacts: [...b.artifacts, a] }));
      select(a.id, false);
    },
    [onBoardChange, select],
  );

  const onFit = useCallback(
    (id: string, content: { w: number; h: number }, mode: FitMode) => {
      const a = cur.current.board.artifacts.find((x) => x.id === id);
      if (!a) return;
      const next = mode === 'exact' ? fitFrame(a, { w: content.w + 2, h: content.h }, CHROME_H) : growFrame(a, content.h, CHROME_H);
      if (next.w !== a.w || next.h !== a.h) commitFrames({ [id]: next });
    },
    [commitFrames],
  );

  const onCanvasWheel = useCallback(
    (w: CanvasWheel) =>
      w.pan
        ? controls.current?.pan(-w.deltaX, -w.deltaY)
        : controls.current?.zoomAtClient(wheelZoomFactor(w.deltaY), w.clientX, w.clientY),
    [controls],
  );

  return (
    <>
      {board.artifacts.map((a) => (
        <ArtifactCard
          key={a.id}
          workspaceId={workspaceId}
          boardId={board.id}
          artifact={a}
          frame={live?.[a.id] ?? a}
          z={zOrder.indexOf(a.id) + 1}
          selected={selection.includes(a.id)}
          inert={interacting}
          fitRequest={fits[a.id]}
          onHeaderPointerDown={onHeaderPointerDown}
          onResizePointerDown={onResizePointerDown}
          onSelect={select}
          onRename={onRename}
          onDelete={onDelete}
          onFit={onFit}
          onCanvasWheel={onCanvasWheel}
          placing={placing}
          onError={onError}
          onUpdate={onUpdate}
          onAdd={onAdd}
        />
      ))}
    </>
  );
}
