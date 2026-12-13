import { TabletMetrics } from '../../diagnostics/TabletMetrics.ts';
import type { Editor } from 'obsidian';
import type { EditorView } from '@codemirror/view';
import type { CameraController } from '../camera/CameraController.ts';
import type { FocusSession, FocusSessionHost } from '../focus/FocusSession.ts';
import type { InputController } from '../input/InputController.ts';
import type { InkRenderer, InkRendererHost } from '../render/InkRenderer.ts';
import type { DocumentSession, DocumentSessionHost } from '../document/DocumentSession.ts';
import type { EditorAdapter } from '../editor/EditorAdapter.ts';
import { clampZoom } from '../ViewportMath.ts';
import type { CanvasControllerOptions } from '../CanvasOptions.ts';
import type { CanvasUI } from '../ui/CanvasUI.ts';
import type { BoxController } from '../boxes/BoxController.ts';
import type { DrawingSession } from '../input/DrawingSession.ts';

interface CanvasNavigationPorts {
    readonly focus: Pick<FocusSession, 'animateZoomForHost' | 'applyCamera' | 'boxId' | 'camera' | 'view' | 'zoomTarget'>;
    getSizerElement(): HTMLElement | null;
    readonly scroller: HTMLElement;
    readonly layer: HTMLElement;
    getDocHost(): DocumentSessionHost;
    readonly editor: Editor | undefined;
    frame: number;
    getRendererHost(): InkRendererHost;
    readonly currentScrollLeft: number;
    readonly currentScrollTop: number;
    readonly zoom: number;
    readonly metrics: TabletMetrics | undefined;
    readonly options: CanvasControllerOptions;
    schedulePaint(): void;
    readonly viewport: HTMLElement;
    getFocusHost(): FocusSessionHost;
    readonly camera: Pick<CameraController,
        | 'animateFitBox' | 'animateZoomTo' | 'applyContentZoom' | 'applyFocalScroll' | 'beginLiveTransform'
        | 'cancelMotion' | 'computeEditorWheelZoom' | 'computeFocusWheel' | 'computeScrollLimits'
        | 'computeStepZoom' | 'computeTwoFingerTapTarget' | 'endLiveTransform' | 'gestureDirty'
        | 'isLiveTransforming' | 'scheduleWheelCommit' | 'startFling' | 'startGesture' | 'updateGesture'
        | 'updateLiveTransform' | 'zoom'
    >;
    readonly boxes: Pick<BoxController, 'requestCmMeasure'>;
    readonly editorAdapter: Pick<EditorAdapter, 'blockPositionCache'>;
    readonly docSession: Pick<DocumentSession, 'rebuildIndex'>;
    readonly renderer: Pick<InkRenderer, 'lastPaintState' | 'paint' | 'renderDirty'>;
    readonly ui: Pick<CanvasUI, 'lassoMenu' | 'zoomPill'>;
    readonly drawing: Pick<DrawingSession, 'activeStart'>;
    readonly gestureInput: Pick<InputController, 'touches'>;
}

export class CanvasNavigation {
    private readonly deps: CanvasNavigationPorts;

    constructor(deps: CanvasNavigationPorts) {
        this.deps = deps;
    }

    applyContentZoom(live = false): void {
        if (this.deps.focus.view) return;
        const sizer = this.deps.getSizerElement();
        if (!sizer) return;
        this.deps.camera.applyContentZoom(sizer, this.deps.scroller, live, () => this.deps.boxes.requestCmMeasure());
    }

    /** Expensive, once-per-gesture work: caches, spatial index, CodeMirror measure, crisp re-raster. */
    commitZoom(): void {
        this.deps.camera.gestureDirty = false;
        this.deps.camera.endLiveTransform(this.deps.layer);
        this.deps.editorAdapter.blockPositionCache.clear();
        this.deps.docSession.rebuildIndex(this.deps.getDocHost());
        const cm = (this.deps.editor as any)?.cm as EditorView | undefined;
        cm?.requestMeasure?.();
        this.deps.renderer.renderDirty = true;
        if (this.deps.frame) { cancelAnimationFrame(this.deps.frame); this.deps.frame = 0; }
        this.deps.renderer.paint(this.deps.getRendererHost());
    }

    /** Max scroll from the real sizer size (works for any zoom). */
    private scrollLimits(): { x: number; y: number } {
        return this.deps.camera.computeScrollLimits(
            this.deps.scroller.scrollWidth,
            this.deps.scroller.scrollHeight,
            this.deps.scroller.clientWidth,
            this.deps.scroller.clientHeight,
        );
    }

