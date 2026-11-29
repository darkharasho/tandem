// Git for plan runs: each run gets its own branch and each step lands as one
// commit on it, so a step can be reviewed and undone on its own.
//
// The user's working tree is never stashed, reset or rewritten. A step's
// commit holds only the files that changed while the step ran (found by
// snapshotting the working tree before and after into a throwaway index), so
// uncommitted work the user already had stays uncommitted. Commits are built
// with plumbing (commit-tree, update-ref), which skips hooks and never touches
// the user's staged changes outside the step's files.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FileChangeKind, PlanBranch, StepFile, StepFileDiff } from '../../shared/types';
import { validBranchName } from '../../shared/plan';

const TIMEOUT_MS = 60_000;
const FALLBACK_IDENT = { name: 'Tandem', email: 'tandem@localhost' };

export class GitError extends Error {}

interface RunOpts {
  /** Extra environment (e.g. a throwaway GIT_INDEX_FILE). */
  env?: Record<string, string>;
  /** Written to stdin. */
  input?: string;
  /** Exit codes that aren't failures (e.g. 1 for `diff --quiet`). */
  ok?: number[];
}

/** Runs git and returns stdout (and the exit code, for callers that allow non-zero ones). */
export function git(cwd: string, args: string[], opts: RunOpts = {}): Promise<{ out: string; code: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd,
      env: {
        ...process.env,
        // Never wait on a prompt, read paths literally, and parse stable English output.
        GIT_TERMINAL_PROMPT: '0',
        GIT_LITERAL_PATHSPECS: '1',
        LC_ALL: 'C',
        ...opts.env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => err.push(d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new GitError(`Could not run git: ${e.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const c = code ?? -1;
      if (c === 0 || opts.ok?.includes(c)) resolve({ out: Buffer.concat(out).toString('utf8'), code: c });
      else reject(new GitError(`git ${args[0]} failed: ${Buffer.concat(err).toString('utf8').trim() || `exit ${c}`}`));
    });
    child.stdin.on('error', () => undefined); // git may exit before reading everything
    child.stdin.end(opts.input ?? '');
  });
}

const run = async (cwd: string, args: string[], opts?: RunOpts) => (await git(cwd, args, opts)).out.trim();

function* chunks(paths: string[], size = 200): Generator<string[]> {
  for (let i = 0; i < paths.length; i += size) yield paths.slice(i, i + size);
}

/** NUL-separated paths, for --pathspec-from-file. */
const pathspec = (paths: string[]) => paths.join('\0');

/** The repo a project folder belongs to. */
export interface Repo {
  /** Top of the work tree: git runs from here, so paths are repo-relative. */
  top: string;
  /** The folder's place in the repo ("" or "sub/dir/"), stripped from paths we report. */
  prefix: string;
}

export async function openRepo(folder: string): Promise<Repo | null> {
  try {
    const top = await run(folder, ['rev-parse', '--show-toplevel']);
    const prefix = await run(folder, ['rev-parse', '--show-prefix']);
    return { top, prefix };
  } catch {
    return null;
  }
}

/** The checked-out branch, or null when HEAD is detached or unborn. */
export async function currentBranch(repo: Repo): Promise<string | null> {
  const { out, code } = await git(repo.top, ['symbolic-ref', '--short', '-q', 'HEAD'], { ok: [1] });
  if (code !== 0) return null;
  const name = out.trim();
  const born = await git(repo.top, ['rev-parse', '--verify', '-q', 'HEAD'], { ok: [1] });
  return born.code === 0 ? name : null;
}

const head = (repo: Repo) => run(repo.top, ['rev-parse', 'HEAD']);

/** "Plan: Guest checkout!" → "guest-checkout". */
export function branchSlug(title: string, fallback: string): string {
  const slug = title
    .replace(/^\s*plan\s*:\s*/i, '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return slug || fallback.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'plan';
}

export type BranchStart = { ok: true; branch: PlanBranch } | { ok: false; reason: string };

/**
 * Creates and checks out `feat/<slug>` from the current branch. Uncommitted
 * changes come along untouched (same commit, so switching can't conflict).
 */
export async function startBranch(folder: string, title: string, planId: string): Promise<BranchStart> {
  const repo = await openRepo(folder);
  if (!repo) return { ok: false, reason: 'the project folder is not a git repository' };
  const base = await currentBranch(repo);
  if (!base) return { ok: false, reason: 'HEAD is detached or has no commits yet' };
  if ((await run(repo.top, ['ls-files', '-u'])) !== '') return { ok: false, reason: 'the repository has unresolved merge conflicts' };
  const baseCommit = await head(repo);
  const stem = `feat/${branchSlug(title, planId)}`;
  let name = stem;
  for (let n = 2; ; n++) {
    const exists = await git(repo.top, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`], { ok: [1] });
    if (exists.code !== 0) break;
    name = `${stem}-${n}`;
  }
  if (!validBranchName(name) || !validBranchName(base)) return { ok: false, reason: `can't make a branch name from "${title}"` };
  await run(repo.top, ['switch', '-q', '-c', name]);
  return { ok: true, branch: { name, base, baseCommit } };
}

