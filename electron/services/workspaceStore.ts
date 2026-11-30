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
//           history.json          who made each version and why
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
  type ArrowEnd,
  type ArrowItem,
  type BoardItem,
  type ItemAuthor,
  type ItemColor,
  type ItemPatch,
  type NewItem,
  type ShapeType,
  ITEM_COLORS,
  SHAPE_TYPES,
  type VersionInfo,
  type VersionOrigin,
} from '../../shared/types';
import { ITEM_MIN, MAX_ITEMS, MAX_ITEM_TEXT, STICKY_MIN, boxOf, freeEnds, isFramed } from '../../shared/items';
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

const checkVersion = (v: unknown): number => {
  if (!Number.isInteger(v) || (v as number) < 1) throw new StoreError('invalid_input', `Not a version number: ${String(v)}`);
  return v as number;
};
const cleanNote = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 160);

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

function cleanFrame(f: Frame, min: { w: number; h: number } = { w: MIN_SIZE, h: MIN_SIZE }): Frame {
  const nums = [f?.x, f?.y, f?.w, f?.h];
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    throw new StoreError('invalid_input', 'Invalid artifact frame');
  }
  const clampSize = (n: number, lo: number) => Math.round(Math.min(MAX_SIZE, Math.max(lo, n)));
  const clampCoord = (n: number) => Math.round(Math.min(MAX_COORD, Math.max(-MAX_COORD, n)));
  return { x: clampCoord(f.x), y: clampCoord(f.y), w: clampSize(f.w, min.w), h: clampSize(f.h, min.h) };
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
const MAX_REPLIES = 40;

function clip(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t ? t.slice(0, max) : undefined;
}


function cleanItemText(v: unknown): string {
  if (v === undefined) return '';
  if (typeof v !== 'string') throw new StoreError('invalid_input', 'Item text must be text');
  if (v.length > MAX_ITEM_TEXT) throw new StoreError('invalid_input', `Item text is longer than ${MAX_ITEM_TEXT} characters`);
  return v;
}

function cleanItemColor(v: unknown): ItemColor {
  if (v === undefined) return 'yellow';
  if (!ITEM_COLORS.includes(v as ItemColor)) throw new StoreError('invalid_input', `Unknown colour: ${String(v)}`);
  return v as ItemColor;
}

function cleanShapeType(v: unknown): ShapeType {
  if (!SHAPE_TYPES.includes(v as ShapeType)) throw new StoreError('invalid_input', `Unknown shape: ${String(v)}`);
  return v as ShapeType;
}

/** Shape-checks an arrow end; `exists` (when given) must accept attached ids. */
function cleanEnd(e: ArrowEnd, exists?: (id: string) => boolean): ArrowEnd {
  if (!e || typeof e !== 'object') throw new StoreError('invalid_input', 'Invalid arrow end');
  if ('id' in e) {
    const id = assertId(e.id);
    if (exists && !exists(id)) throw new StoreError('invalid_input', `Arrow end points at ${id}, which is not on this board`);
    return { id };
  }
  const p = e as { x: number; y: number } | undefined;
  if (!p || ![p.x, p.y].every((n) => typeof n === 'number' && Number.isFinite(n))) {
    throw new StoreError('invalid_input', 'Invalid arrow end');
  }
  const c = (n: number) => Math.round(Math.min(MAX_COORD, Math.max(-MAX_COORD, n)));
  return { x: c(p.x), y: c(p.y) };
}

type ItemBody = BoardItem extends infer T ? (T extends BoardItem ? Omit<T, 'id' | 'createdAt' | 'updatedAt' | 'by'> : never) : never;

