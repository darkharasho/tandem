import type { BoardItem, Frame, ItemPatch, ShapeItem, StickyItem } from '../../../shared/types';
import { isFramed } from '../../../shared/items';
import type { Edge } from '../../lib/frames';
import { useCanvasZoom } from '../BoardCanvas';
import { ItemFormatBar } from './ItemFormatBar';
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
  /** The sticky whose text is being edited, if any. */
  editingId: string | null;
  onEditingChange(id: string | null): void;
}

/**
 * Stickies and shapes, in world coordinates, sharing the cards' z-order, plus
 * the format bar over a single selected one. Shapes are still placeholder
 * boxes; arrows aren't drawn here yet.
 */
export function ItemLayer({ items, frames, selection, z, onPointerDown, onResizePointerDown, onChange, editingId, onEditingChange }: Props) {
  const zoom = useCanvasZoom();
  const framed = items.filter(isFramed);
  const barItem = selection.length === 1 ? framed.find((i) => i.id === selection[0]) : undefined;
  const barFrame = barItem && (frames[barItem.id] ?? barItem);
  return (
    <>
      {framed.map((i) =>
        i.type === 'sticky' ? (
          <StickyView
            key={i.id}
            item={i}
            frame={frames[i.id] ?? i}
            z={z(i.id)}
            selected={selection.includes(i.id)}
            editing={editingId === i.id}
            onPointerDown={onPointerDown}
            onResizePointerDown={onResizePointerDown}
            onChange={onChange}
            onEditingChange={onEditingChange}
          />
        ) : (
          <PlaceholderItem
            key={i.id}
            item={i}
            frame={frames[i.id] ?? i}
            z={z(i.id)}
            selected={selection.includes(i.id)}
            onPointerDown={onPointerDown}
            onResizePointerDown={onResizePointerDown}
          />
        ),
      )}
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

function PlaceholderItem({
  item,
  frame,
  z,
  selected,
  onPointerDown,
  onResizePointerDown,
}: {
  item: StickyItem | ShapeItem;
  frame: Frame;
  z: number;
  selected: boolean;
  onPointerDown: Props['onPointerDown'];
  onResizePointerDown: Props['onResizePointerDown'];
}) {
  return (
    <div
      data-item-id={item.id}
      className={`pointer-events-auto absolute select-none overflow-hidden rounded-md border bg-s3 p-2 text-[12px] text-fg-2 ${
        selected ? 'border-accent ring-2 ring-accent/40' : 'border-subtle'
      } ${item.done ? 'opacity-45' : ''}`}
      style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h, zIndex: z }}
      onPointerDown={(e) => onPointerDown(e, item.id)}
    >
      <span className="text-fg-3">{item.type === 'sticky' ? 'sticky' : item.shape}</span>
      {item.text && <div className="mt-1 whitespace-pre-wrap break-words">{item.text}</div>}
      {selected && (
        <div
          className="absolute -bottom-[5px] -right-[5px] h-3 w-3 cursor-nwse-resize rounded-sm border border-accent bg-s2"
          onPointerDown={(e) => onResizePointerDown(e, item.id, 'rb')}
        />
      )}
    </div>
  );
}
