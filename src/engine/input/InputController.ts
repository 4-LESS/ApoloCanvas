import type { HistorySnapshot } from '../document/DocumentSession.ts';
import type { Point, ShapeElement } from '../../core/types.ts';
import {
    HOLD_TO_SNAP_DWELL_MS,
    HOLD_TO_SNAP_MOVE_TOLERANCE_PX,
    type RecognizedShape,
} from '../../tools/ShapeRecognizer.ts';
import {
    linearPathHit,
    findClosestLinearSegment,
    type ShapeRenderGeometry,
} from '../shapes/index.ts';

export interface TouchGesturePoint {
    x: number;
    y: number;
}

export interface PanVelocitySample {
    t: number;
    vx: number;
    vy: number;
}

export interface TouchSlideState {
    pointerId: number;
    elementId: string;
    segIdx: number;
    startGeom: ShapeRenderGeometry;
    snapshot: HistorySnapshot;
    changed: boolean;
}

export interface InputControllerHost {
    isFocusMode(): boolean;
    getFocusedBoxId(): string | null;
    hasActiveStroke(): boolean;
    isPenEnabled(): boolean;
    shouldRejectTouch(): boolean;
    isPointerRejected(pointerId: number): boolean;
    onTouchRejected(): void;
    getViewport(): HTMLElement;
    getScroller(): HTMLElement;
    getCanvas(): HTMLCanvasElement;
    getZoom(): number;
    getCurrentScroll(): { left: number; top: number };
    readonly navigation: {
        cancelMotion(): void;
        startGesture(): void;
        updateGesture(): void;
        resetView(): void;
        commitZoom(): void;
    };
    resetCameraGesture(): void;
    getSelectedShape(): ShapeElement | null;
    findShapeAtDocPoint(pt: Point, tolerance: number): ShapeElement | null;
    selectShape(shape: ShapeElement): void;
    getShapeDocGeometry(shape: ShapeElement): ShapeRenderGeometry;
    createHistorySnapshot(): HistorySnapshot;
    applyLinearSlide(elementId: string, startGeom: ShapeRenderGeometry, segIdx: number, docPt: Point): boolean;
    commitLinearSlide(snapshot: HistorySnapshot): void;
    panFocusCamera(dx: number, dy: number): void;
    consumeTwoFingerTap(wasPalmRejected: boolean): { x: number; y: number } | null;
    twoFingerTapToggle(x: number, y: number): void;
    isGestureDirty(): boolean;
    markRenderDirtyAndSchedulePaint(): void;
    startFling(vx: number, vy: number): void;
    dismissMenusOnDrawTap(): void;
    focusEditorAt(clientX: number, clientY: number): void;
    schedulePaint(): void;
}

/**
 * Input, touch gesture & hold-to-snap controller (Phase 3.3):
 * - Multi-touch pan/pinch/tap classification with palm rejection
 * - Direct single-finger orthogonal segment sliding
 * - Hold-to-snap dwell timer & preview state
 * - Barrel button latching and scribble-to-erase detection
 */
export class InputController {
    touches: Map<number, TouchGesturePoint> = new Map();
    gestureDistance = 0;
    gestureStartTime = 0;
    gestureStartZoom = 1;
    lastSingleTouch: { x: number; y: number } | null = null;
    singleTouchStartCoords: { x: number; y: number; time: number } | null = null;
    singleTouchPanned = false;
    palmRejectedSingleTouch = false;
    lastTouchEndTime = 0;
    lastTouchEndPos = { x: 0, y: 0 };
    panSample: PanVelocitySample = { t: 0, vx: 0, vy: 0 };
    touchSlideState: TouchSlideState | null = null;
    barrelActive = false;
    barrelEraseSession = false;
    barrelSegmentSlideLatched = false;
    lastPointerDownTime = 0;
    pointerDownStartPos: { x: number; y: number } | null = null;
    dwellTimer: ReturnType<typeof setTimeout> | null = null;
    dwellAnchor: { x: number; y: number } | null = null;
    snapPreview: RecognizedShape | null = null;
    private penDwellTimer = 0;

    clearTouches(): void {
        this.touches.clear();
        this.gestureDistance = 0;
        this.gestureStartTime = 0;
        this.lastSingleTouch = null;
        this.singleTouchStartCoords = null;
        this.singleTouchPanned = false;
        this.palmRejectedSingleTouch = false;
        this.touchSlideState = null;
    }

    releaseAllTouches(canvas: HTMLCanvasElement): void {
        for (const id of this.touches.keys()) {
            if (canvas.hasPointerCapture?.(id)) canvas.releasePointerCapture(id);
        }
        this.clearTouches();
    }

