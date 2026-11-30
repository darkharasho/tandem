// Data model shared by the main process (which owns the files) and the renderer.

import type { AppSettings } from './settings';
import type { RepoStatus } from './branchStatus';
import type { DiagramLayout } from './diagram';

export const SCHEMA_VERSION = 1;

export interface BoardRef {
  id: string;
  name: string;
}

export interface Workspace {
  schemaVersion: number;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  boards: BoardRef[];
  /** A project folder (often a git repo) the AI works in: it can read, edit and run commands there. */
  folder?: string;
  /** Run the AI's shell commands in this workspace without asking each time. */
  autoApproveShell?: boolean;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  updatedAt: string;
  boardCount: number;
  folder?: string;
}

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface Board {
  schemaVersion: number;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  viewport: Viewport;
  artifacts: Artifact[];
  /** Anchored notes pinned to this board's artifacts. */
  notes: Note[];
  /** Stickies, shapes and arrows. Missing in old board.json files (read as []). */
  items: BoardItem[];
  /** Shared stacking order of artifact and item ids, bottom to top; unlisted ids go on top. */
  order?: string[];
}

export type ArtifactKind = 'html' | 'markdown' | 'mermaid' | 'diagram' | 'plan';

export const ARTIFACT_EXT: Record<ArtifactKind, string> = { html: 'html', markdown: 'md', mermaid: 'mmd', diagram: 'json', plan: 'json' };

/** Position and size in world (canvas) coordinates. */
export interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type ItemColor = 'yellow' | 'pink' | 'green' | 'blue' | 'purple';
export type ShapeType = 'rect' | 'ellipse' | 'diamond';
export type ItemAuthor = 'you' | 'ai';

export const ITEM_COLORS: readonly ItemColor[] = ['yellow', 'pink', 'green', 'blue', 'purple'];
export const SHAPE_TYPES: readonly ShapeType[] = ['rect', 'ellipse', 'diamond'];

interface ItemBase {
  id: string;
  createdAt: string;
  updatedAt: string;
  by: ItemAuthor;
  /** Done items stay visible (dimmed) but are no longer sent as direction. */
  done?: boolean;
  /** The AI's one-line account of what it did, set when it marks one done. */
  resolution?: string;
}

export interface StickyItem extends ItemBase, Frame { type: 'sticky'; text: string; color: ItemColor }
export interface ShapeItem extends ItemBase, Frame { type: 'shape'; shape: ShapeType; text: string; color: ItemColor }

/** An arrow end is attached to a sticky, shape or artifact id, or free at a world point. */
export type ArrowEnd = { id: string } | { x: number; y: number };
export interface ArrowItem extends ItemBase { type: 'arrow'; from: ArrowEnd; to: ArrowEnd; text?: string }

export type BoardItem = StickyItem | ShapeItem | ArrowItem;

export type NewItem =
  | { type: 'sticky'; text?: string; color?: ItemColor; frame: Frame }
  | { type: 'shape'; shape: ShapeType; text?: string; color?: ItemColor; frame: Frame }
  | { type: 'arrow'; from: ArrowEnd; to: ArrowEnd; text?: string };

export interface ItemPatch {
  text?: string;
  color?: ItemColor;
  shape?: ShapeType;
  frame?: Frame;
  from?: ArrowEnd;
  to?: ArrowEnd;
  done?: boolean;
  resolution?: string;
}

/** One item's state before a change (null if it didn't exist), for undo. */
export interface ItemChange {
  id: string;
  before: BoardItem | null;
}

/**
 * Artifact metadata, kept in board.json. The source itself lives next to it as
 * one file per version (artifacts/<id>/v<n>.<ext>), so history is free.
 */
export interface Artifact extends Frame {
  id: string;
  kind: ArtifactKind;
  title: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  /** Plans only: how far the run has got. Not versioned (it isn't content). */
  plan?: PlanRun;
}

/** Who made a version. */
export type VersionAuthor = 'you' | 'ai' | 'restore';

/** Why a version exists, kept in artifacts/<id>/history.json. */
export interface VersionOrigin {
  by: VersionAuthor;
  /** e.g. "Step 2: Add streaks", "Restored v3", "Forked from Tracker v2". */
  note?: string;
}

/** One entry on an artifact's timeline. `by` is missing for versions made before history was kept. */
export interface VersionInfo {
  version: number;
  at: string;
  by?: VersionAuthor;
  note?: string;
}

