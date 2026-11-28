import type { ReactNode } from 'react';
import { Circle, Diamond, Square } from 'lucide-react';
import type { ItemPatch, ShapeItem, ShapeType, StickyItem } from '../../../shared/types';
import { ITEM_COLORS, SHAPE_TYPES } from '../../../shared/types';
import { SHAPE_FILL } from './ShapeView';
import { STICKY_FILL } from './StickyView';

const SHAPE_ICON: Record<ShapeType, ReactNode> = {
  rect: <Square size={13} />,
  ellipse: <Circle size={13} />,
  diamond: <Diamond size={13} />,
};
const SHAPE_LABEL: Record<ShapeType, string> = { rect: 'Rectangle', ellipse: 'Ellipse', diamond: 'Diamond' };

interface Props {
  item: StickyItem | ShapeItem;
  onChange(id: string, patch: ItemPatch): void;
}

/**
 * Colour swatches (and, for shapes, the shape type) for one selected item.
 * Presses don't reach the item or canvas, and don't take focus from a sticky being edited.
 */
export function ItemFormatBar({ item, onChange }: Props) {
  const keep = (e: React.PointerEvent | React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
  };
  return (
    <div
      className="flex items-center gap-1 rounded-lg border border-subtle bg-s2/95 px-1.5 py-1 shadow-lg backdrop-blur"
      onPointerDown={keep}
      onMouseDown={keep}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {ITEM_COLORS.map((c) => (
        <button
          key={c}
          className={`h-5 w-5 rounded-full border ${item.color === c ? 'border-fg ring-2 ring-accent/60' : 'border-black/20 hover:scale-110'}`}
          style={{ background: (item.type === 'shape' ? SHAPE_FILL : STICKY_FILL)[c] }}
          title={c[0].toUpperCase() + c.slice(1)}
          aria-label={`Colour ${c}`}
          aria-pressed={item.color === c}
          onClick={() => item.color !== c && onChange(item.id, { color: c })}
        />
      ))}
      {item.type === 'shape' && (
        <>
          <div className="mx-0.5 h-4 w-px bg-subtle" />
          {SHAPE_TYPES.map((s) => (
            <button
              key={s}
              className={`flex h-6 w-6 items-center justify-center rounded-md border ${
                item.shape === s ? 'border-accent bg-accent-dim text-fg' : 'border-transparent text-fg-2 hover:bg-s4 hover:text-fg'
              }`}
              title={SHAPE_LABEL[s]}
              aria-label={SHAPE_LABEL[s]}
              aria-pressed={item.shape === s}
              onClick={() => item.shape !== s && onChange(item.id, { shape: s })}
            >
              {SHAPE_ICON[s]}
            </button>
          ))}
        </>
      )}
    </div>
  );
}
