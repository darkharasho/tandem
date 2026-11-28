// What the agent can do to a board. Plain logic over the WorkspaceStore so it
// can be tested without the SDK; agentTools.ts wraps it as an MCP server.

import { ARTIFACT_EXT, type ActivityItem, type Artifact, type ArtifactKind, type Frame, type Note } from '../../../shared/types';
import { parseDiagram } from '../../../shared/diagram';
import { parsePlan, serializePlan, stepRun } from '../../../shared/plan';
import { CDN_ALLOWLIST } from '../artifactDocument';
import type { WorkspaceStore } from '../workspaceStore';

/** A mistake the model can fix: returned to it as a tool error, not thrown at the user. */
export class ToolError extends Error {}

export interface CanvasEvents {
  activity(item: ActivityItem): void;
  artifact(op: 'created' | 'updated', artifact: Artifact): void;
  removed(ids: string[]): void;
  note(note: Note): void;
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
  return `- note ${n.id} on ${on}${stale}; ${where.join(', ')}${status}:\n  ${n.body.replace(/\n/g, '\n  ')}`;
}

const DEFAULT_SIZE: Record<ArtifactKind, { w: number; h: number }> = {
  html: { w: 560, h: 420 },
  markdown: { w: 440, h: 380 },
  mermaid: { w: 560, h: 400 },
  diagram: { w: 760, h: 440 },
  plan: { w: 460, h: 420 },
};
const GAP = 64;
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

  constructor(
    private store: WorkspaceStore,
    private workspaceId: string,
    private boardId: string,
    private events: CanvasEvents,
    /** Shown on the versions this turn makes (e.g. the plan step). */
    private versionNote?: string,
  ) {}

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
    const frame = placeNext(await this.artifacts(), size);
    const a = await this.store.createArtifact(this.workspaceId, this.boardId, {
      kind: input.kind,
      title: input.title,
      source: input.source,
      frame,
    }, this.origin);
    this.revised.add(a.id);
    this.events.artifact('created', a);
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
  async proposePlan(input: { title: string; goal?: string; steps: { title: string; detail?: string }[] }): Promise<string> {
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
    await this.store.removeArtifacts(this.workspaceId, this.boardId, ids);
    this.events.removed(ids);
    for (const a of doomed) this.events.activity({ kind: 'deleted', artifactId: a.id, title: a.title });
    return `Deleted ${doomed.map((a) => `"${a.title}"`).join(', ')} (moved to the workspace trash).`;
  }
}
