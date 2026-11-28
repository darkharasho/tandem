# Bottom toolbar, stickies and shapes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A FigJam-style bottom toolbar plus stickies, shapes and arrows on the board, which the AI reads as direction every turn and can add, edit and mark done itself.

**Architecture:** Items are a new `items` list (plus a shared stacking `order`) in each board's `board.json`, validated and written by `WorkspaceStore` like notes. The renderer draws them in a new item layer inside the existing `BoardCanvas` world, sharing selection, drag and z-order with artifacts. The agent sees them through `boardNote` and acts on them through new `CanvasTools` methods. Plan steps snapshot items before/after, like artifact versions, so step undo restores them.

**Tech Stack:** Electron, React 18, TypeScript, Tailwind, lucide-react, zod, `@anthropic-ai/claude-agent-sdk`, vitest.

**Spec:** `docs/superpowers/specs/2026-11-28-board-toolbar-stickies-shapes-design.md`

## Global Constraints

- Run tests with `npm test` (it already passes `--maxWorkers=2`); never run vitest without `--maxWorkers=2`.
- Typecheck with `npm run typecheck`; it must pass at the end of every task.
- `SCHEMA_VERSION` stays 1; `items` and `order` are additive, missing → `[]` / `undefined`.
- Item colours exactly: `'yellow' | 'pink' | 'green' | 'blue' | 'purple'`. Shape types exactly: `'rect' | 'ellipse' | 'diamond'`.
- Caps: item text ≤ 2,000 chars; ≤ 500 items per board; AI board note lists at most 40 open items.
- "Near" radius: 150 world px.
- Shortcuts: V select, H hand (and hold Space), S sticky, R shape, A arrow, N note (existing). Ignored while typing in INPUT/TEXTAREA/contentEditable.
- No new canvas or drawing library.
- Must not regress: card drag/resize, wheel/pinch zoom, drag-empty-canvas and shift+wheel pan, notes pick mode, HTML sandbox iframes.
- The AI must not move or delete the user's items unless asked (prompt rule); done items are never sent as direction.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never put the user's real name in commits.

## Review Focus

1. **Deleting something an arrow is attached to** (an artifact, sticky or shape, by the user or the AI): the arrow stays and its end becomes a free point at the last attached spot; nothing crashes when drawing it. Tests in Task 2 (store) and Task 1 (`resolveEnd` with a missing id).
2. **Old boards with no `items`/`order`** open fine and save without losing artifacts or notes. Test in Task 2.
3. **Typing a shortcut letter inside a sticky** (e.g. "S", "R", Space, Delete/Backspace) types the letter and doesn't switch tool, pan, or delete the selection. Test in Task 4 (`toolForKey` returns null when editing) plus manual check in Task 6.
4. **AI tool given a bad id or a deleted item** (`update_item`, `mark_item_done`, `add_arrow` to a missing id) returns a ToolError the model can fix, not a crash. Tests in Task 10.
5. **Undoing a step after the user deleted an item the step created, or edited one the step edited**: deleted-since items are skipped; edited ones are restored to the pre-step state. Test in Task 11.

---

## File map

- Create `shared/items.ts`: pure item helpers (geometry, near, describe, diff). Used by main and renderer.
- Modify `shared/types.ts`: item types, `Board.items/order`, `ItemPatch`, `NewItem`, agent event, `ActivityItem.itemId`, `StepRun.itemChanges`, `TandemApi.items/boards.saveOrder`.
- Modify `electron/services/workspaceStore.ts`: item CRUD, order, arrow-end freeing on artifact removal.
- Modify `electron/main.ts`, `electron/preload.ts`: IPC.
- Create `src/lib/toolStore.ts`: active tool + shape choice (tiny store, same style as `notesStore.ts`).
- Create `src/components/Toolbar.tsx`: the bottom bar.
- Create `src/components/items/ItemLayer.tsx`, `StickyView.tsx`, `ShapeView.tsx`, `ArrowLayer.tsx`, `ItemFormatBar.tsx`.
- Modify `src/components/BoardView.tsx`, `src/components/BoardCanvas.tsx`, `src/components/InsertMenu.tsx`, `src/lib/frames.ts`, `src/components/ConversationRail.tsx`.
- Modify `electron/services/agent/canvasTools.ts`, `agentTools.ts`, `prompt.ts`, `runner.ts`; `shared/plan.ts`.
- Tests: create `tests/items.test.ts`, `tests/toolStore.test.ts`, `tests/prompt.test.ts`; extend `tests/workspaceStore.test.ts`, `tests/frames.test.ts`, `tests/canvasTools.test.ts`, `tests/runner.test.ts`, `tests/plan.test.ts`.

