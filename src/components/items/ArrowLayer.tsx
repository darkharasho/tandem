import { useId } from 'react';
import type { ArrowEnd, ArrowItem, Frame, ItemPatch } from '../../../shared/types';
import { arrowPoints, resolveEnd } from '../../../shared/items';
import { useCanvasZoom } from '../BoardCanvas';
import { ItemTextEditor } from './ItemTextEditor';

const STROKE = '#98a4b5';
const ACCENT = 'var(--accent)';
const WIDTH = 2;
/** Hit path width and end handle size, in screen px. */
const HIT_PX = 12;
const HANDLE_PX = 10;
/** Over every card and item, like the format bar. */
const TOP_Z = 100000;
/** Room around the arrows' bounds for arrowheads and the hit path. */
const PAD = 40;

export type ArrowEndName = 'from' | 'to';

interface Pt {
  x: number;
  y: number;
}

interface Props {
  arrows: ArrowItem[];
  /** Frames of cards and framed items by id (live ones during drags). */
  lookup: (id: string) => Frame | undefined;
  selection: string[];
  /** A new arrow being drawn with the Arrow tool. */
  draft?: { from: ArrowEnd; to: ArrowEnd } | null;
  /** One end of an existing arrow being dragged by its handle. */
  endDrag?: { id: string; end: ArrowEndName; value: ArrowEnd } | null;
  editingId: string | null;
  onSelect(e: React.PointerEvent, id: string): void;
  onEndPointerDown(e: React.PointerEvent, id: string, end: ArrowEndName): void;
  onEditingChange(id: string | null): void;
  onChange(id: string, patch: ItemPatch): void;
}

/**
 * Arrows, in one SVG in world coordinates beneath cards and items (z 0). Each
 * end attached to a box snaps to the side midpoint facing the other end, so
 * arrows follow their boxes as they move. Arrows with a missing end are skipped.
 */
export function ArrowLayer({ arrows, lookup, selection, draft, endDrag, editingId, onSelect, onEndPointerDown, onEditingChange, onChange }: Props) {
  const zoom = useCanvasZoom();
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const points = (from: ArrowEnd, to: ArrowEnd) => {
    const f = resolveEnd(from, lookup);
    const t = resolveEnd(to, lookup);
    return f.missing || t.missing ? null : arrowPoints(f, t);
  };

  const shown = arrows.flatMap((arrow) => {
    const from = endDrag?.id === arrow.id && endDrag.end === 'from' ? endDrag.value : arrow.from;
    const to = endDrag?.id === arrow.id && endDrag.end === 'to' ? endDrag.value : arrow.to;
    const p = points(from, to);
    return p ? [{ arrow, ...p, selected: selection.includes(arrow.id) }] : [];
  });
  const preview = draft ? points(draft.from, draft.to) : null;

  const all: Pt[] = shown.flatMap((s) => [s.a, s.b]);
  if (preview) all.push(preview.a, preview.b);
  if (all.length === 0) return null;
  const minX = Math.min(...all.map((p) => p.x)) - PAD;
  const minY = Math.min(...all.map((p) => p.y)) - PAD;
  const maxX = Math.max(...all.map((p) => p.x)) + PAD;
  const maxY = Math.max(...all.map((p) => p.y)) + PAD;

  const single = selection.length === 1 ? shown.find((s) => s.arrow.id === selection[0]) : undefined;
  const handle = HANDLE_PX / zoom;
  const marker = (on: boolean) => `url(#${uid}-${on ? 'on' : 'off'})`;

  return (
    <>
      {/* Sized to the arrows so presses on the transparent hit paths register. */}
      <svg
        className="pointer-events-none absolute overflow-visible"
        style={{ left: minX, top: minY, width: maxX - minX, height: maxY - minY, zIndex: 0 }}
        aria-hidden
      >
        <defs>
          {(['off', 'on'] as const).map((k) => (
            <marker key={k} id={`${uid}-${k}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" fill={k === 'on' ? ACCENT : STROKE} />
            </marker>
          ))}
        </defs>
        <g transform={`translate(${-minX} ${-minY})`}>
          {shown.map(({ arrow, a, b, selected }) => (
            <g key={arrow.id} data-item-id={arrow.id} className={arrow.done ? 'opacity-45' : ''}>
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={selected ? ACCENT : STROKE} strokeWidth={WIDTH} strokeLinecap="round" markerEnd={marker(selected)} />
              <line
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke="transparent"
                strokeWidth={HIT_PX / zoom}
                strokeLinecap="round"
                className="cursor-pointer"
                style={{ pointerEvents: 'stroke' }}
                onPointerDown={(e) => onSelect(e, arrow.id)}
                onDoubleClick={() => onEditingChange(arrow.id)}
              />
            </g>
          ))}
          {preview && (
            <line
              x1={preview.a.x}
              y1={preview.a.y}
              x2={preview.b.x}
              y2={preview.b.y}
              stroke={ACCENT}
              strokeWidth={WIDTH}
              strokeDasharray="6 4"
              strokeLinecap="round"
              markerEnd={marker(true)}
            />
          )}
        </g>
      </svg>
      {shown.map(({ arrow, a, b }) => {
        const editing = editingId === arrow.id;
        if (!editing && !arrow.text) return null;
        return (
          <div
            key={arrow.id}
            className="pointer-events-auto absolute w-max max-w-[240px]"
            style={{ left: (a.x + b.x) / 2, top: (a.y + b.y) / 2, zIndex: editing ? TOP_Z : 0, transform: 'translate(-50%, -50%)' }}
            onPointerDown={(e) => onSelect(e, arrow.id)}
            onDoubleClick={() => onEditingChange(arrow.id)}
          >
            {editing ? (
              <ItemTextEditor
                id={arrow.id}
                text={arrow.text ?? ''}
                onSave={(id, text) => onChange(id, { text })}
                onEnd={() => onEditingChange(null)}
                className="block min-w-[48px] max-w-[240px] whitespace-pre-wrap break-words rounded border border-accent bg-s1 px-1.5 py-0.5 text-center text-[12px] leading-snug text-fg"
              />
            ) : (
              <div className="max-w-[240px] cursor-pointer select-none whitespace-pre-wrap break-words rounded bg-s1 px-1.5 py-0.5 text-center text-[12px] leading-snug text-fg-2">
                {arrow.text}
              </div>
            )}
          </div>
        );
      })}
      {single &&
        editingId !== single.arrow.id &&
        (['from', 'to'] as const).map((end) => {
          const p = end === 'from' ? single.a : single.b;
          return (
            <div
              key={end}
              title="Drag to reattach"
              className="pointer-events-auto absolute cursor-crosshair rounded-full border-accent bg-s2"
              style={{ left: p.x - handle / 2, top: p.y - handle / 2, width: handle, height: handle, borderWidth: 2 / zoom, zIndex: TOP_Z }}
              onPointerDown={(e) => onEndPointerDown(e, single.arrow.id, end)}
            />
          );
        })}
    </>
  );
}
