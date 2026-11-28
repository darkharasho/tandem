import type { BoardItem, Frame, ItemPatch, ShapeItem, StickyItem } from '../../../shared/types';
import { isFramed } from '../../../shared/items';
import type { Edge } from '../../lib/frames';

interface Props {
  items: BoardItem[];
  /** Live frames during a drag or resize, by id; they win over the stored ones. */
  frames: Record<string, Frame>;
  selection: string[];
  z: (id: string) => number;
  onPointerDown(e: React.PointerEvent, id: string): void;
  onResizePointerDown(e: React.PointerEvent, id: string, edge: Edge): void;
  onChange(id: string, patch: ItemPatch): void;
}

/**
 * Stickies and shapes, in world coordinates, sharing the cards' z-order.
 * For now each is a plain placeholder box; the real sticky and shape views
 * replace it. Arrows aren't drawn here yet.
 */
export function ItemLayer({ items, frames, selection, z, onPointerDown, onResizePointerDown }: Props) {
  return (
    <>
      {items.filter(isFramed).map((i) => (
        <PlaceholderItem
          key={i.id}
          item={i}
          frame={frames[i.id] ?? i}
          z={z(i.id)}
          selected={selection.includes(i.id)}
          onPointerDown={onPointerDown}
          onResizePointerDown={onResizePointerDown}
        />
      ))}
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
      className={`absolute select-none overflow-hidden rounded-md border bg-s3 p-2 text-[12px] text-fg-2 ${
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
