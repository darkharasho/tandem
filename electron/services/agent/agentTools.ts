import { createSdkMcpServer, tool, type McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { CanvasTools, ToolError } from './canvasTools';

export const CANVAS_SERVER = 'canvas';
const NAMES = ['list_artifacts', 'read_artifact', 'create_artifact', 'update_artifact', 'edit_artifact', 'rename_artifact', 'delete_artifact', 'list_notes', 'resolve_note'] as const;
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

const KIND = z.enum(['html', 'diagram', 'markdown', 'mermaid']);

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
          source: z.string().describe('Full source: HTML, diagram JSON, Markdown or Mermaid'),
          width: z.number().int().min(180).max(2400).optional().describe('Card width in px; defaults suit each kind'),
          height: z.number().int().min(110).max(2400).optional(),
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
    ],
  });
}