    localTouch(event: PointerEvent, viewport: HTMLElement): TouchGesturePoint {
        const rect = viewport.getBoundingClientRect();
        return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    }

    cancelSingleFingerTouch(host: { isFocusMode(): boolean; resetCameraGesture(): void }): void {
        if (host.isFocusMode() && this.touches.size > 0) {
            // A palm resting beside the pen must not become a two-finger pinch.
            this.touches.clear();
            host.resetCameraGesture();
            this.lastSingleTouch = this.singleTouchStartCoords = null;
            this.singleTouchPanned = false;
            return;
        }
        if (this.touches.size === 1) {
            this.palmRejectedSingleTouch = true;
            this.singleTouchStartCoords = null;
            this.lastSingleTouch = null;
            this.singleTouchPanned = false;
        }
    }

    onTouchDown(event: PointerEvent, host: InputControllerHost): void {
        if (event.pointerType !== 'touch') return;
        const focusMode = host.isFocusMode();
        if (focusMode && (host.hasActiveStroke() || host.shouldRejectTouch()
            || host.isPointerRejected(event.pointerId) || Math.min(event.width, event.height) >= 42)) {
            host.onTouchRejected();
            event.preventDefault();
            return;
        }
        const isPenGated = host.shouldRejectTouch();
        if (isPenGated) host.onTouchRejected();
        this.touches.set(event.pointerId, this.localTouch(event, host.getViewport()));
        host.navigation.cancelMotion();

        if (this.touches.size === 1) {
            this.panSample = { t: performance.now(), vx: 0, vy: 0 };
            const timeSinceLast = Date.now() - this.lastTouchEndTime;
            const distSinceLast = Math.hypot(
                event.clientX - this.lastTouchEndPos.x,
                event.clientY - this.lastTouchEndPos.y,
            );
            if (host.isPenEnabled() && timeSinceLast < 350 && distSinceLast < 32) {
                // Double tap in drawing mode: suppress browser double-tap zoom/selection/focus
                event.preventDefault();
                event.stopPropagation();
            }

            if (isPenGated) {
                // S-Pen is hovering or active: cancel single-finger touch immediately
                event.preventDefault();
                event.stopPropagation();
                this.palmRejectedSingleTouch = true;
                this.singleTouchStartCoords = null;
                this.lastSingleTouch = null;
                this.singleTouchPanned = false;
            } else if (focusMode) {
                // In the dedicated view fingers always navigate, even on top of a connector.
                this.palmRejectedSingleTouch = false;
                this.singleTouchStartCoords = { x: event.clientX, y: event.clientY, time: Date.now() };
                this.lastSingleTouch = { x: event.clientX, y: event.clientY };
                this.singleTouchPanned = false;
            } else {
                const canvas = host.getCanvas();
                const rect = canvas.getBoundingClientRect();
                const zoom = host.getZoom();
                const scroll = host.getCurrentScroll();
                const docX = (event.clientX - rect.left + scroll.left) / zoom;
                const docY = (event.clientY - rect.top + scroll.top) / zoom;
                let targetShape = host.getSelectedShape();
                if (!targetShape || (targetShape.shapeType !== 'line' && targetShape.shapeType !== 'arrow')) {
                    const hit = host.findShapeAtDocPoint({ x: docX, y: docY }, 24 / zoom);
                    if (hit && (hit.shapeType === 'line' || hit.shapeType === 'arrow')) {
                        host.selectShape(hit);
                        targetShape = hit;
                    }
                }

                if (targetShape && (targetShape.shapeType === 'line' || targetShape.shapeType === 'arrow')) {
                    const geom = host.getShapeDocGeometry(targetShape);
                    if (linearPathHit(geom, { x: docX, y: docY }, Math.max(18, 28 / zoom))) {
                        const segIdx = findClosestLinearSegment(geom, { x: docX, y: docY });
                        this.touchSlideState = {
                            pointerId: event.pointerId,
                            elementId: targetShape.id,
                            segIdx,
                            startGeom: geom,
                            snapshot: host.createHistorySnapshot(),
                            changed: false,
                        };
                        try { navigator.vibrate?.(20); } catch { /* best effort */ }
                        event.preventDefault();
                        event.stopPropagation();
                        try { canvas.setPointerCapture(event.pointerId); } catch { /* best effort */ }
                        host.schedulePaint();
                        return;
                    }
                }

                this.palmRejectedSingleTouch = false;
                this.singleTouchStartCoords = { x: event.clientX, y: event.clientY, time: Date.now() };
                this.lastSingleTouch = { x: event.clientX, y: event.clientY };
                this.singleTouchPanned = false;
            }
        } else if (this.touches.size === 2) {
            event.preventDefault();
            this.palmRejectedSingleTouch = false;
            this.singleTouchStartCoords = null;
            this.lastSingleTouch = null;
            this.singleTouchPanned = false;
            try { host.getCanvas().setPointerCapture(event.pointerId); } catch { /* best effort */ }
            host.navigation.startGesture();
        }
    }

