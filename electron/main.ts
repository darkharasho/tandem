import { app, BrowserWindow, dialog, ipcMain, protocol, safeStorage, screen, session, shell } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StoreError, WorkspaceStore } from './services/workspaceStore';
import { AgentRunner, BusyError } from './services/agent/runner';
import { GitError, switchBranch } from './services/planGit';
import { workspaceRepoStatus } from './services/repoStatus';
import { claudeExecutable } from './services/agent/claudeBinary';
import { registerUpdater } from './services/updater';
import { SettingsStore } from './services/settingsStore';
import { ignoreBrokenPipes } from './services/brokenPipe';
import { GITHUB_CLIENT_ID, GitHubAuth, type StoredAuth } from './services/github';
import { MIN_H, MIN_W, defaultBounds, isVisibleOn, loadWindowState, saveWindowState } from './services/windowState';
import {
  ARTIFACT_CSP,
  ARTIFACT_SCHEME,
  buildArtifactDocument,
  errorDocument,
  exportDocument,
  parseArtifactUrl,
} from './services/artifactDocument';
import type { ApprovalDecision, Frame, NewArtifact, Viewport, NewNote, NotePatch, NewItem, ItemPatch, PlanDoc } from '../shared/types';
import type { DiagramLayout } from '../shared/diagram';
import type { AppSettings } from '../shared/settings';

ignoreBrokenPipes();

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Workspaces live as plain files in ~/Documents/Tandem so they're easy to find,
// back up or put in git. TANDEM_WORKSPACES overrides it (tests, dev sandboxes).
const workspaceRoot = process.env.TANDEM_WORKSPACES || path.join(app.getPath('documents'), 'Tandem');
const store = new WorkspaceStore(workspaceRoot);

// Surface: dark chrome matching the renderer's --surface-0.
const CHROME_BG = '#181c23';
const CHROME_FG = '#c9d0da';

let mainWindow: BrowserWindow | null = null;

const agent = new AgentRunner(
  store,
  (e) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('agent:event', e);
  },
  undefined,
  app.isPackaged ? claudeExecutable() : undefined,
);

// App-wide settings (model, effort, asking) live with the app, not the workspaces.
const settings = new SettingsStore(path.join(app.getPath('userData'), 'settings.json'));
agent.setSettings(() => settings.get());

// GitHub sign-in for project workspaces. The token is stored only when the OS
// can encrypt it (safeStorage); otherwise it lasts until Tandem quits.
let github: GitHubAuth;
function createGitHub(): GitHubAuth {
  const file = path.join(app.getPath('userData'), 'github-auth.bin');
  const auth = new GitHubAuth({
    clientId: process.env.TANDEM_GITHUB_CLIENT_ID || GITHUB_CLIENT_ID,
    fetch: (url, init) => fetch(url, init),
    load: async () => {
      if (!safeStorage.isEncryptionAvailable()) return null;
      const data = await fs.readFile(file).catch(() => null);
      return data ? (JSON.parse(safeStorage.decryptString(data)) as StoredAuth) : null;
    },
    save: async (a) => {
      if (safeStorage.isEncryptionAvailable()) await fs.writeFile(file, safeStorage.encryptString(JSON.stringify(a)), { mode: 0o600 });
    },
    clear: () => fs.rm(file, { force: true }),
    openUrl: (url) => void shell.openExternal(url),
  });
  auth.onState((s) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('github:state', s);
  });
  agent.setEnv(() => auth.env());
  return auth;
}

// Must happen before `ready`. `standard` gives artifact documents a normal URL
// model; they still get an opaque origin because the iframe is sandboxed.
protocol.registerSchemesAsPrivileged([{ scheme: ARTIFACT_SCHEME, privileges: { standard: true, secure: true } }]);

function artifactResponse(status: number, html: string): Response {
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': ARTIFACT_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  });
}

function registerArtifactProtocol() {
  protocol.handle(ARTIFACT_SCHEME, async (req) => {
    const ref = parseArtifactUrl(req.url);
    if (!ref) return artifactResponse(400, errorDocument('Bad artifact address.'));
    try {
      const { artifact, source } = await store.readArtifactSource(ref.workspaceId, ref.boardId, ref.artifactId, ref.version);
      if (artifact.kind !== 'html') return artifactResponse(400, errorDocument('This artifact is not HTML.'));
      return artifactResponse(200, buildArtifactDocument(source));
    } catch (err) {
      const msg = err instanceof StoreError ? err.message : 'Could not load this artifact.';
      if (!(err instanceof StoreError)) console.error('[artifact]', err);
      return artifactResponse(404, errorDocument(msg));
    }
  });
}

// The app needs no camera, mic, geolocation, notifications…, and artifacts get none either.
function lockDownSession() {
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
}

