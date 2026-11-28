import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceStore } from '../electron/services/workspaceStore';
import { CanvasTools, ToolError, describeNote, htmlWarnings, placeNext } from '../electron/services/agent/canvasTools';

let root: string;
let store: WorkspaceStore;
let tools: CanvasTools;
let ws: string;
let board: string;
let events: string[];

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-tools-'));
  store = new WorkspaceStore(root);
  const w = await store.create('W');
  ws = w.id;
  board = w.boards[0].id;
  events = [];
  tools = new CanvasTools(store, ws, board, {
    activity: (i) => events.push(`${i.kind}:${i.title}`),
    artifact: (op, a) => events.push(`${op}:${a.id}`),
    removed: (ids) => events.push(`removed:${ids.join(',')}`),
    note: (n) => events.push(`note:${n.id}:${n.status}`),
  });
});
afterEach(() => fs.rm(root, { recursive: true, force: true }));

const idOf = (text: string) => text.match(/Created (\S+)/)![1];

describe('placeNext', () => {
  it('starts near the origin, then goes right of everything, top-aligned', () => {
    expect(placeNext([], { w: 300, h: 200 })).toEqual({ x: 80, y: 80, w: 300, h: 200 });
    expect(placeNext([{ x: 0, y: 50, w: 400, h: 300 }, { x: 100, y: -20, w: 500, h: 100 }], { w: 300, h: 200 })).toEqual({
      x: 664,
      y: -20,
      w: 300,
      h: 200,
    });
  });
});

describe('htmlWarnings', () => {
  it('flags blocked scripts, network and storage', () => {
    const w = htmlWarnings(
      '<script src="https://cdn.jsdelivr.net/npm/x"></script><script src="https://evil.example/x.js"></script><script>fetch("/a");localStorage.x=1</script>',
    );
    expect(w).toHaveLength(3);
    expect(w[0]).toContain('evil.example');
  });
  it('is quiet for self-contained HTML', () => {
    expect(htmlWarnings('<button onclick="go()">hi</button><script>function go(){}</script>')).toEqual([]);
  });
});

describe('CanvasTools', () => {
  it('creates, lists, reads and reports events', async () => {
    const out = await tools.create({ kind: 'markdown', title: 'Plan', source: '# Plan' });
    const id = idOf(out);
    expect(out).toContain('live on the board');
    expect(events).toEqual([`created:${id}`, 'created:Plan']);
    expect(await tools.list()).toContain(`${id} (markdown, v1) "Plan" at x=80 y=80`);
    expect(await tools.read(id)).toContain('# Plan');
  });

  it('places successive cards side by side', async () => {
    await tools.create({ kind: 'markdown', title: 'A', source: 'a', width: 300 });
    await tools.create({ kind: 'markdown', title: 'B', source: 'b' });
    const [a, b] = (await store.getBoard(ws, board)).artifacts;
    expect(b.x).toBe(a.x + a.w + 64);
    expect(b.y).toBe(a.y);
  });

  it('rejects invalid diagrams and passes warnings back to the model', async () => {
    await expect(tools.create({ kind: 'diagram', title: 'D', source: '{nope' })).rejects.toBeInstanceOf(ToolError);
    const out = await tools.create({ kind: 'diagram', title: 'D', source: JSON.stringify({ nodes: [{ id: 'a', shape: 'blob' }] }) });
    expect(out).toMatch(/Warnings[\s\S]*unknown shape/);
  });

  it('updates as a new version, optionally renaming', async () => {
    const id = idOf(await tools.create({ kind: 'html', title: 'W', source: '<p>1</p>' }));
    const nextTurn = new CanvasTools(store, ws, board, { activity: () => {}, artifact: () => {}, removed: () => {}, note: () => {} });
    const out = await nextTurn.update({ id, source: '<p>2</p>', title: 'Widget' });
    expect(out).toContain('v2');
    expect(out).toContain('"Widget"');
    expect((await store.readArtifactSource(ws, board, id)).source).toBe('<p>2</p>');
  });

  it('makes one version per turn however many edits it takes', async () => {
    const id = idOf(await tools.create({ kind: 'html', title: 'W', source: '<p>a</p>' }));
    await tools.edit({ id, old_string: 'a', new_string: 'b' });
    expect((await store.getBoard(ws, board)).artifacts[0].version).toBe(1); // still writing v1 this turn
    const nextTurn = new CanvasTools(store, ws, board, { activity: () => {}, artifact: () => {}, removed: () => {}, note: () => {} });
    await nextTurn.edit({ id, old_string: 'b', new_string: 'c' });
    await nextTurn.edit({ id, old_string: 'c', new_string: 'd' });
    await nextTurn.update({ id, source: '<p>e</p>' });
    const a = (await store.getBoard(ws, board)).artifacts[0];
    expect(a.version).toBe(2);
    expect((await store.readArtifactSource(ws, board, id, 1)).source).toBe('<p>b</p>');
    expect((await store.readArtifactSource(ws, board, id, 2)).source).toBe('<p>e</p>');
  });

  it('edits by exact replacement, refusing ambiguous or missing matches', async () => {
    const id = idOf(await tools.create({ kind: 'html', title: 'W', source: '<b>a</b><b>a</b><i>x</i>' }));
    await expect(tools.edit({ id, old_string: 'zzz', new_string: 'y' })).rejects.toThrow(/not found/);
    await expect(tools.edit({ id, old_string: '<b>a</b>', new_string: 'y' })).rejects.toThrow(/matches 2 places/);
    await tools.edit({ id, old_string: '<i>x</i>', new_string: '<i>$&y</i>' }); // `$&` must stay literal
    expect((await store.readArtifactSource(ws, board, id)).source).toBe('<b>a</b><b>a</b><i>$&y</i>');
    await tools.edit({ id, old_string: '<b>a</b>', new_string: '<b>b</b>', replace_all: true });
    expect((await store.readArtifactSource(ws, board, id)).source).toBe('<b>b</b><b>b</b><i>$&y</i>');
  });

  it('gives a helpful error for unknown ids', async () => {
    await tools.create({ kind: 'markdown', title: 'Only', source: 'x' });
    await expect(tools.read('ghost')).rejects.toThrow(/Existing ids: only-/);
  });

  it('renames and deletes with events', async () => {
    const id = idOf(await tools.create({ kind: 'markdown', title: 'A', source: 'x' }));
    await tools.rename(id, 'B');
    expect(await tools.remove([id])).toContain('"B"');
    expect(events.slice(-4)).toEqual([`updated:${id}`, 'renamed:B', `removed:${id}`, 'deleted:B']);
    expect((await store.getBoard(ws, board)).artifacts).toEqual([]);
  });
});

