import { TabletMetrics } from '../../diagnostics/TabletMetrics.ts';
import type { BoundingBox, CanvasElement, Point, ShapeElement, StrokeElement, StrokeStyle } from '../../core/types.ts';
import { PointBuffer } from '../input/PointBuffer.ts';
import { computeStraightLinePoints, type LiveBakeState } from '../PatternedStrokeRenderer.ts';
import {
    type SnapPortHit,
    linearPathHit,
    computeSmartAlignmentGuides,
    computePointAlignmentGuides,
    findClosestLinearSegment,
    type SnapTargetBounds,
    buildBlobGeometryFromPoints,
    getShapePlugin,
    refreshShapeElementBounds,
} from '../shapes/index.ts';
import type { FocusSession } from '../focus/FocusSession.ts';
import type { InputController } from '../input/InputController.ts';
import type { InkRenderer } from '../render/InkRenderer.ts';
import { DocumentSession, type DocumentSessionHost, type HistorySnapshot } from '../document/DocumentSession.ts';
import { ShapeRecognizer, type RecognizedShape } from '../../tools/ShapeRecognizer.ts';
import { Predictor } from '../input/Predictor.ts';
import { isStylusHoverBarrel } from '../input/StylusCapabilities.ts';
import { smoothPressure } from '../input/PressureCurve.ts';
import type { BoxRegistry } from '../../core/BoxRegistry.ts';
import {
    type DocumentContentBounds,
    isInkAllowedAt,
    isScreenPointForbidden,
    sanitizeNormalizedPoint,
    snapNormalizedPoint,
    DEFAULT_INK_LIMITS,
    splitStrokeIntoValidRuns,
} from '../anchoring/InkBoundary.ts';
import type { CanvasControllerOptions, Anchor } from '../CanvasOptions.ts';
import type { ToolController } from '../tools/ToolController.ts';
import type { CanvasUI } from '../ui/CanvasUI.ts';
import type { BoxController } from '../boxes/BoxController.ts';
import type { ShapeInteraction } from '../shapes/ShapeInteraction.ts';
import type { CanvasNavigation } from '../camera/CanvasNavigation.ts';

interface DrawingSessionPorts {
    isEventInUiControl(event: Event): boolean;
    readonly boxRegistry: BoxRegistry;
    updateDebugHud(e: PointerEvent | MouseEvent, context?: string): void;
    isPenBarrelEvent(e: PointerEvent | MouseEvent): boolean;
    getDocHost(): DocumentSessionHost;
    readonly currentScrollLeft: number;
    readonly zoom: number;
    readonly currentScrollTop: number;
    schedulePaint(): void;
    getDocumentContentBounds(): DocumentContentBounds;
    anchorAt(docX: number, docY: number): Anchor;
    readonly metrics: TabletMetrics | undefined;
    readonly surfaceElements: CanvasElement[];
    getElementDocBounds(element: CanvasElement): BoundingBox;
    readonly options: CanvasControllerOptions;
    readonly pageId: string;
    getElementAnchorGeometry(blockId: string, anchorText?: string): { originX: number; scaleWidth: number; originY: number; boxHeight: number; isBox: boolean };
    getOrCreateStrokeCache(el: StrokeElement): HTMLCanvasElement | null;
    readonly destroyed: boolean;
    readonly tools: Pick<ToolController,
        | 'gridDensity' | 'lassoMode' | 'penEnabled' | 'penProfileId' | 'scribbleToErase' | 'shapeRecognition'
        | 'shapeType' | 'snapGrid' | 'straightenLines' | 'style' | 'tool' | 'toolState'
    >;
    readonly ui: Pick<CanvasUI, 'boxMenu' | 'emitSelection' | 'toast' | 'updateCursor'>;
    readonly focus: Pick<FocusSession, 'view'>;
    readonly shapes: Pick<ShapeInteraction,
        | 'activeAlignmentGuides' | 'finishHandleDrag' | 'handleDrag' | 'revertHandleDrag'
        | 'tryBeginHandleDrag' | 'updateHandleDrag'
    >;
    readonly docSession: Pick<DocumentSession,
        | 'activeLiveStrokeId' | 'addShape' | 'addStroke' | 'commitHistorySnapshot' | 'createHistorySnapshot'
        | 'document' | 'eraseAtPoints' | 'findShapeAtDocPoint' | 'findSnapPort' | 'followConnectors'
        | 'getAllReferencePoints' | 'getSelectedShape' | 'getSelectionDocBounds' | 'getShapeDocGeometry'
        | 'isTapGesture' | 'liveSync' | 'persistSoon' | 'reanchorSelection' | 'rebuildIndex' | 'recordHistory'
        | 'resolveConnectorSnaps' | 'selectLasso' | 'selectOnly' | 'selectShapeAt' | 'selection'
        | 'translateSelection'
    >;
    readonly navigation: Pick<CanvasNavigation, 'cancelMotion'>;
    readonly boxes: Pick<BoxController,
        | 'checkAutoGrowth' | 'checkAutoScroll' | 'findBoxHandleAt' | 'findBoxOptionsButtonAt'
        | 'queueSpaceMutation'
    >;
    readonly renderer: Pick<InkRenderer, 'renderDirty'>;
    readonly gestureInput: Pick<InputController, 'destroy' | 'isScribble' | 'onHoldToSnapDwell' | 'snapPreview' | 'trackHoldToSnap'>;
}

/** Pointer travel (document px) below which a shape-tool gesture is a tap that selects. */
const SHAPE_TAP_SLOP_PX = 4;

export class DrawingSession {
    private readonly deps: DrawingSessionPorts;

    constructor(deps: DrawingSessionPorts) {
        this.deps = deps;
    }

    get isDrawing(): boolean {
        return this.activeStart !== null && !this.barrelActive && !this.barrelEraseSession;
    }

    readonly points = new PointBuffer(32768);

    private readonly recognizer = new ShapeRecognizer();

    readonly predictor = new Predictor(12, 0.72, 5);
    barrelActive = false;
    barrelEraseSession = false;
    private barrelSegmentSlideLatched = false;
    penBarrelPressed = false;
    isPenTipDown = false;
    lastPointerDownTime = 0;
    pointerDownStartPos: { x: number; y: number } | null = null;
    private strokeStartTime = 0;
    isShiftDown = false;
    isCtrlDown = false;
    private penDwellTimer: number | null = null;
    private moveSelectionSnapshot: HistorySnapshot | null = null;
    private moveSelectionStartPt: { x: number; y: number } | null = null;
    private moveSelectionInitialBounds: SnapTargetBounds | null = null;
    private moveSelectionCurrentDx = 0;
    private moveSelectionCurrentDy = 0;
    hoverSnapPort: SnapPortHit | null = null;
    activeStart: Point | null = null;
    activeAnchor: Anchor | null = null;
    activeBlockTop = 0;
    movingSelection = false;
    readonly predictedPoint: Point = { x: 0, y: 0, pressure: 0, time: 0 };
    hasPrediction = false;

