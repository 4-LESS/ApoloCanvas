import type { Point, ShapeElement } from '../../core/types.ts';
import {
    slideLinearSegment,
    isConnectorShape,
    type SnapPortHit,
    getLinearPathNodes,
    splitLinearSegment,
    straightenLinearSegment,
    toggleLinearNodeKind,
    insertLinearNodeAtPoint,
    linearPathHit,
    rotatePoint,
    computePointAlignmentGuides,
    findClosestLinearSegment,
    type AlignmentGuide,
    getShapePlugin,
    type ShapeHandleKind,
    type ShapeRenderGeometry,
} from '../shapes/index.ts';
import type { InkRenderer } from '../render/InkRenderer.ts';
import type { DocumentSession, DocumentSessionHost, HistorySnapshot } from '../document/DocumentSession.ts';
import type { CanvasControllerOptions } from '../CanvasOptions.ts';
import type { ToolController } from '../tools/ToolController.ts';
import type { CanvasUI } from '../ui/CanvasUI.ts';
import type { DrawingSession } from '../input/DrawingSession.ts';

interface ShapeInteractionPorts {
    readonly docSession: Pick<DocumentSession,
        | 'bindEndpoint' | 'commitHistorySnapshot' | 'createHistorySnapshot' | 'document' | 'findSnapPort'
        | 'followConnectors' | 'getAllReferencePoints' | 'getSelectedShape' | 'getShapeDocGeometry'
        | 'persistSoon' | 'rebuildIndex' | 'recordHistory' | 'restoreHandleSnapshot' | 'setShapeGeometry'
    >;
    getDocHost(): DocumentSessionHost;
    readonly zoom: number;
    getElementAnchorGeometry(blockId: string, anchorText?: string): { originX: number; scaleWidth: number; originY: number; boxHeight: number; isBox: boolean };
    schedulePaint(): void;
    readonly options: CanvasControllerOptions;
    readonly pageId: string;
    readonly drawing: Pick<DrawingSession, 'beginHandleDrag' | 'isCtrlDown' | 'isShiftDown'>;
    readonly renderer: Pick<InkRenderer, 'renderDirty' | 'strokeCache'>;
    readonly tools: Pick<ToolController, 'toolState'>;
    readonly ui: Pick<CanvasUI, 'emitSelection'>;
}

/** Live drag of one parametric control handle of the selected ShapeElement. */
interface ShapeHandleDragState {
    elementId: string;
    handleId: string;
    kind: ShapeHandleKind;
    /** Document-space geometry captured at pointerdown; every move re-applies from it. */
    startGeom: ShapeRenderGeometry;
    /** Handle position minus pointer position at grab time, so the handle does not jump. */
    grabOffsetX: number;
    grabOffsetY: number;
    /** Pre-drag state, pushed to the undo stack on pointerup only if something changed. */
    snapshot: HistorySnapshot;
    changed: boolean;
    /** Port the dragged connector endpoint is currently magnetized to (start / end handles only). */
    snap: SnapPortHit | null;
}

/** Screen-space pick radius of shape control handles. */
const SHAPE_HANDLE_HIT_RADIUS_PX = 12;

export class ShapeInteraction {
    private readonly deps: ShapeInteractionPorts;

    constructor(deps: ShapeInteractionPorts) {
        this.deps = deps;
    }
    private lastHandleTap: { shapeId: string; handleId: string; time: number; x: number; y: number } | null = null;
    activeAlignmentGuides: AlignmentGuide[] = [];
    handleDrag: ShapeHandleDragState | null = null;

    applyLinearSlide(elementId: string, start: ShapeRenderGeometry, segment: number, point: Point): boolean {
        const shape = this.deps.docSession.document.elements.find(el => el.id === elementId);
        if (shape?.type !== 'shape') return false;
        const next = slideLinearSegment(start, segment, point);
        const anchor = this.deps.getElementAnchorGeometry(shape.blockId, shape.anchorText);
        this.deps.docSession.setShapeGeometry(shape, next, anchor);
        this.deps.renderer.strokeCache.delete(shape.id);
        this.deps.docSession.rebuildIndex(this.deps.getDocHost());
        this.deps.renderer.renderDirty = true;
        this.deps.schedulePaint();
        return true;
    }

    commitLinearSlide(snapshot: HistorySnapshot): void {
        const host = this.deps.getDocHost();
        this.deps.docSession.commitHistorySnapshot(snapshot, host);
        this.deps.docSession.persistSoon(host);
        host.emitCanvasDirty();
    }

