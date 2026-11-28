import { describe, expect, it } from 'vitest';
import { binaryPackages, claudeExecutable, unpackedPath } from '../electron/services/agent/claudeBinary';

describe('claude binary in packaged builds', () => {
  it('points paths inside app.asar at the unpacked copy', () => {
    expect(unpackedPath('/opt/Tandem/resources/app.asar/node_modules/x/claude')).toBe('/opt/Tandem/resources/app.asar.unpacked/node_modules/x/claude');
    expect(unpackedPath('C:\\Tandem\\resources\\app.asar\\node_modules\\x\\claude.exe')).toBe(
      'C:\\Tandem\\resources\\app.asar.unpacked\\node_modules\\x\\claude.exe',
    );
    expect(unpackedPath('/home/me/tandem/node_modules/x/claude')).toBe('/home/me/tandem/node_modules/x/claude');
  });
  it('tries the same platform packages as the SDK', () => {
    expect(binaryPackages('linux', 'x64', false)).toEqual(['@anthropic-ai/claude-agent-sdk-linux-x64', '@anthropic-ai/claude-agent-sdk-linux-x64-musl']);
    expect(binaryPackages('linux', 'arm64', true)[0]).toBe('@anthropic-ai/claude-agent-sdk-linux-arm64-musl');
    expect(binaryPackages('win32', 'x64', false)).toEqual(['@anthropic-ai/claude-agent-sdk-win32-x64']);
  });
  it('leaves the SDK to find its own binary outside a package', () => {
    expect(claudeExecutable()).toBeUndefined();
  });
});