/** True when the repo has this branch checked out (the user may have switched away mid-plan). */
export async function onBranch(folder: string, branch: string): Promise<boolean> {
  const repo = await openRepo(folder);
  return !!repo && (await currentBranch(repo)) === branch;
}

/** Runs fn with a throwaway index, so the user's real index is never touched. */
async function withTempIndex<T>(repo: Repo, fn: (env: Record<string, string>) => Promise<T>, seedFromReal = false): Promise<T> {
  const file = path.join(os.tmpdir(), `tandem-index-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  try {
    if (seedFromReal) {
      // Starting from the real index keeps git's stat cache, so unchanged files aren't rehashed.
      const real = path.resolve(repo.top, await run(repo.top, ['rev-parse', '--git-path', 'index']));
      // Git trusts a cached stat only for files older than the index, and compares times to
      // the second: the copy keeps the real index's time, or a same-size edit made in the
      // second before the copy would be missed.
      const seeded = await fs.copyFile(real, file).then(() => true, () => false);
      if (seeded) {
        const { atime, mtime } = await fs.stat(real);
        await fs.utimes(file, atime, mtime);
      }
    }
    return await fn({ GIT_INDEX_FILE: file });
  } finally {
    await fs.rm(file, { force: true });
  }
}

/** A tree object holding the whole working tree as it is now (tracked and untracked, minus ignored files). */
export async function snapshot(folder: string): Promise<string | null> {
  const repo = await openRepo(folder);
  if (!repo) return null;
  return withTempIndex(
    repo,
    async (env) => {
      await run(repo.top, ['add', '-A'], { env });
      return run(repo.top, ['write-tree'], { env });
    },
    true,
  );
}

const changedPaths = async (repo: Repo, a: string, b: string) =>
  (await git(repo.top, ['diff-tree', '-r', '--no-renames', '--name-only', '-z', a, b])).out.split('\0').filter(Boolean);

/** Who commits: the user's git identity, or a fallback so a missing one doesn't block the run. */
async function identity(repo: Repo): Promise<Record<string, string>> {
  const has = await git(repo.top, ['var', 'GIT_COMMITTER_IDENT'], { ok: [128] }).catch(() => ({ code: 128 }));
  if (has.code === 0) return {};
  const { name, email } = FALLBACK_IDENT;
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
}

/**
 * Builds a commit on `branch` whose tree is `baseTree` with `paths` taken from
 * `source` (a snapshot, or a parent when reverting), then moves the branch and
 * syncs the real index for those paths only. Returns the new commit.
 */
async function commitPaths(repo: Repo, branch: string, opts: { parent: string; baseTree: string; expectHead: string; paths: string[]; source: string; message: string }): Promise<string | null> {
  const input = pathspec(opts.paths);
  const tree = await withTempIndex(repo, async (env) => {
    await run(repo.top, ['read-tree', opts.baseTree], { env });
    // reset takes each path from the source, dropping ones it lacks (and ignores paths in neither).
    await run(repo.top, ['reset', '-q', opts.source, '--pathspec-from-file=-', '--pathspec-file-nul'], { env, input });
    return run(repo.top, ['write-tree'], { env });
  });
  const parentTree = await run(repo.top, ['rev-parse', `${opts.parent}^{tree}`]);
  if (tree === parentTree) return null;
  const env = await identity(repo);
  const commit = await run(repo.top, ['commit-tree', tree, '-p', opts.parent, '-F', '-'], { env, input: opts.message });
  // Fails if the branch moved under us, rather than dropping someone's commit.
  await run(repo.top, ['update-ref', '-m', `tandem: ${opts.message.split('\n')[0]}`, `refs/heads/${branch}`, commit, opts.expectHead]);
  await syncIndex(repo, opts.paths);
  return commit;
}

/** The real index lags HEAD for paths we committed; bring just those entries up to date. */
const syncIndex = (repo: Repo, paths: string[]) => run(repo.top, ['reset', '-q', 'HEAD', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: pathspec(paths) });

export interface StepCommit {
  commit: string;
  files: StepFile[];
}

/**
 * Commits what changed in the working tree since `before` (a snapshot) to the
 * checked-out `branch`. With `amend` (the step's earlier commit, still at the
 * tip), the new changes are folded into it instead. Null when nothing changed.
 */
export async function commitStep(folder: string, branch: string, before: string, message: string, amend?: string): Promise<StepCommit | null> {
  const repo = await openRepo(folder);
  if (!repo) return null;
  if ((await currentBranch(repo)) !== branch) throw new GitError(`"${branch}" is no longer checked out`);
  const after = await snapshot(folder);
  if (!after) return null;
  const paths = await changedPaths(repo, before, after);
  const tip = await head(repo);
  const folding = !!amend && amend === tip && (await git(repo.top, ['rev-parse', '-q', '--verify', `${amend}^`], { ok: [1] })).code === 0;
  if (paths.length === 0) return folding ? { commit: tip, files: await stepFiles(folder, tip) } : null;
  const parent = folding ? await run(repo.top, ['rev-parse', `${tip}^`]) : tip;
  const commit = await commitPaths(repo, branch, { parent, baseTree: tip, expectHead: tip, paths, source: after, message });
  if (!commit) {
    // The changes cancelled out (an amend back to the parent): drop the now-empty commit.
    if (folding) {
      await run(repo.top, ['update-ref', `refs/heads/${branch}`, parent, tip]);
      await syncIndex(repo, paths);
    }
    return null;
  }
  return { commit, files: await stepFiles(folder, commit) };
}

/** Files a commit changed relative to its parent, with line counts, relative to the project folder. */
export async function stepFiles(folder: string, commit: string): Promise<StepFile[]> {
  const repo = await openRepo(folder);
  if (!repo) return [];
  const range = [`${commit}^`, commit];
  const status = (await git(repo.top, ['diff', '--name-status', '-z', '-M', ...range])).out.split('\0');
  const numstat = (await git(repo.top, ['diff', '--numstat', '-z', '-M', ...range])).out.split('\0');
  const counts = new Map<string, { added: number; removed: number }>();
  for (let i = 0; i < numstat.length; i++) {
    const m = numstat[i].match(/^(\d+|-)\t(\d+|-)\t(.*)$/);
    if (!m) continue;
    let p = m[3];
    if (p === '') {
      // Rename: the old and new paths follow as their own fields.
      p = numstat[i + 2];
      i += 2;
    }
    counts.set(p, { added: m[1] === '-' ? 0 : Number(m[1]), removed: m[2] === '-' ? 0 : Number(m[2]) });
  }
  const rel = (p: string) => (repo.prefix && p.startsWith(repo.prefix) ? p.slice(repo.prefix.length) : p);
  const kinds: Record<string, FileChangeKind> = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', T: 'modified', C: 'added' };
  const out: StepFile[] = [];
  for (let i = 0; i < status.length; i++) {
    const code = status[i];
    if (!code) continue;
    const kind = kinds[code[0]];
    if (!kind) continue;
    const twoPaths = code[0] === 'R' || code[0] === 'C';
    const from = twoPaths ? status[++i] : undefined;
    const p = status[++i];
    if (!p) break;
    const c = counts.get(p) ?? { added: 0, removed: 0 };
    out.push({ path: rel(p), kind, ...c, ...(kind === 'renamed' && from ? { from: rel(from) } : {}) });
  }
  return out;
}

/**
 * Undoes a step's commit with a new commit on top (history is never
 * rewritten), and puts its files back in the working tree. `only` limits it to
 * some of the step's files (paths relative to the project folder). Refuses
 * when the files have changed since, by a later step or by hand, rather than
 * lose work.
 */
export async function revertStep(folder: string, branch: string, commit: string, message: string, only?: string[]): Promise<string | null> {
  const repo = await openRepo(folder);
  if (!repo) throw new GitError('The project folder is no longer a git repository');
  if ((await currentBranch(repo)) !== branch) throw new GitError(`Switch back to "${branch}" to undo this step's commit`);
  const tip = await head(repo);
  const parent = await run(repo.top, ['rev-parse', `${commit}^`]);
  const wanted = only && new Set(only.map((p) => repo.prefix + p));
  const paths = (await changedPaths(repo, parent, commit)).filter((p) => !wanted || wanted.has(p));
  if (paths.length === 0) return null;
  // diff and ls-files take no pathspec file, so the paths go on the command line in batches.
  for (const batch of chunks(paths)) {
    const later = await git(repo.top, ['diff', '--quiet', commit, tip, '--', ...batch], { ok: [1] });
    if (later.code !== 0) throw new GitError('A later step changed the same files; undo that step first');
    const edited = await git(repo.top, ['diff', '--quiet', tip, '--', ...batch], { ok: [1] });
    const untracked = await run(repo.top, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...batch]);
    if (edited.code !== 0 || untracked !== '') throw new GitError("This step's files have uncommitted changes; commit or discard them first");
  }
  const reverted = await commitPaths(repo, branch, { parent: tip, baseTree: tip, expectHead: tip, paths, source: parent, message });
  if (!reverted) return null;
  // Put the files back as the revert has them, deleting the ones the step added.
  const keep = new Set<string>();
  for (const batch of chunks(paths)) {
    for (const p of (await run(repo.top, ['ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', ...batch])).split('\0')) if (p) keep.add(p);
  }
  if (keep.size) await run(repo.top, ['restore', '--worktree', '--source=HEAD', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: pathspec([...keep]) });
  for (const p of paths) if (!keep.has(p)) await fs.rm(path.join(repo.top, p), { force: true });
  return reverted;
}

