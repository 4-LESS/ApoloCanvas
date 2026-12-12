/** Pure helpers for smooth zoom/pan (no DOM). */

export const MIN_ZOOM = 1.0;
export const MAX_ZOOM = 3.0;

export interface FocusCamera { zoom: number; panX: number; panY: number }

/** Camera zoom is relative to fit-width. Scroll and pan are viewport CSS pixels. */
export function focusProjection(camera: FocusCamera, width: number, height: number,
    paperWidth: number, paperHeight: number) {
    const scale = width / Math.max(1, paperWidth) * camera.zoom;
    const halfX = (paperWidth * scale - width) / 2;
    const halfY = (paperHeight * scale - height) / 2;
    const left = halfX < 0 ? halfX : Math.max(0, Math.min(halfX * 2, halfX - camera.panX));
    const top = Math.max(0, Math.min(halfY * 2, halfY - camera.panY));
    return { scale, left, top, camera: { zoom: camera.zoom, panX: halfX - left, panY: halfY - top } };
}

/** Focal points are offsets from the viewport center. Use the gesture's initial camera. */
export function focusTransform(initial: FocusCamera, factor: number,
    from: { x: number; y: number }, to = from): FocusCamera {
    const zoom = Math.max(0.5, Math.min(4, initial.zoom * factor));
    const scale = zoom / initial.zoom;
    return {
        zoom,
        panX: to.x - (from.x - initial.panX) * scale,
        panY: to.y - (from.y - initial.panY) * scale,
    };
}

export function clampZoom(z: number): number {
    return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
}

/** Raster bucket for stroke sprites so a pinch does not regenerate them every frame. */
export function zoomRasterBucket(zoom: number): number {
    if (zoom <= 1) return 1;
    if (zoom <= 1.5) return 1.5;
    if (zoom <= 2) return 2;
    if (zoom <= 3) return 3;
    // The fit-width scale multiplies the Focus camera and may exceed the 4x gesture limit.
    return Math.ceil(zoom);
}

export function easeOutCubic(t: number): number {
    const u = 1 - Math.min(1, Math.max(0, t));
    return 1 - u * u * u;
}

/** Scroll offset that keeps world point under the screen focal point. Not rounded, clamped. */
export function focalScroll(world: number, zoom: number, focal: number, maxScroll: number): number {
    return Math.max(0, Math.min(maxScroll, world * zoom - focal));
}

export interface FlingState {
    vx: number; // px/ms
    vy: number;
}

/** Exponential-decay fling step. Returns the displacement for dt ms and mutates velocity. */
export function flingStep(state: FlingState, dtMs: number, tauMs = 325): { dx: number; dy: number; done: boolean } {
    const dx = state.vx * dtMs;
    const dy = state.vy * dtMs;
    const decay = Math.exp(-dtMs / tauMs);
    state.vx *= decay;
    state.vy *= decay;
    return { dx, dy, done: Math.hypot(state.vx, state.vy) < 0.02 };
}

/** Zoom needed to fit a box of (w,h) inside a viewport with margin; falls back to `fallback` if no gain. */
export function fitZoom(viewW: number, viewH: number, boxW: number, boxH: number, fallback = 2): number {
    const raw = Math.min((viewW * 0.96) / Math.max(1, boxW), (viewH * 0.92) / Math.max(1, boxH));
    const z = clampZoom(raw);
    return z < 1.08 ? clampZoom(fallback) : z;
}
