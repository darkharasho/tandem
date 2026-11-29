# The AI Works on the Board: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the AI a visible collaborator on the board: live draft cards while it writes, an AI cursor with a step label and speech bubble, a view that follows it without hijacking, reply links that point at board things, and the user's selection sent as context.

**Architecture:** Main turns the SDK's streaming tool input into `draft` events and adds a target to `progress` events (`electron/services/agent/drafts.ts`, `progress.ts`). `CanvasTools` reserves the frame a draft shows so the real card lands in the same spot. The renderer keeps drafts, cursor, bubble and follow state in memory (pure reducers in `src/lib/presence.ts`, a `usePresence` hook) and draws them in BoardView's world layer. The rail renders `tandem:<id>` links as chips and sends the board selection with each message.

**Tech Stack:** Electron, React 18, TypeScript, Tailwind, `@anthropic-ai/claude-agent-sdk`, react-markdown, Vitest (node environment; no DOM tests).

**Spec:** `docs/superpowers/specs/2026-11-29-ai-on-the-board-design.md`

## Global Constraints

- Run tests with `npm test` (already `vitest run --maxWorkers=2`); never raise the worker count.
- Typecheck with `npm run typecheck`.
- **No commits** unless the user asks. Leave changes in the working tree; each task ends with a test run, not a commit.
- Drafts, cursor, bubble and follow state are never saved to disk or to the conversation.
- Draft HTML previews use an iframe with `sandbox=""` (no scripts, opaque origin) and `srcdoc`, refreshed at most once per second.
- Draft `delta` events are throttled to at most one per 250 ms per draft (reuse `PROGRESS_MS`).
- A draft's position, once settled, never changes; only its height grows.
- A plan run is one presence session: it begins at the first `start` or `busy: true` and ends at `busy: false`, or at `done` when the board isn't busy.
- Board events from another workspace or board are ignored, as today.

## Review Focus

1. **The turn stops or errors mid-artifact.** No draft may stay on the board. Every open draft gets `cancel` when the turn ends, however it ends. *(Test in Task 3.)*
2. **A tool call fails validation** (e.g. an invalid diagram). That draft gets `cancel`, the reservation is released, and the next card isn't pushed right by a ghost frame. *(Tests in Tasks 2 and 3.)*
3. **Two `create_artifact` calls in one assistant message.** Each draft gets its own non-overlapping frame, and each real card lands on its own draft's frame. *(Test in Task 2.)*
4. **Escapes in streamed source** (`\"`, `\n`, `é`, a chunk ending mid-escape). The partial source never shows a stray backslash or broken character, and decoding the whole stream equals `JSON.parse`. *(Test in Task 1.)*
5. **The user pans during a plan run.** Following stays off for the rest of the run, including later steps. *(Test in Task 5.)*

---

### Task 1: Shared types and streaming source extraction

**Files:**
- Modify: `shared/types.ts` (the `AgentEvent` union near line 356, and `ConversationMessage`)
- Create: `electron/services/agent/drafts.ts`
- Test: `tests/drafts.test.ts`

**Interfaces:**
- Produces, in `shared/types.ts`:
  ```ts
  export type DraftTool = 'create' | 'update' | 'edit';
  export interface ProgressTarget { id?: string; draftId?: string; point?: { x: number; y: number } }
  // AgentEvent variants (replace the existing progress variant; add draft; extend artifact):
  | { type: 'progress'; label: string | null; tool?: string; target?: ProgressTarget }
  | { type: 'draft'; id: string; phase: 'start' | 'delta' | 'end' | 'cancel'; tool: DraftTool;
      artifactId?: string; kind?: ArtifactKind; title?: string; frame?: Frame; source?: string }
  | { type: 'artifact'; op: 'created' | 'updated'; artifact: Artifact; draftId?: string }
  // ConversationMessage:
  refs?: string[]; // board things (artifact or item ids) selected when the user sent it
  ```
  `tool` on `progress` is the tool name without the `mcp__canvas__` prefix, set while a tool call streams.
