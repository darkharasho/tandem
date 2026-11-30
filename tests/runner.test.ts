import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentEvent } from '../shared/types';
import { WorkspaceStore } from '../electron/services/workspaceStore';
import { AgentRunner, BusyError, friendlyError, recap, type QueryFn } from '../electron/services/agent/runner';
import { git } from '../electron/services/planGit';

let root: string;
let store: WorkspaceStore;
let ws: string;
let board: string;
let events: AgentEvent[];
let calls: { prompt: string; options: Record<string, unknown> }[];

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-runner-'));
  store = new WorkspaceStore(root);
  const w = await store.create('W');
  ws = w.id;
  board = w.boards[0].id;
  events = [];
  calls = [];
});
afterEach(() => fs.rm(root, { recursive: true, force: true }));

const text = (t: string) => ({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: t } } });
const blockStart = { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start' } };
const init = (id: string) => ({ type: 'system', subtype: 'init', session_id: id });
const ok = { type: 'result', subtype: 'success', is_error: false, result: '' };
type CanUse = (tool: string, input: Record<string, unknown>, o: { signal: AbortSignal }) => Promise<{ behavior: string; message?: string }>;

/** A fake `query`: each call plays the next script (an array of messages, or an Error to throw). */
function fake(...scripts: (unknown[] | Error)[]): () => Promise<QueryFn> {
  let n = 0;
  const fn: QueryFn = (args) => {
    calls.push(args);
    const script = scripts[n++];
    return (async function* () {
      if (script instanceof Error) throw script;
      for (const m of script ?? []) {
        if ((args.options.abortController as AbortController).signal.aborted) throw new Error('aborted');
        // A function stands in for the model's tool calls: it changes the board directly.
        if (typeof m === 'function') {
          await m(args);
          continue;
        }
        await new Promise((r) => setTimeout(r, 1));
        yield m;
      }
    })();
  };
  return async () => fn;
}

/** Calls one of the turn's canvas tools the way the SDK would; returns its text, throws on a tool error. */
async function callTool(args: { options: Record<string, unknown> }, name: string, input: Record<string, unknown>): Promise<string> {
  const server = (args.options.mcpServers as Record<string, { instance: { _registeredTools: Record<string, { handler: Function }> } }>).canvas;
  const r = await server.instance._registeredTools[name].handler(input, {});
  if (r.isError) throw new Error(r.content[0].text);
  return r.content[0].text;
}
const itemIdIn = (text: string) => text.match(/(item-[\w-]+)/)![1];

function runner(q: () => Promise<QueryFn>) {
  return new AgentRunner(store, (e) => events.push(e), q);
}

const done = () =>
  new Promise<Extract<AgentEvent, { type: 'done' }>>((resolve) => {
    const check = () => {
      const d = events.find((e) => e.type === 'done');
      if (d) resolve(d as Extract<AgentEvent, { type: 'done' }>);
      else setTimeout(check, 2);
    };
    check();
  });

describe('AgentRunner', () => {
  it('streams reasoning and live progress for tool calls', async () => {
    const ev = (event: unknown) => ({ type: 'stream_event', parent_tool_use_id: null, event });
    const r = runner(
      fake([
        init('s1'),
        ev({ type: 'message_start' }),
        ev({ type: 'content_block_start', content_block: { type: 'thinking' } }),
        ev({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Planning a timer.' } }),
        ev({ type: 'content_block_start', content_block: { type: 'tool_use', id: 'tu1', name: 'mcp__canvas__create_artifact' } }),
        ev({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"title":"Timer","source":"<div>' } }),
        ev({ type: 'content_block_stop' }),
        ev({ type: 'message_start' }),
        ok,
      ]),
    );
    await r.send(ws, board, 'make a timer');
    await done();
    expect(events.filter((e) => e.type === 'thinking').map((e) => (e as { delta: string }).delta)).toEqual(['Planning a timer.']);
    const labels = events.filter((e) => e.type === 'progress').map((e) => (e as { label: string | null }).label);
    expect(labels).toEqual(['Thinking', 'Building an artifact', 'Building “Timer”', null]);
    expect(calls[0].options.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
  });

  it('uses the model, effort and thinking display from settings', async () => {
    const r = runner(fake([init('s1'), ok]));
    r.setSettings(async () => ({ model: 'claude-haiku-5-5', effort: 'low', showThinking: false, neverAsk: false }));
    await r.send(ws, board, 'hi');
    await done();
    expect(calls[0].options.model).toBe('claude-haiku-5-5');
    expect(calls[0].options.effort).toBe('low');
    expect(calls[0].options.thinking).toEqual({ type: 'adaptive', display: 'omitted' });
  });

  describe('live drafts', () => {
    const ev = (event: unknown) => ({ type: 'stream_event', parent_tool_use_id: null, event });
    const tu = (id: string, name: string) => ev({ type: 'content_block_start', content_block: { type: 'tool_use', id, name } });
    const json = (partial_json: string) => ev({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json } });
    const stop = ev({ type: 'content_block_stop' });
    const result = (id: string, isError: boolean) => ({
      type: 'user',
      parent_tool_use_id: null,
      message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError }] },
    });
    type Draft = Extract<AgentEvent, { type: 'draft' }>;
    const drafts = (id: string) => events.filter((e): e is Draft => e.type === 'draft' && e.id === id);

    it('streams a draft card and lands the artifact on it', async () => {
      const r = runner(
        fake([
          init('s1'),
          tu('t1', 'mcp__canvas__create_artifact'),
          json('{"kind":"markdown","title":"Notes","source":"# Hel'),
          json('lo"}'),
          stop,
          (args: { options: Record<string, unknown> }) => callTool(args, 'create_artifact', { kind: 'markdown', title: 'Notes', source: '# Hello' }),
          result('t1', false),
          ok,
        ]),
      );
      await r.send(ws, board, 'notes');
      await done();
      const d = drafts('t1');
      expect(d[0].phase).toBe('start');
      expect(d.at(-1)!.phase).toBe('end');
      const deltas = d.filter((x) => x.phase === 'delta');
      expect(deltas.length).toBeGreaterThan(0);
      expect(deltas.at(-1)).toMatchObject({ source: '# Hello', title: 'Notes', kind: 'markdown' });
      const settled = deltas.find((x) => x.frame)!.frame!;
      const created = events.find((e) => e.type === 'artifact' && e.op === 'created') as Extract<AgentEvent, { type: 'artifact' }>;
      expect(created.draftId).toBe('t1');
      expect({ x: created.artifact.x, y: created.artifact.y }).toEqual({ x: settled.x, y: settled.y });
    });

    const twoCards = async (interleaved: boolean) => {
      const make = (title: string) => (args: { options: Record<string, unknown> }) =>
        callTool(args, 'create_artifact', { kind: 'markdown', title, source: `# ${title}` });
      const block = (id: string, title: string) => [tu(id, 'mcp__canvas__create_artifact'), json(`{"kind":"markdown","title":"${title}","source":"# ${title}"}`), stop];
      const script = interleaved
        ? [init('s1'), ...block('t1', 'A'), make('A'), result('t1', false), ...block('t2', 'B'), make('B'), result('t2', false), ok]
        : [init('s1'), ...block('t1', 'A'), ...block('t2', 'B'), make('A'), make('B'), result('t1', false), result('t2', false), ok];
      const r = runner(fake(script));
      await r.send(ws, board, 'two');
      await done();
      const arts = (await store.getBoard(ws, board)).artifacts;
      expect(arts).toHaveLength(2);
      const [a, b] = arts;
      expect(b.x).toBeGreaterThanOrEqual(a.x + a.w);
    };
    it("a failed card doesn't move the next one off its draft", async () => {
      const block = (id: string, kind: string, title: string, source: string) => [
        tu(id, 'mcp__canvas__create_artifact'),
        json(JSON.stringify({ kind, title, source })),
        stop,
      ];
      const r = runner(
        fake([
          init('s1'),
          ...block('t1', 'diagram', 'Bad', 'not json'),
          ...block('t2', 'markdown', 'Good', '# g'),
          (args: { options: Record<string, unknown> }) => callTool(args, 'create_artifact', { kind: 'diagram', title: 'Bad', source: 'not json' }).catch(() => ''),
          (args: { options: Record<string, unknown> }) => callTool(args, 'create_artifact', { kind: 'markdown', title: 'Good', source: '# g' }),
          result('t1', true),
          result('t2', false),
          ...block('t3', 'markdown', 'Next', '# n'),
          (args: { options: Record<string, unknown> }) => callTool(args, 'create_artifact', { kind: 'markdown', title: 'Next', source: '# n' }),
          result('t3', false),
          ok,
        ]),
      );
      await r.send(ws, board, 'cards');
      await done();
      const settled = (id: string) => drafts(id).find((x) => x.frame && x.phase === 'delta')!.frame!;
      const arts = (await store.getBoard(ws, board)).artifacts;
      const good = arts.find((a) => a.title === 'Good')!;
      const next = arts.find((a) => a.title === 'Next')!;
      expect({ x: good.x, y: good.y }).toEqual({ x: settled('t2').x, y: settled('t2').y });
      expect({ x: next.x, y: next.y }).toEqual({ x: settled('t3').x, y: settled('t3').y });
      expect(next.x).toBe(good.x + 440 + 64);
    });

    it('two cards in one message get separate spots', () => twoCards(false));
    it('two cards one after another get separate spots', () => twoCards(true));

    it('cancels a draft whose tool failed', async () => {
      const r = runner(
        fake([
          init('s1'),
          tu('t1', 'mcp__canvas__create_artifact'),
          json('{"kind":"diagram","title":"D","source":"not json"}'),
          stop,
          (args: { options: Record<string, unknown> }) => callTool(args, 'create_artifact', { kind: 'diagram', title: 'D', source: 'not json' }).catch(() => ''),
          result('t1', true),
          ok,
        ]),
      );
      await r.send(ws, board, 'diagram');
      await done();
      const d = drafts('t1');
      expect(d.at(-1)!.phase).toBe('cancel');
      expect(d.some((x) => x.phase === 'end')).toBe(false);
    });

    it('cancels open drafts when the turn is stopped', async () => {
      let r!: AgentRunner;
      r = runner(
        fake([
          init('s1'),
          tu('t1', 'mcp__canvas__create_artifact'),
          json('{"kind":"html","title":"T","source":"<p>'),
          async () => r.stop(ws, board),
          json('more'),
          ok,
        ]),
      );
      await r.send(ws, board, 'x');
      await done();
      const i = events.findIndex((e) => e.type === 'draft' && e.phase === 'cancel' && e.id === 't1');
      expect(i).toBeGreaterThan(-1);
      expect(i).toBeLessThan(events.findIndex((e) => e.type === 'done'));
    });

    it('cancels open drafts when the turn errors', async () => {
      const r = runner(
        fake([
          init('s1'),
          tu('t1', 'mcp__canvas__update_artifact'),
          json('{"id":"a1","source":"<p>'),
          { type: 'result', subtype: 'error_during_execution', is_error: true, result: 'boom' },
        ]),
      );
      await r.send(ws, board, 'x');
      await done();
      const d = drafts('t1');
      expect(d[0]).toMatchObject({ phase: 'start', tool: 'update' });
      expect(d.at(-1)!.phase).toBe('cancel');
    });

    it('progress carries the tool and its target', async () => {
      const r = runner(fake([init('s1'), tu('t2', 'mcp__canvas__read_artifact'), json('{"id":"a1"}'), stop, ok]));
      await r.send(ws, board, 'x');
      await done();
      const p = events.filter((e) => e.type === 'progress') as Extract<AgentEvent, { type: 'progress' }>[];
      expect(p.some((e) => e.tool === 'read_artifact' && e.target?.id === 'a1')).toBe(true);
      expect(events.some((e) => e.type === 'draft')).toBe(false);
    });
  });

  it('streams text, saves both messages and the session id', async () => {
    const r = runner(fake([init('s1'), blockStart, text('Made a '), text('chart.'), blockStart, text('Try it.'), ok]));
    await r.send(ws, board, '  build a chart  ');
    const d = await done();
    expect(d.message.text).toBe('Made a chart.\n\nTry it.');
    expect(events[0]).toMatchObject({ type: 'start', user: { role: 'user', text: 'build a chart' } });
    const conv = await store.readConversation(ws, board);
    expect(conv.sessionId).toBe('s1');
    expect(conv.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(r.isRunning(ws, board)).toBe(false);
  });

  it('sends the selection with the message', async () => {
    const a = await store.createArtifact(ws, board, { kind: 'html', title: 'Calc', source: '<p>x</p>', frame: { x: 0, y: 0, w: 200, h: 200 } });
    const r = runner(fake([init('s1'), ok]));
    await r.send(ws, board, 'tweak this', [], [a.id, a.id, 'x', 7 as unknown as string]);
    await done();
    const conv = await store.readConversation(ws, board);
    expect(conv.messages[0].refs).toEqual([a.id, 'x']);
    expect(calls[0].prompt).toContain(`[Selected (the user's message is about these): artifact ${a.id} "Calc"]`);
    expect(calls[0].prompt.endsWith('tweak this')).toBe(true);
  });

  it('locks the agent down to the canvas tools and includes the board note', async () => {
    const r = runner(fake([init('s1'), ok]));
    await r.send(ws, board, 'hi');
    await done();
    const { prompt, options } = calls[0];
    expect(prompt).toMatch(/^\[Board "Board 1": empty\]\n\nhi$/);
    expect(options.tools).toEqual([]);
    expect(options.settingSources).toEqual([]);
    expect(options.permissionMode).toBe('dontAsk');
    expect(options.allowedTools).toEqual(expect.arrayContaining(['mcp__canvas__create_artifact']));
    expect((options.allowedTools as string[]).every((t) => t.startsWith('mcp__canvas__'))).toBe(true);
    expect(options.resume).toBeUndefined();
  });

  describe('in a project folder', () => {
    let folder: string;
    let pws: string;
    let pboard: string;
    beforeEach(async () => {
      folder = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-project-'));
      const w = await store.create('Repo', folder);
      pws = w.id;
      pboard = w.boards[0].id;
    });
    afterEach(() => fs.rm(folder, { recursive: true, force: true }));

    /** Plays a turn whose "model" calls canUseTool once and records the answer. */
    async function turnWith(tool: string, input: Record<string, unknown>, answer?: (r: AgentRunner) => void) {
      let result: { behavior: string; message?: string } | undefined;
      const r = runner(
        fake([
          init('s1'),
          async (args: { options: Record<string, unknown> }) => {
            const p = (args.options.canUseTool as CanUse)(tool, input, { signal: (args.options.abortController as AbortController).signal });
            if (answer) setTimeout(() => answer(r), 5);
            result = await p;
          },
          ok,
        ]),
      );
      r.setEnv(() => ({ GH_TOKEN: 't0ken' }));
      await r.send(pws, pboard, 'implement it');
      const d = await done();
      return { r, result: result!, d };
    }

    it('gives the agent file and shell tools in the folder, with GitHub env', async () => {
      await turnWith('Read', { file_path: path.join(folder, 'a.ts') });
      const { options } = calls[0];
      expect(options.cwd).toBe(folder);
      expect(options.tools).toEqual(expect.arrayContaining(['Read', 'Edit', 'Write', 'Bash']));
      expect(options.permissionMode).toBe('default');
      expect((options.env as Record<string, string>).GH_TOKEN).toBe('t0ken');
      expect(options.systemPrompt).toMatch(/project folder/);
    });

    it('allows edits inside the folder and records them', async () => {
      const { result, d } = await turnWith('Edit', { file_path: path.join(folder, 'src/a.ts') });
      expect(result.behavior).toBe('allow');
      expect(d.message.activity).toEqual([{ kind: 'file', title: path.join('src', 'a.ts') }]);
    });

    it('asks before an edit outside the folder and records the full path once allowed', async () => {
      const outside = path.join(os.tmpdir(), 'tandem-elsewhere', 'x.ts');
      const { result, d } = await turnWith('Write', { file_path: outside }, (r) => {
        const req = events.find((e) => e.type === 'approval') as Extract<AgentEvent, { type: 'approval' }>;
        expect(req.request).toMatchObject({ kind: 'edit', command: outside });
        r.approve(pws, pboard, req.request.id, 'allow');
      });
      expect(result.behavior).toBe('allow');
      expect(d.message.activity).toEqual([{ kind: 'file', title: outside }]);
    });

    it('never asks when settings say so', async () => {
      const outside = path.join(os.tmpdir(), 'tandem-elsewhere', 'y.ts');
      let result: { behavior: string } | undefined;
      const r = runner(
        fake([
          init('s1'),
          async (args: { options: Record<string, unknown> }) => {
            const signal = (args.options.abortController as AbortController).signal;
            const can = args.options.canUseTool as CanUse;
            const a = await can('Bash', { command: 'rm -rf build' }, { signal });
            const b = await can('Write', { file_path: outside }, { signal });
            result = a.behavior === 'allow' && b.behavior === 'allow' ? a : { behavior: 'ask' };
          },
          ok,
        ]),
      );
      r.setSettings(async () => ({ model: 'claude-opus-5-5', effort: 'high', showThinking: true, neverAsk: true }));
      await r.send(pws, pboard, 'implement it');
      await done();
      expect(result!.behavior).toBe('allow');
      expect(events.some((e) => e.type === 'approval')).toBe(false);
      expect((await store.get(pws)).autoApproveShell).toBeUndefined();
    });

    it('asks before a command and runs it once approved', async () => {
      const { result, d } = await turnWith('Bash', { command: 'git status' }, (r) => {
        const req = events.find((e) => e.type === 'approval') as Extract<AgentEvent, { type: 'approval' }>;
        expect(r.pendingApprovals(pws, pboard)).toEqual([req.request]);
        r.approve(pws, pboard, req.request.id, 'allow');
      });
      expect(result.behavior).toBe('allow');
      expect(d.message.activity).toEqual([{ kind: 'command', title: 'git status' }]);
      expect(events.some((e) => e.type === 'approvalDone')).toBe(true);
      expect((await store.get(pws)).autoApproveShell).toBeUndefined();
    });

    it('"always" allows the command and later ones in the workspace', async () => {
      await turnWith('Bash', { command: 'npm test' }, (r) => {
        const req = events.find((e) => e.type === 'approval') as Extract<AgentEvent, { type: 'approval' }>;
        r.approve(pws, pboard, req.request.id, 'always');
      });
      expect((await store.get(pws)).autoApproveShell).toBe(true);
    });

    it('a declined command is denied', async () => {
      const { result } = await turnWith('Bash', { command: 'rm -rf build' }, (r) => {
        const req = events.find((e) => e.type === 'approval') as Extract<AgentEvent, { type: 'approval' }>;
        r.approve(pws, pboard, req.request.id, 'deny');
      });
      expect(result.behavior).toBe('deny');
    });

    it('stopping the turn declines a waiting command', async () => {
      const { result } = await turnWith('Bash', { command: 'git push' }, (r) => r.stop(pws, pboard));
      expect(result?.behavior ?? 'deny').toBe('deny');
    });
  });

  it('resumes the saved session next time', async () => {
    await store.updateConversation(ws, board, (c) => ({ ...c, sessionId: 'old' }));
    const r = runner(fake([init('old'), ok]));
    await r.send(ws, board, 'again');
    await done();
    expect(calls[0].options.resume).toBe('old');
  });

  it('falls back to a fresh session with a recap when resume fails', async () => {
    await store.updateConversation(ws, board, () => ({
      sessionId: 'gone',
      messages: [{ id: 'a', role: 'user', text: 'make a todo list', at: 'x' }],
    }));
    const r = runner(fake(new Error('No conversation found with session ID: gone'), [init('fresh'), text('ok'), ok]));
    await r.send(ws, board, 'add dark mode');
    const d = await done();
    expect(d.message.error).toBeUndefined();
    expect(calls).toHaveLength(2);
    expect(calls[1].options.resume).toBeUndefined();
    expect(calls[1].prompt).toContain('User: make a todo list');
    expect((await store.readConversation(ws, board)).sessionId).toBe('fresh');
  });

  it('reports failures in plain words and keeps partial text', async () => {
    const r = runner(fake([init('s'), text('Starting'), { type: 'result', subtype: 'error_during_execution', is_error: true, result: '401 Unauthorized' }]));
    await r.send(ws, board, 'go');
    const d = await done();
    expect(d.message.text).toBe('Starting');
    expect(d.message.error).toMatch(/not signed in/);
  });

  it('stops on request without an error', async () => {
    const r = runner(fake([init('s'), text('a'), ...Array.from({ length: 200 }, () => text('.')), ok]));
    await r.send(ws, board, 'go');
    await new Promise((res) => setTimeout(res, 20));
    r.stop(ws, board);
    const d = await done();
    expect(d.message.stopped).toBe(true);
    expect(d.message.error).toBeUndefined();
  });

  it('sends pinned notes with the message and records them', async () => {
    const a = await store.createArtifact(ws, board, { kind: 'html', title: 'Calc', source: '<p>x</p>', frame: { x: 0, y: 0, w: 200, h: 200 } });
    const n1 = await store.createNote(ws, board, { artifactId: a.id, body: 'Bigger total', anchor: { textQuote: 'Total' } });
    await store.createNote(ws, board, { artifactId: a.id, body: 'Later', anchor: {} });
    const r = runner(fake([init('s1'), ok]));
    await r.send(ws, board, '', [n1.id]);
    await done();
    expect(calls[0].prompt).toContain('[Notes to address]');
    expect(calls[0].prompt).toContain('Bigger total');
    expect(calls[0].prompt).not.toContain('Later');
    expect(calls[0].prompt).toContain('1 open note;');
    expect(calls[0].prompt).toMatch(/Please address this note\.$/);
    expect((await store.readConversation(ws, board)).messages[0].noteIds).toEqual([n1.id]);
  });

  it('allows one turn per board at a time', async () => {
    const r = runner(fake([init('s'), ...Array.from({ length: 50 }, () => text('.')), ok]));
    await r.send(ws, board, 'one');
    await expect(r.send(ws, board, 'two')).rejects.toBeInstanceOf(BusyError);
    await expect(r.reset(ws, board)).rejects.toBeInstanceOf(BusyError);
    await done();
  });
});

describe('helpers', () => {
  it('maps common failures', () => {
    expect(friendlyError('spawn claude ENOENT')).toMatch(/Could not start/);
    expect(friendlyError('429 rate_limit_error')).toMatch(/busy/);
    expect(friendlyError('something odd')).toBe('something odd');
  });
  it('recaps recent messages only', () => {
    const msgs = Array.from({ length: 30 }, (_, i) => ({ id: `${i}`, role: 'user' as const, text: `m${i}`, at: '' }));
    const r = recap(msgs);
    expect(r).toContain('User: m29');
    expect(r).not.toContain('User: m13');
    expect(recap([])).toBe('');
  });
});

describe('plans', () => {
  const idle = () =>
    new Promise<void>((resolve) => {
      const check = () => (events.some((e) => e.type === 'busy' && !e.busy) ? resolve() : setTimeout(check, 2));
      check();
    });
  const frame = { x: 0, y: 0, w: 300, h: 200 };
  async function setup() {
    const card = await store.createArtifact(ws, board, { kind: 'html', title: 'Card', source: '<p>one</p>', frame });
    const plan = await store.createArtifact(ws, board, { kind: 'plan', title: 'Plan', source: JSON.stringify({ goal: 'G', steps: ['Change card', 'Add chart'] }), frame });
    return { card, plan };
  }

  it('runs each step as its own turn, recording what changed, and can undo a step', async () => {
    const { card, plan } = await setup();
    let chartId = '';
    const r = runner(
      fake(
        [init('s1'), () => store.updateArtifactSource(ws, board, card.id, '<p>two</p>'), text('Changed the card. More detail.'), ok],
        [async () => void (chartId = (await store.createArtifact(ws, board, { kind: 'markdown', title: 'Chart', source: '# c', frame })).id), text('Added it.'), ok],
      ),
    );
    await r.runPlan(ws, board, plan.id);
    expect(r.isRunning(ws, board)).toBe(true);
    await idle();

    expect(calls[0].prompt).toContain('[Plan step]');
    expect(calls[0].prompt).toContain('Do step 1 now: Change card');
    expect(calls[1].prompt).toContain('[✓] 1. Change card (s1) — Changed the card.');
    const { run } = await store.readPlan(ws, board, plan.id);
    expect(run.state).toBe('done');
    expect(run.steps.s1).toMatchObject({ status: 'done', summary: 'Changed the card.', changes: [{ artifactId: card.id, from: 1, to: 2 }] });
    expect(run.steps.s2).toMatchObject({ status: 'done', changes: [{ artifactId: chartId, from: 0, to: 1 }] });
    const conv = await store.readConversation(ws, board);
    expect(conv.messages.filter((m) => m.planStep).map((m) => m.text)).toEqual(['Step 1 of 2: Change card', 'Step 2 of 2: Add chart']);

    await r.undoStep(ws, board, plan.id, 's1');
    const after = await store.readArtifactSource(ws, board, card.id);
    expect(after).toMatchObject({ source: '<p>one</p>', artifact: { version: 3 } });
    await r.undoStep(ws, board, plan.id, 's2');
    expect((await store.getBoard(ws, board)).artifacts.map((a) => a.id)).not.toContain(chartId);
    const undone = await store.readPlan(ws, board, plan.id);
    expect(undone.run).toMatchObject({ state: 'paused', steps: { s1: { status: 'todo' }, s2: { status: 'todo' } } });
  });

  it('undoing a step puts back the items it added and changed', async () => {
    const { plan } = await setup();
    const mine = await store.createItem(ws, board, { type: 'sticky', text: 'mine', frame }, 'you');
    let aiId = '';
    const r = runner(
      fake([
        init('s1'),
        async (args: { options: Record<string, unknown> }) => {
          aiId = itemIdIn(await callTool(args, 'add_sticky', { text: 'ai', x: 400, y: 0 }));
          await callTool(args, 'mark_item_done', { id: mine.id, resolution: 'ok' });
        },
        text('Done.'),
        ok,
      ]),
    );
    await r.runPlan(ws, board, plan.id);
    await idle();
    const { run } = await store.readPlan(ws, board, plan.id);
    expect(run.steps.s1.itemChanges).toEqual([
      { id: aiId, before: null },
      { id: mine.id, before: expect.objectContaining({ id: mine.id, text: 'mine' }) },
    ]);
    expect(run.steps.s1.itemChanges![1].before).not.toHaveProperty('done');

    events.length = 0;
    await r.undoStep(ws, board, plan.id, 's1');
    const items = (await store.getBoard(ws, board)).items;
    expect(items.map((i) => i.id)).toEqual([mine.id]);
    expect(items[0].done).toBeUndefined();
    expect(events).toContainEqual(expect.objectContaining({ type: 'items', removed: [aiId], items: [expect.objectContaining({ id: mine.id })] }));
  });

  it('undo skips an item the user already deleted', async () => {
    const { plan } = await setup();
    let aiId = '';
    const r = runner(fake([init('s1'), async (args: { options: Record<string, unknown> }) => void (aiId = itemIdIn(await callTool(args, 'add_sticky', { text: 'ai', x: 0, y: 0 }))), text('Done.'), ok]));
    await r.runPlan(ws, board, plan.id);
    await idle();
    await store.removeItems(ws, board, [aiId]);
    await expect(r.undoStep(ws, board, plan.id, 's1')).resolves.toBeUndefined();
    expect((await store.getBoard(ws, board)).items).toEqual([]);
  });

  it('undo restores a step-deleted sticky along with its arrow', async () => {
    const { plan } = await setup();
    const sticky = await store.createItem(ws, board, { type: 'sticky', text: 's', frame }, 'you');
    const arrow = await store.createItem(ws, board, { type: 'arrow', from: { id: sticky.id }, to: { x: 500, y: 500 } }, 'you');
    const r = runner(fake([init('s1'), (args: { options: Record<string, unknown> }) => callTool(args, 'delete_items', { ids: [sticky.id] }), text('Done.'), ok]));
    await r.runPlan(ws, board, plan.id);
    await idle();
    expect((await store.getBoard(ws, board)).items.map((i) => i.id)).toEqual([arrow.id]);
    await r.undoStep(ws, board, plan.id, 's1');
    const items = (await store.getBoard(ws, board)).items;
    expect(items.map((i) => i.id).sort()).toEqual([sticky.id, arrow.id].sort());
    expect(items.find((i) => i.id === arrow.id)).toMatchObject({ from: { id: sticky.id } });
  });

  it('undo skips malformed stored items, restoring the rest and emitting once', async () => {
    const { plan } = await setup();
    const keep = await store.createItem(ws, board, { type: 'sticky', text: 'keep', frame }, 'you');
    let aiId = '';
    const r = runner(
      fake([
        init('s1'),
        async (args: { options: Record<string, unknown> }) => {
          aiId = itemIdIn(await callTool(args, 'add_sticky', { text: 'ai', x: 0, y: 0 }));
          await callTool(args, 'mark_item_done', { id: keep.id, resolution: 'ok' });
        },
        text('Done.'),
        ok,
      ]),
    );
    await r.runPlan(ws, board, plan.id);
    await idle();
    await store.updatePlanRun(ws, board, plan.id, (run) => {
      const ch = run.steps.s1.itemChanges!;
      run.steps.s1.itemChanges = [{ id: 'bad', before: { ...keep, id: 'bad', by: 'robot' } as never }, ...ch];
      return run;
    });
    events.length = 0;
    await expect(r.undoStep(ws, board, plan.id, 's1')).resolves.toBeUndefined();
    const items = (await store.getBoard(ws, board)).items;
    expect(items.map((i) => i.id)).toEqual([keep.id]);
    expect(items[0].done).toBeUndefined();
    expect(events.filter((e) => e.type === 'items')).toHaveLength(1);
    expect(events.find((e) => e.type === 'items')).toMatchObject({ removed: [aiId] });
  });

  it("undo leaves the user's own mid-step item edits alone", async () => {
    const { plan } = await setup();
    const e = await store.createItem(ws, board, { type: 'sticky', text: 'e', frame }, 'you');
    let aiId = '';
    let userId = '';
    const r = runner(
      fake([
        init('s1'),
        async (args: { options: Record<string, unknown> }) => {
          aiId = itemIdIn(await callTool(args, 'add_sticky', { text: 'ai', x: 400, y: 0 }));
          // The user, meanwhile, on the canvas:
          userId = (await store.createItem(ws, board, { type: 'sticky', text: 'u', frame: { ...frame, x: 800 } }, 'you')).id;
          await store.updateItems(ws, board, { [e.id]: { text: 'e edited', frame: { ...frame, x: 50 } } });
        },
        text('Done.'),
        ok,
      ]),
    );
    await r.runPlan(ws, board, plan.id);
    await idle();
    expect((await store.readPlan(ws, board, plan.id)).run.steps.s1.itemChanges).toEqual([{ id: aiId, before: null }]);
    await r.undoStep(ws, board, plan.id, 's1');
    const items = (await store.getBoard(ws, board)).items;
    expect(items.map((i) => i.id).sort()).toEqual([e.id, userId].sort());
    expect(items.find((i) => i.id === e.id)).toMatchObject({ text: 'e edited', x: 50 });
  });

  it('undo frees an arrow end whose artifact the step deleted, instead of leaving it dangling', async () => {
    const { card, plan } = await setup();
    const s = await store.createItem(ws, board, { type: 'sticky', text: 's', frame: { ...frame, x: 600 } }, 'you');
    const arrow = await store.createItem(ws, board, { type: 'arrow', from: { id: s.id }, to: { id: card.id } }, 'you');
    const r = runner(fake([init('s1'), (args: { options: Record<string, unknown> }) => callTool(args, 'delete_artifact', { ids: [card.id] }), text('Done.'), ok]));
    await r.runPlan(ws, board, plan.id);
    await idle();
    const freed = (await store.getBoard(ws, board)).items.find((i) => i.id === arrow.id);
    expect(freed).toMatchObject({ from: { id: s.id }, to: { x: expect.any(Number), y: expect.any(Number) } });
    await r.undoStep(ws, board, plan.id, 's1');
    const after = (await store.getBoard(ws, board)).items.find((i) => i.id === arrow.id);
    expect(after).toMatchObject({ from: { id: s.id }, to: (freed as { to: unknown }).to });
    expect((after as { to: object }).to).not.toHaveProperty('id');
  });

  it('undo turns a missing arrow end into a free point when the arrow is gone too', async () => {
    const { card, plan } = await setup();
    const s = await store.createItem(ws, board, { type: 'sticky', text: 's', frame: { ...frame, x: 600, y: 0 } }, 'you');
    const arrow = await store.createItem(ws, board, { type: 'arrow', from: { id: s.id }, to: { id: card.id } }, 'you');
    const r = runner(
      fake([
        init('s1'),
        async (args: { options: Record<string, unknown> }) => {
          await callTool(args, 'delete_artifact', { ids: [card.id] });
          await callTool(args, 'delete_items', { ids: [arrow.id] });
        },
        text('Done.'),
        ok,
      ]),
    );
    await r.runPlan(ws, board, plan.id);
    await idle();
    await r.undoStep(ws, board, plan.id, 's1');
    const after = (await store.getBoard(ws, board)).items.find((i) => i.id === arrow.id);
    expect(after).toMatchObject({ from: { id: s.id }, to: { x: expect.any(Number), y: expect.any(Number) } });
    expect((after as { to: object }).to).not.toHaveProperty('id');
  });

  it('pauses after the current step, and keeps chat waiting meanwhile', async () => {
    const { plan } = await setup();
    const r = runner(fake([init('s1'), text('One.'), ok], [text('Two.'), ok]));
    await r.runPlan(ws, board, plan.id);
    await expect(r.send(ws, board, 'hi')).rejects.toBeInstanceOf(BusyError);
    await r.pausePlan(ws, board);
    await idle();
    const { run } = await store.readPlan(ws, board, plan.id);
    expect(run).toMatchObject({ state: 'paused', steps: { s1: { status: 'done' } } });
    expect(run.pausing).toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it('stops on a failed step and retries it on the next run', async () => {
    const { plan } = await setup();
    const r = runner(fake(new Error('boom'), [init('s1'), text('Fixed.'), ok], [text('Two.'), ok]));
    await r.runPlan(ws, board, plan.id);
    await idle();
    let { run } = await store.readPlan(ws, board, plan.id);
    expect(run).toMatchObject({ state: 'paused', steps: { s1: { status: 'failed', summary: 'boom' } } });
    expect(calls).toHaveLength(1);

    events = [];
    await r.runPlan(ws, board, plan.id);
    await idle();
    ({ run } = await store.readPlan(ws, board, plan.id));
    expect(run.state).toBe('done');
    expect(run.steps.s1.status).toBe('done');
  });

  it('skips steps the user struck out', async () => {
    const { plan } = await setup();
    await store.setPlanStep(ws, board, plan.id, 's1', 'skipped');
    const r = runner(fake([init('s1'), text('Two.'), ok]));
    await r.runPlan(ws, board, plan.id);
    await idle();
    expect(calls).toHaveLength(1);
    expect(calls[0].prompt).toContain('[–] 1. Change card');
    expect((await store.readPlan(ws, board, plan.id)).run.state).toBe('done');
  });
});

describe('plans in a git project', () => {
  let repo: string;
  const sh = async (...args: string[]) => (await git(repo, args)).out.trim();
  const idle = () =>
    new Promise<void>((resolve) => {
      const check = () => (events.some((e) => e.type === 'busy' && !e.busy) ? resolve() : setTimeout(check, 2));
      check();
    });
  const frame = { x: 0, y: 0, w: 300, h: 200 };
  const put = (p: string, s: string) => () => fs.writeFile(path.join(repo, p), s);

  beforeEach(async () => {
    repo = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-proj-'));
    await sh('init', '-q', '-b', 'main');
    await sh('config', 'user.name', 'Test');
    await sh('config', 'user.email', 'test@example.com');
    await sh('config', 'commit.gpgsign', 'false');
    await fs.writeFile(path.join(repo, 'app.ts'), 'v1\n');
    await fs.writeFile(path.join(repo, 'wip.ts'), 'wip\n');
    await sh('add', '-A');
    await sh('commit', '-q', '-m', 'init');
  });
  afterEach(() => fs.rm(repo, { recursive: true, force: true }));

  it('branches on approve, commits each step, and undoes a step by reverting its commit', async () => {
    const w = await store.create('P', repo);
    const b = w.boards[0].id;
    await fs.writeFile(path.join(repo, 'wip.ts'), 'my own edit\n'); // uncommitted work the plan must not sweep up
    const plan = await store.createArtifact(w.id, b, { kind: 'plan', title: 'Plan: Build it', source: JSON.stringify({ steps: ['Add a module', 'Bump app'] }), frame });
    const r = runner(fake([init('s1'), put('mod.ts', 'export {}\n'), text('Added.'), ok], [put('app.ts', 'v2\n'), text('Bumped.'), ok]));
    events = [];
    await r.runPlan(w.id, b, plan.id);
    await idle();

    expect(await sh('branch', '--show-current')).toBe('feat/build-it');
    expect(calls[0].prompt).toContain('commits this step\'s file changes to the branch "feat/build-it"');
    const { run } = await store.readPlan(w.id, b, plan.id);
    expect(run.state).toBe('done');
    expect(run.branch).toMatchObject({ name: 'feat/build-it', base: 'main', baseCommit: await sh('rev-parse', 'main') });
    expect(run.steps.s1).toMatchObject({ status: 'done', files: [{ path: 'mod.ts', kind: 'added', added: 1, removed: 0 }] });
    expect(run.steps.s2).toMatchObject({ status: 'done', commit: await sh('rev-parse', 'HEAD'), files: [{ path: 'app.ts', kind: 'modified', added: 1, removed: 1 }] });
    expect((await sh('log', '--format=%s', 'main..HEAD')).split('\n')).toEqual(['step 2: Bump app', 'step 1: Add a module']);
    expect(await sh('status', '--porcelain')).toBe('M wip.ts');

    await r.undoStep(w.id, b, plan.id, 's2');
    expect(await fs.readFile(path.join(repo, 'app.ts'), 'utf8')).toBe('v1\n');
    expect(await sh('log', '-1', '--format=%s')).toBe('Revert "step 2: Bump app"');
    expect((await store.readPlan(w.id, b, plan.id)).run.steps.s2).toEqual({ status: 'todo' });
    expect(await fs.readFile(path.join(repo, 'wip.ts'), 'utf8')).toBe('my own edit\n');
  });

  it("won't undo a step whose files were edited since, and leaves the board alone", async () => {
    const w = await store.create('P', repo);
    const b = w.boards[0].id;
    const card = await store.createArtifact(w.id, b, { kind: 'html', title: 'Card', source: '<p>one</p>', frame });
    const plan = await store.createArtifact(w.id, b, { kind: 'plan', title: 'P', source: JSON.stringify({ steps: ['Both'] }), frame });
    const r = runner(fake([init('s1'), put('app.ts', 'v2\n'), () => store.updateArtifactSource(w.id, b, card.id, '<p>two</p>'), text('Done.'), ok]));
    events = [];
    await r.runPlan(w.id, b, plan.id);
    await idle();
    await fs.writeFile(path.join(repo, 'app.ts'), 'hand edit\n');
    await expect(r.undoStep(w.id, b, plan.id, 's1')).rejects.toThrow(/uncommitted changes/);
    expect((await store.readArtifactSource(w.id, b, card.id)).source).toBe('<p>two</p>');
    expect((await store.readPlan(w.id, b, plan.id)).run.steps.s1.status).toBe('done');
  });

  it('shows a step file diff and reverts one file, then the rest of the step', async () => {
    const w = await store.create('P', repo);
    const b = w.boards[0].id;
    const plan = await store.createArtifact(w.id, b, { kind: 'plan', title: 'P', source: JSON.stringify({ steps: ['Two files'] }), frame });
    const r = runner(fake([init('s1'), put('app.ts', 'v2\n'), put('new.ts', 'n\n'), text('Done.'), ok]));
    events = [];
    await r.runPlan(w.id, b, plan.id);
    await idle();

    expect(await r.stepDiff(w.id, b, plan.id, 's1', 'app.ts')).toEqual({ before: 'v1\n', after: 'v2\n' });
    await expect(r.stepDiff(w.id, b, plan.id, 's1', 'wip.ts')).rejects.toThrow(/not part of/);
    const updated = await r.revertStepFile(w.id, b, plan.id, 's1', 'app.ts');
    expect(updated.plan!.steps.s1.files).toEqual([
      { path: 'app.ts', kind: 'modified', added: 1, removed: 1, reverted: true },
      { path: 'new.ts', kind: 'added', added: 1, removed: 0 },
    ]);
    expect(await fs.readFile(path.join(repo, 'app.ts'), 'utf8')).toBe('v1\n');
    await expect(r.revertStepFile(w.id, b, plan.id, 's1', 'app.ts')).rejects.toThrow(/already reverted/);

    // Undoing the whole step now only touches what's left.
    await r.undoStep(w.id, b, plan.id, 's1');
    await expect(fs.access(path.join(repo, 'new.ts'))).rejects.toThrow();
    expect(await sh('status', '--porcelain')).toBe('');
  });

  describe('checks', () => {
    // The project's "test" fails while a file named `broken` exists.
    const withChecks = async () => {
      await fs.writeFile(path.join(repo, 'check.js'), "process.exit(require('fs').existsSync('broken') ? 1 : 0)\n");
      await fs.writeFile(path.join(repo, 'package.json'), JSON.stringify({ name: 'p', scripts: { test: 'node check.js' } }));
      await sh('add', '-A');
      await sh('commit', '-q', '-m', 'checks');
      const w = await store.create('P', repo);
      return { w, b: w.boards[0].id };
    };

    it('runs them after a step, hands a failure back for one fix, and passes once fixed', async () => {
      const { w, b } = await withChecks();
      await store.setAutoApproveShell(w.id, true);
      const plan = await store.createArtifact(w.id, b, { kind: 'plan', title: 'P', source: JSON.stringify({ steps: ['Break then fix'] }), frame });
      const r = runner(
        fake(
          [init('s1'), put('broken', 'x'), put('feature.ts', 'f\n'), text('Added it.'), ok],
          [() => fs.rm(path.join(repo, 'broken')), text('Fixed.'), ok],
        ),
      );
      events = [];
      await r.runPlan(w.id, b, plan.id);
      await idle();

      expect(calls).toHaveLength(2);
      expect(calls[1].prompt).toContain('[Checks failed]');
      expect(calls[1].prompt).toContain('### test (`npm run test`) failed');
      const { run } = await store.readPlan(w.id, b, plan.id);
      expect(run.steps.s1).toMatchObject({ status: 'done', fixAttempts: 1, checks: [{ name: 'test', command: 'npm run test', status: 'pass' }] });
      // One commit for the step, fix included: the broken file never lands.
      expect(run.steps.s1.files!.map((f) => f.path)).toEqual(['feature.ts']);
      const conv = await store.readConversation(w.id, b);
      expect(conv.messages.map((m) => m.text)).toContain('Step 1 checks failed (test): fix them');
    });

    it('fails the step and pauses the plan when the fix does not help', async () => {
      const { w, b } = await withChecks();
      await store.setAutoApproveShell(w.id, true);
      const plan = await store.createArtifact(w.id, b, { kind: 'plan', title: 'P', source: JSON.stringify({ steps: ['Break', 'Never runs'] }), frame });
      const r = runner(fake([init('s1'), put('broken', 'x'), text('Done.'), ok], [text('Tried.'), ok]));
      events = [];
      await r.runPlan(w.id, b, plan.id);
      await idle();
      const { run } = await store.readPlan(w.id, b, plan.id);
      expect(run.state).toBe('paused');
      expect(run.steps.s1).toMatchObject({ status: 'failed', summary: 'Checks still failing after a fix attempt: test', checks: [{ status: 'fail' }] });
      expect(run.steps.s1.checks![0].output).toBeTruthy();
      expect(run.steps.s2).toBeUndefined();
      expect(await sh('log', '-1', '--format=%s')).toBe('step 1: Break (checks failing)');
    });

    it('asks before running them, and skips them when declined', async () => {
      const { w, b } = await withChecks();
      const plan = await store.createArtifact(w.id, b, { kind: 'plan', title: 'P', source: JSON.stringify({ steps: ['Break'] }), frame });
      const r = runner(fake([init('s1'), put('broken', 'x'), text('Done.'), ok]));
      events = [];
      const asked = new Promise<string>((resolve) => {
        const check = () => {
          const e = events.find((x) => x.type === 'approval');
          if (e && e.type === 'approval') resolve(e.request.id);
          else setTimeout(check, 2);
        };
        check();
      });
      await r.runPlan(w.id, b, plan.id);
      const id = await asked;
      const req = events.find((x) => x.type === 'approval');
      expect(req && req.type === 'approval' && req.request.command).toBe('npm run test');
      r.approve(w.id, b, id, 'deny');
      await idle();
      const { run } = await store.readPlan(w.id, b, plan.id);
      expect(run.steps.s1.status).toBe('done');
      expect(run.steps.s1.checks).toBeUndefined();
    });

    it("remembers the approval when the plan is resumed, and asks again once the checks change", async () => {
      const { w, b } = await withChecks();
      const plan = await store.createArtifact(w.id, b, { kind: 'plan', title: 'P', source: JSON.stringify({ steps: ['One'] }), frame });
      const r = runner(
        fake([init('s1'), put('one.ts', '1\n'), text('Done.'), ok], [put('two.ts', '2\n'), text('Done.'), ok], [put('three.ts', '3\n'), text('Done.'), ok]),
      );
      let asked = 0;
      const approval = () =>
        new Promise<Extract<AgentEvent, { type: 'approval' }>>((resolve) => {
          const check = () => {
            const e = events.find((x): x is Extract<AgentEvent, { type: 'approval' }> => x.type === 'approval');
            if (e) resolve(e);
            else setTimeout(check, 2);
          };
          check();
        });
      const resume = async (id: string, title: string, answer: boolean) => {
        const { plan: doc } = await store.readPlan(w.id, b, plan.id);
        if (id !== 's1') await store.editPlan(w.id, b, plan.id, { ...doc, steps: [...doc.steps, { id, title }] });
        events = [];
        await r.runPlan(w.id, b, plan.id);
        if (answer) r.approve(w.id, b, (await approval()).request.id, 'allow');
        await idle();
        asked += events.filter((x) => x.type === 'approval').length;
        return (await store.readPlan(w.id, b, plan.id)).run;
      };

      await resume('s1', 'One', true);
      const run = await resume('s2', 'Two', false);
      expect(asked).toBe(1);
      expect(run.steps.s2.checks).toMatchObject([{ name: 'test', status: 'pass' }]);

      // A new script is a command the user hasn't seen.
      const pkg = JSON.parse(await fs.readFile(path.join(repo, 'package.json'), 'utf8'));
      pkg.scripts.lint = 'node -e 0';
      await fs.writeFile(path.join(repo, 'package.json'), JSON.stringify(pkg));
      await resume('s3', 'Three', true);
      expect(asked).toBe(2);
    });

    it("lets the AI run an approved check itself without asking again, but asks for anything else", async () => {
      const { w, b } = await withChecks();
      const plan = await store.createArtifact(w.id, b, { kind: 'plan', title: 'P', source: JSON.stringify({ steps: ['Test it'] }), frame });
      const answers: string[] = [];
      const use = (command: string) => async (args: { options: Record<string, unknown> }) => {
        const signal = (args.options.abortController as AbortController).signal;
        answers.push((await (args.options.canUseTool as CanUse)('Bash', { command }, { signal })).behavior);
      };
      const r = runner(fake([init('s1'), use(' npm  run test'), use('npm run build'), text('Done.'), ok]));
      events = [];
      const approvals = () => events.filter((x): x is Extract<AgentEvent, { type: 'approval' }> => x.type === 'approval');
      const nth = (n: number) =>
        new Promise<Extract<AgentEvent, { type: 'approval' }>>((resolve) => {
          const check = () => (approvals().length >= n ? resolve(approvals()[n - 1]) : setTimeout(check, 2));
          check();
        });
      await r.runPlan(w.id, b, plan.id);
      r.approve(w.id, b, (await nth(1)).request.id, 'allow');
      const second = await nth(2);
      expect(second.request.command).toBe('npm run build');
      r.approve(w.id, b, second.request.id, 'deny');
      await idle();
      expect(answers).toEqual(['allow', 'deny']);
      expect(approvals()).toHaveLength(2);
    });
  });

  it('goes back to the plan\'s branch when resumed from another one', async () => {
    const w = await store.create('P', repo);
    const b = w.boards[0].id;
    const plan = await store.createArtifact(w.id, b, { kind: 'plan', title: 'Plan: Build it', source: JSON.stringify({ steps: ['Add a module'] }), frame });
    const r = runner(fake([init('s1'), put('mod.ts', 'export {}\n'), text('Added.'), ok], [put('app.ts', 'v2\n'), text('Bumped.'), ok]));
    events = [];
    await r.runPlan(w.id, b, plan.id);
    await idle();
    await sh('switch', '-q', 'main');
    const { plan: doc } = await store.readPlan(w.id, b, plan.id);
    await store.editPlan(w.id, b, plan.id, { ...doc, steps: [...doc.steps, { id: 's2', title: 'Bump app' }] });
    events = [];
    await r.runPlan(w.id, b, plan.id);
    await idle();

    expect(await sh('branch', '--show-current')).toBe('feat/build-it');
    expect((await sh('log', '--format=%s', 'main..feat/build-it')).split('\n')).toEqual(['step 2: Bump app', 'step 1: Add a module']);
    expect(await sh('show', 'main:app.ts')).toBe('v1');
  });

  it('runs as before, without a branch, outside git', async () => {
    const plain = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-plain-'));
    const w = await store.create('Plain', plain);
    const b = w.boards[0].id;
    const plan = await store.createArtifact(w.id, b, { kind: 'plan', title: 'P', source: '["One"]', frame });
    const r = runner(fake([init('s1'), () => fs.writeFile(path.join(plain, 'x.txt'), 'x'), text('Done.'), ok]));
    events = [];
    await r.runPlan(w.id, b, plan.id);
    await idle();
    const { run } = await store.readPlan(w.id, b, plan.id);
    expect(run.branch).toBeUndefined();
    expect(run.steps.s1).toMatchObject({ status: 'done' });
    expect(run.steps.s1.commit).toBeUndefined();
    expect(calls[0].prompt).not.toContain('Tandem commits');
    await fs.rm(plain, { recursive: true, force: true });
  });
});
