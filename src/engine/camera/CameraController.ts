import {
    clampZoom,
    easeOutCubic,
    fitZoom,
    flingStep,
    focalScroll,
    focusTransform,
    type FlingState,
} from '../ViewportMath.ts';
import type { FocusCameraState } from '../focus/FocusSession.ts';

export interface CameraMotionCallbacks {
    getScroll(): { left: number; top: number };
    setScroll(left: number, top: number): void;
    onZoomStep(zoom: number, live: boolean): void;
    onZoomCommit(): void;
}

export interface LivePaintState {
    zoom: number;
    sx: number;
    sy: number;
}

export interface LiveTransformBase extends LivePaintState {
    ox: number;
    oy: number;
}

export interface GesturePoint {
    x: number;
    y: number;
}

export type TwoFingerGestureResult =
    | { kind: 'none' }
    | { kind: 'focus'; camera: FocusCameraState }
    | {
        kind: 'editor';
        newZoom: number;
        zoomChanged: boolean;
        worldX: number;
        worldY: number;
        centerX: number;
        centerY: number;
        deltaX: number;
        deltaY: number;
    };

export interface BoxRectLike {
    left: number;
    top: number;
    bottom: number;
    width: number;
    height: number;
}

export type TwoFingerTapTarget =
    | { kind: 'reset' }
    | { kind: 'zoom-point'; targetZoom: number; cx: number; cy: number }
    | { kind: 'fit-box'; targetZoom: number; worldX: number; worldY: number; focalX: number; focalY: number };

const GESTURE_MOVE_THRESHOLD_PX = 14;
const TWO_FINGER_TAP_MAX_MS = 300;
const ZOOM_STEP_LEVELS = [1.0, 1.25, 1.5, 2.0, 3.0] as const;

/**
 * Complete camera controller for the editor surface (Phase 3.1):
 * - Zoom level, clamping, discrete zoom steps, and screen <-> document projection
 * - Scroll limits, focal scroll, wheel zoom/pan, and two-finger pinch/pan/tap gestures
 * - Animated zoom transitions, box-fit animation, and fling inertia
 * - GPU live-transform during active gestures and scroll spacer sizing
 * - Clean teardown of all RAFs, timers, and spacer DOM
 */
export class CameraController {
    zoom = 1;
    lastAppliedZoom = -1;
    gestureDirty = false;

    private zoomAnimRaf = 0;
    private flingRaf = 0;
    private wheelCommitTimer = 0;

    // Live GPU transform & scroll spacer state
    private liveBase: LiveTransformBase | null = null;
    private scrollSpacer: HTMLElement | null = null;

    // Two-finger pinch/pan gesture state
    private gestureDistance = 0;
    private gestureStartTime = 0;
    private gestureStartCenter = { x: 0, y: 0 };
    private lastGestureCenter = { x: 0, y: 0 };
    private gestureStartDistance = 0;
    private gestureMoved = false;
    private gestureZoom = 1;
    private gestureWorldX = 0;
    private gestureWorldY = 0;
    private focusGestureStart: FocusCameraState = { zoom: 1, panX: 0, panY: 0 };

    get isLiveTransforming(): boolean {
        return this.liveBase !== null;
    }

    get activeZoomAnimRaf(): number {
        return this.zoomAnimRaf;
    }

    set activeZoomAnimRaf(v: number) {
        this.zoomAnimRaf = v;
    }

    screenToDoc(screenX: number, screenY: number, scrollLeft: number, scrollTop: number): { x: number; y: number } {
        return {
            x: (screenX + scrollLeft) / this.zoom,
            y: (screenY + scrollTop) / this.zoom,
        };
    }

    docToScreen(docX: number, docY: number, scrollLeft: number, scrollTop: number): { x: number; y: number } {
        return {
            x: docX * this.zoom - scrollLeft,
            y: docY * this.zoom - scrollTop,
        };
    }

    computeFocalScroll(
        worldX: number,
        worldY: number,
        focalX: number,
        focalY: number,
        zoom = this.zoom,
    ): { left: number; top: number } {
        return {
            left: Math.max(0, worldX * zoom - focalX),
            top: Math.max(0, worldY * zoom - focalY),
        };
    }

    computeScrollLimits(
        scrollWidth: number,
        scrollHeight: number,
        clientWidth: number,
        clientHeight: number,
    ): { x: number; y: number } {
        return {
            x: Math.max(0, scrollWidth - clientWidth),
            y: Math.max(0, scrollHeight - clientHeight),
        };
    }

