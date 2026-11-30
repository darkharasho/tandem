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
    items: (items, removed) => events.push(`items:${items.map((i) => i.id).join(',')}${removed ? `;removed:${removed.join(',')}` : ''}`),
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
    const nextTurn = new CanvasTools(store, ws, board, { activity: () => {}, artifact: () => {}, removed: () => {}, note: () => {}, items: () => {} });
    const out = await nextTurn.update({ id, source: '<p>2</p>', title: 'Widget' });
    expect(out).toContain('v2');
    expect(out).toContain('"Widget"');
    expect((await store.readArtifactSource(ws, board, id)).source).toBe('<p>2</p>');
  });

  it('makes one version per turn however many edits it takes', async () => {
    const id = idOf(await tools.create({ kind: 'html', title: 'W', source: '<p>a</p>' }));
    await tools.edit({ id, old_string: 'a', new_string: 'b' });
    expect((await store.getBoard(ws, board)).artifacts[0].version).toBe(1); // still writing v1 this turn
    const nextTurn = new CanvasTools(store, ws, board, { activity: () => {}, artifact: () => {}, removed: () => {}, note: () => {}, items: () => {} });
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

  it('shows the back-and-forth after the note, oldest first', () => {
    const n = {
      id: 'n1', artifactId: 'a', anchor: {}, body: 'make it blue', status: 'open' as const, version: 1, createdAt: '', updatedAt: '',
      thread: [{ by: 'ai' as const, text: 'Made the header blue', at: '' }, { by: 'user' as const, text: 'the buttons\ntoo', at: '' }],
    };
    expect(describeNote(n, { id: 'a', title: 'A', version: 1 })).toContain('make it blue\n  You replied: Made the header blue\n  User replied: the buttons\n    too');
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
      items: () => {},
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

describe('item tools', () => {
  const card = async () => {
    const id = idOf(await tools.create({ kind: 'markdown', title: 'Card', source: 'c' }));
    return (await store.getBoard(ws, board)).artifacts.find((a) => a.id === id)!;
  };
  const items = async () => (await store.getBoard(ws, board)).items;
  const itemId = (text: string) => text.match(/(item-[\w-]+)/)![1];

  it('adds a sticky right of its target and announces it', async () => {
    const c = await card();
    events.length = 0;
    const out = await tools.addSticky({ text: 'Q?', near: c.id });
    const [s] = await items();
    expect(s).toMatchObject({ type: 'sticky', by: 'ai', text: 'Q?', x: c.x + c.w + 24, y: c.y, w: 200, h: 200 });
    expect(out).toContain(s.id);
    expect(events).toEqual([`items:${s.id}`, 'created:Sticky "Q?"']);
  });

  it('stacks a second sticky below the first', async () => {
    const c = await card();
    await tools.addSticky({ text: 'one', near: c.id });
    await tools.addSticky({ text: 'two', near: c.id });
    const [a, b] = (await items()) as { x: number; y: number; h: number }[];
    expect(b.x).toBe(a.x);
    expect(b.y).toBe(a.y + a.h + 24);
  });

  it('adds a shape with default size', async () => {
    await tools.addShape({ shape: 'diamond', text: 'ok?' });
    expect((await items())[0]).toMatchObject({ type: 'shape', shape: 'diamond', w: 160, h: 100, by: 'ai' });
    expect(events).toContain('created:Shape "ok?"');
  });

  it('adds arrows, validating ids', async () => {
    const c = await card();
    const s = itemId(await tools.addSticky({ text: 'a', near: c.id }));
    await tools.addArrow({ from: s, to: { x: 10, y: 20 } });
    expect((await items()).find((i) => i.type === 'arrow')).toMatchObject({ from: { id: s }, to: { x: 10, y: 20 } });
    await expect(tools.addArrow({ from: 'nope', to: c.id })).rejects.toThrow(/list_items/);
  });

  it('rejects unknown ids', async () => {
    await expect(tools.updateItem({ id: 'nope', text: 'x' })).rejects.toBeInstanceOf(ToolError);
    await expect(tools.markItemDone('nope', 'x')).rejects.toBeInstanceOf(ToolError);
    await expect(tools.addSticky({ text: 'x', near: 'nope' })).rejects.toThrow(/list_items/);
  });

  it('updates an item, moving only the given coordinates', async () => {
    const s = itemId(await tools.addSticky({ text: 'a', x: 10, y: 20 }));
    await tools.updateItem({ id: s, text: 'b', x: 50 });
    expect((await items())[0]).toMatchObject({ text: 'b', x: 50, y: 20, w: 200 });
  });

  it('marks done with a resolution and lists it', async () => {
    const s = itemId(await tools.addSticky({ text: 'big', x: 0, y: 0 }));
    events.length = 0;
    await tools.markItemDone(s, 'Made totals bigger');
    expect((await items())[0]).toMatchObject({ done: true, resolution: 'Made totals bigger' });
    expect(events).toContain('done:Sticky "big"');
    expect(await tools.listItems()).toContain('[done: Made totals bigger]');
  });

  it('deletes items and reports removal', async () => {
    const s = itemId(await tools.addSticky({ text: 'x', x: 0, y: 0 }));
    events.length = 0;
    await tools.deleteItems([s]);
    expect(await items()).toEqual([]);
    expect(events).toContain(`items:;removed:${s}`);
    expect(events).toContain('deleted:Sticky "x"');
  });

  it('lists framed items with their position and size', async () => {
    await tools.addSticky({ text: 'a', x: 10, y: 20 });
    await tools.addShape({ shape: 'rect', x: 300, y: 40, w: 180, h: 90 });
    const out = await tools.listItems();
    expect(out).toContain('at 10,20, 200×200');
    expect(out).toContain('at 300,40, 180×90');
  });

  it('will not mark an arrow done', async () => {
    const s = itemId(await tools.addSticky({ text: 'a', x: 0, y: 0 }));
    const a = itemId(await tools.addArrow({ from: s, to: { x: 500, y: 500 } }));
    await expect(tools.markItemDone(a, 'ok')).rejects.toBeInstanceOf(ToolError);
    expect((await items()).find((i) => i.id === a)?.done).toBeUndefined();
  });

  it('records only what its own item tools changed, each with its first before-state', async () => {
    const mine = await store.createItem(ws, board, { type: 'sticky', text: 'mine', frame: { x: 0, y: 0, w: 200, h: 200 } }, 'you');
    const art = await store.createArtifact(ws, board, { kind: 'markdown', title: 'T', source: '# t', frame: { x: 600, y: 0, w: 300, h: 200 } });
    const arrow = await store.createItem(ws, board, { type: 'arrow', from: { id: mine.id }, to: { id: art.id } }, 'you');
    const user = await store.createItem(ws, board, { type: 'sticky', text: 'user', frame: { x: 0, y: 400, w: 200, h: 200 } }, 'you');
    const s = itemId(await tools.addSticky({ text: 'ai', x: 0, y: 800 }));
    await tools.updateItem({ id: s, text: 'ai 2' });
    await tools.updateItem({ id: mine.id, text: 'edited' });
    await tools.markItemDone(mine.id, 'ok');
    await store.updateItems(ws, board, { [user.id]: { text: 'user edit' } });
    await tools.remove([art.id]);
    expect(tools.itemChanges).toEqual([
      { id: s, before: null },
      { id: mine.id, before: mine },
      { id: arrow.id, before: arrow },
    ]);
  });

  it('records the item it deletes and the arrows that deletion frees', async () => {
    const a = itemId(await tools.addSticky({ text: 'a', x: 0, y: 0 }));
    const user = await store.createItem(ws, board, { type: 'sticky', text: 'u', frame: { x: 600, y: 0, w: 200, h: 200 } }, 'you');
    const arrow = await store.createItem(ws, board, { type: 'arrow', from: { id: user.id }, to: { x: 900, y: 900 } }, 'you');
    await tools.deleteItems([user.id]);
    expect(tools.itemChanges).toEqual([
      { id: a, before: null },
      { id: user.id, before: user },
      { id: arrow.id, before: arrow },
    ]);
  });
});

describe('frame reservations', () => {
  let drafts: (string | undefined)[];
  let t: CanvasTools;
  beforeEach(() => {
    drafts = [];
    t = new CanvasTools(store, ws, board, {
      activity: () => {},
      artifact: (_op, _a, draftId) => drafts.push(draftId),
      removed: () => {},
      note: () => {},
      items: () => {},
    });
  });
  const html = { w: 560, h: 420 };
  const created = async (text: string) => (await store.getBoard(ws, board)).artifacts.find((a) => a.id === idOf(text))!;

  it('create lands on the reserved frame', async () => {
    await tools.create({ kind: 'html', title: 'First', source: '<p>1</p>' });
    const f = await t.reserve('d1', 'markdown');
    const a = await created(await t.create({ kind: 'markdown', title: 'A', source: '# a' }));
    expect({ x: a.x, y: a.y }).toEqual({ x: f.x, y: f.y });
    expect(drafts).toEqual(['d1']);
  });

  it("two reservations don't overlap and are used in order", async () => {
    const d1 = await t.reserve('d1', 'html');
    const d2 = await t.reserve('d2', 'html');
    expect(d2.x).toBeGreaterThanOrEqual(d1.x + d1.w);
    const a1 = await created(await t.create({ kind: 'html', title: 'A', source: '<p>a</p>' }));
    const a2 = await created(await t.create({ kind: 'html', title: 'B', source: '<p>b</p>' }));
    expect([a1.x, a2.x]).toEqual([d1.x, d2.x]);
    expect(drafts).toEqual(['d1', 'd2']);
  });

  it('reserve is idempotent per draft', async () => {
    const a = await t.reserve('d1', 'html');
    const after = await t.peekFrame(html);
    expect(await t.reserve('d1', 'html')).toEqual(a);
    expect(await t.peekFrame(html)).toEqual(after);
  });

  it('a released reservation frees its spot', async () => {
    const before = await t.peekFrame(html);
    await t.reserve('d1', 'html');
    expect(await t.peekFrame(html)).not.toEqual(before);
    t.release('d1');
    expect(await t.peekFrame(html)).toEqual(before);
  });

  it('a failed create keeps the reservation for release', async () => {
    const before = await t.peekFrame(html);
    await t.reserve('d1', 'diagram');
    await expect(t.create({ kind: 'diagram', title: 'D', source: 'not json' })).rejects.toBeInstanceOf(ToolError);
    expect(await t.peekFrame(html)).not.toEqual(before);
    t.release('d1');
    expect(await t.peekFrame(html)).toEqual(before);
  });

  it('holds a spot until its card is stored, while the next draft is placed', async () => {
    const d1 = await t.reserve('d1', 'markdown');
    // The SDK runs a tool as soon as its input is complete, while the next call is still streaming.
    const creating = t.create({ kind: 'markdown', title: 'A', source: '# a' });
    const d2 = await t.reserve('d2', 'markdown');
    await creating;
    expect(d2.x).toBeGreaterThanOrEqual(d1.x + d1.w);
    const b = await created(await t.create({ kind: 'markdown', title: 'B', source: '# b' }));
    expect(b.x).toBe(d2.x);
  });

  it('a card lands on the draft with its title, whatever order they run in', async () => {
    const d1 = await t.reserve('d1', 'markdown');
    t.nameReservation('d1', 'A');
    const d2 = await t.reserve('d2', 'markdown');
    t.nameReservation('d2', 'B');
    const b = await created(await t.create({ kind: 'markdown', title: 'B', source: '# b' }));
    expect(b.x).toBe(d2.x);
    const a = await created(await t.create({ kind: 'markdown', title: 'A', source: '# a' }));
    expect(a.x).toBe(d1.x);
    expect(drafts).toEqual(['d2', 'd1']);
  });

  it("a failed card's spot isn't given to the next one", async () => {
    await t.reserve('d1', 'diagram');
    t.nameReservation('d1', 'Bad');
    const d2 = await t.reserve('d2', 'markdown');
    t.nameReservation('d2', 'Good');
    await expect(t.create({ kind: 'diagram', title: 'Bad', source: 'not json' })).rejects.toBeInstanceOf(ToolError);
    const good = await created(await t.create({ kind: 'markdown', title: 'Good', source: '# g' }));
    expect(good.x).toBe(d2.x);
  });

  it('an unnamed reservation is used when no title matches', async () => {
    const d1 = await t.reserve('d1', 'markdown');
    const a = await created(await t.create({ kind: 'markdown', title: 'Whatever', source: '# w' }));
    expect(a.x).toBe(d1.x);
  });

  it('a card with no reservation of its own avoids the open ones', async () => {
    const d1 = await t.reserve('d1', 'markdown');
    t.nameReservation('d1', 'A');
    const other = await created(await t.create({ kind: 'markdown', title: 'Z', source: '# z' }));
    expect(other.x).toBeGreaterThanOrEqual(d1.x + d1.w);
  });

  it('uses the given width and height', async () => {
    const f = await t.reserve('d1', 'html', { width: 300, height: 200 });
    expect({ w: f.w, h: f.h }).toEqual({ w: 300, h: 200 });
  });
});
