// The project's own checks (typecheck, lint, test), run after each plan step.
//
// They're found in package.json's scripts and run through the project's
// package manager, one after another, with CI=1 so watch-mode runners exit.
// Output is kept from the end, where test runners put their failures.

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { CheckResult } from '../../shared/types';

/** Script names we treat as checks, in the order they run (fastest feedback first). */
const CHECK_SCRIPTS: { name: string; scripts: string[] }[] = [
  { name: 'typecheck', scripts: ['typecheck', 'type-check', 'check-types', 'tsc'] },
  { name: 'lint', scripts: ['lint'] },
  { name: 'test', scripts: ['test', 'test:unit'] },
];
const CHECK_TIMEOUT_MS = 10 * 60_000;
const OUTPUT_TAIL = 4000;

export interface Check {
  /** Stable name ("typecheck", "lint", "test"), matched against a step's `checks`. */
  name: string;
  /** What runs, as shown to the user. */
  command: string;
  bin: string;
  args: string[];
}

/** Which package manager a project uses, from its lockfile. */
async function packageManager(folder: string): Promise<string> {
  const has = (f: string) => fs.access(path.join(folder, f)).then(() => true, () => false);
  if (await has('pnpm-lock.yaml')) return 'pnpm';
  if (await has('yarn.lock')) return 'yarn';
  if ((await has('bun.lockb')) || (await has('bun.lock'))) return 'bun';
  return 'npm';
}

/** The checks a project defines. None when it has no package.json or no matching scripts. */
export async function detectChecks(folder: string): Promise<Check[]> {
  let scripts: Record<string, unknown>;
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(folder, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> };
    scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  } catch {
    return [];
  }
  const pm = await packageManager(folder);
  const out: Check[] = [];
  for (const c of CHECK_SCRIPTS) {
    const script = c.scripts.find((s) => typeof scripts[s] === 'string' && (scripts[s] as string).trim() !== '');
    // npm's placeholder test script fails on purpose; it isn't a real check.
    if (!script || /no test specified/.test(String(scripts[script]))) continue;
    out.push({ name: c.name, command: `${pm} run ${script}`, bin: pm, args: ['run', script] });
  }
  return out;
}

/** The checks a step asked for (by name), all of them when it didn't say, none for an empty list. */
export function checksFor(all: Check[], wanted?: string[]): Check[] {
  if (!wanted) return all;
  const want = new Set(wanted.map((w) => w.toLowerCase()));
  // "tests", "unit", "types"… are close enough to the names we use.
  const alias: Record<string, string> = { tests: 'test', unit: 'test', types: 'typecheck', tsc: 'typecheck', eslint: 'lint' };
  for (const w of [...want]) if (alias[w]) want.add(alias[w]);
  return all.filter((c) => want.has(c.name));
}

const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');

/** Runs one check to completion (or its timeout, or the signal). */
export function runCheck(folder: string, check: Check, signal?: AbortSignal): Promise<CheckResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    let tail = '';
    const keep = (d: Buffer) => {
      tail = (tail + d.toString('utf8')).slice(-OUTPUT_TAIL * 2);
    };
    const done = (status: CheckResult['status'], extra = '') => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const output = stripAnsi(tail + extra).trim().slice(-OUTPUT_TAIL);
      resolve({ name: check.name, command: check.command, status, durationMs: Date.now() - started, ...(status !== 'pass' && output ? { output } : {}) });
    };
    const child = spawn(check.bin, check.args, {
      cwd: folder,
      // CI=1: test runners skip watch mode and interactive output.
      env: { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      // Windows needs a shell to find npm.cmd and friends.
      shell: process.platform === 'win32',
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      done('error', `\n[Tandem] Stopped after ${CHECK_TIMEOUT_MS / 60_000} minutes.`);
    }, CHECK_TIMEOUT_MS);
    const onAbort = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', onAbort);
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', (e) => done('error', `\n[Tandem] Could not run ${check.command}: ${e.message}`));
    child.on('close', (code) => {
      if (signal?.aborted) done('skipped', '\n[Tandem] Stopped.');
      else done(code === 0 ? 'pass' : 'fail');
    });
  });
}

/** What failed, for the agent to fix: each failing check with the end of its output. */
export function failureReport(results: CheckResult[]): string {
  return results
    .filter((r) => r.status === 'fail' || r.status === 'error')
    .map((r) => `### ${r.name} (\`${r.command}\`) ${r.status === 'error' ? 'could not finish' : 'failed'}\n\`\`\`\n${r.output ?? '(no output)'}\n\`\`\``)
    .join('\n\n');
}

export const allPassed = (results: CheckResult[]) => results.every((r) => r.status === 'pass' || r.status === 'skipped');
