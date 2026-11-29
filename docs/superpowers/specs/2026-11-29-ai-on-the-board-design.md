# The AI works on the board

## Intent

Tandem feels like two disconnected apps: you talk to the AI in the right-hand
rail, and its results land on the board, finished, at the end of the turn. While
it works you see nothing on the board itself, so the experience is "send, wait,
everything falls together at the end". The user's own stickies, notes and cards
feel separate from the AI's work.

The fix is to make the AI a visible collaborator **on the board**: you watch it
go to things, read them, and build new cards in place while they're being
written, the way you'd watch a second person in FigJam. The rail stays, but
becomes the record of what happened, tied back to the board.

Success: during a turn, the board is where the user looks. They can tell at any
moment what the AI is doing and where, and the finished result never "appears
from nowhere".

## Goals

1. **Live drafts.** A card appears on the board the moment the AI starts
   `create_artifact`, at the spot where the finished card will land, titled as
   soon as the title has streamed, and fills in as the source streams.
   `update_artifact` shows the same live draft over the existing card. When the
   tool finishes, the draft becomes the real card with no jump.
2. **An AI cursor.** A distinct cursor (the AI's colour, a small label with the
   current step, e.g. "Building “Timer” · 4.2k chars") lives on the board in
   world coordinates. It moves to whatever the AI is working on: the card it
   reads or edits, the draft it's writing, the spot where a sticky lands.
3. **Speech on the board.** The reply text the AI writes during the turn shows in
   a small bubble beside the cursor (the latest sentence or two), so short
   remarks are read where the work is. The full reply still lands in the rail.
4. **Follow, without hijacking.** The view follows the AI during a turn until the
   user pans or zooms themselves; after that it stays put and an edge marker
   points to the AI. Clicking the marker jumps to it and resumes following.
5. **Replies that point at the board.** When the AI's reply names a card,
   sticky, shape or note, it is a link. Hovering a link highlights the thing on
   the board; clicking reveals it. Activity chips get the same hover highlight.
6. **Your parts as context.** Whatever is selected on the board when the user
   sends a message goes along with it: the composer shows them as chips
   ("With: Timer, 2 stickies") that can be removed before sending, and the AI is
   told they are what the message is about. The cursor starts the turn at them.

## Non-goals