    // Live O(1) Incremental Baking Buffer
    readonly liveBakeState: LiveBakeState = {
        liveBakeCanvas: null,
        liveBakeCtx: null,
        liveBakedIndex: 0,
        liveBakeSegState: {},
        liveBakeZoom: -1,
        liveBakeScrollLeft: -1,
        liveBakeScrollTop: -1,
        liveBakeStyleKey: '',
    };

    readonly onPointerMove = (e: PointerEvent): void => {
        if (e.pointerType === 'pen') {
            // Stylus barrel detection in hover (Windows Ink / W3C reports buttons & 32 / button 5;
            // Android / DeX reports buttons & 2 / button 2).
            const barrelHoverActive = !this.isPenTipDown && !this.isDrawing && isStylusHoverBarrel(e);

            if (barrelHoverActive) {
                if (!this.penBarrelPressed) {
                    this.penBarrelPressed = true;
                }
                if (this.deps.tools.penEnabled && !this.deps.isEventInUiControl(e)) {
                    this.deps.ui.updateCursor(e);
                }
                this.deps.updateDebugHud(e, 'hover-barrel');
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation?.();
                return;
            }

            if (this.penBarrelPressed && !barrelHoverActive) {
                if (e.buttons === 0 || !this.deps.isPenBarrelEvent(e)) {
                    this.penBarrelPressed = false;
                }
            }
        }

        this.deps.updateDebugHud(e);

        if (!this.isDrawing) {
            return;
        }
    };

    readonly onPointerUp = (e: PointerEvent): void => {
        if (e.pointerType === 'pen') {
            this.isPenTipDown = false;
            if (!this.deps.isPenBarrelEvent(e) || e.buttons === 0) this.penBarrelPressed = false;
        } else if (e.buttons === 0) {
            this.penBarrelPressed = false;
        }
        this.deps.updateDebugHud(e);
    };

    readonly onPointerCancel = (e: PointerEvent): void => {
        if (e.pointerType === 'pen') {
            this.isPenTipDown = false;
        }
        this.penBarrelPressed = false;
        this.deps.updateDebugHud(e);
    };
    readonly onPointerLeave = this.onPointerCancel;

    readonly onLostPointerCapture = (e: PointerEvent): void => {
        if (e.pointerType === 'pen') this.isPenTipDown = false;
        this.deps.updateDebugHud(e);
    };

    commitActiveStroke(): void {
        if (!this.activeStart || this.points.size === 0) return;
        if (this.deps.focus.view && (this.barrelActive || this.barrelEraseSession || this.deps.tools.tool === 'eraser'
            || this.movingSelection || this.deps.tools.tool === 'lasso' || this.deps.shapes.handleDrag)) {
            if (this.movingSelection || this.deps.tools.tool === 'eraser' || this.barrelActive || this.barrelEraseSession) this.deps.docSession.persistSoon(this.deps.getDocHost());
            this.cancel();
            return;
        }
        const raw = this.readActivePoints();
        if (raw.length > 0) {
            this.createStrokeFromPoints(raw);
            this.deps.docSession.persistSoon(this.deps.getDocHost());
        }
        this.cancel();
    }

    // Drawing input lifecycle (normalized to content column width & anchor block)
    beginHandleDrag(x: number, y: number, rawPoint: Point): void {
        this.points.clear();
        this.predictor.reset();
        this.resetLiveBake();
        this.movingSelection = false;
        this.activeStart = { x, y, pressure: rawPoint.pressure, time: rawPoint.time };
    }