    /** Starts dragging a control handle of the selected shape when (docX, docY) is within the pick radius. */
    tryBeginHandleDrag(docX: number, docY: number, rawPoint: Point): boolean {
        const shape = this.deps.docSession.getSelectedShape();
        if (!shape) return false;
        const geom = this.deps.docSession.getShapeDocGeometry(shape, this.deps.getDocHost());
        const hitRadius = SHAPE_HANDLE_HIT_RADIUS_PX / this.deps.zoom;

        // When Ctrl is held on a linear shape: ALWAYS prioritize segment sliding over handles!
        if (this.deps.drawing.isCtrlDown && (shape.shapeType === 'line' || shape.shapeType === 'arrow')) {
            if (linearPathHit(geom, { x: docX, y: docY }, Math.max(hitRadius * 2.5, 24 / this.deps.zoom, 16))) {
                const segIdx = findClosestLinearSegment(geom, { x: docX, y: docY });
                this.startHandleDragSession(shape.id, `seg-slide-${segIdx}`, 'segment-mid', geom, 0, 0, docX, docY, rawPoint);
                return true;
            }
        }

        let best: { id: string; kind: ShapeHandleKind; x: number; y: number } | null = null;
        let bestDistance = Number.POSITIVE_INFINITY;
        for (const handle of getShapePlugin(shape.shapeType).getControlHandles(geom)) {
            const distance = Math.hypot(handle.x - docX, handle.y - docY);
            if (distance <= hitRadius && distance < bestDistance) {
                best = handle;
                bestDistance = distance;
            }
        }
        if (!best) {
            if ((shape.shapeType === 'line' || shape.shapeType === 'arrow') && linearPathHit(geom, { x: docX, y: docY }, hitRadius)) {
                const inserted = insertLinearNodeAtPoint(geom, { x: docX, y: docY });
                if (inserted) {
                    this.applyHandleGeometryMutation(shape, inserted.geom);
                    this.startHandleDragSession(shape.id, inserted.handleId, 'vertex', inserted.geom, 0, 0, docX, docY, rawPoint);
                    return true;
                }
            }
            return false;
        }

        const now = performance.now();
        const hitRadiusPx = SHAPE_HANDLE_HIT_RADIUS_PX / this.deps.zoom;
        const isDoubleTap = Boolean(
            this.lastHandleTap &&
            this.lastHandleTap.shapeId === shape.id &&
            this.lastHandleTap.handleId === best.id &&
            (now - this.lastHandleTap.time < 350) &&
            Math.hypot(best.x - this.lastHandleTap.x, best.y - this.lastHandleTap.y) < hitRadiusPx * 2
        );
        this.lastHandleTap = { shapeId: shape.id, handleId: best.id, time: now, x: best.x, y: best.y };

        if (isDoubleTap) {
            let nextGeom: ShapeRenderGeometry | null = null;
            if (best.id.startsWith('seg-mid-') || best.id === 'curve') {
                const segIdx = best.id.startsWith('seg-mid-') ? parseInt(best.id.slice('seg-mid-'.length), 10) : 0;
                const nodes = getLinearPathNodes(geom);
                const n0 = nodes[segIdx];
                const n1 = nodes[segIdx + 1];
                const isCurved = Boolean(n0?.handleOut || n1?.handleIn);
                nextGeom = isCurved
                    ? straightenLinearSegment(geom, segIdx)
                    : splitLinearSegment(geom, segIdx);
            } else if (best.id === 'start' || best.id === 'end' || best.id.startsWith('node-')) {
                const nodes = getLinearPathNodes(geom);
                const nodeIdx = best.id === 'start' ? 0 : best.id === 'end' ? nodes.length - 1 : parseInt(best.id.slice('node-'.length), 10);
                nextGeom = toggleLinearNodeKind(geom, nodeIdx);
            }
            if (nextGeom) {
                this.applyHandleGeometryMutation(shape, nextGeom, true);
                return true;
            }
        }

        this.startHandleDragSession(shape.id, best.id, best.kind, geom, best.x - docX, best.y - docY, docX, docY, rawPoint);
        return true;
    }

    private startHandleDragSession(
        elementId: string,
        handleId: string,
        kind: ShapeHandleKind,
        startGeom: ShapeRenderGeometry,
        grabOffsetX: number,
        grabOffsetY: number,
        docX: number,
        docY: number,
        rawPoint: Point,
    ): void {
        this.deps.drawing.beginHandleDrag(docX, docY, rawPoint);
        this.handleDrag = {
            elementId,
            handleId,
            kind,
            startGeom,
            grabOffsetX,
            grabOffsetY,
            snapshot: this.deps.docSession.createHistorySnapshot(this.deps.getDocHost()),
            changed: false,
            snap: null,
        };
    }

    private applyHandleGeometryMutation(shape: ShapeElement, nextGeom: ShapeRenderGeometry, emitDirty = false): void {
        const anchor = this.deps.getElementAnchorGeometry(shape.blockId, shape.anchorText);
        this.deps.docSession.recordHistory(this.deps.getDocHost());
        this.deps.docSession.setShapeGeometry(shape, nextGeom, anchor);
        this.deps.renderer.strokeCache.delete(shape.id);
        this.deps.docSession.rebuildIndex(this.deps.getDocHost());
        this.deps.renderer.renderDirty = true;
        this.deps.schedulePaint();
        this.deps.docSession.persistSoon(this.deps.getDocHost());
        if (emitDirty) {
            this.deps.options.eventBus?.emit('canvas:dirty', this.deps.pageId);
        }
    }

