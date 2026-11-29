import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { GitError, branchSlug, commitStep, fileVersions, git, onBranch, repoStatus, revertStep, snapshot, startBranch, stepFiles, switchBranch } from '../electron/services/planGit';

let dir: string;
const execFileP = promisify(execFile);
const sh = async (...args: string[]) => (await git(dir, args)).out.trim();
const write = (p: string, text: string) => fs.mkdir(path.dirname(path.join(dir, p)), { recursive: true }).then(() => fs.writeFile(path.join(dir, p), text));
const read = (p: string) => fs.readFile(path.join(dir, p), 'utf8');
const exists = (p: string) => fs.access(path.join(dir, p)).then(() => true, () => false);
/** `git status --porcelain`, as a sorted list. */
const status = async () => (await git(dir, ['status', '--porcelain', '-uall'])).out.split('\n').filter(Boolean).sort();

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-git-'));
  await sh('init', '-q', '-b', 'main');
  await sh('config', 'user.name', 'Test');
  await sh('config', 'user.email', 'test@example.com');
  await sh('config', 'commit.gpgsign', 'false');
  await write('keep.txt', 'keep\n');
  await write('edit.txt', 'one\ntwo\n');
  await write('gone.txt', 'bye\n');
  await write('mine.txt', 'mine\n');
  await sh('add', '-A');
  await sh('commit', '-q', '-m', 'init');
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

describe('branchSlug', () => {
  it('drops the "Plan:" prefix and keeps a short, safe slug', () => {
    expect(branchSlug('Plan: Close the build loop!', 'plan-1')).toBe('close-the-build-loop');
    expect(branchSlug('Plan: Café über alles', 'x')).toBe('cafe-uber-alles');
    expect(branchSlug('???', 'plan-abc')).toBe('plan-abc');
    expect(branchSlug('x'.repeat(80), 'p').length).toBe(40);
  });
});

describe('startBranch', () => {
  it('cuts feat/<slug> from the current branch, carrying uncommitted work along', async () => {
    await write('mine.txt', 'mine, edited\n');
    const r = await startBranch(dir, 'Plan: Guest checkout', 'plan-1');
    expect(r).toEqual({ ok: true, branch: { name: 'feat/guest-checkout', base: 'main', baseCommit: await sh('rev-parse', 'main') } });
    expect(await sh('branch', '--show-current')).toBe('feat/guest-checkout');
    expect(await read('mine.txt')).toBe('mine, edited\n');
    expect(await onBranch(dir, 'feat/guest-checkout')).toBe(true);

    await sh('switch', '-q', 'main');
    const again = await startBranch(dir, 'Plan: Guest checkout', 'plan-2');
    expect(again.ok && again.branch.name).toBe('feat/guest-checkout-2');
    expect(await onBranch(dir, 'feat/guest-checkout')).toBe(false);
  });

  it('declines folders it should not branch', async () => {
    const plain = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-nogit-'));
    expect(await startBranch(plain, 'P', 'p')).toEqual({ ok: false, reason: expect.stringMatching(/not a git repository/) });
    await fs.rm(plain, { recursive: true });
    await sh('checkout', '-q', '--detach');
    expect(await startBranch(dir, 'P', 'p')).toEqual({ ok: false, reason: expect.stringMatching(/detached/) });
  });
});

describe('snapshot', () => {
  it('sees a same-size edit made in the same second git last wrote its index', async () => {
    // Git compares file times to the second and rechecks a file's content only when the
    // file is no older than its index ("racily clean"). Make edit.txt exactly that, a second
    // in the past, then change it without changing its size or its second.
    await sh('config', 'core.trustctime', 'false');
    const file = path.join(dir, 'edit.txt');
    const at = (frac: string) => execFileP('touch', ['-m', '-d', `2020-01-01 00:00:00.${frac}`, file]);
    await at('100000000');
    await sh('update-index', '--refresh');
    await execFileP('touch', ['-m', '-r', file, path.join(dir, '.git', 'index')]);
    const before = (await snapshot(dir))!;
    await fs.writeFile(file, 'ONE\nTWO\n');
    await at('500000000');
    const after = await snapshot(dir);
    expect(after).not.toBe(before);
    expect(await status()).toEqual([' M edit.txt']);
  });
});