---

### Task 1: Item types and pure helpers

**Files:**
- Modify: `shared/types.ts`
- Create: `shared/items.ts`
- Test: `tests/items.test.ts`

**Interfaces:**
- Produces (types, in `shared/types.ts`, exactly as in the spec's Data model section): `ItemColor`, `ShapeType`, `ItemAuthor`, `StickyItem`, `ShapeItem`, `ArrowEnd`, `ArrowItem`, `BoardItem`; `Board.items: BoardItem[]`, `Board.order?: string[]`; plus
  ```ts
  export type NewItem =
    | { type: 'sticky'; text?: string; color?: ItemColor; frame: Frame }
    | { type: 'shape'; shape: ShapeType; text?: string; color?: ItemColor; frame: Frame }
    | { type: 'arrow'; from: ArrowEnd; to: ArrowEnd; text?: string };
  export interface ItemPatch { text?: string; color?: ItemColor; shape?: ShapeType; frame?: Frame; from?: ArrowEnd; to?: ArrowEnd; done?: boolean; resolution?: string }
  export const ITEM_COLORS: readonly ItemColor[]; export const SHAPE_TYPES: readonly ShapeType[];
  ```
- Produces (in `shared/items.ts`):
  - `isFramed(i: BoardItem): i is StickyItem | ShapeItem`
  - `boxOf(id: string, artifacts: (Frame & { id: string })[], items: BoardItem[]): Frame | undefined` — frame of an artifact or framed item.
  - `resolveEnd(end: ArrowEnd, lookup: (id: string) => Frame | undefined): { x: number; y: number; box?: Frame; missing?: true }` — attached end → its box centre plus `box`; free end → the point; missing id → `{ x: 0, y: 0, missing: true }`.
  - `arrowPoints(from: { x; y; box? }, to: { x; y; box? }): { a: Pt; b: Pt }` — each boxed end snaps to the side midpoint of its box facing the other end.
  - `nearestTo(f: Frame, candidates: { id: string; frame: Frame }[], radius = 150): string | undefined` — closest by edge-to-edge gap, within radius.
  - `describeItem(i: BoardItem, ctx: { label(id: string): string | undefined; near?: string }): string` — one line for the AI (format in Task 9).
  - `diffItems(before: BoardItem[], after: BoardItem[]): { id: string; before: BoardItem | null }[]` — every id added, removed or changed (by JSON equality ignoring `updatedAt`).
  - `mergeItemChanges(prev: ItemChange[] | undefined, next: ItemChange[]): ItemChange[]` — earliest `before` per id wins. `ItemChange = { id: string; before: BoardItem | null }` (exported from `shared/types.ts`).

- [ ] **Step 1: Write failing tests** in `tests/items.test.ts`:
  - `arrowPoints` between `{x:0,y:0,w:100,h:100}` and `{x:300,y:0,w:100,h:100}` → `a = {x:100,y:50}`, `b = {x:300,y:50}`; vertical pair `{0,0,100,100}` / `{0,300,100,100}` → `a={50,100}`, `b={50,300}`; a free end `{x:500,y:50}` with no box is used as-is.
  - `resolveEnd({ id: 'gone' }, () => undefined)` → `{ x: 0, y: 0, missing: true }`; `resolveEnd({ x: 5, y: 6 }, …)` → `{ x: 5, y: 6 }`.
  - `nearestTo` picks the closer of two candidates, returns `undefined` when the gap is 151, and treats overlap as gap 0.
  - `diffItems`: added → `before: null`; removed → `before: <old>`; text changed → `before: <old>`; only `updatedAt` changed → not listed.
  - `mergeItemChanges([{id:'a',before:null}], [{id:'a',before:X},{id:'b',before:Y}])` → `[{id:'a',before:null},{id:'b',before:Y}]`.
- [ ] **Step 2: Run** `npx vitest run tests/items.test.ts --maxWorkers=2` — expect FAIL (module not found).
- [ ] **Step 3: Implement** the types and `shared/items.ts`. Callers skip drawing arrows with a missing end (the store frees ends, so this only covers a render race). `arrowPoints` picks horizontal sides when `|dx| ≥ |dy|` between centres, else vertical.
- [ ] **Step 4: Run** the test file — expect PASS; `npm run typecheck` — PASS (add `items: []` wherever a `Board` literal is built, e.g. `newBoard` in the store, test fixtures).
- [ ] **Step 5: Commit** `feat: board item types and geometry helpers`.

---

### Task 2: Store, IPC and preload

**Files:**
- Modify: `electron/services/workspaceStore.ts`, `electron/main.ts`, `electron/preload.ts`, `shared/types.ts` (`TandemApi`)
- Test: `tests/workspaceStore.test.ts` (new `describe('board items')`)

**Interfaces:**
- Consumes: Task 1 types.
- Produces (store):
  - `createItem(ws, board, input: NewItem, by: ItemAuthor = 'you'): Promise<BoardItem>`
  - `updateItems(ws, board, patches: Record<string, ItemPatch>): Promise<BoardItem[]>` (returns updated items; unknown id → `StoreError('not_found')`)
  - `removeItems(ws, board, ids: string[]): Promise<{ removed: string[]; updated: BoardItem[] }>` (`updated` = arrows whose ends were freed)
  - `putItems(ws, board, items: BoardItem[]): Promise<void>` — upsert whole items verbatim (validated), for undo restore.
  - `saveOrder(ws, board, order: string[]): Promise<void>`
  - `removeArtifacts` additionally frees arrow ends attached to removed artifacts.
- Produces (`TandemApi`): `items: { create(ws, board, input: NewItem): Promise<BoardItem>; update(ws, board, patches: Record<string, ItemPatch>): Promise<BoardItem[]>; remove(ws, board, ids: string[]): Promise<{ removed: string[]; updated: BoardItem[] }> }`, and `boards.saveOrder(ws, board, order: string[]): Promise<void>`. IPC channels `items:create`, `items:update`, `items:remove`, `boards:saveOrder`.

- [ ] **Step 1: Write failing tests**:
  - `getBoard` on a `board.json` written without `items`/`order` returns `items: []`, keeps artifacts and notes.
  - `createItem` sticky defaults: `color: 'yellow'`, `text: ''`, `by: 'you'`, id prefixed `item`, frame cleaned; text of 2,001 chars → `StoreError('invalid_input')`; the 501st item → `invalid_input`; unknown colour/shape → `invalid_input`.
  - `createItem` arrow with `from: { id: <missing> }` → `invalid_input`; with a real sticky id and a free point → stored.
  - `updateItems` patches text and frame of two items at once; `done: false` clears `resolution`.
  - `removeItems([stickyId])` where an arrow points to it → arrow's `to` becomes `{ x, y }` = centre-side point it was drawn at (use `arrowPoints` end), arrow kept, returned in `updated`.
  - `removeArtifacts([cardId])` frees arrow ends attached to the card the same way.
  - `saveOrder` keeps only ids that exist.
- [ ] **Step 2: Run** `npx vitest run tests/workspaceStore.test.ts --maxWorkers=2` — FAIL.
- [ ] **Step 3: Implement** the store methods inside `withLock` + `writeBoard`, mirroring `createNote`/`updateNote`. Constants `MAX_ITEMS = 500`, `MAX_ITEM_TEXT = 2000`. Validation helper `cleanItemInput` lives in the store file next to `cleanAnchor`. Then the four `handle(...)` lines in `main.ts` and the matching `call(...)` lines in `preload.ts`.
- [ ] **Step 4: Run** tests — PASS; `npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat: store and IPC for board items`.

---

### Task 3: Shared stacking order and selection helpers

**Files:**
- Modify: `src/lib/frames.ts`
- Test: `tests/frames.test.ts`

**Interfaces:**
- Produces:
  - `raiseOrder(order: string[], allIds: string[], raised: string[]): string[]` — ids missing from `order` are appended in `allIds` order, then `raised` move to the top keeping their relative order; ids not in `allIds` dropped.
  - `zIndexOf(order: string[], id: string): number` — 1-based; unknown → `order.length + 1`.
  - `ITEM_MIN = { w: 60, h: 40 }`; `resizeFrame(f, edge, dx, dy, min = { w: MIN_W, h: MIN_H })` (new optional param, default unchanged).

- [ ] **Step 1: Write failing tests** for `raiseOrder` (append missing, raise two, drop unknown, no-op returns equal array) and `resizeFrame` with `ITEM_MIN`.
- [ ] **Step 2: Run** `npx vitest run tests/frames.test.ts --maxWorkers=2` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat: shared z-order helpers`.

---

### Task 4: Tool state and bottom toolbar

**Files:**
- Create: `src/lib/toolStore.ts`, `src/components/Toolbar.tsx`
- Modify: `src/components/BoardView.tsx` (overlay), `src/components/BoardCanvas.tsx` (move zoom controls out, Space/Hand panning), `src/components/InsertMenu.tsx` (open upward: `bottom-full mb-1.5` instead of `mt-1.5`)
- Test: `tests/toolStore.test.ts`

**Interfaces:**
- Produces:
  - `type Tool = 'select' | 'hand' | 'sticky' | 'shape' | 'arrow'`
  - `tools` store: `get(): { tool: Tool; shape: ShapeType; spaceHeld: boolean }`, `set(tool: Tool)`, `setShape(s: ShapeType)`, `setSpace(held: boolean)`, `useTool<T>(sel)` hook — same subscribe pattern as `notesStore.ts`.
  - `toolForKey(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }, editing: boolean): Tool | null` — `v/h/s/r/a` (case-insensitive) → tool; any modifier or `editing` → `null`.
  - `isPanning(state): boolean` = `tool === 'hand' || spaceHeld`.
  - `CanvasControls` gains `zoom(): number`, `zoomBy(factor: number)`, `resetZoom()` so the toolbar can drive zoom; `BoardCanvas` accepts `panAnywhere: boolean` (when true, pointerdown anywhere — including over cards — starts a pan; cards get `pointer-events: none` via an `inert`-style flag while true).
  - `<Toolbar controls placingNote onToggleNote onInsert disabledNote />`.

- [ ] **Step 1: Write failing tests** for `toolForKey` (each letter; `S` with ctrl → null; editing → null; `n` → null since N stays in BoardView) and store transitions (`set('sticky')` then `set('select')`; `setSpace(true)` makes `isPanning` true while tool is `select`).
- [ ] **Step 2: Run** `npx vitest run tests/toolStore.test.ts --maxWorkers=2` — FAIL.
- [ ] **Step 3: Implement** the store, then `Toolbar.tsx`: centred `absolute bottom-4 left-1/2 -translate-x-1/2 z-30`, same chrome classes as the current Insert button group; groups and order exactly as the spec's toolbar line; active tool `border-accent bg-accent-dim`; shape button has a ▾ popover with the three shapes; tooltips show the shortcut. Remove the top-left Insert/Note group and the old zoom corner. Key handling: add V/H/S/R/A to BoardView's keydown via `toolForKey`; Space keydown/keyup (not repeat, not editing) → `setSpace`; Escape, after the existing chain, sets tool back to `select`. Cursor: `grab`/`grabbing` when panning, `crosshair` for sticky/shape/arrow.
- [ ] **Step 4: Run** tests — PASS; typecheck — PASS. Run `npm run dev`, confirm: bar shows, zoom buttons work, Insert opens upward, N/Note still pins notes, holding Space and dragging over a card pans instead of moving it.
- [ ] **Step 5: Commit** `feat: bottom toolbar with tool modes`.

---

### Task 5: Shared selection, drag and saved z-order for artifacts and items

**Files:**
- Modify: `src/components/BoardView.tsx` (`ArtifactLayer` → `BoardLayer`)
- Create: `src/components/items/ItemLayer.tsx` (renders framed items with a placeholder box for now; real views in Tasks 6–7)

**Interfaces:**
- Consumes: Task 2 API, Task 3 `raiseOrder`/`zIndexOf`.
- Produces:
  - `selection: string[]` holds artifact and item ids. `gesture(e, ids, update)` builds `start` frames from artifacts **and** framed items; `commitFrames(frames)` splits by id: artifacts → `api.artifacts.setFrames`, items → `api.items.update` with `{ frame }` patches.
  - `BoardView` handles agent event `{ type: 'items'; items: BoardItem[]; removed?: string[] }` (add to `AgentEvent` in `shared/types.ts`) by upserting/removing in `board.items`.
  - Delete/Backspace removes artifact ids via existing `remove` and item ids via `api.items.remove`, applying returned `updated` arrows.
  - Z-order: replace `zOrder` state with `board.order`; `raise` computes `raiseOrder(...)`, updates the board, and calls `api.boards.saveOrder` debounced 400 ms.
  - `ItemLayer` props: `{ items: BoardItem[]; frames: Record<string, Frame> (live overrides); selection: string[]; z: (id) => number; onPointerDown(e, id): void; onResizePointerDown(e, id, edge): void; onChange(id, patch: ItemPatch): void }`.

- [ ] **Step 1:** Implement the refactor. No new pure logic beyond Task 3, so no new unit test; existing tests must stay green.
- [ ] **Step 2: Run** `npm test` and `npm run typecheck` — PASS.
- [ ] **Step 3: Manual check** in `npm run dev`: create an item via devtools (`await window.tandem.items.create(ws, board, { type: 'sticky', frame: {x:0,y:0,w:200,h:200} })` then reload); shift-click it with a card, drag both together; reload — positions and stacking persist.
- [ ] **Step 4: Commit** `feat: shared selection, drag and z-order for items`.

---

### Task 6: Stickies

**Files:**
- Create: `src/components/items/StickyView.tsx`, `src/components/items/ItemFormatBar.tsx`
- Modify: `src/components/items/ItemLayer.tsx`, `src/components/BoardView.tsx` (placement on canvas click)

**Interfaces:**
- Consumes: Task 4 `tools`, Task 5 `ItemLayer` props.
- Produces:
  - `STICKY_FILL: Record<ItemColor, string>` (in `StickyView.tsx`) — muted fills with dark text (builder picks values).
  - `<ItemFormatBar item onChange />` — colour swatches for stickies/shapes and, for shapes, the shape picker; shown above a single selected framed item.
  - Placement: with tool `sticky`, pointerdown on empty canvas creates a sticky (default 200×200, centred on the click in world coords via `screenToWorld`), selects it, opens it for editing, sets tool back to `select`.

- [ ] **Step 1: Implement** `StickyView`: coloured box, no chrome, slight shadow, resize handle at bottom-right (min `ITEM_MIN`, use `resizeFrame(..., ITEM_MIN)`). Double-click → `contentEditable` plain text (paste as plain text). Text saves via `onChange(id, { text })` debounced 500 ms and on blur. While editing, key events stop propagation so board shortcuts don't fire. Font steps down (e.g. 18 → 15 → 13 px) when content overflows. Done items render at 45% opacity with a check badge; clicking the badge sends `{ done: false }`. Selected: accent outline.
- [ ] **Step 2: Run** `npm test`, `npm run typecheck` — PASS.
- [ ] **Step 3: Manual check:** press S, click canvas, type "S R a b Space" — all appear as text, no tool change or pan; Esc ends editing; Delete while not editing removes it; change colour from the format bar; reload — text and colour persist.
- [ ] **Step 4: Commit** `feat: sticky notes`.

---

### Task 7: Shapes

**Files:**
- Create: `src/components/items/ShapeView.tsx`
- Modify: `src/components/items/ItemLayer.tsx`, `src/components/BoardView.tsx` (shape placement)

**Interfaces:**
- Consumes: `shapeOf` from `src/diagram/shapes.ts`; map `rect → 'card'`, `ellipse → 'circle'`, `diamond → 'diamond'`. If the `circle` path isn't elliptical when `w ≠ h`, draw an SVG `<ellipse>` instead.
- Produces: placement with tool `shape`: click → shape of `tools.get().shape` at 160×100 centred on the click; drag → shape spanning the dragged box (min `ITEM_MIN`); then tool back to `select`.

- [ ] **Step 1: Implement** `ShapeView`: SVG sized to the frame, path translated by `(w/2, h/2)` (diagram shapes are centred on 0,0), fill from the item colour, centred editable text (same editing rules as stickies, extract a shared `useItemText` hook into `ItemLayer.tsx` or its own file if both views need it).
- [ ] **Step 2: Run** `npm test`, `npm run typecheck` — PASS.
- [ ] **Step 3: Manual check:** each shape type by click and by drag; switch type from the format bar; resize; text inside.
- [ ] **Step 4: Commit** `feat: shapes`.

---

### Task 8: Arrows

**Files:**
- Create: `src/components/items/ArrowLayer.tsx`
- Modify: `src/components/BoardView.tsx` (arrow tool gesture), `src/components/items/ItemLayer.tsx`

**Interfaces:**
- Consumes: Task 1 `resolveEnd`, `arrowPoints`, `boxOf`; Task 5 live frames (so arrows follow during drags).
- Produces:
  - `<ArrowLayer arrows lookup selection onSelect onEndPointerDown />` — one SVG in world coords, beneath artifacts and items (z 0); each arrow a line plus arrowhead marker, a wider transparent hit path for clicking, optional label at the midpoint.
  - `hitTarget(world: Pt): string | undefined` in `BoardView` — topmost artifact or framed item containing the point (by `order`).
  - Arrow tool: pointerdown → start end = `hitTarget` id or free point; pointermove draws a preview; pointerup → end = `hitTarget` or free point; zero-length (< 8 world px) cancels; creates via `api.items.create({ type: 'arrow', from, to })`; tool back to `select`.
  - Selected arrow shows two end handles; dragging one reattaches on release (`api.items.update(id, { from | to })`). Double-click arrow → edit label.

- [ ] **Step 1: Implement.**
- [ ] **Step 2: Run** `npm test`, `npm run typecheck` — PASS.
- [ ] **Step 3: Manual check:** arrow sticky → card; drag the card — arrow follows; delete the sticky — arrow keeps a loose end where it was; reattach that end to a shape.
- [ ] **Step 4: Commit** `feat: arrows between board items and cards`.

---

### Task 9: AI reads items every turn

**Files:**
- Modify: `electron/services/agent/prompt.ts`, `electron/services/agent/runner.ts:175`, `shared/items.ts` (`describeItem` format)
- Test: `tests/prompt.test.ts`, `tests/items.test.ts`

**Interfaces:**
- Consumes: Task 1 helpers.
- Produces:
  - `itemsBlock(items: BoardItem[], artifacts: { id: string; title: string; x; y; w; h }[], max = 40): string` in `prompt.ts` — `''` when no items; otherwise exactly:
    ```
    [Items:
    sticky s1 (yellow, you, near "Tip calculator"): "make the totals bigger"
    shape b2 (rect, ai, at 1200,400): "Login"
    arrow a3: s1 → artifact "Tip calculator"
    3 done items hidden]
    ```
    Open items newest-updated first, at most `max`; if more, a line `N more; list_items shows all`. Done items only counted (line omitted when 0). "near" = an arrow target first, else `nearestTo` within 150; artifacts labelled `"<title>"`, items by id. Text clipped to 200 chars, newlines → spaces. Arrow ends: id label, or `x,y` for free points.
  - Runner prompt becomes `${prefix}${boardNote(...)}\n${itemsBlock(b.items, b.artifacts)}\n\n${notes}...` (no extra blank line when empty).
  - `SYSTEM_PROMPT` gains a section (keep under ~120 words, no per-board content): stickies, shapes and arrows are the user's direction; when a message comes with `[Items: …]`, act on open ones that ask for something relevant, then `mark_item_done` with a short resolution; don't move, restyle or delete the user's items unless asked; you may add stickies to ask a question or leave a suggestion, and shapes/arrows to sketch a layout or flow before building; arrows say what a sticky is about.

- [ ] **Step 1: Write failing tests** in `tests/prompt.test.ts` for `itemsBlock`: exact output above for a fixture; empty → `''`; 45 open → 40 lines + `5 more; list_items shows all`; done-only board → just `[Items:\n2 done items hidden]`; a 300-char multi-line sticky is clipped and single-line.
- [ ] **Step 2: Run** `npx vitest run tests/prompt.test.ts --maxWorkers=2` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; also `tests/runner.test.ts` still PASS; typecheck PASS.
- [ ] **Step 5: Commit** `feat: AI sees board items each turn`.

---

### Task 10: AI item tools and activity chips

**Files:**
- Modify: `electron/services/agent/canvasTools.ts`, `electron/services/agent/agentTools.ts`, `electron/services/agent/runner.ts` (wire `items` event), `shared/types.ts` (`ActivityItem`), `src/components/ConversationRail.tsx`, `src/components/BoardView.tsx` (reveal items)
- Test: `tests/canvasTools.test.ts`

**Interfaces:**
- Consumes: Task 2 store methods, Task 1 helpers.
- Produces:
  - `CanvasEvents.items(items: BoardItem[], removed?: string[]): void` → runner emits `{ type: 'items', items, removed }`.
  - `ActivityItem` becomes `{ kind: 'created' | 'updated' | 'renamed' | 'deleted' | 'done'; artifactId?: string; itemId?: string; title: string }` (exactly one id set). `title` for items: `Sticky "first 30 chars…"`, `Shape "…"`, `Arrow`.
  - `CanvasTools` methods (all create with `by: 'ai'`; return a short text the model reads, e.g. `Created sticky item_ab12 at 640,80`):
    - `listItems(): Promise<string>` — every item, one `describeItem` line, including done ones with their resolution.
    - `addSticky(a: { text: string; color?: ItemColor; near?: string; x?: number; y?: number })`
    - `addShape(a: { shape: ShapeType; text?: string; color?: ItemColor; near?: string; x?: number; y?: number; w?: number; h?: number })`
    - `addArrow(a: { from: string | { x: number; y: number }; to: string | { x: number; y: number }; text?: string })`
    - `updateItem(a: { id: string; text?: string; color?: ItemColor; x?: number; y?: number; w?: number; h?: number })`
    - `markItemDone(id: string, resolution: string)`
    - `deleteItems(ids: string[])`
    - Placement `placeNear(target: Frame, size, existing: Frame[]): Frame` — right of target with a 24 px gap, stepping down by `size.h + 24` until it overlaps nothing; no `near` and no x,y → `placeNext` (existing helper).
    - Unknown id (item, `near`, or arrow end) → `ToolError` naming the id and suggesting `list_items`.
  - `agentTools.ts` tools and `NAMES` additions: `list_items`, `add_sticky`, `add_shape`, `add_arrow`, `update_item`, `mark_item_done`, `delete_items`, with zod schemas from the signatures above (`z.enum(ITEM_COLORS)`, `z.enum(SHAPE_TYPES)`, arrow end `z.union([z.string(), z.object({ x: z.number(), y: z.number() })])`). Descriptions: `delete_items` "Only your own items, or when the user asks."; `mark_item_done` "Mark a sticky or shape handled once you've acted on it. The resolution is shown on it; keep it to a short phrase."
  - Rail: chips with `itemId` call a new `revealItem(itemId)` (exported from `BoardView.tsx`, same event pattern as `revealArtifact`, selects the item and `controls.reveal(frame)`; arrows reveal the bounding box of their ends).

- [ ] **Step 1: Write failing tests** in `tests/canvasTools.test.ts`:
  - `addSticky({ text: 'Q?', near: cardId })` → item `by: 'ai'`, placed at `card.x + card.w + 24`, same `y`; event `items` fired; activity `created:Sticky "Q?"`.
  - second `addSticky` near the same card stacks below the first, not overlapping.
  - `addArrow({ from: stickyId, to: { x: 10, y: 20 } })` stored with those ends; `addArrow({ from: 'nope', to: cardId })` → `ToolError` mentioning `list_items`.
  - `updateItem({ id: 'nope' })` and `markItemDone('nope', 'x')` → `ToolError`.
  - `markItemDone(id, 'Made totals bigger')` → `done: true`, `resolution` set, activity kind `done`.
  - `listItems()` includes done items with `[done: Made totals bigger]`.
  - `deleteItems([id])` emits `items` with `removed: [id]`.
- [ ] **Step 2: Run** `npx vitest run tests/canvasTools.test.ts --maxWorkers=2` — FAIL.
- [ ] **Step 3: Implement** methods, MCP tools, runner wiring, rail chips, `revealItem`.
- [ ] **Step 4: Run** `npm test`, `npm run typecheck` — PASS.
- [ ] **Step 5: Manual check:** in `npm run dev`, put a sticky "make the title gold" beside a card, send "go" — the AI edits the card, the sticky turns done; ask "sketch the login flow first" — shapes and arrows appear and chips reveal them.
- [ ] **Step 6: Commit** `feat: AI can add, edit and resolve board items`.

---

### Task 11: Plan step undo covers items

**Files:**
- Modify: `shared/types.ts` (`StepRun.itemChanges?: ItemChange[]`), `shared/plan.ts` (`cleanRun` keeps valid `itemChanges`), `electron/services/agent/runner.ts` (snapshot + undo)
- Test: `tests/plan.test.ts`, `tests/runner.test.ts`

**Interfaces:**
- Consumes: Task 1 `diffItems`, `mergeItemChanges`; Task 2 `removeItems`, `putItems`.
- Produces: recording is by snapshot, matching how artifact `changes` are computed today (not per-tool as the spec suggests — same outcome, fits the existing code): before the step's turn take `beforeItems = board.items`; after it, `itemChanges = diffItems(beforeItems, after.items)`, merged into the step with `mergeItemChanges`. Undo, after the artifact loop: for each change, `before === null` → `removeItems([id])` if it still exists (skip otherwise); else `putItems([before])` (recreates it if deleted). Emit `items` with the results.

- [ ] **Step 1: Write failing tests:**
  - `tests/plan.test.ts`: `cleanRun` keeps `itemChanges` with `before: null` or an object, drops malformed entries.
  - `tests/runner.test.ts` (in `describe('plans')`, using the existing `fake` script style): step 1 script creates a sticky via `store.createItem(..., 'ai')` and marks an existing user sticky done via `store.updateItems`; after the run `run.steps.s1.itemChanges` has both (`before: null` for the new one, the undone user sticky for the other). `undoStep(s1)` removes the new sticky and restores the user sticky to `done` undefined. Second case: user deletes the AI's sticky before undo → undo doesn't throw and doesn't recreate it.
- [ ] **Step 2: Run** `npx vitest run tests/plan.test.ts tests/runner.test.ts --maxWorkers=2` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`, `npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat: undoing a plan step restores board items`.

---

### Task 12: Final check

- [ ] **Step 1:** `npm test` and `npm run build` — both PASS.
- [ ] **Step 2:** Manual pass in `npm run dev` over the Review Focus list and Global Constraints regressions (card drag/resize, wheel/pinch zoom, pan, notes pick mode, an HTML artifact still interactive with the toolbar present).
- [ ] **Step 3:** Commit any fixes.
