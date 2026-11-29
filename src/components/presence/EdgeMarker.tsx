import { useEffect, useState, type RefObject } from 'react';
import { AI_COLOR, edgeMarker } from '../../lib/presence';
import type { CanvasControls } from '../BoardCanvas';

interface Props {
  controls: RefObject<CanvasControls | null>;
  point: { x: number; y: number };
  label: string | null;
  onJump(): void;
}

const INSET = 28;
const POLL_MS = 150;
/** Height of the board's bottom toolbar, which the marker must not cover. */
const TOOLBAR_H = 64;

/** Sits on the view's edge pointing at the AI's cursor while it's off screen; click to go there. */
export function EdgeMarker({ controls, point, label, onJump }: Props) {
  // The canvas owns the viewport and doesn't re-render us on pan, so poll it.
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), POLL_MS);
    return () => clearInterval(t);
  }, []);
  const c = controls.current;
  if (!c) return null;
  const view = c.visibleWorld();
  const size = c.size();
  if (!view.w || !size.w) return null;
  const k = size.w / view.w;
  // Keep clear of the bottom toolbar.
  const at = edgeMarker({ x: 0, y: 0, w: size.w, h: size.h - TOOLBAR_H }, { x: (point.x - view.x) * k, y: (point.y - view.y) * k }, INSET);
  if (!at) return null;
  return (
    <button
      className="absolute z-30 flex items-center gap-1.5 rounded-full py-1 pl-1.5 pr-2.5 text-[11.5px] font-medium text-[#14171c] shadow-lg shadow-black/40 hover:brightness-110"
      style={{ left: at.x, top: at.y, transform: 'translate(-50%, -50%)', background: AI_COLOR }}
      onClick={onJump}
      title="Go to where Tandem is working"
    >
      <svg width="12" height="12" viewBox="0 0 12 12" style={{ transform: `rotate(${at.angle}rad)` }}>
        <path d="M1 6h8M6 2.5 9.5 6 6 9.5" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="max-w-[220px] truncate">{label ? `${label}…` : 'Tandem'}</span>
    </button>
  );
}
