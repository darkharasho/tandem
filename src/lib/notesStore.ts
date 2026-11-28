// The open board's notes and note UI state, shared by the board (pins,
// popovers) and the conversation rail (the "send to AI" tray).

import { useSyncExternalStore } from 'react';
import type { Note, NoteAnchor } from '../../shared/types';

export interface NoteDraft {
  artifactId: string;
  anchor: NoteAnchor;
  /** Where the composer opens, in the card body's coordinates. */
  point: { x: number; y: number };
}

export interface NotesState {
  /** `${workspaceId}/${boardId}` the notes belong to. */
  key: string;
  notes: Note[];
  /** Placing a note: the next click on a card pins one there. */
  placing: boolean;
  openId: string | null;
  draft: NoteDraft | null;
}

let state: NotesState = { key: '', notes: [], placing: false, openId: null, draft: null };
const listeners = new Set<() => void>();

function set(patch: Partial<NotesState> | ((s: NotesState) => Partial<NotesState>)) {
  const p = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...p };
  for (const l of listeners) l();
}

export const notes = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  /** Switches to a board's notes, clearing any half-done UI. */
  load(key: string, list: Note[]) {
    set({ key, notes: list, placing: false, openId: null, draft: null });
  },
  upsert(key: string, note: Note) {
    if (key !== state.key) return;
    set((s) => ({
      notes: s.notes.some((n) => n.id === note.id) ? s.notes.map((n) => (n.id === note.id ? note : n)) : [...s.notes, note],
    }));
  },
  remove(key: string, id: string) {
    if (key !== state.key) return;
    set((s) => ({ notes: s.notes.filter((n) => n.id !== id), openId: s.openId === id ? null : s.openId }));
  },
  removeForArtifacts(key: string, ids: string[]) {
    if (key !== state.key) return;
    const gone = new Set(ids);
    set((s) => ({
      notes: s.notes.filter((n) => !gone.has(n.artifactId)),
      draft: s.draft && gone.has(s.draft.artifactId) ? null : s.draft,
      openId: s.openId && s.notes.some((n) => n.id === s.openId && gone.has(n.artifactId)) ? null : s.openId,
    }));
  },
  setPlacing(on: boolean) {
    set({ placing: on, ...(on ? { openId: null, draft: null } : {}) });
  },
  open(id: string | null) {
    set({ openId: id, draft: null, placing: false });
  },
  startDraft(draft: NoteDraft | null) {
    set({ draft, openId: null, placing: false });
  },
};

export function useNotes<T>(pick: (s: NotesState) => T): T {
  return useSyncExternalStore(notes.subscribe, () => pick(state));
}

/** 1-based number shown on a note's pin (board order, oldest first). */
export const noteNumber = (all: Note[], id: string) => all.findIndex((n) => n.id === id) + 1;
