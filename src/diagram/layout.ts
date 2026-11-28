import type { Diagram, DiagramNode, Direction } from '../../shared/diagram';
import type { Pt } from './geometry';
import { shapeOf } from './shapes';

export const LABEL_FONT = '600 13.5px Onest, system-ui, sans-serif';
export const SUB_FONT = '400 11px Onest, system-ui, sans-serif';

/** Shapes that show the icon as a chip left of the label. */
export const ICON_LEFT = new Set(['card', 'pill', 'hexagon', 'document', 'parallelogram', 'stack']);

export interface SizedNode {
  node: DiagramNode;
  w: number;
  h: number;
  label: string;
  sub?: string;
  icon: boolean;
}

let ctx: CanvasRenderingContext2D | null = null;
function textWidth(text: string, font: string): number {
  ctx ??= document.createElement('canvas').getContext('2d');
  if (!ctx) return text.length * 7.5;
  ctx.font = font;
  return ctx.measureText(text).width;
}

function truncate(text: string, font: string, max: number): string {
  if (textWidth(text, font) <= max) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (textWidth(text.slice(0, mid) + '…', font) <= max) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, Math.max(1, lo)).trimEnd() + '…';
}

/** Gives every node a size from its shape and text, and truncates text that won't fit. */
export function sizeNodes(nodes: DiagramNode[]): Map<string, SizedNode> {
  const out = new Map<string, SizedNode>();
  for (const node of nodes) {
    const shape = shapeOf(node.shape);
    const icon = !!node.icon && ICON_LEFT.has(node.shape);
    const text = Math.max(textWidth(node.label, LABEL_FONT), node.sub ? textWidth(node.sub, SUB_FONT) : 0);
    const { w, h } = shape.size(text, { sub: !!node.sub, icon });
    const room = shape.labelWidth(w, { icon });
    out.set(node.id, {
      node,
      w,
      h,
      icon,
      label: truncate(node.label, LABEL_FONT, room),
      sub: node.sub ? truncate(node.sub, SUB_FONT, room) : undefined,
    });
  }
  return out;
}

const ELK_DIRECTION: Record<Direction, string> = { LR: 'RIGHT', TB: 'DOWN', RL: 'LEFT', BT: 'UP' };

type ElkNode = {
  id: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  children?: ElkNode[];
  layoutOptions?: Record<string, string>;
  edges?: { id: string; sources: string[]; targets: string[] }[];
};

let elkPromise: Promise<{ layout(g: ElkNode): Promise<ElkNode> }> | null = null;
// ELK is big, so it loads the first time a diagram needs laying out.
function loadElk() {
  elkPromise ??= import('elkjs/lib/elk.bundled.js').then(({ default: ELK }) => new ELK());
  return elkPromise;
}

/**
 * Automatic layout: ELK's layered algorithm, with groups as compound nodes so
 * their members stay together. Returns node centres.
 */
export async function autoLayout(d: Diagram, sized: Map<string, SizedNode>): Promise<Record<string, Pt>> {
  const leaf = (n: DiagramNode): ElkNode => {
    const s = sized.get(n.id)!;
    return { id: n.id, width: s.w, height: s.h };
  };
  const groupChildren = new Map<string, ElkNode[]>();
  const top: ElkNode[] = [];
  for (const n of d.nodes) {
    if (n.group) {
      const list = groupChildren.get(n.group) ?? [];
      list.push(leaf(n));
      groupChildren.set(n.group, list);
    } else top.push(leaf(n));
  }
  for (const g of d.groups) {
    const children = groupChildren.get(g.id);
    if (!children?.length) continue;
    top.push({
      id: `group:${g.id}`,
      children,
      layoutOptions: { 'elk.padding': '[top=44,left=24,bottom=24,right=24]' },
    });
  }

  const graph: ElkNode = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': ELK_DIRECTION[d.direction],
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.spacing.nodeNode': '40',
      'elk.layered.spacing.nodeNodeBetweenLayers': '76',
      'elk.spacing.edgeNode': '28',
      'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
    },
    children: top,
    edges: d.edges.map((e, i) => ({ id: `e${i}`, sources: [e.from], targets: [e.to] })),
  };

  const elk = await loadElk();
  const res = await elk.layout(graph);
  const out: Record<string, Pt> = {};
  const walk = (n: ElkNode, ox: number, oy: number) => {
    for (const c of n.children ?? []) {
      const x = ox + (c.x ?? 0);
      const y = oy + (c.y ?? 0);
      if (c.children) walk(c, x, y);
      else out[c.id] = { x: x + (c.width ?? 0) / 2, y: y + (c.height ?? 0) / 2 };
    }
  };
  walk(res, 0, 0);
  return out;
}