    onTouchMove(event: PointerEvent, host: InputControllerHost): void {
        if (event.pointerType !== 'touch' || !this.touches.has(event.pointerId)) return;
        this.touches.set(event.pointerId, this.localTouch(event, host.getViewport()));

        if (this.touchSlideState && event.pointerId === this.touchSlideState.pointerId) {
            const rect = host.getCanvas().getBoundingClientRect();
            const zoom = host.getZoom();
            const scroll = host.getCurrentScroll();
            const docX = (event.clientX - rect.left + scroll.left) / zoom;
            const docY = (event.clientY - rect.top + scroll.top) / zoom;
            if (host.applyLinearSlide(this.touchSlideState.elementId, this.touchSlideState.startGeom, this.touchSlideState.segIdx, { x: docX, y: docY })) {
                this.touchSlideState.changed = true;
            }
            event.preventDefault();
            return;
        }

        if (this.touches.size === 1) {
            if (this.palmRejectedSingleTouch) {
                event.preventDefault();
                event.stopPropagation();
                return;
            }

            if (this.lastSingleTouch) {
                const dx = event.clientX - this.lastSingleTouch.x;
                const dy = event.clientY - this.lastSingleTouch.y;
                this.lastSingleTouch = { x: event.clientX, y: event.clientY };

                if (!this.singleTouchPanned) {
                    const totalDx = Math.abs(event.clientX - (this.singleTouchStartCoords?.x ?? event.clientX));
                    const totalDy = Math.abs(event.clientY - (this.singleTouchStartCoords?.y ?? event.clientY));
                    if (totalDx > 6 || totalDy > 6) {
                        this.singleTouchPanned = true;
                    }
                }

                if (this.singleTouchPanned) {
                    event.preventDefault();
                    if (host.getFocusedBoxId()) {
                        host.panFocusCamera(dx, dy);
                        return;
                    }
                    const scroller = host.getScroller();
                    scroller.scrollLeft -= dx;
                    scroller.scrollTop -= dy;
                    const now = performance.now();
                    const dt = Math.max(1, now - this.panSample.t);
                    this.panSample = {
                        t: now,
                        vx: 0.6 * (-dx / dt) + 0.4 * this.panSample.vx,
                        vy: 0.6 * (-dy / dt) + 0.4 * this.panSample.vy,
                    };
                }
            }
        } else if (this.touches.size >= 2) {
            event.preventDefault();
            this.singleTouchStartCoords = null;
            this.lastSingleTouch = null;
            host.navigation.updateGesture();
        }
    }

    onTouchEnd(event: PointerEvent, host: InputControllerHost): void {
        if (event.pointerType !== 'touch') return;
        if (host.isFocusMode() && !this.touches.has(event.pointerId)) return;
        if (this.touchSlideState && event.pointerId === this.touchSlideState.pointerId) {
            if (this.touchSlideState.changed) {
                host.commitLinearSlide(this.touchSlideState.snapshot);
            }
            this.touchSlideState = null;
            this.touches.delete(event.pointerId);
            event.preventDefault();
            return;
        }
        this.lastTouchEndTime = Date.now();
        this.lastTouchEndPos = { x: event.clientX, y: event.clientY };

        const start = this.singleTouchStartCoords;
        const wasPanned = this.singleTouchPanned;
        const wasPalmRejected = this.palmRejectedSingleTouch || host.shouldRejectTouch();
        this.singleTouchStartCoords = null;
        this.lastSingleTouch = null;
        this.singleTouchPanned = false;
        this.touches.delete(event.pointerId);

        if (this.touches.size === 0) {
            this.palmRejectedSingleTouch = false;
        }

        if (this.touches.size < 2) {
            const tapCenter = host.consumeTwoFingerTap(wasPalmRejected);
            if (tapCenter) {
                if (host.getFocusedBoxId()) host.navigation.resetView();
                else host.twoFingerTapToggle(tapCenter.x, tapCenter.y);
            } else {
                if (host.isGestureDirty()) host.navigation.commitZoom();
                else host.markRenderDirtyAndSchedulePaint();
            }
        }

        if (!host.getFocusedBoxId() && wasPanned && this.touches.size === 0 && !wasPalmRejected) {
            const age = performance.now() - this.panSample.t;
            if (age < 80 && Math.hypot(this.panSample.vx, this.panSample.vy) > 0.05) {
                host.startFling(this.panSample.vx, this.panSample.vy);
            }
        }
        const canvas = host.getCanvas();
        try { if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId); } catch { /* best effort */ }