- Produces, in `drafts.ts`:
  ```ts
  /** Accumulates one tool call's partial JSON and decodes a string field incrementally. */
  export class StreamedInput {
    feed(chunk: string): void;
    get raw(): string;
    /** A string field once complete (delegates to progress.ts partialField). */
    field(name: string): string | undefined;
    /** A number field once complete. */
    number(name: string): number | undefined;
    /** True once `"name":` has appeared. */
    has(name: string): boolean;
    /** The decoded value of string field `name` so far, complete or not; '' before it starts. */
    partial(name: string): string;
  }
  ```
  `partial('source')` must not redo the whole string on every call. Remember where the value starts and how far it has been decoded, and decode only new input. Hold back a trailing incomplete escape (`\`, or `\u` with fewer than 4 hex digits) until the next chunk.

- [ ] **Step 1: Write the failing tests** in `tests/drafts.test.ts`:
  - `decodes a string field as it streams`: feed `'{"kind":"html","title":"Ti'`; `field('kind') === 'html'`, `field('title') === undefined`, `partial('title') === 'Ti'`. Feed `'mer","source":"<p>'`; `field('title') === 'Timer'`, `partial('source') === '<p>'`.
  - `holds back a split escape`: feed `'{"source":"a\\'` → `partial('source') === 'a'`; feed `'n\\u00'` → `'a\n'`; feed `'e9\\"b"}'` → `'a\né"b'`.
  - `matches JSON.parse for the whole stream`: build `JSON.stringify({ title: 'x', source })` where `source` mixes quotes, newlines, tabs, backslashes and non-ASCII. Feed it in 7-character chunks, calling `partial('source')` after each, and expect the final value `=== source`.
  - `reads numbers once complete`: feed `'{"width":64'` → `number('width') === undefined`; feed `'0,'` → `640`.
  - `has() sees a key before its value`: feed `'{"kind":"html","source":'` → `has('source') === true`, `partial('source') === ''`.

- [ ] **Step 2: Run them to see them fail**

  Run: `npx vitest run tests/drafts.test.ts --maxWorkers=2`
  Expected: FAIL, cannot import `StreamedInput`.

- [ ] **Step 3: Add the types to `shared/types.ts` and implement `StreamedInput` in `drafts.ts`**

  `number(name)` counts a number as complete only when a `,` or `}` follows it.

- [ ] **Step 4: Run the tests and the typecheck**

  Run: `npx vitest run tests/drafts.test.ts --maxWorkers=2 && npm run typecheck`
  Expected: tests pass. The typecheck may report places that build `progress` or `artifact` events; that's expected, since the new fields are optional and should not break them. Fix anything else it reports.

---

### Task 2: Frame reservations in CanvasTools, and field order for create_artifact

**Files:**
- Modify: `electron/services/agent/canvasTools.ts` (`CanvasEvents`, `create`, placement around `placeNext`)
- Modify: `electron/services/agent/agentTools.ts` (the `create_artifact` schema, lines 45-56)
- Test: `tests/canvasTools.test.ts`

**Interfaces:**
- Consumes: `DraftTool` and `Frame` from Task 1.
- Produces, on `CanvasTools`:
  ```ts
  /** Where a new card of this size would go now, after every card and every open reservation. */
  async peekFrame(size: { w: number; h: number }): Promise<Frame>;
  /** Fixes the frame for draft `draftId` (kind default size, overridden by width/height). Calling it again for the same id returns the frame it already has. */
  async reserve(draftId: string, kind: ArtifactKind, size?: { width?: number; height?: number }): Promise<Frame>;
  /** Drops a reservation that won't be used (the tool failed or the turn ended). */
  release(draftId: string): void;
  ```
  `create` takes the oldest open reservation (FIFO): it uses that reservation's x/y with the size it computes itself, removes the reservation, and passes the draft id on. With no reservation, it uses `placeNext` as today.
- Produces: `CanvasEvents.artifact(op, artifact, draftId?: string)`. The runner forwards `draftId` on the `artifact` event.
- Unknown `kind` in `reserve` falls back to the `html` default size.

- [ ] **Step 1: Write the failing tests** in `tests/canvasTools.test.ts` (reuse that file's existing store/board setup):
  - `create lands on the reserved frame`: `reserve('d1', 'markdown')` returns `f`; then `create({kind:'markdown', title:'A', source:'# a'})`. The created artifact has `x === f.x && y === f.y`, and the `artifact` event got `draftId === 'd1'`.
  - `two reservations don't overlap and are used in order`: reserve `d1` (html) then `d2` (html). `d2.x >= d1.x + d1.w`. Two creates land on d1 then d2, with draft ids `'d1'`, `'d2'`.
  - `reserve is idempotent per draft`: `reserve('d1','html')` twice returns equal frames, and the second `peekFrame` result doesn't move further right.
  - `a released reservation frees its spot`: reserve d1, `release('d1')`; `peekFrame(DEFAULT html)` equals what it was before reserving.
  - `a failed create keeps the reservation for release`: reserve d1, then `create` with `kind:'diagram'` and invalid source throws `ToolError`. `peekFrame` still accounts for d1 until `release('d1')`.

  For the last case: the runner releases on a failed `tool_result` (Task 3), so `create` must not consume the reservation before validation passes.

