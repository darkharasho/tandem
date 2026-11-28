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

/** A viewport that puts world origin at the centre of a `w`×`h` canvas. */
export function centredOrigin(w: number, h: number, zoom = 1): Viewport {
  return { x: w / 2, y: h / 2, zoom };
}
