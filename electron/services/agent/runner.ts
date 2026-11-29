// Runs conversation turns with the Claude Agent SDK, one board at a time.
//
// In a plain workspace the agent gets no built-in tools (no shell, no files, no
// web): only the board's canvas tools, pre-approved, with everything else
// denied. A workspace linked to a project folder also gets file and shell tools
// there (see projectAccess.ts); shell commands wait for the user's approval.
// It uses the user's own Claude Code sign-in. Each board keeps an SDK session id so the
// model carries its own history across turns and app restarts.

import crypto from 'node:crypto';
import path from 'node:path';
import type { ActivityItem, AgentEvent, ApprovalDecision, ApprovalRequest, ArrowItem, Artifact, BoardItem, ConversationMessage, ItemChange, PlanDoc, PlanRun, PlanStep, StepChange, StepRun } from '../../../shared/types';
import { boxOf, mergeItemChanges, repairArrowEnds } from '../../../shared/items';
import { firstSentence, mergeChanges, nextStep, progress, stepRun } from '../../../shared/plan';
import type { WorkspaceStore } from '../workspaceStore';
import { CanvasTools, describeNote } from './canvasTools';
import { buildCanvasServer, CANVAS_SERVER, CANVAS_TOOL_NAMES } from './agentTools';
import { decideAccess, PROJECT_TOOLS } from './projectAccess';
import { PROJECT_PROMPT, SYSTEM_PROMPT, boardNote, itemsBlock, notesBlock, planStepPrompt } from './prompt';

export const MODEL = 'claude-opus-5-5';
const EFFORT = 'high';
const MAX_TURNS = 40;
/** Implementing in a codebase takes many more tool calls than building cards. */
const MAX_PROJECT_TURNS = 200;
const RECAP_MESSAGES = 16;

/** The slice of the SDK's `query` the runner uses; swapped out in tests. */
export type QueryFn = (args: { prompt: string; options: Record<string, unknown> }) => AsyncIterable<unknown>;

export class BusyError extends Error {}

type Emit = (e: AgentEvent) => void;

const key = (ws: string, board: string) => `${ws}/${board}`;
const now = () => new Date().toISOString();

/** Turns SDK/CLI failures into something a person can act on. */
export function friendlyError(raw: string): string {
  if (/ENOENT|ENOTDIR|spawn/i.test(raw)) {
    return 'Could not start Claude Code. Tandem runs the agent through Claude Code; make sure it can start on this machine.';
  }
  if (/auth|log ?in|credential|401|unauthori[sz]ed|api key/i.test(raw)) {
    return 'Claude Code is not signed in. Run `claude` in a terminal once to sign in, then try again.';
  }
  if (/rate.?limit|429|overloaded|529/i.test(raw)) return 'Claude is busy or rate-limited right now. Try again in a moment.';
  return raw.length > 400 ? raw.slice(0, 400) + '…' : raw;
}

/** A short transcript to restart from when the SDK session can't be resumed. */
export function recap(messages: ConversationMessage[]): string {
  const recent = messages.slice(-RECAP_MESSAGES);
  if (recent.length === 0) return '';
  const lines = recent.map((m) => `${m.role === 'user' ? 'User' : 'You'}: ${m.text.trim() || '(no text)'}`);
  return `[Earlier in this conversation]\n${lines.join('\n')}\n[End of earlier conversation]\n\n`;
}

interface Run {
  abort: AbortController;
  stopped: boolean;
  /** Set while a plan runs: the board stays busy from its first step to its last. */
  plan?: string;
  /** Pause asked for: finish the current step, then stop. */
  pause?: boolean;
}

interface TurnResult {
  text: string;
  error?: string;
  stopped: boolean;
  /** A plan the model asked to start (start_plan) once the turn ends. */
  startPlan?: string;
  /** What the turn's item tools changed (see CanvasTools.itemChanges). */
  itemChanges: ItemChange[];
}

interface Pending {
  ws: string;
  board: string;
  request: ApprovalRequest;
  resolve: (d: ApprovalDecision) => void;
}