- Removing or replacing the rail (that's option C; revisit once this ships).
- Running a half-written HTML artifact's scripts.
- Highlighting the exact changed region inside an edited card (the card shows it
  is being edited; a diff already exists in history).
- Replaying a past turn's cursor path; saving bubbles or drafts with the message.
- Multiple AI cursors (one turn runs at a time per board).

## Anti-goals

- **Yanking the camera.** If the user is panning, zooming, typing in a sticky, or
  dragging something, the view must not move under them.
- **Flicker and jank.** Drafts must not visibly reload many times a second, and a
  long artifact streaming in must not make panning stutter.
- **Ghost cards.** A draft whose tool fails, or whose turn is stopped or errors,
  must not stay on the board or be saved.
- **Confusable cursors.** The AI cursor must never look like the user's pointer.

## Constraints

- Tool input already streams to main as `input_json_delta` (see
  `electron/services/agent/runner.ts`, which today only turns it into progress
  labels via `electron/services/agent/progress.ts`). Drafts come from the same
  stream.
- Card placement happens in `CanvasTools.create` via `placeNext`
  (`electron/services/agent/canvasTools.ts`). The draft must use the same frame
  the real card will get, so placement has to be decided once, when the tool
  call starts, and reused when it runs.
- HTML artifacts run in a sandboxed iframe with `allow-scripts` and no
  `allow-same-origin` (`HtmlArtifact.tsx`). A draft preview must be at least as
  locked down; with no scripts at all is fine.
- Events reach the renderer through the one `agent:event` channel
  (`AgentEvent` in `shared/types.ts`); BoardView and the rail both listen to it.
- Board events are filtered by workspace and board id; a turn on another board
  must not draw a cursor here.

## Approaches

- **A. Watch it build:** live drafts only. Fixes the waiting, but the AI still
  feels like it's behind glass; nothing ties its work to the user's things.
- **B. The AI as a collaborator on the board (chosen):** A plus the cursor,
  bubbles, follow, linked replies and selection-as-context. Makes the board the
  shared space without taking the rail away.
- **C. Talk from the board:** B with the rail replaced by an on-board prompt.
  Biggest change to how direction is given; better judged after B.

The user picked B.

## Design

### Draft events (main)

New `AgentEvent` variant, keyed by the tool call's id:

```ts
| { type: 'draft'; id: string; phase: 'start' | 'delta' | 'end' | 'cancel';
    tool: 'create' | 'update' | 'edit';
    artifactId?: string;   // update/edit: the card being changed
    kind?: ArtifactKind; title?: string;
    frame?: Frame;         // create: where the card will land
    source?: string }      // the whole partial source so far, not a delta
```

- `create_artifact`'s schema is reordered to `kind, title, width, height,
  source`, so everything that decides placement streams before the source.
  (Ordering is a strong hint to the model, not a guarantee; if `source` starts
  first, the defaults are used.)
- On `content_block_start` for `create_artifact`, main sends `start` straight
  away with a provisional frame (`placeNext` at the html default size). As soon
  as `source` begins streaming, the frame is settled from `kind` / `width` /
  `height` and sent once more; from then on the **position** is fixed. *(Our
  call: position is reserved, size is not. The draft's height grows with the
  content, and the usual fit corrects the size at the end; a small size settle
  there is accepted, a move is not.)*
- The settled position is handed to `CanvasTools` so the matching `create` call
  uses it instead of computing a new one. Later reservations in the same turn
  account for earlier drafts' frames, and are not re-flowed if an earlier card
  ends up wider.
- As input streams, main extracts `title`, `kind`, `id` and the partial `source`
  string (extending `partialField` to return an unterminated string's content so
  far, with JSON escapes decoded) and sends `delta`, throttled to ~4/s.
- `end` is sent after the tool has run successfully (the real `artifact` event
  follows or precedes it; the renderer must handle either order). `cancel` is
  sent if the tool errors, and for every open draft when the turn stops, fails
  or finishes.
- `edit_artifact` sends `start`/`end` only (no source), so the target card can
  show it's being edited.

### Draft cards (renderer)

- BoardView keeps drafts in memory only, never in the board state that's saved.
- A create draft renders as a card at its frame with the normal card chrome, a
  "Writing…" badge and the AI's colour on the border.
- Body while streaming, by kind:
  - **html:** a preview in an iframe with `sandbox=""` (no scripts) via
    `srcdoc`, refreshed at most once a second, with a strip showing the last
    lines of source being written underneath.
  - **markdown, mermaid, diagram, plan:** rendered from the partial source when
    it parses; otherwise the last lines of source. Never an error state.
- On `end` the real card replaces the draft in the same frame; the usual fit
  and the existing `reveal` on create still apply (reveal only when following).
- An update draft is drawn over the existing card (same frame), the old card
  dimmed beneath; an edit marks the existing card with an "Editing…" badge.
- On `cancel` the draft fades out.

### AI cursor (renderer)

- Lives in BoardView's world layer, so it pans and zooms with the board.
- Its target comes from what the AI is doing, using events that already exist
  plus drafts:
  - reading or listing a card (from tool input `id`) → that card
  - writing a draft → the draft's bottom edge, moving down as its height grows
  - adding or updating a sticky/shape/arrow → that item when the `items` event
    arrives (and `near` / `x,y` from the input while it streams)
  - thinking or no target → stays where it is, with a soft pulse
- Moves with an eased glide (~400 ms), not a jump.
- The label shows the current progress label (the existing `progress` event).
- Turn start: at the selected things or sent notes if any, otherwise the centre
  of the current view. Turn end: fades out after a few seconds.
- To know which card a read/edit targets, main adds the target ids to the
  `progress` event: `{ type: 'progress'; label; target?: { artifactId?: string;
  itemId?: string; point?: { x: number; y: number } } }`.

### Speech bubble

- Shows the tail of the reply text streamed so far in the current text block
  (about two lines), beside the cursor. Cleared when the next tool call starts,
  hidden a few seconds after the turn ends.

### What counts as a turn here

A plan run is one session: following, the cursor's lifetime and the bubble key
off the board's `busy` true → false, not each step's `start` / `done`. So a
6-step plan doesn't grab the camera back at every step, and the cursor doesn't
fade out between steps. *(Our call.)* "Turn" below means this session.

### Follow

- Following starts on at every turn start.
- Any user pan, zoom, drag, or typing on the board turns it off for the rest of
  the turn.
- While following, the view eases to bring the AI's work into view: the card
  it's on, the bottom of the draft it's writing, or the spot where an item
  lands. It doesn't move while that is already visible. *(Changed during the
  build: recentring the cursor, as first written, pushed cards to the bottom
  half of the screen, because the cursor sits at a card's corner.)*
- When the cursor is off screen, an edge marker in the AI's colour sits at the
  view's edge pointing to it, with the current label. Clicking it jumps there
  and turns following back on.

### Linked replies

- The system prompt asks the AI to link board things it mentions in its reply as
  `[label](tandem:<id>)` using the ids it already sees each turn.
- The rail's ReactMarkdown renders `tandem:` links as inline chips: hover
  highlights the thing on the board (a soft outline in the AI's colour), click
  reveals it (existing `revealArtifact` / `revealItem` / `revealNote`). Unknown
  ids render as plain text.
- Existing activity chips get the same hover highlight.

### Selection as context

- When the user sends, the current board selection (artifacts and items) is
  passed along with the message the same way note ids are today, and stored on
  the user message as `refs` so the chips show in history.
- The composer shows the selection as removable chips above the input.
- The prompt tells the AI these are what the message is about.

## Left to the builder

- Exact colours, the cursor's shape, timings and easing.
- How placement reservations are passed from the runner to `CanvasTools`.
- How the partial-JSON source extraction is implemented, as long as it handles
  escapes and is not quadratic on large sources (incremental parsing is fine).
- Whether markdown drafts reuse `MarkdownArtifact` directly.
- Tests: unit tests for draft extraction, placement reservation and cancel paths
  in the runner; component behaviour is checked in the running app.