    begin(rawPoint: Point, barrel: boolean, rawEvent?: PointerEvent): void {
        if (this.deps.focus.view) this.deps.navigation.cancelMotion();
        if (!this.deps.tools.penEnabled) return;
        if (rawEvent) {
            this.isShiftDown = Boolean(rawEvent.shiftKey);
            this.isCtrlDown = Boolean(rawEvent.ctrlKey || rawEvent.metaKey);
        }
        const screenX = rawEvent ? rawEvent.clientX : rawPoint.x;
        const screenY = rawEvent ? rawEvent.clientY : rawPoint.y;
        if (this.deps.boxes.findBoxOptionsButtonAt(screenX, screenY) || this.deps.boxes.findBoxHandleAt(screenX, screenY)) {
            return;
        }
        if (this.deps.ui.boxMenu?.isOpen()) {
            this.deps.ui.boxMenu.hide();
        }

        // 1. Check if screen pointer hit a forbidden DOM element
        if (!this.deps.focus.view && isScreenPointForbidden(screenX, screenY)) {
            return;
        }

        const docX = (rawPoint.x + this.deps.currentScrollLeft) / this.deps.zoom;
        const docY = (rawPoint.y + this.deps.currentScrollTop) / this.deps.zoom;

        // With a line / arrow armed, pressing on a port of a closed shape starts a magnetic connector,
        // even over a selected closed shape (whose edge handles / body would otherwise win)
        const selectedForConnector = this.deps.docSession.getSelectedShape();
        const startsConnector = this.deps.tools.tool === 'shape' && !barrel &&
            !getShapePlugin(this.deps.tools.shapeType).isClosed &&
            (!selectedForConnector || getShapePlugin(selectedForConnector.shapeType).isClosed) &&
            this.deps.docSession.findSnapPort({ x: docX, y: docY }, this.deps.getDocHost()) !== null;

        // S-Pen Barrel button on a linear shape segment OR Ctrl key: activates segment sliding!
        let activateSegmentSlide = this.isCtrlDown;
        if (barrel && !activateSegmentSlide) {
            let target = this.deps.docSession.getSelectedShape();
            if (!target || (target.shapeType !== 'line' && target.shapeType !== 'arrow')) {
                const hit = this.deps.docSession.findShapeAtDocPoint({ x: docX, y: docY }, 20 / this.deps.zoom, this.deps.getDocHost());
                if (hit && (hit.shapeType === 'line' || hit.shapeType === 'arrow')) {
                    target = hit;
                }
            }
            if (target && (target.shapeType === 'line' || target.shapeType === 'arrow')) {
                const geom = this.deps.docSession.getShapeDocGeometry(target, this.deps.getDocHost());
                if (linearPathHit(geom, { x: docX, y: docY }, Math.max(16, 24 / this.deps.zoom))) {
                    activateSegmentSlide = true;
                    barrel = false;
                    this.barrelActive = false;
                    this.barrelEraseSession = false;
                    this.barrelSegmentSlideLatched = true;
                    this.isCtrlDown = true;
                }
            }
        }

        // Ctrl key active / S-Pen barrel on segment: blocks drawing new shapes, directly selects and slides linear/circuit segments
        if (activateSegmentSlide && !barrel) {
            let targetShape = this.deps.docSession.getSelectedShape();
            if (!targetShape || (targetShape.shapeType !== 'line' && targetShape.shapeType !== 'arrow')) {
                const hit = this.deps.docSession.findShapeAtDocPoint({ x: docX, y: docY }, 18, this.deps.getDocHost());
                if (hit && (hit.shapeType === 'line' || hit.shapeType === 'arrow')) {
                    this.deps.docSession.selectOnly(hit);
                    this.deps.ui.emitSelection();
                    targetShape = hit;
                }
            }
            if (targetShape && (targetShape.shapeType === 'line' || targetShape.shapeType === 'arrow')) {
                if (this.deps.shapes.tryBeginHandleDrag(docX, docY, rawPoint)) {
                    this.deps.schedulePaint();
                    return;
                }
            }
            // Ctrl strictly blocks drawing new shapes
            return;
        }

        // Parametric control handles of the selected shape take priority over drawing / moving
        if (!startsConnector && (this.deps.tools.tool === 'lasso' || this.deps.tools.tool === 'shape') && !barrel && this.deps.shapes.tryBeginHandleDrag(docX, docY, rawPoint)) {
            // S-Pen Long-press (Dwell ~200ms): holding on a linear segment converts drag to orthogonal slide
            if (rawEvent?.pointerType === 'pen' && !this.isCtrlDown && !barrel) {
                const targetShape = this.deps.docSession.getSelectedShape();
                if (targetShape && (targetShape.shapeType === 'line' || targetShape.shapeType === 'arrow')) {
                    const geom = this.deps.docSession.getShapeDocGeometry(targetShape, this.deps.getDocHost());
                    if (linearPathHit(geom, { x: docX, y: docY }, Math.max(16, 24 / this.deps.zoom))) {
                        const startX = docX;
                        const startY = docY;
                        this.penDwellTimer = window.setTimeout(() => {
                            this.penDwellTimer = null;
                            if (this.deps.shapes.handleDrag && this.deps.shapes.handleDrag.elementId === targetShape.id) {
                                const segIdx = findClosestLinearSegment(geom, { x: startX, y: startY });
                                this.deps.shapes.handleDrag.handleId = `seg-slide-${segIdx}`;
                                try { navigator.vibrate?.(25); } catch {}
                                this.deps.renderer.renderDirty = true;
                                this.deps.schedulePaint();
                            }
                        }, 220);
                    }
                }
            }
            this.deps.schedulePaint();
            return;
        }

        // 2. For ink drawing tools (not barrel-erasing), forbid drawing above content top (properties / title)
        const isDrawingTool = !barrel && (this.deps.tools.tool === 'pen' || this.deps.tools.tool === 'highlighter' || this.deps.tools.tool === 'shape');
        if (isDrawingTool) {
            const bounds = this.deps.getDocumentContentBounds();
            const check = isInkAllowedAt(docX, docY, bounds);
            if (!check.allowed) {
                return;
            }
        }

        this.points.clear();
        this.predictor.reset();
        this.resetLiveBake();
        this.strokeStartTime = performance.now();
        if (this.lastPointerDownTime === 0) {
            this.lastPointerDownTime = this.strokeStartTime;
        }

        this.activeAnchor = this.deps.anchorAt(docX, docY);
        this.activeBlockTop = this.activeAnchor.y;

        if (rawEvent?.pointerType === 'pen') this.deps.metrics?.pen(rawEvent.timeStamp);
        this.activeStart = { x: docX, y: docY, pressure: rawPoint.pressure, time: rawPoint.time };

        // Moving existing selection if tapped inside bounds (lasso, or a shape selected with the shape tool)
        const selectionBounds = this.deps.docSession.getSelectionDocBounds(this.deps.getDocHost());
        const canMoveSelection = this.deps.tools.tool === 'lasso' || (this.deps.tools.tool === 'shape' && this.deps.docSession.getSelectedShape() !== null);
        this.movingSelection = canMoveSelection && !barrel && !startsConnector && Boolean(
            selectionBounds && contains(selectionBounds, docX, docY, 12)
        );
        this.moveSelectionSnapshot = this.movingSelection ? this.deps.docSession.createHistorySnapshot(this.deps.getDocHost()) : null;
        if (this.movingSelection) {
            this.moveSelectionStartPt = { x: docX, y: docY };
            this.moveSelectionInitialBounds = selectionBounds ? { ...selectionBounds } : null;
            this.moveSelectionCurrentDx = 0;
            this.moveSelectionCurrentDy = 0;
        } else {
            this.moveSelectionStartPt = null;
            this.moveSelectionInitialBounds = null;
            this.moveSelectionCurrentDx = 0;
            this.moveSelectionCurrentDy = 0;
        }
        if (this.deps.tools.tool === 'shape' && !this.movingSelection && this.deps.docSession.selection.length > 0) {
            // Starting a new shape (or tapping elsewhere) drops the current shape selection
            this.deps.docSession.selectOnly();
            this.deps.ui.emitSelection();
        }
        this.barrelActive = barrel;
        this.barrelEraseSession = barrel;
        this.deps.docSession.activeLiveStrokeId = (this.deps.docSession.liveSync && !barrel && !this.movingSelection && (this.deps.tools.tool === 'pen' || this.deps.tools.tool === 'highlighter'))
            ? uuid()
            : '';

        this.pushWorldPoint(rawPoint);
        this.deps.gestureInput.destroy();
        if (this.isHoldToSnapActive()) {
            this.trackHoldToSnap();
        }

        if (this.deps.tools.tool === 'eraser' || barrel) {
            this.deps.docSession.recordHistory(this.deps.getDocHost());
            const erased = this.deps.docSession.eraseAtPoints([this.activeStart], this.deps.getDocHost());
            if (erased) {
                this.deps.renderer.renderDirty = true;
            }
        }

        this.deps.schedulePaint();
    }

