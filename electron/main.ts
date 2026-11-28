import { app, BrowserWindow, ipcMain, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StoreError, WorkspaceStore } from './services/workspaceStore';
import type { Viewport } from '../shared/types';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Workspaces live as plain files in ~/Documents/Tandem so they're easy to find,
// back up or put in git. TANDEM_WORKSPACES overrides it (tests, dev sandboxes).
const workspaceRoot = process.env.TANDEM_WORKSPACES || path.join(app.getPath('documents'), 'Tandem');
const store = new WorkspaceStore(workspaceRoot);

// Surface: dark chrome matching the renderer's --surface-0.
const CHROME_BG = '#0b0d10';
const CHROME_FG = '#c4cad3';

let mainWindow: BrowserWindow | null = null;

function createWindow() {
  const isMac = process.platform === 'darwin';
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: CHROME_BG,
    titleBarStyle: 'hidden',
    ...(isMac ? { trafficLightPosition: { x: 14, y: 12 } } : { titleBarOverlay: { color: CHROME_BG, symbolColor: CHROME_FG, height: 40 } }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  // Never let the app window itself navigate away or open popups in-process;
  // external links go to the system browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (url !== mainWindow?.webContents.getURL()) e.preventDefault();
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

type Envelope<T> = { ok: true; value: T } | { ok: false; code: string; message: string };

// Electron strips custom fields off thrown errors, so handlers return an
// envelope and the preload re-throws with the code intact.
function handle<A extends unknown[], T>(channel: string, fn: (...args: A) => Promise<T> | T) {
  ipcMain.handle(channel, async (_e, ...args): Promise<Envelope<T>> => {
    try {
      return { ok: true, value: await fn(...(args as A)) };
    } catch (err) {
      if (err instanceof StoreError) return { ok: false, code: err.code, message: err.message };
      console.error(`[ipc] ${channel} failed`, err);
      return { ok: false, code: 'internal', message: err instanceof Error ? err.message : String(err) };
    }
  });
}

function registerIpc() {
  handle('workspaces:root', () => store.root);
  handle('workspaces:list', () => store.list());
  handle('workspaces:create', (name: string) => store.create(name));
  handle('workspaces:get', (id: string) => store.get(id));
  handle('workspaces:rename', (id: string, name: string) => store.rename(id, name));
  handle('workspaces:remove', (id: string) => store.remove(id));
  handle('boards:create', (ws: string, name: string) => store.createBoard(ws, name));
  handle('boards:get', (ws: string, id: string) => store.getBoard(ws, id));
  handle('boards:rename', (ws: string, id: string, name: string) => store.renameBoard(ws, id, name));
  handle('boards:remove', (ws: string, id: string) => store.removeBoard(ws, id));
  handle('boards:saveViewport', (ws: string, id: string, vp: Viewport) => store.saveViewport(ws, id, vp));
}

app.whenReady().then(() => {
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