function cleanItemInput(input: NewItem, exists: (id: string) => boolean): ItemBody {
  switch (input?.type) {
    case 'sticky':
      return { type: 'sticky', text: cleanItemText(input.text), color: cleanItemColor(input.color), ...cleanFrame(input.frame, STICKY_MIN) };
    case 'shape':
      return { type: 'shape', shape: cleanShapeType(input.shape), text: cleanItemText(input.text), color: cleanItemColor(input.color), ...cleanFrame(input.frame, ITEM_MIN) };
    case 'arrow': {
      const out: Omit<ArrowItem, 'id' | 'createdAt' | 'updatedAt' | 'by'> = { type: 'arrow', from: cleanEnd(input.from, exists), to: cleanEnd(input.to, exists) };
      if ('id' in out.from && 'id' in out.to && out.from.id === out.to.id) throw new StoreError('invalid_input', 'An arrow cannot start and end on the same thing');
      const text = cleanItemText(input.text);
      if (text) out.text = text;
      return out;
    }
    default:
      throw new StoreError('invalid_input', `Unknown item type: ${String((input as { type?: unknown })?.type)}`);
  }
}

/** Validates a whole stored item (for putItems). Arrow ends are shape-checked only. */
function cleanWholeItem(i: BoardItem): BoardItem {
  const id = assertId(i?.id);
  if (i.by !== 'you' && i.by !== 'ai') throw new StoreError('invalid_input', `Unknown author: ${String(i.by)}`);
  if (typeof i.createdAt !== 'string' || typeof i.updatedAt !== 'string') throw new StoreError('invalid_input', 'Item is missing timestamps');
  const asInput = (isFramed(i) ? { ...i, frame: { x: i.x, y: i.y, w: i.w, h: i.h } } : i) as unknown as NewItem;
  const body = cleanItemInput(asInput, () => true);
  const out = { id, createdAt: i.createdAt, updatedAt: i.updatedAt, by: i.by, ...body } as BoardItem;
  if (i.done) out.done = true;
  const resolution = clip(i.resolution, 400);
  if (resolution) out.resolution = resolution;
  return out;
}

