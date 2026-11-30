// What the AI may do in a workspace linked to a project folder. It works like
// a developer in that folder: reading and searching files (anywhere) and editing
// files in the folder is allowed outright; edits outside the folder and shell
// commands (git, gh, builds, tests…) ask the user first unless they've allowed
// commands for the workspace, and everything else is denied.

import fs from 'node:fs';
import path from 'node:path';

/** Built-in Claude Code tools a project workspace gets, on top of the canvas tools. */
export const PROJECT_TOOLS = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'];

const READS = new Set(['Read', 'Glob', 'Grep']);
const WRITES = new Set(['Write', 'Edit']);

export type Access =
  | { behavior: 'allow'; activity?: { kind: 'file' | 'command'; title: string } }
  | { behavior: 'deny'; message: string }
  /** command: the shell command, or for an edit the absolute path of the file. */
  | { behavior: 'ask'; kind: 'command' | 'edit'; command: string; description?: string };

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
  if (READS.has(tool)) return { behavior: 'allow' };
  if (WRITES.has(tool)) {
    const p = str(input.file_path);
    if (!p) return { behavior: 'deny', message: 'file_path is required.' };
    if (insideFolder(folder, p)) {
      return { behavior: 'allow', activity: { kind: 'file', title: path.relative(path.resolve(folder), path.resolve(folder, p)) } };
    }
    const abs = path.resolve(folder, p);
    if (autoApproveShell) return { behavior: 'allow', activity: { kind: 'file', title: abs } };
    return { behavior: 'ask', kind: 'edit', command: abs, description: 'Change a file outside the project folder?' };
  }
  if (tool === 'Bash') {
    const command = str(input.command)?.trim();
    if (!command) return { behavior: 'deny', message: 'command is required.' };
    if (autoApproveShell) return { behavior: 'allow', activity: { kind: 'command', title: command } };
    return { behavior: 'ask', kind: 'command', command, description: str(input.description) };
  }
  return { behavior: 'deny', message: `${tool} isn't available in Tandem.` };
}