    applyFocalScroll(
        scroller: { scrollLeft: number; scrollTop: number; scrollWidth: number; scrollHeight: number; clientWidth: number; clientHeight: number },
        worldX: number,
        worldY: number,
        focalX: number,
        focalY: number,
    ): void {
        if (this.zoom <= 1.0) {
            scroller.scrollLeft = 0;
            return;
        }
        const lim = this.computeScrollLimits(
            scroller.scrollWidth,
            scroller.scrollHeight,
            scroller.clientWidth,
            scroller.clientHeight,
        );
        scroller.scrollLeft = focalScroll(worldX, this.zoom, focalX, lim.x);
        scroller.scrollTop = focalScroll(worldY, this.zoom, focalY, lim.y);
    }

    computeStepZoom(dir: number): number | null {
        let idx = 0;
        if (dir > 0) {
            if (!ZOOM_STEP_LEVELS.some(l => l > this.zoom + 0.02)) return null;
            idx = ZOOM_STEP_LEVELS.findIndex(l => l > this.zoom + 0.02);
        } else {
            for (let i = 0; i < ZOOM_STEP_LEVELS.length; i++) {
                if (ZOOM_STEP_LEVELS[i] < this.zoom - 0.02) idx = i;
            }
        }
        return ZOOM_STEP_LEVELS[idx];
    }

    /** Pure wheel calculation for Focus surface (Ctrl/Meta zooms around cursor; plain wheel pans). */
    computeFocusWheel(
        current: FocusCameraState,
        deltaX: number,
        deltaY: number,
        ctrlOrMeta: boolean,
        cursorOffsetFromCenter: { x: number; y: number },
    ): FocusCameraState {
        if (ctrlOrMeta) {
            return focusTransform(current, Math.exp(-deltaY * 0.01), cursorOffsetFromCenter);
        }
        return {
            zoom: current.zoom,
            panX: current.panX - deltaX,
            panY: current.panY - deltaY,
        };
    }

    /** Pure wheel zoom calculation for the editor surface. Returns null if zoom delta is negligible. */
    computeEditorWheelZoom(
        deltaY: number,
        mouseX: number,
        mouseY: number,
        scrollLeft: number,
        scrollTop: number,
    ): { newZoom: number; worldX: number; worldY: number } | null {
        const factor = Math.exp(-deltaY * 0.01);
        const newZoom = clampZoom(this.zoom * factor);
        if (Math.abs(newZoom - this.zoom) < 0.002) return null;
        return {
            newZoom,
            worldX: (mouseX + scrollLeft) / this.zoom,
            worldY: (mouseY + scrollTop) / this.zoom,
        };
    }

    // --- Two-finger pinch / pan / tap gesture state machine (DOM-free) ---

    startGesture(
        p0: GesturePoint,
        p1: GesturePoint,
        scrollLeft: number,
        scrollTop: number,
        focusCamera: FocusCameraState,
        now = performance.now(),
    ): void {
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        this.gestureDistance = Math.max(1, Math.hypot(dx, dy));
        this.gestureZoom = this.zoom;
        this.focusGestureStart = { ...focusCamera };
        const centerX = (p0.x + p1.x) / 2;
        const centerY = (p0.y + p1.y) / 2;
        this.lastGestureCenter = { x: centerX, y: centerY };
        this.gestureStartTime = now;
        this.gestureStartCenter = { x: centerX, y: centerY };
        this.gestureStartDistance = this.gestureDistance;
        this.gestureMoved = false;
        this.gestureWorldX = (centerX + scrollLeft) / this.zoom;
        this.gestureWorldY = (centerY + scrollTop) / this.zoom;
    }

