// Plain-file workspace store. Everything lives under one root directory so a
// workspace can be diffed, backed up or put in git:
//
//   <root>/
//     <workspaceId>/
//       workspace.json            name, timestamps, board list (ordered)
//       boards/<boardId>/
//         board.json              viewport, artifact metadata, notes
//         artifacts/<artifactId>/
//           v1.html, v2.html …    one file per source version
//           layout.json           hand-placed diagram nodes (not versioned)
//         conversation.json       the board's conversation + agent session id
//     .trash/<id>-<timestamp>/    deleted workspaces/boards (never hard-deleted)
//
// No Electron imports, so it runs under plain Node in tests.

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  ARTIFACT_EXT,
  SCHEMA_VERSION,
  type Artifact,
  type ArtifactKind,
  type Frame,
  type NewArtifact,
  type Board,
  type Conversation,
  type Viewport,
  type Workspace,
  type WorkspaceSummary,
  type Note,
  type NoteAnchor,
  type NewNote,
  type NotePatch,
} from '../../shared/types';
import { cleanLayout, type DiagramLayout } from '../../shared/diagram';
import { cleanRun, newRun, parsePlan, serializePlan } from '../../shared/plan';
import type { PlanDoc, PlanRun } from '../../shared/types';

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TRASH_DIR = '.trash';
const MAX_NAME = 120;
/** Generous, but stops a runaway generation from writing gigabytes. */
export const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const MIN_SIZE = 80;
const MAX_MESSAGES = 500;
const MAX_SIZE = 8000;
const MAX_COORD = 1e6;

export class StoreError extends Error {
  constructor(
    public code: 'invalid_id' | 'invalid_name' | 'invalid_input' | 'not_found' | 'corrupt',
    message: string,
  ) {
    super(message);
    this.name = 'StoreError';
  }
}

function assertId(id: string): string {
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    throw new StoreError('invalid_id', `Invalid id: ${JSON.stringify(id)}`);
  }
  return id;
}

function cleanName(name: string): string {
  const n = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
  if (!n) throw new StoreError('invalid_name', 'Name must not be empty');
  return n.slice(0, MAX_NAME);
}

/** Readable, collision-resistant id: `<slug>-<6 hex>`. */
export function makeId(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const suffix = crypto.randomBytes(3).toString('hex');
  return slug ? `${slug}-${suffix}` : suffix;
}

function cleanFrame(f: Frame): Frame {
  const nums = [f?.x, f?.y, f?.w, f?.h];
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    throw new StoreError('invalid_input', 'Invalid artifact frame');
  }
  const clampSize = (n: number) => Math.round(Math.min(MAX_SIZE, Math.max(MIN_SIZE, n)));
  const clampCoord = (n: number) => Math.round(Math.min(MAX_COORD, Math.max(-MAX_COORD, n)));
  return { x: clampCoord(f.x), y: clampCoord(f.y), w: clampSize(f.w), h: clampSize(f.h) };
}

function checkSource(source: string): string {
  if (typeof source !== 'string') throw new StoreError('invalid_input', 'Artifact source must be text');
  if (Buffer.byteLength(source, 'utf8') > MAX_SOURCE_BYTES) {
    throw new StoreError('invalid_input', `Artifact source is larger than ${MAX_SOURCE_BYTES / 1024 / 1024} MB`);
  }
  return source;
}

const MAX_NOTE = 4000;
const MAX_NOTES = 500;

function clip(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t ? t.slice(0, max) : undefined;
}

export function cleanAnchor(a: NoteAnchor | undefined): NoteAnchor {
  const out: NoteAnchor = {};
  if (!a || typeof a !== 'object') return out;
  const nodeId = clip(a.nodeId, 200);
  const selector = clip(a.selector, 600);
  const textQuote = clip(a.textQuote, 300);
  const label = clip(a.label, 120);
  if (nodeId) out.nodeId = nodeId;
  if (selector) out.selector = selector;
  if (textQuote) out.textQuote = textQuote;
  if (label) out.label = label;
  const at = a.at;
  if (at && [at.x, at.y].every((n) => typeof n === 'number' && Number.isFinite(n))) {
    const f = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
    out.at = { x: f(at.x), y: f(at.y) };
  }
  const r = a.rect;
  if (r && [r.x, r.y, r.w, r.h].every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < MAX_COORD)) {
    out.rect = { x: Math.round(r.x), y: Math.round(r.y), w: Math.max(0, Math.round(r.w)), h: Math.max(0, Math.round(r.h)) };
  }
  return out;
}