export class AgentRunner {
  private runs = new Map<string, Run>();
  private pending = new Map<string, Pending>();
  /** Extra environment for the agent's commands (e.g. GitHub credentials). */
  private extraEnv: () => Record<string, string> = () => ({});

  constructor(
    private store: WorkspaceStore,
    private emit: Emit,
    private queryFn: () => Promise<QueryFn> = async () => (await import('@anthropic-ai/claude-agent-sdk')).query as unknown as QueryFn,
    /** Claude Code binary to run, when the SDK can't find a usable one itself (packaged builds). */
    private executable?: string,
  ) {}

  setEnv(fn: () => Record<string, string>): void {
    this.extraEnv = fn;
  }

  approve(ws: string, board: string, id: string, decision: ApprovalDecision): void {
    const p = this.pending.get(id);
    if (!p || p.ws !== ws || p.board !== board) return;
    p.resolve(decision === 'always' || decision === 'allow' ? decision : 'deny');
  }

  pendingApprovals(ws: string, board: string): ApprovalRequest[] {
    return [...this.pending.values()].filter((p) => p.ws === ws && p.board === board).map((p) => p.request);
  }

  /** Waits for the user to answer; a stopped turn counts as a no. */
  private ask(ws: string, board: string, request: Omit<ApprovalRequest, 'id'>, signal: AbortSignal): Promise<ApprovalDecision> {
    const id = crypto.randomUUID();
    return new Promise<ApprovalDecision>((resolve) => {
      const finish = (d: ApprovalDecision) => {
        if (!this.pending.delete(id)) return;
        signal.removeEventListener('abort', onAbort);
        this.emit({ workspaceId: ws, boardId: board, type: 'approvalDone', id });
        resolve(d);
      };
      const onAbort = () => finish('deny');
      this.pending.set(id, { ws, board, request: { id, ...request }, resolve: finish });
      if (signal.aborted) return finish('deny');
      signal.addEventListener('abort', onAbort);
      this.emit({ workspaceId: ws, boardId: board, type: 'approval', request: { id, ...request } });
    });
  }

  isRunning(ws: string, board: string): boolean {
    return this.runs.has(key(ws, board));
  }

  stop(ws: string, board: string): void {
    const run = this.runs.get(key(ws, board));
    if (!run) return;
    run.stopped = true;
    run.abort.abort();
  }

  stopAll(): void {
    for (const run of this.runs.values()) {
      run.stopped = true;
      run.abort.abort();
    }
  }

  async reset(ws: string, board: string): Promise<void> {
    if (this.isRunning(ws, board)) throw new BusyError('Stop the current reply first.');
    await this.store.updateConversation(ws, board, () => ({ messages: [] }));
  }

  /** Records the user's message and starts the turn in the background. */
  async send(ws: string, board: string, text: string, noteIds: string[] = []): Promise<void> {
    const k = key(ws, board);
    if (this.runs.has(k)) throw new BusyError('Tandem is still answering on this board.');
    const ids = [...new Set(Array.isArray(noteIds) ? noteIds.filter((x) => typeof x === 'string') : [])];
    const clean = text.trim() || (ids.length ? `Please address ${ids.length === 1 ? 'this note' : 'these notes'}.` : '');
    if (!clean) return;
    const run: Run = { abort: new AbortController(), stopped: false };
    this.runs.set(k, run);
    try {
      const user: ConversationMessage = {
        id: crypto.randomUUID(),
        role: 'user',
        text: clean,
        at: now(),
        ...(ids.length ? { noteIds: ids } : {}),
      };
      const conv = await this.store.updateConversation(ws, board, (c) => ({ ...c, messages: [...c.messages, user] }));
      const assistantId = crypto.randomUUID();
      this.emit({ workspaceId: ws, boardId: board, type: 'start', user, assistantId });
      void this.turn(ws, board, run, conv.sessionId, conv.messages.slice(0, -1), user, assistantId).then(
        (r) => {
          this.runs.delete(k);
          if (r.startPlan && !run.stopped && !r.error) {
            this.runPlan(ws, board, r.startPlan).catch((err) => console.error('[agent] could not start the plan', err));
          }
        },
        () => this.runs.delete(k),
      );
    } catch (err) {
      this.runs.delete(k);
      throw err;
    }
  }

