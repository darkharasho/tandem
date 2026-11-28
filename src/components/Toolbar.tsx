import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowUpRight, ChevronDown, Circle, Diamond, Hand, Maximize, Minus, MessageSquarePlus, MousePointer2, Plus, Square, StickyNote } from 'lucide-react';
import type { ShapeType } from '../../shared/types';
import { SHAPE_TYPES } from '../../shared/types';
import type { Sample } from '../lib/samples';
import { tools, useTool, type Tool } from '../lib/toolStore';
import { InsertMenu } from './InsertMenu';
import { useCanvasZoom, type CanvasControls } from './BoardCanvas';

interface Props {
  controls: RefObject<CanvasControls | null>;
  placingNote: boolean;
  onToggleNote: () => void;
  onInsert: (s: Sample) => void;
  disabledNote: boolean;
}

const SHAPE_ICON: Record<ShapeType, ReactNode> = {
  rect: <Square size={14} />,
  ellipse: <Circle size={14} />,
  diamond: <Diamond size={14} />,
};
const SHAPE_LABEL: Record<ShapeType, string> = { rect: 'Rectangle', ellipse: 'Ellipse', diamond: 'Diamond' };

const BTN = 'flex h-8 items-center justify-center gap-1.5 rounded-lg border text-[12.5px] disabled:opacity-40';
const idle = 'border-transparent text-fg-2 hover:bg-s4 hover:text-fg';
const active = 'border-accent bg-accent-dim text-fg';

function ToolButton({ tool, label, keyHint, children }: { tool: Tool; label: string; keyHint: string; children: ReactNode }) {
  const current = useTool((s) => s.tool);
  return (
    <button
      className={`${BTN} w-8 ${current === tool ? active : idle}`}
      onClick={() => tools.set(tool)}
      title={`${label} (${keyHint})`}
      aria-label={label}
      aria-pressed={current === tool}
    >
      {children}
    </button>
  );
}

const Sep = () => <div className="mx-0.5 h-5 w-px bg-subtle" />;

function ShapeButton() {
  const current = useTool((s) => s.tool);
  const shape = useTool((s) => s.shape);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    // Capture phase + stop: Esc closes only the popover, not the board's Esc chain.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative flex">
      <button
        className={`${BTN} w-8 rounded-r-none ${current === 'shape' ? active : idle}`}
        onClick={() => tools.set('shape')}
        title={`${SHAPE_LABEL[shape]} (R)`}
        aria-label="Shape"
        aria-pressed={current === 'shape'}
      >
        {SHAPE_ICON[shape]}
      </button>
      <button
        className={`${BTN} w-4 rounded-l-none ${current === 'shape' ? active : idle}`}
        onClick={() => setOpen((o) => !o)}
        title="Choose shape"
        aria-label="Choose shape"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <ChevronDown size={11} />
      </button>
      {open && (
        <div className="absolute bottom-full left-0 mb-1.5 w-36 rounded-xl border border-subtle bg-s3 p-1.5 shadow-2xl shadow-black/40" role="menu">
          {SHAPE_TYPES.map((t) => (
            <button
              key={t}
              role="menuitem"
              className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[12.5px] hover:bg-s4 hover:text-fg ${
                t === shape ? 'text-fg' : 'text-fg-2'
              }`}
              onClick={() => {
                tools.setShape(t);
                tools.set('shape');
                setOpen(false);
              }}
            >
              <span className="text-fg-3">{SHAPE_ICON[t]}</span>
              {SHAPE_LABEL[t]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ZoomGroup({ controls }: { controls: RefObject<CanvasControls | null> }) {
  const zoom = useCanvasZoom();
  const small = 'flex h-7 w-7 items-center justify-center rounded-md text-fg-2 hover:bg-s4 hover:text-fg';
  return (
    <div className="flex items-center gap-0.5">
      <button className={small} onClick={() => controls.current?.zoomBy(1 / 1.2)} title="Zoom out" aria-label="Zoom out">
        <Minus size={14} />
      </button>
      <button
        className="no-drag h-7 min-w-[48px] rounded-md px-1.5 font-mono text-[11px] text-fg-2 hover:bg-s4 hover:text-fg"
        onClick={() => controls.current?.resetZoom()}
        title="Reset zoom to 100%"
      >
        {Math.round(zoom * 100)}%
      </button>
      <button className={small} onClick={() => controls.current?.zoomBy(1.2)} title="Zoom in" aria-label="Zoom in">
        <Plus size={14} />
      </button>
      <button className={small} onClick={() => controls.current?.home()} title="Back to origin (Ctrl+0)" aria-label="Back to origin">
        <Maximize size={13} />
      </button>
    </div>
  );
}

/** FigJam-style bar at the bottom of the canvas: tools, note, insert, zoom. */
export function Toolbar({ controls, placingNote, onToggleNote, onInsert, disabledNote }: Props) {
  return (
    <div
      className="absolute bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-xl border border-subtle bg-s1/90 p-1 backdrop-blur"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <ToolButton tool="select" label="Select" keyHint="V">
        <MousePointer2 size={15} />
      </ToolButton>
      <ToolButton tool="hand" label="Hand" keyHint="H">
        <Hand size={15} />
      </ToolButton>
      <Sep />
      <ToolButton tool="sticky" label="Sticky" keyHint="S">
        <StickyNote size={15} />
      </ToolButton>
      <ShapeButton />
      <ToolButton tool="arrow" label="Arrow" keyHint="A">
        <ArrowUpRight size={15} />
      </ToolButton>
      <Sep />
      <button
        className={`${BTN} px-2.5 ${placingNote ? active : idle}`}
        onClick={onToggleNote}
        disabled={disabledNote}
        title="Pin a note to a card (N)"
        aria-pressed={placingNote}
      >
        <MessageSquarePlus size={14} className="text-accent" />
        Note
      </button>
      <InsertMenu onInsert={onInsert} />
      <Sep />
      <ZoomGroup controls={controls} />
    </div>
  );
}
