// GitHub sign-in with the OAuth device flow: Tandem shows a one-time code, the
// user enters it on github.com, and Tandem gets a token. The token is kept
// encrypted (Electron safeStorage) and handed to the agent's git and gh
// commands in project workspaces, so it can commit, push, open PRs and release.

import type { GitHubState } from '../../shared/types';

/** The Tandem OAuth app's client id (public; device flow needs no secret). TANDEM_GITHUB_CLIENT_ID overrides it. */
export const GITHUB_CLIENT_ID = 'Ov23liYuYkr0r4xbq5DJ';
/** repo: push and PRs; workflow: changing .github/workflows; read:org: gh's org lookups. */
const SCOPES = 'repo workflow read:org';

export interface StoredAuth {
  token: string;
  login: string;
  avatarUrl?: string;
}

export interface GitHubDeps {
  clientId: string;
  fetch: typeof fetch;
  load(): Promise<StoredAuth | null>;
  save(auth: StoredAuth): Promise<void>;
  clear(): Promise<void>;
  /** Opens the verification page in the browser. */
  openUrl(url: string): void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export class GitHubAuth {
  private auth: StoredAuth | null = null;
  private state: GitHubState;
  private flow = 0;
  private listeners = new Set<(s: GitHubState) => void>();
  private ready: Promise<void>;

  constructor(private deps: GitHubDeps) {
    this.state = { configured: Boolean(deps.clientId) };
    this.ready = deps
      .load()
      .then((a) => {
        if (a?.token) this.setAuth(a);
      })
      .catch(() => undefined);
  }

  async getState(): Promise<GitHubState> {
    await this.ready;
    return this.state;
  }

  onState(fn: (s: GitHubState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(next: GitHubState) {
    this.state = next;
    for (const l of this.listeners) l(next);
  }

  private setAuth(a: StoredAuth) {
    this.auth = a;
    this.set({ configured: this.state.configured, user: { login: a.login, avatarUrl: a.avatarUrl } });
  }

  /** Environment for the agent's commands: gh reads GH_TOKEN, git asks the inline credential helper for github.com. */
  env(): Record<string, string> {
    if (!this.auth) return {};
    return {
      GH_TOKEN: this.auth.token,
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'credential.https://github.com.helper',
      GIT_CONFIG_VALUE_0: '!f() { test "$1" = get && echo username=x-access-token && echo "password=$GH_TOKEN"; }; f',
    };
  }

  private async post(url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
    const res = await this.deps.fetch(url, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  }

  /**
   * Starts the device flow and returns once it has a code to show; sign-in then
   * finishes in the background (watch the state). Opens github.com/login/device.
   */
  async signIn(): Promise<GitHubState> {
    await this.ready;
    if (!this.deps.clientId) throw new Error("GitHub sign-in isn't set up in this build.");
    const id = ++this.flow;
    const now = this.deps.now ?? Date.now;
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const code = await this.post('https://github.com/login/device/code', { client_id: this.deps.clientId, scope: SCOPES });
    const deviceCode = String(code.device_code ?? '');
    const userCode = String(code.user_code ?? '');
    const uri = String(code.verification_uri ?? 'https://github.com/login/device');
    if (!deviceCode || !userCode) throw new Error('GitHub did not return a sign-in code.');
    const expiresAt = now() + Number(code.expires_in ?? 900) * 1000;
    let interval = Math.max(1, Number(code.interval ?? 5)) * 1000;
    const base = { configured: true, ...(this.state.user ? { user: this.state.user } : {}) };
    this.set({ ...base, pending: { userCode, verificationUri: uri, expiresAt } });
    this.deps.openUrl(uri);

    void (async () => {
      while (id === this.flow) {
        if (now() > expiresAt) return this.fail(id, base, 'The code expired. Try signing in again.');
        await sleep(interval);
        if (id !== this.flow) return;
        let r: Record<string, unknown>;
        try {
          r = await this.post('https://github.com/login/oauth/access_token', {
            client_id: this.deps.clientId,
            device_code: deviceCode,
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          });
        } catch {
          continue; // a network blip; keep polling until the code expires
        }
        if (typeof r.access_token === 'string' && r.access_token) {
          if (id !== this.flow) return;
          return this.finish(id, base, r.access_token);
        }
        if (r.error === 'authorization_pending') continue;
        if (r.error === 'slow_down') {
          interval = Math.max(interval + 5000, Number(r.interval ?? 0) * 1000);
          continue;
        }
        if (r.error === 'access_denied') return this.fail(id, base, 'Sign-in was cancelled on GitHub.');
        if (r.error === 'expired_token') return this.fail(id, base, 'The code expired. Try signing in again.');
        return this.fail(id, base, String(r.error_description ?? r.error ?? 'GitHub sign-in failed.'));
      }
    })();
    return this.state;
  }

  private fail(id: number, base: GitHubState, error: string) {
    if (id === this.flow) this.set({ ...base, error });
  }

  private async finish(id: number, base: GitHubState, token: string) {
    try {
      const res = await this.deps.fetch('https://api.github.com/user', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Tandem' },
      });
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      const u = (await res.json()) as { login?: string; avatar_url?: string };
      if (!u.login) throw new Error('GitHub did not say who signed in.');
      const auth: StoredAuth = { token, login: u.login, ...(u.avatar_url ? { avatarUrl: u.avatar_url } : {}) };
      if (id !== this.flow) return;
      await this.deps.save(auth);
      this.setAuth(auth);
    } catch (err) {
      this.fail(id, base, err instanceof Error ? err.message : String(err));
    }
  }

  /** Stops waiting for a code to be entered. */
  cancel(): GitHubState {
    this.flow++;
    this.set({ configured: this.state.configured, ...(this.state.user ? { user: this.state.user } : {}) });
    return this.state;
  }

  async signOut(): Promise<GitHubState> {
    this.flow++;
    this.auth = null;
    await this.deps.clear();
    this.set({ configured: this.state.configured });
    return this.state;
  }
}