describe('commitStep', () => {
  it("commits only the step's changes, leaving the user's own work uncommitted", async () => {
    // The user's work in progress: an edit, something staged, and an untracked file.
    await write('mine.txt', 'mine, edited\n');
    await write('staged.txt', 'staged\n');
    await sh('add', 'staged.txt');
    await write('notes.txt', 'scratch\n');
    const start = await startBranch(dir, 'P', 'p');
    if (!start.ok) throw new Error(start.reason);
    const before = (await snapshot(dir))!;

    // The step: modify, add (with a glob-looking name), delete.
    await write('edit.txt', 'one\nTWO\nthree\n');
    await write('src/new*.ts', 'export {}\n');
    await fs.rm(path.join(dir, 'gone.txt'));

    const r = await commitStep(dir, 'feat/p', before, 'step 1: Do it\n\nTandem plan "P"');
    expect(r).not.toBeNull();
    expect(await sh('rev-parse', 'HEAD')).toBe(r!.commit);
    expect(await sh('log', '-1', '--format=%s', 'HEAD')).toBe('step 1: Do it');
    expect(r!.files).toEqual([
      { path: 'edit.txt', kind: 'modified', added: 2, removed: 1 },
      { path: 'gone.txt', kind: 'deleted', added: 0, removed: 1 },
      { path: 'src/new*.ts', kind: 'added', added: 1, removed: 0 },
    ]);
    // The user's changes are exactly as they were: still edited, still staged, still untracked.
    expect(await status()).toEqual([' M mine.txt', '?? notes.txt', 'A  staged.txt']);
  });

  it('returns null when nothing changed, and refuses another branch', async () => {
    await startBranch(dir, 'P', 'p');
    const before = (await snapshot(dir))!;
    expect(await commitStep(dir, 'feat/p', before, 'step 1')).toBeNull();
    await sh('switch', '-q', 'main');
    await expect(commitStep(dir, 'feat/p', before, 'step 1')).rejects.toThrow(/no longer checked out/);
  });

  it('folds a re-run into the same commit while it is still the tip', async () => {
    await startBranch(dir, 'P', 'p');
    let before = (await snapshot(dir))!;
    await write('edit.txt', 'first try\n');
    const first = (await commitStep(dir, 'feat/p', before, 'step 1'))!;
    before = (await snapshot(dir))!;
    await write('more.txt', 'more\n');
    const second = (await commitStep(dir, 'feat/p', before, 'step 1', first.commit))!;
    expect(second.commit).not.toBe(first.commit);
    expect(await sh('rev-parse', `${second.commit}^`)).toBe(await sh('rev-parse', 'main'));
    expect(second.files.map((f) => f.path)).toEqual(['edit.txt', 'more.txt']);
    expect(await status()).toEqual([]);
  });

  it('reports renames and paths relative to a project folder inside the repo', async () => {
    await write('app/old.ts', 'a\nb\nc\nd\n');
    await sh('add', '-A');
    await sh('commit', '-q', '-m', 'app');
    const app = path.join(dir, 'app');
    await startBranch(app, 'P', 'p');
    const before = (await snapshot(app))!;
    await fs.rename(path.join(app, 'old.ts'), path.join(app, 'new.ts'));
    const r = (await commitStep(app, 'feat/p', before, 'step 1'))!;
    expect(r.files).toEqual([{ path: 'new.ts', kind: 'renamed', added: 0, removed: 0, from: 'old.ts' }]);
    expect(await stepFiles(app, r.commit)).toEqual(r.files);
  });
});

