import type { Frame, ItemColor, ItemPatch, ShapeItem, ShapeType } from '../../../shared/types';
import type { ShapeName } from '../../../shared/diagram';
import { shapeOf } from '../../diagram/shapes';
import type { Edge } from '../../lib/frames';
import { DoneBadge, ItemTextEditor, ResizeHandle } from './ItemTextEditor';

/** Shape accents: the stroke colour, and (translucent) the fill. Same names as stickies, readable on the dark board. */
export const SHAPE_FILL: Record<ItemColor, string> = {
  yellow: '#e0c050',
  pink: '#e07a9a',
  green: '#5cc080',
  blue: '#5a9cf0',
  purple: '#a07ae8',
};
const SHAPE_INK = '#eef1f6';
const FILL_ALPHA = '2e'; // hex alpha, about 18%
const STROKE = 2;

/** Which diagram outline draws each shape type (the circle path is elliptical when w ≠ h). */
const OUTLINE: Record<ShapeType, ShapeName> = { rect: 'card', ellipse: 'circle', diamond: 'diamond' };
/** Share of the box, per side, kept clear of text so it stays inside the outline. */
const TEXT_INSET: Record<ShapeType, string> = { rect: '8px', ellipse: '14%', diamond: '24%' };

interface Props {
  item: ShapeItem;
  frame: Frame;
  z: number;
  selected: boolean;
  editing: boolean;
  onPointerDown(e: React.PointerEvent, id: string): void;
  onResizePointerDown(e: React.PointerEvent, id: string, edge: Edge): void;
  onChange(id: string, patch: ItemPatch): void;
  onEditingChange(id: string | null): void;
}

/** A rectangle, ellipse or diamond with centred text; double-click to type in it. */
export function ShapeView({ item, frame, z, selected, editing, onPointerDown, onResizePointerDown, onChange, onEditingChange }: Props) {
  const color = SHAPE_FILL[item.color] ?? SHAPE_FILL.blue;
  const w = Math.max(1, frame.w - STROKE);
  const h = Math.max(1, frame.h - STROKE);
  const inset = TEXT_INSET[item.shape] ?? TEXT_INSET.rect;
  const textClass = 'max-h-full w-full whitespace-pre-wrap break-words text-center text-[15px] leading-snug';
  return (
    <div
      data-item-id={item.id}
      className={`pointer-events-auto absolute ${selected ? 'outline-2 outline-offset-2 outline-accent' : ''}`}
      style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h, zIndex: z }}
      onPointerDown={(e) => onPointerDown(e, item.id)}
      onDoubleClick={() => onEditingChange(item.id)}
    >
      <div className={`h-full w-full ${item.done ? 'opacity-45' : ''}`}>
        <svg width={frame.w} height={frame.h} className="absolute inset-0 overflow-visible" aria-hidden>
          <g transform={`translate(${frame.w / 2} ${frame.h / 2})`}>
            <path d={shapeOf(OUTLINE[item.shape] ?? 'card').path(w, h)} fill={`${color}${FILL_ALPHA}`} stroke={color} strokeWidth={STROKE} strokeLinejoin="round" />
          </g>
        </svg>
        <div className="absolute inset-0 flex items-center justify-center overflow-hidden" style={{ padding: `8px ${inset}`, color: SHAPE_INK }}>
          {editing ? (
            <ItemTextEditor
              id={item.id}
              text={item.text}
              onSave={(id, text) => onChange(id, { text })}
              onEnd={() => onEditingChange(null)}
              className={`${textClass} overflow-y-auto`}
            />
          ) : (
            <div className={`${textClass} select-none overflow-hidden`}>{item.text}</div>
          )}
        </div>
      </div>
      {item.done && <DoneBadge id={item.id} resolution={item.resolution} onReopen={(id) => onChange(id, { done: false })} />}
      {selected && !editing && <ResizeHandle id={item.id} onPointerDown={onResizePointerDown} />}
    </div>
  );
}
