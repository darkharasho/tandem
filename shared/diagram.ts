// The `diagram` artifact format. The source is JSON the AI writes; layout is
// automatic, and hand-dragged positions live in a separate layout file so they
// survive the AI revising the content (matched by node id).
//
// {
//   "direction": "LR",                        // LR (default) | TB | RL | BT
//   "groups": [{ "id": "api", "label": "API", "tone": "blue" }],
//   "nodes": [
//     { "id": "signup", "label": "Sign up", "shape": "pill", "tone": "gold" },
//     { "id": "check", "label": "Validate", "sub": "zod schema", "icon": "check", "group": "api" },
//     { "id": "ok", "label": "Valid?", "shape": "diamond", "tone": "violet" }
//   ],
//   "edges": [
//     { "from": "signup", "to": "check" },
//     { "from": "ok", "to": "check", "label": "fix & retry", "style": "dashed" }
//   ]
// }

export const SHAPES = [
  'card',
  'pill',
  'circle',
  'diamond',
  'hexagon',
  'cylinder',
  'document',
  'person',
  'note',
  'parallelogram',
  'cloud',
  'stack',
] as const;
export type ShapeName = (typeof SHAPES)[number];

export const TONES = ['gold', 'blue', 'green', 'violet', 'red', 'teal', 'pink', 'slate'] as const;
export type ToneName = (typeof TONES)[number];

/** Icon names a node may use (rendered with lucide icons in src/diagram/icons.ts). */
export const ICON_NAMES = [
  'alert', 'bell', 'bot', 'box', 'brain', 'calendar', 'chart', 'check', 'clock', 'cloud', 'code', 'cpu', 'card', 'database', 'download', 'eye', 'file', 'filter', 'flag', 'folder', 'branch', 'globe', 'heart', 'home', 'image', 'inbox', 'key', 'layers', 'link', 'lock', 'mail', 'message', 'monitor', 'package', 'phone', 'play', 'refresh', 'rocket', 'search', 'send', 'server', 'settings', 'shield', 'cart', 'mobile', 'sparkles', 'star', 'terminal', 'upload', 'user', 'users', 'webhook', 'wifi', 'workflow', 'x', 'zap',
] as const;
export type IconName = (typeof ICON_NAMES)[number];

export const DIRECTIONS = ['LR', 'TB', 'RL', 'BT'] as const;
export type Direction = (typeof DIRECTIONS)[number];

export interface DiagramNode {
  id: string;
  label: string;
  sub?: string;
  shape: ShapeName;
  tone: ToneName;
  icon?: string;
  group?: string;
}

export interface DiagramEdge {
  from: string;
  to: string;
  label?: string;
  style: 'solid' | 'dashed';
  tone?: ToneName;
}

export interface DiagramGroup {
  id: string;
  label: string;
  tone: ToneName;
}

export interface Diagram {
  direction: Direction;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  groups: DiagramGroup[];
}

/** Hand-placed node centres, in diagram units. Kept next to the artifact, not versioned. */
export type DiagramLayout = Record<string, { x: number; y: number }>;

export interface ParseResult {
  diagram: Diagram | null;
  /** Fatal: nothing to draw. */
  error?: string;
  /** Recoverable problems that were patched over (unknown shape, dangling edge…). */
  warnings: string[];
}

const LIMITS = { nodes: 400, edges: 1000, groups: 60, text: 200 };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = LIMITS.text) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | undefined =>
  typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : undefined;

/**
 * Parses and validates diagram source. Lenient by design: the AI writes this,
 * so recoverable mistakes become warnings and still render.
 */