describe('revertStep', () => {
  const setup = async () => {
    await write('mine.txt', 'mine, edited\n');
    await startBranch(dir, 'P', 'p');
    const before = (await snapshot(dir))!;
    await write('edit.txt', 'changed\n');
    await write('added.txt', 'new\n');
    await fs.rm(path.join(dir, 'gone.txt'));
    return (await commitStep(dir, 'feat/p', before, 'step 1: Do it'))!;
  };

  it("undoes a step with a new commit and puts its files back, leaving the user's work alone", async () => {
    const step = await setup();
    const undo = await revertStep(dir, 'feat/p', step.commit, 'Revert "step 1: Do it"');
    expect(undo).toBe(await sh('rev-parse', 'HEAD'));
    expect(await sh('rev-parse', `${undo}^`)).toBe(step.commit);
    expect(await read('edit.txt')).toBe('one\ntwo\n');
    expect(await read('gone.txt')).toBe('bye\n');
    expect(await exists('added.txt')).toBe(false);
    expect(await status()).toEqual([' M mine.txt']);
    expect(await sh('diff', 'main', 'HEAD', '--stat')).toBe('');
  });

  it('refuses when the files changed since, by hand or by a later step', async () => {
    const step = await setup();
    await write('edit.txt', 'hand edit\n');
    await expect(revertStep(dir, 'feat/p', step.commit, 'Revert')).rejects.toThrow(/uncommitted changes/);
    await write('edit.txt', 'changed\n');

    const before = (await snapshot(dir))!;
    await write('added.txt', 'later step\n');
    await commitStep(dir, 'feat/p', before, 'step 2');
    await expect(revertStep(dir, 'feat/p', step.commit, 'Revert')).rejects.toThrow(/later step/);

    await sh('switch', '-q', 'main');
    await expect(revertStep(dir, 'feat/p', step.commit, 'Revert')).rejects.toThrow(/Switch back/);
  });
});

describe('per-file review', () => {
  it("reads a file's text before and after a step, and reverts one file on its own", async () => {
    await startBranch(dir, 'P', 'p');
    const before = (await snapshot(dir))!;
    await write('edit.txt', 'one\nTWO\n');
    await write('added.txt', 'new\n');
    await fs.writeFile(path.join(dir, 'blob.bin'), Buffer.from([0, 1, 2, 3]));
    const step = (await commitStep(dir, 'feat/p', before, 'step 1'))!;

    expect(await fileVersions(dir, step.commit, 'edit.txt')).toEqual({ before: 'one\ntwo\n', after: 'one\nTWO\n' });
    expect(await fileVersions(dir, step.commit, 'added.txt')).toEqual({ before: '', after: 'new\n' });
    expect(await fileVersions(dir, step.commit, 'blob.bin')).toEqual({ before: '', after: '', binary: true });

    await revertStep(dir, 'feat/p', step.commit, 'Revert edit.txt', ['edit.txt']);
    expect(await read('edit.txt')).toBe('one\ntwo\n');
    expect(await read('added.txt')).toBe('new\n');
    expect(await sh('show', '--name-only', '--format=', 'HEAD')).toBe('edit.txt');
    // The rest of the step can still be undone afterwards.
    await revertStep(dir, 'feat/p', step.commit, 'Revert the rest', ['added.txt', 'blob.bin']);
    expect(await exists('added.txt')).toBe(false);
    expect(await status()).toEqual([]);
  });
});

describe('repoStatus', () => {
  it('reports the branch and how many files differ from HEAD, untracked included', async () => {
    expect(await repoStatus(dir)).toEqual({ branch: 'main', changed: 0 });
    await write('edit.txt', 'changed\n');
    await write('new/a.txt', 'a\n');
    await write('new/b.txt', 'b\n');
    await fs.rm(path.join(dir, 'gone.txt'));
    expect(await repoStatus(dir)).toEqual({ branch: 'main', changed: 4 });
  });

  it('is null outside a repo and has no branch when detached', async () => {
    const plain = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-nogit-'));
    expect(await repoStatus(plain)).toBeNull();
    await fs.rm(plain, { recursive: true });
    await sh('checkout', '-q', '--detach');
    expect(await repoStatus(dir)).toEqual({ branch: null, changed: 0 });
  });
});

describe('switchBranch', () => {
  it('checks out an existing branch, keeping uncommitted work', async () => {
    await startBranch(dir, 'Plan: X', 'p');
    await write('mine.txt', 'edited\n');
    await switchBranch(dir, 'main');
    expect(await sh('branch', '--show-current')).toBe('main');
    expect(await read('mine.txt')).toBe('edited\n');
  });

  it('refuses names that are not branches', async () => {
    await expect(switchBranch(dir, 'nope')).rejects.toThrow(GitError);
    await expect(switchBranch(dir, '--orphan=x')).rejects.toThrow(GitError);
  });
});
