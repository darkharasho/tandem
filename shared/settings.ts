// App-wide settings (every workspace): which model the AI uses, how hard it
// thinks, and whether it asks before commands and edits outside the folder.

export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', hint: 'Most capable for building' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', hint: 'Faster, a little less thorough' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', hint: 'Fastest, for small changes' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2', hint: 'Newest model family' },
] as const;
export type ModelId = (typeof MODELS)[number]['id'];

export const EFFORTS = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra high' },
  { id: 'max', label: 'Max' },
] as const;
export type Effort = (typeof EFFORTS)[number]['id'];

export interface AppSettings {
  model: ModelId;
  effort: Effort;
  /** Stream the AI's summarized reasoning into the conversation. */
  showThinking: boolean;
  /** Run commands and change files outside the folder without asking, in every workspace. */
  neverAsk: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = { model: 'claude-opus-5-5', effort: 'high', showThinking: true, neverAsk: false };

/** Settings from disk or the renderer, with anything missing or invalid set to its default. */
export function normalizeSettings(raw: unknown): AppSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const pick = <T extends string>(v: unknown, ok: readonly { id: T }[], d: T): T => (ok.some((o) => o.id === v) ? (v as T) : d);
  const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  return {
    model: pick(r.model, MODELS, DEFAULT_SETTINGS.model),
    effort: pick(r.effort, EFFORTS, DEFAULT_SETTINGS.effort),
    showThinking: bool(r.showThinking, DEFAULT_SETTINGS.showThinking),
    neverAsk: bool(r.neverAsk, DEFAULT_SETTINGS.neverAsk),
  };
}