    move(rawPoints: Point[], barrel: boolean, rawEvent?: PointerEvent): void {
        if (!this.activeStart) return;
        if (rawEvent?.pointerType === 'pen') this.deps.metrics?.pen(rawEvent.timeStamp);
        if (rawEvent) {
            this.isShiftDown = Boolean(rawEvent.shiftKey);
            this.isCtrlDown = Boolean(rawEvent.ctrlKey || rawEvent.metaKey) || this.barrelSegmentSlideLatched;
        }
        if (this.penDwellTimer && this.activeStart) {
            const lastRaw = rawPoints[rawPoints.length - 1];
            if (lastRaw && Math.hypot(lastRaw.x - this.activeStart.x, lastRaw.y - this.activeStart.y) > 6) {
                window.clearTimeout(this.penDwellTimer);
                this.penDwellTimer = null;
            }
        }

        if (this.deps.shapes.handleDrag) {
            const last = rawPoints[rawPoints.length - 1];
            if (last) {
                this.deps.shapes.updateHandleDrag({
                    x: (last.x + this.deps.currentScrollLeft) / this.deps.zoom,
                    y: (last.y + this.deps.currentScrollTop) / this.deps.zoom,
                });
            }
            return;
        }
        if (barrel && !this.barrelEraseSession && this.deps.tools.tool !== 'eraser') {
            this.deps.docSession.recordHistory(this.deps.getDocHost());
            this.barrelEraseSession = true;
            this.points.clear();
            this.deps.gestureInput.destroy();
            this.resetLiveBake();
            this.movingSelection = false;
            this.moveSelectionSnapshot = null;
        }
        this.barrelActive = barrel || this.barrelEraseSession;
        if (this.deps.tools.straightenLines && !this.barrelActive && (this.deps.tools.tool === 'pen' || this.deps.tools.tool === 'highlighter') && !this.movingSelection) {
            const lastRaw = rawPoints[rawPoints.length - 1];
            const currentDocPt: Point = {
                x: (lastRaw.x + this.deps.currentScrollLeft) / this.deps.zoom,
                y: (lastRaw.y + this.deps.currentScrollTop) / this.deps.zoom,
                pressure: lastRaw.pressure,
                time: lastRaw.time,
            };
            const { points } = computeStraightLinePoints(this.activeStart, currentDocPt, this.deps.zoom);
            this.points.clear();
            for (let i = 0; i < points.length; i++) {
                const pt = points[i];
                this.points.push(pt.x, pt.y, pt.pressure ?? 0.5, pt.time ?? 0);
            }
            this.hasPrediction = false;
        } else {
            // Coalesced samples share the projection of the same pointer event.
            const { currentScrollLeft, currentScrollTop, zoom } = this.deps;
            for (let i = 0; i < rawPoints.length; i++) {
                this.pushWorldPoint(rawPoints[i], currentScrollLeft, currentScrollTop, zoom);
            }
        }

        if (this.isHoldToSnapActive()) {
            this.trackHoldToSnap();
        }

        if (this.deps.tools.tool === 'eraser' || this.barrelActive) {
            const worldPoints = rawPoints.map(p => ({
                x: (p.x + this.deps.currentScrollLeft) / this.deps.zoom,
                y: (p.y + this.deps.currentScrollTop) / this.deps.zoom,
            }));
            const erased = this.deps.docSession.eraseAtPoints(worldPoints, this.deps.getDocHost());
            if (erased) {
                this.deps.renderer.renderDirty = true;
            }
        }

        if (rawEvent) {
            this.deps.ui.updateCursor(rawEvent);
            this.deps.boxes.checkAutoScroll(rawEvent);
        }

        if (!this.barrelActive && this.deps.tools.tool !== 'eraser' && this.activeAnchor?.blockId.startsWith('space:')) {
            this.deps.boxes.checkAutoGrowth(rawPoints);
        }

        if (this.movingSelection && this.moveSelectionStartPt && this.moveSelectionInitialBounds) {
            const rawDocX = (rawPoints[rawPoints.length - 1].x + this.deps.currentScrollLeft) / this.deps.zoom;
            const rawDocY = (rawPoints[rawPoints.length - 1].y + this.deps.currentScrollTop) / this.deps.zoom;
            const totalDx = rawDocX - this.moveSelectionStartPt.x;
            const totalDy = rawDocY - this.moveSelectionStartPt.y;

            let effectiveTotalDx = totalDx;
            let effectiveTotalDy = totalDy;

            const isSnapBypassed = Boolean(rawEvent?.altKey || rawEvent?.ctrlKey);
            if (!isSnapBypassed) {
                const tol = 6 / this.deps.zoom;
                const otherBounds: SnapTargetBounds[] = [];
                const selSet = new Set(this.deps.docSession.selection.map(el => el.id));
                for (const el of this.deps.surfaceElements) {
                    if (selSet.has(el.id)) continue;
                    if (el.type === 'shape') {
                        otherBounds.push(this.deps.getElementDocBounds(el));
                    }
                }
                const activePredicted = {
                    minX: this.moveSelectionInitialBounds.minX + totalDx,
                    maxX: this.moveSelectionInitialBounds.maxX + totalDx,
                    minY: this.moveSelectionInitialBounds.minY + totalDy,
                    maxY: this.moveSelectionInitialBounds.maxY + totalDy,
                };
                const smart = computeSmartAlignmentGuides(activePredicted, otherBounds, tol);
                effectiveTotalDx += smart.deltaX;
                effectiveTotalDy += smart.deltaY;
                this.deps.shapes.activeAlignmentGuides = smart.guides;
            } else {
                this.deps.shapes.activeAlignmentGuides = [];
            }

            const stepDx = effectiveTotalDx - this.moveSelectionCurrentDx;
            const stepDy = effectiveTotalDy - this.moveSelectionCurrentDy;
            if (stepDx !== 0 || stepDy !== 0) {
                this.deps.docSession.translateSelection(stepDx, stepDy, false, this.deps.getDocHost());
                this.moveSelectionCurrentDx = effectiveTotalDx;
                this.moveSelectionCurrentDy = effectiveTotalDy;
            }
        }

        this.deps.schedulePaint();
    }