/** Largest file text the changes card is sent; bigger ones are cut. */
const MAX_DIFF_BYTES = 512 * 1024;

/** One file of a step's commit, before and after (empty when it didn't exist). */
export async function fileVersions(folder: string, commit: string, file: string, from?: string): Promise<StepFileDiff> {
  const repo = await openRepo(folder);
  if (!repo) throw new GitError('The project folder is no longer a git repository');
  const read = async (rev: string, p: string): Promise<Buffer> => {
    // Paths relative to the repo top, so the folder's place in the repo doesn't matter.
    const { out, code } = await gitBytes(repo.top, ['show', `${rev}:${repo.prefix}${p}`]);
    return code === 0 ? out : Buffer.alloc(0);
  };
  const [a, b] = await Promise.all([read(`${commit}^`, from ?? file), read(commit, file)]);
  const binary = [a, b].some((buf) => buf.subarray(0, 8000).includes(0));
  if (binary) return { before: '', after: '', binary: true };
  const truncated = a.length > MAX_DIFF_BYTES || b.length > MAX_DIFF_BYTES;
  const text = (buf: Buffer) => buf.subarray(0, MAX_DIFF_BYTES).toString('utf8');
  return { before: text(a), after: text(b), ...(truncated ? { truncated: true } : {}) };
}

