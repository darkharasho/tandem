# Bottom toolbar, stickies and shapes

## Intent

Tandem's board today holds only what the AI makes (artifacts) plus notes pinned
to them. The user wants a FigJam-style bottom toolbar and two kinds of their own
content on the board: **sticky notes** and **shapes** (with arrows). They are a
second way to steer the AI besides the chat: the user writes "make this blue" on
a sticky beside a card, and the AI acts on it. The AI can also put stickies and
shapes on the board itself (leave a question, sketch boxes and arrows before
building), so the board becomes a two-way surface, not just an output.

## Goals

- A bottom toolbar holding every canvas tool in one place.
- Stickies and shapes the user can place, type in, move, resize, recolour and delete,
  living among artifacts on the same canvas.
- Arrows that connect any two things (sticky, shape, artifact) and stay attached
  when either end moves.
- The AI sees every sticky, shape and arrow on each turn and treats them as
  direction ("always in view").
- The AI can add, edit, delete and mark done stickies and shapes.
- Handled stickies get marked **done** (dimmed, with a check) instead of
  disappearing, so they stop steering the AI but stay on the user's board.

## Non-goals

- Freehand pen, text-only tool, images, sections/frames, stamps, emoji reactions.
  (Possible later; the bar should have room.)
- General undo/redo (Tandem has none today; not added here). Plan step undo does cover items; see below.
- Marquee (drag-box) selection, align/distribute, snapping, copy/paste.
- Multi-user anything.

## Anti-goals

- Stickies that feel heavy: no title bar, no versions, no sandboxed frame. Placing
  one must be instant even with dozens on the board.
- The AI quietly rearranging or deleting the user's stickies. It may mark them done
  or edit their text when asked; it should not tidy the user's board on its own.
- Stale stickies steering the AI forever: done stickies are not sent as direction.

## Approaches considered

1. **New lightweight board layer (chosen).** Stickies, shapes and arrows are a new
   `items` list in `board.json`, drawn on their own layer inside the existing
   canvas world. They share selection, drag and delete with artifacts. Shapes reuse
   the diagram shape library (`src/diagram/shapes.ts`). Cheap per item; the cost is
   new in-place text editing and arrow attachment.
2. **New artifact kinds.** Free dragging, history, trash and AI tools, but every
   sticky gets a card with a title bar, version files and history. Slow and
   cluttered at 40 stickies, and an arrow can't be a card between two cards.
3. **One whiteboard diagram artifact per board.** Most diagram reuse, but everything
   lives inside one card, so stickies can't sit beside real artifacts or point at
   them. Defeats "stickies as direction".

Picked 1 because stickies must feel instant and live among artifacts.

## Design

### Bottom toolbar

Centered at the bottom of the canvas, floating, same styling as the current
overlay controls (`bg-s1/90`, `border-subtle`, backdrop blur).

```
 [↖ Select V] [✋ Hand H] │ [🟨 Sticky S] [▢ Shape R ▾] [↗ Arrow A] │ [📌 Note N] [＋ Insert ▾] │ [− 100% +]
```

- **Select (V)**, default. Today's behaviour: click to select, drag empty canvas pans.
- **Hand (H)**, or hold **Space** (new; there is no Space-pan today): drag anywhere
  (including over cards) pans.
- **Sticky (S)**: next click on empty canvas places a sticky there and opens it
  for typing. Returns to Select after placing.
- **Shape (R)**: click places the current shape type at a default size; drag
  draws it at the dragged size. The ▾ picks rectangle / ellipse / diamond (the
  last choice is remembered for the session).
- **Arrow (A)**: press on one thing, release on another, and an arrow joins them.
  Releasing on empty canvas leaves a free end at that point.
- **Note (N)**: the existing pinned-note mode, moved here from the top-left.
- **Insert ▾**: the existing InsertMenu, moved here (opens upward).
- **Zoom**: the existing zoom buttons, moved from their corner into the bar.

