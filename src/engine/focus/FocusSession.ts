import type { FocusBookmark } from '../../ui/FocusView.ts';
import type { FocusView } from '../../ui/FocusView.ts';
import { easeOutCubic, focusTransform } from '../ViewportMath.ts';

export interface FocusCameraState {
    zoom: number;
    panX: number;
    panY: number;
}

export interface FocusBackgroundSnapshot {
    updatedAt: number;
    zoom: number;
    scrollTop: number;
    scrollLeft: number;
    width: number;
    height: number;
    dark: boolean;
}

/**
 * Manages Focus mode session state: active FocusView/boxId, per-box camera bookmarks,
 * editor scroll restoration, frozen background preview reuse, and transition memory accounting.
 */
export class FocusSession {
    view: FocusView | null = null;
    boxId: string | null = null;
    camera: FocusCameraState = { zoom: 1, panX: 0, panY: 0 };
    initialBottom = 0;
    wasPenEnabled = true;
    scroll = { top: 0, left: 0 };
    zoomTarget: number | null = null;
    noteInkPreview: HTMLElement | null = null;
    backgroundState: FocusBackgroundSnapshot | null = null;
    backgroundBytes = 0;
    transitionBytes = 0;
    readonly bookmarks = new Map<string, FocusBookmark>();

    get isActive(): boolean {
        return this.view !== null;
    }

    canReuseBackground(current: FocusBackgroundSnapshot): boolean {
        const s = this.backgroundState;
        if (!s || !this.noteInkPreview) return false;
        return (
            current.updatedAt === s.updatedAt
            && current.zoom === s.zoom
            && current.scrollTop === s.scrollTop
            && current.scrollLeft === s.scrollLeft
            && current.width === s.width
            && current.height === s.height
            && current.dark === s.dark
        );
    }

    clearPreview(): void {
        this.noteInkPreview?.remove();
        this.noteInkPreview = null;
        this.backgroundState = null;
        this.backgroundBytes = 0;
    }

    restoreFrozenInk(preview: HTMLElement, target: HTMLCanvasElement): boolean {
        const copies = preview.querySelectorAll('canvas');
        if (copies.length === 0) return false;
        const ctx = target.getContext('2d');
        if (!ctx) return false;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, target.width, target.height);
        for (const copy of Array.from(copies)) {
            if (copy.width > 0 && copy.height > 0) {
                ctx.drawImage(copy, 0, 0, target.width, target.height);
            }
        }
        ctx.restore();
        return true;
    }

    animateZoom(
        target: number,
        onApplyCamera: () => void,
        setAnimRaf: (id: number) => void,
    ): void {
        const view = this.view;
        if (!view) return;
        const initial = { ...this.camera };
        const center = { x: 0, y: 0 };
        const goal = focusTransform(initial, target / initial.zoom, center).zoom;
        const started = performance.now();
        this.zoomTarget = goal;
        const tick = (time: number) => {
            if (view !== this.view) return;
            const t = view.canAnimate ? Math.min(1, (time - started) / 190) : 1;
            const z = initial.zoom + (goal - initial.zoom) * easeOutCubic(t);
            this.camera = focusTransform(initial, z / initial.zoom, center);
            onApplyCamera();
            setAnimRaf(t < 1 ? requestAnimationFrame(tick) : 0);
            if (t >= 1) this.zoomTarget = null;
        };
        tick(started);
    }

    destroy(): void {
        this.clearPreview();
        this.view?.destroy();
        this.view = null;
        this.boxId = null;
        this.zoomTarget = null;
        this.transitionBytes = 0;
        this.bookmarks.clear();
    }
}