- [ ] **Step 2: Run them to see them fail**

  Run: `npx vitest run tests/canvasTools.test.ts --maxWorkers=2`
  Expected: FAIL, `reserve` is not a function.

- [ ] **Step 3: Implement reservations, and reorder the `create_artifact` schema keys to `kind, title, width, height, source`**

  Keep each key's existing validators and descriptions; change only the order.

- [ ] **Step 4: Run the file's tests, then the full suite**

  Run: `npm test`
  Expected: all pass.

---

### Task 3: The runner emits drafts and progress targets

**Files:**
- Modify: `electron/services/agent/drafts.ts` (add `DraftTracker`)
- Modify: `electron/services/agent/progress.ts` (add `toolTarget`)
- Modify: `electron/services/agent/runner.ts` (the stream loop, around lines 290-345, and the end of `turn`)
- Test: `tests/runner.test.ts`, `tests/progress.test.ts`

**Interfaces:**
- Consumes: `StreamedInput` (Task 1); `CanvasTools.peekFrame`, `reserve`, `release`, and `draftId` on artifact events (Task 2).
- Produces, in `progress.ts`:
  ```ts
  /** What the cursor should go to for a tool call so far (undefined: nothing yet). */
  export function toolTarget(tool: string, input: StreamedInput, toolUseId?: string): ProgressTarget | undefined;
  ```
  - `read_artifact`, `update_artifact`, `edit_artifact`, `rename_artifact`, `update_item`, `mark_item_done`, `resolve_note` → `{ id }`
  - `add_sticky` / `add_shape` with `near` → `{ id: near }`; with complete `x` and `y` → `{ point }`
  - `create_artifact` → `{ draftId }`
- Produces, in `drafts.ts`:
  ```ts
  export class DraftTracker {
    constructor(emit: (e: DraftEvent) => void, tools: Pick<CanvasTools, 'peekFrame' | 'reserve' | 'release'>, now?: () => number);
    /** content_block_start of a tool_use block. Ignores tools other than create/update/edit_artifact. */
    async start(toolUseId: string, tool: string): Promise<void>;
    async input(toolUseId: string, input: StreamedInput): Promise<void>; // after each input_json_delta
    async stop(toolUseId: string, input: StreamedInput): Promise<void>;  // content_block_stop: flush last delta, settle if not yet
    finished(toolUseId: string, ok: boolean): void;                       // the tool_result arrived
    cancelAll(): void;                                                    // turn over: cancel every open draft
  }
  type DraftEvent = Omit<Extract<AgentEvent, { type: 'draft' }>, 'workspaceId' | 'boardId'>;
  ```
  Behaviour:
  - `start` for create: `phase:'start'` with `frame = await peekFrame(DEFAULT html)`.
  - For update/edit: `start` with no frame.
  - On the first `input` where `has('source')` is true (or at `stop` if never), a create draft calls `reserve(id, kind ?? 'html', {width, height})` and sends a `delta` carrying the settled `frame`, plus `kind` and `title` if known.
  - A `delta` carries the latest `title`, `kind`, `artifactId` (from `id`) and the whole `partial('source')`. Deltas are throttled to 250 ms; `stop` always flushes.
  - Edit drafts never carry `source`.
  - `finished(id, true)` sends `end`. `finished(id, false)` sends `cancel` and calls `release(id)`.
  - `cancelAll` sends `cancel` and releases for every draft without an `end`.
