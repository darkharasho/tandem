import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SETTINGS, normalizeSettings } from '../shared/settings';
import { SettingsStore } from '../electron/services/settingsStore';

describe('normalizeSettings', () => {
  it('fills in defaults for anything missing or unknown', () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({ model: 'gpt-4', effort: 'huge', showThinking: 'yes', neverAsk: 1 })).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps valid values', () => {
    const s = { model: 'claude-sonnet-5-5', effort: 'max', showThinking: false, neverAsk: true } as const;
    expect(normalizeSettings(s)).toEqual(s);
  });

  it('defaults to Opus 5.5 at high effort, thinking shown, asking on', () => {
    expect(DEFAULT_SETTINGS).toEqual({ model: 'claude-opus-5-5', effort: 'high', showThinking: true, neverAsk: false });
  });
});

describe('SettingsStore', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tandem-settings-'));
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  it('starts from the defaults when there is no file', async () => {
    expect(await new SettingsStore(path.join(dir, 'settings.json')).get()).toEqual(DEFAULT_SETTINGS);
  });

  it('saves a change and reads it back in a new store', async () => {
    const file = path.join(dir, 'settings.json');
    const next = await new SettingsStore(file).update({ effort: 'low', neverAsk: true });
    expect(next).toEqual({ ...DEFAULT_SETTINGS, effort: 'low', neverAsk: true });
    expect(await new SettingsStore(file).get()).toEqual(next);
  });

  it('keeps both of two changes made at once', async () => {
    const file = path.join(dir, 'settings.json');
    const s = new SettingsStore(file);
    await Promise.all([s.update({ effort: 'low' }), s.update({ neverAsk: true })]);
    const want = { ...DEFAULT_SETTINGS, effort: 'low', neverAsk: true };
    expect(await s.get()).toEqual(want);
    expect(await new SettingsStore(file).get()).toEqual(want);
  });

  it('ignores invalid values in an update', async () => {
    const s = new SettingsStore(path.join(dir, 'settings.json'));
    expect(await s.update({ model: 'nope' } as never)).toEqual(DEFAULT_SETTINGS);
  });

  it('falls back to the defaults when the file is broken', async () => {
    const file = path.join(dir, 'settings.json');
    await fs.writeFile(file, '{not json');
    expect(await new SettingsStore(file).get()).toEqual(DEFAULT_SETTINGS);
  });
});
