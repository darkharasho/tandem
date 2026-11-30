import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cleanAnchor, WorkspaceStore } from '../electron/services/workspaceStore';

let root: string;
let store: WorkspaceStore;
let ws: string;
let board: string;
let art: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-notes-'));
  store = new WorkspaceStore(root);
  const w = await store.create('W');
  ws = w.id;
  board = w.boards[0].id;
  art = (await store.createArtifact(ws, board, { kind: 'html', title: 'Calc', source: '<p>hi</p>', frame: { x: 0, y: 0, w: 300, h: 200 } })).id;
});
afterEach(() => fs.rm(root, { recursive: true, force: true }));

describe('notes', () => {
  it('pins a note to an artifact version and keeps it on the board', async () => {
    const n = await store.createNote(ws, board, { artifactId: art, body: '  make this bigger ', anchor: { selector: '#total', textQuote: 'Total' } });
    expect(n).toMatchObject({ artifactId: art, body: 'make this bigger', status: 'open', version: 1, anchor: { selector: '#total', textQuote: 'Total' } });
    expect((await store.getBoard(ws, board)).notes).toEqual([n]);
  });

  it('addresses with a resolution, and reopening clears it', async () => {
    const n = await store.createNote(ws, board, { artifactId: art, body: 'x', anchor: {} });
    const done = await store.updateNote(ws, board, n.id, { status: 'addressed', resolution: 'Made it bigger' });
    expect(done).toMatchObject({ status: 'addressed', resolution: 'Made it bigger' });
    const again = await store.updateNote(ws, board, n.id, { status: 'open' });
    expect(again.resolution).toBeUndefined();
  });

  it('a reply reopens the note and keeps the AI answer it replies to', async () => {
    const n = await store.createNote(ws, board, { artifactId: art, body: 'x', anchor: {} });
    await store.updateNote(ws, board, n.id, { status: 'addressed', resolution: 'Made it bigger' });
    const r = await store.updateNote(ws, board, n.id, { reply: '  not that big ' });
    expect(r.status).toBe('open');
    expect(r.resolution).toBeUndefined();
    expect(r.thread?.map(({ by, text }) => ({ by, text }))).toEqual([{ by: 'ai', text: 'Made it bigger' }, { by: 'user', text: 'not that big' }]);
    await store.updateNote(ws, board, n.id, { status: 'addressed', resolution: 'Smaller now' });
    const r2 = await store.updateNote(ws, board, n.id, { reply: 'thanks' });
    expect(r2.thread?.map((t) => t.text)).toEqual(['Made it bigger', 'not that big', 'Smaller now', 'thanks']);
    expect((await store.getBoard(ws, board)).notes[0]).toEqual(r2);
    await expect(store.updateNote(ws, board, n.id, { reply: '  ' })).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('rejects empty notes, unknown artifacts and bad statuses', async () => {
    await expect(store.createNote(ws, board, { artifactId: art, body: '   ', anchor: {} })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(store.createNote(ws, board, { artifactId: 'nope', body: 'x', anchor: {} })).rejects.toMatchObject({ code: 'not_found' });
    const n = await store.createNote(ws, board, { artifactId: art, body: 'x', anchor: {} });
    await expect(store.updateNote(ws, board, n.id, { status: 'done' as never })).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('goes away with its artifact, and survives other board writes', async () => {
    const n = await store.createNote(ws, board, { artifactId: art, body: 'x', anchor: {} });
    await store.setArtifactFrames(ws, board, { [art]: { x: 10, y: 10, w: 300, h: 200 } });
    await store.updateArtifactSource(ws, board, art, '<p>v2</p>');
    expect((await store.getBoard(ws, board)).notes.map((x) => x.id)).toEqual([n.id]);
    await store.removeArtifacts(ws, board, [art]);
    expect((await store.getBoard(ws, board)).notes).toEqual([]);
  });

  it('deletes a note', async () => {
    const n = await store.createNote(ws, board, { artifactId: art, body: 'x', anchor: {} });
    await store.removeNote(ws, board, n.id);
    expect((await store.getBoard(ws, board)).notes).toEqual([]);
  });

  it('cleans anchors', () => {
    expect(cleanAnchor({ selector: '  ', textQuote: 'a'.repeat(400), rect: { x: 1.4, y: NaN, w: 1, h: 1 } })).toEqual({ textQuote: 'a'.repeat(300) });
    expect(cleanAnchor({ nodeId: 'n1', rect: { x: 1.4, y: 2, w: -3, h: 4 } })).toEqual({ nodeId: 'n1', rect: { x: 1, y: 2, w: 0, h: 4 } });
    expect(cleanAnchor(undefined)).toEqual({});
  });
});
