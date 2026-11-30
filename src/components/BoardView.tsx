import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ArrowEnd, Artifact, Board, BoardItem, Frame, ItemPatch, Viewport } from '../../shared/types';
import { arrowPoints, boxOf, freeEnds, isFramed, ITEM_MIN, mergeItemReply, resolveEnd, STICKY_MIN } from '../../shared/items';
import { wheelZoomFactor } from '../lib/viewport';
import { fitFrame, growFrame, moveFrames, placeNew, pressSelection, raiseOrder, resizeFrame, zIndexMap, type Edge } from '../lib/frames';
import type { Sample } from '../lib/samples';
import { ArtifactCard, CHROME_H, type FitMode, type FitRequest } from './artifacts/ArtifactCard';
import type { CanvasWheel } from './artifacts/HtmlArtifact';
import { BoardCanvas, useCanvasZoom, type CanvasControls } from './BoardCanvas';
import { ItemLayer } from './items/ItemLayer';
import type { ArrowEndName } from './items/ArrowLayer';
import { Toolbar } from './Toolbar';
import { isPanning, spacePans, toolForKey, tools, useTool } from '../lib/toolStore';
import { notes, useNotes } from '../lib/notesStore';
import { AI_COLOR } from '../lib/presence';
import { usePresence } from './presence/usePresence';
import { DraftCard } from './presence/DraftCard';
import { AiCursor } from './presence/AiCursor';
import { EdgeMarker } from './presence/EdgeMarker';

const api = window.tandem;
const DRAG_SLOP = 3;
const ORDER_SAVE_MS = 400;
const STICKY_SIZE = { w: 200, h: 200 };
const SHAPE_SIZE = { w: 160, h: 100 };
/** A shorter arrow drag (world px) is a click, and cancels. */
const ARROW_MIN = 8;

type Pt = { x: number; y: number };
/** The topmost card or framed item under a world point. */
type HitTarget = (p: Pt) => string | undefined;

/** An arrow end at `p`: attached to `hit` if there is one (and it isn't `other`, the arrow's other end), else free. */
function endAt(p: Pt, hit: string | undefined, other?: ArrowEnd): ArrowEnd {
  if (hit && !(other && 'id' in other && other.id === hit)) return { id: hit };
  return { x: Math.round(p.x), y: Math.round(p.y) };
}

/** The board after removing `ids`: arrows attached to them keep a free end where they were drawn. */
function withoutIds(b: Board, ids: Set<string>): Board {
  const freed = freeEnds(b.items, ids, (id) => boxOf(id, b.artifacts, b.items));
  return {
    ...b,
    artifacts: b.artifacts.filter((a) => !ids.has(a.id)),
    items: mergeItems(b.items.filter((i) => !ids.has(i.id)), freed),
  };
}

/** Swaps in the given items by id; with `add`, ones not on the list are appended. */
function mergeItems(list: BoardItem[], updates: BoardItem[], add = false): BoardItem[] {
  if (updates.length === 0) return list;
  const byId = new Map(updates.map((i) => [i.id, i]));
  const out = list.map((i) => byId.get(i.id) ?? i);
  if (add) {
    const have = new Set(list.map((i) => i.id));
    for (const i of updates) if (!have.has(i.id)) out.push(i);
  }
  return out;
}

/** Every artifact and item id on the board, artifacts first (the default stacking for unordered ids). */
const allIds = (b: Board) => [...b.artifacts.map((a) => a.id), ...b.items.map((i) => i.id)];

/** Dispatch on window with `{ artifactId }` to select an artifact and bring it into view. */
export const REVEAL_EVENT = 'tandem:reveal';
export const revealArtifact = (artifactId: string) =>
  window.dispatchEvent(new CustomEvent(REVEAL_EVENT, { detail: { artifactId } }));
export const REVEAL_ITEM_EVENT = 'tandem:reveal-item';
/** Selects a sticky, shape or arrow and brings it into view. */
export const revealItem = (itemId: string) =>
  window.dispatchEvent(new CustomEvent(REVEAL_ITEM_EVENT, { detail: { itemId } }));
