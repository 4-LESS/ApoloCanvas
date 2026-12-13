import type {
    BoundingBox,
    CanvasElement,
    EraserMode,
    LassoMode,
    PenProfileId,
    Point,
    ShapeElement,
    StrokeElement,
    StrokeStyle,
    ToolType,
} from '../../core/types.ts';
import type { AlignmentGuide, ShapeRenderGeometry, ShapeStyleConfig, SnapPortHit } from '../shapes/index.ts';
import {
    buildBlobGeometryFromPoints,
    computePointAlignmentGuides,
    getLinearPathNodes,
    getShapePlugin,
    rotatePoint,
    shapeElementStyle,
    shapeElementToGeometry,
} from '../shapes/index.ts';
type ShapeDocGeometry = Parameters<ReturnType<typeof getShapePlugin>['normalizeGeometry']>[0];
import type { PointBuffer } from '../input/PointBuffer.ts';
import type { RecognizedShape } from '../../tools/ShapeRecognizer.ts';
import {
    applyStrokePattern,
    bakeLiveStrokeSegment,
    drawPatternedStrokePath,
    getOrCreateStrokeSprite,
    renderContinuousSolidStroke,
    type LiveBakeState,
} from '../PatternedStrokeRenderer.ts';
import { DEFAULT_INK_LIMITS, splitStrokeIntoValidRuns } from '../anchoring/InkBoundary.ts';
import { isDarkTheme } from '../../ui/theme.ts';
import { BoundedStrokeCache } from '../StrokeSpriteCache.ts';

export interface AnchorGeometry {
    originX: number;
    scaleWidth: number;
    originY: number;
    boxHeight: number;
    isBox: boolean;
}

export interface InkRendererHost {
    readonly drawing: {
        readonly hoverSnapPort: SnapPortHit | null;
        readonly barrelActive: boolean;
        readonly movingSelection: boolean;
        readonly isShiftDown: boolean;
        readonly activeStart: Point | null;
        readonly activeAnchor: { blockId: string; text: string } | null;
        readonly points: PointBuffer;
        readonly hasPrediction: boolean;
        readonly predictedPoint: Point;
    };
    readonly tools: {
        readonly tool: ToolType;
        readonly shapeType: ShapeElement['shapeType'];
        readonly straightenLines: boolean;
        readonly lassoMode: LassoMode;
        readonly eraserRadius: number;
        readonly eraserMode: EraserMode;
        readonly style: StrokeStyle;
        readonly penProfileId: PenProfileId;
    };
    isDestroyed(): boolean;
    isLiveTransforming(): boolean;
    isReadonly(): boolean;
    isFocusMode(): boolean;
    getViewport(): HTMLElement;
    getScroller(): HTMLElement;
    getLayer(): HTMLElement;
    getCanvases(): { wet: HTMLCanvasElement; dry: HTMLCanvasElement; highlighterDry: HTMLCanvasElement };
    getContexts(): { wet: CanvasRenderingContext2D; dry: CanvasRenderingContext2D; highlighterDry: CanvasRenderingContext2D };
    getZoom(): number;
    getLastAppliedZoom(): number;
    applyContentZoom(): void;
    getCurrentScroll(): { left: number; top: number };
    getDpr(): number;
    beginPaintGeomCache(): void;
    endPaintGeomCache(): void;
    getElementAnchorGeometry(blockId: string, anchorText?: string): AnchorGeometry;
    queryVisible(viewport: BoundingBox): CanvasElement[];
    findSpaceElementById(spaceId: string): HTMLElement | null;
    findShapeById(elementId: string): ShapeElement | null;
    getShapeDocGeometry(shape: ShapeElement): ShapeRenderGeometry;
    paintRemoteOverlay(ctx: CanvasRenderingContext2D): void;
    hasHandleDrag(): boolean;
    getSnapPreview(): RecognizedShape | null;
    readActivePoints(): Point[];
    getShapeToolState(): {
        shapeType?: ShapeElement['shapeType'];
        color?: string;
        width?: number;
        pattern?: StrokeStyle['pattern'];
        opacity?: number;
        fillEnabled?: boolean;
        fillColor?: string;
        fillOpacity?: number;
        fillPattern?: ShapeStyleConfig['fillPattern'];
        fillDensity?: number;
        regularize?: boolean;
    };
    getDocumentContentBounds(): { contentTop: number };
    getLiveBakeState(): LiveBakeState;
    resolveConnectorSnaps(shapeType: ShapeElement['shapeType'], start: Point, end: Point): { start: SnapPortHit | null; end: SnapPortHit | null };
    getAllReferencePoints(): Array<{ x: number; y: number }>;
    setActiveAlignmentGuides(guides: AlignmentGuide[]): void;
    getActiveAlignmentGuides(): readonly AlignmentGuide[];
    hasSelection(): boolean;
    paintSelection(): void;
    metrics?: {
        time<T>(name: 'paint' | 'focusPaint', fn: () => T): T;
        painted(now: number): void;
        sprite(start: number, result: HTMLCanvasElement | null, prior: HTMLCanvasElement | undefined): void;
    };
}

export interface InkLayerStats {
    layerBytes: number;
    cacheBytes: number;
    totalBytes: number;
}

/**
 * Owns offscreen/onscreen ink layer accounting, bounded sprite cache,
 * DPR backing-store sizing (capped at 4096px), and clean resource release.
 */
export class InkRenderer {
    readonly strokeCache = new BoundedStrokeCache(64 * 1024 * 1024) as unknown as Map<string, HTMLCanvasElement>;
    renderDirty = true;
    liveBase = false;
    lastPaintState: { zoom: number; sx: number; sy: number } | null = null;

