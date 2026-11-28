import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StoreError, WorkspaceStore, makeId } from '../electron/services/workspaceStore';

let root: string;
let store: WorkspaceStore;
let clock: number;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-store-'));
  clock = Date.UTC(2026, 10, 28, 12);
  store = new WorkspaceStore(root, () => new Date((clock += 1000)));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('makeId', () => {
  it('slugs the name and adds a random suffix', () => {
    expect(makeId('My Cool Project!')).toMatch(/^my-cool-project-[0-9a-f]{6}$/);
  });
  it('falls back to the suffix alone for names with no ascii', () => {
    expect(makeId('日本')).toMatch(/^[0-9a-f]{6}$/);
  });
});

describe('workspaces', () => {
  it('starts empty and creates the root', async () => {
    expect(await store.list()).toEqual([]);
    await expect(fs.stat(root)).resolves.toBeTruthy();
  });

  it('creates a workspace with one board on disk', async () => {
    const ws = await store.create('  Landing   page ');
    expect(ws.name).toBe('Landing page');
    expect(ws.boards).toHaveLength(1);
    const onDisk = JSON.parse(await fs.readFile(path.join(root, ws.id, 'workspace.json'), 'utf8'));
    expect(onDisk).toEqual(ws);
    const board = await store.getBoard(ws.id, ws.boards[0].id);
    expect(board).toMatchObject({ name: 'Board 1', artifacts: [], notes: [], viewport: { x: 0, y: 0, zoom: 1 } });
  });

  it('lists newest first and skips junk folders', async () => {
    const a = await store.create('A');
    const b = await store.create('B');
    await fs.mkdir(path.join(root, 'not-a-workspace'));
    await fs.mkdir(path.join(root, 'Has Spaces'));
    const list = await store.list();
    expect(list.map((w) => w.id)).toEqual([b.id, a.id]);
    expect(list[0]).toMatchObject({ name: 'B', boardCount: 1 });
  });

  it('renames and bumps updatedAt', async () => {
    const ws = await store.create('Old');
    const renamed = await store.rename(ws.id, 'New');
    expect(renamed.name).toBe('New');
    expect(renamed.updatedAt > ws.updatedAt).toBe(true);
    expect((await store.get(ws.id)).name).toBe('New');
  });

  it('removes into .trash instead of deleting', async () => {
    const ws = await store.create('Doomed');
    await store.remove(ws.id);
    expect(await store.list()).toEqual([]);
    const trashed = await fs.readdir(path.join(root, '.trash'));
    expect(trashed).toHaveLength(1);
    expect(trashed[0].startsWith(ws.id)).toBe(true);
  });

  it('rejects empty names', async () => {
    await expect(store.create('   ')).rejects.toMatchObject({ code: 'invalid_name' });
  });

  it('rejects ids that could escape the root', async () => {
    for (const bad of ['../etc', '..', 'a/b', '', '.trash', 'UPPER']) {
      await expect(store.get(bad)).rejects.toBeInstanceOf(StoreError);
    }
    await expect(store.getBoard('ok', '../../x')).rejects.toMatchObject({ code: 'invalid_id' });
  });

  it('reports a missing workspace as not_found', async () => {
    await expect(store.get('nope')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('reports corrupt json without crashing list()', async () => {
    const ws = await store.create('Fine');
    await fs.mkdir(path.join(root, 'broken'));
    await fs.writeFile(path.join(root, 'broken', 'workspace.json'), '{nope');
    await expect(store.get('broken')).rejects.toMatchObject({ code: 'corrupt' });
    expect((await store.list()).map((w) => w.id)).toEqual([ws.id]);
  });
});

describe('boards', () => {
  it('creates, renames and removes boards, keeping workspace.json in sync', async () => {
    const ws = await store.create('W');
    const b2 = await store.createBoard(ws.id, 'Ideas');
    expect((await store.get(ws.id)).boards.map((b) => b.name)).toEqual(['Board 1', 'Ideas']);

    await store.renameBoard(ws.id, b2.id, 'Sketches');
    expect((await store.getBoard(ws.id, b2.id)).name).toBe('Sketches');
    expect((await store.get(ws.id)).boards[1].name).toBe('Sketches');

    const after = await store.removeBoard(ws.id, b2.id);
    expect(after.boards).toHaveLength(1);
    await expect(store.getBoard(ws.id, b2.id)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('refuses to remove the last board', async () => {
    const ws = await store.create('W');
    await expect(store.removeBoard(ws.id, ws.boards[0].id)).rejects.toBeInstanceOf(StoreError);
  });

  it('serialises concurrent board creation without losing any', async () => {
    const ws = await store.create('W');
    await Promise.all(Array.from({ length: 8 }, (_, i) => store.createBoard(ws.id, `B${i}`)));
    expect((await store.get(ws.id)).boards).toHaveLength(9);
  });

  it('saves the viewport without bumping updatedAt', async () => {
    const ws = await store.create('W');
    const id = ws.boards[0].id;
    const before = await store.getBoard(ws.id, id);
    await store.saveViewport(ws.id, id, { x: 10, y: -20, zoom: 1.5 });
    const after = await store.getBoard(ws.id, id);
    expect(after.viewport).toEqual({ x: 10, y: -20, zoom: 1.5 });
    expect(after.updatedAt).toBe(before.updatedAt);
  });

  it('rejects a bad viewport', async () => {
    const ws = await store.create('W');
    const id = ws.boards[0].id;
    expect(() => store.saveViewport(ws.id, id, { x: NaN, y: 0, zoom: 1 })).toThrow(StoreError);
    expect(() => store.saveViewport(ws.id, id, { x: 0, y: 0, zoom: 0 })).toThrow(StoreError);
  });

  it('leaves no temp files behind', async () => {
    const ws = await store.create('W');
    await store.saveViewport(ws.id, ws.boards[0].id, { x: 1, y: 1, zoom: 1 });
    const files = await fs.readdir(path.join(root, ws.id, 'boards', ws.boards[0].id));
    expect(files).toEqual(['board.json']);
  });
});
