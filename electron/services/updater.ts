// Auto-updates from the GitHub releases electron-builder publishes (latest*.yml),
// the same way Sai does it: check shortly after launch and every few hours,
// download in the background, and offer a restart once the update is ready.
//
// Linux installs the AppImage itself (verified, atomic swap) instead of using
// electron-updater's in-place swap, which can die partway and leave no binary.

import electronUpdater from 'electron-updater';
import { app, ipcMain, type BrowserWindow } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { UpdateState } from '../../shared/types';
import { relaunchAppImage } from './appImageRelaunch';

const { autoUpdater } = electronUpdater;

const RECHECK_MS = 4 * 60 * 60 * 1000;

let state: UpdateState = { phase: 'idle' };

export function registerUpdater(getWindow: () => BrowserWindow | null) {
  const set = (next: UpdateState) => {
    state = next;
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('update:state', state);
  };

  ipcMain.handle('update:version', () => (app.isPackaged ? app.getVersion() : 'dev'));
  ipcMain.handle('update:state', () => state);

  const canUpdate =
    app.isPackaged &&
    !process.env.PORTABLE_EXECUTABLE &&
    fs.existsSync(path.join(process.resourcesPath, 'app-update.yml')) &&
    // On Linux only the AppImage can replace itself.
    (process.platform !== 'linux' || Boolean(process.env.APPIMAGE));

  if (!canUpdate) {
    state = { phase: 'off' };
    ipcMain.handle('update:check', () => undefined);
    ipcMain.handle('update:install', () => undefined);
    return;
  }

  cleanStaleUpdateTemps();
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = process.platform !== 'linux';

  autoUpdater.on('checking-for-update', () => {
    if (state.phase !== 'ready') set({ phase: 'checking' });
  });
  // A check the user asked for reports its result; background checks stay quiet.
  let manual = false;
  autoUpdater.on('update-not-available', () => {
    if (state.phase !== 'ready') set({ phase: manual ? 'latest' : 'idle' });
    manual = false;
  });
  autoUpdater.on('update-available', (info) => set({ phase: 'downloading', version: info.version, percent: 0 }));
  autoUpdater.on('download-progress', (p) =>
    set({ phase: 'downloading', version: state.version, percent: Math.round(p.percent) }),
  );
  autoUpdater.on('update-downloaded', (info) => set({ phase: 'ready', version: info.version }));
  autoUpdater.on('error', (err) => {
    console.error('[updater]', err?.message);
    // A failed background check isn't worth interrupting anyone for.
    if (state.phase === 'downloading') set({ phase: 'error', version: state.version, message: err?.message ?? 'Update failed' });
    else if (state.phase === 'checking') set(manual ? { phase: 'error', message: err?.message ?? "Couldn't check for updates" } : { phase: 'idle' });
    manual = false;
  });

  const check = (byUser = false) => {
    if (state.phase === 'downloading' || state.phase === 'ready') return;
    manual = byUser;
    autoUpdater.checkForUpdates().catch(() => {});
  };
  ipcMain.handle('update:check', () => check(true));
  ipcMain.handle('update:install', () => install(set));

  setTimeout(() => check(), 5000);
  setInterval(() => check(), RECHECK_MS).unref();
}

async function install(set: (s: UpdateState) => void) {
  if (state.phase !== 'ready') return;
  if (process.platform === 'linux' && process.env.APPIMAGE) {
    try {
      const target = await installAppImage();
      if (target) {
        // Not app.relaunch(): its env points into this instance's dying AppImage mount.
        const launched = await relaunchAppImage(target, process.argv.slice(1));
        if (!launched) app.relaunch({ execPath: target });
        app.exit(0);
        return;
      }
    } catch (err) {
      console.error('[updater] install failed:', (err as Error)?.message);
      set({ phase: 'error', version: state.version, message: 'Update install failed; this version is intact.' });
      return;
    }
  }
  autoUpdater.quitAndInstall();
}

/** The update electron-updater downloaded and verified into its pending cache. */
function pendingAppImage(): { file: string; sha512: string | null } | null {
  try {
    // electron-updater's download cache on Linux (Electron 36 has no 'cache' path).
    const cache = process.env.XDG_CACHE_HOME || path.join(app.getPath('home'), '.cache');
    const yml = fs.readFileSync(path.join(process.resourcesPath, 'app-update.yml'), 'utf8');
    const name = /^updaterCacheDirName:\s*(.+)$/m.exec(yml)?.[1].trim() ?? 'tandem-updater';
    const dir = path.join(cache, name, 'pending');
    const info = JSON.parse(fs.readFileSync(path.join(dir, 'update-info.json'), 'utf8')) as {
      fileName?: string;
      sha512?: string;
    };
    if (!info.fileName) return null;
    const file = path.join(dir, info.fileName);
    return fs.existsSync(file) ? { file, sha512: info.sha512 ?? null } : null;
  } catch {
    return null;
  }
}

function sha512Base64(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512');
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', (c) => hash.update(c))
      .on('end', () => resolve(hash.digest('base64')));
  });
}

/**
 * Replaces the running AppImage with the downloaded one: verify the sha512, copy
 * beside the target, fsync, keep a .bak, then rename over it (atomic on one
 * filesystem). Any failure leaves the current binary untouched. Returns the
 * path to relaunch, or null to fall back to electron-updater.
 */
async function installAppImage(): Promise<string | null> {
  const target = process.env.APPIMAGE;
  const pending = pendingAppImage();
  if (!target || !pending) return null;
  if (pending.sha512 && (await sha512Base64(pending.file)) !== pending.sha512) {
    throw new Error('downloaded update failed verification');
  }
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.update-${process.pid}.tmp`);
  try {
    fs.copyFileSync(pending.file, tmp);
    fs.chmodSync(tmp, 0o755);
    const fd = fs.openSync(tmp, 'r+');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.copyFileSync(target, `${target}.bak`);
    } catch {
      /* the backup is best-effort */
    }
    fs.renameSync(tmp, target);
    return target;
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** Removes temp files an interrupted install left beside the AppImage. */
function cleanStaleUpdateTemps() {
  const target = process.env.APPIMAGE;
  if (!target) return;
  const dir = path.dirname(target);
  const prefix = `.${path.basename(target)}.update-`;
  try {
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith(prefix) && name.endsWith('.tmp')) fs.rmSync(path.join(dir, name), { force: true });
    }
  } catch {
    /* not ours to worry about */
  }
}