    computeBackingSize(cssWidth: number, cssHeight: number, dpr: number): { width: number; height: number } {
        const safeDpr = Math.max(1, dpr || 1);
        const maxDim = 4096;
        return {
            width: Math.max(1, Math.min(maxDim, Math.round(Math.max(1, cssWidth) * safeDpr))),
            height: Math.max(1, Math.min(maxDim, Math.round(Math.max(1, cssHeight) * safeDpr))),
        };
    }

    estimateMemoryBytes(canvases: readonly { width: number; height: number }[]): InkLayerStats {
        let layerBytes = 0;
        for (const c of canvases) {
            layerBytes += Math.max(0, (c.width || 0) * (c.height || 0) * 4);
        }
        let cacheBytes = 0;
        for (const bitmap of this.strokeCache.values()) {
            cacheBytes += Math.max(0, (bitmap.width || 0) * (bitmap.height || 0) * 4);
        }
        return {
            layerBytes,
            cacheBytes,
            totalBytes: layerBytes + cacheBytes,
        };
    }

    invalidateAll(): void {
        this.strokeCache.clear();
        this.renderDirty = true;
    }

    paintHighlighterStroke(
        element: StrokeElement,
        context: CanvasRenderingContext2D,
        geom: { originX: number; scaleWidth: number; originY: number; boxHeight: number; isBox: boolean },
        isDark: boolean,
    ): void {
        const contentLeft = geom.originX;
        const contentWidth = geom.scaleWidth;
        const blockTop = geom.originY;
        const data = element.points;
        if (data.length < 4) return;

        context.save();
        if (geom.isBox) {
            context.beginPath();
            context.rect(contentLeft, blockTop, contentWidth, geom.boxHeight);
            context.clip();
        }
        context.globalCompositeOperation = isDark ? 'screen' : 'multiply';
        context.strokeStyle = element.style.color;
        context.lineWidth = element.style.width;
        context.globalAlpha = element.style.opacity || 0.45;
        context.lineCap = element.style.lineCap ?? 'round';
        context.lineJoin = 'round';

        if (data.length === 4) {
            context.beginPath();
            context.arc(
                contentLeft + data[0] * contentWidth,
                blockTop + data[1] * contentWidth,
                element.style.width / 2,
                0,
                Math.PI * 2,
            );
            context.fillStyle = element.style.color;
            context.fill();
        } else {
            context.beginPath();
            context.moveTo(contentLeft + data[0] * contentWidth, blockTop + data[1] * contentWidth);
            for (let i = 4; i < data.length; i += 4) {
                context.lineTo(contentLeft + data[i] * contentWidth, blockTop + data[i + 1] * contentWidth);
            }
            context.stroke();
        }
        context.restore();
    }

    paintEraserReticle(
        context: CanvasRenderingContext2D,
        points: PointBuffer,
        eraserRadius: number,
        eraserMode: EraserMode,
        zoom: number,
    ): void {
        if (points.size === 0) return;
        const lastX = points.getX(points.size - 1);
        const lastY = points.getY(points.size - 1);
        const radius = Math.max(10, eraserRadius);

        context.save();
        context.beginPath();
        context.arc(lastX, lastY, radius, 0, Math.PI * 2);
        context.fillStyle = 'rgba(239, 68, 68, 0.12)';
        context.fill();

        context.strokeStyle = eraserMode === 'whole' ? '#EF4444' : '#F97316';
        context.lineWidth = 1.8 / zoom;
        if (eraserMode === 'whole') {
            context.setLineDash([]);
            context.stroke();

            context.beginPath();
            context.arc(lastX, lastY, 2.5 / zoom, 0, Math.PI * 2);
            context.fillStyle = '#EF4444';
            context.fill();
        } else {
            context.setLineDash([4, 4]);
            context.stroke();
        }
        context.restore();
    }

    paintLasso(
        ctx: CanvasRenderingContext2D,
        lassoMode: LassoMode,
        activeStart: Point | null,
        points: PointBuffer,
    ): void {
        ctx.save();
        ctx.strokeStyle = '#2F6BFF';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();

        if (lassoMode === 'rect' && activeStart) {
            const endX = points.getX(points.size - 1);
            const endY = points.getY(points.size - 1);
            const rx = Math.min(activeStart.x, endX);
            const ry = Math.min(activeStart.y, endY);
            const rw = Math.abs(endX - activeStart.x);
            const rh = Math.abs(endY - activeStart.y);
            ctx.fillStyle = 'rgba(47, 107, 255, 0.08)';
            ctx.fillRect(rx, ry, rw, rh);
            ctx.strokeRect(rx, ry, rw, rh);
        } else {
            ctx.moveTo(points.getX(0), points.getY(0));
            for (let i = 1; i < points.size; i++) ctx.lineTo(points.getX(i), points.getY(i));
            ctx.stroke();
        }
        ctx.restore();
    }

    paintAlignmentGuides(
        ctx: CanvasRenderingContext2D,
        guides: readonly AlignmentGuide[],
        zoom: number,
    ): void {
        if (!guides || guides.length === 0) return;
        ctx.save();
        ctx.strokeStyle = '#00C8FF';
        ctx.lineWidth = 1.25 / zoom;
        ctx.setLineDash([4 / zoom, 3 / zoom]);
        ctx.beginPath();
        for (const g of guides) {
            if (g.axis === 'x') {
                ctx.moveTo(g.position, g.from);
                ctx.lineTo(g.position, g.to);
            } else {
                ctx.moveTo(g.from, g.position);
                ctx.lineTo(g.to, g.position);
            }
        }
        ctx.stroke();

        for (const g of guides) {
            if (g.refPoint) {
                const r = 3 / zoom;
                ctx.beginPath();
                ctx.arc(g.refPoint.x, g.refPoint.y, r, 0, Math.PI * 2);
                ctx.fillStyle = '#00C8FF';
                ctx.fill();
                ctx.strokeStyle = '#FFFFFF';
                ctx.lineWidth = 1 / zoom;
                ctx.setLineDash([]);
                ctx.stroke();
            }
        }
        ctx.restore();
    }

