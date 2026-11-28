import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { RotateCcw, TriangleAlert } from 'lucide-react';
import type { Artifact } from '../../../shared/types';
import { TONES, cleanLayout, parseDiagram, type DiagramLayout, type ToneName } from '../../../shared/diagram';
import { boundsOf, routeAll, type Box, type Pt, type Rect } from '../../diagram/geometry';
import { DIAGRAM_ICONS } from '../../diagram/icons';
import { autoLayout, sizeNodes } from '../../diagram/layout';
import { shapeOf } from '../../diagram/shapes';
import { TONE } from '../../diagram/tones';

interface Props {
  workspaceId: string;
  boardId: string;
  artifact: Artifact;
  source: string;
  /** Natural size of the drawing at 100%, for "fit to content". */
  onContentSize(size: { w: number; h: number }): void;
}

const MARGIN = 28;
const DRAG_SLOP = 3;
const GROUP_PAD = { side: 24, top: 44, bottom: 24 };
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Renders a `diagram` artifact: automatic ELK layout, hand-placed overrides
 * (drag a node; the position is saved beside the artifact and survives
 * revisions), smooth connectors that follow nodes, and tonal styling.
 */
export function DiagramArtifact({ workspaceId, boardId, artifact, source, onContentSize }: Props) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const svgRef = useRef<SVGSVGElement>(null);
  const parsed = useMemo(() => parseDiagram(source), [source]);
  const diagram = parsed.diagram;
  const sized = useMemo(() => (diagram ? sizeNodes(diagram.nodes) : new Map()), [diagram]);

  const [auto, setAuto] = useState<Record<string, Pt> | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const [manual, setManual] = useState<DiagramLayout>({});
  const [drag, setDrag] = useState<{ id: string; pos: Pt } | null>(null);
  const [frozenView, setFrozenView] = useState<Rect | null>(null);
  const [hover, setHover] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    window.tandem.artifacts
      .layout(workspaceId, boardId, artifact.id)
      .then((l) => alive && setManual(l))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [workspaceId, boardId, artifact.id]);

  useEffect(() => {
    if (!diagram) return;
    let alive = true;
    setLayoutError(null);
    autoLayout(diagram, sized)
      .then((pos) => alive && setAuto(pos))
      .catch((err: unknown) => alive && setLayoutError(err instanceof Error ? err.message : String(err)));
    return () => {
      alive = false;
    };
  }, [diagram, sized]);

  // Final positions: automatic, then hand-placed, then the node being dragged.
  const boxes = useMemo(() => {
    const out = new Map<string, Box>();
    if (!diagram || !auto) return out;
    for (const n of diagram.nodes) {
      const s = sized.get(n.id)!;
      const p = drag?.id === n.id ? drag.pos : (manual[n.id] ?? auto[n.id]);
      if (p) out.set(n.id, { x: p.x, y: p.y, w: s.w, h: s.h });
    }
    return out;
  }, [diagram, auto, manual, drag, sized]);

  const routes = useMemo(() => {
    if (!diagram) return [];
    const all = routeAll(diagram.edges, boxes, diagram.direction);
    return diagram.edges.flatMap((edge, i) => (all[i] ? [{ i, edge, route: all[i]! }] : []));
  }, [diagram, boxes]);

  const groupRects = useMemo(() => {
    if (!diagram) return [];
    return diagram.groups.flatMap((g) => {
      const members = diagram.nodes.filter((n) => n.group === g.id).map((n) => boxes.get(n.id)).filter(Boolean) as Box[];
      if (!members.length) return [];
      const r = boundsOf(members, [], 0);
      return [
        {
          group: g,
          x: r.x - GROUP_PAD.side,
          y: r.y - GROUP_PAD.top,
          w: r.w + GROUP_PAD.side * 2,
          h: r.h + GROUP_PAD.top + GROUP_PAD.bottom,
        },
      ];
    });
  }, [diagram, boxes]);

  const liveView = useMemo(
    () =>
      boundsOf(
        [...boxes.values()],
        [
          ...routes.flatMap((r) => r.route.hull),
          ...groupRects.flatMap((g) => [
            { x: g.x, y: g.y },
            { x: g.x + g.w, y: g.y + g.h },
          ]),
        ],
        MARGIN,
      ),
    [boxes, routes, groupRects],
  );
  // While dragging, keep the frame still so the drawing doesn't rescale under the pointer.
  const view = frozenView ?? liveView;

  const reportSize = useRef(onContentSize);
  reportSize.current = onContentSize;
  useEffect(() => {
    if (boxes.size) reportSize.current({ w: Math.ceil(liveView.w), h: Math.ceil(liveView.h) });
  }, [liveView, boxes.size]);

  const startDrag = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return;
    const b = boxes.get(id);
    const svg = svgRef.current;
    if (!b || !svg) return;
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    const scale = Math.min(r.width / view.w, r.height / view.h) || 1; // matches preserveAspectRatio "meet"
    const sx = e.clientX;
    const sy = e.clientY;
    const from = { x: b.x, y: b.y };
    let moved = false;
    let last = from;
    const frozen = view;

    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < DRAG_SLOP) return;
      if (!moved) setFrozenView(frozen);
      moved = true;
      last = { x: Math.round(from.x + (ev.clientX - sx) / scale), y: Math.round(from.y + (ev.clientY - sy) / scale) };
      setDrag({ id, pos: last });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setDrag(null);
      setFrozenView(null);
      if (!moved) return;
      setManual((m) => {
        const next = cleanLayout({ ...m, [id]: last }, new Set(diagram?.nodes.map((n) => n.id)));
        window.tandem.artifacts.saveLayout(workspaceId, boardId, artifact.id, next).catch(console.error);
        return next;
      });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const resetLayout = () => {
    setManual({});
    window.tandem.artifacts.saveLayout(workspaceId, boardId, artifact.id, {}).catch(console.error);
  };

  if (!diagram || layoutError) {
    return (
      <div data-canvas-scroll className="h-full overflow-auto p-4 font-mono text-[12px] leading-relaxed text-danger select-text">
        {parsed.error ?? `Layout failed: ${layoutError}`}
      </div>
    );
  }

  const handPlaced = Object.keys(manual).some((id) => sized.has(id));
  const connected = (edge: { from: string; to: string }) => !hover || edge.from === hover || edge.to === hover;
  const animate = !reducedMotion() && routes.length <= 80 && !drag;
  const usedTones = new Set<ToneName>(['slate', ...diagram.nodes.map((n) => n.tone), ...diagram.groups.map((g) => g.tone)]);
  for (const r of routes) if (r.edge.tone) usedTones.add(r.edge.tone);

  return (
    <div className="group/diagram relative h-full w-full">
      <svg
        ref={svgRef}
        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
        className="block h-full w-full"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={artifact.title}
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          <pattern id={`${uid}-dots`} width="22" height="22" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r="1" fill="#2a323e" />
          </pattern>
          <filter id={`${uid}-shadow`} x="-30%" y="-30%" width="160%" height="170%">
            <feDropShadow dx="0" dy="6" stdDeviation="8" floodColor="#000" floodOpacity="0.36" />
          </filter>
          {TONES.filter((t) => usedTones.has(t)).map((t) => (
            <g key={t}>
              <linearGradient id={`${uid}-g-${t}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor={TONE[t]} stopOpacity="0.26" />
                <stop offset="1" stopColor={TONE[t]} stopOpacity="0.09" />
              </linearGradient>
              <marker
                id={`${uid}-a-${t}`}
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M0,0 L10,5 L0,10 Q3,5 0,0Z" fill={t === 'slate' ? '#7f8ca0' : TONE[t]} />
              </marker>
            </g>
          ))}
        </defs>

        <rect x={view.x} y={view.y} width={view.w} height={view.h} fill={`url(#${uid}-dots)`} />

        {groupRects.map(({ group: g, x, y, w, h }) => (
          <g key={g.id}>
            <rect
              x={x}
              y={y}
              width={w}
              height={h}
              rx="16"
              fill={TONE[g.tone]}
              fillOpacity="0.05"
              stroke={TONE[g.tone]}
              strokeOpacity="0.32"
              strokeDasharray="6 5"
            />
            <text x={x + 16} y={y + 22} fill={TONE[g.tone]} fillOpacity="0.85" fontSize="11" fontWeight="600" letterSpacing="0.08em">
              {g.label.toUpperCase()}
            </text>
          </g>
        ))}

        {routes.map(({ i, edge, route }) => {
          const tone = edge.tone ?? 'slate';
          const on = connected(edge);
          return (
            <g key={i} opacity={on ? 1 : 0.28} style={{ transition: 'opacity .15s' }}>
              <path
                d={route.d}
                fill="none"
                stroke={edge.tone ? TONE[edge.tone] : hover && on ? '#9aa8bb' : '#5d6a7e'}
                strokeOpacity={edge.tone ? 0.75 : 1}
                strokeWidth={hover && on ? 2.1 : 1.7}
                strokeLinecap="round"
                strokeDasharray={edge.style === 'dashed' ? '5 5' : undefined}
                markerEnd={`url(#${uid}-a-${tone})`}
              />
              {animate && (
                <circle r="2.8" fill={edge.tone ? TONE[edge.tone] : TONE.gold} opacity="0.9">
                  <animateMotion dur={`${2 + (i % 5) * 0.3}s`} repeatCount="indefinite" path={route.d} />
                </circle>
              )}
              {edge.label && <EdgeLabel at={route.mid} text={edge.label} />}
            </g>
          );
        })}

        {diagram.nodes.map((n) => {
          const b = boxes.get(n.id);
          const s = sized.get(n.id);
          if (!b || !s) return null;
          const shape = shapeOf(n.shape);
          const c = TONE[n.tone];
          const d = shape.path(b.w, b.h);
          const dim = hover && hover !== n.id && !routes.some((r) => connected(r.edge) && (r.edge.from === n.id || r.edge.to === n.id));
          const Icon = s.icon && n.icon ? DIAGRAM_ICONS[n.icon as keyof typeof DIAGRAM_ICONS] : undefined;
          const lx = (shape.labelX?.(b.w) ?? 0) + (s.icon ? 15 : 0);
          const ly = shape.labelY?.(b.h) ?? 0;
          const isNote = n.shape === 'note';
          return (
            <g
              key={n.id}
              transform={`translate(${b.x},${b.y})${shape.rotate ? ` rotate(${shape.rotate})` : ''}`}
              opacity={dim ? 0.4 : 1}
              style={{ cursor: drag?.id === n.id ? 'grabbing' : 'grab', transition: 'opacity .15s' }}
              onPointerDown={(e) => startDrag(e, n.id)}
              onPointerEnter={() => !drag && setHover(n.id)}
              onPointerLeave={() => !drag && setHover((h) => (h === n.id ? null : h))}
              data-node-id={n.id}
              data-node-label={n.label}
            >
              <title>{n.sub ? `${n.label}\n${n.sub}` : n.label}</title>
              {shape.behind && (
                <path d={shape.behind(b.w, b.h)} fill="#1e242d" stroke={c} strokeOpacity="0.35" strokeWidth="1.1" />
              )}
              <path d={d} fill={isNote ? '#3a3322' : '#1e242d'} fillOpacity={isNote ? 1 : 0.7} filter={`url(#${uid}-shadow)`} />
              <path
                d={d}
                fill={isNote ? 'none' : `url(#${uid}-g-${n.tone})`}
                stroke={c}
                strokeOpacity={hover === n.id || drag?.id === n.id ? 0.95 : 0.55}
                strokeWidth={hover === n.id ? 1.6 : 1.2}
                strokeLinejoin="round"
              />
              {shape.detail && <path d={shape.detail(b.w, b.h)} fill="none" stroke={c} strokeOpacity="0.55" strokeWidth="1.2" />}
              {Icon && (
                <g transform={`translate(${-b.w / 2 + 25 + (shape.labelX?.(b.w) ?? 0)},${ly})`}>
                  <circle r="13" fill={c} fillOpacity="0.16" stroke={c} strokeOpacity="0.45" />
                  <Icon x={-7} y={-7} width={14} height={14} color={c} strokeWidth={2.2} />
                </g>
              )}
              <text
                x={lx}
                y={ly - (s.sub ? 8 : 0)}
                textAnchor="middle"
                dominantBaseline="central"
                fill={isNote ? '#f1dfb0' : '#e8edf4'}
                fontSize="13.5"
                fontWeight={isNote ? 500 : 600}
                fontStyle={isNote ? 'italic' : undefined}
                style={{ pointerEvents: 'none' }}
              >
                {s.label}
              </text>
              {s.sub && (
                <text
                  x={lx}
                  y={ly + 10}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill={isNote ? '#c9b98c' : '#8f9db1'}
                  fontSize="11"
                  style={{ pointerEvents: 'none' }}
                >
                  {s.sub}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      <div data-export-skip className="absolute right-2 top-2 flex items-center gap-1 opacity-0 transition-opacity group-hover/diagram:opacity-100">
        {parsed.warnings.length > 0 && (
          <span
            className="flex h-6 items-center gap-1 rounded-md border border-subtle bg-s2/90 px-1.5 text-[11px] text-[var(--yellow,#d4a017)]"
            title={parsed.warnings.join('\n')}
          >
            <TriangleAlert size={12} /> {parsed.warnings.length}
          </span>
        )}
        {handPlaced && (
          <button
            className="flex h-6 items-center gap-1 rounded-md border border-subtle bg-s2/90 px-2 text-[11px] text-fg-2 hover:bg-s4 hover:text-fg"
            onClick={resetLayout}
            onPointerDown={(e) => e.stopPropagation()}
            title="Forget hand-placed positions and lay out automatically"
          >
            <RotateCcw size={11} /> Reset layout
          </button>
        )}
      </div>
    </div>
  );
}

function EdgeLabel({ at, text }: { at: Pt; text: string }) {
  const w = text.length * 6.6 + 18;
  return (
    <g transform={`translate(${at.x},${at.y})`} style={{ pointerEvents: 'none' }}>
      <rect x={-w / 2} y={-10} width={w} height={20} rx={10} fill="#232a35" stroke="#323b48" />
      <text textAnchor="middle" dominantBaseline="central" fill="#9fb0c4" fontSize="11" fontWeight="500">
        {text}
      </text>
    </g>
  );
}