- Runner changes:
  - Track the streaming tool call's `block.id` and a `StreamedInput` instead of the `toolInput` string; pass them to the tracker and to `toolLabel` (switch `toolLabel` to read `input.raw`).
  - `progress` gains `tool` and `target`. Dedupe on `label + target` (JSON), not label alone.
  - Handle SDK `user` messages (no `parent_tool_use_id`). For each `tool_result` block in `msg.message.content`, call `tracker.finished(block.tool_use_id, !block.is_error)`.
  - Call `tracker.cancelAll()` after the attempt loop, before saving the message, on every path (success, error, stop).
  - Forward `draftId` on `artifact` events.

- [ ] **Step 1: Write the failing tests**

  In `tests/progress.test.ts`: `toolTarget` for `read_artifact` input `{"id":"a1"}` → `{id:'a1'}`; `add_sticky` `{"text":"x","near":"i2"}` → `{id:'i2'}`; `add_sticky` `{"x":10,"y":20}` → `{point:{x:10,y:20}}`; `create_artifact` with `toolUseId` `'t1'` → `{draftId:'t1'}`.

  In `tests/runner.test.ts`, with a `tu(id, name)` helper building `content_block_start` with `content_block: { type:'tool_use', id, name }`, and a `result(id, isError)` helper building `{ type:'user', parent_tool_use_id:null, message:{ content:[{ type:'tool_result', tool_use_id:id, is_error:isError }] } }`:
  - `streams a draft card and lands the artifact on it`: script `tu('t1','mcp__canvas__create_artifact')`, input deltas `'{"kind":"markdown","title":"Notes","source":"# Hel'` then `'lo"}'`, block stop, then a function step calling `callTool(args,'create_artifact',{kind:'markdown',title:'Notes',source:'# Hello'})`, then `result('t1', false)`, `ok`. Expect:
    - draft phases for `t1` are `start`, then one or more `delta`, then `end`
    - some delta has `frame`, and the last delta has `source === '# Hello'` and `title === 'Notes'`
    - the `artifact` created event has `draftId === 't1'`, and its x/y equal the settled delta frame's x/y
  - `cancels a draft whose tool failed`: same as above, but the function step calls `create_artifact` with `kind:'diagram', source:'not json'` (catch the throw), followed by `result('t1', true)`. Expect the last draft event for `t1` to be `cancel`, and no `end`.
  - `cancels open drafts when the turn is stopped`: `tu('t1', create)`, one input delta, then a function step that calls `r.stop(ws, board)`. Expect a `cancel` for `t1` before `done`.
  - `cancels open drafts when the turn errors`: same, but the script's next item is an `Error`-producing result (`{type:'result', subtype:'error_during_execution', is_error:true}`). Expect `cancel` before `done`.
  - `progress carries the tool and its target`: `tu('t2','mcp__canvas__read_artifact')`, delta `'{"id":"a1"}'`, stop. Some progress event has `tool === 'read_artifact'` and `target` equal to `{ id:'a1' }`.
  - Update the existing `streams reasoning and live progress…` test so its `tool_use` block has an `id`; the expected labels stay the same.

- [ ] **Step 2: Run them to see them fail**

  Run: `npx vitest run tests/runner.test.ts tests/progress.test.ts --maxWorkers=2`
  Expected: the new tests FAIL; the existing ones still pass.

- [ ] **Step 3: Implement `toolTarget`, `DraftTracker` and the runner changes**

  The tracker's async calls run inside the `for await` loop. Await them in order so the `start` → `delta` → `end` order holds.

- [ ] **Step 4: Run the full suite and the typecheck**

  Run: `npm test && npm run typecheck`
  Expected: all pass.

---

### Task 4: Selection travels with the message; the AI links board things

