import { createSdkMcpServer, tool, type McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { ITEM_COLORS, SHAPE_TYPES } from '../../../shared/types';
import { CanvasTools, ToolError } from './canvasTools';

export const CANVAS_SERVER = 'canvas';
const NAMES = ['list_artifacts', 'read_artifact', 'create_artifact', 'update_artifact', 'edit_artifact', 'rename_artifact', 'delete_artifact', 'list_notes', 'resolve_note', 'propose_plan', 'update_plan_step', 'start_plan', 'list_items', 'add_sticky', 'add_shape', 'add_arrow', 'update_item', 'mark_item_done', 'delete_items'] as const;
/** Fully-qualified tool names, for allowedTools. */
export const CANVAS_TOOL_NAMES = NAMES.map((n) => `mcp__${CANVAS_SERVER}__${n}`);

type Result = { content: { type: 'text'; text: string }[]; isError?: boolean };

/** Runs a tool body, turning ToolErrors into error results the model can act on. */
async function run(fn: () => Promise<string>): Promise<Result> {
  try {
    return { content: [{ type: 'text', text: await fn() }] };
  } catch (err) {
    if (err instanceof ToolError) return { content: [{ type: 'text', text: err.message }], isError: true };
    // Store validation errors (bad title, too large…) are also the model's to fix.
    const msg = err instanceof Error ? err.message : String(err);
    return { content: [{ type: 'text', text: `Failed: ${msg}` }], isError: true };
  }
}

const COLOR = z.enum(ITEM_COLORS as [string, ...string[]]) as unknown as z.ZodType<(typeof ITEM_COLORS)[number]>;
const SHAPE = z.enum(SHAPE_TYPES as [string, ...string[]]) as unknown as z.ZodType<(typeof SHAPE_TYPES)[number]>;
const END = z.union([z.string(), z.object({ x: z.number(), y: z.number() })]);
const KIND = z.enum(['html', 'diagram', 'markdown', 'mermaid', 'plan']);

/** The board's tools, exposed to the agent as an in-process MCP server. */
export function buildCanvasServer(t: CanvasTools): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({
    name: CANVAS_SERVER,
    version: '1.0.0',
    tools: [
      tool('list_artifacts', 'List the artifacts on the board with ids, kinds, versions, positions and sizes.', {}, () =>
        run(() => t.list()),
      ),
      tool(
        'read_artifact',
        "Read an artifact's source (the latest version unless a version is given).",
        { id: z.string(), version: z.number().int().positive().optional() },
        (a) => run(() => t.read(a.id, a.version)),
      ),
      tool(
        'create_artifact',
        'Create a new artifact on the board. It appears live, placed beside the existing ones, and sizes itself to its content.',
        {
          kind: KIND,
          title: z.string().describe('Short card title, a few words'),
          // Size before source: the board places the live draft from these, before the source streams.
          width: z.number().int().min(180).max(2400).optional().describe('Card width in px; defaults suit each kind'),
          height: z.number().int().min(110).max(2400).optional(),
          source: z.string().describe('Full source: HTML, diagram JSON, Markdown, Mermaid, or plan JSON'),
        },
        (a) => run(() => t.create(a)),
      ),
      tool(
        'update_artifact',
        "Replace an artifact's whole source (saved as a new version; earlier versions are kept). Optionally retitle it.",
        { id: z.string(), source: z.string(), title: z.string().optional() },
        (a) => run(() => t.update(a)),
      ),
      tool(
        'edit_artifact',
        "Change part of an artifact by exact text replacement on its latest source (saved as a new version). old_string must match exactly once unless replace_all is set.",
        { id: z.string(), old_string: z.string(), new_string: z.string(), replace_all: z.boolean().optional() },
        (a) => run(() => t.edit(a)),
      ),
      tool('rename_artifact', "Change an artifact's title.", { id: z.string(), title: z.string() }, (a) =>
        run(() => t.rename(a.id, a.title)),
      ),
      tool(
        'delete_artifact',
        'Delete artifacts from the board (moved to the workspace trash). Only when the user asks for it.',
        { ids: z.array(z.string()).min(1) },
        (a) => run(() => t.remove(a.ids)),
      ),
      tool(
        'list_notes',
        "List the notes the user has pinned to artifacts: where each is anchored and what it says. Open notes by default.",
        { status: z.enum(['open', 'addressed', 'all']).optional() },
        (a) => run(() => t.listNotes(a.status)),
      ),
      tool(
        'resolve_note',
        "Mark a note addressed once you've acted on it. The summary is shown on the note's pin, so keep it to a short phrase about what changed.",
        { id: z.string(), summary: z.string().describe('A few words, e.g. "Enlarged the total and made it bold"') },
        (a) => run(() => t.resolveNote(a.id, a.summary)),
      ),
      tool(
        'propose_plan',
        'Put a plan on the board for the user to review, edit and approve. Use it before larger, multi-part work instead of starting straight away. Steps run one at a time, each as its own turn.',
        {
          title: z.string().describe('Short card title, e.g. "Plan: onboarding flow"'),
          goal: z.string().optional().describe('One sentence: what the finished work is'),
          steps: z
            .array(
              z.object({
                title: z.string().describe('Imperative, a few words'),
                detail: z.string().optional().describe('What exactly this step produces or changes'),
                files: z.array(z.string()).max(50).optional().describe('Project paths (relative) the step expects to create or change, when it changes code'),
                checks: z.array(z.string()).max(20).optional().describe('Checks that must pass after the step, e.g. ["typecheck", "test"]; omit for all of them, [] for a step with nothing to check (docs, notes, board work)'),
              }),
            )
            .min(1)
            .max(40),
        },
        (a) => run(() => t.proposePlan(a)),
      ),
      tool(
        'update_plan_step',
        "Record a plan step's outcome: done (with a short summary of what changed), failed (with the reason), or skipped.",
        {
          plan_id: z.string(),
          step_id: z.string(),
          status: z.enum(['done', 'failed', 'skipped']),
          summary: z.string().describe('A few words, shown under the step'),
        },
        (a) => run(() => t.updatePlanStep(a)),
      ),
      tool(
        'start_plan',
        'Start running a plan once this reply ends. Only when the user has told you to go ahead with it.',
        { id: z.string() },
        (a) => run(() => t.startPlan(a.id)),
      ),
      tool('list_items', 'List the stickies, shapes and arrows on the board (including done ones) with ids, colours, authors, positions and sizes.', {}, () =>
        run(() => t.listItems()),
      ),
      tool(
        'add_sticky',
        'Put a sticky note on the board. Give near (an artifact or item id) to place it beside that, or x and y; otherwise it goes after everything else.',
        { text: z.string(), color: COLOR.optional(), near: z.string().optional(), x: z.number().optional(), y: z.number().optional() },
        (a) => run(() => t.addSticky(a)),
      ),
      tool(
        'add_shape',
        'Put a shape (rect, ellipse or diamond) on the board, e.g. for a flow sketch. Placement works like add_sticky; the default size is 160×100.',
        {
          shape: SHAPE,
          text: z.string().optional(),
          color: COLOR.optional(),
          near: z.string().optional(),
          x: z.number().optional(),
          y: z.number().optional(),
          w: z.number().optional(),
          h: z.number().optional(),
        },
        (a) => run(() => t.addShape(a)),
      ),
      tool(
        'add_arrow',
        'Draw an arrow. Each end is the id of an artifact, sticky or shape (it stays attached when that moves) or a free {x, y} point.',
        { from: END, to: END, text: z.string().optional().describe('A short label') },
        (a) => run(() => t.addArrow(a)),
      ),
      tool(
        'update_item',
        "Change a sticky, shape or arrow's text, or a sticky or shape's colour, position or size.",
        { id: z.string(), text: z.string().optional(), color: COLOR.optional(), x: z.number().optional(), y: z.number().optional(), w: z.number().optional(), h: z.number().optional() },
        (a) => run(() => t.updateItem(a)),
      ),
      tool(
        'mark_item_done',
        "Mark a sticky or shape handled once you've acted on it. The resolution is shown on it; keep it to a short phrase.",
        { id: z.string(), resolution: z.string().describe('A few words, e.g. "Made the totals bigger"') },
        (a) => run(() => t.markItemDone(a.id, a.resolution)),
      ),
      tool('delete_items', 'Delete stickies, shapes or arrows. Only your own items, or when the user asks.', { ids: z.array(z.string()).min(1) }, (a) =>
        run(() => t.deleteItems(a.ids)),
      ),
    ],
  });
}
