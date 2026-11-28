// Data model shared by the main process (which owns the files) and the renderer.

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
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  updatedAt: string;
  boardCount: number;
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
}

export type ArtifactKind = 'html' | 'markdown' | 'mermaid' | 'diagram';

export const ARTIFACT_EXT: Record<ArtifactKind, string> = { html: 'html', markdown: 'md', mermaid: 'mmd', diagram: 'json' };

/** Position and size in world (canvas) coordinates. */
export interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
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
}

// ── Conversation with the agent ───────────────────────────────────────────

/** Something the agent did to the board during a turn, shown as a chip in the rail. */
export interface ActivityItem {
  kind: 'created' | 'updated' | 'renamed' | 'deleted';
  artifactId: string;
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
}

/** One board's conversation, kept in boards/<id>/conversation.json. */
export interface Conversation {
  /** Agent SDK session to resume, so the model keeps its own history. */
  sessionId?: string;
  messages: ConversationMessage[];
}

/** Streamed from the main process while a turn runs. */
export type AgentEvent = { workspaceId: string; boardId: string } & (
  | { type: 'start'; user: ConversationMessage; assistantId: string }
  | { type: 'text'; delta: string }
  | { type: 'activity'; item: ActivityItem }
  | { type: 'artifact'; op: 'created' | 'updated'; artifact: Artifact }
  | { type: 'removed'; ids: string[] }
  | { type: 'note'; note: Note }
  | { type: 'done'; message: ConversationMessage }
);

/** The API the preload script exposes on `window.tandem`. */
export interface TandemApi {
  platform: string;
  workspaces: {
    root(): Promise<string>;
    list(): Promise<WorkspaceSummary[]>;
    create(name: string): Promise<Workspace>;
    get(id: string): Promise<Workspace>;
    rename(id: string, name: string): Promise<Workspace>;
    remove(id: string): Promise<void>;
  };
  boards: {
    create(workspaceId: string, name: string): Promise<Board>;
    get(workspaceId: string, boardId: string): Promise<Board>;
    rename(workspaceId: string, boardId: string, name: string): Promise<Board>;
    remove(workspaceId: string, boardId: string): Promise<Workspace>;
    saveViewport(workspaceId: string, boardId: string, viewport: Viewport): Promise<void>;
  };
  agent: {
    conversation(workspaceId: string, boardId: string): Promise<Conversation>;
    /** Starts a turn; progress arrives through onEvent. Rejects if a turn is already running on this board. */
    send(workspaceId: string, boardId: string, text: string, noteIds?: string[]): Promise<void>;
    stop(workspaceId: string, boardId: string): Promise<void>;
    running(workspaceId: string, boardId: string): Promise<boolean>;
    /** Forgets the history and starts a fresh session. */
    reset(workspaceId: string, boardId: string): Promise<void>;
    onEvent(cb: (e: AgentEvent) => void): () => void;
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
  };
}