    end(rawPoint: Point, barrel: boolean, releasedAt: number, rawEvent?: PointerEvent): void {
        this.clearPenDwell();
        if (!this.activeStart) return;
        if (rawEvent) {
            this.isShiftDown = Boolean(rawEvent.shiftKey);
            this.isCtrlDown = Boolean(rawEvent.ctrlKey || rawEvent.metaKey) || this.barrelSegmentSlideLatched;
        }
        if (this.deps.shapes.handleDrag) {
            this.deps.shapes.updateHandleDrag({
                x: (rawPoint.x + this.deps.currentScrollLeft) / this.deps.zoom,
                y: (rawPoint.y + this.deps.currentScrollTop) / this.deps.zoom,
            });
            this.deps.shapes.finishHandleDrag();
            this.cancel();
            return;
        }
        const isBarrelErasing = barrel || this.barrelActive || this.barrelEraseSession;
        const lastMotionAt = this.points.size > 0 ? this.points.getTime(this.points.size - 1) : releasedAt;
        if (this.deps.tools.straightenLines && !isBarrelErasing && (this.deps.tools.tool === 'pen' || this.deps.tools.tool === 'highlighter') && !this.movingSelection) {
            const currentDocPt: Point = {
                x: (rawPoint.x + this.deps.currentScrollLeft) / this.deps.zoom,
                y: (rawPoint.y + this.deps.currentScrollTop) / this.deps.zoom,
                pressure: rawPoint.pressure,
                time: rawPoint.time,
            };
            const { points } = computeStraightLinePoints(this.activeStart, currentDocPt, this.deps.zoom);
            this.points.clear();
            for (let i = 0; i < points.length; i++) {
                const pt = points[i];
                this.points.push(pt.x, pt.y, pt.pressure ?? 0.5, pt.time ?? 0);
            }
            this.hasPrediction = false;
        } else {
            this.pushWorldPoint(rawPoint);
        }
        const raw = this.readActivePoints();

        let usedIncrementalIndex = false;
        if (this.movingSelection) {
            this.movingSelection = false;
            this.deps.shapes.activeAlignmentGuides = [];
            this.moveSelectionStartPt = null;
            this.moveSelectionInitialBounds = null;
            this.moveSelectionCurrentDx = 0;
            this.moveSelectionCurrentDy = 0;
            const snapshot = this.moveSelectionSnapshot;
            this.moveSelectionSnapshot = null;
            if (this.deps.docSession.isTapGesture(this.activeStart, raw[raw.length - 1])) {
                // No real displacement: keep the selection and leave the undo stack untouched
                if (this.deps.tools.tool === 'shape') this.deps.docSession.selectShapeAt(this.activeStart, this.deps.getDocHost());
            } else {
                // The snapshot was taken at pointerdown, so undo restores the pre-move position
                this.deps.docSession.commitHistorySnapshot(snapshot ?? this.deps.docSession.createHistorySnapshot(this.deps.getDocHost()), this.deps.getDocHost());
                this.deps.docSession.reanchorSelection(this.deps.getDocHost());
                this.deps.docSession.followConnectors(new Set(this.deps.docSession.selection.map(el => el.id)), this.deps.getDocHost());
                this.deps.docSession.rebuildIndex(this.deps.getDocHost());
                this.deps.ui.emitSelection();
                this.deps.renderer.renderDirty = true;
                this.deps.docSession.persistSoon(this.deps.getDocHost());
                this.deps.ui.toast?.show('Selección reubicada');
            }
        } else if (this.deps.tools.tool === 'lasso') {
            this.deps.docSession.selectLasso(raw, this.deps.tools.lassoMode, this.activeStart, this.deps.getDocHost());
        } else if (this.deps.tools.tool === 'eraser' || isBarrelErasing) {
            const endDocPt = {
                x: (rawPoint.x + this.deps.currentScrollLeft) / this.deps.zoom,
                y: (rawPoint.y + this.deps.currentScrollTop) / this.deps.zoom,
            };
            this.deps.docSession.eraseAtPoints([endDocPt], this.deps.getDocHost());
            this.deps.docSession.rebuildIndex(this.deps.getDocHost());
            this.deps.renderer.renderDirty = true;
            this.deps.docSession.persistSoon(this.deps.getDocHost());
        } else if (this.deps.tools.tool === 'shape') {
            const isBlob = getShapePlugin(this.deps.tools.shapeType).id === 'blob';
            const isTap = isBlob
                ? raw.every(pt => Math.hypot(pt.x - this.activeStart!.x, pt.y - this.activeStart!.y) < SHAPE_TAP_SLOP_PX)
                : this.deps.docSession.isTapGesture(this.activeStart, raw[raw.length - 1]);
            if (isTap) {
                // Tapping with the shape tool selects an existing shape (exposing its handles) instead of
                // creating a zero-size shape
                this.deps.docSession.selectShapeAt(this.activeStart, this.deps.getDocHost());
            } else {
                this.deps.docSession.recordHistory(this.deps.getDocHost());
                const rawEndPoint = raw[raw.length - 1];
                let endPt = { x: rawEndPoint.x, y: rawEndPoint.y };
                const snaps: { start: SnapPortHit | null; end: SnapPortHit | null } = isBlob
                    ? { start: null, end: null }
                    : this.deps.docSession.resolveConnectorSnaps(this.deps.tools.shapeType, this.activeStart, endPt, this.deps.getDocHost());
                if (!isBlob && !snaps.end && !this.isShiftDown) {
                    const tol = 6 / this.deps.zoom;
                    const refPoints = this.deps.docSession.getAllReferencePoints(this.deps.getDocHost());
                    refPoints.push({ x: this.activeStart.x, y: this.activeStart.y });
                    const ptGuide = computePointAlignmentGuides(endPt, refPoints, tol);
                    if (ptGuide.deltaY !== 0) endPt.y = ptGuide.snappedPoint.y;
                    if (ptGuide.deltaX !== 0) endPt.x = ptGuide.snappedPoint.x;
                }
                this.addShape(this.activeStart, endPt, this.deps.tools.shapeType, {
                    startSnap: snaps.start,
                    endSnap: snaps.end,
                    ...(isBlob ? { points: raw } : {}),
                });
            }
        } else {
            // Hold-to-snap: the live dwell preview wins; otherwise a stationary hold right
            // before release still converts the stroke
            const recognized = this.deps.gestureInput.snapPreview ?? (this.isHoldToSnapActive()
                ? this.recognizer.recognize(raw, releasedAt, lastMotionAt)
                : null);
            if (recognized) {
                this.deps.docSession.recordHistory(this.deps.getDocHost());
                this.addRecognizedShape(recognized);
                this.deps.ui.toast?.show(`Forma reconocida: ${getShapePlugin(recognized.type).name}`);
            } else {
                this.addStroke(raw);
                usedIncrementalIndex = true;
            }
        }

        let boxHeightChanged = false;
        if (!isBarrelErasing && this.deps.tools.tool !== 'eraser' && this.activeAnchor?.blockId.startsWith('space:')) {
            const spaceId = this.activeAnchor.blockId.slice(6);
            const prevHeight = this.deps.boxRegistry.getHeight(spaceId);
            this.deps.boxes.checkAutoGrowth([rawPoint]);
            const finalHeight = this.deps.boxRegistry.getHeight(spaceId);
            boxHeightChanged = finalHeight !== undefined && finalHeight !== prevHeight;
            if (finalHeight && !this.deps.focus.view) {
                this.deps.boxes.queueSpaceMutation({ type: 'update', id: spaceId, height: finalHeight });
            }
        }

        this.cancelActiveLiveStroke();
        this.deps.gestureInput.destroy();
        this.points.clear();
        this.predictor.reset();
        this.resetLiveBake();
        this.hasPrediction = false;
        this.activeStart = null;
        this.activeAnchor = null;
        this.hoverSnapPort = null;
        this.barrelActive = false;
        this.barrelEraseSession = false;
        if (this.barrelSegmentSlideLatched) {
            this.isCtrlDown = false;
            this.barrelSegmentSlideLatched = false;
        }
        this.deps.shapes.activeAlignmentGuides = [];
        this.isShiftDown = false;
        this.lastPointerDownTime = 0;
        this.pointerDownStartPos = null;
        this.deps.renderer.renderDirty = true;
        if (!usedIncrementalIndex || boxHeightChanged) {
            this.deps.docSession.rebuildIndex(this.deps.getDocHost());
        }
        this.deps.schedulePaint();
        this.deps.docSession.persistSoon(this.deps.getDocHost());
        this.deps.options.eventBus?.emit('canvas:dirty', this.deps.pageId);
    }

