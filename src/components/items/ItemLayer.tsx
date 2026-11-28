import type { BoardItem, Frame, ItemPatch } from '../../../shared/types';
import { isFramed } from '../../../shared/items';
import type { Edge } from '../../lib/frames';
import { useCanvasZoom } from '../BoardCanvas';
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
  /** The sticky or shape whose text is being edited, if any. */
  editingId: string | null;
  onEditingChange(id: string | null): void;
}

/**
 * Stickies and shapes, in world coordinates, sharing the cards' z-order, plus
 * the format bar over a single selected one. Arrows aren't drawn here yet.
 */
export function ItemLayer({ items, frames, selection, z, onPointerDown, onResizePointerDown, onChange, editingId, onEditingChange }: Props) {
  const zoom = useCanvasZoom();
  const framed = items.filter(isFramed);
  const barItem = selection.length === 1 ? framed.find((i) => i.id === selection[0]) : undefined;
  const barFrame = barItem && (frames[barItem.id] ?? barItem);
  return (
    <>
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