The active tool is highlighted. Esc returns to Select (after the existing Esc
chain: cancel note placing → close draft → close note → clear selection).
Single-letter shortcuts are ignored while typing in an input or contentEditable
(same guard as today's N/Delete handler).

### Data model (shared/types.ts)

```ts
export type ItemColor = 'yellow' | 'pink' | 'green' | 'blue' | 'purple';
export type ShapeType = 'rect' | 'ellipse' | 'diamond';
export type ItemAuthor = 'you' | 'ai';

interface ItemBase {
  id: string;
  createdAt: string;
  updatedAt: string;
  by: ItemAuthor;
  /** Done items stay visible (dimmed) but are no longer sent as direction. */
  done?: boolean;
  /** The AI's one-line account of what it did, set when it marks one done. */
  resolution?: string;
}

export interface StickyItem extends ItemBase, Frame { type: 'sticky'; text: string; color: ItemColor }
export interface ShapeItem extends ItemBase, Frame { type: 'shape'; shape: ShapeType; text: string; color: ItemColor }

/** An arrow end is attached to a sticky, shape or artifact id, or free at a world point. */
export type ArrowEnd = { id: string } | { x: number; y: number };
export interface ArrowItem extends ItemBase { type: 'arrow'; from: ArrowEnd; to: ArrowEnd; text?: string }

export type BoardItem = StickyItem | ShapeItem | ArrowItem;

// Board gains:
items: BoardItem[];   // missing in old board.json files → treated as []
order?: string[];     // shared stacking order, see Rendering
```

`SCHEMA_VERSION` stays 1: `items` is additive and the reader defaults it like
`notes` is defaulted today (`workspaceStore.ts` ~line 334).

### Storage and IPC

New store methods in `workspaceStore.ts`, mirroring notes (validated, size-capped,
written atomically into `board.json`):

- `createItem(ws, board, input)`, `updateItems(ws, board, patches: Record<id, ItemPatch>)`
  (covers move/resize of many at once, text, colour, done), `removeItems(ws, board, ids)`.
- Caps: text ≤ 2,000 chars per item; ≤ 500 items per board; frames cleaned with the
  existing `cleanFrame`.
- Removing an artifact or item also removes arrows attached to it (or, my call:
  turns those ends into free points at the last attached position, so the arrow and
  its intent survive). **Builder's call → go with free points.**

Exposed as `api.items.create / update / remove` with matching `items:*` IPC
handlers in `electron/main.ts` and `preload.ts`.

### Rendering and interaction (renderer)

- New `ItemLayer` inside `BoardCanvas` next to `ArtifactLayer`, in world
  coordinates. Arrows draw in one SVG beneath everything; stickies and shapes are
  plain DOM/SVG above arrows. Artifacts and items share one z-order (raise on select),
  so a sticky can sit over or under a card. **The order is saved** (my call): `Board`
  gains `order?: string[]` (artifact and item ids, bottom to top; ids missing from it
  go on top in list order). Raising writes it through the store, debounced. Today's
  in-memory `zOrder` in `ArtifactLayer` is replaced by this.
- **Selection** becomes shared: the `selection` state in `BoardView` holds artifact
  and item ids together. Shift-click adds. Delete removes the whole selection
  (artifacts to trash as today, items via `removeItems`). Group drag moves everything
  selected, artifacts and items together, reusing `moveFrames`.
- **Stickies**: square-ish (default 200×200, min 120×80), coloured fill, no chrome.
  Double-click (or placing a new one) edits text in place; the text auto-shrinks a
  step or two before overflowing. A small floating bar above a selected sticky or
  shape offers colour swatches and, for shapes, the shape type. Done items render at
  ~45% opacity with a check badge; clicking the badge un-dones it.
- **Shapes**: drawn with the diagram `ShapeDef` paths at the item's w×h; text
  centred inside, editable on double-click. Resize from the corner like cards
  (`resizeFrame`, with smaller minimums for items).
- **Arrows**: straight lines with an arrowhead, attached to the nearest side midpoint
  of each end's box (same rule the diagram geometry uses). They recompute live while
  either end is dragged. Selecting an arrow shows its two end handles; dragging an
  end reattaches it. Optional short label at the midpoint.
- Creation and edits are saved optimistically (update local board, then call the
  API; on error, report via `onError` as artifacts do). Text saves on blur/Enter-less
  idle (debounced), not every keystroke.

### The AI side

**Reading (always in view).** The per-turn `[Board …]` note (`prompt.ts` `boardNote`)
gains the open items, compactly:

```
[Items: sticky s1 (yellow, you, near "Tip calculator"): "make the totals bigger"
        shape b2 (rect, ai, at 1200,400): "Login"
        arrow a3: s1 → artifact "Tip calculator"
 3 done items hidden]
```

- "Near" = the artifact (or item) whose box is closest within ~150 world px, or one
  an arrow points to; otherwise a position. Done items are counted, not listed.
- If there are many items, list the 40 most recently updated and say how many more;
  `list_items` returns all.

**System prompt** (`SYSTEM_PROMPT`) gains a short section: stickies and shapes are
the user's direction; act on open ones that clearly ask for something when
relevant to the turn, then call `mark_item_done` with a short resolution; don't
move or delete the user's items unless asked; you may add stickies to ask a
question or leave a suggestion, and shapes/arrows to sketch a layout or flow before
building. Keep it tight: the prompt is cached, so no per-board content in it.

**Tools** (`canvasTools.ts` / `agentTools.ts`, added to `CANVAS_TOOL_NAMES`):

- `list_items` — all items with ids, type, text, colour, author, done, frames, arrow ends.
- `add_sticky { text, color?, near?: id, x?, y? }` — placed beside `near` (to the
  right, avoiding overlap) or at x,y, else near the viewport-agnostic board centre.
- `add_shape { shape, text?, color?, near?, x?, y?, w?, h? }`
- `add_arrow { from: id | {x,y}, to: id | {x,y}, text? }`
- `update_item { id, text?, color?, x?, y?, w?, h? }`
- `mark_item_done { id, resolution }` (and the user can un-done it)
- `delete_items { ids }` — prompt says only for the AI's own items or when asked.

Each tool emits a new agent event `{ type: 'items'; items: BoardItem[]; removed?: string[] }`
so the renderer mirrors AI changes live (same pattern as the `artifact` event), and
an activity chip in the rail ("Added a sticky", "Marked 2 stickies done").
`ActivityItem` gains an `itemId` alternative to `artifactId`; clicking the chip
reveals the item.

### Plan step undo covers items

Undoing a plan step (`runner.ts` `undoStep`) puts back items as well as artifacts.

- `StepRun` gains `itemChanges?: { id: string; before: BoardItem | null }[]`: for
  each item the AI's tools touched during the step, its state *before the step's
  first change* (`null` = the step created it). Later changes in the same step
  don't overwrite `before`. Recorded by the item tools while a plan step is running,
  the same way artifact `changes` are recorded today.
- On undo, items are processed after artifacts. `before: null` → remove the item
  (and free the ends of arrows attached to it). Otherwise → write `before` back
  (text, colour, frame, done, resolution), recreating it if it was deleted. If the
  user has since deleted an item the step created, skip it, like the existing
  `if (!live.has(...)) continue`.
- Emits the same `items` agent event so the board updates at once. Update
  `shared/plan.ts` reading/merging and the plan tests to match.

## Constraints

- Electron + React + Tailwind as today; no new canvas library.
- Must not regress existing interactions: card drag/resize, wheel/pinch zoom,
  drag-empty-canvas and shift+wheel pan, notes pick mode, and the HTML sandbox iframes (items must not
  sit inside or capture events from iframes; they're siblings in the world layer).
- Tests: the repo has vitest tests for pure helpers (`shared/*`, `src/lib/*`);
  new pure logic (arrow attachment points, "near" calculation, item validation,
  board-note formatting) gets the same treatment. Run vitest with `--maxWorkers=2`.

## Left to the builder

- Exact sticky palette values (keep them muted to sit on the dark board, with dark
  text; the five names are fixed).
- Toolbar icons (lucide, matching current usage) and exact spacing.
- Whether Insert/Note/zoom stay duplicated in their old spots during transition
  (they should not after this ships).
- Text auto-shrink steps and the debounce interval.
- Order of work; a sensible split is: data + store + IPC → toolbar + tools state →
  stickies → shapes → arrows → AI read → AI tools.
