import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BoardItem } from '../shared/types';
import { StoreError, WorkspaceStore, makeId } from '../electron/services/workspaceStore';
import { itemsBlock } from '../electron/services/agent/prompt';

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

describe('project folders', () => {
  it('links a workspace to a folder, finds it again and lists it', async () => {
    const ws = await store.create('repo', '/home/me/code/repo/');
    expect(ws.folder).toBe('/home/me/code/repo');
    expect((await store.findByFolder('/home/me/code/repo'))?.id).toBe(ws.id);
    expect(await store.findByFolder('/home/me/code/other')).toBeNull();
    expect((await store.list())[0].folder).toBe('/home/me/code/repo');
  });

  it('rejects a relative folder', async () => {
    await expect(store.create('x', 'code/repo')).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('toggles shell auto-approval', async () => {
    const ws = await store.create('repo', '/tmp/repo');
    expect((await store.setAutoApproveShell(ws.id, true)).autoApproveShell).toBe(true);
    expect((await store.get(ws.id)).autoApproveShell).toBe(true);
    expect('autoApproveShell' in (await store.setAutoApproveShell(ws.id, false))).toBe(false);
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
    await expect(store.saveViewport(ws.id, id, { x: NaN, y: 0, zoom: 1 })).rejects.toBeInstanceOf(StoreError);
    await expect(store.saveViewport(ws.id, id, { x: 0, y: 0, zoom: 0 })).rejects.toBeInstanceOf(StoreError);
  });

  it('leaves no temp files behind', async () => {
    const ws = await store.create('W');
    await store.saveViewport(ws.id, ws.boards[0].id, { x: 1, y: 1, zoom: 1 });
    const files = await fs.readdir(path.join(root, ws.id, 'boards', ws.boards[0].id));
    expect(files).toEqual(['board.json']);
  });
});

describe('artifacts', () => {
  const frame = { x: 10, y: 20, w: 400, h: 300 };

  async function setup() {
    const ws = await store.create('W');
    return { ws: ws.id, board: ws.boards[0].id };
  }

  it('creates an artifact with metadata in board.json and source in v1', async () => {
    const { ws, board } = await setup();
    const a = await store.createArtifact(ws, board, { kind: 'html', title: 'Counter', source: '<b>hi</b>', frame });
    expect(a).toMatchObject({ kind: 'html', title: 'Counter', version: 1, ...frame });
    expect((await store.getBoard(ws, board)).artifacts).toEqual([a]);
    const file = path.join(root, ws, 'boards', board, 'artifacts', a.id, 'v1.html');
    expect(await fs.readFile(file, 'utf8')).toBe('<b>hi</b>');
  });

  it('uses the right extension per kind', async () => {
    const { ws, board } = await setup();
    const md = await store.createArtifact(ws, board, { kind: 'markdown', title: 'Note', source: '# hi', frame });
    const mm = await store.createArtifact(ws, board, { kind: 'mermaid', title: 'Flow', source: 'graph TD; A-->B', frame });
    const dir = path.join(root, ws, 'boards', board, 'artifacts');
    expect(await fs.readdir(path.join(dir, md.id))).toEqual(['history.json', 'v1.md']);
    expect(await fs.readdir(path.join(dir, mm.id))).toEqual(['history.json', 'v1.mmd']);
  });

  it('keeps every version when the source changes', async () => {
    const { ws, board } = await setup();
    const a = await store.createArtifact(ws, board, { kind: 'html', title: 'A', source: 'one', frame });
    const b = await store.updateArtifactSource(ws, board, a.id, 'two');
    expect(b.version).toBe(2);
    expect((await store.readArtifactSource(ws, board, a.id)).source).toBe('two');
    expect((await store.readArtifactSource(ws, board, a.id, 1)).source).toBe('one');
    await expect(store.readArtifactSource(ws, board, a.id, 3)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('can amend the latest version instead of adding one', async () => {
    const { ws, board } = await setup();
    const a = await store.createArtifact(ws, board, { kind: 'html', title: 'A', source: 'one', frame });
    await store.updateArtifactSource(ws, board, a.id, 'two');
    const b = await store.updateArtifactSource(ws, board, a.id, 'two, refined', { amend: true });
    expect(b.version).toBe(2);
    expect(b.updatedAt > a.updatedAt).toBe(true);
    expect((await store.readArtifactSource(ws, board, a.id)).source).toBe('two, refined');
    expect((await store.readArtifactSource(ws, board, a.id, 1)).source).toBe('one');
  });

  it('clamps frames to sane sizes and rounds them', async () => {
    const { ws, board } = await setup();
    const a = await store.createArtifact(ws, board, { kind: 'html', title: 'A', source: '', frame: { x: 1.4, y: 2.6, w: 5, h: 99999 } });
    expect(a).toMatchObject({ x: 1, y: 3, w: 80, h: 8000 });
  });

  it('rejects bad input', async () => {
    const { ws, board } = await setup();
    await expect(store.createArtifact(ws, board, { kind: 'toString' as never, title: 'A', source: '', frame })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(store.createArtifact(ws, board, { kind: 'exe' as never, title: 'A', source: '', frame })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(store.createArtifact(ws, board, { kind: 'html', title: 'A', source: '', frame: { ...frame, x: NaN } })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(store.createArtifact(ws, board, { kind: 'html', title: 'A', source: 'x'.repeat(2 * 1024 * 1024 + 1), frame })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(store.readArtifactSource(ws, board, '../../x')).rejects.toMatchObject({ code: 'invalid_id' });
  });

  it('moves several artifacts at once without touching updatedAt', async () => {
    const { ws, board } = await setup();
    const a = await store.createArtifact(ws, board, { kind: 'html', title: 'A', source: '', frame });
    const b = await store.createArtifact(ws, board, { kind: 'html', title: 'B', source: '', frame });
    const before = await store.getBoard(ws, board);
    await store.setArtifactFrames(ws, board, { [a.id]: { x: 100, y: 100, w: 200, h: 200 }, [b.id]: { x: -50, y: 0, w: 300, h: 300 } });
    const after = await store.getBoard(ws, board);
    expect(after.artifacts.map(({ x, y, w, h }) => ({ x, y, w, h }))).toEqual([
      { x: 100, y: 100, w: 200, h: 200 },
      { x: -50, y: 0, w: 300, h: 300 },
    ]);
    expect(after.updatedAt).toBe(before.updatedAt);
  });

  it('renames', async () => {
    const { ws, board } = await setup();
    const a = await store.createArtifact(ws, board, { kind: 'html', title: 'A', source: '', frame });
    expect((await store.renameArtifact(ws, board, a.id, 'Better')).title).toBe('Better');
    expect((await store.getBoard(ws, board)).artifacts[0].title).toBe('Better');
  });

  it('removes artifacts into .trash, keeping the rest', async () => {
    const { ws, board } = await setup();
    const a = await store.createArtifact(ws, board, { kind: 'html', title: 'A', source: 'a', frame });
    const b = await store.createArtifact(ws, board, { kind: 'html', title: 'B', source: 'b', frame });
    await store.removeArtifacts(ws, board, [a.id, 'not-here']);
    expect((await store.getBoard(ws, board)).artifacts.map((x) => x.id)).toEqual([b.id]);
    const trash = await fs.readdir(path.join(root, '.trash'));
    expect(trash.some((t) => t.includes(a.id))).toBe(true);
  });
});

describe('diagram layout', () => {
  it('stores hand positions beside the versions and keeps them across revisions', async () => {
    const ws = await store.create('W');
    const board = ws.boards[0].id;
    const frame = { x: 0, y: 0, w: 400, h: 300 };
    const d = await store.createArtifact(ws.id, board, { kind: 'diagram', title: 'Flow', source: '{"nodes":[{"id":"a"}]}', frame });
    expect(await store.readArtifactLayout(ws.id, board, d.id)).toEqual({});
    await store.saveArtifactLayout(ws.id, board, d.id, { a: { x: 10.4, y: 20 }, bad: { x: NaN, y: 1 } } as never);
    await store.updateArtifactSource(ws.id, board, d.id, '{"nodes":[{"id":"a"},{"id":"b"}]}');
    expect(await store.readArtifactLayout(ws.id, board, d.id)).toEqual({ a: { x: 10, y: 20 } });
    const files = await fs.readdir(path.join(root, ws.id, 'boards', board, 'artifacts', d.id));
    expect(files.sort()).toEqual(['history.json', 'layout.json', 'v1.json', 'v2.json']);
  });

  it('refuses a layout for non-diagram artifacts', async () => {
    const ws = await store.create('W');
    const board = ws.boards[0].id;
    const h = await store.createArtifact(ws.id, board, { kind: 'html', title: 'H', source: '', frame: { x: 0, y: 0, w: 200, h: 200 } });
    await expect(store.saveArtifactLayout(ws.id, board, h.id, {})).rejects.toMatchObject({ code: 'invalid_input' });
  });
});

describe('conversation', () => {
  it('starts empty, appends, keeps the session id, and trims old messages', async () => {
    const ws = await store.create('W');
    const board = ws.boards[0].id;
    expect(await store.readConversation(ws.id, board)).toEqual({ messages: [] });
    const msg = (i: number) => ({ id: `m${i}`, role: 'user' as const, text: `hi ${i}`, at: 'now' });
    await store.updateConversation(ws.id, board, (c) => ({ ...c, sessionId: 'abc', messages: [...c.messages, msg(0)] }));
    const c = await store.readConversation(ws.id, board);
    expect(c.sessionId).toBe('abc');
    expect(c.messages).toEqual([msg(0)]);
    await store.updateConversation(ws.id, board, (c) => ({ ...c, messages: Array.from({ length: 520 }, (_, i) => msg(i)) }));
    const trimmed = await store.readConversation(ws.id, board);
    expect(trimmed.messages).toHaveLength(500);
    expect(trimmed.messages[0].id).toBe('m20');
  });

  it('treats a corrupt file as empty', async () => {
    const ws = await store.create('W');
    const board = ws.boards[0].id;
    await fs.writeFile(path.join(root, ws.id, 'boards', board, 'conversation.json'), '{nope');
    expect(await store.readConversation(ws.id, board)).toEqual({ messages: [] });
  });
});

describe('plans in the store', () => {
  it('normalises plan sources, starts as a draft, and edits in place', async () => {
    const s = new WorkspaceStore(await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-plan-')));
    const w = await s.create('W');
    const b = w.boards[0].id;
    const frame = { x: 0, y: 0, w: 300, h: 200 };
    await expect(s.createArtifact(w.id, b, { kind: 'plan', title: 'P', source: 'x', frame })).rejects.toThrow(/Invalid plan/);
    const p = await s.createArtifact(w.id, b, { kind: 'plan', title: 'P', source: '["a","b"]', frame });
    expect(p.plan).toEqual({ state: 'draft', steps: {} });
    expect(JSON.parse((await s.readArtifactSource(w.id, b, p.id)).source).steps[1]).toEqual({ id: 's2', title: 'b' });

    const edited = await s.editPlan(w.id, b, p.id, { steps: [{ id: 's2', title: 'b!' }, { id: '', title: 'new' }] });
    expect(edited.version).toBe(1);
    expect((await s.readPlan(w.id, b, p.id)).plan.steps).toEqual([{ id: 's2', title: 'b!' }, { id: 's1', title: 'new' }]);

    await s.setPlanStep(w.id, b, p.id, 's2', 'skipped');
    expect((await s.readPlan(w.id, b, p.id)).run.steps.s2.status).toBe('skipped');
    // s2 is gone from the plan but its status is remembered, so a new step doesn't inherit it.
    await s.editPlan(w.id, b, p.id, { steps: [{ id: 's1', title: 'new' }, { id: '', title: 'newer' }] });
    expect((await s.readPlan(w.id, b, p.id)).plan.steps.map((x) => x.id)).toEqual(['s1', 's3']);
    await expect(s.setPlanStep(w.id, b, p.id, 'zz', 'skipped')).rejects.toThrow(/not found/);
  });

  it('stores step files and checks in the source, and git results in the run', async () => {
    const s = new WorkspaceStore(await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-plan-')));
    const w = await s.create('W');
    const b = w.boards[0].id;
    const source = JSON.stringify({ steps: [{ title: 'Route', files: ['src/routes/checkout.tsx', '../nope'], checks: ['typecheck'] }] });
    const p = await s.createArtifact(w.id, b, { kind: 'plan', title: 'P', source, frame: { x: 0, y: 0, w: 300, h: 200 } });
    expect((await s.readPlan(w.id, b, p.id)).plan.steps[0]).toEqual({ id: 's1', title: 'Route', files: ['src/routes/checkout.tsx'], checks: ['typecheck'] });

    await s.updatePlanRun(w.id, b, p.id, (run) => ({
      ...run,
      state: 'running',
      branch: { name: 'tandem/p', base: 'main', baseCommit: 'abc1234' },
      steps: {
        s1: {
          status: 'done',
          commit: 'def5678',
          files: [{ path: 'src/routes/checkout.tsx', kind: 'added', added: 40, removed: 0 }],
          checks: [{ name: 'typecheck', command: 'npm run typecheck', status: 'pass', durationMs: 3100 }],
        },
      },
    }));
    // Survives a reload from disk.
    const { run } = await new WorkspaceStore(s.root).readPlan(w.id, b, p.id);
    expect(run.branch).toEqual({ name: 'tandem/p', base: 'main', baseCommit: 'abc1234' });
    expect(run.steps.s1).toMatchObject({ commit: 'def5678', files: [{ path: 'src/routes/checkout.tsx', kind: 'added', added: 40, removed: 0 }] });
    expect(run.steps.s1.checks).toEqual([{ name: 'typecheck', command: 'npm run typecheck', status: 'pass', durationMs: 3100 }]);
  });
});

describe('artifact history', () => {
  const frame = { x: 10, y: 20, w: 300, h: 200 };
  const setup = async () => {
    const ws = await store.create('History');
    const board = ws.boards[0].id;
    const a = await store.createArtifact(ws.id, board, { kind: 'markdown', title: 'Doc', source: 'one', frame }, { by: 'ai' });
    return { ws: ws.id, board, a };
  };

  it('records who made each version; amends keep the original author', async () => {
    const { ws, board, a } = await setup();
    await store.updateArtifactSource(ws, board, a.id, 'two', { origin: { by: 'ai', note: 'Step 1: Draft' } });
    await store.updateArtifactSource(ws, board, a.id, 'two, tweaked', { amend: true, origin: { by: 'you' } });
    await store.updateArtifactSource(ws, board, a.id, 'three');
    const v = await store.listVersions(ws, board, a.id);
    expect(v.map((x) => [x.version, x.by, x.note])).toEqual([
      [1, 'ai', undefined],
      [2, 'ai', 'Step 1: Draft'],
      [3, 'you', undefined],
    ]);
    expect(v[1].at > v[0].at).toBe(true);
  });

  it('falls back to file times for versions made before history was kept', async () => {
    const { ws, board, a } = await setup();
    await fs.rm(path.join(root, ws, 'boards', board, 'artifacts', a.id, 'history.json'));
    const v = await store.listVersions(ws, board, a.id);
    expect(v).toHaveLength(1);
    expect(v[0].by).toBeUndefined();
  });

  it('restores an old version as a new one', async () => {
    const { ws, board, a } = await setup();
    await store.updateArtifactSource(ws, board, a.id, 'two');
    const r = await store.restoreVersion(ws, board, a.id, 1);
    expect(r.version).toBe(3);
    expect((await store.readArtifactSource(ws, board, a.id)).source).toBe('one');
    expect((await store.listVersions(ws, board, a.id))[2]).toMatchObject({ by: 'restore', note: 'Restored v1' });
    await expect(store.restoreVersion(ws, board, a.id, 9)).rejects.toThrow(StoreError);
    await expect(store.restoreVersion(ws, board, a.id, 0)).rejects.toThrow(StoreError);
  });

  it('forks a version into a new card beside the original, with its layout', async () => {
    const ws = await store.create('Fork');
    const board = ws.boards[0].id;
    const d = await store.createArtifact(ws.id, board, {
      kind: 'diagram',
      title: 'Flow',
      source: JSON.stringify({ nodes: [{ id: 'a', label: 'A' }] }),
      frame,
    });
    await store.saveArtifactLayout(ws.id, board, d.id, { a: { x: 5, y: 6 } });
    const f = await store.forkArtifact(ws.id, board, d.id, 1);
    expect(f.id).not.toBe(d.id);
    expect(f).toMatchObject({ title: 'Flow (v1)', version: 1, x: 350, y: 20, w: 300, h: 200 });
    expect(await store.readArtifactLayout(ws.id, board, f.id)).toEqual({ a: { x: 5, y: 6 } });
    expect((await store.listVersions(ws.id, board, f.id))[0].note).toBe('Forked from Flow v1');
    expect((await store.getBoard(ws.id, board)).artifacts).toHaveLength(2);
  });
});

describe('board items', () => {
  const frame = { x: 100, y: 100, w: 200, h: 120 };
  let ws: string;
  let board: string;
  beforeEach(async () => {
    const w = await store.create('Items');
    ws = w.id;
    board = w.boards[0].id;
  });

  it('reads a board.json written without items or order', async () => {
    const a = await store.createArtifact(ws, board, { kind: 'markdown', title: 'Doc', source: '# hi', frame });
    const file = path.join(root, ws, 'boards', board, 'board.json');
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    delete raw.items;
    delete raw.order;
    await fs.writeFile(file, JSON.stringify(raw));
    const b = await store.getBoard(ws, board);
    expect(b.items).toEqual([]);
    expect(b.artifacts.map((x) => x.id)).toEqual([a.id]);
    expect(b.notes).toEqual([]);
  });

  it('normalises items read from board.json, dropping malformed ones', async () => {
    const good = await store.createItem(ws, board, { type: 'sticky', text: 'ok', frame });
    const file = path.join(root, ws, 'boards', board, 'board.json');
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    const { text: _t, ...noText } = good;
    raw.items.push({ ...noText, id: 'item-notext' }, { id: 'item-junk', type: 'blob' }, null);
    await fs.writeFile(file, JSON.stringify(raw));
    const items = (await store.getBoard(ws, board)).items;
    expect(items.map((i) => i.id)).toEqual([good.id, 'item-notext']);
    expect(items[0]).toEqual(good);
    expect(items[1]).toMatchObject({ text: '' });
    expect(() => itemsBlock(items, [])).not.toThrow();
  });

  it('rejects an arrow from a thing to itself', async () => {
    const s = await store.createItem(ws, board, { type: 'sticky', frame });
    await expect(store.createItem(ws, board, { type: 'arrow', from: { id: s.id }, to: { id: s.id } })).rejects.toMatchObject({ code: 'invalid_input' });
    expect((await store.getBoard(ws, board)).items).toHaveLength(1);
  });

  it('creates a sticky with defaults and a cleaned frame', async () => {
    const s = await store.createItem(ws, board, { type: 'sticky', frame: { x: 1.4, y: 2, w: 10, h: 10 } });
    expect(s).toMatchObject({ type: 'sticky', color: 'yellow', text: '', by: 'you', x: 1, y: 2, w: 120, h: 80 });
    expect(s.id).toMatch(/^item-[0-9a-f]{6}$/);
    expect((await store.getBoard(ws, board)).items).toEqual([s]);
  });

  it('clamps item frames to per-type minimums', async () => {
    const f = (w: number, h: number) => ({ x: 0, y: 0, w, h });
    expect(await store.createItem(ws, board, { type: 'shape', shape: 'rect', frame: f(60, 40) })).toMatchObject({ w: 60, h: 40 });
    const small = await store.createItem(ws, board, { type: 'shape', shape: 'rect', frame: f(50, 30) });
    expect(small).toMatchObject({ w: 60, h: 40 });
    expect(await store.createItem(ws, board, { type: 'sticky', frame: f(100, 60) })).toMatchObject({ w: 120, h: 80 });
    const [up] = await store.updateItems(ws, board, { [small.id]: { frame: f(10, 10) } });
    expect(up).toMatchObject({ w: 60, h: 40 });
  });

  it('rejects malformed arrow ends and null patches as invalid_input', async () => {
    await expect(store.createItem(ws, board, { type: 'arrow', from: null as never, to: { x: 1, y: 1 } })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(store.createItem(ws, board, { type: 'arrow', from: 5 as never, to: { x: 1, y: 1 } })).rejects.toMatchObject({ code: 'invalid_input' });
    const s = await store.createItem(ws, board, { type: 'sticky', frame });
    await expect(store.updateItems(ws, board, { [s.id]: null as never })).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('rejects bad input', async () => {
    await expect(store.createItem(ws, board, { type: 'sticky', text: 'x'.repeat(2001), frame })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(store.createItem(ws, board, { type: 'sticky', color: 'red' as never, frame })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(store.createItem(ws, board, { type: 'shape', shape: 'star' as never, frame })).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('rejects the 501st item', async () => {
    const file = path.join(root, ws, 'boards', board, 'board.json');
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    raw.items = Array.from({ length: 500 }, (_, i) => ({ id: `item-${i}`, type: 'sticky', text: '', color: 'yellow', by: 'you', createdAt: 'x', updatedAt: 'x', ...frame }));
    await fs.writeFile(file, JSON.stringify(raw));
    await expect(store.createItem(ws, board, { type: 'sticky', frame })).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('validates arrow ends', async () => {
    await expect(store.createItem(ws, board, { type: 'arrow', from: { id: 'nope' }, to: { x: 5, y: 5 } })).rejects.toMatchObject({ code: 'invalid_input' });
    const s = await store.createItem(ws, board, { type: 'sticky', frame });
    const ar = await store.createItem(ws, board, { type: 'arrow', from: { id: s.id }, to: { x: 500, y: 160 } }, 'ai');
    expect(ar).toMatchObject({ type: 'arrow', from: { id: s.id }, to: { x: 500, y: 160 }, by: 'ai' });
  });

  it('updates several items at once and done:false clears the resolution', async () => {
    const a = await store.createItem(ws, board, { type: 'sticky', frame });
    const b = await store.createItem(ws, board, { type: 'shape', shape: 'rect', frame });
    const out = await store.updateItems(ws, board, {
      [a.id]: { text: 'hello', frame: { x: 0, y: 0, w: 300, h: 300 }, done: true, resolution: 'did it' },
      [b.id]: { text: 'world', color: 'blue', shape: 'ellipse' },
    });
    expect(out).toHaveLength(2);
    const items = (await store.getBoard(ws, board)).items;
    expect(items[0]).toMatchObject({ text: 'hello', w: 300, done: true, resolution: 'did it' });
    expect(items[1]).toMatchObject({ text: 'world', color: 'blue', shape: 'ellipse' });
    await store.updateItems(ws, board, { [a.id]: { done: false } });
    const again = (await store.getBoard(ws, board)).items[0];
    expect(again.done).toBeUndefined();
    expect('resolution' in again).toBe(false);
    await expect(store.updateItems(ws, board, { 'item-missing': { text: 'x' } })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('rejects patches that do not fit the item type', async () => {
    const s = await store.createItem(ws, board, { type: 'sticky', frame });
    const ar = await store.createItem(ws, board, { type: 'arrow', from: { x: 0, y: 0 }, to: { x: 9, y: 9 } });
    await expect(store.updateItems(ws, board, { [s.id]: { from: { x: 1, y: 1 } } })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(store.updateItems(ws, board, { [ar.id]: { frame } })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(store.updateItems(ws, board, { [ar.id]: { to: { id: 'nope' } } })).rejects.toMatchObject({ code: 'invalid_input' });
    await store.updateItems(ws, board, { [ar.id]: { to: { id: s.id } } });
  });

  it('frees arrow ends when an item is removed', async () => {
    const s = await store.createItem(ws, board, { type: 'sticky', frame: { x: 0, y: 0, w: 100, h: 100 } });
    const t = await store.createItem(ws, board, { type: 'sticky', frame: { x: 400, y: 0, w: 100, h: 100 } });
    const ar = await store.createItem(ws, board, { type: 'arrow', from: { id: s.id }, to: { id: t.id } });
    const res = await store.removeItems(ws, board, [t.id]);
    expect(res.removed).toEqual([t.id]);
    expect(res.updated).toHaveLength(1);
    expect(res.updated[0]).toMatchObject({ id: ar.id, from: { id: s.id }, to: { x: 400, y: 50 } });
    expect((await store.getBoard(ws, board)).items.map((i) => i.id)).toEqual([s.id, ar.id]);
    const res2 = await store.removeItems(ws, board, [s.id, ar.id]);
    expect(res2.updated).toEqual([]);
    expect((await store.getBoard(ws, board)).items).toEqual([]);
  });

  it('frees arrow ends when an artifact is removed', async () => {
    const card = await store.createArtifact(ws, board, { kind: 'markdown', title: 'Card', source: 'x', frame: { x: 0, y: 0, w: 100, h: 100 } });
    const ar = await store.createItem(ws, board, { type: 'arrow', from: { x: 300, y: 50 }, to: { id: card.id } });
    await store.removeArtifacts(ws, board, [card.id]);
    const items = (await store.getBoard(ws, board)).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: ar.id, from: { x: 300, y: 50 }, to: { x: 100, y: 50 } });
  });

  it('putItems upserts validated items and saveOrder keeps only existing ids', async () => {
    const s = await store.createItem(ws, board, { type: 'sticky', frame });
    await store.putItems(ws, board, [{ ...s, text: 'restored' }]);
    expect((await store.getBoard(ws, board)).items[0]).toMatchObject({ id: s.id, text: 'restored' });
    await expect(store.putItems(ws, board, [{ ...s, color: 'red' } as unknown as BoardItem])).rejects.toMatchObject({ code: 'invalid_input' });
    const card = await store.createArtifact(ws, board, { kind: 'markdown', title: 'Card', source: 'x', frame });
    await store.saveOrder(ws, board, [card.id, 'ghost-1', s.id]);
    expect((await store.getBoard(ws, board)).order).toEqual([card.id, s.id]);
  });
});
