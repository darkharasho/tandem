// Plain-file workspace store. Everything lives under one root directory so a
// workspace can be diffed, backed up or put in git:
//
//   <root>/
//     <workspaceId>/
//       workspace.json            name, timestamps, board list (ordered)
//       boards/<boardId>/
//         board.json              viewport, artifacts, notes
//     .trash/<id>-<timestamp>/    deleted workspaces/boards (never hard-deleted)
//
// No Electron imports, so it runs under plain Node in tests.

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  SCHEMA_VERSION,
  type Board,
  type Viewport,
  type Workspace,
  type WorkspaceSummary,
} from '../../shared/types';

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TRASH_DIR = '.trash';
const MAX_NAME = 120;

export class StoreError extends Error {
  constructor(
    public code: 'invalid_id' | 'invalid_name' | 'not_found' | 'corrupt',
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

  rename(id: string, name: string): Promise<Workspace> {
    const clean = cleanName(name);
    return this.withLock(id, async () => {
      const ws = await this.get(id);
      const next = { ...ws, name: clean, updatedAt: this.stamp() };
      await writeJsonAtomic(this.wsFile(id), next);
      return next;
    });
  }

  remove(id: string): Promise<void> {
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

  createBoard(wsId: string, name: string): Promise<Board> {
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
    return board;
  }

  renameBoard(wsId: string, boardId: string, name: string): Promise<Board> {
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
  removeBoard(wsId: string, boardId: string): Promise<Workspace> {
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

  saveViewport(wsId: string, boardId: string, viewport: Viewport): Promise<void> {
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
}
