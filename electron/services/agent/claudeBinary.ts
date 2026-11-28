// Packaged builds: the SDK finds its platform's Claude Code binary with
// require.resolve, which points inside app.asar. Electron can read files there
// but can't spawn them, so the platform packages are unpacked (asarUnpack in
// package.json) and the SDK is pointed at the unpacked copy instead.

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const PKG = '@anthropic-ai/claude-agent-sdk';

/** Package names to try, in the SDK's own order. */
export function binaryPackages(platform: string, arch: string, musl: boolean): string[] {
  if (platform === 'linux') {
    return musl ? [`${PKG}-linux-${arch}-musl`, `${PKG}-linux-${arch}`] : [`${PKG}-linux-${arch}`, `${PKG}-linux-${arch}-musl`];
  }
  return [`${PKG}-${platform}-${arch}`];
}

/** `…/app.asar/…` → `…/app.asar.unpacked/…`; other paths unchanged. */
export function unpackedPath(p: string): string {
  return p.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
}

/**
 * The binary to hand the SDK as pathToClaudeCodeExecutable, or undefined to let
 * it find its own (dev, tests, or nothing unpacked).
 */
export function claudeExecutable(from: string = import.meta.url): string | undefined {
  const require = createRequire(from);
  const musl = process.platform === 'linux' && !(process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header?.glibcVersionRuntime;
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  for (const pkg of binaryPackages(process.platform, process.arch, musl)) {
    let resolved: string;
    try {
      resolved = path.join(path.dirname(require.resolve(`${pkg}/package.json`)), exe);
    } catch {
      continue;
    }
    const unpacked = unpackedPath(resolved);
    if (unpacked === resolved) return undefined;
    if (fs.existsSync(unpacked)) return unpacked;
  }
  return undefined;
}