export function parseDiagram(source: string): ParseResult {
  const warnings: string[] = [];
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch (err) {
    return { diagram: null, warnings, error: `Not valid JSON: ${(err as Error).message}` };
  }
  if (!isObj(raw)) return { diagram: null, warnings, error: 'Diagram must be a JSON object' };
  if (!Array.isArray(raw.nodes) || raw.nodes.length === 0) {
    return { diagram: null, warnings, error: 'Diagram needs a non-empty "nodes" array' };
  }

  let direction: Direction = 'LR';
  if (raw.direction !== undefined) {
    const d = oneOf(DIRECTIONS, typeof raw.direction === 'string' ? raw.direction.toUpperCase() : raw.direction);
    if (d) direction = d;
    else warnings.push(`Unknown direction ${JSON.stringify(raw.direction)}, using LR`);
  }

  const groups: DiagramGroup[] = [];
  const groupIds = new Set<string>();
  for (const g of (Array.isArray(raw.groups) ? raw.groups : []).slice(0, LIMITS.groups)) {
    const id = isObj(g) ? str(g.id, 64) : undefined;
    if (!isObj(g) || !id || groupIds.has(id)) {
      warnings.push('Skipped a group without a unique id');
      continue;
    }
    groupIds.add(id);
    groups.push({ id, label: str(g.label) ?? id, tone: oneOf(TONES, g.tone) ?? 'slate' });
  }

  const nodes: DiagramNode[] = [];
  const nodeIds = new Set<string>();
  if (raw.nodes.length > LIMITS.nodes) warnings.push(`Only the first ${LIMITS.nodes} nodes are shown`);
  for (const n of raw.nodes.slice(0, LIMITS.nodes)) {
    const id = isObj(n) ? str(n.id, 64) : undefined;
    if (!isObj(n) || !id) {
      warnings.push('Skipped a node without an id');
      continue;
    }
    if (nodeIds.has(id)) {
      warnings.push(`Duplicate node id "${id}" skipped`);
      continue;
    }
    nodeIds.add(id);
    const shape = oneOf(SHAPES, n.shape);
    if (n.shape !== undefined && !shape) warnings.push(`Node "${id}": unknown shape ${JSON.stringify(n.shape)}, drawn as a card`);
    const tone = oneOf(TONES, n.tone);
    if (n.tone !== undefined && !tone) warnings.push(`Node "${id}": unknown tone ${JSON.stringify(n.tone)}`);
    let group = str(n.group, 64);
    if (group && !groupIds.has(group)) {
      warnings.push(`Node "${id}": unknown group "${group}"`);
      group = undefined;
    }
    nodes.push({
      id,
      label: str(n.label) ?? id,
      sub: str(n.sub),
      shape: shape ?? 'card',
      tone: tone ?? 'slate',
      icon: str(n.icon, 40),
      group,
    });
  }
  if (nodes.length === 0) return { diagram: null, warnings, error: 'No valid nodes' };

  const edges: DiagramEdge[] = [];
  const rawEdges = Array.isArray(raw.edges) ? raw.edges : [];
  if (rawEdges.length > LIMITS.edges) warnings.push(`Only the first ${LIMITS.edges} edges are shown`);
  for (const e of rawEdges.slice(0, LIMITS.edges)) {
    const from = isObj(e) ? str(e.from, 64) : undefined;
    const to = isObj(e) ? str(e.to, 64) : undefined;
    if (!isObj(e) || !from || !to || !nodeIds.has(from) || !nodeIds.has(to)) {
      warnings.push(`Skipped an edge ${JSON.stringify(from)} → ${JSON.stringify(to)}: unknown node`);
      continue;
    }
    edges.push({
      from,
      to,
      label: str(e.label, 80),
      style: e.style === 'dashed' ? 'dashed' : 'solid',
      tone: oneOf(TONES, e.tone),
    });
  }

  return { diagram: { direction, nodes, edges, groups }, warnings };
}

/** Keeps only finite positions for nodes that exist. */
export function cleanLayout(layout: unknown, nodeIds?: Set<string>): DiagramLayout {
  const out: DiagramLayout = {};
  if (!isObj(layout)) return out;
  for (const [id, p] of Object.entries(layout)) {
    if (nodeIds && !nodeIds.has(id)) continue;
    if (isObj(p) && Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x as number) < 1e6 && Math.abs(p.y as number) < 1e6) {
      out[id] = { x: Math.round(p.x as number), y: Math.round(p.y as number) };
    }
  }
  return out;
}