export interface NewArtifact {
  kind: ArtifactKind;
  title: string;
  source: string;
  frame: Frame;
}

/** Where a pick-mode click landed inside an HTML artifact (used by anchored notes). */
export interface PickedAnchor {
  selector: string;
  textQuote: string;
  /** The element's box in document coordinates (scroll included). */
  rect: { x: number; y: number; w: number; h: number };
  /** Where in that box the click was, as fractions. */
  at: { x: number; y: number };
  /** The click in frame coordinates, for placing the composer. */
  point: { x: number; y: number };
  tag: string;
}

/** A resolved anchor: the element's box in the card body's coordinates. */
export interface LocatedAnchor {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Which clue found it; 'rect' means the original spot (the element is gone). */
  how: 'node' | 'selector' | 'text' | 'rect';
}

// ── Anchored notes ────────────────────────────────────────────────────────

/**
 * Where a note is pinned inside an artifact. Several clues, tried in order, so
 * the pin survives the artifact being rewritten:
 *   nodeId (diagrams) → selector, if its text still matches → textQuote → rect.
 * No clues at all means the note is about the whole card.
 * `rect` is in the artifact's content pixels (scroll included), for the fallback.
 */
export interface NoteAnchor {
  nodeId?: string;
  selector?: string;
  textQuote?: string;
  rect?: { x: number; y: number; w: number; h: number };
  /** Where in the element the pin sits, as fractions of its box (default top-left). */
  at?: { x: number; y: number };
  /** Short human description of the spot ("“Total” label", "Validate node"). */
  label?: string;
}

export type NoteStatus = 'open' | 'addressed';

export interface Note {
  id: string;
  artifactId: string;
  anchor: NoteAnchor;
  body: string;
  status: NoteStatus;
  /** Artifact version the note was pinned on. */
  version: number;
  createdAt: string;
  updatedAt: string;
  /** The AI's one-line account of what it did, when it marked the note addressed. */
  resolution?: string;
  /** Earlier answers and the user's replies to them, oldest first. */
  thread?: NoteReply[];
}

export interface NoteReply {
  by: 'user' | 'ai';
  text: string;
  at: string;
}

export interface NewNote {
  artifactId: string;
  anchor: NoteAnchor;
  body: string;
}

export interface NotePatch {
  body?: string;
  status?: NoteStatus;
  resolution?: string;
  /** The user answers the AI: its resolution moves into the thread and the note reopens. */
  reply?: string;
}

// ── Plans ─────────────────────────────────────────────────────────────────

/** A plan's content (its versioned source, as JSON). Step ids stay stable across edits. */
export interface PlanStep {
  id: string;
  title: string;
  detail?: string;
  /** Project paths the step expects to touch (relative to the folder), shown as chips. */
  files?: string[];
  /** Names of the checks that gate the step ("typecheck", "test"); left out means all detected checks, [] means none. */
  checks?: string[];
}

export interface PlanDoc {
  goal?: string;
  steps: PlanStep[];
}

export type StepStatus = 'todo' | 'running' | 'done' | 'failed' | 'skipped';

/** One artifact a step changed: from version `from` (0 = the step created it) to `to`. */
export interface StepChange {
  artifactId: string;
  title: string;
  from: number;
  to: number;
}

export type FileChangeKind = 'added' | 'modified' | 'deleted' | 'renamed';

/** One project file a step's commit changed. */
export interface StepFile {
  /** Path relative to the project folder, after the change. */
  path: string;
  kind: FileChangeKind;
  /** Lines added / removed (0 for binary files). */
  added: number;
  removed: number;
  /** Old path, for renames. */
  from?: string;
  /** Put back on its own (a revert commit), while the rest of the step stays. */
  reverted?: boolean;
}

/** A file's text before and after a step's commit, for the changes card. */
export interface StepFileDiff {
  before: string;
  after: string;
  /** Binary files have no text to show. */
  binary?: boolean;
  /** Either side was cut short for being very large. */
  truncated?: boolean;
}

/** queued / running: live while the checks run after a step. */
export type CheckStatus = 'queued' | 'running' | 'pass' | 'fail' | 'error' | 'skipped';

