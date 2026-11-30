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
import type { ActivityItem, AgentEvent, ApprovalDecision, ApprovalRequest, ArrowItem, Artifact, BoardItem, CheckResult, ConversationMessage, ItemChange, PlanDoc, PlanRun, PlanStep, StepChange, StepFile, StepFileDiff, StepRun } from '../../../shared/types';
import { boxOf, mergeItemChanges, repairArrowEnds } from '../../../shared/items';
import { firstSentence, mergeChanges, nextStep, progress, stepRun } from '../../../shared/plan';
import { StoreError, type WorkspaceStore } from '../workspaceStore';
import { CanvasTools, describeNote } from './canvasTools';
import { buildCanvasServer, CANVAS_SERVER, CANVAS_TOOL_NAMES } from './agentTools';
import { decideAccess, PROJECT_TOOLS } from './projectAccess';
import { bareTool, toolLabel, toolTarget } from './progress';
import { DraftTracker, StreamedInput } from './drafts';
import { commitStep, fileVersions, onBranch, revertStep, snapshot, startBranch, switchBranch, type StepCommit } from '../planGit';
import { allPassed, checksFor, detectChecks, failureReport, runCheck, type Check } from '../planChecks';
import { DEFAULT_SETTINGS, type AppSettings } from '../../../shared/settings';
import { PROJECT_PROMPT, SYSTEM_PROMPT, boardNote, checksFixPrompt, itemsBlock, notesBlock, planStepPrompt, selectedBlock } from './prompt';

const MAX_TURNS = 40;
/** Implementing in a codebase takes many more tool calls than building cards. */
const MAX_PROJECT_TURNS = 200;
const RECAP_MESSAGES = 16;
/** Longest step title kept in a commit subject. */
const SUBJECT_TITLE = 60;
/** How often a streaming tool call's progress label is refreshed. */
const PROGRESS_MS = 250;

/** The slice of the SDK's `query` the runner uses; swapped out in tests. */
export type QueryFn = (args: { prompt: string; options: Record<string, unknown> }) => AsyncIterable<unknown>;

export class BusyError extends Error {}

/** A plan step's commit subject: "step 2: Accept guests in createOrder". */
export function stepSubject(step: PlanStep, n: number): string {
  const t = step.title.length > SUBJECT_TITLE ? step.title.slice(0, SUBJECT_TITLE - 1) + '…' : step.title;
  return `step ${n}: ${t}`;
}

/** Every path a file change touches (a rename touches its old path too). */
const filePaths = (f: StepFile) => (f.from ? [f.path, f.from] : [f.path]);

/** Where a plan run commits: the project folder and the branch the run made there. */
interface PlanGit {
  folder: string;
  branch: string;
}

/** What a plan run does around each step in a project: commit it, and check it. */
interface PlanSetup {
  git: PlanGit | null;
  /** The project's checks, once the user has agreed to them running (null: none, or declined). */
  checks: { folder: string; list: Check[] } | null;
}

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
  /** Commands the user already approved for this run (the plan's checks), so the AI can run them too without a second prompt. */
  approved?: Set<string>;
}