    private cancelActiveLiveStroke(): void {
        if (this.deps.docSession.liveSync && this.deps.docSession.activeLiveStrokeId && this.activeAnchor) {
            const isHl = this.deps.tools.tool === 'highlighter';
            this.deps.docSession.liveSync.emitLocalStrokeLive(
                'cancel',
                this.deps.docSession.activeLiveStrokeId,
                this.activeAnchor.blockId,
                this.activeAnchor.text,
                { ...this.deps.tools.style, profile: this.deps.tools.penProfileId, isHighlighter: isHl },
                [],
            );
        }
        this.deps.docSession.activeLiveStrokeId = '';
    }

    clearPenDwell(): void {
        if (this.penDwellTimer !== null) window.clearTimeout(this.penDwellTimer);
        this.penDwellTimer = null;
    }

    cancel(): void {
        this.clearPenDwell();
        this.cancelActiveLiveStroke();
        this.deps.metrics?.cancelPen();
        this.deps.shapes.activeAlignmentGuides = [];
        if (this.deps.shapes.handleDrag) {
            this.deps.shapes.revertHandleDrag();
        }
        this.deps.gestureInput.destroy();
        this.points.clear();
        this.predictor.reset();
        this.resetLiveBake();
        this.hasPrediction = false;
        this.activeStart = null;
        this.activeAnchor = null;
        this.hoverSnapPort = null;
        this.movingSelection = false;
        this.moveSelectionSnapshot = null;
        this.moveSelectionStartPt = null;
        this.moveSelectionInitialBounds = null;
        this.moveSelectionCurrentDx = 0;
        this.moveSelectionCurrentDy = 0;
        this.barrelActive = false;
        this.barrelEraseSession = false;
        if (this.barrelSegmentSlideLatched) {
            this.isCtrlDown = false;
            this.barrelSegmentSlideLatched = false;
        }
        this.isShiftDown = false;
        this.lastPointerDownTime = 0;
        this.pointerDownStartPos = null;
        this.deps.schedulePaint();
    }

    resetLiveBake(): void {
        this.liveBakeState.liveBakedIndex = 0;
        this.liveBakeState.liveBakeSegState = {};
        if (this.liveBakeState.liveBakeCtx && this.liveBakeState.liveBakeCanvas) {
            this.liveBakeState.liveBakeCtx.clearRect(0, 0, this.liveBakeState.liveBakeCanvas.width, this.liveBakeState.liveBakeCanvas.height);
        }
    }

    private pushWorldPoint(point: Point, left = this.deps.currentScrollLeft, top = this.deps.currentScrollTop, zoom = this.deps.zoom): void {
        const docX = (point.x + left) / zoom;
        const docY = (point.y + top) / zoom;

        const previousPressure = this.points.size > 0 ? this.points.getPressure(this.points.size - 1) : 0.5;
        const rawPressure = point.pressure === undefined || (point.pressure === 0 && this.points.size > 0)
            ? previousPressure
            : point.pressure;
        const pressure = this.points.size > 0
            ? smoothPressure(previousPressure, rawPressure, 0.70)
            : rawPressure;
        const time = point.time ?? 0;
        this.points.push(docX, docY, pressure, time);
        if (this.deps.docSession.liveSync && this.deps.docSession.activeLiveStrokeId && this.activeAnchor) {
            const geom = this.deps.getElementAnchorGeometry(this.activeAnchor.blockId, this.activeAnchor.text);
            if (geom.scaleWidth > 0) {
                const u = (docX - geom.originX) / geom.scaleWidth;
                const v = (docY - geom.originY) / geom.scaleWidth;
                const isHl = this.deps.tools.tool === 'highlighter';
                this.deps.docSession.liveSync.emitLocalStrokeLive(
                    this.points.size === 1 ? 'start' : 'move',
                    this.deps.docSession.activeLiveStrokeId,
                    this.activeAnchor.blockId,
                    this.activeAnchor.text,
                    { ...this.deps.tools.style, profile: this.deps.tools.penProfileId, isHighlighter: isHl },
                    [u, v, pressure, time],
                );
            }
        }
        this.predictor.updateValues(docX, docY, pressure, time);
        this.predictor.predictInto(this.predictedPoint);
        this.hasPrediction = true;
    }

    readActivePoints(): Point[] {
        const points = new Array<Point>(this.points.size);
        for (let i = 0; i < points.length; i++) points[i] = this.points.get(i);
        return points;
    }