describe('notes', () => {
  it('lists open notes with their anchors and resolves them', async () => {
    const id = idOf(await tools.create({ kind: 'html', title: 'Calc', source: '<p id="t">Total</p>' }));
    const n = await store.createNote(ws, board, { artifactId: id, body: 'Make it bold', anchor: { selector: '#t', textQuote: 'Total', label: '“Total”' } });
    const listed = await tools.listNotes();
    expect(listed).toContain(n.id);
    expect(listed).toContain('`#t`');
    expect(listed).toContain('near the text "Total"');
    expect(listed).toContain('Make it bold');
    expect(await tools.resolveNote(n.id, 'Bolded the total')).toContain('addressed');
    expect(events).toContain(`note:${n.id}:addressed`);
    expect(await tools.listNotes()).toBe('There are no open notes.');
    expect(await tools.listNotes('all')).toContain('[addressed: Bolded the total]');
  });

  it('rejects unknown notes and empty summaries', async () => {
    const id = idOf(await tools.create({ kind: 'html', title: 'Calc', source: '<p>x</p>' }));
    const n = await store.createNote(ws, board, { artifactId: id, body: 'x', anchor: {} });
    await expect(tools.resolveNote('nope', 'x')).rejects.toBeInstanceOf(ToolError);
    await expect(tools.resolveNote(n.id, '  ')).rejects.toBeInstanceOf(ToolError);
  });

  it('describes whole-card and stale notes', () => {
    const n = { id: 'n1', artifactId: 'a', anchor: {}, body: 'line1\nline2', status: 'open' as const, version: 1, createdAt: '', updatedAt: '' };
    const d = describeNote(n, { id: 'a', title: 'A', version: 3 });
    expect(d).toContain('about the whole artifact');
    expect(d).toContain('pinned on v1, now v3');
    expect(d).toContain('line1\n  line2');
  });
});


describe('plan tools', () => {
  it('proposes a plan, records step outcomes and queues a run', async () => {
    const started: string[] = [];
    const t = new CanvasTools(store, ws, board, {
      activity: () => {},
      artifact: (op, a) => events.push(`${op}:${a.id}:${a.plan?.state}`),
      removed: () => {},
      note: () => {},
      startPlan: (id) => started.push(id),
    });
    const res = await t.proposePlan({ title: 'Plan: thing', goal: 'Do it', steps: [{ title: 'One' }, { title: 'Two', detail: 'more' }] });
    expect(res).toContain('Step ids: 1. s1, 2. s2');
    const id = idOf(res);
    expect(events).toContain(`created:${id}:draft`);
    expect(await t.list()).toContain('(plan, v1)');

    await expect(t.updatePlanStep({ plan_id: id, step_id: 'nope', status: 'done', summary: 'x' })).rejects.toThrow(/No step "nope"/);
    await t.updatePlanStep({ plan_id: id, step_id: 's1', status: 'done', summary: 'Made one' });
    expect((await store.readPlan(ws, board, id)).run.steps.s1).toMatchObject({ status: 'done', summary: 'Made one' });

    await t.startPlan(id);
    expect(started).toEqual([id]);
    // A plan step's tools have no startPlan.
    await expect(tools.startPlan(id)).rejects.toThrow(/conversation turn/);
  });

  it('rejects malformed plan sources', async () => {
    await expect(tools.create({ kind: 'plan', title: 'P', source: '{"steps": []}' })).rejects.toThrow(/Invalid plan/);
  });
});