    cancelMotion(): void {
        this.deps.focus.zoomTarget = null;
        this.deps.camera.cancelMotion(() => this.commitZoom());
    }

    /** Smooth animated zoom around a screen focal point (scroller-local px). */
    private animateZoomTo(target: number, focalX: number, focalY: number, durationMs = 220): void {
        this.deps.camera.animateZoomTo(
            target,
            focalX,
            focalY,
            {
                getScroll: () => ({ left: this.deps.currentScrollLeft, top: this.deps.currentScrollTop }),
                setScroll: (left, top) => {
                    this.deps.scroller.scrollLeft = left;
                    this.deps.scroller.scrollTop = top;
                },
                onZoomStep: (z, live) => this.setZoomLevel(z, live),
                onZoomCommit: () => this.commitZoom(),
                scrollLimits: () => this.scrollLimits(),
            },
            durationMs,
        );
    }

    startFling(vx: number, vy: number): void {
        this.deps.camera.startFling(
            vx,
            vy,
            () => ({ left: this.deps.scroller.scrollLeft, top: this.deps.scroller.scrollTop }),
            (left, top) => {
                this.deps.scroller.scrollLeft = left;
                this.deps.scroller.scrollTop = top;
            },
        );
    }

    /** Two-finger tap: back to 100% if zoomed, otherwise fit the box under the fingers. */
    twoFingerTapToggle(cx: number, cy: number): void {
        const scrollerRect = this.deps.scroller.getBoundingClientRect();
        const boxEls = Array.from(this.deps.scroller.querySelectorAll<HTMLElement>('.apolo-space-block, [data-apolo-space], [data-apolo-space-id]'));
        const boxes = boxEls.map(el => {
            const r = el.getBoundingClientRect();
            return { left: r.left, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
        });
        const target = this.deps.camera.computeTwoFingerTapTarget(
            cx,
            cy,
            {
                left: scrollerRect.left,
                top: scrollerRect.top,
                clientWidth: this.deps.scroller.clientWidth,
                clientHeight: this.deps.scroller.clientHeight,
            },
            this.deps.currentScrollLeft,
            this.deps.currentScrollTop,
            boxes,
        );
        if (target.kind === 'reset') {
            this.animateZoomTo(1, cx, cy);
        } else if (target.kind === 'zoom-point') {
            this.animateZoomTo(target.targetZoom, target.cx, target.cy);
        } else {
            this.deps.camera.animateFitBox(
                target.targetZoom,
                target.worldX,
                target.worldY,
                target.focalX,
                target.focalY,
                {
                    getScroll: () => ({ left: this.deps.currentScrollLeft, top: this.deps.currentScrollTop }),
                    setScroll: (left, top) => {
                        this.deps.scroller.scrollLeft = left;
                        this.deps.scroller.scrollTop = top;
                    },
                    onZoomStep: (z, live) => this.setZoomLevel(z, live),
                    onZoomCommit: () => this.commitZoom(),
                    scrollLimits: () => this.scrollLimits(),
                },
                240,
            );
        }
    }

    private setZoomLevel(newZoom: number, live = false): void {
        const clampedZoom = clampZoom(newZoom);
        if (Math.abs(clampedZoom - this.deps.zoom) < 0.001) return;
        if (live) {
            if (!this.deps.camera.isLiveTransforming) {
                if (this.deps.frame) { cancelAnimationFrame(this.deps.frame); this.deps.frame = 0; }
                if (this.deps.renderer.renderDirty) this.deps.renderer.paint(this.deps.getRendererHost());
                this.deps.camera.beginLiveTransform(this.deps.layer, this.deps.getSizerElement(), this.deps.scroller, this.deps.renderer.lastPaintState ?? { zoom: this.deps.zoom, sx: this.deps.currentScrollLeft, sy: this.deps.currentScrollTop });
            }
        }
        this.deps.metrics?.mark('zoom');
        this.deps.camera.zoom = clampedZoom;
        this.applyContentZoom(live);
        if (live) {
            this.deps.camera.updateLiveTransform(this.deps.layer);
        } else {
            this.deps.camera.endLiveTransform(this.deps.layer);
        }
        if (!live) {
            this.deps.editorAdapter.blockPositionCache.clear();
            this.deps.docSession.rebuildIndex(this.deps.getDocHost());
        }
        this.deps.ui.zoomPill?.setZoom(this.deps.zoom);
        this.deps.options.eventBus?.emit('zoom:changed', this.deps.zoom);
        this.deps.renderer.renderDirty = true;
        this.deps.schedulePaint();
        this.deps.ui.lassoMenu?.updateViewport(this.deps.zoom, this.deps.currentScrollLeft, this.deps.currentScrollTop);
    }

    readonly onWheel = (event: WheelEvent): void => {
        if (this.deps.focus.view) {
            event.preventDefault();
            this.cancelMotion();
            if (this.deps.drawing.activeStart) return;
            const rect = this.deps.viewport.getBoundingClientRect();
            this.deps.focus.camera = this.deps.camera.computeFocusWheel(
                this.deps.focus.camera,
                event.deltaX,
                event.deltaY,
                event.ctrlKey || event.metaKey,
                {
                    x: event.clientX - rect.left - rect.width / 2,
                    y: event.clientY - rect.top - rect.height / 2,
                },
            );
            this.deps.focus.applyCamera(this.deps.getFocusHost());
            return;
        }
        if (event.ctrlKey || event.metaKey) {
            event.preventDefault();
            this.cancelMotion();
            const rect = this.deps.scroller.getBoundingClientRect();
            const mouseX = event.clientX - rect.left;
            const mouseY = event.clientY - rect.top;
            const res = this.deps.camera.computeEditorWheelZoom(
                event.deltaY,
                mouseX,
                mouseY,
                this.deps.currentScrollLeft,
                this.deps.currentScrollTop,
            );
            if (!res) return;

            this.deps.camera.gestureDirty = true;
            this.setZoomLevel(res.newZoom, true);
            this.deps.camera.applyFocalScroll(this.deps.scroller, res.worldX, res.worldY, mouseX, mouseY);
            this.deps.camera.scheduleWheelCommit(120, () => this.commitZoom());
        }
    };

    stepZoom(dir: number): void {
        if (this.deps.focus.view) {
            this.deps.focus.animateZoomForHost((this.deps.focus.zoomTarget ?? this.deps.focus.camera.zoom) * 1.25 ** dir, this.deps.getFocusHost());
            return;
        }
        const nextLevel = this.deps.camera.computeStepZoom(dir);
        if (nextLevel === null) return;
        this.cancelMotion();
        this.animateZoomTo(nextLevel, this.deps.scroller.clientWidth / 2, this.deps.scroller.clientHeight / 2);
    }

    resetView(): void {
        if (this.deps.focus.view) {
            this.deps.focus.animateZoomForHost(1, this.deps.getFocusHost());
            return;
        }
        this.setZoomLevel(1.0);
    }

    startGesture(): void {
        const points = Array.from(this.deps.gestureInput.touches.values());
        if (points.length < 2) return;
        this.deps.camera.startGesture(
            points[0],
            points[1],
            this.deps.currentScrollLeft,
            this.deps.currentScrollTop,
            this.deps.focus.camera,
        );
    }

    updateGesture(): void {
        const points = Array.from(this.deps.gestureInput.touches.values());
        if (points.length < 2) return;
        const vp = this.deps.viewport;
        const res = this.deps.camera.updateGesture(
            points[0],
            points[1],
            this.deps.currentScrollLeft,
            this.deps.currentScrollTop,
            vp.clientWidth,
            vp.clientHeight,
            Boolean(this.deps.focus.boxId),
            this.deps.focus.camera,
        );
        if (res.kind === 'none') return;
        if (res.kind === 'focus') {
            this.deps.focus.camera = res.camera;
            this.deps.focus.applyCamera(this.deps.getFocusHost());
            return;
        }
        if (res.zoomChanged) {
            this.deps.camera.gestureDirty = true;
            this.setZoomLevel(res.newZoom, true);
        }
        if (this.deps.zoom > 1.0) {
            this.deps.camera.applyFocalScroll(this.deps.scroller, res.worldX, res.worldY, res.centerX, res.centerY);
        } else {
            const maxScrollX = Math.max(0, this.deps.scroller.scrollWidth - this.deps.scroller.clientWidth);
            const maxScrollY = Math.max(0, this.deps.scroller.scrollHeight - this.deps.scroller.clientHeight);
            this.deps.scroller.scrollLeft = Math.max(0, Math.min(maxScrollX, this.deps.scroller.scrollLeft - res.deltaX));
            this.deps.scroller.scrollTop = Math.max(0, Math.min(maxScrollY, this.deps.scroller.scrollTop - res.deltaY));
        }
    }
}
