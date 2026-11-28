import { contextBridge, ipcRenderer } from 'electron';
import type { TandemApi } from '../shared/types';

type Envelope<T> = { ok: true; value: T } | { ok: false; code: string; message: string };

async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const res = (await ipcRenderer.invoke(channel, ...args)) as Envelope<T>;
  if (res.ok) return res.value;
  throw Object.assign(new Error(res.message), { code: res.code });
}

const api: TandemApi = {
  platform: process.platform,
  workspaces: {
    root: () => call('workspaces:root'),
    list: () => call('workspaces:list'),
    create: (name) => call('workspaces:create', name),
    get: (id) => call('workspaces:get', id),
    rename: (id, name) => call('workspaces:rename', id, name),
    remove: (id) => call('workspaces:remove', id),
  },
  boards: {
    create: (ws, name) => call('boards:create', ws, name),
    get: (ws, id) => call('boards:get', ws, id),
    rename: (ws, id, name) => call('boards:rename', ws, id, name),
    remove: (ws, id) => call('boards:remove', ws, id),
    saveViewport: (ws, id, vp) => call('boards:saveViewport', ws, id, vp),
  },
};

contextBridge.exposeInMainWorld('tandem', api);