    paintSelectionBox(
        ctx: CanvasRenderingContext2D,
        bounds: BoundingBox,
        zoom: number,
    ): void {
        const padding = 6;
        const x = bounds.minX - padding;
        const y = bounds.minY - padding;
        const w = bounds.maxX - bounds.minX + padding * 2;
        const h = bounds.maxY - bounds.minY + padding * 2;

        ctx.save();
        const strokeW = 1.5 / zoom;
        const handleStrokeW = 2 / zoom;
        const rCorner = 6 / zoom;
        const rMid = 5 / zoom;

        ctx.fillStyle = 'rgba(47, 107, 255, 0.06)';
        ctx.strokeStyle = '#2F6BFF';
        ctx.lineWidth = strokeW;
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);

        const handles = [
            { x: x, y: y, r: rCorner },
            { x: x + w, y: y, r: rCorner },
            { x: x, y: y + h, r: rCorner },
            { x: x + w, y: y + h, r: rCorner },
            { x: x + w / 2, y: y, r: rMid },
            { x: x + w / 2, y: y + h, r: rMid },
            { x: x, y: y + h / 2, r: rMid },
            { x: x + w, y: y + h / 2, r: rMid },
        ];
        for (const hp of handles) {
            ctx.beginPath();
            ctx.arc(hp.x, hp.y, hp.r, 0, Math.PI * 2);
            ctx.fillStyle = '#FFFFFF';
            ctx.fill();
            ctx.lineWidth = handleStrokeW;
            ctx.strokeStyle = '#2F6BFF';
            ctx.stroke();
        }
        ctx.restore();
    }

    paintShapeSelection(
        ctx: CanvasRenderingContext2D,
        shape: ShapeElement,
        geom: ShapeDocGeometry,
        zoom: number,
        activeHandleId: string,
        dragSnap: SnapPortHit | null,
        paintSnapTargets: (hits: Array<SnapPortHit | null | undefined>) => void,
    ): void {
        const plugin = getShapePlugin(shape.shapeType);
        const norm = plugin.normalizeGeometry(geom);
        const accent = '#2F6BFF';
        const padding = 6;

        ctx.save();
        const rot = norm.rotation || shape.rotation || 0;
        if (rot !== 0) {
            const cx = (norm.x0 + norm.x1) / 2;
            const cy = (norm.y0 + norm.y1) / 2;
            ctx.translate(cx, cy);
            ctx.rotate(rot);
            ctx.translate(-cx, -cy);
        }
        ctx.strokeStyle = accent;
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 1 / zoom;
        ctx.setLineDash([4 / zoom, 3 / zoom]);
        const rMinX = Math.min(norm.x0, norm.x1);
        const rMaxX = Math.max(norm.x0, norm.x1);
        const rMinY = Math.min(norm.y0, norm.y1);
        const rMaxY = Math.max(norm.y0, norm.y1);
        if (shape.shapeType !== 'line' && shape.shapeType !== 'arrow') {
            ctx.strokeRect(
                rMinX - padding,
                rMinY - padding,
                rMaxX - rMinX + padding * 2,
                rMaxY - rMinY + padding * 2,
            );
        }
        ctx.restore();
        ctx.save();

        if (shape.shapeType === 'line' || shape.shapeType === 'arrow') {
            const nodes = getLinearPathNodes(geom);
            ctx.save();
            ctx.strokeStyle = '#00A3FF';
            ctx.globalAlpha = 0.65;
            ctx.lineWidth = 1 / zoom;
            ctx.setLineDash([3 / zoom, 3 / zoom]);
            for (const node of nodes) {
                if (node.handleIn) {
                    ctx.beginPath();
                    ctx.moveTo(node.x, node.y);
                    ctx.lineTo(node.handleIn.x, node.handleIn.y);
                    ctx.stroke();
                }
                if (node.handleOut) {
                    ctx.beginPath();
                    ctx.moveTo(node.x, node.y);
                    ctx.lineTo(node.handleOut.x, node.handleOut.y);
                    ctx.stroke();
                }
            }
            ctx.restore();
        } else if (norm.controlPoint) {
            ctx.beginPath();
            ctx.moveTo(norm.x0, norm.y0);
            ctx.lineTo(norm.controlPoint.x, norm.controlPoint.y);
            ctx.lineTo(norm.x1, norm.y1);
            ctx.stroke();
        }
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;

        const radius = 6 / zoom;
        const diamond = 7 / zoom;
        const handles = plugin.getControlHandles(geom);

        const rotHandle = handles.find(h => h.kind === 'rotate');
        if (rotHandle) {
            const minX = Math.min(norm.x0, norm.x1);
            const maxX = Math.max(norm.x0, norm.x1);
            const minY = Math.min(norm.y0, norm.y1);
            const midX = (minX + maxX) / 2;
            const cx = (norm.x0 + norm.x1) / 2;
            const cy = (norm.y0 + norm.y1) / 2;
            const stemStart = rot !== 0
                ? rotatePoint(midX, minY, cx, cy, rot)
                : { x: midX, y: minY };

            ctx.save();
            ctx.strokeStyle = accent;
            ctx.lineWidth = 1.5 / zoom;
            ctx.setLineDash([2 / zoom, 2 / zoom]);
            ctx.beginPath();
            ctx.moveTo(stemStart.x, stemStart.y);
            ctx.lineTo(rotHandle.x, rotHandle.y);
            ctx.stroke();
            ctx.restore();
        }

        for (const handle of handles) {
            const isActive = handle.id === activeHandleId;
            ctx.beginPath();
            if (handle.kind === 'curve' || handle.kind === 'radius' || handle.kind === 'param') {
                ctx.moveTo(handle.x, handle.y - diamond);
                ctx.lineTo(handle.x + diamond, handle.y);
                ctx.lineTo(handle.x, handle.y + diamond);
                ctx.lineTo(handle.x - diamond, handle.y);
                ctx.closePath();
                ctx.fillStyle = isActive ? '#FFFFFF' : accent;
                ctx.fill();
                ctx.strokeStyle = isActive ? accent : '#FFFFFF';
            } else if (handle.kind === 'bezier-in' || handle.kind === 'bezier-out') {
                const rBez = 4.5 / zoom;
                ctx.arc(handle.x, handle.y, isActive ? rBez * 1.3 : rBez, 0, Math.PI * 2);
                ctx.fillStyle = isActive ? '#00A3FF' : '#FFFFFF';
                ctx.fill();
                ctx.strokeStyle = '#00A3FF';
            } else if (handle.kind === 'segment-mid') {
                const rMid = 4 / zoom;
                ctx.arc(handle.x, handle.y, isActive ? rMid * 1.3 : rMid, 0, Math.PI * 2);
                ctx.fillStyle = isActive ? accent : '#FFFFFF';
                ctx.fill();
                ctx.strokeStyle = accent;
            } else if (handle.kind === 'rotate') {
                const rRot = 6.5 / zoom;
                ctx.arc(handle.x, handle.y, isActive ? rRot * 1.3 : rRot, 0, Math.PI * 2);
                ctx.fillStyle = isActive ? accent : '#FFFFFF';
                ctx.fill();
                ctx.strokeStyle = accent;
            } else {
                ctx.arc(handle.x, handle.y, isActive ? radius * 1.3 : radius, 0, Math.PI * 2);
                ctx.fillStyle = isActive ? accent : '#FFFFFF';
                ctx.fill();
                ctx.strokeStyle = accent;
            }
            ctx.lineWidth = 2 / zoom;
            ctx.stroke();
        }
        ctx.restore();

        if (dragSnap) {
            paintSnapTargets([dragSnap]);
        }

        if (plugin.category?.startsWith('electrical')) {
            ctx.save();
            const pinR = 3.2 / zoom;
            ctx.fillStyle = '#00A3FF';
            ctx.strokeStyle = '#FFFFFF';
            ctx.lineWidth = 1.5 / zoom;
            for (const port of plugin.getSnapPorts(geom)) {
                ctx.beginPath();
                ctx.arc(port.x, port.y, pinR, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
            }
            ctx.restore();
        }
    }

    positionLayer(layer: HTMLElement, isFocusMode: boolean, scrollLeft: number, scrollTop: number): void {
        if (isFocusMode) {
            layer.style.top = layer.style.left = '0px';
            return;
        }
        layer.style.top = `${scrollTop}px`;
        layer.style.left = `${scrollLeft}px`;
    }

    resizeCanvases(
        layer: HTMLElement,
        canvases: { wet: HTMLCanvasElement; dry: HTMLCanvasElement; highlighterDry: HTMLCanvasElement },
        viewportWidth: number,
        viewportHeight: number,
        dpr: number,
    ): boolean {
        const width = Math.max(1, viewportWidth);
        const height = Math.max(1, viewportHeight);

        layer.style.width = `${width}px`;
        layer.style.height = `${height}px`;
        canvases.wet.style.width = `${width}px`;
        canvases.wet.style.height = `${height}px`;
        canvases.dry.style.width = `${width}px`;
        canvases.dry.style.height = `${height}px`;
        canvases.highlighterDry.style.width = `${width}px`;
        canvases.highlighterDry.style.height = `${height}px`;

        const { width: targetW, height: targetH } = this.computeBackingSize(width, height, dpr);
        if (canvases.wet.width !== targetW || canvases.wet.height !== targetH) {
            canvases.wet.width = targetW;
            canvases.wet.height = targetH;
            canvases.dry.width = targetW;
            canvases.dry.height = targetH;
            canvases.highlighterDry.width = targetW;
            canvases.highlighterDry.height = targetH;
            this.renderDirty = true;
            return true;
        }
        return false;
    }

    isHighlighter(element: CanvasElement): boolean {
        if (element.type !== 'stroke') return false;
        if (element.style.isHighlighter) return true;
        if (element.style.profile === 'hlr' || element.style.profile === 'hlf') return true;
        if (element.style.opacity <= 0.6 && (element.style.color === '#F5C400' || element.style.width >= 10)) {
            return true;
        }
        return false;
    }

    getOrCreateStrokeCache(
        el: StrokeElement,
        geom: AnchorGeometry,
        zoom: number,
        dpr: number,
        spriteMetric?: (start: number, result: HTMLCanvasElement | null, prior: HTMLCanvasElement | undefined) => void,
    ): HTMLCanvasElement | null {
        const ratio = Math.max(1, dpr || 1);
        const prior = spriteMetric ? this.strokeCache.get(el.id) : undefined;
        const start = spriteMetric ? performance.now() : 0;
        const result = getOrCreateStrokeSprite(el, this.strokeCache as unknown as Map<string, HTMLCanvasElement>, geom, zoom, ratio);
        spriteMetric?.(start, result, prior);
        return result;
    }

    paintShape(
        shape: ShapeElement,
        context: CanvasRenderingContext2D,
        contentLeft: number,
        contentWidth: number,
        blockTop: number,
        styleOverride?: Partial<ShapeStyleConfig>,
    ): void {
        const plugin = getShapePlugin(shape.shapeType);
        const geom = shapeElementToGeometry(shape, contentLeft, blockTop, contentWidth);
        const rot = geom.rotation ?? shape.rotation ?? 0;
        if (rot !== 0) {
            const norm = plugin.normalizeGeometry(geom);
            const cx = (norm.x0 + norm.x1) / 2;
            const cy = (norm.y0 + norm.y1) / 2;
            context.save();
            context.translate(cx, cy);
            context.rotate(rot);
            context.translate(-cx, -cy);
            plugin.renderCanvas(context, geom, shapeElementStyle(shape, styleOverride));
            context.restore();
        } else {
            plugin.renderCanvas(context, geom, shapeElementStyle(shape, styleOverride));
        }
    }

    paintSnapPreview(context: CanvasRenderingContext2D, preview: RecognizedShape, style: StrokeStyle, zoom: number): void {
        const plugin = getShapePlugin(preview.type);
        const geom: ShapeRenderGeometry = {
            x0: preview.start.x,
            y0: preview.start.y,
            x1: preview.end.x,
            y1: preview.end.y,
            regularize: preview.regularize,
            ...(preview.vertices ? { vertices: preview.vertices.map(v => ({ x: v.x, y: v.y })) } : {}),
        };
        plugin.renderCanvas(context, geom, {
            strokeColor: '#2F6BFF',
            strokeWidth: style.width + 8 / zoom,
            strokeOpacity: 0.18,
            fillEnabled: false,
        });
        plugin.renderCanvas(context, geom, {
            strokeColor: style.color,
            strokeWidth: style.width,
            strokePattern: style.pattern,
            strokeOpacity: style.opacity,
            fillEnabled: false,
        });
    }

    paintSnapTargets(
        context: CanvasRenderingContext2D,
        hits: Array<SnapPortHit | null | undefined>,
        zoom: number,
        findShapeById: (id: string) => ShapeElement | null,
        getShapeDocGeometry: (shape: ShapeElement) => ShapeRenderGeometry,
    ): void {
        const accent = '#2F6BFF';
        const painted = new Set<string>();
        context.save();
        context.setLineDash([]);
        for (const hit of hits) {
            if (!hit) continue;
            if (!painted.has(hit.elementId)) {
                painted.add(hit.elementId);
                const target = findShapeById(hit.elementId);
                if (target) {
                    context.fillStyle = accent;
                    context.globalAlpha = 0.45;
                    for (const port of getShapePlugin(target.shapeType).getSnapPorts(getShapeDocGeometry(target))) {
                        context.beginPath();
                        context.arc(port.x, port.y, 2.5 / zoom, 0, Math.PI * 2);
                        context.fill();
                    }
                }
            }
            context.globalAlpha = 1;
            context.strokeStyle = accent;
            context.lineWidth = 2 / zoom;
            context.beginPath();
            context.arc(hit.x, hit.y, 6 / zoom, 0, Math.PI * 2);
            context.stroke();
        }
        context.restore();
    }

    paintElement(
        element: CanvasElement,
        context: CanvasRenderingContext2D,
        geom: AnchorGeometry,
        zoom: number,
        dpr: number,
        spriteMetric?: (start: number, result: HTMLCanvasElement | null, prior: HTMLCanvasElement | undefined) => void,
    ): void {
        const contentLeft = geom.originX;
        const contentWidth = geom.scaleWidth;
        const blockTop = geom.originY;

        context.save();
        if (geom.isBox) {
            context.beginPath();
            context.rect(contentLeft, blockTop, contentWidth, geom.boxHeight);
            context.clip();
        }

        if (element.url) {
            context.save();
            context.strokeStyle = '#6C3FD1';
            context.globalAlpha = 0.25;
            context.lineWidth = element.style.width + 8;
            context.lineCap = 'round';
            context.lineJoin = 'round';
            if (element.type === 'stroke') {
                const data = element.points;
                if (data.length >= 4) {
                    context.beginPath();
                    context.moveTo(contentLeft + data[0] * contentWidth, blockTop + data[1] * contentWidth);
                    for (let i = 4; i < data.length; i += 4) {
                        context.lineTo(contentLeft + data[i] * contentWidth, blockTop + data[i + 1] * contentWidth);
                    }
                    context.stroke();
                }
            } else {
                this.paintShape(element, context, contentLeft, contentWidth, blockTop, {
                    strokeColor: '#6C3FD1',
                    strokeWidth: element.style.width + 8,
                    strokeOpacity: 0.25,
                    fillEnabled: false,
                });
            }
            context.restore();
        }

        context.strokeStyle = element.style.color;
        context.lineWidth = element.style.width;
        context.globalAlpha = element.style.opacity;
        context.lineCap = element.style.lineCap ?? 'round';
        context.lineJoin = 'round';
        if (element.type !== 'stroke' || element.style.pattern === 'solid') {
            applyStrokePattern(context, element.style.pattern, element.style.width, element.style.lineCap ?? 'round');
        }

        if (element.type === 'stroke') {
            const data = element.points;
            if (data.length >= 4) {
                if (element.style.pattern !== 'solid') {
                    drawPatternedStrokePath(context, data, contentLeft, contentWidth, blockTop, element.style);
                } else {
                    const cacheCanvas = this.getOrCreateStrokeCache(element, geom, zoom, dpr, spriteMetric);
                    if (cacheCanvas && typeof context.drawImage === 'function') {
                        const meta = (cacheCanvas as unknown as { _cacheMeta?: { pad?: number; cssW?: number; cssH?: number } })._cacheMeta;
                        const pad = meta?.pad ?? (Math.ceil(element.style.width * 2) + 8);
                        const cssW = meta?.cssW ?? cacheCanvas.width;
                        const cssH = meta?.cssH ?? cacheCanvas.height;
                        const docMinX = contentLeft + element.bounds.minX * contentWidth;
                        const docMinY = blockTop + element.bounds.minY * contentWidth;
                        context.save();
                        context.globalAlpha = 1;
                        context.drawImage(cacheCanvas, docMinX - pad, docMinY - pad, cssW, cssH);
                        context.restore();
                    } else {
                        const points: { x: number; y: number; pressure?: number; time?: number }[] = [];
                        for (let i = 0; i < data.length; i += 4) {
                            points.push({
                                x: contentLeft + data[i] * contentWidth,
                                y: blockTop + data[i + 1] * contentWidth,
                                pressure: data[i + 2],
                                time: data[i + 3],
                            });
                        }
                        renderContinuousSolidStroke(context, points, element.style);
                    }
                }
            }
        } else {
            this.paintShape(element, context, contentLeft, contentWidth, blockTop);
        }

        context.setLineDash([]);
        context.restore();
    }

    paintActivePatternedStroke(
        context: CanvasRenderingContext2D,
        pointsBuffer: PointBuffer,
        anchorGeom: AnchorGeometry,
        style: StrokeStyle,
    ): void {
        if (pointsBuffer.size === 0) return;
        const points = pointsBuffer.toArray();
        for (let i = 0; i < points.length; i += 4) {
            points[i] = (points[i] - anchorGeom.originX) / anchorGeom.scaleWidth;
            points[i + 1] = (points[i + 1] - anchorGeom.originY) / anchorGeom.scaleWidth;
        }
        drawPatternedStrokePath(
            context,
            points,
            anchorGeom.originX,
            anchorGeom.scaleWidth,
            anchorGeom.originY,
            style,
        );
    }

    paintRemoteElementIncremental(element: CanvasElement, host: InkRendererHost): boolean {
        const zoom = host.getZoom();
        const scroll = host.getCurrentScroll();
        if (host.isDestroyed() || host.isLiveTransforming() || this.renderDirty || host.isReadonly() || element.type !== 'stroke' || !this.lastPaintState) {
            return false;
        }
        if (this.lastPaintState.zoom !== zoom || this.lastPaintState.sx !== scroll.left || this.lastPaintState.sy !== scroll.top) {
            return false;
        }
        const viewportEl = host.getViewport();
        const width = Math.max(1, viewportEl.clientWidth);
        const height = Math.max(1, viewportEl.clientHeight);
        const canvases = host.getCanvases();
        if (canvases.dry.width <= 0 || canvases.dry.height <= 0) return false;

        const ratioX = canvases.wet.width / width;
        const ratioY = canvases.wet.height / height;
        const transform = [ratioX * zoom, 0, 0, ratioY * zoom, -ratioX * scroll.left, -ratioY * scroll.top] as const;

        const isDark = isDarkTheme();
        const contexts = host.getContexts();
        host.beginPaintGeomCache();
        try {
            const geom = host.getElementAnchorGeometry(element.blockId, element.anchorText);
            if (this.isHighlighter(element)) {
                contexts.highlighterDry.save();
                contexts.highlighterDry.setTransform(...transform);
                this.paintHighlighterStroke(element as StrokeElement, contexts.highlighterDry, geom, isDark);
                contexts.highlighterDry.restore();
            } else {
                contexts.dry.save();
                contexts.dry.setTransform(...transform);
                this.paintElement(element, contexts.dry, geom, zoom, host.getDpr(), host.metrics?.sprite);
                contexts.dry.restore();
            }
            return true;
        } catch {
            return false;
        } finally {
            host.endPaintGeomCache();
        }
    }

    paintActive(host: InkRendererHost): void {
        const tool = host.tools.tool;
        const contexts = host.getContexts();
        const context = contexts.wet;
        const points = host.drawing.points;
        const zoom = host.getZoom();
        const style = host.tools.style;

        if (tool === 'eraser' || host.drawing.barrelActive) {
            this.paintEraserReticle(context, points, host.tools.eraserRadius, host.tools.eraserMode, zoom);
            return;
        }

        const snapPreview = host.getSnapPreview();
        if (snapPreview && (tool === 'pen' || tool === 'highlighter')) {
            this.paintSnapPreview(context, snapPreview, style, zoom);
            return;
        }

        const bounds = host.getDocumentContentBounds();
        const forbiddenY = bounds.contentTop > 0 ? bounds.contentTop - DEFAULT_INK_LIMITS.topMarginPx : -Infinity;
        const isDark = isDarkTheme();
        const activeStart = host.drawing.activeStart;
        const activeAnchor = host.drawing.activeAnchor;

        context.save();
        if (activeAnchor && activeAnchor.blockId.startsWith('space:')) {
            const geom = host.getElementAnchorGeometry(activeAnchor.blockId);
            context.beginPath();
            context.rect(geom.originX, geom.originY, geom.scaleWidth, geom.boxHeight);
            context.clip();
        }

        if (tool === 'shape') {
            if (activeStart && points.size > 0) {
                const shapeTool = host.getShapeToolState();
                const shapeType = shapeTool.shapeType || host.tools.shapeType || 'rectangle';
                const shapePlugin = getShapePlugin(shapeType);
                const lastDocPt = { x: points.getX(points.size - 1), y: points.getY(points.size - 1) };

                let geom: ShapeRenderGeometry;
                if (shapePlugin.id === 'blob') {
                    host.setActiveAlignmentGuides([]);
                    const rawPts = host.readActivePoints();
                    geom = rawPts.length >= 2
                        ? buildBlobGeometryFromPoints(rawPts)
                        : shapePlugin.normalizeGeometry({ x0: activeStart.x, y0: activeStart.y, x1: lastDocPt.x, y1: lastDocPt.y });
                } else {
                    const snaps = host.resolveConnectorSnaps(shapeType, activeStart, lastDocPt);
                    let endPtX = snaps.end?.x ?? lastDocPt.x;
                    let endPtY = snaps.end?.y ?? lastDocPt.y;
                    if (!snaps.end && !host.drawing.isShiftDown) {
                        const tol = 6 / zoom;
                        const refPoints = host.getAllReferencePoints();
                        refPoints.push({ x: activeStart.x, y: activeStart.y });
                        const ptGuide = computePointAlignmentGuides({ x: endPtX, y: endPtY }, refPoints, tol);
                        if (ptGuide.deltaY !== 0) endPtY = ptGuide.snappedPoint.y;
                        if (ptGuide.deltaX !== 0) endPtX = ptGuide.snappedPoint.x;
                        host.setActiveAlignmentGuides(ptGuide.guides);
                    } else if (snaps.end) {
                        host.setActiveAlignmentGuides([]);
                    }

                    const regularize = !snaps.start && !snaps.end && Boolean(shapeTool.regularize || host.drawing.isShiftDown);
                    geom = shapePlugin.normalizeGeometry({
                        x0: snaps.start?.x ?? activeStart.x,
                        y0: snaps.start?.y ?? activeStart.y,
                        x1: endPtX,
                        y1: endPtY,
                        regularize,
                    });
                    this.paintSnapTargets(context, [snaps.start, snaps.end], zoom, (id) => host.findShapeById(id), (s) => host.getShapeDocGeometry(s));
                }

                const styleConfig: ShapeStyleConfig = {
                    strokeColor: shapeTool.color || style.color,
                    strokeWidth: shapeTool.width || style.width,
                    strokePattern: shapeTool.pattern || style.pattern,
                    strokeOpacity: shapeTool.opacity !== undefined ? shapeTool.opacity : style.opacity,
                    fillEnabled: shapeTool.fillEnabled,
                    fillColor: shapeTool.fillColor || shapeTool.color || style.color,
                    fillOpacity: shapeTool.fillOpacity,
                    fillPattern: shapeTool.fillPattern,
                    fillDensity: shapeTool.fillDensity,
                };
                shapePlugin.renderCanvas(context, geom, styleConfig);
            }
            context.restore();
            return;
        }

        const straighten = host.tools.straightenLines;
        const prediction = host.drawing;

        if (tool === 'highlighter') {
            context.globalCompositeOperation = isDark ? 'screen' : 'multiply';
            context.strokeStyle = style.color;
            context.lineWidth = style.width;
            context.globalAlpha = style.opacity || 0.45;
            context.lineCap = style.lineCap ?? 'round';
            context.lineJoin = 'round';

            if (points.size === 1) {
                const isForbidden = bounds.contentTop > 0 && points.getY(0) < forbiddenY;
                if (!isForbidden) {
                    context.beginPath();
                    context.arc(points.getX(0), points.getY(0), style.width / 2, 0, Math.PI * 2);
                    context.fillStyle = style.color;
                    context.fill();
                }
            } else if (points.size > 1) {
                context.beginPath();
                context.moveTo(points.getX(0), points.getY(0));
                for (let i = 1; i < points.size; i++) {
                    context.lineTo(points.getX(i), points.getY(i));
                }
                context.stroke();
            }

            if (!straighten && prediction.hasPrediction && points.size > 0) {
                const isPredForbidden = bounds.contentTop > 0 && prediction.predictedPoint.y < forbiddenY;
                if (!isPredForbidden) {
                    context.beginPath();
                    context.moveTo(points.getX(points.size - 1), points.getY(points.size - 1));
                    context.lineTo(prediction.predictedPoint.x, prediction.predictedPoint.y);
                    context.stroke();
                }
            }
            context.restore();
            return;
        }

        const activeStyle: StrokeStyle = { ...style, profile: host.tools.penProfileId };
        if (style.pattern !== 'solid') {
            if (activeAnchor && points.size > 0) {
                const anchorGeom = host.getElementAnchorGeometry(activeAnchor.blockId, activeAnchor.text);
                this.paintActivePatternedStroke(context, points, anchorGeom, activeStyle);
            }
            context.setLineDash([]);
            context.restore();
            return;
        }

        if (activeAnchor) {
            const rawPoints = host.readActivePoints();
            const validRuns = splitStrokeIntoValidRuns(rawPoints, bounds.contentTop, DEFAULT_INK_LIMITS.topMarginPx);
            if (!straighten && validRuns.length === 1 && validRuns[0].length === rawPoints.length) {
                const canvases = host.getCanvases();
                const scroll = host.getCurrentScroll();
                const boxClip = activeAnchor.blockId.startsWith('space:')
                    ? host.getElementAnchorGeometry(activeAnchor.blockId)
                    : null;
                const baked = bakeLiveStrokeSegment(
                    host.getLiveBakeState(),
                    context,
                    validRuns[0],
                    activeStyle,
                    host.tools.penProfileId,
                    canvases.wet.width,
                    canvases.wet.height,
                    zoom,
                    scroll.left,
                    scroll.top,
                    host.getDpr(),
                    boxClip,
                );
                if (!baked) {
                    for (const run of validRuns) renderContinuousSolidStroke(context, run, activeStyle);
                }
            } else {
                for (const run of validRuns) renderContinuousSolidStroke(context, run, activeStyle);
            }
        }
        context.restore();

        if (!straighten && prediction.hasPrediction && points.size > 0) {
            context.save();
            const isPredForbidden = bounds.contentTop > 0 && prediction.predictedPoint.y < forbiddenY;
            if (isPredForbidden) {
                context.strokeStyle = 'rgba(140, 149, 159, 0.35)';
                context.globalAlpha = 1;
                context.setLineDash([6, 10]);
            } else {
                context.strokeStyle = style.color;
                context.globalAlpha = style.opacity * 0.55;
                context.setLineDash([3, 3]);
            }
            context.lineWidth = style.width;
            context.beginPath();
            context.moveTo(points.getX(points.size - 1), points.getY(points.size - 1));
            context.lineTo(prediction.predictedPoint.x, prediction.predictedPoint.y);
            context.stroke();
            context.restore();
        }
    }

    paintInner(host: InkRendererHost): void {
        if (host.isDestroyed()) return;
        const zoom = host.getZoom();
        if (host.getLastAppliedZoom() !== zoom) host.applyContentZoom();
        const scroll = host.getCurrentScroll();
        this.positionLayer(host.getLayer(), host.isFocusMode(), scroll.left, scroll.top);

        const viewportEl = host.getViewport();
        const width = Math.max(1, viewportEl.clientWidth);
        const height = Math.max(1, viewportEl.clientHeight);
        const canvases = host.getCanvases();
        const contexts = host.getContexts();
        const ratioX = canvases.wet.width / width;
        const ratioY = canvases.wet.height / height;
        const sTop = scroll.top;
        const sLeft = scroll.left;
        const transform = [ratioX * zoom, 0, 0, ratioY * zoom, -ratioX * sLeft, -ratioY * sTop] as const;

        contexts.wet.setTransform(1, 0, 0, 1, 0, 0);
        contexts.wet.clearRect(0, 0, canvases.wet.width, canvases.wet.height);

        if (this.renderDirty) {
            contexts.dry.setTransform(1, 0, 0, 1, 0, 0);
            contexts.dry.clearRect(0, 0, canvases.dry.width, canvases.dry.height);
            contexts.highlighterDry.setTransform(1, 0, 0, 1, 0, 0);
            contexts.highlighterDry.clearRect(0, 0, canvases.highlighterDry.width, canvases.highlighterDry.height);

            contexts.dry.setTransform(...transform);
            contexts.highlighterDry.setTransform(...transform);

            const buffer = 200;
            const visible = host.queryVisible({
                minX: (sLeft - buffer) / zoom,
                minY: (sTop - buffer) / zoom,
                maxX: (sLeft + width + buffer) / zoom,
                maxY: (sTop + height + buffer) / zoom,
            });
            visible.sort((a, b) => a.zIndex - b.zIndex);
            const isDark = isDarkTheme();
            const isPreview = host.isReadonly() || !!host.getScroller().closest('.markdown-preview-view');
            const dpr = host.getDpr();
            for (const element of visible) {
                if (isPreview && element.blockId?.startsWith('space:')) {
                    const spaceEl = host.findSpaceElementById(element.blockId.slice(6));
                    if (spaceEl?.querySelector('.apolo-box-preview-svg')) continue;
                }
                const geom = host.getElementAnchorGeometry(element.blockId, element.anchorText);
                if (this.isHighlighter(element)) {
                    this.paintHighlighterStroke(element as StrokeElement, contexts.highlighterDry, geom, isDark);
                } else {
                    this.paintElement(element, contexts.dry, geom, zoom, dpr, host.metrics?.sprite);
                }
            }
            this.renderDirty = false;
        }

        contexts.dry.setTransform(1, 0, 0, 1, 0, 0);
        contexts.wet.setTransform(...transform);

        if (host.drawing.points.size > 0 && host.drawing.activeStart && !host.drawing.movingSelection && !host.hasHandleDrag()) {
            if (host.tools.tool === 'lasso') {
                this.paintLasso(contexts.wet, host.tools.lassoMode, host.drawing.activeStart, host.drawing.points);
            } else {
                this.paintActive(host);
            }
        }

        host.paintRemoteOverlay(contexts.wet);

        const hoverPort = host.drawing.hoverSnapPort;
        if (hoverPort && !host.drawing.activeStart && !host.hasHandleDrag() && host.tools.tool === 'shape' && !getShapePlugin(host.tools.shapeType).isClosed) {
            this.paintSnapTargets(contexts.wet, [hoverPort], zoom, (id) => host.findShapeById(id), (s) => host.getShapeDocGeometry(s));
        }

        if (host.hasSelection()) host.paintSelection();
        this.paintAlignmentGuides(contexts.wet, host.getActiveAlignmentGuides(), zoom);
        contexts.wet.setTransform(1, 0, 0, 1, 0, 0);
    }

    paint(host: InkRendererHost): void {
        if (host.isDestroyed() || host.isLiveTransforming()) return;
        host.beginPaintGeomCache();
        try {
            if (host.metrics) host.metrics.time(host.isFocusMode() ? 'focusPaint' : 'paint', () => this.paintInner(host));
            else this.paintInner(host);
            host.metrics?.painted(performance.now());
        } finally {
            host.endPaintGeomCache();
        }
        const scroll = host.getCurrentScroll();
        this.lastPaintState = { zoom: host.getZoom(), sx: scroll.left, sy: scroll.top };
    }

    destroy(): void {
        this.strokeCache.clear();
        this.lastPaintState = null;
        this.renderDirty = true;
        this.liveBase = false;
    }
}
