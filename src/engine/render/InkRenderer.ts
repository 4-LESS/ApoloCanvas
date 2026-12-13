import type { BoundingBox, EraserMode, LassoMode, Point, ShapeElement, StrokeElement } from '../../core/types.ts';
import type { AlignmentGuide, SnapPortHit } from '../shapes/index.ts';
import { getLinearPathNodes, getShapePlugin, rotatePoint } from '../shapes/index.ts';
type ShapeDocGeometry = Parameters<ReturnType<typeof getShapePlugin>['normalizeGeometry']>[0];
import type { PointBuffer } from '../input/PointBuffer.ts';
import { BoundedStrokeCache } from '../StrokeSpriteCache.ts';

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

    destroy(): void {
        this.strokeCache.clear();
        this.lastPaintState = null;
        this.renderDirty = true;
        this.liveBase = false;
    }
}
