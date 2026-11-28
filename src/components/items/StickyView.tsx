import { useLayoutEffect, useRef } from 'react';
import type { Frame, ItemColor, ItemPatch, StickyItem } from '../../../shared/types';
import type { Edge } from '../../lib/frames';
import { DoneBadge, ItemTextEditor, ResizeHandle } from './ItemTextEditor';

/** Muted sticky fills that sit well on the dark board; text on them is STICKY_INK. */
export const STICKY_FILL: Record<ItemColor, string> = {
  yellow: '#e8d48b',
  pink: '#e6aebd',
  green: '#a8d4a2',
  blue: '#a3c4e4',
  purple: '#c4b2e3',
};
export const STICKY_INK = '#1d222a';

const FONT_STEPS = [18, 15, 13];

/** Steps the font down until the text fits, stopping at the smallest step. */
function fitText(el: HTMLElement) {
  for (const px of FONT_STEPS) {
    el.style.fontSize = `${px}px`;
    if (el.scrollHeight <= el.clientHeight + 1) return;
  }
}

interface Props {
  item: StickyItem;
  frame: Frame;
  z: number;
  selected: boolean;
  editing: boolean;
  onPointerDown(e: React.PointerEvent, id: string): void;
  onResizePointerDown(e: React.PointerEvent, id: string, edge: Edge): void;
  onChange(id: string, patch: ItemPatch): void;
  /** Start (id) or stop (null) editing text. */
  onEditingChange(id: string | null): void;
}

/** A coloured note with plain text; double-click to type in it. */
export function StickyView({ item, frame, z, selected, editing, onPointerDown, onResizePointerDown, onChange, onEditingChange }: Props) {
  const textRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (textRef.current) fitText(textRef.current);
  }, [item.text, frame.w, frame.h, editing]);

  const done = !!item.done;
  return (
    <div
      data-item-id={item.id}
      className={`pointer-events-auto absolute rounded-[3px] ${selected ? 'outline-2 outline-offset-2 outline-accent' : ''}`}
      style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h, zIndex: z }}
      onPointerDown={(e) => onPointerDown(e, item.id)}
      onDoubleClick={() => onEditingChange(item.id)}
    >
      <div
        className={`h-full w-full overflow-hidden rounded-[3px] shadow-[0_6px_18px_rgba(0,0,0,0.35)] ${done ? 'opacity-45' : ''}`}
        style={{ background: STICKY_FILL[item.color] ?? STICKY_FILL.yellow, color: STICKY_INK }}
      >
        {editing ? (
          <ItemTextEditor
            id={item.id}
            text={item.text}
            onSave={(id, text) => onChange(id, { text })}
            onEnd={() => onEditingChange(null)}
            fit={fitText}
            className="h-full w-full overflow-y-auto whitespace-pre-wrap break-words p-3 leading-snug"
          />
        ) : (
          <div ref={textRef} className="h-full w-full select-none overflow-hidden whitespace-pre-wrap break-words p-3 leading-snug">
            {item.text}
          </div>
        )}
      </div>
      {done && <DoneBadge id={item.id} resolution={item.resolution} onReopen={(id) => onChange(id, { done: false })} />}
      {selected && !editing && <ResizeHandle id={item.id} onPointerDown={onResizePointerDown} />}
    </div>
  );
}