/** A command as compared against approved ones: trimmed, with runs of whitespace collapsed. */
const commandKey = (c: string) => c.trim().replace(/\s+/g, ' ');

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
  /** The app's settings (model, effort…), read at the start of each turn. */
  private settings: () => Promise<AppSettings> = async () => DEFAULT_SETTINGS;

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

  setSettings(fn: () => Promise<AppSettings>): void {
    this.settings = fn;
  }

  /** The workspace allows commands and outside edits, or the app never asks. */
  private async autoApproves(ws: string, workspace?: { autoApproveShell?: boolean }): Promise<boolean> {
    if ((await this.settings().catch(() => DEFAULT_SETTINGS)).neverAsk) return true;
    return (workspace ?? (await this.store.get(ws))).autoApproveShell === true;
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
  async send(ws: string, board: string, text: string, noteIds: string[] = [], refs: string[] = []): Promise<void> {
    const k = key(ws, board);
    if (this.runs.has(k)) throw new BusyError('Tandem is still answering on this board.');
    const ids = [...new Set(Array.isArray(noteIds) ? noteIds.filter((x) => typeof x === 'string') : [])];
    const selected = [...new Set(Array.isArray(refs) ? refs.filter((x) => typeof x === 'string') : [])];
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
        ...(selected.length ? { refs: selected } : {}),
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
      artifact: (op, artifact, draftId) => this.emit({ ...base, type: 'artifact', op, artifact, ...(draftId ? { draftId } : {}) }),
      removed: (ids) => this.emit({ ...base, type: 'removed', ids }),
      note: (note) => this.emit({ ...base, type: 'note', note }),
      items: (items, removed) => this.emit({ ...base, type: 'items', items, ...(removed ? { removed } : {}) }),
      // Only from a conversation turn; a plan step can't start another plan.
      ...(run.plan ? {} : { startPlan: (id: string) => void (startPlan = id) }),
    }, user.planStep ? `Step ${user.planStep.n}: ${user.text.replace(/^Step \d+ of \d+:\s*/, '')}` : undefined);
    // Live draft cards for artifacts being written; none outlive the turn.
    const drafts = new DraftTracker((d) => this.emit({ ...base, type: 'draft', ...d }), tools);

    const attempt = async (resume: string | undefined, prefix: string) => {
      const workspace = await this.store.get(ws);
      const b = await this.store.getBoard(ws, board);
      const byId = new Map(b.artifacts.map((a) => [a.id, a]));
      const sent = new Set(user.noteIds ?? []);
      const notes = notesBlock(b.notes.filter((n) => sent.has(n.id)).map((n) => describeNote(n, byId.get(n.artifactId))));
      const open = b.notes.filter((n) => n.status === 'open' && !sent.has(n.id)).length;
      const itemsText = itemsBlock(b.items, b.artifacts);
      const selection = selectedBlock(user.refs ?? [], b.artifacts, b.items);
      const prompt = `${prefix}${boardNote(b.name, b.artifacts, open)}${itemsText ? `\n${itemsText}` : ''}\n\n${notes}${selection}${promptText ?? user.text}`;
      const folder = workspace.folder;
      const settings = await this.settings().catch(() => DEFAULT_SETTINGS);
      const options: Record<string, unknown> = {
        systemPrompt: folder ? `${SYSTEM_PROMPT}\n\n${PROJECT_PROMPT}` : SYSTEM_PROMPT,
        model: settings.model,
        effort: settings.effort,
        // Summarized so the rail can show the model's reasoning while it works.
        thinking: { type: 'adaptive', display: settings.showThinking ? 'summarized' : 'omitted' },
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
                const auto = await this.autoApproves(ws);
                let access = decideAccess(folder, toolName, input, auto);
                if (access.behavior === 'ask' && access.kind === 'command' && run.approved?.has(commandKey(access.command))) {
                  access = { behavior: 'allow', activity: { kind: 'command', title: access.command } };
                }
                if (access.behavior === 'ask') {
                  const { kind, command, description } = access;
                  const decision = await this.ask(ws, board, { kind, command, description }, opts.signal);
                  if (decision === 'always') await this.store.setAutoApproveShell(ws, true).catch(() => undefined);
                  access =
                    decision === 'deny'
                      ? {
                          behavior: 'deny',
                          message: `The user declined ${kind === 'edit' ? 'this change' : 'this command'}. Ask what they want instead, or find another way.`,
                        }
                      : { behavior: 'allow', activity: { kind: kind === 'edit' ? 'file' : 'command', title: command } };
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
      // The tool call whose input is streaming, for the progress label, the cursor and drafts.
      let toolName: string | undefined;
      let toolId = '';
      let toolInput = new StreamedInput();
      let lastKey = JSON.stringify([null, undefined]);
      let lastAt = 0;
      let thought = false;
      const progress = (label: string | null, force = true) => {
        const target = toolName ? toolTarget(toolName, toolInput, toolId) : undefined;
        const k = JSON.stringify([label, target]);
        if (k === lastKey) return;
        const t = Date.now();
        if (!force && t - lastAt < PROGRESS_MS) return;
        lastKey = k;
        lastAt = t;
        this.emit({ ...base, type: 'progress', label, ...(toolName ? { tool: bareTool(toolName) } : {}), ...(target ? { target } : {}) });
      };
      for await (const raw of q) {
        const msg = raw as Record<string, any>;
        if (msg.type === 'system' && msg.subtype === 'init' && typeof msg.session_id === 'string') {
          newSession = msg.session_id;
        } else if (msg.type === 'user' && !msg.parent_tool_use_id && Array.isArray(msg.message?.content)) {
          for (const block of msg.message.content) {
            if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') drafts.finished(block.tool_use_id, !block.is_error);
          }
        } else if (msg.type === 'stream_event' && !msg.parent_tool_use_id) {
          const ev = msg.event;
          if (ev?.type === 'message_start') {
            progress(null);
          } else if (ev?.type === 'content_block_start') {
            blockHadText = false;
            const block = ev.content_block;
            toolName = block?.type === 'tool_use' && typeof block.name === 'string' ? block.name : undefined;
            toolId = toolName && typeof block.id === 'string' ? block.id : '';
            toolInput = new StreamedInput();
            if (toolName) {
              if (toolId) await drafts.start(toolId, toolName);
              progress(toolLabel(toolName, ''));
            } else if (block?.type === 'thinking' || block?.type === 'redacted_thinking') {
              progress('Thinking');
              // Keep separate thoughts apart in the rail.
              if (thought) this.emit({ ...base, type: 'thinking', delta: '\n\n' });
            }
            else if (block?.type === 'text') progress(null);
          } else if (ev?.type === 'content_block_delta' && ev.delta?.type === 'thinking_delta' && typeof ev.delta.thinking === 'string') {
            thought = true;
            this.emit({ ...base, type: 'thinking', delta: ev.delta.thinking });
          } else if (ev?.type === 'content_block_delta' && ev.delta?.type === 'input_json_delta' && toolName) {
            toolInput.feed(typeof ev.delta.partial_json === 'string' ? ev.delta.partial_json : '');
            if (toolId) await drafts.input(toolId, toolInput);
            progress(toolLabel(toolName, toolInput.raw), false);
          } else if (ev?.type === 'content_block_stop' && toolName) {
            // Final size, then the tool runs.
            if (toolId) await drafts.stop(toolId, toolInput);
            progress(toolLabel(toolName, toolInput.raw));
            toolName = undefined;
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

    drafts.cancelAll();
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
    void this.planSetup(ws, board, planId, run)
      .then((setup) => this.planLoop(ws, board, planId, run, setup))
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
    const { plan, run } = await this.store.readPlan(ws, board, planId);
    // Code first: if git refuses (the files changed since), the board stays as it is too.
    const commit = stepRun(run, stepId).commit;
    const folder = commit && run.branch ? (await this.store.get(ws)).folder : undefined;
    if (commit && run.branch && folder) {
      const i = plan.steps.findIndex((s) => s.id === stepId);
      const subject = i >= 0 ? stepSubject(plan.steps[i], i + 1) : `step ${stepId}`;
      // Files already put back one by one have their own revert commits; leave those be.
      const files = stepRun(run, stepId).files;
      const only = files?.some((f) => f.reverted) ? files.filter((f) => !f.reverted).flatMap(filePaths) : undefined;
      if (!only || only.length) await revertStep(folder, run.branch.name, commit, `Revert "${subject}"\n\nUndone from the Tandem plan.\n`, only);
    }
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

  /** A step's commit and where it lives, or an error saying why there's none. */
  private async stepCommit(ws: string, board: string, planId: string, stepId: string, file: string) {
    const { plan, run } = await this.store.readPlan(ws, board, planId);
    const st = stepRun(run, stepId);
    const folder = (await this.store.get(ws)).folder;
    const f = st.files?.find((x) => x.path === file);
    if (!st.commit || !run.branch || !folder || !f) throw new StoreError('not_found', 'That file is not part of the step\'s commit');
    const i = plan.steps.findIndex((s) => s.id === stepId);
    return { commit: st.commit, branch: run.branch.name, folder, file: f, n: i + 1, step: plan.steps[i] };
  }

  /** One file of a step's commit, before and after, for the changes card. */
  async stepDiff(ws: string, board: string, planId: string, stepId: string, file: string): Promise<StepFileDiff> {
    const c = await this.stepCommit(ws, board, planId, stepId, file);
    return fileVersions(c.folder, c.commit, c.file.path, c.file.from);
  }

  /** Reverts one file of a step's commit with a new commit; the rest of the step stays. */
  async revertStepFile(ws: string, board: string, planId: string, stepId: string, file: string): Promise<Artifact> {
    if (this.isRunning(ws, board)) throw new BusyError('Wait for Tandem to finish first.');
    const c = await this.stepCommit(ws, board, planId, stepId, file);
    if (c.file.reverted) throw new StoreError('invalid_input', `${file} is already reverted`);
    const subject = c.step ? stepSubject(c.step, c.n) : `step ${stepId}`;
    await revertStep(c.folder, c.branch, c.commit, `Revert ${c.file.path} from "${subject}"\n\nPut back from the Tandem plan.\n`, filePaths(c.file));
    return this.setRun(ws, board, planId, (r) => {
      const st = stepRun(r, stepId);
      r.steps[stepId] = { ...st, files: st.files?.map((f) => (f.path === file ? { ...f, reverted: true } : f)) };
      return r;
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

  /**
   * The branch a plan commits to in a git project: made on its first run,
   * reused after a pause (switching back to it if the user has checked out
   * another branch). None (the run just edits files, as before) outside git,
   * on a detached HEAD, or when git won't switch back.
   */
  private async planBranch(ws: string, board: string, planId: string): Promise<PlanGit | null> {
    const folder = (await this.store.get(ws)).folder;
    if (!folder) return null;
    try {
      const { artifact, run } = await this.store.readPlan(ws, board, planId);
      if (run.branch) {
        if (await onBranch(folder, run.branch.name)) return { folder, branch: run.branch.name };
        // The user switched away (e.g. back to the base from the branch pill): resume on the plan's branch.
        try {
          await switchBranch(folder, run.branch.name);
          return { folder, branch: run.branch.name };
        } catch (err) {
          console.warn(`[agent] plan ${planId} runs without a branch: could not switch back to ${run.branch.name}`, err);
          return null;
        }
      }
      const r = await startBranch(folder, artifact.title, planId);
      if (!r.ok) {
        console.warn(`[agent] plan ${planId} runs without a branch: ${r.reason}`);
        return null;
      }
      await this.setRun(ws, board, planId, (x) => ({ ...x, branch: r.branch }));
      return { folder, branch: r.branch.name };
    } catch (err) {
      console.error('[agent] could not set up the plan branch', err);
      return null;
    }
  }

  /** Branch and checks for a run, both optional: a plain workspace gets neither. */
  private async planSetup(ws: string, board: string, planId: string, run: Run): Promise<PlanSetup> {
    const git = await this.planBranch(ws, board, planId);
    return { git, checks: await this.planChecks(ws, board, planId, run) };
  }

  /**
   * The project's checks, if it has any and the user lets them run. They're
   * the project's own scripts, so they're approved like any command: once per
   * plan (remembered on its run, until the checks change), or always when the
   * workspace allows commands.
   */
  private async planChecks(ws: string, board: string, planId: string, run: Run): Promise<PlanSetup['checks']> {
    const workspace = await this.store.get(ws);
    const folder = workspace.folder;
    if (!folder) return null;
    const list = await detectChecks(folder).catch(() => []);
    if (list.length === 0) return null;
    const keys = list.map((c) => commandKey(c.command));
    const { run: pr } = await this.store.readPlan(ws, board, planId);
    const before = new Set(pr.checksApproved ?? []);
    if (!(await this.autoApproves(ws, workspace)) && !keys.every((k) => before.has(k))) {
      const decision = await this.ask(
        ws,
        board,
        { command: list.map((c) => c.command).join(' · '), description: "Run the project's checks after each step of this plan, and hand failures back to fix" },
        run.abort.signal,
      );
      if (decision === 'deny') return null;
      if (decision === 'always') await this.store.setAutoApproveShell(ws, true).catch(() => undefined);
      await this.setRun(ws, board, planId, (r) => ({ ...r, checksApproved: keys })).catch(() => undefined);
    }
    run.approved = new Set(keys);
    return { folder, list };
  }

  /** Runs a step's checks in order, showing each one's progress on the plan as it goes. */
  private async runChecks(ws: string, board: string, planId: string, stepId: string, folder: string, list: Check[], run: Run): Promise<CheckResult[]> {
    const results: CheckResult[] = list.map((c) => ({ name: c.name, command: c.command, status: 'queued' }));
    const show = () =>
      this.setRun(ws, board, planId, (r) => {
        r.steps[stepId] = { ...stepRun(r, stepId), checks: results.map((x) => ({ ...x })) };
        return r;
      }).catch(() => undefined);
    for (let i = 0; i < list.length; i++) {
      if (run.stopped) {
        results[i] = { ...results[i], status: 'skipped' };
        continue;
      }
      results[i] = { ...results[i], status: 'running' };
      await show();
      results[i] = await runCheck(folder, list[i], run.abort.signal);
    }
    await show();
    return results;
  }

  /** A turn the plan starts itself (a step, or fixing its checks), recorded in the conversation. */
  private async planTurn(ws: string, board: string, run: Run, user: ConversationMessage, prompt: string): Promise<TurnResult> {
    const conv = await this.store.updateConversation(ws, board, (c) => ({ ...c, messages: [...c.messages, user] }));
    const assistantId = crypto.randomUUID();
    this.emit({ workspaceId: ws, boardId: board, type: 'start', user, assistantId });
    return this.turn(ws, board, run, conv.sessionId, conv.messages.slice(0, -1), user, assistantId, prompt);
  }

  private async planLoop(ws: string, board: string, planId: string, run: Run, setup: PlanSetup): Promise<void> {
    try {
      // Pause means "after the current step", so an approved run always does at least one.
      while (!run.stopped) {
        const { artifact, plan, run: pr } = await this.store.readPlan(ws, board, planId);
        const step = nextStep(plan, pr);
        if (!step) break;
        const outcome = await this.runStep(ws, board, run, artifact, plan, pr, step, setup);
        if (outcome === 'failed' || run.pause) break;
      }
    } finally {
      await this.setRun(ws, board, planId, (r, plan) => ({
        ...r,
        pausing: false,
        state: progress(plan, r).finished ? 'done' : 'paused',
      })).catch(() => undefined); // the plan may have been deleted mid-run
    }
  }

  private async runStep(ws: string, board: string, run: Run, plan: Artifact, doc: PlanDoc, pr: PlanRun, step: PlanStep, setup: PlanSetup): Promise<StepRun['status']> {
    const { git } = setup;
    const n = doc.steps.indexOf(step) + 1;
    const total = doc.steps.length;
    await this.setRun(ws, board, plan.id, (r) => {
      // Results from an earlier try describe code that's about to change.
      const { checks: _c, fixAttempts: _f, ...rest } = stepRun(r, step.id);
      r.steps[step.id] = { ...rest, status: 'running' };
      return r;
    });
    const boardBefore = await this.store.getBoard(ws, board);
    const before = new Map(boardBefore.artifacts.map((a) => [a.id, a.version]));
    // The working tree as the step found it, so its commit holds only what the step changed.
    const tree = git ? await snapshot(git.folder).catch((err) => (console.error('[agent] could not snapshot the project', err), null)) : null;

    const user: ConversationMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      text: `Step ${n} of ${total}: ${step.title}`,
      at: now(),
      planStep: { planId: plan.id, stepId: step.id, n, total },
    };
    const list = setup.checks ? checksFor(setup.checks.list, step.checks) : [];
    const prompt = planStepPrompt(plan, doc, pr, step, n, tree ? git?.branch : undefined, list.map((c) => c.command));
    const result = await this.planTurn(ws, board, run, user, prompt);
    // Only what the AI's tools did: the user may be editing items while the step runs.
    let itemChanges = result.itemChanges;

    // The project's checks; on failure, one turn to fix them, then a second run.
    let checks: CheckResult[] | undefined;
    let fixAttempts = 0;
    if (setup.checks && list.length && !result.stopped && !result.error) {
      checks = await this.runChecks(ws, board, plan.id, step.id, setup.checks.folder, list, run);
      if (!allPassed(checks) && !run.stopped) {
        fixAttempts = 1;
        const failing = checks.filter((c) => c.status === 'fail' || c.status === 'error').map((c) => c.name);
        const fixMsg: ConversationMessage = { id: crypto.randomUUID(), role: 'user', text: `Step ${n} checks failed (${failing.join(', ')}): fix them`, at: now() };
        const fix = await this.planTurn(ws, board, run, fixMsg, checksFixPrompt(plan, step, n, failureReport(checks)));
        itemChanges = mergeItemChanges(itemChanges, fix.itemChanges);
        if (!fix.stopped && !run.stopped) checks = await this.runChecks(ws, board, plan.id, step.id, setup.checks.folder, list, run);
      }
    }
    const stopped = result.stopped || run.stopped;
    const checksFailed = !!checks && !allPassed(checks) && !stopped;

    const boardAfter = await this.store.getBoard(ws, board);
    const changes: StepChange[] = boardAfter.artifacts
      .filter((a) => a.id !== plan.id && a.version !== before.get(a.id))
      .map((a) => ({ artifactId: a.id, title: a.title, from: before.get(a.id) ?? 0, to: a.version }));
    let landed: StepCommit | null = null;
    if (git && tree) {
      const outcome = stopped ? ' (stopped)' : result.error ? ' (failed)' : checksFailed ? ' (checks failing)' : '';
      const message = `${stepSubject(step, n)}${outcome}\n\nStep ${n} of ${total} of the Tandem plan "${plan.title}".\n`;
      try {
        // A re-run folds into the step's earlier commit while that's still the tip.
        landed = await commitStep(git.folder, git.branch, tree, message, stepRun(pr, step.id).commit);
      } catch (err) {
        console.error('[agent] could not commit the step', err);
      }
    }
    let status: StepRun['status'] = 'todo';
    await this.setRun(ws, board, plan.id, (r) => {
      const cur = stepRun(r, step.id);
      const merged = mergeChanges(cur.changes, changes);
      const mergedItems = mergeItemChanges(cur.itemChanges, itemChanges);
      let next: StepRun = {
        ...cur,
        ...(merged.length ? { changes: merged } : {}),
        ...(mergedItems.length ? { itemChanges: mergedItems } : {}),
        ...(landed ? { commit: landed.commit, files: landed.files } : {}),
        ...(checks ? { checks } : {}),
        ...(fixAttempts ? { fixAttempts } : {}),
      };
      // The model normally records the outcome itself (update_plan_step); fill in when it didn't.
      if (cur.status === 'running') {
        if (stopped) next = { ...next, status: 'todo' };
        else if (result.error) next = { ...next, status: 'failed', summary: result.error, finishedAt: now() };
        else next = { ...next, status: 'done', summary: cur.summary ?? (firstSentence(result.text) || undefined), finishedAt: now() };
      }
      // Stopped while checking: the step isn't verified, so it goes back to do.
      if (stopped && checks) next = { ...next, status: 'todo' };
      // Failing checks overrule the model's own "done".
      if (checksFailed) {
        const failing = checks!.filter((c) => c.status === 'fail' || c.status === 'error').map((c) => c.name);
        next = { ...next, status: 'failed', summary: `Checks still failing after a fix attempt: ${failing.join(', ')}`, finishedAt: now() };
      }
      r.steps[step.id] = next;
      status = next.status;
      return r;
    });
    return status;
  }
}
