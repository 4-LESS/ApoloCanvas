import type { FocusBookmark } from '../../ui/FocusView.ts';
import type { FocusView } from '../../ui/FocusView.ts';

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
