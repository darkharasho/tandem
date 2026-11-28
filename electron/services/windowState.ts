// Remembers the main window's size, position and maximised state. A canvas
// app wants room, so the first launch fills most of the screen.

import fs from 'node:fs';
import path from 'node:path';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState {
  bounds: Rect;
  maximized: boolean;
}

export const FIRST_RUN_FRACTION = 0.92;
/** Widest first-run shape (≈16:9); on ultrawide screens the window doesn't stretch edge to edge. */
export const MAX_ASPECT = 1.8;
/** First-run sizes snap down to a multiple of this, for tidy dimensions. */
export const SNAP = 16;
export const MIN_W = 900;
export const MIN_H = 600;

const snap = (n: number) => Math.floor(n / SNAP) * SNAP;

/**
 * Centred window: `fraction` of the work-area height, width capped at
 * MAX_ASPECT × height, both snapped down to a multiple of SNAP.
 */
export function defaultBounds(workArea: Rect, fraction = FIRST_RUN_FRACTION): Rect {
  const height = Math.max(MIN_H, snap(workArea.height * fraction));
  const width = Math.max(MIN_W, snap(Math.min(workArea.width * fraction, height * MAX_ASPECT)));
  return {
    width: Math.min(width, workArea.width),
    height: Math.min(height, workArea.height),
    x: workArea.x + Math.round((workArea.width - Math.min(width, workArea.width)) / 2),
    y: workArea.y + Math.round((workArea.height - Math.min(height, workArea.height)) / 2),
  };
}

/** Saved bounds are only reused if a good chunk of the window is on some display. */
export function isVisibleOn(bounds: Rect, workAreas: Rect[]): boolean {
  return workAreas.some((a) => {
    const w = Math.min(bounds.x + bounds.width, a.x + a.width) - Math.max(bounds.x, a.x);
    const h = Math.min(bounds.y + bounds.height, a.y + a.height) - Math.max(bounds.y, a.y);
    return w >= 200 && h >= 120;
  });
}

export function loadWindowState(file: string): WindowState | null {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8')) as WindowState;
    const b = s?.bounds;
    if (!b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) return null;
    if (b.width < MIN_W || b.height < MIN_H) return null;
    return { bounds: b, maximized: !!s.maximized };
  } catch {
    return null;
  }
}

export function saveWindowState(file: string, state: WindowState): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(state));
  } catch (err) {
    console.error('[window-state] save failed', err);
  }
}
