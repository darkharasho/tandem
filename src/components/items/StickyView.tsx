import { useEffect, useLayoutEffect, useRef } from 'react';
import { Check } from 'lucide-react';
import type { Frame, ItemColor, ItemPatch, StickyItem } from '../../../shared/types';
import type { Edge } from '../../lib/frames';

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
const SAVE_MS = 500;
/** The store's limit on item text; longer text is cut rather than rejected. */
const MAX_TEXT = 2000;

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
          <StickyEditor item={item} onChange={onChange} onEnd={() => onEditingChange(null)} />
        ) : (
          <div ref={textRef} className="h-full w-full select-none overflow-hidden whitespace-pre-wrap break-words p-3 leading-snug">
            {item.text}
          </div>
        )}
      </div>
      {done && (
        <button
          className="absolute -right-2 -top-2 flex h-5 w-5 items-center justify-center rounded-full border border-s1 bg-ok text-s0 shadow"
          title={`${item.resolution ? `Done: ${item.resolution}. ` : 'Done. '}Click to reopen`}
          aria-label="Reopen"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={() => onChange(item.id, { done: false })}
        >
          <Check size={12} strokeWidth={3} />
        </button>
      )}
      {selected && !editing && (
        <div
          className="absolute -bottom-[5px] -right-[5px] h-3 w-3 cursor-nwse-resize rounded-sm border border-accent bg-s2"
          onPointerDown={(e) => onResizePointerDown(e, item.id, 'rb')}
        />
      )}
    </div>
  );
}

/**
 * The in-place text editor. It owns its text while mounted: the DOM is filled
 * once from the item and never rewritten from props, so store replies and
 * saves landing mid-typing can't move the caret or roll text back.
 */
function StickyEditor({ item, onChange, onEnd }: { item: StickyItem; onChange: Props['onChange']; onEnd: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const id = item.id;
  const latest = useRef(item.text);
  const sent = useRef(item.text);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const change = useRef(onChange);
  change.current = onChange;

  const save = () => {
    clearTimeout(timer.current);
    timer.current = undefined;
    if (latest.current === sent.current) return;
    sent.current = latest.current;
    change.current(id, { text: latest.current });
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.textContent = latest.current;
    fitText(el);
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  }, []);
  // Leaving edit mode without a blur (deselected, board switched): keep what was typed.
  useEffect(() => () => saveRef.current(), []);

  return (
    <div
      ref={ref}
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      spellCheck
      className="h-full w-full cursor-text overflow-y-auto whitespace-pre-wrap break-words p-3 leading-snug outline-none"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // Every key is text here: board shortcuts (Delete, S, R, Space…) must not see it.
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onKeyUp={(e) => e.stopPropagation()}
      onPaste={(e) => {
        e.preventDefault();
        document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
      }}
      onInput={(e) => {
        latest.current = e.currentTarget.innerText.slice(0, MAX_TEXT);
        fitText(e.currentTarget);
        clearTimeout(timer.current);
        timer.current = setTimeout(save, SAVE_MS);
      }}
      onBlur={() => {
        save();
        onEnd();
      }}
    />
  );
}
