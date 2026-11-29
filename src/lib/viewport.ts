import type { Viewport } from '../../shared/types';

// Screen = world * zoom + (x, y). Keeping the transform this simple means the
// canvas is one CSS `transform: translate(x, y) scale(zoom)` on a single layer.

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;
export const DEFAULT_VIEWPORT: Viewport = { x: 0, y: 0, zoom: 1 };

export function clampZoom(z: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

/** Zoom to `nextZoom`, keeping the world point under screen point (sx, sy) fixed. */
export function zoomAt(vp: Viewport, nextZoom: number, sx: number, sy: number): Viewport {
  const zoom = clampZoom(nextZoom);
  const k = zoom / vp.zoom;
  return { zoom, x: sx - (sx - vp.x) * k, y: sy - (sy - vp.y) * k };
}

/** Exponential wheel zoom so each notch feels the same at any zoom level. */
export function wheelZoomFactor(deltaY: number): number {
  return Math.exp(-deltaY * 0.0025);
}

export function panBy(vp: Viewport, dx: number, dy: number): Viewport {
  return { ...vp, x: vp.x + dx, y: vp.y + dy };
}

export function screenToWorld(vp: Viewport, sx: number, sy: number): { x: number; y: number } {
  return { x: (sx - vp.x) / vp.zoom, y: (sy - vp.y) / vp.zoom };
}

/**
 * The viewport that brings `f` (world rect) into a `w`×`h` canvas: unchanged
 * (same object) if it's already fully visible; otherwise centred on it, zoomed
 * out just enough to fit if it's too big at the current zoom.
 */
export function revealViewport(vp: Viewport, f: { x: number; y: number; w: number; h: number }, w: number, h: number, margin = 48): Viewport {
  const sx = f.x * vp.zoom + vp.x;
  const sy = f.y * vp.zoom + vp.y;
  if (sx >= margin / 2 && sy >= margin / 2 && sx + f.w * vp.zoom <= w - margin / 2 && sy + f.h * vp.zoom <= h - margin / 2) return vp;
  const zoom = clampZoom(Math.min(vp.zoom, (w - margin * 2) / f.w, (h - margin * 2) / f.h));
  return { zoom, x: w / 2 - (f.x + f.w / 2) * zoom, y: h / 2 - (f.y + f.h / 2) * zoom };
}

/** A viewport that puts world origin at the centre of a `w`×`h` canvas. */
export function centredOrigin(w: number, h: number, zoom = 1): Viewport {
  return { x: w / 2, y: h / 2, zoom };
}

/** The world rect visible in a `size` canvas. */
export function visibleWorld(vp: Viewport, size: { w: number; h: number }): { x: number; y: number; w: number; h: number } {
  const tl = screenToWorld(vp, 0, 0);
  return { x: tl.x, y: tl.y, w: size.w / vp.zoom, h: size.h / vp.zoom };
}
