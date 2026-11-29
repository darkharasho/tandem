// Live "what is the AI doing" labels, built from the model's stream before a
// tool has run. Writing a large artifact can take a while; this lets the rail
// say "Building “Pomodoro timer” · 4.2k chars" instead of sitting on "Thinking".

import type { ProgressTarget } from '../../../shared/types';
import type { StreamedInput } from './drafts';

const CANVAS_PREFIX = /^mcp__canvas__/;

/** A tool name without the canvas server's prefix. */
export const bareTool = (tool: string) => tool.replace(CANVAS_PREFIX, '');

/** The value of a string field once it has fully arrived in partial tool-input JSON. */
export function partialField(json: string, field: string): string | undefined {
  const m = json.match(new RegExp(`"${field}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`));
  if (!m) return undefined;
  try {
    return JSON.parse(`"${m[1]}"`) as string;
  } catch {
    return m[1];
  }
}

const quote = (s: string | undefined) => (s ? `“${s.length > 48 ? s.slice(0, 47) + '…' : s}”` : '');
const size = (n: number) => (n < 1000 ? `${n} chars` : `${(n / 1000).toFixed(1)}k chars`);
const base = (p: string) => p.split(/[\\/]/).pop() || p;

/** A short label for a tool call whose input is still streaming. */
export function toolLabel(tool: string, input: string): string {
  const name = bareTool(tool);
  const title = partialField(input, 'title');
  const file = partialField(input, 'file_path');
  let label: string;
  switch (name) {
    case 'create_artifact':
      label = `Building ${quote(title) || 'an artifact'}`;
      break;
    case 'update_artifact':
    case 'edit_artifact':
      label = `Updating ${quote(title) || 'an artifact'}`;
      break;
    case 'read_artifact':
      label = 'Reading an artifact';
      break;
    case 'list_artifacts':
    case 'list_items':
    case 'list_notes':
      label = 'Looking over the board';
      break;
    case 'propose_plan':
      label = `Drafting ${quote(title) || 'a plan'}`;
      break;
    case 'update_plan_step':
      label = 'Updating the plan';
      break;
    case 'add_sticky':
      label = 'Adding a sticky';
      break;
    case 'add_shape':
    case 'add_arrow':
    case 'update_item':
      label = 'Drawing on the board';
      break;
    case 'Read':
      label = file ? `Reading ${base(file)}` : 'Reading a file';
      break;
    case 'Write':
    case 'Edit':
      label = file ? `Editing ${base(file)}` : 'Editing a file';
      break;
    case 'Grep':
    case 'Glob':
      label = 'Searching the project';
      break;
    case 'Bash':
      label = 'Preparing a command';
      break;
    default:
      label = 'Working';
  }
  // Only worth showing when there's a lot of it (artifact source, file contents).
  return input.length >= 400 ? `${label} · ${size(input.length)}` : label;
}

const ON_ID = new Set(['read_artifact', 'update_artifact', 'edit_artifact', 'rename_artifact', 'update_item', 'mark_item_done', 'resolve_note']);

/** What the AI's cursor should go to for a tool call so far (undefined: nothing yet). */
export function toolTarget(tool: string, input: StreamedInput, toolUseId?: string): ProgressTarget | undefined {
  const name = bareTool(tool);
  if (name === 'create_artifact') return toolUseId ? { draftId: toolUseId } : undefined;
  if (ON_ID.has(name)) {
    const id = input.field('id');
    return id ? { id } : undefined;
  }
  if (name === 'add_sticky' || name === 'add_shape') {
    const near = input.field('near');
    if (near) return { id: near };
    const x = input.number('x');
    const y = input.number('y');
    return x !== undefined && y !== undefined ? { point: { x, y } } : undefined;
  }
  return undefined;
}
