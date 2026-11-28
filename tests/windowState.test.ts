import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultBounds, isVisibleOn, loadWindowState, saveWindowState } from '../electron/services/windowState';

const area = { x: 0, y: 0, width: 2560, height: 1400 };
const tmp: string[] = [];
afterEach(() => tmp.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

describe('window state', () => {
  it('opens tall and centred, roughly 16:9 on wide screens', () => {
    expect(defaultBounds(area)).toEqual({ width: 2304, height: 1280, x: 128, y: 60 });
    // The ultrawide this was tuned on (hand-picked 2304×1284).
    expect(defaultBounds({ x: 0, y: 0, width: 3440, height: 1396 })).toMatchObject({ width: 2304, height: 1280 });
    // A normal 16:9 screen ends up nearly full-size.
    expect(defaultBounds({ x: 0, y: 0, width: 1920, height: 1040 })).toMatchObject({ width: 1696, height: 944 });
  });

  it('respects the work-area offset and never exceeds it', () => {
    const small = { x: 100, y: 30, width: 800, height: 500 };
    expect(defaultBounds(small)).toEqual({ x: 100, y: 30, width: 800, height: 500 });
  });

  it('always lands on multiples of 16 when there is room', () => {
    for (const [w, h] of [[2560, 1440], [1366, 768], [3840, 2160], [1512, 945]]) {
      const b = defaultBounds({ x: 0, y: 0, width: w, height: h });
      expect(b.width % 16, `${w}x${h}`).toBe(0);
      expect(b.height % 16, `${w}x${h}`).toBe(0);
    }
  });

  it('only restores bounds that are mostly on a display', () => {
    expect(isVisibleOn({ x: 100, y: 100, width: 1200, height: 800 }, [area])).toBe(true);
    expect(isVisibleOn({ x: 2500, y: 100, width: 1200, height: 800 }, [area])).toBe(false);
    expect(isVisibleOn({ x: 2500, y: 100, width: 1200, height: 800 }, [area, { x: 2560, y: 0, width: 1920, height: 1080 }])).toBe(true);
  });

  it('round-trips and rejects junk', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-win-'));
    tmp.push(dir);
    const file = path.join(dir, 'w.json');
    expect(loadWindowState(file)).toBeNull();
    saveWindowState(file, { bounds: { x: 1, y: 2, width: 1500, height: 900 }, maximized: true });
    expect(loadWindowState(file)).toEqual({ bounds: { x: 1, y: 2, width: 1500, height: 900 }, maximized: true });
    fs.writeFileSync(file, '{"bounds":{"x":0,"y":0,"width":10,"height":10}}');
    expect(loadWindowState(file)).toBeNull();
    fs.writeFileSync(file, 'nope');
    expect(loadWindowState(file)).toBeNull();
  });
});