    updateGesture(
        p0: GesturePoint,
        p1: GesturePoint,
        scrollLeft: number,
        scrollTop: number,
        viewportWidth: number,
        viewportHeight: number,
        isFocused: boolean,
        currentFocusCamera: FocusCameraState,
        now = performance.now(),
    ): TwoFingerGestureResult {
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        const distance = Math.max(1, Math.hypot(dx, dy));
        const centerX = (p0.x + p1.x) / 2;
        const centerY = (p0.y + p1.y) / 2;
        if (!this.gestureDistance) {
            this.startGesture(p0, p1, scrollLeft, scrollTop, currentFocusCamera, now);
        }

        const deltaX = centerX - this.lastGestureCenter.x;
        const deltaY = centerY - this.lastGestureCenter.y;
        this.lastGestureCenter = { x: centerX, y: centerY };

        if (
            !this.gestureMoved
            && (Math.hypot(centerX - this.gestureStartCenter.x, centerY - this.gestureStartCenter.y) > GESTURE_MOVE_THRESHOLD_PX
                || Math.abs(distance - this.gestureStartDistance) > GESTURE_MOVE_THRESHOLD_PX)
        ) {
            this.gestureMoved = true;
        }
        if (!this.gestureMoved) return { kind: 'none' };

        if (isFocused) {
            const cx = viewportWidth / 2;
            const cy = viewportHeight / 2;
            const camera = focusTransform(
                this.focusGestureStart,
                distance / this.gestureDistance,
                { x: this.gestureStartCenter.x - cx, y: this.gestureStartCenter.y - cy },
                { x: centerX - cx, y: centerY - cy },
            );
            return { kind: 'focus', camera };
        }

        const newZoom = clampZoom((this.gestureZoom * distance) / this.gestureDistance);
        const zoomChanged = Math.abs(newZoom - this.zoom) > 0.0005;
        return {
            kind: 'editor',
            newZoom,
            zoomChanged,
            worldX: this.gestureWorldX,
            worldY: this.gestureWorldY,
            centerX,
            centerY,
            deltaX,
            deltaY,
        };
    }

    /**
     * Checks if the ending two-finger touch qualifies as a quick two-finger tap (< 300ms, no move).
     * Always resets the active gesture counters.
     */
    consumeTwoFingerTap(wasPalmRejected: boolean, now = performance.now()): { x: number; y: number } | null {
        const isTap = Boolean(
            this.gestureDistance
            && this.gestureStartTime
            && !this.gestureMoved
            && (now - this.gestureStartTime) < TWO_FINGER_TAP_MAX_MS
            && !wasPalmRejected,
        );
        const center = isTap ? { ...this.gestureStartCenter } : null;
        this.resetGesture();
        return center;
    }

    resetGesture(): void {
        this.gestureDistance = 0;
        this.gestureStartTime = 0;
        this.gestureMoved = false;
    }

    /** Computes the zoom target for a two-finger tap in the editor (reset to 100%, fit nearest box, or 200%). */
    computeTwoFingerTapTarget(
        cx: number,
        cy: number,
        scrollerRect: { left: number; top: number; clientWidth: number; clientHeight: number },
        scrollLeft: number,
        scrollTop: number,
        boxes: readonly BoxRectLike[],
    ): TwoFingerTapTarget {
        if (this.zoom > 1.05) {
            return { kind: 'reset' };
        }
        let best: BoxRectLike | null = null;
        let bestDist = Infinity;
        const tapY = scrollerRect.top + cy;
        for (const r of boxes) {
            const d = tapY < r.top ? r.top - tapY : tapY > r.bottom ? tapY - r.bottom : 0;
            if (d < bestDist) {
                bestDist = d;
                best = r;
            }
        }
        if (!best) {
            return { kind: 'zoom-point', targetZoom: 2, cx, cy };
        }
        const targetZoom = fitZoom(scrollerRect.clientWidth, scrollerRect.clientHeight, best.width, best.height);
        const boxCx = best.left - scrollerRect.left + best.width / 2;
        const boxCy = best.top - scrollerRect.top + best.height / 2;
        return {
            kind: 'fit-box',
            targetZoom,
            worldX: (boxCx + scrollLeft) / this.zoom,
            worldY: (boxCy + scrollTop) / this.zoom,
            focalX: scrollerRect.clientWidth / 2,
            focalY: scrollerRect.clientHeight / 2,
        };
    }

    // --- Live GPU transform & scroll spacer ---

    sizerOrigin(sizer: HTMLElement | null, scroller: HTMLElement): { x: number; y: number } {
        if (!sizer) return { x: 0, y: 0 };
        const r = sizer.getBoundingClientRect();
        const s = scroller.getBoundingClientRect();
        return { x: r.left - s.left + scroller.scrollLeft, y: r.top - s.top + scroller.scrollTop };
    }