function cleanBody(body: unknown): string {
  const b = typeof body === 'string' ? body.trim() : '';
  if (!b) throw new StoreError('invalid_input', 'Note must not be empty');
  if (b.length > MAX_NOTE) throw new StoreError('invalid_input', `Note is longer than ${MAX_NOTE} characters`);
  return b;
}

/** Plans are stored normalised, so every step has a stable id. */
function normalise(kind: ArtifactKind, source: string, run?: PlanRun): string {
  if (kind !== 'plan') return source;
  const r = parsePlan(source, Object.keys(run?.steps ?? {}));
  if (r.error !== undefined) throw new StoreError('invalid_input', `Invalid plan: ${r.error}`);
  return serializePlan(r.plan);
}

function checkKind(kind: ArtifactKind): ArtifactKind {
  if (typeof kind !== 'string' || !Object.hasOwn(ARTIFACT_EXT, kind)) throw new StoreError('invalid_input', `Unknown artifact kind: ${String(kind)}`);
  return kind;
}

async function writeTextAtomic(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmp, text, 'utf8');
  await fs.rename(tmp, file);
}

async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, file);
}

async function readJson<T>(file: string, what: string): Promise<T> {
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new StoreError('not_found', `${what} not found`);
    }
    throw err;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new StoreError('corrupt', `${what} is not valid JSON: ${file}`);
  }
}

export class WorkspaceStore {
  // Serialises writes per workspace so a rename racing a board create can't
  // clobber workspace.json.
  private locks = new Map<string, Promise<unknown>>();

  constructor(
    public readonly root: string,
    private now: () => Date = () => new Date(),
  ) {}

  private wsDir(id: string) {
    return path.join(this.root, assertId(id));
  }
  private wsFile(id: string) {
    return path.join(this.wsDir(id), 'workspace.json');
  }
  private boardDir(wsId: string, boardId: string) {
    return path.join(this.wsDir(wsId), 'boards', assertId(boardId));
  }
  private boardFile(wsId: string, boardId: string) {
    return path.join(this.boardDir(wsId, boardId), 'board.json');
  }
  private stamp() {
    return this.now().toISOString();
  }

