// Data model shared by the main process (which owns the files) and the renderer.
// Phase 1 only stores workspaces and boards; artifacts and notes get fleshed out
// in later phases, but the board file already reserves their arrays so the
// on-disk format doesn't need a migration when they land.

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
  /** Filled in by Phase 2 (canvas + artifacts). */
  artifacts: unknown[];
  /** Filled in by Phase 4 (anchored notes). */
  notes: unknown[];
}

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
}