**Files:**
- Modify: `electron/services/agent/runner.ts` (`send`, prompt assembly in `attempt`)
- Modify: `electron/services/agent/prompt.ts` (`SYSTEM_PROMPT` "How to respond"; new `selectedBlock`)
- Modify: `electron/main.ts:271`, `electron/preload.ts:68`, and the `agent.send` type in `shared/types.ts` (near line 460)
- Test: `tests/runner.test.ts`, `tests/prompt.test.ts`

**Interfaces:**
- Produces: `AgentRunner.send(ws, board, text, noteIds = [], refs: string[] = [])` and `api.agent.send(ws, board, text, noteIds?, refs?)`. Refs are de-duplicated and filtered to strings. Refs that aren't an artifact or item on the board when the turn starts are dropped from the prompt, but kept on the message.
- Produces, in `prompt.ts`:
  ```ts
  /** "[Selected: ...]" line for the things the user had selected, or '' when none. */
  export function selectedBlock(refs: string[], artifacts: { id: string; kind: string; title: string }[], items: BoardItem[]): string;
  ```
  Format: `[Selected (the user's message is about these): artifact a1 "Timer"; sticky item-2 "make it blue"; shape item-3 "Login"; arrow item-4]\n\n`, with item text clipped to 40 characters. It goes after the notes block and before the user's text.
- `SYSTEM_PROMPT` gains one bullet under "How to respond", exact copy:
  `- When your reply mentions something on the board, link it by id so the user can jump to it: [Timer](tandem:artifact-id) for an artifact, sticky, shape or note. Only link ids you've seen this turn.`
- The user message saves `refs` when non-empty.

- [ ] **Step 1: Write the failing tests**
  - `tests/prompt.test.ts` › `selectedBlock lists selected things and skips unknown ids`: one artifact `{id:'a1',kind:'html',title:'Timer'}` and a sticky `item-2` with text `'make it blue'`. `selectedBlock(['a1','item-2','gone'], …)` equals `'[Selected (the user\'s message is about these): artifact a1 "Timer"; sticky item-2 "make it blue"]\n\n'`, and `selectedBlock([], …) === ''`.
  - `tests/prompt.test.ts` › `asks for tandem links`: `SYSTEM_PROMPT` contains `'(tandem:'`.
  - `tests/runner.test.ts` › `sends the selection with the message`: create an artifact on the board via the store, then `send(ws, board, 'tweak this', [], [id, id, 'x'])`. The saved user message has `refs === [id, 'x']`, and `calls[0].prompt` contains `[Selected` and the artifact's id.

- [ ] **Step 2: Run them to see them fail**

  Run: `npx vitest run tests/prompt.test.ts tests/runner.test.ts --maxWorkers=2`
  Expected: FAIL on the new tests.

- [ ] **Step 3: Implement the plumbing, `selectedBlock` and the prompt bullet**

- [ ] **Step 4: Run the full suite and the typecheck**

  Run: `npm test && npm run typecheck`
  Expected: all pass.

---

### Task 5: Renderer presence state (pure)

**Files:**
- Create: `src/lib/presence.ts`
- Test: `tests/presence.test.ts`

