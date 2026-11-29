// Live draft cards: the board shows an artifact while the model is still
// writing it, from the tool call's streaming input.

import type { AgentEvent, ArtifactKind, DraftTool, Frame } from '../../../shared/types';
import type { CanvasTools } from './canvasTools';
import { bareTool, partialField } from './progress';

const ESCAPES: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

/** Where a string field's value is, and how much of it has been decoded so far. */
interface Cursor {
  /** Index in raw just after the opening quote. */
  start: number;
  /** Index in raw up to which the value has been decoded. */
  at: number;
  value: string;
  done: boolean;
}

/** One tool call's partial input JSON, with string fields decoded as they arrive. */
export class StreamedInput {
  private text = '';
  private cursors = new Map<string, Cursor>();
  private fields = new Map<string, string>();
  private numbers = new Map<string, number>();

  feed(chunk: string): void {
    this.text += chunk;
  }

  get raw(): string {
    return this.text;
  }

  /** A string field once it has fully arrived. */
  field(name: string): string | undefined {
    const known = this.fields.get(name);
    if (known !== undefined) return known;
    const v = partialField(this.text, name);
    if (v !== undefined) this.fields.set(name, v);
    return v;
  }

  /** A number field once a `,` or `}` follows it. */
  number(name: string): number | undefined {
    const known = this.numbers.get(name);
    if (known !== undefined) return known;
    const m = this.text.match(new RegExp(`"${name}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)\\s*[,}]`));
    if (!m) return undefined;
    const n = Number(m[1]);
    this.numbers.set(name, n);
    return n;
  }

  /** True once `"name":` has appeared. */
  has(name: string): boolean {
    return this.cursors.has(name) || new RegExp(`"${name}"\\s*:`).test(this.text);
  }

  /** The value of string field `name` so far, finished or not ('' before it starts). */
  partial(name: string): string {
    let c = this.cursors.get(name);
    if (!c) {
      const m = new RegExp(`"${name}"\\s*:\\s*"`).exec(this.text);
      if (!m) return '';
      const start = m.index + m[0].length;
      c = { start, at: start, value: '', done: false };
      this.cursors.set(name, c);
    }
    if (!c.done) this.decode(c);
    return c.value;
  }

  /** Decodes new input into the cursor's value, holding back an escape that isn't complete yet. */
  private decode(c: Cursor): void {
    const s = this.text;
    let i = c.at;
    let out = '';
    while (i < s.length) {
      const ch = s[i];
      if (ch === '"') {
        c.done = true;
        break;
      }
      if (ch !== '\\') {
        out += ch;
        i++;
        continue;
      }
      if (i + 1 >= s.length) break;
      const e = s[i + 1];
      if (e === 'u') {
        const hex = s.slice(i + 2, i + 6);
        if (hex.length < 4) break;
        out += String.fromCharCode(parseInt(hex, 16));
        i += 6;
      } else {
        out += ESCAPES[e] ?? e;
        i += 2;
      }
    }
    c.value += out;
    c.at = i;
  }
}

export type DraftEvent = Omit<Extract<AgentEvent, { type: 'draft' }>, 'workspaceId' | 'boardId' | 'type'>;

const DRAFT_TOOLS: Record<string, DraftTool> = { create_artifact: 'create', update_artifact: 'update', edit_artifact: 'edit' };
/** How often a draft's source is resent while it streams. */
const DELTA_MS = 250;
/** Where a draft first shows, before its kind and size have streamed. */
const PROVISIONAL = { w: 560, h: 420 };
const KINDS = new Set<ArtifactKind>(['html', 'markdown', 'mermaid', 'diagram', 'plan']);

interface Open {
  tool: DraftTool;
  settled: boolean;
  lastAt: number;
  /** The last delta, to skip resending one that hasn't changed. */
  last: string;
  ended: boolean;
}

/** Turns one turn's streaming tool calls into draft card events. */
export class DraftTracker {
  private open = new Map<string, Open>();

  constructor(
    private emit: (e: DraftEvent) => void,
    private tools: Pick<CanvasTools, 'peekFrame' | 'reserve' | 'release' | 'nameReservation'>,
    private now: () => number = Date.now,
  ) {}

  /** A tool_use block started. Tools other than create/update/edit_artifact are ignored. */
  async start(id: string, tool: string): Promise<void> {
    const kind = DRAFT_TOOLS[bareTool(tool)];
    if (!kind || this.open.has(id)) return;
    this.open.set(id, { tool: kind, settled: kind !== 'create', lastAt: 0, last: '', ended: false });
    const frame = kind === 'create' ? await this.tools.peekFrame(PROVISIONAL) : undefined;
    this.emit({ id, phase: 'start', tool: kind, ...(frame ? { frame } : {}) });
  }

  /** More input arrived for tool call `id`. */
  async input(id: string, input: StreamedInput): Promise<void> {
    const d = this.open.get(id);
    if (!d || d.ended) return;
    if (!d.settled && input.has('source')) return this.delta(id, d, input);
    if (this.now() - d.lastAt >= DELTA_MS) await this.delta(id, d, input);
  }

  /** The tool call's input is complete; the tool runs next. */
  async stop(id: string, input: StreamedInput): Promise<void> {
    const d = this.open.get(id);
    if (d && !d.ended) await this.delta(id, d, input);
  }

  /** The tool's result arrived. */
  finished(id: string, ok: boolean): void {
    const d = this.open.get(id);
    if (!d || d.ended) return;
    d.ended = true;
    // A used reservation is already gone; this drops one a failed (or unmatched) call left.
    this.tools.release(id);
    this.emit({ id, phase: ok ? 'end' : 'cancel', tool: d.tool });
  }

  /** The turn is over, however it ended: no draft outlives it. */
  cancelAll(): void {
    for (const [id, d] of this.open) {
      if (d.ended) continue;
      d.ended = true;
      this.tools.release(id);
      this.emit({ id, phase: 'cancel', tool: d.tool });
    }
  }

  private async delta(id: string, d: Open, input: StreamedInput): Promise<void> {
    const rawKind = input.field('kind');
    const kind = rawKind && KINDS.has(rawKind as ArtifactKind) ? (rawKind as ArtifactKind) : undefined;
    let frame: Frame | undefined;
    if (!d.settled) {
      d.settled = true;
      const width = input.number('width');
      const height = input.number('height');
      frame = await this.tools.reserve(id, kind ?? 'html', { ...(width ? { width } : {}), ...(height ? { height } : {}) });
    }
    const title = input.field('title');
    if (d.tool === 'create' && d.settled && title !== undefined) this.tools.nameReservation(id, title);
    const artifactId = d.tool === 'create' ? undefined : input.field('id');
    const source = d.tool === 'edit' ? undefined : input.partial('source');
    const e: DraftEvent = {
      id,
      phase: 'delta',
      tool: d.tool,
      ...(artifactId ? { artifactId } : {}),
      ...(kind ? { kind } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(frame ? { frame } : {}),
      ...(source !== undefined ? { source } : {}),
    };
    const key = JSON.stringify(e);
    if (key === d.last) return;
    d.last = key;
    d.lastAt = this.now();
    this.emit(e);
  }
}
