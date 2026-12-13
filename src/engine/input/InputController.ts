import type { Point } from '../../core/types.ts';

export interface TouchGesturePoint {
    x: number;
    y: number;
}

/**
 * Pure input/gesture state & classification helper:
 * tracks multi-touch pan/pinch, barrel button latching, hold-to-snap dwell timer,
 * tap vs drag classification, and scribble-to-erase detection without touching storage.
 */
export class InputController {
    readonly touches = new Map<number, TouchGesturePoint>();
    gestureDistance = 0;
    gestureStartTime = 0;
    gestureStartZoom = 1;
    lastSingleTouch: { x: number; y: number } | null = null;
    singleTouchStartCoords: { x: number; y: number; time: number } | null = null;
    singleTouchPanned = false;
    touchSlideState: { startX: number; startY: number; active: boolean } | null = null;
    barrelActive = false;
    barrelEraseSession = false;
    barrelSegmentSlideLatched = false;
    lastPointerDownTime = 0;
    pointerDownStartPos: { x: number; y: number } | null = null;
    private penDwellTimer = 0;

    clearTouches(): void {
        this.touches.clear();
        this.gestureDistance = 0;
        this.gestureStartTime = 0;
        this.lastSingleTouch = null;
        this.singleTouchStartCoords = null;
        this.singleTouchPanned = false;
        this.touchSlideState = null;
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
        this.clearDwellTimer();
        this.clearTouches();
    }
}