    syncScrollSpacer(sizer: HTMLElement | null, scroller: HTMLElement): void {
        if (!sizer) return;
        if (!this.scrollSpacer) {
            const sp = document.createElement('div');
            sp.className = 'apolo-scroll-spacer';
            sp.setAttribute('aria-hidden', 'true');
            sp.style.cssText = 'position:absolute;width:1px;height:1px;visibility:hidden;pointer-events:none;';
            scroller.appendChild(sp);
            this.scrollSpacer = sp;
        }
        if (this.zoom <= 1.0) {
            this.scrollSpacer.style.display = 'none';
            return;
        }
        const o = this.sizerOrigin(sizer, scroller);
        const gutterX = Math.max(0, o.x);
        this.scrollSpacer.style.display = '';
        this.scrollSpacer.style.left = `${Math.round(o.x + sizer.offsetWidth * this.zoom + gutterX)}px`;
        this.scrollSpacer.style.top = `${Math.round(o.y + sizer.offsetHeight * this.zoom)}px`;
    }

    beginLiveTransform(
        layer: HTMLElement,
        sizer: HTMLElement | null,
        scroller: HTMLElement,
        lastPaintState: LivePaintState,
    ): void {
        if (this.liveBase) return;
        const o = this.sizerOrigin(sizer, scroller);
        this.liveBase = { ...lastPaintState, ox: o.x, oy: o.y };
        layer.style.transformOrigin = '0 0';
        layer.style.willChange = 'transform';
    }

    updateLiveTransform(layer: HTMLElement): void {
        const b = this.liveBase;
        if (!b) return;
        const k = this.zoom / b.zoom;
        layer.style.transform = `translate(${(b.sx - b.ox) * (k - 1)}px, ${(b.sy - b.oy) * (k - 1)}px) scale(${k})`;
    }

    endLiveTransform(layer: HTMLElement): void {
        if (!this.liveBase) return;
        this.liveBase = null;
        layer.style.transform = '';
        layer.style.willChange = '';
    }

    applyContentZoom(
        sizer: HTMLElement,
        scroller: HTMLElement,
        live: boolean,
        onZoomChanged?: () => void,
    ): boolean {
        const zoomChanged = this.lastAppliedZoom !== this.zoom;
        if (this.zoom <= 1.0) {
            if (this.lastAppliedZoom !== 1.0) {
                sizer.style.transform = '';
                sizer.style.transformOrigin = '';
                sizer.style.marginBottom = '';
                sizer.style.marginRight = '';
                this.syncScrollSpacer(sizer, scroller);
                this.lastAppliedZoom = 1.0;
            }
        } else {
            const transformStr = `scale(${this.zoom})`;
            if (sizer.style.transform !== transformStr) {
                sizer.style.transform = transformStr;
                sizer.style.transformOrigin = '0 0';
            }
            if (sizer.style.marginBottom) sizer.style.marginBottom = '';
            if (sizer.style.marginRight) sizer.style.marginRight = '';

            this.syncScrollSpacer(sizer, scroller);
            const lim0 = this.computeScrollLimits(
                scroller.scrollWidth,
                scroller.scrollHeight,
                scroller.clientWidth,
                scroller.clientHeight,
            );
            if (scroller.scrollLeft > lim0.x) scroller.scrollLeft = lim0.x;
            if (scroller.scrollTop > lim0.y) scroller.scrollTop = lim0.y;
            this.lastAppliedZoom = this.zoom;
        }
        if (zoomChanged && !live) {
            onZoomChanged?.();
        }
        return zoomChanged;
    }

    // --- Motion, animations & timers ---

    cancelMotion(onCommitIfDirty?: () => void): void {
        if (this.zoomAnimRaf) {
            cancelAnimationFrame(this.zoomAnimRaf);
            this.zoomAnimRaf = 0;
        }
        if (this.flingRaf) {
            cancelAnimationFrame(this.flingRaf);
            this.flingRaf = 0;
        }
        if (this.gestureDirty) {
            onCommitIfDirty?.();
        }
    }

    scheduleWheelCommit(delayMs: number, onCommit: () => void): void {
        if (this.wheelCommitTimer) {
            clearTimeout(this.wheelCommitTimer);
        }
        this.wheelCommitTimer = setTimeout(() => {
            this.wheelCommitTimer = 0;
            onCommit();
        }, delayMs) as unknown as number;
    }