  private withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.catch(() => undefined);
    this.locks.set(key, settled);
    void settled.then(() => {
      if (this.locks.get(key) === settled) this.locks.delete(key);
    });
    return next;
  }

  private async moveToTrash(dir: string, id: string): Promise<void> {
    const trash = path.join(this.root, TRASH_DIR);
    await fs.mkdir(trash, { recursive: true });
    const dest = path.join(trash, `${id}-${this.now().getTime()}-${crypto.randomBytes(2).toString('hex')}`);
    await fs.rename(dir, dest);
  }

  async list(): Promise<WorkspaceSummary[]> {
    await fs.mkdir(this.root, { recursive: true });
    const entries = await fs.readdir(this.root, { withFileTypes: true });
    const out: WorkspaceSummary[] = [];
    for (const e of entries) {
      if (!e.isDirectory() || !ID_RE.test(e.name)) continue;
      try {
        const ws = await this.get(e.name);
        out.push({ id: ws.id, name: ws.name, updatedAt: ws.updatedAt, boardCount: ws.boards.length });
      } catch (err) {
        // A stray folder or a half-written workspace shouldn't hide the rest.
        if (err instanceof StoreError) continue;
        throw err;
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async get(id: string): Promise<Workspace> {
    const ws = await readJson<Workspace>(this.wsFile(id), `Workspace ${id}`);
    if (ws.id !== id || !Array.isArray(ws.boards)) {
      throw new StoreError('corrupt', `Workspace ${id} has an unexpected shape`);
    }
    return ws;
  }

  /** Creates a workspace with one empty board, so it opens straight onto a canvas. */
  async create(name: string): Promise<Workspace> {
    const clean = cleanName(name);
    const id = makeId(clean);
    const at = this.stamp();
    const board = this.newBoard('Board 1', at);
    const ws: Workspace = {
      schemaVersion: SCHEMA_VERSION,
      id,
      name: clean,
      createdAt: at,
      updatedAt: at,
      boards: [{ id: board.id, name: board.name }],
    };
    await writeJsonAtomic(this.boardFile(id, board.id), board);
    await writeJsonAtomic(this.wsFile(id), ws);
    return ws;
  }

  async rename(id: string, name: string): Promise<Workspace> {
    const clean = cleanName(name);
    return this.withLock(id, async () => {
      const ws = await this.get(id);
      const next = { ...ws, name: clean, updatedAt: this.stamp() };
      await writeJsonAtomic(this.wsFile(id), next);
      return next;
    });
  }

  async remove(id: string): Promise<void> {
    return this.withLock(id, async () => {
      await this.get(id);
      await this.moveToTrash(this.wsDir(id), id);
    });
  }

  private newBoard(name: string, at: string): Board {
    return {
      schemaVersion: SCHEMA_VERSION,
      id: makeId(name),
      name,
      createdAt: at,
      updatedAt: at,
      viewport: { x: 0, y: 0, zoom: 1 },
      artifacts: [],
      notes: [],
    };
  }

  async createBoard(wsId: string, name: string): Promise<Board> {
    const clean = cleanName(name);
    return this.withLock(wsId, async () => {
      const ws = await this.get(wsId);
      const at = this.stamp();
      const board = this.newBoard(clean, at);
      await writeJsonAtomic(this.boardFile(wsId, board.id), board);
      await writeJsonAtomic(this.wsFile(wsId), {
        ...ws,
        updatedAt: at,
        boards: [...ws.boards, { id: board.id, name: board.name }],
      });
      return board;
    });
  }

  async getBoard(wsId: string, boardId: string): Promise<Board> {
    const board = await readJson<Board>(this.boardFile(wsId, boardId), `Board ${boardId}`);
    if (board.id !== boardId) throw new StoreError('corrupt', `Board ${boardId} has an unexpected shape`);
    const notes = Array.isArray(board.notes) ? board.notes : [];
    const artifacts = board.artifacts.map((a) => (a.kind === 'plan' && !a.plan ? { ...a, plan: newRun() } : a));
    return { ...board, notes, artifacts };
  }

  async renameBoard(wsId: string, boardId: string, name: string): Promise<Board> {
    const clean = cleanName(name);
    return this.withLock(wsId, async () => {
      const ws = await this.get(wsId);
      const board = await this.getBoard(wsId, boardId);
      const at = this.stamp();
      const next = { ...board, name: clean, updatedAt: at };
      await writeJsonAtomic(this.boardFile(wsId, boardId), next);
      await writeJsonAtomic(this.wsFile(wsId), {
        ...ws,
        updatedAt: at,
        boards: ws.boards.map((b) => (b.id === boardId ? { ...b, name: clean } : b)),
      });
      return next;
    });
  }

  /** Removes a board. The last board can't be removed; a workspace always has one. */
  async removeBoard(wsId: string, boardId: string): Promise<Workspace> {
    return this.withLock(wsId, async () => {
      const ws = await this.get(wsId);
      if (!ws.boards.some((b) => b.id === boardId)) throw new StoreError('not_found', `Board ${boardId} not found`);
      if (ws.boards.length === 1) throw new StoreError('invalid_id', 'A workspace needs at least one board');
      await this.moveToTrash(this.boardDir(wsId, boardId), `${wsId}--${boardId}`);
      const next = { ...ws, updatedAt: this.stamp(), boards: ws.boards.filter((b) => b.id !== boardId) };
      await writeJsonAtomic(this.wsFile(wsId), next);
      return next;
    });
  }

  async saveViewport(wsId: string, boardId: string, viewport: Viewport): Promise<void> {
    const { x, y, zoom } = viewport ?? ({} as Viewport);
    if (![x, y, zoom].every((n) => typeof n === 'number' && Number.isFinite(n)) || zoom <= 0) {
      throw new StoreError('invalid_name', 'Invalid viewport');
    }
    // Viewport saves don't bump updatedAt: panning around isn't an edit.
    return this.withLock(wsId, async () => {
      const board = await this.getBoard(wsId, boardId);
      await writeJsonAtomic(this.boardFile(wsId, boardId), { ...board, viewport: { x, y, zoom } });
    });
  }

  // ── Artifacts ────────────────────────────────────────────────────────────

  private artifactDir(wsId: string, boardId: string, artifactId: string) {
    return path.join(this.boardDir(wsId, boardId), 'artifacts', assertId(artifactId));
  }
  private sourceFile(wsId: string, boardId: string, a: Pick<Artifact, 'id' | 'kind'>, version: number) {
    if (!Number.isInteger(version) || version < 1) throw new StoreError('invalid_input', `Invalid version: ${version}`);
    return path.join(this.artifactDir(wsId, boardId, a.id), `v${version}.${ARTIFACT_EXT[a.kind]}`);
  }

  private async findArtifact(wsId: string, boardId: string, artifactId: string): Promise<{ board: Board; artifact: Artifact }> {
    assertId(artifactId);
    const board = await this.getBoard(wsId, boardId);
    const artifact = board.artifacts.find((a) => a.id === artifactId);
    if (!artifact) throw new StoreError('not_found', `Artifact ${artifactId} not found`);
    return { board, artifact };
  }

  private async writeBoard(wsId: string, board: Board): Promise<void> {
    await writeJsonAtomic(this.boardFile(wsId, board.id), board);
  }

  async createArtifact(wsId: string, boardId: string, input: NewArtifact): Promise<Artifact> {
    const kind = checkKind(input?.kind);
    const title = cleanName(input.title);
    const source = normalise(kind, checkSource(input.source));
    const frame = cleanFrame(input.frame);
    return this.withLock(wsId, async () => {
      const board = await this.getBoard(wsId, boardId);
      const at = this.stamp();
      const artifact: Artifact = { id: makeId(title), kind, title, version: 1, createdAt: at, updatedAt: at, ...frame };
      if (kind === 'plan') artifact.plan = newRun();
      await writeTextAtomic(this.sourceFile(wsId, boardId, artifact, 1), source);
      await this.writeBoard(wsId, { ...board, updatedAt: at, artifacts: [...board.artifacts, artifact] });
      return artifact;
    });
  }

  /** Reads one version of an artifact's source (the latest by default). */
  async readArtifactSource(wsId: string, boardId: string, artifactId: string, version?: number): Promise<{ artifact: Artifact; source: string }> {
    const { artifact } = await this.findArtifact(wsId, boardId, artifactId);
    const v = version ?? artifact.version;
    if (v > artifact.version) throw new StoreError('not_found', `Artifact ${artifactId} has no version ${v}`);
    try {
      return { artifact, source: await fs.readFile(this.sourceFile(wsId, boardId, artifact, v), 'utf8') };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new StoreError('not_found', `Artifact ${artifactId} v${v} is missing`);
      throw err;
    }
  }

  /**
   * Writes a new version; older versions stay on disk. With `amend`, rewrites
   * the latest version in place instead (several edits that make up one change).
   */
  async updateArtifactSource(wsId: string, boardId: string, artifactId: string, source: string, opts: { amend?: boolean } = {}): Promise<Artifact> {
    checkSource(source);
    return this.withLock(wsId, async () => {
      const { board, artifact } = await this.findArtifact(wsId, boardId, artifactId);
      const text = normalise(artifact.kind, source, artifact.plan);
      const at = this.stamp();
      const next = { ...artifact, version: opts.amend ? artifact.version : artifact.version + 1, updatedAt: at };
      await writeTextAtomic(this.sourceFile(wsId, boardId, next, next.version), text);
      await this.writeBoard(wsId, { ...board, updatedAt: at, artifacts: board.artifacts.map((a) => (a.id === artifactId ? next : a)) });
      return next;
    });
  }

  async renameArtifact(wsId: string, boardId: string, artifactId: string, title: string): Promise<Artifact> {
    const clean = cleanName(title);
    return this.withLock(wsId, async () => {
      const { board, artifact } = await this.findArtifact(wsId, boardId, artifactId);
      const next = { ...artifact, title: clean, updatedAt: this.stamp() };
      await this.writeBoard(wsId, { ...board, artifacts: board.artifacts.map((a) => (a.id === artifactId ? next : a)) });
      return next;
    });
  }

  /** Moves/resizes several artifacts at once. Unknown ids are ignored (they may have just been deleted). */
  async setArtifactFrames(wsId: string, boardId: string, frames: Record<string, Frame>): Promise<void> {
    const clean = Object.fromEntries(Object.entries(frames ?? {}).map(([id, f]) => [assertId(id), cleanFrame(f)]));
    return this.withLock(wsId, async () => {
      const board = await this.getBoard(wsId, boardId);
      // Layout changes aren't content edits, so updatedAt stays put.
      await this.writeBoard(wsId, {
        ...board,
        artifacts: board.artifacts.map((a) => (clean[a.id] ? { ...a, ...clean[a.id] } : a)),
      });
    });
  }

  // ── Plans ────────────────────────────────────────────────────────────────

  /** A plan's latest content and run state. */
  async readPlan(wsId: string, boardId: string, planId: string): Promise<{ artifact: Artifact; plan: PlanDoc; run: PlanRun }> {
    const { artifact, source } = await this.readArtifactSource(wsId, boardId, planId);
    if (artifact.kind !== 'plan') throw new StoreError('invalid_input', `${planId} is not a plan`);
    const r = parsePlan(source);
    if (r.error !== undefined) throw new StoreError('corrupt', `Plan ${planId} is unreadable: ${r.error}`);
    return { artifact, plan: r.plan, run: artifact.plan ?? newRun() };
  }

  /** Read-modify-write of a plan's run state (not a new version: progress isn't content). */
  async updatePlanRun(wsId: string, boardId: string, planId: string, fn: (run: PlanRun, plan: PlanDoc) => PlanRun): Promise<Artifact> {
    return this.withLock(wsId, async () => {
      const { plan, run } = await this.readPlan(wsId, boardId, planId);
      const board = await this.getBoard(wsId, boardId);
      const next = cleanRun(fn(structuredClone(run), plan));
      let out!: Artifact;
      const artifacts = board.artifacts.map((a) => (a.id === planId ? (out = { ...a, plan: next }) : a));
      await this.writeBoard(wsId, { ...board, artifacts });
      return out;
    });
  }

  /** The user's edits to a plan's steps. Amends the latest version (fiddling with steps isn't worth a version each). */
  async editPlan(wsId: string, boardId: string, planId: string, doc: PlanDoc): Promise<Artifact> {
    const { artifact } = await this.readPlan(wsId, boardId, planId);
    return this.updateArtifactSource(wsId, boardId, artifact.id, JSON.stringify(doc ?? {}), { amend: true });
  }

  /** Skip a step, or put it back to do. A running step can't be changed. */
  async setPlanStep(wsId: string, boardId: string, planId: string, stepId: string, status: 'todo' | 'skipped'): Promise<Artifact> {
    if (status !== 'todo' && status !== 'skipped') throw new StoreError('invalid_input', `Unknown step status: ${String(status)}`);
    return this.updatePlanRun(wsId, boardId, planId, (run, plan) => {
      if (!plan.steps.some((s) => s.id === stepId)) throw new StoreError('not_found', `Step ${stepId} not found`);
      const cur = run.steps[stepId];
      if (cur?.status === 'running') throw new StoreError('invalid_input', 'That step is running');
      // Keep the change record, so undoing a re-run step still restores to before its first run.
      run.steps[stepId] = { status, ...(cur?.changes ? { changes: cur.changes } : {}) };
      if (status === 'todo' && run.state === 'done') run.state = 'paused';
      return run;
    });
  }

  // ── Notes ────────────────────────────────────────────────────────────────

  async createNote(wsId: string, boardId: string, input: NewNote): Promise<Note> {
    const body = cleanBody(input?.body);
    const anchor = cleanAnchor(input?.anchor);
    return this.withLock(wsId, async () => {
      const { board, artifact } = await this.findArtifact(wsId, boardId, input.artifactId);
      const notes = board.notes ?? [];
      if (notes.length >= MAX_NOTES) throw new StoreError('invalid_input', 'This board has too many notes; delete some first');
      const at = this.stamp();
      const note: Note = {
        id: makeId('note'),
        artifactId: artifact.id,
        anchor,
        body,
        status: 'open',
        version: artifact.version,
        createdAt: at,
        updatedAt: at,
      };
      await this.writeBoard(wsId, { ...board, notes: [...notes, note] });
      return note;
    });
  }

  async updateNote(wsId: string, boardId: string, noteId: string, patch: NotePatch): Promise<Note> {
    assertId(noteId);
    const body = patch?.body !== undefined ? cleanBody(patch.body) : undefined;
    if (patch?.status !== undefined && patch.status !== 'open' && patch.status !== 'addressed') {
      throw new StoreError('invalid_input', `Unknown note status: ${String(patch.status)}`);
    }
    return this.withLock(wsId, async () => {
      const board = await this.getBoard(wsId, boardId);
      const notes = board.notes ?? [];
      const current = notes.find((n) => n.id === noteId);
      if (!current) throw new StoreError('not_found', `Note ${noteId} not found`);
      const next: Note = { ...current, updatedAt: this.stamp() };
      if (body !== undefined) next.body = body;
      if (patch.status) next.status = patch.status;
      // Reopening clears the AI's account; a new resolution replaces the old one.
      if (patch.status === 'open') delete next.resolution;
      const resolution = clip(patch.resolution, 400);
      if (resolution && next.status === 'addressed') next.resolution = resolution;
      await this.writeBoard(wsId, { ...board, notes: notes.map((n) => (n.id === noteId ? next : n)) });
      return next;
    });
  }

  async removeNote(wsId: string, boardId: string, noteId: string): Promise<void> {
    assertId(noteId);
    return this.withLock(wsId, async () => {
      const board = await this.getBoard(wsId, boardId);
      await this.writeBoard(wsId, { ...board, notes: (board.notes ?? []).filter((n) => n.id !== noteId) });
    });
  }

  // ── Conversation ─────────────────────────────────────────────────────────

  private conversationFile(wsId: string, boardId: string) {
    return path.join(this.boardDir(wsId, boardId), 'conversation.json');
  }

  async readConversation(wsId: string, boardId: string): Promise<Conversation> {
    await this.getBoard(wsId, boardId);
    try {
      const c = JSON.parse(await fs.readFile(this.conversationFile(wsId, boardId), 'utf8')) as Conversation;
      return { sessionId: typeof c.sessionId === 'string' ? c.sessionId : undefined, messages: Array.isArray(c.messages) ? c.messages : [] };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT' || err instanceof SyntaxError) return { messages: [] };
      throw err;
    }
  }

  /** Read-modify-write under the workspace lock. Keeps the most recent MAX_MESSAGES. */
  async updateConversation(wsId: string, boardId: string, fn: (c: Conversation) => Conversation): Promise<Conversation> {
    return this.withLock(wsId, async () => {
      const next = fn(await this.readConversation(wsId, boardId));
      const trimmed = { ...next, messages: next.messages.slice(-MAX_MESSAGES) };
      await writeJsonAtomic(this.conversationFile(wsId, boardId), trimmed);
      return trimmed;
    });
  }

  /** Hand-placed node positions for a diagram; empty when it has only automatic layout. */
  async readArtifactLayout(wsId: string, boardId: string, artifactId: string): Promise<DiagramLayout> {
    await this.findArtifact(wsId, boardId, artifactId);
    try {
      const raw = await fs.readFile(path.join(this.artifactDir(wsId, boardId, artifactId), 'layout.json'), 'utf8');
      return cleanLayout(JSON.parse(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT' || err instanceof SyntaxError) return {};
      throw err;
    }
  }

  async saveArtifactLayout(wsId: string, boardId: string, artifactId: string, layout: DiagramLayout): Promise<void> {
    const clean = cleanLayout(layout);
    if (Object.keys(clean).length > 2000) throw new StoreError('invalid_input', 'Layout has too many nodes');
    return this.withLock(wsId, async () => {
      const { artifact } = await this.findArtifact(wsId, boardId, artifactId);
      if (artifact.kind !== 'diagram') throw new StoreError('invalid_input', 'Only diagrams have a layout');
      await writeJsonAtomic(path.join(this.artifactDir(wsId, boardId, artifactId), 'layout.json'), clean);
    });
  }

  async removeArtifacts(wsId: string, boardId: string, artifactIds: string[]): Promise<void> {
    const ids = new Set((artifactIds ?? []).map(assertId));
    return this.withLock(wsId, async () => {
      const board = await this.getBoard(wsId, boardId);
      const doomed = board.artifacts.filter((a) => ids.has(a.id));
      if (doomed.length === 0) return;
      for (const a of doomed) {
        try {
          await this.moveToTrash(this.artifactDir(wsId, boardId, a.id), `${wsId}--${boardId}--${a.id}`);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        }
      }
      await this.writeBoard(wsId, {
        ...board,
        updatedAt: this.stamp(),
        artifacts: board.artifacts.filter((a) => !ids.has(a.id)),
        notes: (board.notes ?? []).filter((n) => !ids.has(n.artifactId)),
      });
    });
  }
}
