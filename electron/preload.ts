import { contextBridge, ipcRenderer } from 'electron';
import type { AgentEvent, GitHubState, TandemApi, UpdateState } from '../shared/types';
import { artifactUrl } from './services/artifactDocument';

type Envelope<T> = { ok: true; value: T } | { ok: false; code: string; message: string };

async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const res = (await ipcRenderer.invoke(channel, ...args)) as Envelope<T>;
  if (res.ok) return res.value;
  throw Object.assign(new Error(res.message), { code: res.code });
}

const api: TandemApi = {
  platform: process.platform,
  windowControls: {
    minimize: () => ipcRenderer.send('window:minimize'),
    maximizeToggle: () => ipcRenderer.send('window:maximizeToggle'),
    close: () => ipcRenderer.send('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    onMaximized: (cb) => {
      const listener = (_e: Electron.IpcRendererEvent, m: boolean) => cb(m);
      ipcRenderer.on('window:maximized', listener);
      return () => ipcRenderer.removeListener('window:maximized', listener);
    },
  },
  repo: {
    status: (ws) => call('repo:status', ws),
    switchToBase: (ws) => call('repo:switchToBase', ws),
  },
  github: {
    state: () => call('github:state'),
    signIn: () => call('github:signIn'),
    cancel: () => call('github:cancel'),
    signOut: () => call('github:signOut'),
    onState: (cb) => {
      const listener = (_e: Electron.IpcRendererEvent, s: GitHubState) => cb(s);
      ipcRenderer.on('github:state', listener);
      return () => ipcRenderer.removeListener('github:state', listener);
    },
  },
  settings: {
    get: () => call('settings:get'),
    update: (patch) => call('settings:update', patch),
  },
  updates: {
    version: () => ipcRenderer.invoke('update:version'),
    state: () => ipcRenderer.invoke('update:state'),
    check: () => ipcRenderer.invoke('update:check'),
    install: () => ipcRenderer.invoke('update:install'),
    onState: (cb) => {
      const listener = (_e: Electron.IpcRendererEvent, s: UpdateState) => cb(s);
      ipcRenderer.on('update:state', listener);
      return () => ipcRenderer.removeListener('update:state', listener);
    },
  },
  workspaces: {
    root: () => call('workspaces:root'),
    list: () => call('workspaces:list'),
    create: (name) => call('workspaces:create', name),
    get: (id) => call('workspaces:get', id),
    rename: (id, name) => call('workspaces:rename', id, name),
    remove: (id) => call('workspaces:remove', id),
    openFolder: () => call('workspaces:openFolder'),
    setAutoApproveShell: (id, on) => call('workspaces:setAutoApproveShell', id, on),
  },
  boards: {
    create: (ws, name) => call('boards:create', ws, name),
    get: (ws, id) => call('boards:get', ws, id),
    rename: (ws, id, name) => call('boards:rename', ws, id, name),
    remove: (ws, id) => call('boards:remove', ws, id),
    saveViewport: (ws, id, vp) => call('boards:saveViewport', ws, id, vp),
    saveOrder: (ws, id, order) => call('boards:saveOrder', ws, id, order),
  },
  agent: {
    conversation: (ws, board) => call('agent:conversation', ws, board),
    send: (ws, board, text, noteIds, refs) => call('agent:send', ws, board, text, noteIds, refs),
    stop: (ws, board) => call('agent:stop', ws, board),
    running: (ws, board) => call('agent:running', ws, board),
    reset: (ws, board) => call('agent:reset', ws, board),
    approve: (ws, board, id, decision) => call('agent:approve', ws, board, id, decision),
    pendingApprovals: (ws, board) => call('agent:pendingApprovals', ws, board),
    onEvent: (cb) => {
      const listener = (_e: Electron.IpcRendererEvent, ev: AgentEvent) => cb(ev);
      ipcRenderer.on('agent:event', listener);
      return () => ipcRenderer.removeListener('agent:event', listener);
    },
  },
  plans: {
    edit: (ws, board, id, doc) => call('plans:edit', ws, board, id, doc),
    setStep: (ws, board, id, stepId, status) => call('plans:setStep', ws, board, id, stepId, status),
    run: (ws, board, id) => call('plans:run', ws, board, id),
    pause: (ws, board) => call('plans:pause', ws, board),
    undoStep: (ws, board, id, stepId) => call('plans:undoStep', ws, board, id, stepId),
    stepDiff: (ws, board, id, stepId, file) => call('plans:stepDiff', ws, board, id, stepId, file),
    revertFile: (ws, board, id, stepId, file) => call('plans:revertFile', ws, board, id, stepId, file),
  },
  items: {
    create: (ws, board, input) => call('items:create', ws, board, input),
    update: (ws, board, patches) => call('items:update', ws, board, patches),
    remove: (ws, board, ids) => call('items:remove', ws, board, ids),
  },
  notes: {
    create: (ws, board, input) => call('notes:create', ws, board, input),
    update: (ws, board, id, patch) => call('notes:update', ws, board, id, patch),
    remove: (ws, board, id) => call('notes:remove', ws, board, id),
  },
  artifacts: {
    create: (ws, board, input) => call('artifacts:create', ws, board, input),
    source: (ws, board, id, version) => call('artifacts:source', ws, board, id, version),
    updateSource: (ws, board, id, source) => call('artifacts:updateSource', ws, board, id, source),
    rename: (ws, board, id, title) => call('artifacts:rename', ws, board, id, title),
    setFrames: (ws, board, frames) => call('artifacts:setFrames', ws, board, frames),
    remove: (ws, board, ids) => call('artifacts:remove', ws, board, ids),
    layout: (ws, board, id) => call('artifacts:layout', ws, board, id),
    saveLayout: (ws, board, id, layout) => call('artifacts:saveLayout', ws, board, id, layout),
    versions: (ws, board, id) => call('artifacts:versions', ws, board, id),
    restore: (ws, board, id, v) => call('artifacts:restore', ws, board, id, v),
    fork: (ws, board, id, v) => call('artifacts:fork', ws, board, id, v),
    exportHtml: (ws, board, id, v, snapshot) => call('artifacts:exportHtml', ws, board, id, v, snapshot),
    url: (workspaceId, boardId, artifactId, version) => artifactUrl({ workspaceId, boardId, artifactId, version }),
  },
};

contextBridge.exposeInMainWorld('tandem', api);
