import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Sparkles } from 'lucide-react';
import type { Frame, Viewport } from '../../shared/types';
import { DEFAULT_VIEWPORT, panBy, revealViewport, screenToWorld, visibleWorld, wheelZoomFactor, zoomAt } from '../lib/viewport';

/** Imperative hooks the board uses to drive the canvas. */
export interface CanvasControls {
  /** Zoom by `factor`, keeping the given client (window) point fixed. */
  zoomAtClient(factor: number, clientX: number, clientY: number): void;
  /** Pans the canvas by screen pixels. */
  pan(dx: number, dy: number): void;
  /** The world point at the centre of the visible canvas. */
  worldCenter(): { x: number; y: number };
  /** The world point under a client (window) point. */
  clientToWorld(clientX: number, clientY: number): { x: number; y: number };
  /** Smoothly brings a world rect into view (no-op if it's already visible). */
  reveal(frame: Frame): void;
  /** Smoothly pans so a world point is at the centre, keeping the zoom. */
  centerOn(pt: { x: number; y: number }): void;
  /** The world rect currently on screen. */
  visibleWorld(): Frame;
  /** The canvas's size on screen, in px. */
  size(): { w: number; h: number };
  /** Current zoom (1 = 100%). */
  zoom(): number;
  /** Zooms about the canvas centre. */
  zoomBy(factor: number): void;
  /** Back to 100%, keeping the centre fixed. */
  resetZoom(): void;
  /** Back to the origin at 100%. */
  home(): void;
}

const ZoomContext = createContext(1);
/** Current canvas zoom, for converting pointer deltas to world units. */
export const useCanvasZoom = () => useContext(ZoomContext);

interface Props {
  initialViewport: Viewport;
  onViewportChange: (vp: Viewport) => void;
  isEmpty: boolean;
  controlRef?: RefObject<CanvasControls | null>;
  /** Pointer down on empty canvas (e.g. to clear the selection); preventDefault() to skip panning. */
  onBackgroundPointerDown?: (e: React.PointerEvent) => void;
  /** Rendered above the canvas, outside the transformed world. */
  overlay?: ReactNode;
  /** Pointer down anywhere (over cards and iframes too) pans; the Hand tool / held Space. */
  panAnywhere?: boolean;
  /** CSS cursor class for the idle canvas (e.g. a placing tool's crosshair). */
  cursorClass?: string;
  /**
   * While set (and not panning), a transparent overlay over everything, cards
   * and iframes too, takes presses; e.g. the Arrow tool. preventDefault() to
   * skip panning (the middle button still pans).
   */
  onCapturePointerDown?: (e: React.PointerEvent) => void;
  /**
   * The user moved the view or started working on the board: any wheel or
   * press on the canvas, zoom keys, and the zoom/pan controls. Not called for
   * reveal() or centerOn().
   */
  onUserMove?: () => void;
  children?: ReactNode;
}

const DOT_GAP = 24;

/**
 * Infinite pan/zoom surface. One transformed layer holds the world (artifact
 * cards); the dot grid is a background that tracks the transform so it costs
 * nothing to redraw. Elements marked `data-canvas-scroll` keep native scrolling
 * when their content actually overflows, unless ctrl/⌘ is held.
 *
 *   wheel, ctrl/⌘ + wheel, pinch → zoom at cursor
 *   shift + wheel                → pan
 *   drag empty canvas      → pan
 *   ⌘/ctrl 0, =, -         → reset / zoom in / zoom out
 */