/** One project check (typecheck, test, lint…) run after a step. */
export interface CheckResult {
  name: string;
  command: string;
  status: CheckStatus;
  durationMs?: number;
  /** Tail of the output, kept for failures so the card and the agent can show it. */
  output?: string;
}

export interface StepRun {
  status: StepStatus;
  /** What the AI did (or why it failed), shown under the step. */
  summary?: string;
  changes?: StepChange[];
  /** Board items the step added, changed or removed, for undo. */
  itemChanges?: ItemChange[];
  /** The commit the step landed as, on the plan's branch. */
  commit?: string;
  /** Files that commit changed. */
  files?: StepFile[];
  /** The latest check run after the step (after any fix attempt). */
  checks?: CheckResult[];
  /** How many times failing checks were handed back to the agent. */
  fixAttempts?: number;
  finishedAt?: string;
}

/** draft: waiting for approval. paused: stopped part-way (or a step failed). */
export type PlanState = 'draft' | 'running' | 'paused' | 'done';

/** The git branch a plan runs on, created when the run starts. */
export interface PlanBranch {
  name: string;
  /** Branch it was cut from, and that branch's commit at the time. */
  base: string;
  baseCommit: string;
}

export interface PlanRun {
  state: PlanState;
  /** Pause asked for: the run stops after the current step. */
  pausing?: boolean;
  /** Set once the run has its own branch (project workspaces that are git repos). */
  branch?: PlanBranch;
  /** The check commands the user let this plan run, so resuming it doesn't ask again. */
  checksApproved?: string[];
  /** Keyed by step id; a step with no entry is todo. */
  steps: Record<string, StepRun>;
}

// ── Conversation with the agent ───────────────────────────────────────────

/** Something the agent did to the board during a turn, shown as a chip in the rail. */
export interface ActivityItem {
  /** file / command: work in the workspace's project folder (title is the path or the command). */
  kind: 'created' | 'updated' | 'renamed' | 'deleted' | 'done' | 'file' | 'command';
  /** For board changes, exactly one of artifactId / itemId is set. */
  artifactId?: string;
  itemId?: string;
  title: string;
}

export interface ConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  at: string;
  activity?: ActivityItem[];
  /** Set when the turn failed; the text holds whatever arrived first. */
  error?: string;
  /** Set when the user pressed Stop. */
  stopped?: boolean;
  /** Notes sent along with a user message. */
  noteIds?: string[];
  /** Board things (artifact or item ids) the user had selected when they sent it. */
  refs?: string[];
  /** Set on the message that starts a plan step (written by Tandem, not typed). */
  planStep?: { planId: string; stepId: string; n: number; total: number };
}

/** One board's conversation, kept in boards/<id>/conversation.json. */
export interface Conversation {
  /** Agent SDK session to resume, so the model keeps its own history. */
  sessionId?: string;
  messages: ConversationMessage[];
}

/** Which tool a live draft card comes from. */
export type DraftTool = 'create' | 'update' | 'edit';

/** What the AI is working on right now, for its cursor on the board. */
export interface ProgressTarget {
  /** An artifact, item or note id. */
  id?: string;
  /** A draft card being written. */
  draftId?: string;
  /** A free spot on the board, in world coordinates. */
  point?: { x: number; y: number };
}

/** Streamed from the main process while a turn runs. */
export type AgentEvent = { workspaceId: string; boardId: string } & (
  | { type: 'start'; user: ConversationMessage; assistantId: string }
  | { type: 'text'; delta: string }
  /** The model's summarized reasoning, streamed live (not saved with the reply). */
  | { type: 'thinking'; delta: string }
  /** What the model is doing right now ("Building “Timer” · 3.1k chars"); null when it's between steps. */
  | { type: 'progress'; label: string | null; /** The streaming tool call, without the mcp__canvas__ prefix. */ tool?: string; target?: ProgressTarget }
  /** A card the AI is writing, shown live on the board (never saved). `source` is the whole partial source so far. */
  | {
      type: 'draft';
      id: string;
      phase: 'start' | 'delta' | 'end' | 'cancel';
      tool: DraftTool;
      artifactId?: string;
      kind?: ArtifactKind;
      title?: string;
      frame?: Frame;
      source?: string;
    }
  | { type: 'activity'; item: ActivityItem }
  | { type: 'artifact'; op: 'created' | 'updated'; artifact: Artifact; /** The draft this card was written in. */ draftId?: string }
  | { type: 'removed'; ids: string[] }
  | { type: 'note'; note: Note }
  | { type: 'items'; items: BoardItem[]; removed?: string[] }
  | { type: 'busy'; busy: boolean }
  | { type: 'done'; message: ConversationMessage }
  | { type: 'approval'; request: ApprovalRequest }
  | { type: 'approvalDone'; id: string }
);

