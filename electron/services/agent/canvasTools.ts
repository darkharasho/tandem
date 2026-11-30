// What the agent can do to a board. Plain logic over the WorkspaceStore so it
// can be tested without the SDK; agentTools.ts wraps it as an MCP server.

import { ARTIFACT_EXT, type ActivityItem, type ArrowEnd, type Artifact, type ArtifactKind, type BoardItem, type Frame, type ItemChange, type ItemColor, type ItemPatch, type Note, type ShapeType } from '../../../shared/types';
import { boxOf, describeItem, isFramed } from '../../../shared/items';
import { parseDiagram } from '../../../shared/diagram';
import { parsePlan, serializePlan, stepRun } from '../../../shared/plan';
import { CDN_ALLOWLIST } from '../artifactDocument';
import type { WorkspaceStore } from '../workspaceStore';

/** A mistake the model can fix: returned to it as a tool error, not thrown at the user. */
export class ToolError extends Error {}

export interface CanvasEvents {
  activity(item: ActivityItem): void;
  /** `draftId`: the live draft this card was written in, when it had one. */
  artifact(op: 'created' | 'updated', artifact: Artifact, draftId?: string): void;
  removed(ids: string[]): void;
  note(note: Note): void;
  /** Items added or changed, and ids of items removed. */
  items(items: BoardItem[], removed?: string[]): void;
  /** The model asked for a plan to run once this reply ends. */
  startPlan?(planId: string): void;
}

/** One note as the model sees it: where it's pinned and what it says. */
export function describeNote(n: Note, artifact: Pick<Artifact, 'id' | 'title' | 'version'> | undefined): string {
  const where: string[] = [];
  if (n.anchor.label) where.push(`at ${n.anchor.label}`);
  if (n.anchor.nodeId) where.push(`node id "${n.anchor.nodeId}"`);
  if (n.anchor.selector) where.push(`element \`${n.anchor.selector}\``);
  if (n.anchor.textQuote) where.push(`near the text "${n.anchor.textQuote.slice(0, 120)}"`);
  if (where.length === 0) where.push('about the whole artifact');
  const on = artifact ? `${artifact.id} "${artifact.title}"` : `${n.artifactId} (deleted)`;
  const stale = artifact && artifact.version !== n.version ? `, pinned on v${n.version}, now v${artifact.version}` : '';
  const status = n.status === 'addressed' ? ` [addressed${n.resolution ? `: ${n.resolution}` : ''}]` : '';
  const thread = (n.thread ?? []).map((r) => `\n  ${r.by === 'ai' ? 'You' : 'User'} replied: ${r.text.replace(/\n/g, '\n    ')}`).join('');
  return `- note ${n.id} on ${on}${stale}; ${where.join(', ')}${status}:\n  ${n.body.replace(/\n/g, '\n  ')}${thread}`;
}

const DEFAULT_SIZE: Record<ArtifactKind, { w: number; h: number }> = {
  html: { w: 560, h: 420 },
  markdown: { w: 440, h: 380 },
  mermaid: { w: 560, h: 400 },
  diagram: { w: 760, h: 440 },
  plan: { w: 460, h: 420 },
};
const GAP = 64;
const ITEM_GAP = 24;
const STICKY_SIZE = { w: 200, h: 200 };
const SHAPE_SIZE = { w: 160, h: 100 };

const overlaps = (a: Frame, b: Frame) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Right of `target` with a gap, stepping down until it overlaps nothing. */
export function placeNear(target: Frame, size: { w: number; h: number }, existing: Frame[]): Frame {
  const f: Frame = { x: target.x + target.w + ITEM_GAP, y: target.y, ...size };
  while (existing.some((e) => overlaps(f, e))) f.y += size.h + ITEM_GAP;
  return f;
}

const clip = (t: string) => (t.length > 30 ? `${t.slice(0, 30)}…` : t).replace(/\s+/g, ' ');
/** The chip title for an item. */
function itemTitle(i: BoardItem): string {
  if (i.type === 'arrow') return 'Arrow';
  return `${i.type === 'sticky' ? 'Sticky' : 'Shape'} "${clip(i.text)}"`;
}

const ORIGIN = { x: 80, y: 80 };