    private addStroke(points: Point[]): void {
        if (points.length === 0) return;
        if (this.deps.tools.scribbleToErase && this.deps.gestureInput.isScribble(points)) {
            this.deps.docSession.recordHistory(this.deps.getDocHost());
            this.deps.docSession.eraseAtPoints(points, this.deps.getDocHost());
            this.deps.docSession.rebuildIndex(this.deps.getDocHost());
            this.deps.schedulePaint();
            this.deps.docSession.persistSoon(this.deps.getDocHost());
            this.deps.ui.toast?.show('Garabato detectado: trazos eliminados');
            return;
        }

        const bounds = this.deps.getDocumentContentBounds();
        const runs = splitStrokeIntoValidRuns(points, bounds.contentTop, DEFAULT_INK_LIMITS.topMarginPx);

        for (const run of runs) {
            if (run.length === 0) continue;
            this.createStrokeFromPoints(run);
        }
    }

    private createStrokeFromPoints(validPoints: Point[]): void {
        const anchor = this.activeAnchor ?? this.deps.anchorAt(validPoints[0].x, validPoints[0].y);
        const geom = this.deps.getElementAnchorGeometry(anchor.blockId, anchor.text);
        const isBoxStroke = geom.isBox;
        const spaceId = anchor.blockId.startsWith('space:') ? anchor.blockId.slice(6) : '';
        const isBoxSnap = spaceId ? (this.deps.boxRegistry.isSnapActive(spaceId) || !!this.deps.docSession.document.boxes?.[spaceId]?.snapToGrid) : false;
        const boxGridDensity = (spaceId && this.deps.docSession.document.boxes?.[spaceId]?.gridDensity) || this.deps.tools.gridDensity || 32;

        const flat = new Array<number>(validPoints.length * 4);
        let minU = Number.POSITIVE_INFINITY;
        let maxU = Number.NEGATIVE_INFINITY;
        let minV = Number.POSITIVE_INFINITY;
        let maxV = Number.NEGATIVE_INFINITY;

        for (let i = 0; i < validPoints.length; i++) {
            const offset = i * 4;
            const pt = validPoints[i];
            const rawU = (pt.x - geom.originX) / geom.scaleWidth;
            const rawV = (pt.y - geom.originY) / geom.scaleWidth;
            let { u, v } = sanitizeNormalizedPoint(rawU, rawV, { isBoxStroke });
            if (isBoxStroke && (this.deps.tools.snapGrid || isBoxSnap)) {
                const snapped = snapNormalizedPoint(u, v, boxGridDensity);
                u = snapped.u;
                v = snapped.v;
            }
            flat[offset] = u;
            flat[offset + 1] = v;
            flat[offset + 2] = pt.pressure ?? 0.5;
            flat[offset + 3] = pt.time ?? 0;
            if (u < minU) minU = u;
            if (u > maxU) maxU = u;
            if (v < minV) minV = v;
            if (v > maxV) maxV = v;
        }

        const isHl = this.deps.tools.tool === 'highlighter';
        const strokeId = this.deps.docSession.activeLiveStrokeId || uuid();
        const hadLiveStroke = Boolean(this.deps.docSession.activeLiveStrokeId);
        this.deps.docSession.activeLiveStrokeId = '';
        const element: StrokeElement = {
            id: strokeId,
            type: 'stroke',
            timestamp: Date.now(),
            zIndex: isHl ? 0 : this.deps.docSession.document.elements.length + 1,
            blockId: anchor.blockId,
            anchorText: anchor.text,
            points: flat,
            style: {
                ...this.deps.tools.style,
                profile: this.deps.tools.penProfileId,
                isHighlighter: isHl,
            },
            bounds: { minX: minU, maxX: maxU, minY: minV, maxY: maxV },
        };
        this.deps.docSession.addStroke(element, hadLiveStroke, this.deps.getDocHost());
        if (element.style.pattern === 'solid' && !isHl) {
            this.deps.getOrCreateStrokeCache(element);
        }
        this.deps.renderer.renderDirty = true;
    }

    /** Commits a hold-to-snap recognition as a parametric ShapeElement styled like the active pen. */
    private addRecognizedShape(recognized: RecognizedShape): void {
        this.addShape(recognized.start, recognized.end, recognized.type, {
            style: { ...this.deps.tools.style, profile: undefined, isHighlighter: undefined },
            regularize: recognized.regularize,
            vertices: recognized.vertices,
            fill: false,
        });
    }

    private isHoldToSnapActive(): boolean {
        return this.deps.tools.shapeRecognition &&
            !this.deps.tools.straightenLines &&
            !this.barrelActive &&
            !this.movingSelection &&
            (this.deps.tools.tool === 'pen' || this.deps.tools.tool === 'highlighter');
    }

    /**
     * Restarts the dwell timer whenever the stylus travels more than HOLD_TO_SNAP_MOVE_TOLERANCE_PX
     * (screen px). If it then stays put for HOLD_TO_SNAP_DWELL_MS the stroke is classified and, when
     * confident, previewed as a perfect shape until pointerup commits it.
     */
    private trackHoldToSnap(): void {
        if (this.points.size === 0) return;
        const last = { x: this.points.getX(this.points.size - 1), y: this.points.getY(this.points.size - 1) };
        this.deps.gestureInput.trackHoldToSnap(
            last,
            this.deps.zoom,
            this.onHoldToSnapDwell,
            this.deps.schedulePaint,
        );
    }

    private readonly onHoldToSnapDwell = (): void => {
        this.deps.gestureInput.onHoldToSnapDwell({
            isDestroyed: () => this.deps.destroyed,
            hasActiveStroke: () => Boolean(this.activeStart),
            isHoldToSnapActive: () => this.isHoldToSnapActive(),
            classifyActivePoints: () => this.recognizer.classify(this.readActivePoints()),
            schedulePaint: () => this.deps.schedulePaint(),
        });
    };