**Interfaces:**
- Consumes: `AgentEvent`, `Frame`, `ProgressTarget` (Task 1).
- Produces:
  ```ts
  export const AI_COLOR: string; // the AI's colour; must differ from the app accent #d4a017 and the user's selection colour

  export interface Draft { id: string; tool: DraftTool; artifactId?: string; kind?: ArtifactKind; title?: string; frame?: Frame; source: string }
  export interface Presence {
    active: boolean;          // a session (turn, or whole plan run) is running
    busy: boolean;            // last busy event
    following: boolean;
    drafts: Record<string, Draft>;
    label: string | null;
    target: ProgressTarget | null;
    bubble: string;           // tail of the current text block
    lastPoint: { x: number; y: number } | null; // where the cursor last was
  }
  export const EMPTY_PRESENCE: Presence;
  /** Applies one agent event (already filtered to this board). */
  export function reducePresence(p: Presence, e: AgentEvent): Presence;
  /** The user panned, zoomed, dragged or typed on the board. */
  export function userMoved(p: Presence): Presence;          // following → false
  export function resumeFollowing(p: Presence): Presence;    // following → true
  /** World point the cursor should sit at, or null to stay where it is. */
  export function cursorPoint(p: Presence, find: (id: string) => Frame | undefined): { x: number; y: number } | null;
  /** World-space pan that brings `pt` back to the view's centre, or null while it's inside the middle 70%. */
  export function followDelta(view: Frame, pt: { x: number; y: number }): { dx: number; dy: number } | null;
  /** Where on the view's edge (inset px, in view-relative screen units) to put the off-screen marker, and the angle (radians) to point; null when pt is visible. */
  export function edgeMarker(view: Frame, pt: { x: number; y: number }, inset: number): { x: number; y: number; angle: number } | null;
  /** The last ~2 lines of text: at most 140 characters, cut at a word boundary. */
  export function bubbleTail(text: string): string;
  ```
  Reducer rules:
  - `start` or `busy:true` while inactive → active, following on, bubble cleared. On `start`, if `user.refs` is non-empty, `target = { id: user.refs[0] }` so the cursor begins at the selection (the hook puts it at the view centre when there's no point).
  - `busy:false` → inactive.
  - `done` → inactive only if `!busy`.
  - `draft start`/`delta` → upsert the draft, merging fields (a `frame` from a later delta replaces the provisional one; `source` replaces).
  - `draft end`/`cancel` → remove. `artifact` with `draftId` → remove that draft.
  - `progress` → set `label` and `target` (keep the old target when the new one is undefined). When `tool` is set, clear the bubble.
  - `text` → `bubble = bubbleTail(bubble + delta)`.
  - When the session ends: drafts are cleared and the target is kept, so the cursor can fade where it stopped.
  - `cursorPoint` priority: a draft target puts the point at the draft frame's bottom centre (x + w/2, y + h); an `id` target puts it at that frame's top-right corner; a `point` target is used as is. Otherwise null.

- [ ] **Step 1: Write the failing tests** in `tests/presence.test.ts`:
  - `a plan run is one session and user panning sticks`: apply `busy:true`, `start`, then `userMoved`, `done`, `start`. Expect `active` still true and `following === false`. After `busy:false`, `active === false`.
  - `a chat turn starts following and done ends it`: `start` → `active && following`; `done` → `!active`.
  - `drafts merge and settle`: `draft start` with provisional frame A, then a `delta` with frame B and `source 'x'`. The draft has frame B and source `'x'`; after `artifact` with that `draftId`, the draft is gone.
  - `session end clears drafts`: an open draft, then `done` → `drafts` is empty.
  - `bubble clears when a tool starts`: `text 'Making it bigger.'` → bubble set; `progress {label:'Updating…', tool:'update_artifact'}` → bubble `''`.
  - `cursorPoint` for a draft target returns the frame's bottom centre, and for an id target the frame's top-right; for an unknown id it returns null.
  - `followDelta` returns null for a point at the view centre, and `{dx: pt.x - cx, dy: pt.y - cy}` for a point outside the middle 70%.
  - `edgeMarker` returns null for a visible point; for a point far right of the view, `x` is within `inset` of the right edge and `angle` ≈ 0.
  - `bubbleTail` keeps short text intact and never exceeds 140 characters.

- [ ] **Step 2: Run them to see them fail**

  Run: `npx vitest run tests/presence.test.ts --maxWorkers=2`
  Expected: FAIL, the module is missing.

- [ ] **Step 3: Implement `src/lib/presence.ts`**

- [ ] **Step 4: Run the tests**

  Run: `npx vitest run tests/presence.test.ts --maxWorkers=2`
  Expected: PASS.

---

### Task 6: Draft cards, the AI cursor and following on the board

**Files:**
- Modify: `src/components/BoardCanvas.tsx` (`CanvasControls`, `Props`, wheel/pointer/key handlers)
- Create: `src/components/presence/usePresence.ts`, `DraftCard.tsx`, `AiCursor.tsx`, `EdgeMarker.tsx`
- Modify: `src/components/BoardView.tsx` (agent event effect around line 125, the `BoardCanvas` children and overlay around line 446)

**Interfaces:**
- Consumes: everything in `src/lib/presence.ts` (Task 5); the `draftId` on artifact events (Task 1).
- Produces, on `BoardCanvas`:
  - `onUserMove?: () => void`, called on any wheel over the canvas, any pointer down on the canvas root (capture phase, so card drags and clicks into stickies count), and the zoom keyboard shortcuts. Not called for programmatic `reveal`/`pan`.
  - `CanvasControls.visibleWorld(): Frame`: the world rect currently on screen.
  - `CanvasControls.centerOn(pt: {x:number;y:number}): void`: smooth pan so `pt` is at the centre (same easing as `reveal`).
- Produces: `usePresence(workspaceId: string, boardId: string, controls: RefObject<CanvasControls | null>): { presence: Presence; userMoved(): void; resume(): void }`. It subscribes to `api.agent.onEvent` filtered to this board and applies `reducePresence`. While `following`, after each cursor point change it applies `followDelta` through `controls.pan` (converted to screen px by zoom).
- BoardView changes:
  - The existing `requestAnimationFrame(() => controls.current?.reveal(e.artifact))` on created runs only while `presence.following`.
  - Render `<DraftCard>` for each draft whose `tool === 'create'` and that has a frame.
  - For `update` drafts, render the `DraftCard` over the target artifact's frame and dim that card (pass a `dimmed` flag into `ArtifactCard`'s wrapper style).
  - For `edit` drafts, show an "Editing…" badge on the target card.
  - Render `<AiCursor>` in the world layer at the eased cursor point while active, and for 3 s after the session ends, then fade it out.
  - Render `<EdgeMarker>` in the overlay when the cursor is off screen and not following; clicking it calls `centerOn(point)` and `resume()`.
