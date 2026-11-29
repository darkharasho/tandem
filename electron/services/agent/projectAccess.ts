// What the AI may do in a workspace linked to a project folder. It works like
// a developer in that folder: reading, searching and editing files there is
// allowed outright, shell commands (git, gh, builds, tests…) ask the user first
// unless they've allowed them for the workspace, and everything else is denied.

import fs from 'node:fs';
import path from 'node:path';

/** Built-in Claude Code tools a project workspace gets, on top of the canvas tools. */
export const PROJECT_TOOLS = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'];

const READS = new Set(['Read', 'Glob', 'Grep']);
const WRITES = new Set(['Write', 'Edit']);

export type Access =
  | { behavior: 'allow'; activity?: { kind: 'file' | 'command'; title: string } }
  | { behavior: 'deny'; message: string }
  | { behavior: 'ask'; command: string; description?: string };

/** Resolves symlinks in the longest existing prefix, so a link can't lead out of the folder. */
function real(p: string): string {
  let head = p;
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(head), ...tail);
    } catch {
      const up = path.dirname(head);
      if (up === head) return p;
      tail.unshift(path.basename(head));
      head = up;
    }
  }
}

/** Whether `p` (absolute, or relative to the folder) is the folder or inside it. */
export function insideFolder(folder: string, p: string): boolean {
  const root = real(path.resolve(folder));
  const target = real(path.resolve(root, p));
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

export function decideAccess(folder: string, tool: string, input: Record<string, unknown>, autoApproveShell: boolean): Access {
  if (READS.has(tool)) {
    const p = str(input.file_path) ?? str(input.path);
    if (p && !insideFolder(folder, p)) return { behavior: 'deny', message: `Only files inside ${folder} can be read.` };
    return { behavior: 'allow' };
  }
  if (WRITES.has(tool)) {
    const p = str(input.file_path);
    if (!p) return { behavior: 'deny', message: 'file_path is required.' };
    if (!insideFolder(folder, p)) return { behavior: 'deny', message: `Only files inside ${folder} can be changed.` };
    return { behavior: 'allow', activity: { kind: 'file', title: path.relative(path.resolve(folder), path.resolve(folder, p)) } };
  }
  if (tool === 'Bash') {
    const command = str(input.command)?.trim();
    if (!command) return { behavior: 'deny', message: 'command is required.' };
    if (autoApproveShell) return { behavior: 'allow', activity: { kind: 'command', title: command } };
    return { behavior: 'ask', command, description: str(input.description) };
  }
  return { behavior: 'deny', message: `${tool} isn't available in Tandem.` };
}
