import {
    clampZoom,
    easeOutCubic,
    flingStep,
    focalScroll,
    type FlingState,
} from '../ViewportMath.ts';

export interface CameraMotionCallbacks {
    getScroll(): { left: number; top: number };
    setScroll(left: number, top: number): void;
    onZoomStep(zoom: number, live: boolean): void;
    onZoomCommit(): void;
}

/**
 * Pure camera/motion controller for the editor surface:
 * manages zoom level, screen <-> document projection, focal scroll,
 * animated zoom transitions, fling inertia, and timer/RAF cleanup.
 */
export class CameraController {
    zoom = 1;
    lastAppliedZoom = 1;
    gestureDirty = false;
    private zoomAnimRaf = 0;
    private flingRaf = 0;
    private wheelCommitTimer = 0;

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

    computeFocalScroll(worldX: number, worldY: number, focalX: number, focalY: number, zoom = this.zoom): { left: number; top: number } {
        return {
            left: Math.max(0, worldX * zoom - focalX),
            top: Math.max(0, worldY * zoom - focalY),
        };
    }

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
        callbacks: CameraMotionCallbacks,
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
            callbacks.setScroll(focalScroll(worldX, focalX, z, Infinity), focalScroll(worldY, focalY, z, Infinity));
            if (t < 1) {
                this.zoomAnimRaf = requestAnimationFrame(step);
            } else {
                this.zoomAnimRaf = 0;
                callbacks.onZoomStep(goal, true);
                callbacks.setScroll(focalScroll(worldX, focalX, goal, Infinity), focalScroll(worldY, focalY, goal, Infinity));
                callbacks.onZoomCommit();
            }
        };
        this.zoomAnimRaf = requestAnimationFrame(step);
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

    destroy(): void {
        this.cancelMotion();
        this.clearWheelCommitTimer();
    }
}