/** Brings a note's card into view and opens the note. */
export const revealNote = (noteId: string) => {
  const n = notes.get().notes.find((x) => x.id === noteId);
  if (!n) return;
  revealArtifact(n.artifactId);
  notes.open(noteId);
};
/** Brings an artifact, item or note into view by id (unknown ids do nothing). */
export const revealAny = (id: string) => {
  if (notes.get().notes.some((n) => n.id === id)) return revealNote(id);
  revealArtifact(id);
  revealItem(id);
};
export const HIGHLIGHT_EVENT = 'tandem:highlight';
/** Outlines a card or item on the board (e.g. while a link to it is hovered); null clears it. */
export const highlightOnBoard = (id: string | null) => window.dispatchEvent(new CustomEvent(HIGHLIGHT_EVENT, { detail: { id } }));

interface Props {
  workspaceId: string;
  /** The workspace has a project folder (so plans run the project's checks). */
  hasFolder: boolean;
  board: Board;
  onBoardChange: (update: (b: Board) => Board) => void;
  onError: (err: unknown) => void;
  /** The board selection changed (the rail sends it along with the next message). */
  onSelectionChange?: (ids: string[]) => void;
}

export function BoardView({ workspaceId, hasFolder, board, onBoardChange, onError, onSelectionChange }: Props) {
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
  // The sticky being typed in. Editing ends once it isn't selected (another press, deleted…).
  const [editingId, setEditingId] = useState<string | null>(null);
  // The box being dragged out with the Shape tool, in world coordinates.
  const [drawing, setDrawing] = useState<Frame | null>(null);
  // The arrow being drawn with the Arrow tool.
  const [arrowDraft, setArrowDraft] = useState<{ from: ArrowEnd; to: ArrowEnd } | null>(null);
  const arrowing = useRef(false);
  useEffect(() => {
    if (editingId && !selection.includes(editingId)) setEditingId(null);
  }, [editingId, selection]);
  const selectionOut = useRef(onSelectionChange);
  selectionOut.current = onSelectionChange;
  useEffect(() => selectionOut.current?.(selection), [selection]);
  // A thing outlined on the board while its link in the conversation is hovered.
  const [highlightId, setHighlightId] = useState<string | null>(null);
  useEffect(() => {
    const on = (ev: Event) => setHighlightId((ev as CustomEvent<{ id: string | null }>).detail?.id ?? null);
    window.addEventListener(HIGHLIGHT_EVENT, on);
    return () => window.removeEventListener(HIGHLIGHT_EVENT, on);
  }, []);
  const highlightFrame = highlightId ? boxOf(highlightId, board.artifacts, board.items) : undefined;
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

  // The AI working on the board: draft cards, its cursor, and following it.
  const [draftHeights, setDraftHeights] = useState<Record<string, number>>({});
  const onDraftHeight = useCallback((id: string, h: number) => setDraftHeights((d) => (d[id] === h ? d : { ...d, [id]: h })), []);
  const draftsRef = useRef<Record<string, Frame | undefined>>({});
  const findFrame = useCallback(
    (id: string): Frame | undefined => {
      const d = draftsRef.current[id];
      if (d) return draftHeights[id] ? { ...d, h: draftHeights[id] } : d;
      return boxOf(id, boardRef.current.artifacts, boardRef.current.items);
    },
    [draftHeights],
  );
  const ai = usePresence(workspaceId, board.id, controls, findFrame);
  draftsRef.current = Object.fromEntries(Object.values(ai.presence.drafts).map((d) => [d.id, d.tool === 'create' ? d.frame : undefined]));
  const following = useRef(false);
  following.current = ai.presence.active && ai.presence.following;
  // Async replies (e.g. a created item) must not land after a switch to another board.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /** True while this view still shows board `id`. */
  const stillOn = (id: string) => mounted.current && boardRef.current.id === id;
  useEffect(
    () =>
      api.agent.onEvent((e) => {
        if (e.workspaceId !== workspaceId || e.boardId !== board.id) return;
        if (e.type === 'artifact' && e.op === 'created') {
          onBoardChange((b) => (b.artifacts.some((a) => a.id === e.artifact.id) ? b : { ...b, artifacts: [...b.artifacts, e.artifact] }));
          requestFit(e.artifact.id, 'exact');
          // Let the card mount before panning to it, unless the user has taken the view.
          if (following.current) requestAnimationFrame(() => controls.current?.reveal(e.artifact));
        } else if (e.type === 'artifact') {
          onBoardChange((b) => ({ ...b, artifacts: b.artifacts.map((a) => (a.id === e.artifact.id ? e.artifact : a)) }));
          requestFit(e.artifact.id, 'grow');
        } else if (e.type === 'removed') {
          const gone = new Set(e.ids);
          // The store frees attached arrow ends on disk too; this is the same computation.
          onBoardChange((b) => withoutIds(b, gone));
          setSelection((sel) => sel.filter((id) => !gone.has(id)));
          notes.removeForArtifacts(`${workspaceId}/${board.id}`, e.ids);
        } else if (e.type === 'note') {
          notes.upsert(`${workspaceId}/${board.id}`, e.note);
        } else if (e.type === 'items') {
          const gone = new Set(e.removed ?? []);
          onBoardChange((b) => ({ ...b, items: mergeItems(b.items, e.items, true).filter((i) => !gone.has(i.id)) }));
          if (gone.size) setSelection((sel) => sel.filter((id) => !gone.has(id)));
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
    const onRevealItem = (ev: Event) => {
      const id = (ev as CustomEvent<{ itemId: string }>).detail?.itemId;
      const b = boardRef.current;
      const item = b.items.find((x) => x.id === id);
      if (!item) return;
      let frame: Frame | undefined;
      if (isFramed(item)) frame = item;
      else {
        const lookup = (eid: string) => boxOf(eid, b.artifacts, b.items);
        const { a, b: p } = arrowPoints(resolveEnd(item.from, lookup), resolveEnd(item.to, lookup));
        frame = { x: Math.min(a.x, p.x), y: Math.min(a.y, p.y), w: Math.abs(a.x - p.x), h: Math.abs(a.y - p.y) };
      }
      setSelection([item.id]);
      controls.current?.reveal(frame);
    };
    window.addEventListener(REVEAL_EVENT, onReveal);
    window.addEventListener(REVEAL_ITEM_EVENT, onRevealItem);
    return () => {
      window.removeEventListener(REVEAL_EVENT, onReveal);
      window.removeEventListener(REVEAL_ITEM_EVENT, onRevealItem);
    };
  }, []);

  const saveViewport = (vp: Viewport) => {
    api.boards.saveViewport(workspaceId, board.id, vp).catch(onError);
  };

  const insert = async (s: Sample) => {
    const center = controls.current?.worldCenter() ?? { x: 0, y: 0 };
    try {
      const id = board.id;
      const a = await api.artifacts.create(workspaceId, id, {
        kind: s.kind,
        title: s.title,
        source: s.source,
        frame: placeNew(center, s.size, board.artifacts.length),
      });
      if (!stillOn(id)) return;
      onBoardChange((b) => ({ ...b, artifacts: [...b.artifacts, a] }));
      requestFit(a.id, 'exact');
      setSelection([a.id]);
    } catch (err) {
      onError(err);
    }
  };

  /** The Sticky tool's click: a new sticky centred there, selected and open for typing. */
  const placeSticky = async (at: { x: number; y: number }) => {
    tools.set('select');
    try {
      const id = board.id;
      const s = await api.items.create(workspaceId, id, { type: 'sticky', color: 'yellow', frame: placeNew(at, STICKY_SIZE, 0) });
      if (!stillOn(id)) return;
      onBoardChange((b) => (b.items.some((i) => i.id === s.id) ? b : { ...b, items: [...b.items, s] }));
      setSelection([s.id]);
      setEditingId(s.id);
    } catch (err) {
      onError(err);
    }
  };

  /** The Shape tool's click or drag: a shape of the toolbar's type, selected and open for typing. */
  const placeShape = async (frame: Frame) => {
    tools.set('select');
    try {
      const id = board.id;
      const s = await api.items.create(workspaceId, id, { type: 'shape', shape: tools.get().shape, color: 'blue', frame });
      if (!stillOn(id)) return;
      onBoardChange((b) => (b.items.some((i) => i.id === s.id) ? b : { ...b, items: [...b.items, s] }));
      setSelection([s.id]);
      setEditingId(s.id);
    } catch (err) {
      onError(err);
    }
  };

  /**
   * Press with the Shape tool on empty canvas: drag to draw (any direction, with a
   * live outline), or release within the slop for a default-sized shape centred there.
   */
  const startShape = (e: React.PointerEvent, from: { x: number; y: number }) => {
    const sx = e.clientX;
    const sy = e.clientY;
    let dragged = false;
    const boxTo = (ev: PointerEvent): Frame => {
      const to = controls.current?.clientToWorld(ev.clientX, ev.clientY) ?? from;
      return {
        x: Math.round(Math.min(from.x, to.x)),
        y: Math.round(Math.min(from.y, to.y)),
        w: Math.round(Math.max(ITEM_MIN.w, Math.abs(to.x - from.x))),
        h: Math.round(Math.max(ITEM_MIN.h, Math.abs(to.y - from.y))),
      };
    };
    const move = (ev: PointerEvent) => {
      if (!dragged && Math.hypot(ev.clientX - sx, ev.clientY - sy) < DRAG_SLOP) return;
      dragged = true;
      setDrawing(boxTo(ev));
    };
    const end = (ev: PointerEvent, commit: boolean) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      setDrawing(null);
      if (!commit) return;
      void placeShape(dragged ? boxTo(ev) : placeNew(from, SHAPE_SIZE, 0));
    };
    const up = (ev: PointerEvent) => end(ev, true);
    const cancel = (ev: PointerEvent) => end(ev, false);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  };

  /** The topmost (by the shared order) card or sticky/shape containing a world point. */
  const hitTarget = useCallback<HitTarget>((p) => {
    const b = boardRef.current;
    const frames = new Map<string, Frame>();
    for (const a of b.artifacts) frames.set(a.id, a);
    for (const i of b.items) if (isFramed(i)) frames.set(i.id, i);
    const order = raiseOrder(b.order ?? [], allIds(b), []);
    for (let k = order.length - 1; k >= 0; k--) {
      const f = frames.get(order[k]);
      if (f && p.x >= f.x && p.x <= f.x + f.w && p.y >= f.y && p.y <= f.y + f.h) return order[k];
    }
    return undefined;
  }, []);

  const placeArrow = async (from: ArrowEnd, to: ArrowEnd) => {
    try {
      const id = board.id;
      const a = await api.items.create(workspaceId, id, { type: 'arrow', from, to });
      if (!stillOn(id)) return;
      onBoardChange((b) => (b.items.some((i) => i.id === a.id) ? b : { ...b, items: [...b.items, a] }));
      setSelection([a.id]);
    } catch (err) {
      onError(err);
    }
  };

  /**
   * Press with the Arrow tool, anywhere (it comes from the capture overlay, so
   * over cards and iframes too): the start end is the card or item under it, or
   * a free point. Drag shows a preview; release ends on whatever is under the
   * pointer. A short drag or Esc cancels. The tool goes back to Select.
   */
  const startArrow = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault(); // draw, don't pan
    const toWorld = (cx: number, cy: number) => controls.current?.clientToWorld(cx, cy);
    const p0 = toWorld(e.clientX, e.clientY);
    if (!p0 || arrowing.current) return;
    arrowing.current = true;
    setSelection([]);
    const from = endAt(p0, hitTarget(p0));
    const at = (ev: PointerEvent) => toWorld(ev.clientX, ev.clientY) ?? p0;
    const move = (ev: PointerEvent) => {
      const p = at(ev);
      setArrowDraft({ from, to: endAt(p, hitTarget(p), from) });
    };
    const finish = (ev: PointerEvent | null) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      arrowing.current = false;
      setArrowDraft(null);
      tools.set('select');
      if (!ev) return;
      const p1 = at(ev);
      if (Math.hypot(p1.x - p0.x, p1.y - p0.y) < ARROW_MIN) return;
      const to = endAt(p1, hitTarget(p1), from);
      void placeArrow(from, to);
    };
    const up = (ev: PointerEvent) => finish(ev);
    const cancel = () => finish(null);
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
  };

  /** Removes artifacts (to .trash) and items in one go; arrows left dangling come back with free ends. */
  const remove = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const itemIds = new Set(boardRef.current.items.map((i) => i.id));
      const artifactIds = ids.filter((id) => !itemIds.has(id));
      const removedItems = ids.filter((id) => itemIds.has(id));
      const doomed = new Set(ids);
      // Freed at once here; api.artifacts.remove frees them on disk but returns nothing.
      onBoardChange((b) => withoutIds(b, doomed));
      setSelection((sel) => sel.filter((id) => !doomed.has(id)));
      if (artifactIds.length) {
        notes.removeForArtifacts(`${workspaceId}/${board.id}`, artifactIds);
        api.artifacts.remove(workspaceId, board.id, artifactIds).catch(onError);
      }
      if (removedItems.length) {
        api.items
          .remove(workspaceId, board.id, removedItems)
          .then(({ updated }) => onBoardChange((b) => ({ ...b, items: mergeItems(b.items, updated) })))
          .catch(onError);
      }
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
      isEmpty={board.artifacts.length === 0 && board.items.length === 0 && Object.keys(ai.presence.drafts).length === 0}
      panAnywhere={panning}
      cursorClass={tool === 'sticky' || tool === 'shape' || tool === 'arrow' ? 'cursor-crosshair' : 'cursor-default'}
      controlRef={controls}
      onUserMove={ai.userMoved}
      onCapturePointerDown={tool === 'arrow' ? startArrow : undefined}
      onBackgroundPointerDown={(e) => {
        setSelection([]);
        const s = notes.get();
        if (s.placing) notes.setPlacing(false);
        else if (s.draft) notes.startDraft(null);
        else if (s.openId) notes.open(null);
        const at = controls.current?.clientToWorld(e.clientX, e.clientY);
        if (e.button === 0 && tools.get().tool === 'sticky' && at) {
          e.preventDefault(); // place, don't pan
          void placeSticky(at);
        } else if (e.button === 0 && tools.get().tool === 'shape' && at) {
          e.preventDefault();
          startShape(e, at);
        }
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
          {ai.point && ai.live && !ai.presence.following && (
            <EdgeMarker
              controls={controls}
              point={ai.point}
              label={ai.presence.label}
              onJump={() => {
                if (ai.point) controls.current?.centerOn(ai.point);
                ai.resume();
              }}
            />
          )}
          {placing && (
            <div className="pointer-events-none absolute left-1/2 top-4 z-30 -translate-x-1/2 rounded-full border border-accent/40 bg-s2/95 px-3.5 py-1.5 text-[12px] text-fg-2 shadow-lg backdrop-blur">
              Click any part of a card to pin a note there, or its title bar for the whole card.{' '}
              <span className="text-fg-3">Esc to cancel</span>
            </div>
          )}
        </>
      }
    >
      {drawing && (
        <div
          className="pointer-events-none absolute rounded-sm border-2 border-dashed border-accent bg-accent/10"
          style={{ left: drawing.x, top: drawing.y, width: drawing.w, height: drawing.h, zIndex: 100000 }}
        />
      )}
      <BoardLayer
        workspaceId={workspaceId}
        hasFolder={hasFolder}
        board={board}
        selection={selection}
        setSelection={setSelection}
        onBoardChange={onBoardChange}
        onRemove={remove}
        onError={onError}
        controls={controls}
        fits={fits}
        editingId={editingId}
        setEditingId={setEditingId}
        hitTarget={hitTarget}
        arrowDraft={arrowDraft}
      />
      {Object.values(ai.presence.drafts).map((d) => {
        if (d.tool === 'create') return d.frame ? <DraftCard key={d.id} draft={d} frame={d.frame} onHeight={onDraftHeight} /> : null;
        const on = d.artifactId ? board.artifacts.find((a) => a.id === d.artifactId) : undefined;
        if (!on) return null;
        if (d.tool === 'update') return <DraftCard key={d.id} draft={{ ...d, kind: d.kind ?? on.kind, title: d.title ?? on.title }} frame={on} over />;
        return (
          <div
            key={d.id}
            className="pointer-events-none absolute rounded-[12px] border-2"
            style={{ left: on.x - 3, top: on.y - 3, width: on.w + 6, height: on.h + 6, borderColor: AI_COLOR, zIndex: 150000 }}
          >
            <span className="absolute -top-3 right-3 rounded-full px-2 py-0.5 text-[10.5px] font-medium text-[#14171c]" style={{ background: AI_COLOR }}>
              Editing…
            </span>
          </div>
        );
      })}
      {highlightFrame && (
        <div
          className="pointer-events-none absolute rounded-[14px] border-2"
          style={{
            left: highlightFrame.x - 8,
            top: highlightFrame.y - 8,
            width: highlightFrame.w + 16,
            height: highlightFrame.h + 16,
            borderColor: AI_COLOR,
            boxShadow: `0 0 0 6px ${AI_COLOR}22`,
            zIndex: 160000,
          }}
        />
      )}
      {ai.point && <AiCursor point={ai.point} label={ai.presence.label} bubble={ai.presence.bubble} fading={!ai.live} />}
    </BoardCanvas>
  );
}