        if (wasPalmRejected) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }

        if (start && !wasPanned && this.touches.size === 0) {
            const dx = Math.abs(event.clientX - start.x);
            const dy = Math.abs(event.clientY - start.y);
            const dt = Date.now() - start.time;
            if (dx < 12 && dy < 12 && dt < 400) {
                if (host.isPenEnabled()) {
                    host.dismissMenusOnDrawTap();
                    event.preventDefault();
                    event.stopPropagation();
                    return;
                }
                const hits = typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function'
                    ? document.elementsFromPoint(event.clientX, event.clientY)
                    : [];
                const hitBox = hits.some(el =>
                    el.classList?.contains('apolo-space-block')
                    || el.classList?.contains('apolo-box-handle')
                    || el.closest?.('.apolo-space-block') !== null
                );
                if (!hitBox) {
                    host.focusEditorAt(event.clientX, event.clientY);
                }
            }
        }
    }

    trackHoldToSnap(
        last: { x: number; y: number },
        zoom: number,
        onDwell: () => void,
        onPreviewCleared: () => void,
    ): void {
        const tolerance = HOLD_TO_SNAP_MOVE_TOLERANCE_PX / zoom;
        const anchor = this.dwellAnchor;
        if (anchor && Math.hypot(last.x - anchor.x, last.y - anchor.y) <= tolerance) return;

        this.dwellAnchor = last;
        if (this.snapPreview) {
            this.snapPreview = null;
            onPreviewCleared();
        }
        if (this.dwellTimer !== null) clearTimeout(this.dwellTimer);
        this.dwellTimer = setTimeout(onDwell, HOLD_TO_SNAP_DWELL_MS);
    }

    onHoldToSnapDwell(host: {
        isDestroyed(): boolean;
        hasActiveStroke(): boolean;
        isHoldToSnapActive(): boolean;
        classifyActivePoints(): RecognizedShape | null;
        schedulePaint(): void;
    }): void {
        this.dwellTimer = null;
        if (host.isDestroyed() || !host.hasActiveStroke() || !host.isHoldToSnapActive()) return;
        const recognized = host.classifyActivePoints();
        if (!recognized) return;
        this.snapPreview = recognized;
        try {
            (navigator as Navigator | undefined)?.vibrate?.(12);
        } catch { /* haptics are best effort */ }
        host.schedulePaint();
    }

    clearHoldToSnap(): void {
        if (this.dwellTimer !== null) {
            clearTimeout(this.dwellTimer);
            this.dwellTimer = null;
        }
        this.dwellAnchor = null;
        this.snapPreview = null;
    }

    scheduleDwellTimer(delayMs: number, onDwell: () => void): void {
        this.clearDwellTimer();
        this.penDwellTimer = setTimeout(() => {
            this.penDwellTimer = 0;
            onDwell();
        }, delayMs) as unknown as number;
    }

    clearDwellTimer(): void {
        if (this.penDwellTimer) {
            clearTimeout(this.penDwellTimer);
            this.penDwellTimer = 0;
        }
    }

    isTapGesture(start: Point, end: Point, slopPx = 6): boolean {
        return Math.hypot(end.x - start.x, end.y - start.y) < slopPx;
    }

    isScribble(points: readonly Point[]): boolean {
        if (points.length < 10) return false;
        const threshold = 18;
        let reversals = 0;
        let prevSign = 0;
        for (let i = 2; i < points.length; i++) {
            const dx = points[i].x - points[i - 1].x;
            if (Math.abs(dx) > threshold) {
                const sign = dx > 0 ? 1 : -1;
                if (prevSign !== 0 && sign !== prevSign) reversals++;
                prevSign = sign;
            }
        }
        if (reversals >= 4) {
            let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
            for (const p of points) {
                if (p.x < minX) minX = p.x;
                if (p.x > maxX) maxX = p.x;
                if (p.y < minY) minY = p.y;
                if (p.y > maxY) maxY = p.y;
            }
            return (maxX - minX) < 250 && (maxY - minY) < 180;
        }
        return false;
    }

    destroy(): void {
        this.clearHoldToSnap();
        this.clearDwellTimer();
        this.clearTouches();
    }
}
