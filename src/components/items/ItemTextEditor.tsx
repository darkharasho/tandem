import { useEffect, useLayoutEffect, useRef } from 'react';
import { Check } from 'lucide-react';
import { cleanEditorText, MAX_ITEM_TEXT } from '../../../shared/items';
import type { Edge } from '../../lib/frames';

const SAVE_MS = 500;
/** Ctrl/⌘ chords that edit text and so stay in the editor; every other chord is an app shortcut. */
const EDITOR_CHORDS = new Set(['a', 'c', 'v', 'x', 'z']);

interface Props {
  id: string;
  text: string;
  /** Saves the text (debounced, on blur and on unmount). */
  onSave(id: string, text: string): void;
  /** Editing ended (blur or Esc). */
  onEnd(): void;
  className: string;
  /** Called after the DOM is filled and after each input, e.g. to fit the font. */
  fit?(el: HTMLElement): void;
}

/**
 * The in-place text editor for stickies and shapes. It owns its text while
 * mounted: the DOM is filled once from the item and never rewritten from
 * props, so store replies and saves landing mid-typing can't move the caret
 * or roll text back.
 */
export function ItemTextEditor({ id, text, onSave, onEnd, className, fit }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(text);
  const sent = useRef(text);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saveCb = useRef(onSave);
  saveCb.current = onSave;
  const fitCb = useRef(fit);
  fitCb.current = fit;

  const save = () => {
    clearTimeout(timer.current);
    timer.current = undefined;
    if (latest.current === sent.current) return;
    sent.current = latest.current;
    saveCb.current(id, latest.current);
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.textContent = latest.current;
    fitCb.current?.(el);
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
      className={`cursor-text outline-none ${className}`}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // Keys are text here: board shortcuts (Delete, S, R, Space…) must not see them.
        // App chords (Ctrl+\ …) pass through, except the ones that edit text.
        if (!((e.ctrlKey || e.metaKey) && !EDITOR_CHORDS.has(e.key.toLowerCase()))) e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onKeyUp={(e) => {
        if (!((e.ctrlKey || e.metaKey) && !EDITOR_CHORDS.has(e.key.toLowerCase()))) e.stopPropagation();
      }}
      onPaste={(e) => {
        e.preventDefault();
        document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
      }}
      onInput={(e) => {
        latest.current = cleanEditorText(e.currentTarget.innerText).slice(0, MAX_ITEM_TEXT);
        fitCb.current?.(e.currentTarget);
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

/** The green tick on a finished item; click reopens it. */
export function DoneBadge({ id, resolution, onReopen }: { id: string; resolution?: string; onReopen(id: string): void }) {
  return (
    <button
      className="absolute -right-2 -top-2 flex h-5 w-5 items-center justify-center rounded-full border border-s1 bg-ok text-s0 shadow"
      title={`${resolution ? `Done: ${resolution}. ` : 'Done. '}Click to reopen`}
      aria-label="Reopen"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={() => onReopen(id)}
    >
      <Check size={12} strokeWidth={3} />
    </button>
  );
}

/** The bottom-right resize handle of a selected item. */
export function ResizeHandle({ id, onPointerDown }: { id: string; onPointerDown(e: React.PointerEvent, id: string, edge: Edge): void }) {
  return (
    <div
      className="absolute -bottom-[5px] -right-[5px] h-3 w-3 cursor-nwse-resize rounded-sm border border-accent bg-s2"
      onPointerDown={(e) => onPointerDown(e, id, 'rb')}
    />
  );
}