interface LayerProps {
  workspaceId: string;
  hasFolder: boolean;
  board: Board;
  selection: string[];
  setSelection: React.Dispatch<React.SetStateAction<string[]>>;
  onBoardChange: (update: (b: Board) => Board) => void;
  onRemove: (ids: string[]) => void;
  onError: (err: unknown) => void;
  controls: React.RefObject<CanvasControls | null>;
  fits: Record<string, FitRequest>;
  editingId: string | null;
  setEditingId: (id: string | null) => void;
  hitTarget: HitTarget;
  arrowDraft: { from: ArrowEnd; to: ArrowEnd } | null;
}

/**
 * Saves the board's stacking order once raising settles (one pending save at a
 * time; BoardView is keyed per board). Whatever is pending is flushed on unmount.
 */
function useOrderSaver(workspaceId: string, boardId: string, onError: (err: unknown) => void) {
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; order: string[] } | null>(null);
  const errRef = useRef(onError);
  errRef.current = onError;
  const flush = useCallback(() => {
    const p = pending.current;
    if (!p) return;
    clearTimeout(p.timer);
    pending.current = null;
    api.boards.saveOrder(workspaceId, boardId, p.order).catch(errRef.current);
  }, [workspaceId, boardId]);
  useEffect(() => flush, [flush]);
  return useCallback(
    (order: string[]) => {
      if (pending.current) clearTimeout(pending.current.timer);
      pending.current = { order, timer: setTimeout(flush, ORDER_SAVE_MS) };
    },
    [flush],
  );
}