    updateHandleDrag(docPoint: { x: number; y: number }): void {
        const drag = this.handleDrag;
        if (!drag) return;
        const shape = this.deps.docSession.document.elements.find(el => el.id === drag.elementId);
        if (!shape || shape.type !== 'shape') return;

        const plugin = getShapePlugin(shape.shapeType);
        const anchor = this.deps.getElementAnchorGeometry(shape.blockId, shape.anchorText);
        let target = { x: docPoint.x + drag.grabOffsetX, y: docPoint.y + drag.grabOffsetY };
        let regularize = Boolean(this.deps.tools.toolState.shape.regularize || this.deps.drawing.isShiftDown);

        // Inverse rotate target point for local slider handles (radius / parametric 3D)
        if (drag.handleId === 'radius' || drag.handleId.startsWith('param-')) {
            if (drag.startGeom.rotation) {
                const norm = plugin.normalizeGeometry(drag.startGeom);
                const cx = (norm.x0 + norm.x1) / 2;
                const cy = (norm.y0 + norm.y1) / 2;
                target = rotatePoint(target.x, target.y, cx, cy, -drag.startGeom.rotation);
            }
        }

        // Connector endpoints magnetize to nearby ports; leaving the 14px radius releases them
        if (isConnectorShape(shape) && (drag.handleId === 'start' || drag.handleId === 'end')) {
            drag.snap = this.deps.docSession.findSnapPort(target, this.deps.getDocHost(), shape.id);
            if (drag.snap) {
                target = { x: drag.snap.x, y: drag.snap.y };
                regularize = false;
            }
        }

        // Fusion 360 style CAD point alignment guides ("a la altura" & vertical columns)
        const isGuideBypassed = Boolean(this.deps.drawing.isShiftDown);
        if (!isGuideBypassed && !drag.snap && drag.handleId !== 'rotate') {
            const tol = 6 / this.deps.zoom;
            const refPoints = this.deps.docSession.getAllReferencePoints(this.deps.getDocHost(), shape.id);
            if (!plugin.isClosed && shape.pathNodes && shape.pathNodes.length > 1) {
                const geom = this.deps.docSession.getShapeDocGeometry(shape, this.deps.getDocHost());
                const nodes = getLinearPathNodes(geom);
                for (let i = 0; i < nodes.length; i++) {
                    const nodeHandleId = i === 0 ? 'start' : i === nodes.length - 1 ? 'end' : `node-${i}`;
                    if (drag.handleId !== nodeHandleId) {
                        refPoints.push({ x: nodes[i].x, y: nodes[i].y });
                    }
                }
            }
            const pointGuide = computePointAlignmentGuides(target, refPoints, tol);
            if (pointGuide.deltaY !== 0) {
                target.y = pointGuide.snappedPoint.y;
            }
            if (pointGuide.deltaX !== 0) {
                target.x = pointGuide.snappedPoint.x;
            }
            this.activeAlignmentGuides = pointGuide.guides;
        } else if (drag.handleId === 'rotate') {
            this.activeAlignmentGuides = [];
        }

        const next = plugin.applyHandleDrag(drag.startGeom, drag.handleId, target, regularize);
        this.deps.docSession.setShapeGeometry(shape, next, anchor, regularize && !drag.snap);

        drag.changed = true;
        this.deps.renderer.strokeCache.delete(shape.id);
        // Connectors glued to this shape follow the resize / reshape live
        this.deps.docSession.followConnectors(new Set([shape.id]), this.deps.getDocHost());
        this.deps.renderer.renderDirty = true;
        this.deps.schedulePaint();
    }

    finishHandleDrag(): void {
        this.activeAlignmentGuides = [];
        const drag = this.handleDrag;
        this.handleDrag = null;
        if (!drag || !drag.changed) return;
        const shape = this.deps.docSession.document.elements.find(el => el.id === drag.elementId);
        if (shape && isConnectorShape(shape) && (drag.handleId === 'start' || drag.handleId === 'end')) {
            this.deps.docSession.bindEndpoint(shape, drag.handleId, drag.snap);
        }
        this.deps.docSession.commitHistorySnapshot(drag.snapshot, this.deps.getDocHost());
        this.deps.docSession.rebuildIndex(this.deps.getDocHost());
        this.deps.ui.emitSelection();
        this.deps.renderer.renderDirty = true;
        this.deps.schedulePaint();
        this.deps.docSession.persistSoon(this.deps.getDocHost());
        this.deps.options.eventBus?.emit('canvas:dirty', this.deps.pageId);
    }

    /** Pointer cancelled mid-drag: restore the pre-drag document and keep the shape selected. */
    revertHandleDrag(): void {
        this.activeAlignmentGuides = [];
        const drag = this.handleDrag;
        this.handleDrag = null;
        if (!drag || !drag.changed) return;
        this.deps.docSession.restoreHandleSnapshot(drag.snapshot, drag.elementId, this.deps.getDocHost());
    }
}
