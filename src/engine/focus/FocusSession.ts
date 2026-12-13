import { FocusView, type FocusBookmark } from '../../ui/FocusView.ts';
import type { ToolbarSlot } from '../../core/types.ts';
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

export interface FocusSessionMetrics {
    time<T>(name: 'focusEnter' | 'focusExit', fn: () => T): T;
    finish(name: 'freeze', start: number): void;
    mark(event: 'focus' | 'pan' | 'zoom'): void;
    onFocusEntry(): void;
}

export interface FocusSessionHost {
    readonly surface: {
        readonly scroller: HTMLElement;
        readonly uiRoot: HTMLElement;
        readonly layer: HTMLElement;
        readonly canvas: HTMLCanvasElement;
        readonly freezeSources: readonly HTMLCanvasElement[];
    };
    isReadonly(): boolean;
    isDestroyed(): boolean;
    hasActiveStroke(): boolean;
    getNoteZoom(): number;
    getCurrentZoom(): number;
    getCurrentScroll(): { left: number; top: number };
    getLayerCopyBytes(): number;
    getDocumentUpdatedAt(): number;
    isDarkTheme(): boolean;
    findSpaceElementById(boxId: string): HTMLElement | null;
    getInitialBoxHeight(boxId: string, source: HTMLElement): number;
    getStoredBoxHeight(boxId: string): number;
    getBoxInkBottom(boxId: string): number;
    getToolbarSlot(): ToolbarSlot;
    getPenEnabled(): boolean;
    setSurfacePen(value: boolean): void;
    isBoxMenuOpen(): boolean;
    hideBoxMenu(): void;
    openBoxMenuFor(boxId: string, anchor: HTMLElement): void;
    isEstucheOpen(): boolean;
    closeEstuche(): void;
    shouldCommitActiveStrokeOnExit(): boolean;
    commitActiveStroke(): void;
    onCanvasContextMenu: (event: MouseEvent) => void;
    cancelMotion(): void;
    clearWheelCommitTimer(): void;
    clearSurfaceInteraction(): void;
    readonly history: { markFocusBoundary(): void; clearFocusBoundary(): void };
    readonly availability: { canUndo(): boolean; canRedo(): boolean };
    setToolbarFocusBounds(bounds: HTMLElement | null): void;
    setToolbarHistory(canUndo: boolean, canRedo: boolean): void;
    recalculateToolbarLayout(): void;
    setZoomPill(zoom: number): void;
    updateLassoMenuViewport(zoom: number, scrollLeft: number, scrollTop: number): void;
    setZoomAnimRaf(raf: number): void;
    markRenderDirty(dirty: boolean): void;
    schedulePaint(): void;
    paint(): void;
    resize(): void;
    rebuildIndex(): void;
    clearBlockPositionCache(): void;
    onBoxHeightGrown(boxId: string, neededHeight: number): void;
    flushPersistence(): void;
    metrics?: FocusSessionMetrics;
}

