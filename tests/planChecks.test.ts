import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { allPassed, checksFor, detectChecks, failureReport, runCheck, type Check } from '../electron/services/planChecks';

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-checks-'));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));
const pkg = (scripts: Record<string, string>) => fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts }));
const node = (name: string, code: string): Check => ({ name, command: `node -e …`, bin: process.execPath, args: ['-e', code] });

describe('detectChecks', () => {
  it('finds typecheck, lint and test scripts, in that order, through the right package manager', async () => {
    await pkg({ test: 'vitest run', build: 'vite build', 'type-check': 'tsc --noEmit', lint: 'eslint .' });
    expect((await detectChecks(dir)).map((c) => [c.name, c.command])).toEqual([
      ['typecheck', 'npm run type-check'],
      ['lint', 'npm run lint'],
      ['test', 'npm run test'],
    ]);
    await fs.writeFile(path.join(dir, 'pnpm-lock.yaml'), '');
    expect((await detectChecks(dir))[0]).toMatchObject({ command: 'pnpm run type-check', bin: 'pnpm', args: ['run', 'type-check'] });
  });

  it("ignores npm's placeholder test, and projects without a package.json", async () => {
    expect(await detectChecks(dir)).toEqual([]);
    await pkg({ test: 'echo "Error: no test specified" && exit 1' });
    expect(await detectChecks(dir)).toEqual([]);
    await fs.writeFile(path.join(dir, 'package.json'), '{nope');
    expect(await detectChecks(dir)).toEqual([]);
  });
});

describe('checksFor', () => {
  const all = [node('typecheck', ''), node('lint', ''), node('test', '')];
  it("keeps the step's checks by name or a close alias, or all when it named none", () => {
    expect(checksFor(all).map((c) => c.name)).toEqual(['typecheck', 'lint', 'test']);
    expect(checksFor(all, ['Tests', 'types']).map((c) => c.name)).toEqual(['typecheck', 'test']);
    expect(checksFor(all, ['e2e'])).toEqual([]);
  });
  it('runs none for a step that asked for none', () => {
    expect(checksFor(all, [])).toEqual([]);
  });
});

describe('runCheck', () => {
  it('passes on exit 0 and keeps no output', async () => {
    const r = await runCheck(dir, node('test', 'console.log("ok")'));
    expect(r).toMatchObject({ name: 'test', status: 'pass' });
    expect(r.output).toBeUndefined();
    expect(r.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('fails on a non-zero exit, keeping the end of the output without colour codes', async () => {
    const r = await runCheck(dir, node('test', 'console.log("x".repeat(9000)); console.error("\\u001b[31mFAIL rejects empty email\\u001b[0m"); process.exit(1)'));
    expect(r.status).toBe('fail');
    expect(r.output!.length).toBeLessThanOrEqual(4000);
    expect(r.output!.endsWith('FAIL rejects empty email')).toBe(true);
    expect(allPassed([r])).toBe(false);
    expect(failureReport([r])).toMatch(/### test \(`node -e …`\) failed\n```\n/);
  });

  it('runs with CI set, so test runners skip watch mode', async () => {
    const r = await runCheck(dir, node('test', 'process.exit(process.env.CI === "1" ? 0 : 1)'));
    expect(r.status).toBe('pass');
  });

  it('reports a command that cannot start, and stops when asked', async () => {
    expect((await runCheck(dir, { name: 'lint', command: 'nope', bin: path.join(dir, 'missing-bin'), args: [] })).status).toBe('error');
    const ac = new AbortController();
    const p = runCheck(dir, node('test', 'setTimeout(() => {}, 60000)'), ac.signal);
    setTimeout(() => ac.abort(), 50);
    expect((await p).status).toBe('skipped');
  });
});
