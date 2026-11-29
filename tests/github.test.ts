import { describe, expect, it } from 'vitest';
import { GitHubAuth, type GitHubDeps, type StoredAuth } from '../electron/services/github';
import type { GitHubState } from '../shared/types';

type Reply = Record<string, unknown> | { status: number };

/** A fake fetch answering each URL from its own queue of replies. */
function fakeFetch(replies: Record<string, Reply[]>) {
  const calls: { url: string; body?: unknown }[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const q = replies[url];
    const r = q?.length ? (q.length > 1 ? q.shift()! : q[0]) : { status: 404 };
    const status = 'status' in r && typeof r.status === 'number' && Object.keys(r).length === 1 ? r.status : 200;
    return { ok: status < 400, status, json: async () => r } as Response;
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const DEVICE = 'https://github.com/login/device/code';
const TOKEN = 'https://github.com/login/oauth/access_token';
const USER = 'https://api.github.com/user';

function setup(replies: Record<string, Reply[]>, stored: StoredAuth | null = null, clientId = 'cid') {
  const f = fakeFetch(replies);
  let saved: StoredAuth | null = stored;
  const opened: string[] = [];
  const deps: GitHubDeps = {
    clientId,
    fetch: f.fn,
    load: async () => saved,
    save: async (a) => {
      saved = a;
    },
    clear: async () => {
      saved = null;
    },
    openUrl: (u) => opened.push(u),
    sleep: async () => undefined,
  };
  const gh = new GitHubAuth(deps);
  const states: GitHubState[] = [];
  gh.onState((s) => states.push(s));
  const settled = () =>
    new Promise<GitHubState>((resolve) => {
      const check = () => {
        const last = states.at(-1);
        if (last && !last.pending) resolve(last);
        else setTimeout(check, 1);
      };
      check();
    });
  return { gh, calls: f.calls, saved: () => saved, opened, settled };
}

const code = { device_code: 'dev', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 };

describe('GitHubAuth', () => {
  it('signs in with the device flow, saves the token and exposes it to git and gh', async () => {
    const t = setup({
      [DEVICE]: [code],
      [TOKEN]: [{ error: 'authorization_pending' }, { error: 'slow_down', interval: 10 }, { access_token: 'gho_x' }],
      [USER]: [{ login: 'octo', avatar_url: 'https://a/x.png' }],
    });
    const s = await t.gh.signIn();
    expect(s.pending).toMatchObject({ userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device' });
    expect(t.opened).toEqual(['https://github.com/login/device']);
    expect(t.calls[0].body).toMatchObject({ client_id: 'cid', scope: expect.stringContaining('repo') });
    const done = await t.settled();
    expect(done.user).toEqual({ login: 'octo', avatarUrl: 'https://a/x.png' });
    expect(t.saved()).toEqual({ token: 'gho_x', login: 'octo', avatarUrl: 'https://a/x.png' });
    const env = t.gh.env();
    expect(env.GH_TOKEN).toBe('gho_x');
    expect(env.GIT_CONFIG_KEY_0).toBe('credential.https://github.com.helper');
    expect(env.GIT_CONFIG_VALUE_0).not.toContain('gho_x'); // read from GH_TOKEN, not baked into config
  });

  it('restores a saved sign-in and signs out', async () => {
    const t = setup({}, { token: 'gho_saved', login: 'octo' });
    expect((await t.gh.getState()).user?.login).toBe('octo');
    expect(t.gh.env().GH_TOKEN).toBe('gho_saved');
    const out = await t.gh.signOut();
    expect(out.user).toBeUndefined();
    expect(t.saved()).toBeNull();
    expect(t.gh.env()).toEqual({});
  });

  it('reports a sign-in denied on GitHub', async () => {
    const t = setup({ [DEVICE]: [code], [TOKEN]: [{ error: 'access_denied' }] });
    await t.gh.signIn();
    const s = await t.settled();
    expect(s.error).toMatch(/cancelled/);
    expect(s.user).toBeUndefined();
  });

  it('cancel stops the flow without signing in', async () => {
    const t = setup({ [DEVICE]: [code], [TOKEN]: [{ error: 'authorization_pending' }] });
    await t.gh.signIn();
    const s = t.gh.cancel();
    expect(s.pending).toBeUndefined();
    await new Promise((r) => setTimeout(r, 10));
    expect(t.saved()).toBeNull();
  });

  it('refuses to start without a client id', async () => {
    const t = setup({}, null, '');
    expect((await t.gh.getState()).configured).toBe(false);
    await expect(t.gh.signIn()).rejects.toThrow(/isn't set up/);
  });
});
