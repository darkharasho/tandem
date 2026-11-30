import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decideAccess, insideFolder } from '../electron/services/agent/projectAccess';

let dir: string;
let folder: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-access-'));
  folder = path.join(dir, 'repo');
  fs.mkdirSync(path.join(folder, 'src'), { recursive: true });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('insideFolder', () => {
  it('accepts the folder, files in it and relative paths', () => {
    expect(insideFolder(folder, folder)).toBe(true);
    expect(insideFolder(folder, path.join(folder, 'src/new/file.ts'))).toBe(true);
    expect(insideFolder(folder, 'src/a.ts')).toBe(true);
  });
  it('rejects paths outside, including ../ and sibling prefixes', () => {
    expect(insideFolder(folder, '../secret')).toBe(false);
    expect(insideFolder(folder, `${folder}-other/x`)).toBe(false);
    expect(insideFolder(folder, '/etc/passwd')).toBe(false);
  });
  it('rejects a symlink that leads out of the folder', () => {
    fs.symlinkSync(dir, path.join(folder, 'escape'));
    expect(insideFolder(folder, 'escape/outside.txt')).toBe(false);
  });
});

describe('decideAccess', () => {
  it('allows reads inside and outside the folder', () => {
    expect(decideAccess(folder, 'Read', { file_path: path.join(folder, 'src/a.ts') }, false).behavior).toBe('allow');
    expect(decideAccess(folder, 'Grep', { pattern: 'x' }, false).behavior).toBe('allow');
    expect(decideAccess(folder, 'Read', { file_path: path.join(dir, 'other/b.ts') }, false).behavior).toBe('allow');
    expect(decideAccess(folder, 'Glob', { pattern: '*', path: dir }, false).behavior).toBe('allow');
  });
  it('allows edits inside with a file activity', () => {
    expect(decideAccess(folder, 'Edit', { file_path: path.join(folder, 'src/a.ts') }, false)).toEqual({
      behavior: 'allow',
      activity: { kind: 'file', title: path.join('src', 'a.ts') },
    });
    expect(decideAccess(folder, 'Write', {}, false).behavior).toBe('deny');
  });
  it('asks before an edit outside the folder unless the workspace allows commands', () => {
    const outside = path.join(dir, 'other/x.ts');
    expect(decideAccess(folder, 'Write', { file_path: outside }, false)).toEqual({
      behavior: 'ask',
      kind: 'edit',
      command: outside,
      description: 'Change a file outside the project folder?',
    });
    expect(decideAccess(folder, 'Edit', { file_path: '../other/x.ts' }, true)).toEqual({
      behavior: 'allow',
      activity: { kind: 'file', title: outside },
    });
  });
  it('asks before shell commands unless the workspace allows them', () => {
    expect(decideAccess(folder, 'Bash', { command: 'git push', description: 'Push' }, false)).toEqual({
      behavior: 'ask',
      kind: 'command',
      command: 'git push',
      description: 'Push',
    });
    expect(decideAccess(folder, 'Bash', { command: 'npm test' }, true)).toEqual({
      behavior: 'allow',
      activity: { kind: 'command', title: 'npm test' },
    });
  });
  it('denies any other tool', () => {
    expect(decideAccess(folder, 'WebFetch', { url: 'https://x' }, true).behavior).toBe('deny');
  });
});