/** New cards go in a row to the right of everything already on the board. */
export function placeNext(existing: Frame[], size: { w: number; h: number }): Frame {
  if (existing.length === 0) return { ...ORIGIN, ...size };
  const right = Math.max(...existing.map((f) => f.x + f.w));
  const top = Math.min(...existing.map((f) => f.y));
  return { x: right + GAP, y: top, w: size.w, h: size.h };
}

/** Problems with HTML that will run but not as the model expects (the sandbox blocks them). */
export function htmlWarnings(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
    const url = m[1];
    if (/^https?:\/\//i.test(url) && !CDN_ALLOWLIST.some((cdn) => url.startsWith(cdn + '/'))) {
      out.push(`${url} is not on the allowed CDN list (${CDN_ALLOWLIST.join(', ')}) and will be blocked`);
    }
  }
  if (/\bfetch\s*\(|XMLHttpRequest|new\s+WebSocket|EventSource\s*\(/.test(source)) {
    out.push('network requests (fetch/XHR/WebSocket) are blocked in artifacts; inline any data instead');
  }
  if (/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|document\.cookie/.test(source)) {
    out.push('storage APIs (localStorage, cookies, IndexedDB) are unavailable in the sandbox; keep state in memory');
  }
  return out;
}

function validate(kind: ArtifactKind, source: string): string[] {
  if (!source.trim()) throw new ToolError('source is empty');
  if (kind === 'diagram') {
    const r = parseDiagram(source);
    if (r.error) throw new ToolError(`Invalid diagram: ${r.error}`);
    return r.warnings;
  }
  if (kind === 'html') return htmlWarnings(source);
  if (kind === 'plan') {
    const r = parsePlan(source);
    if (r.error !== undefined) throw new ToolError(`Invalid plan: ${r.error}`);
  }
  return [];
}

const withWarnings = (text: string, warnings: string[]) =>
  warnings.length ? `${text}\nWarnings (fix if they matter):\n- ${warnings.join('\n- ')}` : text;

const describe = (a: Artifact) => `${a.id} (${a.kind}, v${a.version}) "${a.title}"`;

export class CanvasTools {
  /** Artifacts already given a new version during this turn; later edits amend it. */
  private revised = new Set<string>();
  /** Items this turn's tools changed, each with its state before the first change (null = created). */
  private touched = new Map<string, BoardItem | null>();
  /**
   * Frames held for draft cards, oldest first; create() takes them in order.
   * A taken one stays until its card is stored, so a draft placed meanwhile
   * (the SDK runs a tool while the next call is still streaming) can't land on it.
   */
  private reserved: { draftId: string; frame: Frame; title?: string; taken?: boolean }[] = [];

  constructor(
    private store: WorkspaceStore,
    private workspaceId: string,
    private boardId: string,
    private events: CanvasEvents,
    /** Shown on the versions this turn makes (e.g. the plan step). */
    private versionNote?: string,
  ) {}

  /** What this turn's tools did to items, for undoing a plan step; the user's own edits aren't in it. */
  get itemChanges(): ItemChange[] {
    return [...this.touched].map(([id, before]) => ({ id, before }));
  }

  /** Records `before` for `id` unless an earlier change this turn already did. */
  private touch(id: string, before: BoardItem | null): void {
    if (!this.touched.has(id)) this.touched.set(id, before);
  }

  /** Records the arrows whose ends attach to `ids` (removing those frees the ends). */
  private touchAttached(items: BoardItem[], ids: Set<string>): void {
    const on = (e: ArrowEnd) => 'id' in e && ids.has(e.id);
    for (const i of items) if (i.type === 'arrow' && !ids.has(i.id) && (on(i.from) || on(i.to))) this.touch(i.id, i);
  }

  private get origin() {
    return { by: 'ai' as const, ...(this.versionNote ? { note: this.versionNote } : {}) };
  }

  private async artifacts(): Promise<Artifact[]> {
    return (await this.store.getBoard(this.workspaceId, this.boardId)).artifacts;
  }

  private async find(id: string): Promise<Artifact> {
    const a = (await this.artifacts()).find((x) => x.id === id);
    if (!a) {
      const ids = (await this.artifacts()).map((x) => x.id);
      throw new ToolError(`No artifact "${id}". Existing ids: ${ids.join(', ') || '(board is empty)'}`);
    }
    return a;
  }

  /** Where a new card of this size would go now, after every card and every open reservation. */
  async peekFrame(size: { w: number; h: number }): Promise<Frame> {
    // Read the reservations before awaiting the board: a card stored meanwhile drops its own.
    const held = this.reserved.map((r) => r.frame);
    return placeNext([...(await this.artifacts()), ...held], size);
  }

  /** The title a draft's card will have, once it has streamed: create() matches cards to drafts by it. */
  nameReservation(draftId: string, title: string): void {
    const r = this.reserved.find((x) => x.draftId === draftId);
    if (r) r.title = title;
  }

  /** Holds the frame for draft `draftId`, so its finished card lands where the draft was shown. */
  async reserve(draftId: string, kind: ArtifactKind, size: { width?: number; height?: number } = {}): Promise<Frame> {
    const held = this.reserved.find((r) => r.draftId === draftId && !r.taken);
    if (held) return held.frame;
    const base = DEFAULT_SIZE[kind] ?? DEFAULT_SIZE.html;
    const frame = await this.peekFrame({ w: size.width ?? base.w, h: size.height ?? base.h });
    this.reserved.push({ draftId, frame });
    return frame;
  }

  /** Drops a reservation that won't be used (its tool failed, or the turn ended). */
  release(draftId: string): void {
    this.reserved = this.reserved.filter((r) => r.draftId !== draftId);
  }

  async list(): Promise<string> {
    const all = await this.artifacts();
    if (all.length === 0) return 'The board is empty.';
    return all
      .map((a) => `- ${describe(a)} at x=${a.x} y=${a.y}, ${a.w}×${a.h}`)
      .join('\n');
  }

  async read(id: string, version?: number): Promise<string> {
    await this.find(id);
    const { artifact, source } = await this.store.readArtifactSource(this.workspaceId, this.boardId, id, version);
    return `${describe(artifact)}${version ? ` showing v${version}` : ''}:\n\n${source}`;
  }

  async create(input: { kind: ArtifactKind; title: string; source: string; width?: number; height?: number }): Promise<string> {
    if (!(input.kind in ARTIFACT_EXT)) throw new ToolError(`Unknown kind "${input.kind}"`);
    const warnings = validate(input.kind, input.source);
    const size = { ...DEFAULT_SIZE[input.kind] };
    if (input.width) size.w = input.width;
    if (input.height) size.h = input.height;
    // Validation passed: take this card's draft spot (matched by title, else the oldest
    // still unnamed), keeping its position but this card's size. A failed call takes nothing;
    // the runner releases its draft.
    const open = this.reserved.filter((r) => !r.taken);
    const held = open.find((r) => r.title === input.title) ?? open.find((r) => r.title === undefined);
    if (held) held.taken = true;
    const frame = held ? { ...held.frame, w: size.w, h: size.h } : await this.peekFrame(size);
    let a: Artifact;
    try {
      a = await this.store.createArtifact(this.workspaceId, this.boardId, {
        kind: input.kind,
        title: input.title,
        source: input.source,
        frame,
      }, this.origin);
    } finally {
      // Stored (or failed): the card itself now holds the spot, or the runner releases the draft.
      if (held) this.reserved = this.reserved.filter((r) => r !== held);
    }
    this.revised.add(a.id);
    this.events.artifact('created', a, held?.draftId);
    this.events.activity({ kind: 'created', artifactId: a.id, title: a.title });
    return withWarnings(`Created ${describe(a)}. It is now live on the board.`, warnings);
  }

  async update(input: { id: string; source: string; title?: string }): Promise<string> {
    const current = await this.find(input.id);
    const warnings = validate(current.kind, input.source);
    // One user request → at most one new version per artifact, however many edits it takes.
    // (Artifacts created this turn are amended too: their v1 is still being written.)
    const amend = this.revised.has(input.id);
    let a = await this.store.updateArtifactSource(this.workspaceId, this.boardId, input.id, input.source, { amend, origin: this.origin });
    this.revised.add(a.id);
    if (input.title && input.title !== a.title) a = await this.store.renameArtifact(this.workspaceId, this.boardId, a.id, input.title);
    this.events.artifact('updated', a);
    this.events.activity({ kind: 'updated', artifactId: a.id, title: a.title });
    return withWarnings(`Updated ${describe(a)}.`, warnings);
  }

  /** Exact find/replace on the latest version, like a code editor's str_replace. */
  async edit(input: { id: string; old_string: string; new_string: string; replace_all?: boolean }): Promise<string> {
    if (!input.old_string) throw new ToolError('old_string is empty');
    if (input.old_string === input.new_string) throw new ToolError('old_string and new_string are identical');
    const { source } = await this.store.readArtifactSource(this.workspaceId, this.boardId, (await this.find(input.id)).id);
    const count = source.split(input.old_string).length - 1;
    if (count === 0) throw new ToolError('old_string was not found in the latest version. Read the artifact and copy the text exactly.');
    if (count > 1 && !input.replace_all) {
      throw new ToolError(`old_string matches ${count} places. Include more surrounding text, or set replace_all.`);
    }
    const next = input.replace_all ? source.split(input.old_string).join(input.new_string) : source.replace(input.old_string, () => input.new_string);
    return this.update({ id: input.id, source: next });
  }

  async rename(id: string, title: string): Promise<string> {
    await this.find(id);
    const a = await this.store.renameArtifact(this.workspaceId, this.boardId, id, title);
    this.events.artifact('updated', a);
    this.events.activity({ kind: 'renamed', artifactId: a.id, title: a.title });
    return `Renamed to "${a.title}".`;
  }

  async listNotes(status?: 'open' | 'addressed' | 'all'): Promise<string> {
    const board = await this.store.getBoard(this.workspaceId, this.boardId);
    const want = status ?? 'open';
    const notes = board.notes.filter((n) => want === 'all' || n.status === want);
    if (notes.length === 0) return want === 'all' ? 'There are no notes on this board.' : `There are no ${want} notes.`;
    const byId = new Map(board.artifacts.map((a) => [a.id, a]));
    return notes.map((n) => describeNote(n, byId.get(n.artifactId))).join('\n');
  }

  /** Marks a note addressed, with a one-line account the user sees on the pin. */
  async resolveNote(id: string, summary: string): Promise<string> {
    const board = await this.store.getBoard(this.workspaceId, this.boardId);
    if (!board.notes.some((n) => n.id === id)) {
      throw new ToolError(`No note "${id}". Open notes: ${board.notes.filter((n) => n.status === 'open').map((n) => n.id).join(', ') || '(none)'}`);
    }
    if (!summary.trim()) throw new ToolError('summary is empty; say in a few words what you changed');
    const note = await this.store.updateNote(this.workspaceId, this.boardId, id, { status: 'addressed', resolution: summary });
    this.events.note(note);
    return `Marked ${id} addressed.`;
  }

  /** A plan card, waiting for the user to review and approve it. */
  async proposePlan(input: { title: string; goal?: string; steps: { title: string; detail?: string; files?: string[]; checks?: string[] }[] }): Promise<string> {
    const source = serializePlan({ ...(input.goal ? { goal: input.goal } : {}), steps: input.steps.map((s) => ({ id: '', ...s })) });
    const r = parsePlan(source);
    if (r.error !== undefined) throw new ToolError(`Invalid plan: ${r.error}`);
    const result = await this.create({ kind: 'plan', title: input.title, source: serializePlan(r.plan) });
    const ids = r.plan.steps.map((s, i) => `${i + 1}. ${s.id}`).join(', ');
    return `${result}\nStep ids: ${ids}. The user will review it on the board; it runs when they approve it.`;
  }

  private async plan(id: string) {
    const a = await this.find(id);
    if (a.kind !== 'plan') throw new ToolError(`${id} is a ${a.kind}, not a plan`);
    return this.store.readPlan(this.workspaceId, this.boardId, id);
  }

  /** Records a step's outcome. During a run, Tandem moves on to the next step after this turn. */
  async updatePlanStep(input: { plan_id: string; step_id: string; status: 'done' | 'failed' | 'skipped'; summary: string }): Promise<string> {
    const { plan } = await this.plan(input.plan_id);
    const step = plan.steps.find((s) => s.id === input.step_id);
    if (!step) throw new ToolError(`No step "${input.step_id}". Steps: ${plan.steps.map((s) => s.id).join(', ')}`);
    if (!input.summary.trim()) throw new ToolError('summary is empty; say in a few words what you did');
    const a = await this.store.updatePlanRun(this.workspaceId, this.boardId, input.plan_id, (run) => {
      run.steps[step.id] = { ...stepRun(run, step.id), status: input.status, summary: input.summary.trim(), finishedAt: new Date().toISOString() };
      return run;
    });
    this.events.artifact('updated', a);
    return `Step "${step.title}" marked ${input.status}.`;
  }

  /** Queues the plan to run after this reply. */
  async startPlan(id: string): Promise<string> {
    const { plan, run } = await this.plan(id);
    if (run.state === 'running') throw new ToolError('That plan is already running.');
    if (!plan.steps.some((s) => ['todo', 'failed'].includes(stepRun(run, s.id).status))) throw new ToolError('Every step of that plan is already done or skipped.');
    if (!this.events.startPlan) throw new ToolError('Plans can only be started from a conversation turn.');
    this.events.startPlan(id);
    return 'The plan will start as soon as this reply ends. Reply with one short sentence and stop; don\'t do any of its steps now.';
  }

  async remove(ids: string[]): Promise<string> {
    const doomed = await Promise.all(ids.map((id) => this.find(id)));
    const { items } = await this.snapshot();
    await this.store.removeArtifacts(this.workspaceId, this.boardId, ids);
    this.touchAttached(items, new Set(ids));
    this.events.removed(ids);
    for (const a of doomed) this.events.activity({ kind: 'deleted', artifactId: a.id, title: a.title });
    return `Deleted ${doomed.map((a) => `"${a.title}"`).join(', ')} (moved to the workspace trash).`;
  }

  // ── Stickies, shapes and arrows ──

  private async snapshot() {
    const b = await this.store.getBoard(this.workspaceId, this.boardId);
    return { artifacts: b.artifacts, items: b.items };
  }

  private unknown(id: string): ToolError {
    return new ToolError(`No item or artifact "${id}". Call list_items (or list_artifacts) to see the ids.`);
  }

  private async findItem(id: string): Promise<BoardItem> {
    const i = (await this.snapshot()).items.find((x) => x.id === id);
    if (!i) throw this.unknown(id);
    return i;
  }

  async listItems(): Promise<string> {
    const { artifacts, items } = await this.snapshot();
    if (items.length === 0) return 'There are no stickies, shapes or arrows on this board.';
    const titles = new Map(artifacts.map((a) => [a.id, `artifact "${a.title}"`]));
    const label = (id: string) => titles.get(id) ?? (items.some((i) => i.id === id) ? id : undefined);
    const place = (i: BoardItem) => (isFramed(i) ? `at ${Math.round(i.x)},${Math.round(i.y)}, ${Math.round(i.w)}×${Math.round(i.h)}` : undefined);
    return items.map((i) => `- ${describeItem(i, { label, near: place(i) })}`).join('\n');
  }

  private async placeItem(size: { w: number; h: number }, a: { near?: string; x?: number; y?: number; w?: number; h?: number }): Promise<Frame> {
    const { artifacts, items } = await this.snapshot();
    const sz = { w: a.w ?? size.w, h: a.h ?? size.h };
    if (a.x !== undefined && a.y !== undefined) return { x: a.x, y: a.y, ...sz };
    const existing: Frame[] = [...artifacts, ...items.filter(isFramed)].map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h }));
    if (a.near) {
      const target = boxOf(a.near, artifacts, items);
      if (!target) throw this.unknown(a.near);
      return placeNear(target, sz, existing);
    }
    return placeNext(existing, sz);
  }

  private announce(item: BoardItem, text: string): string {
    this.touch(item.id, null);
    this.events.items([item]);
    this.events.activity({ kind: 'created', itemId: item.id, title: itemTitle(item) });
    return text;
  }

  async addSticky(a: { text: string; color?: ItemColor; near?: string; x?: number; y?: number }): Promise<string> {
    const frame = await this.placeItem(STICKY_SIZE, a);
    const item = await this.store.createItem(this.workspaceId, this.boardId, { type: 'sticky', text: a.text, ...(a.color ? { color: a.color } : {}), frame }, 'ai');
    return this.announce(item, `Created sticky ${item.id} at ${frame.x},${frame.y}`);
  }

  async addShape(a: { shape: ShapeType; text?: string; color?: ItemColor; near?: string; x?: number; y?: number; w?: number; h?: number }): Promise<string> {
    const frame = await this.placeItem(SHAPE_SIZE, a);
    const item = await this.store.createItem(
      this.workspaceId,
      this.boardId,
      { type: 'shape', shape: a.shape, ...(a.text ? { text: a.text } : {}), ...(a.color ? { color: a.color } : {}), frame },
      'ai',
    );
    return this.announce(item, `Created ${a.shape} shape ${item.id} at ${frame.x},${frame.y}`);
  }

  async addArrow(a: { from: string | { x: number; y: number }; to: string | { x: number; y: number }; text?: string }): Promise<string> {
    const { artifacts, items } = await this.snapshot();
    const end = (e: string | { x: number; y: number }): ArrowEnd => {
      if (typeof e !== 'string') return { x: e.x, y: e.y };
      if (!boxOf(e, artifacts, items)) throw this.unknown(e);
      return { id: e };
    };
    const from = end(a.from);
    const to = end(a.to);
    const item = await this.store.createItem(this.workspaceId, this.boardId, { type: 'arrow', from, to, ...(a.text ? { text: a.text } : {}) }, 'ai');
    return this.announce(item, `Created arrow ${item.id}`);
  }

  async updateItem(a: { id: string; text?: string; color?: ItemColor; x?: number; y?: number; w?: number; h?: number }): Promise<string> {
    const cur = await this.findItem(a.id);
    const patch: ItemPatch = {};
    if (a.text !== undefined) patch.text = a.text;
    if (cur.type === 'arrow') {
      if (a.color !== undefined || a.x !== undefined || a.y !== undefined || a.w !== undefined || a.h !== undefined) {
        throw new ToolError('Arrows only have text; to re-route one, delete it and add another.');
      }
    } else {
      if (a.color !== undefined) patch.color = a.color;
      if (a.x !== undefined || a.y !== undefined || a.w !== undefined || a.h !== undefined) {
        patch.frame = { x: a.x ?? cur.x, y: a.y ?? cur.y, w: a.w ?? cur.w, h: a.h ?? cur.h };
      }
    }
    const [item] = await this.store.updateItems(this.workspaceId, this.boardId, { [a.id]: patch });
    this.touch(cur.id, cur);
    this.events.items([item]);
    this.events.activity({ kind: 'updated', itemId: item.id, title: itemTitle(item) });
    return `Updated ${describeItem(item, { label: () => undefined })}`;
  }

  async markItemDone(id: string, resolution: string): Promise<string> {
    const cur = await this.findItem(id);
    if (cur.type === 'arrow') throw new ToolError('Only stickies and shapes can be marked done; arrows can\'t.');
    if (!resolution.trim()) throw new ToolError('resolution is empty; say in a few words what you did');
    const [item] = await this.store.updateItems(this.workspaceId, this.boardId, { [id]: { done: true, resolution } });
    this.touch(cur.id, cur);
    this.events.items([item]);
    this.events.activity({ kind: 'done', itemId: item.id, title: itemTitle(item) });
    return `Marked ${id} done.`;
  }

  async deleteItems(ids: string[]): Promise<string> {
    const { items } = await this.snapshot();
    const doomed = ids.map((id) => items.find((i) => i.id === id) ?? (() => { throw this.unknown(id); })());
    const { removed, updated } = await this.store.removeItems(this.workspaceId, this.boardId, ids);
    for (const id of removed) this.touch(id, items.find((i) => i.id === id)!);
    this.touchAttached(items, new Set(removed));
    this.events.items(updated, removed);
    for (const i of doomed) this.events.activity({ kind: 'deleted', itemId: i.id, title: itemTitle(i) });
    return `Deleted ${doomed.map((i) => i.id).join(', ')}.`;
  }
}