    private addShape(
        start: Point,
        end: Point,
        shapeType: ShapeElement['shapeType'],
        options: {
            style?: StrokeStyle;
            regularize?: boolean;
            vertices?: Point[];
            points?: Point[];
            fill?: boolean;
            /** Magnetic ports the connector endpoints were snapped to (line / arrow only). */
            startSnap?: SnapPortHit | null;
            endSnap?: SnapPortHit | null;
        } = {},
    ): void {
        const isMagnetized = Boolean(options.startSnap || options.endSnap);
        if (options.startSnap) start = { ...start, x: options.startSnap.x, y: options.startSnap.y };
        if (options.endSnap) end = { ...end, x: options.endSnap.x, y: options.endSnap.y };
        const plugin = getShapePlugin(shapeType);
        const blobGeom = plugin.id === 'blob' && options.points && options.points.length >= 2
            ? buildBlobGeometryFromPoints(options.points)
            : null;
        const anchorStart = start;
        if (blobGeom) {
            start = { x: blobGeom.x0, y: blobGeom.y0 };
            end = { x: blobGeom.x1, y: blobGeom.y1 };
        }
        const bounds = this.deps.getDocumentContentBounds();
        const forbiddenY = bounds.contentTop > 0 ? bounds.contentTop - DEFAULT_INK_LIMITS.topMarginPx : -Infinity;
        if (bounds.contentTop > 0 && start.y < forbiddenY && end.y < forbiddenY) {
            // Entire shape was in forbidden zone: discard
            return;
        }

        const anchor = this.activeAnchor ?? this.deps.anchorAt(anchorStart.x, anchorStart.y);
        const geom = this.deps.getElementAnchorGeometry(anchor.blockId, anchor.text);
        const isBoxStroke = geom.isBox;
        const spaceId = anchor.blockId.startsWith('space:') ? anchor.blockId.slice(6) : '';
        const isBoxSnap = spaceId ? (this.deps.boxRegistry.isSnapActive(spaceId) || !!this.deps.docSession.document.boxes?.[spaceId]?.snapToGrid) : false;
        const boxGridDensity = (spaceId && this.deps.docSession.document.boxes?.[spaceId]?.gridDensity) || this.deps.tools.gridDensity || 32;

        // Port positions win over 45° snapping and grid snapping
        const regularize = (isMagnetized || blobGeom) ? false : (options.regularize ?? Boolean(this.deps.tools.toolState.shape.regularize || this.isShiftDown));
        const normalizedGeom = blobGeom ?? plugin.normalizeGeometry({
            x0: start.x,
            y0: start.y,
            x1: end.x,
            y1: end.y,
            regularize,
            ...(options.vertices ? { vertices: options.vertices.map(v => ({ x: v.x, y: v.y })) } : {}),
        });

        const rawStartU = (normalizedGeom.x0 - geom.originX) / geom.scaleWidth;
        const rawStartV = (normalizedGeom.y0 - geom.originY) / geom.scaleWidth;
        const rawEndU = (normalizedGeom.x1 - geom.originX) / geom.scaleWidth;
        const rawEndV = (normalizedGeom.y1 - geom.originY) / geom.scaleWidth;

        let { u: startU, v: startV } = sanitizeNormalizedPoint(rawStartU, rawStartV, { isBoxStroke });
        let { u: endU, v: endV } = sanitizeNormalizedPoint(rawEndU, rawEndV, { isBoxStroke });

        if (isBoxStroke && (this.deps.tools.snapGrid || isBoxSnap) && !isMagnetized && !blobGeom) {
            const snStart = snapNormalizedPoint(startU, startV, boxGridDensity);
            const snEnd = snapNormalizedPoint(endU, endV, boxGridDensity);
            startU = snStart.u; startV = snStart.v;
            endU = snEnd.u; endV = snEnd.v;
        }

        const minU = Math.min(startU, endU);
        const maxU = Math.max(startU, endU);
        const minV = Math.min(startV, endV);
        const maxV = Math.max(startV, endV);

        const element: ShapeElement = {
            id: uuid(),
            type: 'shape',
            shapeType,
            timestamp: Date.now(),
            zIndex: this.deps.docSession.document.elements.length,
            blockId: anchor.blockId,
            anchorText: anchor.text,
            startX: startU,
            startY: startV,
            endX: endU,
            endY: endV,
            style: options.style ? { ...options.style } : {
                ...this.deps.tools.style,
                color: this.deps.tools.toolState.shape.color || this.deps.tools.style.color,
                width: this.deps.tools.toolState.shape.width || this.deps.tools.style.width,
                pattern: this.deps.tools.toolState.shape.pattern || this.deps.tools.style.pattern,
                opacity: this.deps.tools.toolState.shape.opacity !== undefined ? this.deps.tools.toolState.shape.opacity : this.deps.tools.style.opacity,
            },
            regularize,
            fillEnabled: options.fill === false ? false : this.deps.tools.toolState.shape.fillEnabled,
            fillColor: this.deps.tools.toolState.shape.fillColor || this.deps.tools.toolState.shape.color || this.deps.tools.style.color,
            fillOpacity: this.deps.tools.toolState.shape.fillOpacity,
            fillPattern: this.deps.tools.toolState.shape.fillPattern,
            fillDensity: this.deps.tools.toolState.shape.fillDensity,
            bounds: { minX: minU, maxX: maxU, minY: minV, maxY: maxV },
        };
        if (normalizedGeom.vertices) {
            element.vertices = normalizedGeom.vertices.map(v => {
                const { u, v: vv } = sanitizeNormalizedPoint((v.x - geom.originX) / geom.scaleWidth, (v.y - geom.originY) / geom.scaleWidth, { isBoxStroke });
                return { x: u, y: vv };
            });
            element.regularize = false;
            refreshShapeElementBounds(element);
        }
        if (normalizedGeom.pathNodes && normalizedGeom.pathNodes.length >= 2) {
            const normPt = (pt: { x: number; y: number }) => {
                const { u, v } = sanitizeNormalizedPoint((pt.x - geom.originX) / geom.scaleWidth, (pt.y - geom.originY) / geom.scaleWidth, { isBoxStroke });
                return { x: u, y: v };
            };
            element.pathNodes = normalizedGeom.pathNodes.map(n => ({
                ...normPt(n),
                ...(n.handleIn ? { handleIn: normPt(n.handleIn) } : {}),
                ...(n.handleOut ? { handleOut: normPt(n.handleOut) } : {}),
                ...(n.nodeKind ? { nodeKind: n.nodeKind } : {}),
            }));
            element.regularize = false;
            refreshShapeElementBounds(element);
        }
        if (!plugin.isClosed) {
            if (options.startSnap) element.startBinding = { elementId: options.startSnap.elementId, portId: options.startSnap.portId };
            if (options.endSnap) element.endBinding = { elementId: options.endSnap.elementId, portId: options.endSnap.portId };
        }
        this.deps.docSession.addShape(element);
        this.deps.options.eventBus?.emit('snap:detected', shapeType, end.x, end.y);
    }
}

// Geometric & spatial helpers
function uuid(): string {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
    return `apolo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function contains(bounds: BoundingBox, x: number, y: number, padding: number): boolean {
    return x >= bounds.minX - padding && x <= bounds.maxX + padding && y >= bounds.minY - padding && y <= bounds.maxY + padding;
}