  private async turn(
    ws: string,
    board: string,
    run: Run,
    sessionId: string | undefined,
    earlier: ConversationMessage[],
    user: ConversationMessage,
    assistantId: string,
    /** What the model is told, when it differs from what the rail shows (plan steps). */
    promptText?: string,
  ): Promise<TurnResult> {
    const base = { workspaceId: ws, boardId: board };
    const activity: NonNullable<ConversationMessage['activity']> = [];
    let text = '';
    let newSession: string | undefined;
    let error: string | undefined;
    let startPlan: string | undefined;

    const record = (item: ActivityItem) => {
      activity.push(item);
      this.emit({ ...base, type: 'activity', item });
    };
    const tools = new CanvasTools(this.store, ws, board, {
      activity: record,
      artifact: (op, artifact) => this.emit({ ...base, type: 'artifact', op, artifact }),
      removed: (ids) => this.emit({ ...base, type: 'removed', ids }),
      note: (note) => this.emit({ ...base, type: 'note', note }),
      items: (items, removed) => this.emit({ ...base, type: 'items', items, ...(removed ? { removed } : {}) }),
      // Only from a conversation turn; a plan step can't start another plan.
      ...(run.plan ? {} : { startPlan: (id: string) => void (startPlan = id) }),
    }, user.planStep ? `Step ${user.planStep.n}: ${user.text.replace(/^Step \d+ of \d+:\s*/, '')}` : undefined);

    const attempt = async (resume: string | undefined, prefix: string) => {
      const workspace = await this.store.get(ws);
      const b = await this.store.getBoard(ws, board);
      const byId = new Map(b.artifacts.map((a) => [a.id, a]));
      const sent = new Set(user.noteIds ?? []);
      const notes = notesBlock(b.notes.filter((n) => sent.has(n.id)).map((n) => describeNote(n, byId.get(n.artifactId))));
      const open = b.notes.filter((n) => n.status === 'open' && !sent.has(n.id)).length;
      const itemsText = itemsBlock(b.items, b.artifacts);
      const prompt = `${prefix}${boardNote(b.name, b.artifacts, open)}${itemsText ? `\n${itemsText}` : ''}\n\n${notes}${promptText ?? user.text}`;
      const folder = workspace.folder;
      const options: Record<string, unknown> = {
        systemPrompt: folder ? `${SYSTEM_PROMPT}\n\n${PROJECT_PROMPT}` : SYSTEM_PROMPT,
        model: MODEL,
        effort: EFFORT,
        thinking: { type: 'adaptive' },
        // No user/project settings, hooks or plugins. A plain workspace has no
        // built-in tools: the canvas tools are the whole toolbox, and only they
        // are pre-approved. A project workspace adds file and shell tools in its
        // folder, each call decided by canUseTool.
        tools: folder ? PROJECT_TOOLS : [],
        settingSources: [],
        mcpServers: { [CANVAS_SERVER]: buildCanvasServer(tools) },
        allowedTools: CANVAS_TOOL_NAMES,
        permissionMode: folder ? 'default' : 'dontAsk',
        includePartialMessages: true,
        maxTurns: folder ? MAX_PROJECT_TURNS : MAX_TURNS,
        abortController: run.abort,
        // The project folder, or a stable per-workspace dir so sessions can be resumed later.
        cwd: folder ?? path.join(this.store.root, workspace.id),
        ...(folder
          ? {
              env: { ...process.env, ...this.extraEnv() },
              canUseTool: async (toolName: string, input: Record<string, unknown>, opts: { signal: AbortSignal }) => {
                const auto = (await this.store.get(ws)).autoApproveShell === true;
                let access = decideAccess(folder, toolName, input, auto);
                if (access.behavior === 'ask') {
                  const decision = await this.ask(ws, board, { command: access.command, description: access.description }, opts.signal);
                  if (decision === 'always') await this.store.setAutoApproveShell(ws, true).catch(() => undefined);
                  access =
                    decision === 'deny'
                      ? { behavior: 'deny', message: 'The user declined this command. Ask what they want instead, or find another way.' }
                      : { behavior: 'allow', activity: { kind: 'command', title: access.command } };
                }
                if (access.behavior === 'deny') return { behavior: 'deny', message: access.message };
                if (access.activity) record(access.activity);
                return { behavior: 'allow', updatedInput: input };
              },
            }
          : {}),
        ...(resume ? { resume } : {}),
        ...(this.executable ? { pathToClaudeCodeExecutable: this.executable } : {}),
      };

      const q = (await this.queryFn())({ prompt, options });
      let blockHadText = false;
      for await (const raw of q) {
        const msg = raw as Record<string, any>;
        if (msg.type === 'system' && msg.subtype === 'init' && typeof msg.session_id === 'string') {
          newSession = msg.session_id;
        } else if (msg.type === 'stream_event' && !msg.parent_tool_use_id) {
          const ev = msg.event;
          if (ev?.type === 'content_block_start') {
            blockHadText = false;
          } else if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && typeof ev.delta.text === 'string') {
            // Separate text from different blocks (text → tool call → text) with a blank line.
            const delta = !blockHadText && text && !text.endsWith('\n\n') ? `\n\n${ev.delta.text}` : ev.delta.text;
            blockHadText = true;
            text += delta;
            this.emit({ ...base, type: 'text', delta });
          }
        } else if (msg.type === 'result') {
          if (msg.subtype !== 'success' || msg.is_error) {
            const reason = typeof msg.result === 'string' && msg.result ? msg.result : String(msg.subtype ?? 'error');
            throw new Error(reason);
          }
        }
      }
    };