    clearWheelCommitTimer(): void {
        if (this.wheelCommitTimer) {
            clearTimeout(this.wheelCommitTimer);
            this.wheelCommitTimer = 0;
        }
    }

    animateZoomTo(
        target: number,
        focalX: number,
        focalY: number,
        callbacks: CameraMotionCallbacks & { scrollLimits(): { x: number; y: number } },
        durationMs = 220,
    ): void {
        const goal = clampZoom(target);
        if (this.zoomAnimRaf) {
            cancelAnimationFrame(this.zoomAnimRaf);
            this.zoomAnimRaf = 0;
        }
        const from = this.zoom;
        if (Math.abs(goal - from) < 0.005) return;
        const scroll = callbacks.getScroll();
        const worldX = (focalX + scroll.left) / from;
        const worldY = (focalY + scroll.top) / from;
        const t0 = performance.now();

        const step = (now: number): void => {
            const t = Math.min(1, (now - t0) / durationMs);
            const z = from + (goal - from) * easeOutCubic(t);
            this.gestureDirty = true;
            callbacks.onZoomStep(z, true);
            const lim = callbacks.scrollLimits();
            callbacks.setScroll(focalScroll(worldX, z, focalX, lim.x), focalScroll(worldY, z, focalY, lim.y));
            if (t < 1) {
                this.zoomAnimRaf = requestAnimationFrame(step);
            } else {
                this.zoomAnimRaf = 0;
                callbacks.onZoomStep(goal, true);
                const limEnd = callbacks.scrollLimits();
                callbacks.setScroll(focalScroll(worldX, goal, focalX, limEnd.x), focalScroll(worldY, goal, focalY, limEnd.y));
                callbacks.onZoomCommit();
            }
        };
        this.zoomAnimRaf = requestAnimationFrame(step);
    }

    animateFitBox(
        target: number,
        worldX: number,
        worldY: number,
        focalX: number,
        focalY: number,
        callbacks: CameraMotionCallbacks & { scrollLimits(): { x: number; y: number } },
        durationMs = 240,
    ): void {
        if (this.zoomAnimRaf) {
            cancelAnimationFrame(this.zoomAnimRaf);
            this.zoomAnimRaf = 0;
        }
        const from = this.zoom;
        const startScroll = callbacks.getScroll();
        const t0 = performance.now();
        const run = (now: number): void => {
            const t = Math.min(1, (now - t0) / durationMs);
            const e = easeOutCubic(t);
            this.gestureDirty = true;
            const nextZ = from + (target - from) * e;
            callbacks.onZoomStep(nextZ, true);
            const lim = callbacks.scrollLimits();
            const tx = focalScroll(worldX, nextZ, focalX, lim.x);
            const ty = focalScroll(worldY, nextZ, focalY, lim.y);
            callbacks.setScroll(startScroll.left + (tx - startScroll.left) * e, startScroll.top + (ty - startScroll.top) * e);
            if (t < 1) {
                this.zoomAnimRaf = requestAnimationFrame(run);
            } else {
                this.zoomAnimRaf = 0;
                callbacks.onZoomCommit();
            }
        };
        this.zoomAnimRaf = requestAnimationFrame(run);
    }

    startFling(
        vx: number,
        vy: number,
        getScroll: () => { left: number; top: number },
        setScroll: (left: number, top: number) => void,
    ): void {
        const state: FlingState = { vx, vy };
        let last = performance.now();
        const tick = (now: number): void => {
            const dt = Math.min(48, now - last);
            last = now;
            const r = flingStep(state, dt);
            const prev = getScroll();
            setScroll(prev.left + r.dx, prev.top + r.dy);
            const next = getScroll();
            const stuckX = Math.abs(next.left - prev.left) < 0.01;
            const stuckY = Math.abs(next.top - prev.top) < 0.01;
            if (stuckX) state.vx = 0;
            if (stuckY) state.vy = 0;
            if (r.done || (stuckX && stuckY)) {
                this.flingRaf = 0;
                return;
            }
            this.flingRaf = requestAnimationFrame(tick);
        };
        this.flingRaf = requestAnimationFrame(tick);
    }

    destroy(layer?: HTMLElement | null): void {
        this.cancelMotion();
        this.clearWheelCommitTimer();
        this.resetGesture();
        if (layer) this.endLiveTransform(layer);
        else this.liveBase = null;
        this.scrollSpacer?.remove();
        this.scrollSpacer = null;
    }
}