/** Artifacts and items share one selection, drag loop and saved stacking order. */
function BoardLayer(props: LayerProps) {
  const { workspaceId, hasFolder, board, selection, setSelection, onBoardChange, onRemove, onError, controls, fits, editingId, setEditingId, hitTarget } = props;
  const zoom = useCanvasZoom();
  const placing = useNotes((s) => s.placing);
  const [live, setLive] = useState<Record<string, Frame> | null>(null);
  const [endDrag, setEndDrag] = useState<{ id: string; end: ArrowEndName; value: ArrowEnd } | null>(null);
  const [interacting, setInteracting] = useState(false);
  const saveOrder = useOrderSaver(workspaceId, board.id, onError);

  // Callbacks below are stable (cards are memoised); they read current values from here.
  const cur = useRef({ zoom, board, selection });
  cur.current = { zoom, board, selection };
  // Latest order, ahead of the next render when several raises land at once.
  const orderRef = useRef(board.order ?? []);
  orderRef.current = board.order ?? [];

  // Every id gets a slot; ones the saved order doesn't know go on top in list order.
  const order = useMemo(() => raiseOrder(board.order ?? [], allIds(board), []), [board]);
  const z = useMemo(() => zIndexMap(order), [order]);

  const raise = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const prev = orderRef.current;
      const next = raiseOrder(prev, allIds(cur.current.board), ids);
      if (next.join() === prev.join()) return;
      orderRef.current = next;
      onBoardChange((b) => ({ ...b, order: next }));
      saveOrder(next);
    },
    [onBoardChange, saveOrder],
  );

  // Per-item local edit counters. A store reply only replaces items nobody has
  // edited since its request went out; otherwise the local copy wins.
  const edits = useRef<Record<string, number>>({});
  const sendItemPatches = useCallback(
    (boardId: string, patches: Record<string, ItemPatch>) => {
      const seq: Record<string, number> = {};
      for (const id of Object.keys(patches)) seq[id] = edits.current[id] = (edits.current[id] ?? 0) + 1;
      const stale = (id: string) => id in seq && edits.current[id] !== seq[id];
      api.items
        .update(workspaceId, boardId, patches)
        .then((updated) => onBoardChange((x) => ({ ...x, items: mergeItemReply(x.items, updated, stale) })))
        .catch(onError);
    },
    [workspaceId, onBoardChange, onError],
  );

  /** Writes moved/resized frames: artifacts via setFrames, items as `{ frame }` patches. */
  const commitFrames = useCallback(
    (frames: Record<string, Frame>) => {
      const b = cur.current.board;
      const itemIds = new Set(b.items.map((i) => i.id));
      const artifactFrames: Record<string, Frame> = {};
      const patches: Record<string, ItemPatch> = {};
      for (const [id, f] of Object.entries(frames)) {
        if (itemIds.has(id)) patches[id] = { frame: f };
        else artifactFrames[id] = f;
      }
      onBoardChange((x) => ({
        ...x,
        artifacts: x.artifacts.map((a) => (frames[a.id] ? { ...a, ...frames[a.id] } : a)),
        items: x.items.map((i) => (isFramed(i) && frames[i.id] ? { ...i, ...frames[i.id] } : i)),
      }));
      if (Object.keys(artifactFrames).length) api.artifacts.setFrames(workspaceId, b.id, artifactFrames).catch(onError);
      if (Object.keys(patches).length) sendItemPatches(b.id, patches);
    },
    [workspaceId, onBoardChange, onError, sendItemPatches],
  );

  /** A non-frame item edit (text, colour, done…): optimistic, then the store's copy. */
  const onItemChange = useCallback(
    (id: string, patch: ItemPatch) => {
      // e.g. a debounced text save landing after the AI deleted the sticky.
      if (!cur.current.board.items.some((i) => i.id === id)) return;
      const { frame, ...rest } = patch;
      onBoardChange((x) => ({
        ...x,
        items: x.items.map((i) => (i.id === id ? ({ ...i, ...rest, ...(frame && isFramed(i) ? frame : {}) } as BoardItem) : i)),
      }));
      sendItemPatches(cur.current.board.id, { [id]: patch });
    },
    [onBoardChange, sendItemPatches],
  );

  /** Double-click (or a new sticky or shape) opens its text, or an arrow's label; not while picking a note spot. */
  const onEditingChange = useCallback(
    (id: string | null) => {
      if (id && notes.get().placing) return;
      setEditingId(id);
    },
    [setEditingId],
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
      const b = cur.current.board;
      for (const a of b.artifacts) if (ids.includes(a.id)) start[a.id] = { x: a.x, y: a.y, w: a.w, h: a.h };
      for (const i of b.items) if (isFramed(i) && ids.includes(i.id)) start[i.id] = { x: i.x, y: i.y, w: i.w, h: i.h };
      if (Object.keys(start).length === 0) return;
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

  /**
   * Pressing an item selects it (shift toggles) and drags the selection with it.
   * In note pick mode it does nothing: notes pin to cards, and the press mustn't
   * select or drag an item on the way.
   */
  const onItemPointerDown = useCallback(
    (e: React.PointerEvent, id: string) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      if (notes.get().placing) return;
      const group = pressSelection(cur.current.selection, id, e.shiftKey);
      select(id, e.shiftKey);
      if (!group.includes(id)) return; // shift-click that deselected: nothing to drag
      gesture(e, group, (dx, dy, start) => moveFrames(start, dx, dy));
    },
    [select, gesture],
  );

  const onItemResizePointerDown = useCallback(
    (e: React.PointerEvent, id: string, edge: Edge) => {
      if (notes.get().placing) {
        e.stopPropagation();
        return;
      }
      const item = cur.current.board.items.find((i) => i.id === id);
      const min = item?.type === 'sticky' ? STICKY_MIN : ITEM_MIN;
      gesture(e, [id], (dx, dy, start) => ({ [id]: resizeFrame(start[id], edge, dx, dy, min) }));
    },
    [gesture],
  );

  /** Pressing an arrow selects it (shift toggles). Arrows don't move on their own; their ends do. */
  const onArrowPointerDown = useCallback(
    (e: React.PointerEvent, id: string) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      if (notes.get().placing) return;
      select(id, e.shiftKey);
    },
    [select],
  );

  /** Dragging a selected arrow's end handle; on release it attaches to whatever is under it, or stays free. Esc cancels. */
  const onArrowEndPointerDown = useCallback(
    (e: React.PointerEvent, id: string, end: ArrowEndName) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      if (notes.get().placing) return;
      const arrow = cur.current.board.items.find((i) => i.id === id);
      if (!arrow || arrow.type !== 'arrow') return;
      const other = end === 'from' ? arrow.to : arrow.from;
      const sx = e.clientX;
      const sy = e.clientY;
      let moved = false;
      const endFor = (ev: PointerEvent) => {
        const p = controls.current?.clientToWorld(ev.clientX, ev.clientY) ?? { x: 0, y: 0 };
        return endAt(p, hitTarget(p), other);
      };
      const move = (ev: PointerEvent) => {
        if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < DRAG_SLOP) return;
        if (!moved) setInteracting(true);
        moved = true;
        setEndDrag({ id, end, value: endFor(ev) });
      };
      const finish = (ev: PointerEvent | null) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', cancel);
        window.removeEventListener('keydown', key, true);
        setInteracting(false);
        setEndDrag(null);
        if (ev && moved) onItemChange(id, { [end]: endFor(ev) });
      };
      const up = (ev: PointerEvent) => finish(ev);
      const cancel = () => finish(null);
      const key = (ev: KeyboardEvent) => {
        if (ev.key !== 'Escape') return;
        ev.preventDefault();
        ev.stopPropagation();
        finish(null);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', cancel);
      window.addEventListener('keydown', key, true);
    },
    [controls, hitTarget, onItemChange],
  );

  // Arrow ends follow live frames during drags.
  const boxes = useMemo(() => {
    const m = new Map<string, Frame>();
    for (const a of board.artifacts) m.set(a.id, a);
    for (const i of board.items) if (isFramed(i)) m.set(i.id, i);
    return m;
  }, [board.artifacts, board.items]);
  const lookup = useCallback((id: string) => live?.[id] ?? boxes.get(id), [live, boxes]);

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
          hasFolder={hasFolder}
          boardId={board.id}
          artifact={a}
          frame={live?.[a.id] ?? a}
          z={z(a.id)}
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
      <ItemLayer
        items={board.items}
        frames={live ?? {}}
        selection={selection}
        z={z}
        onPointerDown={onItemPointerDown}
        onResizePointerDown={onItemResizePointerDown}
        onChange={onItemChange}
        editingId={editingId}
        onEditingChange={onEditingChange}
        lookup={lookup}
        arrowDraft={props.arrowDraft}
        arrowEndDrag={endDrag}
        onArrowPointerDown={onArrowPointerDown}
        onArrowEndPointerDown={onArrowEndPointerDown}
      />
    </>
  );
}