function createWindow() {
  const isMac = process.platform === 'darwin';
  const stateFile = path.join(app.getPath('userData'), 'window-state.json');
  const saved = loadWindowState(stateFile);
  const workAreas = screen.getAllDisplays().map((d) => d.workArea);
  const bounds =
    saved && isVisibleOn(saved.bounds, workAreas) ? saved.bounds : defaultBounds(screen.getPrimaryDisplay().workArea);
  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: MIN_W,
    minHeight: MIN_H,
    show: false,
    backgroundColor: CHROME_BG,
    // Linux draws its own window controls (TitleBar): Electron's title bar overlay
    // there has no hover states and its buttons can stop responding under Wayland.
    ...(isMac
      ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 14, y: 12 } }
      : process.platform === 'linux'
        ? { frame: false }
        : { titleBarStyle: 'hidden' as const, titleBarOverlay: { color: CHROME_BG, symbolColor: CHROME_FG, height: 40 } }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  const win = mainWindow;
  if (saved?.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  // getNormalBounds() is the un-maximised size, so restoring from maximised still has a sensible size.
  // Saved shortly after every resize/move as well as on close, so a crash or kill doesn't lose it.
  const save = () => saveWindowState(stateFile, { bounds: win.getNormalBounds(), maximized: win.isMaximized() });
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const saveSoon = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 500);
  };
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize'] as const) win.on(ev as 'resize', saveSoon);
  const sendMaximized = () => !win.isDestroyed() && win.webContents.send('window:maximized', win.isMaximized());
  win.on('maximize', sendMaximized);
  win.on('unmaximize', sendMaximized);
  win.on('close', () => {
    clearTimeout(saveTimer);
    save();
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
  // Artifact frames may only ever show artifact documents: a link click or
  // `location = …` inside one is cancelled.
  mainWindow.webContents.on('will-frame-navigate', (e) => {
    if (e.isMainFrame) return;
    if (!e.url.startsWith(`${ARTIFACT_SCHEME}://`) && e.url !== 'about:blank') e.preventDefault();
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
      if (err instanceof BusyError) return { ok: false, code: 'busy', message: err.message };
      // Git refusing (files changed since, wrong branch…) is for the user to act on, not a crash.
      if (err instanceof GitError) return { ok: false, code: 'git', message: err.message };
      console.error(`[ipc] ${channel} failed`, err);
      return { ok: false, code: 'internal', message: err instanceof Error ? err.message : String(err) };
    }
  });
}

