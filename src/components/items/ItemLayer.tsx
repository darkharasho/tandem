import type { ArrowEnd, ArrowItem, BoardItem, Frame, ItemPatch } from '../../../shared/types';
import { isFramed } from '../../../shared/items';
import type { Edge } from '../../lib/frames';
import { useCanvasZoom } from '../BoardCanvas';
import { ArrowLayer, type ArrowEndName } from './ArrowLayer';
import { ItemFormatBar } from './ItemFormatBar';
import { ShapeView } from './ShapeView';
import { StickyView } from './StickyView';

/** Above every card and item (z-order slots are 1..n). */
const FORMAT_BAR_Z = 100000;

interface Props {
  items: BoardItem[];
  /** Live frames during a drag or resize, by id; they win over the stored ones. */
  frames: Record<string, Frame>;
  selection: string[];
  z: (id: string) => number;
  onPointerDown(e: React.PointerEvent, id: string): void;
  onResizePointerDown(e: React.PointerEvent, id: string, edge: Edge): void;
  onChange(id: string, patch: ItemPatch): void;
  /** The sticky, shape or arrow label being edited, if any. */
  editingId: string | null;
  onEditingChange(id: string | null): void;
  /** Frames of cards and framed items by id, live ones included (arrow ends attach to them). */
  lookup: (id: string) => Frame | undefined;
  /** A new arrow being drawn with the Arrow tool. */
  arrowDraft: { from: ArrowEnd; to: ArrowEnd } | null;
  /** One end of an arrow being dragged by its handle. */
  arrowEndDrag: { id: string; end: ArrowEndName; value: ArrowEnd } | null;
  onArrowPointerDown(e: React.PointerEvent, id: string): void;
  onArrowEndPointerDown(e: React.PointerEvent, id: string, end: ArrowEndName): void;
}

/**
 * Stickies and shapes, in world coordinates, sharing the cards' z-order, plus
 * the format bar over a single selected one. Arrows sit beneath them all.
 */
export function ItemLayer(p: Props) {
  const { items, frames, selection, z, onPointerDown, onResizePointerDown, onChange, editingId, onEditingChange } = p;
  const zoom = useCanvasZoom();
  const framed = items.filter(isFramed);
  const arrows = items.filter((i): i is ArrowItem => i.type === 'arrow');
  const barItem = selection.length === 1 ? framed.find((i) => i.id === selection[0]) : undefined;
  const barFrame = barItem && (frames[barItem.id] ?? barItem);
  return (
    <>
      <ArrowLayer
        arrows={arrows}
        lookup={p.lookup}
        selection={selection}
        draft={p.arrowDraft}
        endDrag={p.arrowEndDrag}
        editingId={editingId}
        onSelect={p.onArrowPointerDown}
        onEndPointerDown={p.onArrowEndPointerDown}
        onEditingChange={onEditingChange}
        onChange={onChange}
      />
      {framed.map((i) => {
        const props = {
          frame: frames[i.id] ?? i,
          z: z(i.id),
          selected: selection.includes(i.id),
          editing: editingId === i.id,
          onPointerDown,
          onResizePointerDown,
          onChange,
          onEditingChange,
        };
        return i.type === 'sticky' ? <StickyView key={i.id} item={i} {...props} /> : <ShapeView key={i.id} item={i} {...props} />;
      })}
      {barItem && barFrame && (
        // World-anchored just above the item, counter-scaled so it reads the same at any zoom.
        <div
          className="pointer-events-auto absolute"
          style={{ left: barFrame.x, top: barFrame.y, zIndex: FORMAT_BAR_Z, transform: `scale(${1 / zoom})`, transformOrigin: '0 0' }}
        >
          <div className="absolute bottom-2 left-0 w-max">
            <ItemFormatBar item={barItem} onChange={onChange} />
          </div>
        </div>
      )}
    </>
  );
}
