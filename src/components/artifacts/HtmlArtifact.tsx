import { useEffect, useRef } from 'react';
import type { LocatedAnchor, NoteAnchor, PickedAnchor } from '../../../shared/types';

export interface FrameEvents {
  onFocus(): void;
  onSize(size: { w: number; h: number }): void;
  onError(message: string): void;
  onEmit(data: unknown): void;
  onPicked?(anchor: PickedAnchor): void;
  onPickCancel?(): void;
  /** Where each anchored note's element is now, in frame coordinates. */
  onLocated?(points: Record<string, LocatedAnchor | null>): void;
  /** A wheel the artifact didn't scroll with, already mapped to window coordinates. */
  onCanvasWheel(w: CanvasWheel): void;
}

interface Props extends FrameEvents {
  src: string;
  title: string;
  /** While the canvas is dragging/resizing, the frame must not eat pointer events. */
  inert: boolean;
  picking?: boolean;
  /** Note anchors to keep locating (by note id). */
  anchors?: (NoteAnchor & { id: string })[];
}

type BridgeMessage =
  | { __tandem: 1; type: 'focus' }
  | { __tandem: 1; type: 'size'; w: number; h: number }
  | { __tandem: 1; type: 'error'; message: string }
  | { __tandem: 1; type: 'emit'; data: unknown }
  | { __tandem: 1; type: 'picked'; anchor: PickedAnchor }
  | { __tandem: 1; type: 'pick-cancel' }
  | { __tandem: 1; type: 'ready' }
  | { __tandem: 1; type: 'located'; points: Record<string, LocatedAnchor | null> }
  | { __tandem: 1; type: 'wheel'; deltaX: number; deltaY: number; x: number; y: number; pan: boolean };

export interface CanvasWheel {
  deltaX: number;
  deltaY: number;
  clientX: number;
  clientY: number;
  /** Shift was held: pan instead of zoom. */
  pan: boolean;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * A sandboxed HTML artifact. `sandbox="allow-scripts"` without
 * `allow-same-origin` gives it an opaque origin: no app DOM, storage, cookies
 * or IPC. Its only channel out is postMessage, and only messages whose source
 * is this exact frame are accepted.
 */
export function HtmlArtifact({ src, title, inert, picking, anchors, ...events }: Props) {
  const ref = useRef<HTMLIFrameElement>(null);
  const handlers = useRef(events);
  handlers.current = events;
  const state = useRef({ picking, anchors });
  state.current = { picking, anchors };
  const post = (msg: Record<string, unknown>) => ref.current?.contentWindow?.postMessage({ __tandem: 1, ...msg }, '*');

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const frame = ref.current;
      if (!frame || e.source !== frame.contentWindow) return;
      const m = e.data as BridgeMessage;
      if (!m || m.__tandem !== 1) return;
      const h = handlers.current;
      switch (m.type) {
        case 'focus':
          h.onFocus();
          break;
        case 'size':
          h.onSize({ w: num(m.w), h: num(m.h) });
          break;
        case 'error':
          h.onError(String(m.message).slice(0, 500));
          break;
        case 'emit':
          h.onEmit(m.data);
          break;
        case 'picked':
          h.onPicked?.(m.anchor);
          break;
        case 'pick-cancel':
          h.onPickCancel?.();
          break;
        case 'ready':
          // A (re)loaded document starts blank: bring it up to date.
          if (state.current.picking) post({ type: 'pick', on: true });
          post({ type: 'anchors', list: state.current.anchors ?? [] });
          break;
        case 'located':
          if (m.points && typeof m.points === 'object') h.onLocated?.(cleanPoints(m.points));
          break;
        case 'wheel': {
          // Frame-internal CSS px → window px: the frame is scaled by the canvas zoom.
          const r = frame.getBoundingClientRect();
          const scale = frame.offsetWidth ? r.width / frame.offsetWidth : 1;
          // Pan deltas are distances (scale them); zoom deltas are wheel notches (don't).
          const k = m.pan === true ? scale : 1;
          h.onCanvasWheel({
            deltaX: num(m.deltaX) * k,
            deltaY: num(m.deltaY) * k,
            clientX: r.left + num(m.x) * scale,
            clientY: r.top + num(m.y) * scale,
            pan: m.pan === true,
          });
          break;
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    post({ type: 'pick', on: !!picking });
  }, [picking]);

  const anchorsKey = JSON.stringify(anchors ?? []);
  useEffect(() => {
    post({ type: 'anchors', list: anchors ?? [] });
  }, [anchorsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <iframe
      ref={ref}
      src={src}
      title={title}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className="block h-full w-full border-0 bg-transparent"
      style={{ pointerEvents: inert ? 'none' : 'auto', colorScheme: 'normal' }}
    />
  );
}

const HOW = new Set(['node', 'selector', 'text', 'rect']);

/** The frame is untrusted: keep only well-formed boxes. */
function cleanPoints(raw: Record<string, unknown>): Record<string, LocatedAnchor | null> {
  const out: Record<string, LocatedAnchor | null> = {};
  for (const [id, v] of Object.entries(raw).slice(0, 500)) {
    const p = v as Partial<LocatedAnchor> | null;
    out[id] =
      p && [p.x, p.y, p.w, p.h].every((n) => typeof n === 'number' && Number.isFinite(n)) && HOW.has(p.how as string)
        ? { x: p.x!, y: p.y!, w: p.w!, h: p.h!, how: p.how! }
        : null;
  }
  return out;
}