/** git with raw stdout (file contents can be binary); never throws on a missing object. */
function gitBytes(cwd: string, args: string[]): Promise<{ out: Buffer; code: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'ignore'] });
    const out: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);
    child.stdout.on('data', (d: Buffer) => {
      // Enough to show (and to tell it was cut); the rest is dropped.
      if (size <= MAX_DIFF_BYTES) out.push(d);
      size += d.length;
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new GitError(`Could not run git: ${e.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ out: Buffer.concat(out), code: code ?? -1 });
    });
  });
}

/** The checked-out branch (null when detached or unborn) and how many files differ from HEAD; null outside a repo. */
export async function repoStatus(folder: string): Promise<{ branch: string | null; changed: number } | null> {
  const repo = await openRepo(folder);
  if (!repo) return null;
  const branch = await currentBranch(repo);
  const { out } = await git(repo.top, ['status', '--porcelain=v1', '-z', '-uall', '--no-renames']);
  return { branch, changed: out.split('\0').filter(Boolean).length };
}

/** Checks out an existing local branch. Git refuses (GitError) if uncommitted changes would be overwritten. */
export async function switchBranch(folder: string, name: string): Promise<void> {
  const repo = await openRepo(folder);
  if (!repo) throw new GitError('The project folder is not a git repository');
  const exists = validBranchName(name) && (await git(repo.top, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`], { ok: [1] })).code === 0;
  if (!exists) throw new GitError(`There is no branch named ${name}`);
  await run(repo.top, ['switch', '-q', name]);
}
