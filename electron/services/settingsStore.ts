// The app's settings file (userData/settings.json). No Electron imports, so it
// runs under plain Node in tests.

import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeSettings, type AppSettings } from '../../shared/settings';

export class SettingsStore {
  private cached: AppSettings | null = null;
  /** Updates run one at a time, so a quick second change never loses the first. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private file: string) {}

  async get(): Promise<AppSettings> {
    if (!this.cached) {
      const raw = await fs.readFile(this.file, 'utf8').catch(() => null);
      let parsed: unknown;
      try {
        parsed = raw ? JSON.parse(raw) : undefined;
      } catch {
        parsed = undefined;
      }
      this.cached = normalizeSettings(parsed);
    }
    return this.cached;
  }

  update(patch: Partial<AppSettings>): Promise<AppSettings> {
    const next = this.queue.then(() => this.write(patch));
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async write(patch: Partial<AppSettings>): Promise<AppSettings> {
    const current = await this.get();
    const next = normalizeSettings({ ...current, ...stripInvalid(patch, current) });
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(next, null, 2));
    await fs.rename(tmp, this.file);
    this.cached = next;
    return next;
  }
}

/** Drops patch fields that wouldn't survive normalizing, so they keep their current value. */
function stripInvalid(patch: Partial<AppSettings>, current: AppSettings): Partial<AppSettings> {
  const merged = normalizeSettings({ ...current, ...patch });
  const out: Partial<AppSettings> = {};
  for (const k of Object.keys(patch) as (keyof AppSettings)[]) {
    if (merged[k] === patch[k]) (out as Record<string, unknown>)[k] = patch[k];
  }
  return out;
}
