// The active canvas tool (bottom toolbar). Shared by the board, the canvas and the toolbar.

import { useSyncExternalStore } from 'react';
import type { ShapeType } from '../../shared/types';

export type Tool = 'select' | 'hand' | 'sticky' | 'shape' | 'arrow';

export interface ToolState {
  tool: Tool;
  /** The shape the Shape tool places; remembered for the session. */
  shape: ShapeType;
  /** Space is held: pan temporarily, whatever the tool. */
  spaceHeld: boolean;
}

let state: ToolState = { tool: 'select', shape: 'rect', spaceHeld: false };
const listeners = new Set<() => void>();

function set(patch: Partial<ToolState>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

export const tools = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  set(tool: Tool) {
    if (tool !== state.tool) set({ tool });
  },
  setShape(shape: ShapeType) {
    if (shape !== state.shape) set({ shape });
  },
  setSpace(held: boolean) {
    if (held !== state.spaceHeld) set({ spaceHeld: held });
  },
};

export function useTool<T>(pick: (s: ToolState) => T): T {
  return useSyncExternalStore(tools.subscribe, () => pick(state));
}

const KEY_TOOL: Record<string, Tool> = { v: 'select', h: 'hand', s: 'sticky', r: 'shape', a: 'arrow' };

/** The tool a plain key press selects, or null (modifiers held, typing, or not a tool key). */
export function toolForKey(
  e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean },
  editing: boolean,
): Tool | null {
  if (editing || e.ctrlKey || e.metaKey || e.altKey) return null;
  return KEY_TOOL[e.key.toLowerCase()] ?? null;
}

export const isPanning = (s: Pick<ToolState, 'tool' | 'spaceHeld'>) => s.tool === 'hand' || s.spaceHeld;

const INTERACTIVE_ROLES = new Set(['button', 'menuitem', 'checkbox', 'switch']);

/** Whether a Space key press should act as "hold to pan" (vs. belonging to the focused control). */
export function spacePans(
  e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean },
  target: { tagName: string; isContentEditable?: boolean; role?: string | null; href?: boolean; inRail?: boolean } | null,
): boolean {
  if (e.key !== ' ' || e.ctrlKey || e.metaKey || e.altKey) return false;
  if (!target) return true;
  if (target.isContentEditable || target.inRail) return false;
  const tag = target.tagName.toUpperCase();
  if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'SUMMARY'].includes(tag)) return false;
  if (tag === 'A' && target.href) return false;
  if (target.role && INTERACTIVE_ROLES.has(target.role)) return false;
  return true;
}
