import { useCallback, useEffect, useRef, useState } from 'react';
import type { Board, Frame, Viewport } from '../../shared/types';
import { wheelZoomFactor } from '../lib/viewport';
import { fitFrame, moveFrames, placeNew, pressSelection, resizeFrame, type Edge } from '../lib/frames';
import type { Sample } from '../lib/samples';
import { ArtifactCard, HEADER_H } from './artifacts/ArtifactCard';
import { BoardCanvas, useCanvasZoom, type CanvasControls } from './BoardCanvas';
import { InsertMenu } from './InsertMenu';

const api = window.tandem;
const DRAG_SLOP = 3;

interface Props {
  workspaceId: string;
  board: Board;
  onBoardChange: (update: (b: Board) => Board) => void;
  onError: (err: unknown) => void;
}

export function BoardView({ workspaceId, board, onBoardChange, onError }: Props) {
  const controls = useRef<CanvasControls | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  // Cards created this session fit themselves once their content has a size.
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());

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
      setFresh((f) => new Set(f).add(a.id));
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
      api.artifacts.remove(workspaceId, board.id, ids).catch(onError);
    },
    [workspaceId, board.id, onBoardChange, onError],
  );

  // Delete/Backspace removes the selection (it goes to .trash, not oblivion); Escape clears it.
  const selRef = useRef(selection);
  selRef.current = selection;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && selRef.current.length) {
        e.preventDefault();
        remove(selRef.current);
      } else if (e.key === 'Escape') {
        setSelection([]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [remove]);

  return (
    <BoardCanvas
      initialViewport={board.viewport}
      onViewportChange={saveViewport}
      isEmpty={board.artifacts.length === 0}
      controlRef={controls}
      onBackgroundPointerDown={() => setSelection([])}
      overlay={<InsertMenu onInsert={(s) => void insert(s)} />}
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
        fresh={fresh}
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
  fresh: Set<string>;
}

/** Lives inside the canvas so it can read the zoom for pointer → world conversion. */
function ArtifactLayer({ workspaceId, board, selection, setSelection, onBoardChange, onRemove, onError, controls, fresh }: LayerProps) {
  const zoom = useCanvasZoom();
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

  const onFit = useCallback(
    (id: string, content: { w: number; h: number }) => {
      const a = cur.current.board.artifacts.find((x) => x.id === id);
      if (a) commitFrames({ [id]: fitFrame(a, content, HEADER_H) });
    },
    [commitFrames],
  );

  const onZoomWheel = useCallback(
    (deltaY: number, cx: number, cy: number) => controls.current?.zoomAtClient(wheelZoomFactor(deltaY), cx, cy),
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
          autoFit={fresh.has(a.id)}
          onHeaderPointerDown={onHeaderPointerDown}
          onResizePointerDown={onResizePointerDown}
          onSelect={select}
          onRename={onRename}
          onDelete={onDelete}
          onFit={onFit}
          onZoomWheel={onZoomWheel}
        />
      ))}
    </>
  );
}