/** A shell command the AI wants to run, or a file outside the project folder it wants to change, waiting for the user. */
export interface ApprovalRequest {
  id: string;
  /** Absent means a command (older requests). */
  kind?: 'command' | 'edit';
  /** The command, or the file's absolute path for an edit. */
  command: string;
  description?: string;
}

/** allow: this once. always: this and later commands (and edits outside the folder) in the workspace. */
export type ApprovalDecision = 'allow' | 'always' | 'deny';

/** The API the preload script exposes on `window.tandem`. */
/** Auto-update progress, pushed from main as it changes. */
export interface UpdateState {
  /** latest: a check the user asked for found nothing newer. off: this build can't update itself (dev, portable). */
  phase: 'idle' | 'checking' | 'latest' | 'downloading' | 'ready' | 'error' | 'off';
  version?: string;
  percent?: number;
  message?: string;
}

/** GitHub sign-in, pushed from main as it changes. */
export interface GitHubState {
  /** False when this build has no OAuth app to sign in with. */
  configured: boolean;
  user?: { login: string; avatarUrl?: string };
  /** Waiting for the user to enter this code on GitHub. */
  pending?: { userCode: string; verificationUri: string; expiresAt: number };
  error?: string;
}

export interface TandemApi {
  platform: string;
  /** For the window controls the renderer draws on Linux. */
  windowControls: {
    minimize(): void;
    maximizeToggle(): void;
    close(): void;
    isMaximized(): Promise<boolean>;
    onMaximized(cb: (maximized: boolean) => void): () => void;
  };
  repo: {
    /** The project folder's branch, uncommitted count and the plan on that branch; null without a git folder. */
    status(workspaceId: string): Promise<RepoStatus | null>;
    /** Checks out the branch the current branch's plan was cut from. Rejects while that plan runs. */
    switchToBase(workspaceId: string): Promise<void>;
  };
  github: {
    state(): Promise<GitHubState>;
    /** Shows a code and opens GitHub; sign-in finishes in the background (see onState). */
    signIn(): Promise<GitHubState>;
    cancel(): Promise<GitHubState>;
    signOut(): Promise<GitHubState>;
    onState(cb: (state: GitHubState) => void): () => void;
  };
  settings: {
    get(): Promise<AppSettings>;
    update(patch: Partial<AppSettings>): Promise<AppSettings>;
  };
  updates: {
    version(): Promise<string>;
    state(): Promise<UpdateState>;
    check(): Promise<void>;
    /** Restarts into the downloaded update. */
    install(): Promise<void>;
    onState(cb: (state: UpdateState) => void): () => void;
  };
  workspaces: {
    root(): Promise<string>;
    list(): Promise<WorkspaceSummary[]>;
    create(name: string): Promise<Workspace>;
    get(id: string): Promise<Workspace>;
    rename(id: string, name: string): Promise<Workspace>;
    remove(id: string): Promise<void>;
    /** Asks for a folder; opens the workspace linked to it or makes one. Null if cancelled. */
    openFolder(): Promise<Workspace | null>;
    setAutoApproveShell(id: string, on: boolean): Promise<Workspace>;
  };
  boards: {
    create(workspaceId: string, name: string): Promise<Board>;
    get(workspaceId: string, boardId: string): Promise<Board>;
    rename(workspaceId: string, boardId: string, name: string): Promise<Board>;
    remove(workspaceId: string, boardId: string): Promise<Workspace>;
    saveViewport(workspaceId: string, boardId: string, viewport: Viewport): Promise<void>;
    saveOrder(workspaceId: string, boardId: string, order: string[]): Promise<void>;
  };
  agent: {
    conversation(workspaceId: string, boardId: string): Promise<Conversation>;
    /** Starts a turn; progress arrives through onEvent. Rejects if a turn is already running on this board. */
    send(workspaceId: string, boardId: string, text: string, noteIds?: string[], refs?: string[]): Promise<void>;
    stop(workspaceId: string, boardId: string): Promise<void>;
    running(workspaceId: string, boardId: string): Promise<boolean>;
    /** Forgets the history and starts a fresh session. */
    reset(workspaceId: string, boardId: string): Promise<void>;
    /** Answers an approval request. */
    approve(workspaceId: string, boardId: string, requestId: string, decision: ApprovalDecision): Promise<void>;
    /** Approval requests still waiting on this board (after switching back to it). */
    pendingApprovals(workspaceId: string, boardId: string): Promise<ApprovalRequest[]>;
    onEvent(cb: (e: AgentEvent) => void): () => void;
  };
  plans: {
    /** Replaces the plan's steps (the user's edits; amends the latest version). */
    edit(workspaceId: string, boardId: string, planId: string, doc: PlanDoc): Promise<Artifact>;
    /** Skip a step, or put it back to do. */
    setStep(workspaceId: string, boardId: string, planId: string, stepId: string, status: 'todo' | 'skipped'): Promise<Artifact>;
    /** Approves and runs the plan from its first step still to do. Rejects if the board is busy. */
    run(workspaceId: string, boardId: string, planId: string): Promise<void>;
    /** Stop after the current step. (agent.stop stops at once.) */
    pause(workspaceId: string, boardId: string): Promise<void>;
    /** Puts back the artifacts a step changed, and marks it to do again. */
    undoStep(workspaceId: string, boardId: string, planId: string, stepId: string): Promise<void>;
    /** One file of a step's commit, before and after. */
    stepDiff(workspaceId: string, boardId: string, planId: string, stepId: string, path: string): Promise<StepFileDiff>;
    /** Reverts one file of a step's commit (a new commit), keeping the rest of the step. */
    revertFile(workspaceId: string, boardId: string, planId: string, stepId: string, path: string): Promise<Artifact>;
  };
  items: {
    create(workspaceId: string, boardId: string, input: NewItem): Promise<BoardItem>;
    update(workspaceId: string, boardId: string, patches: Record<string, ItemPatch>): Promise<BoardItem[]>;
    remove(workspaceId: string, boardId: string, ids: string[]): Promise<{ removed: string[]; updated: BoardItem[] }>;
  };
  notes: {
    create(workspaceId: string, boardId: string, input: NewNote): Promise<Note>;
    update(workspaceId: string, boardId: string, noteId: string, patch: NotePatch): Promise<Note>;
    remove(workspaceId: string, boardId: string, noteId: string): Promise<void>;
  };
  artifacts: {
    create(workspaceId: string, boardId: string, input: NewArtifact): Promise<Artifact>;
    source(workspaceId: string, boardId: string, artifactId: string, version?: number): Promise<string>;
    updateSource(workspaceId: string, boardId: string, artifactId: string, source: string): Promise<Artifact>;
    rename(workspaceId: string, boardId: string, artifactId: string, title: string): Promise<Artifact>;
    setFrames(workspaceId: string, boardId: string, frames: Record<string, Frame>): Promise<void>;
    remove(workspaceId: string, boardId: string, artifactIds: string[]): Promise<void>;
    /** Hand-placed diagram node positions (not versioned; survive content revisions). */
    layout(workspaceId: string, boardId: string, artifactId: string): Promise<DiagramLayout>;
    saveLayout(workspaceId: string, boardId: string, artifactId: string, layout: DiagramLayout): Promise<void>;
    /** URL of the sandboxed document for an HTML artifact version. */
    url(workspaceId: string, boardId: string, artifactId: string, version: number): string;
    /** The artifact's timeline, oldest first. */
    versions(workspaceId: string, boardId: string, artifactId: string): Promise<VersionInfo[]>;
    /** Makes an old version the latest again (as a new version; nothing is lost). */
    restore(workspaceId: string, boardId: string, artifactId: string, version: number): Promise<Artifact>;
    /** Copies a version into a new card beside the original. */
    fork(workspaceId: string, boardId: string, artifactId: string, version: number): Promise<Artifact>;
    /**
     * Saves a version as a standalone .html file (asks where). HTML artifacts
     * export their own source; native cards pass `snapshot`, their rendered body.
     * Resolves to the saved path, or null if the user cancelled.
     */
    exportHtml(workspaceId: string, boardId: string, artifactId: string, version: number, snapshot?: string): Promise<string | null>;
  };
}