/**
 * Manages Focus mode session state and lifecycle (Phase 3.2):
 * active FocusView/boxId, per-box camera bookmarks, editor scroll restoration,
 * frozen background preview reuse, Escape key handling, and transition memory accounting.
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

    private escListener: ((event: KeyboardEvent) => void) | null = null;

    get isActive(): boolean {
        return this.view !== null;
    }

    get totalMemoryBytes(): number {
        return this.transitionBytes + this.backgroundBytes;
    }

    clearBookmarks(): void {
        this.bookmarks.clear();
    }

    private detachEscListener(): void {
        if (this.escListener && typeof window !== 'undefined') {
            window.removeEventListener('keydown', this.escListener, true);
        }
        this.escListener = null;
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

    /** Keep committed ink visible while the interactive canvases change parent and size. */
    freezeInk(parent: HTMLElement, host: FocusSessionHost): HTMLElement {
        const start = host.metrics ? performance.now() : 0;
        const layer = host.surface.layer;
        const preview = document.createElement('div');
        preview.className = layer.className;
        preview.setAttribute('aria-hidden', 'true');
        preview.style.cssText = layer.style.cssText;
        preview.style.pointerEvents = 'none';
        for (const src of host.surface.freezeSources) {
            const copy = document.createElement('canvas');
            copy.className = src.className;
            copy.style.cssText = src.style.cssText;
            copy.width = src.width;
            copy.height = src.height;
            if (src.width && src.height) copy.getContext('2d')?.drawImage(src, 0, 0);
            preview.appendChild(copy);
        }
        parent.appendChild(preview);
        host.metrics?.finish('freeze', start);
        return preview;
    }

    open(boxId: string, host: FocusSessionHost): void {
        if (host.metrics) return host.metrics.time('focusEnter', () => this.openInner(boxId, host));
        return this.openInner(boxId, host);
    }

    private openInner(boxId: string, host: FocusSessionHost): void {
        if (host.isReadonly() || this.view || host.hasActiveStroke() || host.isDestroyed()) return;
        const source = host.findSpaceElementById(boxId);
        if (!source) return;
        host.cancelMotion();
        host.clearWheelCommitTimer();
        host.hideBoxMenu();
        host.closeEstuche();
        host.clearSurfaceInteraction();

        const scroller = host.surface.scroller;
        this.scroll = { top: scroller.scrollTop, left: scroller.scrollLeft };
        host.history.markFocusBoundary();
        this.wasPenEnabled = host.getPenEnabled();
        if (!this.wasPenEnabled) host.setSurfacePen(true);

        const width = Math.max(1, source.getBoundingClientRect().width / host.getNoteZoom() || source.offsetWidth);
        const height = host.getInitialBoxHeight(boxId, source);
        this.boxId = boxId;
        const view = new FocusView(
            source,
            width,
            height,
            host.getToolbarSlot(),
            () => this.leave(host),
            () => this.layout(host),
            this.bookmarks.get(boxId),
        );
        if (host.metrics) {
            host.metrics.onFocusEntry();
            host.metrics.mark('focus');
        }
        this.view = view;
        this.initialBottom = host.getBoxInkBottom(boxId);

        view.settings.addEventListener('click', () => {
            if (host.isBoxMenuOpen()) host.hideBoxMenu();
            else host.openBoxMenuFor(boxId, view.settings);
        });

        this.camera = view.projection.camera;
        if (view.canAnimate) {
            this.noteInkPreview = this.freezeInk(scroller, host);
            this.backgroundBytes = host.getLayerCopyBytes();
            this.backgroundState = this.noteInkPreview ? {
                updatedAt: host.getDocumentUpdatedAt(),
                zoom: host.getCurrentZoom(),
                scrollTop: this.scroll.top,
                scrollLeft: this.scroll.left,
                width: scroller.clientWidth,
                height: scroller.clientHeight,
                dark: host.isDarkTheme(),
            } : null;
        } else {
            this.backgroundState = null;
        }

        view.viewport.appendChild(host.surface.layer);
        host.surface.uiRoot.classList.add('is-apolo-focusing');
        host.setToolbarFocusBounds(view.bounds);
        host.setToolbarHistory(false, false);

        host.surface.canvas.addEventListener('contextmenu', host.onCanvasContextMenu, true);
        this.detachEscListener();
        this.escListener = (event: KeyboardEvent) => this.handleEscKey(event, host);
        if (typeof window !== 'undefined') {
            window.addEventListener('keydown', this.escListener, true);
        }

        this.layout(host);
        host.rebuildIndex();
        host.paint();
    }

    handleEscKey(event: KeyboardEvent, host: FocusSessionHost): void {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        if (host.isBoxMenuOpen()) host.hideBoxMenu();
        else if (host.isEstucheOpen()) host.closeEstuche();
        else this.leave(host);
    }

    applyCamera(host: FocusSessionHost): void {
        const view = this.view;
        if (!view) return;
        host.metrics?.mark(this.camera.zoom === view.projection.camera.zoom ? 'pan' : 'zoom');
        this.camera = view.project(this.camera).camera;
        host.setZoomPill(this.camera.zoom);
        const scroll = host.getCurrentScroll();
        host.updateLassoMenuViewport(host.getCurrentZoom(), scroll.left, scroll.top);
        host.markRenderDirty(true);
        host.schedulePaint();
    }

    animateZoomForHost(target: number, host: FocusSessionHost): void {
        if (!this.view || host.hasActiveStroke()) return;
        host.cancelMotion();
        this.animateZoom(
            target,
            () => this.applyCamera(host),
            (raf) => host.setZoomAnimRaf(raf),
        );
    }

    reserveSpace(bottom: number, host: FocusSessionHost): void {
        const view = this.view;
        if (!view) return;
        const oldHeight = view.height;
        view.reserveSpace(bottom);
        if (view.height === oldHeight) return;
        this.camera.panY += (view.height - oldHeight) * host.getCurrentZoom() / 2;
        this.applyCamera(host);
    }

    layout(host: FocusSessionHost): void {
        if (!this.view || host.isDestroyed()) return;
        host.cancelMotion();
        const bookmark = this.view.bookmark();
        this.view.reserveSpace(0);
        this.camera = this.view.restoreCamera(bookmark);
        host.recalculateToolbarLayout();
        this.applyCamera(host);
        host.resize();
    }

    leave(host: FocusSessionHost): void {
        if (!this.view || !this.boxId) return;
        host.cancelMotion();
        this.close(true, host);
    }

    close(animate: boolean, host: FocusSessionHost): void {
        if (host.metrics && this.view) return host.metrics.time('focusExit', () => this.closeInner(animate, host));
        return this.closeInner(animate, host);
    }

    private closeInner(animate: boolean, host: FocusSessionHost): void {
        const view = this.view;
        if (!view) return;
        host.cancelMotion();
        host.metrics?.mark('focus');
        if (this.boxId) this.bookmarks.set(this.boxId, view.bookmark());
        if (host.shouldCommitActiveStrokeOnExit()) host.commitActiveStroke();
        host.hideBoxMenu();

        const id = this.boxId;
        let boxHeightChanged = false;
        if (id) {
            const bottom = host.getBoxInkBottom(id);
            const needed = Math.min(3000, Math.ceil(bottom + 24));
            const previous = host.getStoredBoxHeight(id);
            if (bottom > this.initialBottom && bottom > previous && needed > previous) {
                boxHeightChanged = true;
                host.onBoxHeightGrown(id, needed);
            }
        }

        host.clearSurfaceInteraction();
        host.closeEstuche();
        this.detachEscListener();
        host.surface.canvas.removeEventListener('contextmenu', host.onCanvasContextMenu, true);

        const scroller = host.surface.scroller;
        const fade = animate && view.canAnimate;
        const canReuseBackground = !boxHeightChanged && this.canReuseBackground({
            updatedAt: host.getDocumentUpdatedAt(),
            zoom: host.getCurrentZoom(),
            scrollTop: this.scroll.top,
            scrollLeft: this.scroll.left,
            width: scroller.clientWidth,
            height: scroller.clientHeight,
            dark: host.isDarkTheme(),
        });
        const reusablePreview = canReuseBackground ? this.noteInkPreview : null;
        if (!canReuseBackground) {
            this.noteInkPreview?.remove();
        }
        this.noteInkPreview = null;
        this.backgroundState = null;
        this.backgroundBytes = 0;

        const exitBytes = fade ? host.getLayerCopyBytes() : 0;
        if (fade) {
            this.freezeInk(view.viewport, host);
            this.transitionBytes += exitBytes;
        }

        scroller.appendChild(host.surface.layer);
        this.view = null;
        this.boxId = null;
        host.history.clearFocusBoundary();
        if (!fade) view.destroy();

        host.surface.uiRoot.classList.remove('is-apolo-focusing');
        host.setToolbarFocusBounds(null);
        host.setToolbarHistory(host.availability.canUndo(), host.availability.canRedo());
        if (!this.wasPenEnabled) host.setSurfacePen(false);
        host.setZoomPill(host.getNoteZoom());
        host.clearBlockPositionCache();
        host.resize();
        scroller.scrollTop = this.scroll.top;
        scroller.scrollLeft = this.scroll.left;
        host.rebuildIndex();

        if (reusablePreview && this.restoreFrozenInk(reusablePreview, host.surface.canvas)) {
            reusablePreview.remove();
            host.markRenderDirty(false);
        } else {
            reusablePreview?.remove();
            host.markRenderDirty(true);
            host.paint();
        }

        if (fade) {
            const rect = id ? host.findSpaceElementById(id)?.getBoundingClientRect() : undefined;
            view.leave(rect, () => {
                this.transitionBytes -= exitBytes;
                view.destroy();
            });
        }
        host.flushPersistence();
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
        this.detachEscListener();
        this.clearPreview();
        this.view?.destroy();
        this.view = null;
        this.boxId = null;
        this.zoomTarget = null;
        this.transitionBytes = 0;
        this.bookmarks.clear();
    }
}