/** A stored item, normalised; none if it is malformed. */
function cleanStoredItem(i: BoardItem): BoardItem[] {
  try {
    return [cleanWholeItem(i)];
  } catch {
    return [];
  }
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
        out.push({ id: ws.id, name: ws.name, updatedAt: ws.updatedAt, boardCount: ws.boards.length, ...(ws.folder ? { folder: ws.folder } : {}) });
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
  async create(name: string, folder?: string): Promise<Workspace> {
    const clean = cleanName(name);
    if (folder !== undefined && (typeof folder !== 'string' || !path.isAbsolute(folder))) {
      throw new StoreError('invalid_input', 'The project folder must be an absolute path');
    }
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
      ...(folder ? { folder: path.resolve(folder) } : {}),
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

  /** The workspace already linked to this folder, if any. */
  async findByFolder(folder: string): Promise<Workspace | null> {
    const want = path.resolve(folder);
    for (const w of await this.list()) {
      if (w.folder && path.resolve(w.folder) === want) return this.get(w.id);
    }
    return null;
  }

  async setAutoApproveShell(id: string, on: boolean): Promise<Workspace> {
    return this.withLock(id, async () => {
      const ws = await this.get(id);
      const next: Workspace = { ...ws, updatedAt: this.stamp() };
      if (on) next.autoApproveShell = true;
      else delete next.autoApproveShell;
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
      items: [],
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
    // Items are normalised (a missing text reads as ""), and damaged ones dropped, rather than breaking every reader.
    const items = Array.isArray(board.items) ? board.items.flatMap(cleanStoredItem) : [];
    return { ...board, notes, items, artifacts };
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

  private historyFile(wsId: string, boardId: string, artifactId: string) {
    return path.join(this.artifactDir(wsId, boardId, artifactId), 'history.json');
  }

  private async readHistory(wsId: string, boardId: string, artifactId: string): Promise<VersionInfo[]> {
    try {
      const raw = JSON.parse(await fs.readFile(this.historyFile(wsId, boardId, artifactId), 'utf8'));
      return Array.isArray(raw) ? raw.filter((e) => e && Number.isInteger(e.version) && typeof e.at === 'string') : [];
    } catch {
      return [];
    }
  }

  /** Notes who made a version. An amend keeps the version's original author and just moves its time. Call under the lock. */
  private async recordVersion(wsId: string, boardId: string, artifactId: string, version: number, at: string, origin: VersionOrigin): Promise<void> {
    const list = (await this.readHistory(wsId, boardId, artifactId)).filter((e) => e.version <= version);
    const prev = list.find((e) => e.version === version);
    const entry: VersionInfo = prev ? { ...prev, at } : { version, at, by: origin.by, ...(origin.note ? { note: cleanNote(origin.note) } : {}) };
    const next = [...list.filter((e) => e.version !== version), entry].sort((a, b) => a.version - b.version);
    await writeJsonAtomic(this.historyFile(wsId, boardId, artifactId), next);
  }

  /** The artifact's timeline, oldest first. Versions from before history.json existed fall back to the file's time. */
  async listVersions(wsId: string, boardId: string, artifactId: string): Promise<VersionInfo[]> {
    const { artifact } = await this.findArtifact(wsId, boardId, artifactId);
    const known = new Map((await this.readHistory(wsId, boardId, artifactId)).map((e) => [e.version, e]));
    const out: VersionInfo[] = [];
    for (let v = 1; v <= artifact.version; v++) {
      const e = known.get(v);
      if (e) {
        out.push({ version: v, at: e.at, ...(e.by ? { by: e.by } : {}), ...(e.note ? { note: e.note } : {}) });
        continue;
      }
      const st = await fs.stat(this.sourceFile(wsId, boardId, artifact, v)).catch(() => null);
      if (st) out.push({ version: v, at: st.mtime.toISOString() });
    }
    return out;
  }

  /** Makes an old version the latest again, as a new version. */
  async restoreVersion(wsId: string, boardId: string, artifactId: string, version: number): Promise<Artifact> {
    const { artifact, source } = await this.readArtifactSource(wsId, boardId, artifactId, checkVersion(version));
    if (version === artifact.version) return artifact;
    return this.updateArtifactSource(wsId, boardId, artifactId, source, { origin: { by: 'restore', note: `Restored v${version}` } });
  }

  /** Copies one version into a new card just right of the original (with its hand-placed layout). */
  async forkArtifact(wsId: string, boardId: string, artifactId: string, version: number): Promise<Artifact> {
    const { artifact, source } = await this.readArtifactSource(wsId, boardId, artifactId, checkVersion(version));
    const title = `${artifact.title} (v${version})`.slice(0, MAX_NAME);
    const frame = { x: artifact.x + artifact.w + 40, y: artifact.y, w: artifact.w, h: artifact.h };
    const fork = await this.createArtifact(wsId, boardId, { kind: artifact.kind, title, source, frame }, {
      by: 'you',
      note: `Forked from ${artifact.title} v${version}`,
    });
    const layout = await this.readArtifactLayout(wsId, boardId, artifactId);
    if (Object.keys(layout).length > 0) await this.saveArtifactLayout(wsId, boardId, fork.id, layout);
    return fork;
  }

  async createArtifact(wsId: string, boardId: string, input: NewArtifact, origin: VersionOrigin = { by: 'you' }): Promise<Artifact> {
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
      await this.recordVersion(wsId, boardId, artifact.id, 1, at, origin);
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
  async updateArtifactSource(
    wsId: string,
    boardId: string,
    artifactId: string,
    source: string,
    opts: { amend?: boolean; origin?: VersionOrigin } = {},
  ): Promise<Artifact> {
    checkSource(source);
    return this.withLock(wsId, async () => {
      const { board, artifact } = await this.findArtifact(wsId, boardId, artifactId);
      const text = normalise(artifact.kind, source, artifact.plan);
      const at = this.stamp();
      const next = { ...artifact, version: opts.amend ? artifact.version : artifact.version + 1, updatedAt: at };
      await writeTextAtomic(this.sourceFile(wsId, boardId, next, next.version), text);
      await this.recordVersion(wsId, boardId, artifactId, next.version, at, opts.origin ?? { by: 'you' });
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
      // Keep the change record and commit, so undoing a re-run step still restores to before its first run.
      run.steps[stepId] = { status, ...(cur?.changes ? { changes: cur.changes } : {}), ...(cur?.commit ? { commit: cur.commit } : {}) };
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
    const reply = patch?.reply !== undefined ? cleanBody(patch.reply) : undefined;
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
      if (reply !== undefined) {
        const earlier = current.resolution ? [{ by: 'ai' as const, text: current.resolution, at: current.updatedAt }] : [];
        next.thread = [...(current.thread ?? []), ...earlier, { by: 'user' as const, text: reply, at: next.updatedAt }].slice(-MAX_REPLIES);
        next.status = 'open';
        delete next.resolution;
      }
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

  // ── Board items (stickies, shapes, arrows) ───────────────────────────────

  /** Replaces arrow ends attached to `doomed` ids with the points they were drawn at. Call before removal. */
  private freeArrowEnds(board: Board, doomed: Set<string>, at: string): ArrowItem[] {
    const lookup = (id: string) => boxOf(id, board.artifacts, board.items);
    return freeEnds(board.items, doomed, lookup).map((a) => ({ ...a, updatedAt: at }));
  }

  async createItem(wsId: string, boardId: string, input: NewItem, by: ItemAuthor = 'you'): Promise<BoardItem> {
    return this.withLock(wsId, async () => {
      const board = await this.getBoard(wsId, boardId);
      if (board.items.length >= MAX_ITEMS) throw new StoreError('invalid_input', 'This board has too many items; delete some first');
      const exists = (id: string) => boxOf(id, board.artifacts, board.items) !== undefined;
      const body = cleanItemInput(input, exists);
      const at = this.stamp();
      const item = { id: makeId('item'), by: by === 'ai' ? 'ai' : 'you', createdAt: at, updatedAt: at, ...body } as BoardItem;
      await this.writeBoard(wsId, { ...board, updatedAt: at, items: [...board.items, item] });
      return item;
    });
  }

  async updateItems(wsId: string, boardId: string, patches: Record<string, ItemPatch>): Promise<BoardItem[]> {
    const entries = Object.entries(patches ?? {}).map(([id, p]) => [assertId(id), p] as const);
    return this.withLock(wsId, async () => {
      const board = await this.getBoard(wsId, boardId);
      const at = this.stamp();
      const exists = (id: string) => boxOf(id, board.artifacts, board.items) !== undefined;
      const next = new Map<string, BoardItem>();
      for (const [id, patch] of entries) {
        if (!patch || typeof patch !== 'object') throw new StoreError('invalid_input', `Invalid patch for ${id}`);
        const cur = board.items.find((i) => i.id === id);
        if (!cur) throw new StoreError('not_found', `Item ${id} not found`);
        const out = { ...cur, updatedAt: at } as BoardItem;
        if (patch.text !== undefined) out.text = cleanItemText(patch.text);
        if (out.type === 'arrow') {
          if (patch.frame !== undefined || patch.color !== undefined || patch.shape !== undefined) {
            throw new StoreError('invalid_input', 'Arrows have no frame, colour or shape');
          }
          const attachable = (e: ArrowEnd) => exists((e as { id: string }).id) && (e as { id: string }).id !== id;
          if (patch.from !== undefined) out.from = cleanEnd(patch.from, (x) => attachable({ id: x }));
          if (patch.to !== undefined) out.to = cleanEnd(patch.to, (x) => attachable({ id: x }));
          if (out.text === '') delete out.text;
        } else {
          if (patch.from !== undefined || patch.to !== undefined) throw new StoreError('invalid_input', 'Only arrows have ends');
          if (patch.color !== undefined) out.color = cleanItemColor(patch.color);
          if (patch.shape !== undefined) {
            if (out.type !== 'shape') throw new StoreError('invalid_input', 'Only shapes have a shape type');
            out.shape = cleanShapeType(patch.shape);
          }
          if (patch.frame !== undefined) Object.assign(out, cleanFrame(patch.frame, out.type === 'sticky' ? STICKY_MIN : ITEM_MIN));
        }
        if (patch.done !== undefined) {
          // Stored only when true, as on read.
          if (patch.done) out.done = true;
          else {
            delete out.done;
            delete out.resolution;
          }
        }
        const resolution = clip(patch.resolution, 400);
        if (resolution && out.done) out.resolution = resolution;
        next.set(id, out);
      }
      if (next.size === 0) return [];
      await this.writeBoard(wsId, { ...board, updatedAt: at, items: board.items.map((i) => next.get(i.id) ?? i) });
      return [...next.values()];
    });
  }

  async removeItems(wsId: string, boardId: string, ids: string[]): Promise<{ removed: string[]; updated: BoardItem[] }> {
    const want = new Set((ids ?? []).map(assertId));
    return this.withLock(wsId, async () => {
      const board = await this.getBoard(wsId, boardId);
      const removed = board.items.filter((i) => want.has(i.id)).map((i) => i.id);
      if (removed.length === 0) return { removed: [], updated: [] };
      const gone = new Set(removed);
      const at = this.stamp();
      const freed = this.freeArrowEnds(board, gone, at);
      const byId = new Map<string, BoardItem>(freed.map((a) => [a.id, a]));
      await this.writeBoard(wsId, {
        ...board,
        updatedAt: at,
        items: board.items.filter((i) => !gone.has(i.id)).map((i) => byId.get(i.id) ?? i),
        ...(board.order ? { order: board.order.filter((id) => !gone.has(id)) } : {}),
      });
      return { removed, updated: freed };
    });
  }

  /** The items putItems would accept, dropping malformed ones (for restoring stored undo data). */
  validItems(items: BoardItem[]): BoardItem[] {
    return items.filter((i) => cleanStoredItem(i).length > 0);
  }

  /** Upserts whole items verbatim (validated). Used to restore items on undo. */
  async putItems(wsId: string, boardId: string, items: BoardItem[]): Promise<void> {
    if (!Array.isArray(items)) throw new StoreError('invalid_input', 'Items must be a list');
    const clean = items.map(cleanWholeItem);
    return this.withLock(wsId, async () => {
      const board = await this.getBoard(wsId, boardId);
      const byId = new Map(clean.map((i) => [i.id, i]));
      const merged = board.items.map((i) => byId.get(i.id) ?? i);
      const have = new Set(board.items.map((i) => i.id));
      for (const [id, i] of byId) if (!have.has(id)) merged.push(i);
      if (merged.length > MAX_ITEMS) throw new StoreError('invalid_input', 'This board has too many items; delete some first');
      await this.writeBoard(wsId, { ...board, updatedAt: this.stamp(), items: merged });
    });
  }

  /** Saves the shared stacking order, dropping ids that no longer exist. */
  async saveOrder(wsId: string, boardId: string, order: string[]): Promise<void> {
    if (!Array.isArray(order)) throw new StoreError('invalid_input', 'Order must be a list');
    const ids = order.map(assertId);
    return this.withLock(wsId, async () => {
      const board = await this.getBoard(wsId, boardId);
      const live = new Set([...board.artifacts.map((a) => a.id), ...board.items.map((i) => i.id)]);
      const seen = new Set<string>();
      const kept = ids.filter((id) => live.has(id) && !seen.has(id) && seen.add(id));
      await this.writeBoard(wsId, { ...board, order: kept });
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
      const at = this.stamp();
      const gone = new Set(doomed.map((a) => a.id));
      const freed = new Map<string, BoardItem>(this.freeArrowEnds(board, gone, at).map((a) => [a.id, a]));
      await this.writeBoard(wsId, {
        ...board,
        updatedAt: at,
        artifacts: board.artifacts.filter((a) => !ids.has(a.id)),
        notes: (board.notes ?? []).filter((n) => !ids.has(n.artifactId)),
        items: board.items.map((i) => freed.get(i.id) ?? i),
        ...(board.order ? { order: board.order.filter((id) => !gone.has(id)) } : {}),
      });
    });
  }
}