- `DraftCard` props: `{ draft: Draft; frame: Frame }`.
  - Title bar shows `draft.title ?? 'Untitled'` and a "Writing…" badge; the border uses `AI_COLOR`.
  - `html` body: `<iframe sandbox="" srcdoc={buildArtifactDocument(source)}>` (import from `electron/services/artifactDocument`, which has no imports; if the renderer's tsconfig rejects the path, move the file to `shared/` and update its importers), refreshed at most once per second, over a strip showing the last 6 lines of source.
  - `markdown` body: rendered with the same ReactMarkdown setup as `MarkdownArtifact`.
  - `mermaid`, `diagram`, `plan` bodies: the last lines of source in a monospace block. (Our call, narrowing the spec's "rendered when it parses": partial JSON and Mermaid almost never parse before they're complete, so the extra rendering path isn't worth it.)
  - The height grows with content, from the frame's height up to 1200px.
  - Cancelled drafts fade out over 200 ms.
- `AiCursor` props: `{ point; label: string | null; bubble: string; thinking: boolean }`.
  - Draw a pointer shape in `AI_COLOR` (not the OS arrow) at constant screen size: scale by `1 / zoom` with `useCanvasZoom`.
  - Label pill beside it, and the bubble below the label when non-empty.
  - Move with a 400 ms ease via a CSS transition on `transform`. Pulse while `thinking` (`label === 'Thinking'`).

- [ ] **Step 1: Add `onUserMove`, `visibleWorld` and `centerOn` to `BoardCanvas`, and extend `tests/viewport.test.ts`**

  Put any new math for `visibleWorld` (screen rect → world rect) in `src/lib/viewport.ts` as `visibleWorld(vp: Viewport, size: {w:number;h:number}): Frame`. Add the test `visibleWorld at zoom 2 offset (100,50) on an 800×600 canvas is {x:-50,y:-25,w:400,h:300}` (or whatever the existing `screenToWorld` convention gives; derive the expected value from `screenToWorld` for both corners in the test itself).

- [ ] **Step 2: Run the viewport tests**

  Run: `npx vitest run tests/viewport.test.ts --maxWorkers=2`
  Expected: PASS.

- [ ] **Step 3: Implement `usePresence`, `DraftCard`, `AiCursor`, `EdgeMarker` and the BoardView wiring**

- [ ] **Step 4: Typecheck and run the suite**

  Run: `npm run typecheck && npm test`
  Expected: all pass.

- [ ] **Step 5: Check it in the running app** (use the `run` skill to launch Tandem)

  In a plain workspace, ask "make a pomodoro timer". Confirm:
  - A card titled "Pomodoro…" appears at once and fills in.
  - The cursor sits at its bottom edge with the step label.
  - The finished card replaces the draft in the same spot.
  - Panning mid-turn stops the view from moving, and an edge marker appears; clicking the marker jumps back.

  Then press Stop mid-build: the draft disappears. Take a screenshot for the user.

---

### Task 7: The rail points at the board

**Files:**
- Modify: `src/components/BoardView.tsx` (exports near line 60; selection; the highlight outline)
- Modify: `src/components/ConversationRail.tsx` (`Props`, the composer, `Activity`, the markdown `a` component near line 456, user message chips near line 283)
- Modify: `src/App.tsx` (selection state; props to `BoardView` and `ConversationRail`)

**Interfaces:**
- Consumes: `refs` on messages and `api.agent.send(..., refs)` (Task 4); `AI_COLOR` (Task 5).
- Produces, in `BoardView.tsx`:
  ```ts
  export const highlightOnBoard = (id: string | null) => void; // window CustomEvent 'tandem:highlight'
  export const revealAny = (id: string) => void;               // artifact, item or note by id
  ```
  - BoardView draws a 2px `AI_COLOR` outline (with an 8px offset) over the highlighted artifact or item frame (items via `boxOf`).
  - New prop `onSelectionChange?: (ids: string[]) => void`, called whenever `selection` changes.
- `App.tsx`:
  - Keeps `selection`, reset when the board changes.
  - Builds `boardRefs: Record<string, string>` (id → label). Artifacts use their title. Stickies and shapes use their text clipped to 30 characters, or "Sticky"/"Shape" when empty. Arrows use "Arrow".
  - Passes `selection` and `boardRefs` to `ConversationRail`.
- `ConversationRail` changes:
  - Above the input, the composer shows a chip per selected id that has a label in `boardRefs` ("With: Timer · make it blue"). Each chip has an × that drops it for this message only. The rest go to `api.agent.send(ws, board, text, noteIds, refs)`.
  - User messages with `refs` show the same chips in history (unknown ids skipped).
  - ReactMarkdown gets `urlTransform={(u) => (u.startsWith('tandem:') ? u : defaultUrlTransform(u))}`. The `a` component renders `tandem:<id>` as an inline chip when the id is in `boardRefs` or is a known note id, otherwise as plain text. Hovering the chip calls `highlightOnBoard(id)` (null on leave); clicking calls `revealAny(id)`.
  - Activity chips get the same hover highlight.

- [ ] **Step 1: Implement the exports, the highlight outline and the selection prop in BoardView**

- [ ] **Step 2: Implement the App wiring and the rail changes**

- [ ] **Step 3: Typecheck and run the suite**

  Run: `npm run typecheck && npm test`
  Expected: all pass.

- [ ] **Step 4: Check it in the running app**

  Select a card and a sticky; the composer shows both chips. Send "make this bigger". Confirm:
  - The cursor starts at the selection.
  - The reply's linked name highlights the card on hover and pans to it on click.
  - The user message keeps its chips after a restart.

  Take a screenshot for the user.

---

### Task 8: Whole-feature check

**Files:** none new.

- [ ] **Step 1: Run everything**

  Run: `npm run typecheck && npm test`
  Expected: all pass. Report the test count.

- [ ] **Step 2: Walk the Review Focus list in the running app**

  - Stop mid-artifact.
  - Ask for an invalid diagram. The model will usually fix it on retry; the failed draft must vanish.
  - Ask for "two separate cards: a timer and a todo list" in one go.
  - Run a 3-step plan and pan during step 1; the view must not move again in steps 2 and 3.

  Note anything that misbehaves.

- [ ] **Step 3: Report to the user** what was built and what was checked, with screenshots and anything left over. Do not commit unless asked.