function registerIpc() {
  // Window controls drawn by the renderer (Linux).
  ipcMain.on('window:minimize', () => mainWindow?.minimize());
  ipcMain.on('window:maximizeToggle', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on('window:close', () => mainWindow?.close());
  ipcMain.handle('window:isMaximized', () => Boolean(mainWindow?.isMaximized()));
  handle('github:state', () => github.getState());
  handle('repo:status', (ws: string) => workspaceRepoStatus(store, ws));
  handle('repo:switchToBase', async (ws: string) => {
    const s = await workspaceRepoStatus(store, ws);
    const plan = s?.plan;
    if (!s || !plan) throw new StoreError('invalid_input', 'No plan is committing to the checked-out branch');
    if (plan.state === 'running' || agent.isRunning(ws, plan.boardId)) throw new BusyError('Wait for the plan to stop first.');
    const { folder } = await store.get(ws);
    await switchBranch(folder!, plan.branch.base);
  });
  handle('github:signIn', () => github.signIn());
  handle('github:cancel', () => github.cancel());
  handle('github:signOut', () => github.signOut());
  handle('settings:get', () => settings.get());
  handle('settings:update', (patch: Partial<AppSettings>) => settings.update(patch ?? {}));
  handle('workspaces:root', () => store.root);
  handle('workspaces:list', () => store.list());
  handle('workspaces:create', (name: string) => store.create(name));
  handle('workspaces:get', (id: string) => store.get(id));
  handle('workspaces:rename', (id: string, name: string) => store.rename(id, name));
  handle('workspaces:remove', (id: string) => store.remove(id));
  // Picks a project folder: opens the workspace already linked to it, or makes one named after it.
  handle('workspaces:openFolder', async () => {
    const opts = { title: 'Open a project folder', properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] };
    const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts);
    const folder = res.filePaths[0];
    if (res.canceled || !folder) return null;
    return (await store.findByFolder(folder)) ?? store.create(path.basename(folder) || folder, folder);
  });
  handle('workspaces:setAutoApproveShell', (id: string, on: boolean) => store.setAutoApproveShell(id, on === true));
  handle('boards:create', (ws: string, name: string) => store.createBoard(ws, name));
  handle('boards:get', (ws: string, id: string) => store.getBoard(ws, id));
  handle('boards:rename', (ws: string, id: string, name: string) => store.renameBoard(ws, id, name));
  handle('boards:remove', (ws: string, id: string) => store.removeBoard(ws, id));
  handle('boards:saveViewport', (ws: string, id: string, vp: Viewport) => store.saveViewport(ws, id, vp));
  handle('artifacts:create', (ws: string, board: string, input: NewArtifact) => store.createArtifact(ws, board, input));
  handle('artifacts:source', async (ws: string, board: string, id: string, version?: number) =>
    (await store.readArtifactSource(ws, board, id, version)).source,
  );
  handle('artifacts:updateSource', (ws: string, board: string, id: string, source: string) =>
    store.updateArtifactSource(ws, board, id, source),
  );
  handle('artifacts:rename', (ws: string, board: string, id: string, title: string) => store.renameArtifact(ws, board, id, title));
  handle('artifacts:setFrames', (ws: string, board: string, frames: Record<string, Frame>) =>
    store.setArtifactFrames(ws, board, frames),
  );
  handle('artifacts:versions', (ws: string, board: string, id: string) => store.listVersions(ws, board, id));
  handle('artifacts:restore', (ws: string, board: string, id: string, v: number) => store.restoreVersion(ws, board, id, v));
  handle('artifacts:fork', (ws: string, board: string, id: string, v: number) => store.forkArtifact(ws, board, id, v));
  handle('artifacts:exportHtml', async (ws: string, board: string, id: string, v: number, snapshot?: string) => {
    const { artifact, source } = await store.readArtifactSource(ws, board, id, v);
    if (artifact.kind !== 'html' && typeof snapshot !== 'string') throw new StoreError('invalid_input', 'Nothing to export');
    const name = artifact.title.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'artifact';
    const opts = { title: 'Export as HTML', defaultPath: path.join(app.getPath('downloads'), `${name}.html`), filters: [{ name: 'HTML', extensions: ['html'] }] };
    // Dev/testing: TANDEM_EXPORT_DIR skips the dialog.
    const res = process.env.TANDEM_EXPORT_DIR
      ? { canceled: false, filePath: path.join(process.env.TANDEM_EXPORT_DIR, `${name}.html`) }
      : mainWindow
        ? await dialog.showSaveDialog(mainWindow, opts)
        : await dialog.showSaveDialog(opts);
    if (res.canceled || !res.filePath) return null;
    await fs.writeFile(res.filePath, exportDocument(artifact.kind, artifact.title, source, snapshot?.slice(0, 20 * 1024 * 1024)), 'utf8');
    return res.filePath;
  });
  handle('artifacts:remove', (ws: string, board: string, ids: string[]) => store.removeArtifacts(ws, board, ids));
  handle('agent:conversation', (ws: string, board: string) => store.readConversation(ws, board));
  handle('agent:send', (ws: string, board: string, text: string, noteIds?: string[], refs?: string[]) => agent.send(ws, board, text, noteIds, refs));
  handle('boards:saveOrder', (ws: string, id: string, order: string[]) => store.saveOrder(ws, id, order));
  handle('items:create', (ws: string, board: string, input: NewItem) => store.createItem(ws, board, input));
  handle('items:update', (ws: string, board: string, patches: Record<string, ItemPatch>) => store.updateItems(ws, board, patches));
  handle('items:remove', (ws: string, board: string, ids: string[]) => store.removeItems(ws, board, ids));
  handle('notes:create', (ws: string, board: string, input: NewNote) => store.createNote(ws, board, input));
  handle('notes:update', (ws: string, board: string, id: string, patch: NotePatch) => store.updateNote(ws, board, id, patch));
  handle('notes:remove', (ws: string, board: string, id: string) => store.removeNote(ws, board, id));
  handle('plans:edit', (ws: string, board: string, id: string, doc: PlanDoc) => store.editPlan(ws, board, id, doc));
  handle('plans:setStep', (ws: string, board: string, id: string, stepId: string, status: 'todo' | 'skipped') =>
    store.setPlanStep(ws, board, id, stepId, status),
  );
  handle('plans:run', (ws: string, board: string, id: string) => agent.runPlan(ws, board, id));
  handle('plans:pause', (ws: string, board: string) => agent.pausePlan(ws, board));
  handle('plans:undoStep', (ws: string, board: string, id: string, stepId: string) => agent.undoStep(ws, board, id, stepId));
  handle('plans:stepDiff', (ws: string, board: string, id: string, stepId: string, file: string) => agent.stepDiff(ws, board, id, stepId, file));
  handle('plans:revertFile', (ws: string, board: string, id: string, stepId: string, file: string) => agent.revertStepFile(ws, board, id, stepId, file));
  handle('agent:stop', (ws: string, board: string) => agent.stop(ws, board));
  handle('agent:running', (ws: string, board: string) => agent.isRunning(ws, board));
  handle('agent:reset', (ws: string, board: string) => agent.reset(ws, board));
  handle('agent:approve', (ws: string, board: string, id: string, d: ApprovalDecision) => agent.approve(ws, board, id, d));
  handle('agent:pendingApprovals', (ws: string, board: string) => agent.pendingApprovals(ws, board));
  handle('artifacts:layout', (ws: string, board: string, id: string) => store.readArtifactLayout(ws, board, id));
  handle('artifacts:saveLayout', (ws: string, board: string, id: string, layout: DiagramLayout) =>
    store.saveArtifactLayout(ws, board, id, layout),
  );
}

app.whenReady().then(() => {
  lockDownSession();
  registerArtifactProtocol();
  github = createGitHub();
  registerIpc();
  registerUpdater(() => mainWindow);
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => agent.stopAll());

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