export function BoardCanvas({ initialViewport, onViewportChange, isEmpty, controlRef, onBackgroundPointerDown, overlay, panAnywhere = false, cursorClass = 'cursor-default', onCapturePointerDown, onUserMove, children }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const captureRef = useRef<HTMLDivElement>(null);
  const [vp, setVp] = useState<Viewport>(initialViewport);
  const [panning, setPanning] = useState(false);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const onChange = useRef(onViewportChange);
  onChange.current = onViewportChange;
  const moved = useRef(onUserMove);
  moved.current = onUserMove;
  const userMove = useCallback(() => moved.current?.(), []);
  const pending = useRef<Viewport | null>(null);

  // Persist after the user stops moving, not on every frame.
  useEffect(() => {
    if (vp === initialViewport) return;
    pending.current = vp;
    const t = setTimeout(() => {
      pending.current = null;
      onChange.current(vp);
    }, 400);
    return () => clearTimeout(t);
  }, [vp, initialViewport]);

  // The parent keys this component by board, so switching boards unmounts it:
  // flush a save that hadn't fired yet, or the last pan would be lost.
  useEffect(
    () => () => {
      if (pending.current) onChange.current(pending.current);
      pending.current = null;
    },
    [],
  );

  const zoomBy = useCallback((factor: number, sx?: number, sy?: number) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setVp((v) => zoomAt(v, v.zoom * factor, sx ?? r.width / 2, sy ?? r.height / 2));
  }, []);

  const anim = useRef(0);
  useEffect(() => () => cancelAnimationFrame(anim.current), []);
  const vpRef = useRef(vp);
  vpRef.current = vp;
  useEffect(() => {
    if (!controlRef) return;
    controlRef.current = {
      zoomAtClient(factor, clientX, clientY) {
        userMove();
        const r = ref.current?.getBoundingClientRect();
        if (r) zoomBy(factor, clientX - r.left, clientY - r.top);
      },
      pan(dx, dy) {
        userMove();
        setVp((v) => panBy(v, dx, dy));
      },
      worldCenter() {
        const r = ref.current?.getBoundingClientRect();
        return screenToWorld(vpRef.current, (r?.width ?? 0) / 2, (r?.height ?? 0) / 2);
      },
      clientToWorld(clientX, clientY) {
        const r = ref.current?.getBoundingClientRect();
        return screenToWorld(vpRef.current, clientX - (r?.left ?? 0), clientY - (r?.top ?? 0));
      },
      zoom: () => vpRef.current.zoom,
      zoomBy: (factor) => {
        userMove();
        zoomBy(factor);
      },
      resetZoom: () => {
        userMove();
        zoomBy(1 / vpRef.current.zoom);
      },
      home: () => {
        userMove();
        setVp(DEFAULT_VIEWPORT);
      },
      visibleWorld() {
        const r = ref.current?.getBoundingClientRect();
        return visibleWorld(vpRef.current, { w: r?.width ?? 0, h: r?.height ?? 0 });
      },
      size() {
        const r = ref.current?.getBoundingClientRect();
        return { w: r?.width ?? 0, h: r?.height ?? 0 };
      },
      centerOn(pt) {
        const r = ref.current?.getBoundingClientRect();
        if (!r) return;
        const z = vpRef.current.zoom;
        animateTo({ zoom: z, x: r.width / 2 - pt.x * z, y: r.height / 2 - pt.y * z });
      },
      reveal(frame) {
        const r = ref.current?.getBoundingClientRect();
        if (!r) return;
        const from = vpRef.current;
        const to = revealViewport(from, frame, r.width, r.height);
        if (to === from) return;
        animateTo(to);
      },
    };
    /** Eases the view to `to` (ease-out cubic, 320 ms). */
    function animateTo(to: Viewport) {
      const from = vpRef.current;
      cancelAnimationFrame(anim.current);
      const t0 = performance.now();
      const step = (t: number) => {
        const k = Math.min(1, (t - t0) / 320);
        const e = 1 - Math.pow(1 - k, 3); // ease-out cubic
        setVp({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, zoom: from.zoom + (to.zoom - from.zoom) * e });
        if (k < 1) anim.current = requestAnimationFrame(step);
      };
      anim.current = requestAnimationFrame(step);
    }
    return () => {
      controlRef.current = null;
    };
  }, [controlRef, zoomBy, userMove]);

  // Wheel needs a non-passive listener to stop the page itself zooming.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      userMove();
      const forceZoom = e.ctrlKey || e.metaKey;
      if (!forceZoom && !e.shiftKey && ownsWheel(e.target, el)) return;
      e.preventDefault();
      if (e.shiftKey && !forceZoom) {
        // Shift turns vertical wheel into horizontal on some platforms; take whichever moved.
        setVp((v) => panBy(v, -e.deltaX, -e.deltaY));
        return;
      }
      const r = el.getBoundingClientRect();
      zoomBy(wheelZoomFactor(e.deltaY), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomBy, userMove]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (e.key === '0') setVp(DEFAULT_VIEWPORT);
      else if (e.key === '=' || e.key === '+') zoomBy(1.2);
      else if (e.key === '-') zoomBy(1 / 1.2);
      else return;
      userMove();
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoomBy, userMove]);

  const onPointerDown = (e: React.PointerEvent) => {
    // Only the background pans; artifacts handle their own pointers.
    if (e.button !== 0 && e.button !== 1) return;
    // The pan-capture overlay sits over everything while panAnywhere is on.
    const captured = !panAnywhere && !!captureRef.current && e.target === captureRef.current;
    if (captured && e.defaultPrevented) return;
    if (!panAnywhere && !captured && e.target !== e.currentTarget) return;
    if (!panAnywhere && !captured) {
      onBackgroundPointerDown?.(e);
      if (e.defaultPrevented) return;
    }
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
    setPanning(true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    d.x = e.clientX;
    d.y = e.clientY;
    setVp((v) => panBy(v, dx, dy));
  };
  const endDrag = (e: React.PointerEvent) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    setPanning(false);
  };

  const gap = DOT_GAP * vp.zoom;
  const dotsVisible = gap >= 8;

  return (
    <div className="relative h-full w-full overflow-hidden bg-[var(--canvas-bg)]">
      <div
        ref={ref}
        className={`absolute inset-0 ${panning ? 'cursor-grabbing' : panAnywhere ? 'cursor-grab' : cursorClass}`}
        style={{
          backgroundImage: dotsVisible ? 'radial-gradient(circle, var(--canvas-dot) 1px, transparent 1.2px)' : undefined,
          backgroundSize: `${gap}px ${gap}px`,
          backgroundPosition: `${vp.x}px ${vp.y}px`,
        }}
        onPointerDownCapture={userMove}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        data-testid="board-canvas"
      >
        <div
          className="pointer-events-none absolute left-0 top-0 origin-top-left"
          style={{ transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})` }}
        >
          <ZoomContext.Provider value={vp.zoom}>{children}</ZoomContext.Provider>
        </div>
        {panAnywhere && <div className="absolute inset-0 z-10" data-testid="pan-capture" />}
        {!panAnywhere && onCapturePointerDown && (
          <div ref={captureRef} className="absolute inset-0 z-10" onPointerDown={onCapturePointerDown} data-testid="tool-capture" />
        )}
      </div>

      <ZoomContext.Provider value={vp.zoom}>{overlay}</ZoomContext.Provider>

      {isEmpty && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="flex max-w-sm flex-col items-center gap-3 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-subtle bg-s2 text-accent">
              <Sparkles size={20} strokeWidth={1.6} />
            </div>
            <div className="text-[15px] font-medium text-fg">An empty board</div>
            <div className="leading-relaxed text-fg-2">
              Say what you want to build in the conversation. The AI answers here with live, interactive pieces you can use
              and pin notes to. Or use Insert to add one yourself.
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** A `data-canvas-scroll` region keeps the wheel only if it has something to scroll. */
function ownsWheel(target: EventTarget | null, boundary: HTMLElement): boolean {
  let n = target instanceof Element ? target.closest('[data-canvas-scroll]') : null;
  while (n && n !== boundary && boundary.contains(n)) {
    if (n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1) return true;
    n = n.parentElement?.closest('[data-canvas-scroll]') ?? null;
  }
  return false;
}