    try {
      try {
        await attempt(sessionId, '');
      } catch (err) {
        // A session that can't be resumed (cleared, moved machines…): start a
        // fresh one with a short recap, as long as nothing has happened yet.
        if (!sessionId || run.stopped || text || activity.length) throw err;
        newSession = undefined;
        await attempt(undefined, recap(earlier));
      }
    } catch (err) {
      if (!run.stopped) error = friendlyError(err instanceof Error ? err.message : String(err));
    }

    const message: ConversationMessage = {
      id: assistantId,
      role: 'assistant',
      text: text.trim(),
      at: now(),
      ...(activity.length ? { activity } : {}),
      ...(error ? { error } : {}),
      ...(run.stopped ? { stopped: true } : {}),
    };
    try {
      await this.store.updateConversation(ws, board, (c) => ({
        sessionId: newSession ?? c.sessionId,
        messages: [...c.messages, message],
      }));
    } catch (err) {
      console.error('[agent] could not save the reply', err);
    }
    this.emit({ ...base, type: 'done', message });
    return { text: message.text, error, stopped: run.stopped, startPlan, itemChanges: tools.itemChanges };
  }

  // ── Plans ──────────────────────────────────────────────────────────────

  /**
   * Runs a plan from its first step still to do, one agent turn per step, in
   * the background. The board stays busy throughout: chat waits, Stop aborts
   * the current step, pausePlan stops after it.
   */
  async runPlan(ws: string, board: string, planId: string): Promise<void> {
    const k = key(ws, board);
    if (this.runs.has(k)) throw new BusyError('Tandem is still working on this board.');
    const run: Run = { abort: new AbortController(), stopped: false, plan: planId };
    this.runs.set(k, run);
    const base = { workspaceId: ws, boardId: board };
    try {
      // Approve, and give failed (or interrupted) steps another go.
      await this.setRun(ws, board, planId, (r, plan) => {
        for (const s of plan.steps) {
          const st = stepRun(r, s.id);
          if (st.status === 'failed' || st.status === 'running') r.steps[s.id] = { ...st, status: 'todo' };
        }
        return { ...r, state: 'running', pausing: false };
      });
    } catch (err) {
      this.runs.delete(k);
      throw err;
    }
    this.emit({ ...base, type: 'busy', busy: true });
    void this.planLoop(ws, board, planId, run)
      .catch((err) => console.error('[agent] plan run failed', err))
      .finally(() => {
        this.runs.delete(k);
        this.emit({ ...base, type: 'busy', busy: false });
      });
  }

  /** Stops a running plan after its current step. */
  async pausePlan(ws: string, board: string): Promise<void> {
    const run = this.runs.get(key(ws, board));
    if (!run?.plan || run.pause) return;
    run.pause = true;
    await this.setRun(ws, board, run.plan, (r) => ({ ...r, pausing: true }));
  }

  /** Puts back what a step changed (a new version of each artifact; created ones go to the trash). */
  async undoStep(ws: string, board: string, planId: string, stepId: string): Promise<void> {
    if (this.isRunning(ws, board)) throw new BusyError('Wait for Tandem to finish first.');
    const base = { workspaceId: ws, boardId: board };
    const { run } = await this.store.readPlan(ws, board, planId);
    const changes = [...(stepRun(run, stepId).changes ?? [])].reverse();
    const live = new Map((await this.store.getBoard(ws, board)).artifacts.map((a) => [a.id, a]));
    for (const c of changes) {
      if (!live.has(c.artifactId)) continue;
      if (c.from === 0) {
        await this.store.removeArtifacts(ws, board, [c.artifactId]);
        this.emit({ ...base, type: 'removed', ids: [c.artifactId] });
      } else {
        const { source } = await this.store.readArtifactSource(ws, board, c.artifactId, c.from);
        const a = await this.store.updateArtifactSource(ws, board, c.artifactId, source, {
          origin: { by: 'restore', note: `Undid step: restored v${c.from}` },
        });
        this.emit({ ...base, type: 'artifact', op: 'updated', artifact: a });
      }
    }
    const itemChanges = [...(stepRun(run, stepId).itemChanges ?? [])].reverse();
    if (itemChanges.length) {
      const present = new Set((await this.store.getBoard(ws, board)).items.map((i) => i.id));
      const drop = itemChanges.filter((c) => c.before === null && present.has(c.id)).map((c) => c.id);
      // Framed items first, so arrows restored after them find their ends.
      const put = itemChanges.flatMap((c) => (c.before ? [c.before] : [])).sort((a, b) => Number(a.type === 'arrow') - Number(b.type === 'arrow'));
      const removal = drop.length ? await this.store.removeItems(ws, board, drop) : { removed: [], updated: [] };
      const good = this.reattachable(this.store.validItems(put), await this.store.getBoard(ws, board));
      let failure: unknown;
      let restored: BoardItem[] = [];
      try {
        if (good.length) await this.store.putItems(ws, board, good);
        restored = good;
      } catch (err) {
        failure = err;
      }
      const ids = new Set(restored.map((i) => i.id));
      const freed = removal.updated.filter((a) => !ids.has(a.id));
      // Always tell the UI what changed on disk, even if the restore failed.
      if (restored.length || freed.length || removal.removed.length) this.emit({ ...base, type: 'items', items: [...restored, ...freed], removed: removal.removed });
      if (failure) throw failure;
    }
    await this.setRun(ws, board, planId, (r) => {
      r.steps[stepId] = { status: 'todo' };
      return { ...r, state: r.state === 'done' ? 'paused' : r.state };
    });
  }

  /**
   * Restored arrows can't point at what's no longer on the board (an artifact the
   * step deleted stays deleted): such an end keeps the live arrow's end, already
   * freed when its target went, or else becomes a free point.
   */
  private reattachable(put: BoardItem[], now: { artifacts: Artifact[]; items: BoardItem[] }): BoardItem[] {
    const restored = new Map(put.map((i) => [i.id, i]));
    const items = [...now.items.map((i) => restored.get(i.id) ?? i), ...put.filter((i) => !now.items.some((x) => x.id === i.id))];
    const lookup = (id: string) => boxOf(id, now.artifacts, items);
    const live = new Map(now.items.flatMap((i) => (i.type === 'arrow' ? [[i.id, i] as const] : [])));
    return put.map((i) => (i.type === 'arrow' ? repairArrowEnds(i, lookup, live.get(i.id) as ArrowItem | undefined) : i));
  }

  private async setRun(ws: string, board: string, planId: string, fn: (r: PlanRun, plan: PlanDoc) => PlanRun): Promise<Artifact> {
    const a = await this.store.updatePlanRun(ws, board, planId, fn);
    this.emit({ workspaceId: ws, boardId: board, type: 'artifact', op: 'updated', artifact: a });
    return a;
  }

  private async planLoop(ws: string, board: string, planId: string, run: Run): Promise<void> {
    try {
      while (!run.stopped && !run.pause) {
        const { artifact, plan, run: pr } = await this.store.readPlan(ws, board, planId);
        const step = nextStep(plan, pr);
        if (!step) break;
        const outcome = await this.runStep(ws, board, run, artifact, plan, pr, step);
        if (outcome === 'failed') break;
      }
    } finally {
      await this.setRun(ws, board, planId, (r, plan) => ({
        ...r,
        pausing: false,
        state: progress(plan, r).finished ? 'done' : 'paused',
      })).catch(() => undefined); // the plan may have been deleted mid-run
    }
  }

  private async runStep(ws: string, board: string, run: Run, plan: Artifact, doc: PlanDoc, pr: PlanRun, step: PlanStep): Promise<StepRun['status']> {
    const n = doc.steps.indexOf(step) + 1;
    const total = doc.steps.length;
    await this.setRun(ws, board, plan.id, (r) => {
      r.steps[step.id] = { ...stepRun(r, step.id), status: 'running' };
      return r;
    });
    const boardBefore = await this.store.getBoard(ws, board);
    const before = new Map(boardBefore.artifacts.map((a) => [a.id, a.version]));

    const user: ConversationMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      text: `Step ${n} of ${total}: ${step.title}`,
      at: now(),
      planStep: { planId: plan.id, stepId: step.id, n, total },
    };
    const conv = await this.store.updateConversation(ws, board, (c) => ({ ...c, messages: [...c.messages, user] }));
    const assistantId = crypto.randomUUID();
    this.emit({ workspaceId: ws, boardId: board, type: 'start', user, assistantId });
    const result = await this.turn(ws, board, run, conv.sessionId, conv.messages.slice(0, -1), user, assistantId, planStepPrompt(plan, doc, pr, step, n));

    const boardAfter = await this.store.getBoard(ws, board);
    // Only what the AI's tools did: the user may be editing items while the step runs.
    const itemChanges = result.itemChanges;
    const changes: StepChange[] = boardAfter.artifacts
      .filter((a) => a.id !== plan.id && a.version !== before.get(a.id))
      .map((a) => ({ artifactId: a.id, title: a.title, from: before.get(a.id) ?? 0, to: a.version }));
    let status: StepRun['status'] = 'todo';
    await this.setRun(ws, board, plan.id, (r) => {
      const cur = stepRun(r, step.id);
      const merged = mergeChanges(cur.changes, changes);
      const mergedItems = mergeItemChanges(cur.itemChanges, itemChanges);
      let next: StepRun = { ...cur, ...(merged.length ? { changes: merged } : {}), ...(mergedItems.length ? { itemChanges: mergedItems } : {}) };
      // The model normally records the outcome itself (update_plan_step); fill in when it didn't.
      if (cur.status === 'running') {
        if (result.stopped) next = { ...next, status: 'todo' };
        else if (result.error) next = { ...next, status: 'failed', summary: result.error, finishedAt: now() };
        else next = { ...next, status: 'done', summary: cur.summary ?? (firstSentence(result.text) || undefined), finishedAt: now() };
      }
      r.steps[step.id] = next;
      status = next.status;
      return r;
    });
    return status;
  }
}
