import type { StrokeStyle } from '../core/types.ts';
import { REMOTE_LIVE_STROKE_TTL_MS, type StrokeLiveMessage } from './LiveSyncProtocol.ts';

export interface AnchorGeometryResolver {
    (blockId: string, anchorText?: string): {
        originX: number;
        originY: number;
        scaleWidth: number;
        boxHeight: number;
        isBox: boolean;
    };
}

interface RemoteLiveStroke {
    strokeId: string;
    deviceId: string;
    blockId: string;
    anchorText?: string;
    style: StrokeStyle;
    /** Flattened normalized coordinates [u, v, pressure, time, ...] */
    points: number[];
    lastUpdatedAt: number;
}

/**
 * Ephemeral rendering store for in-flight remote strokes (`stroke:live`).
 * Never mutates `PageDocument`, `HistoryManager`, or `PersistenceQueue`.
 * Automatically expires orphaned strokes if a peer drops mid-stroke.
 */
export class RemoteInkOverlay {
    private readonly active = new Map<string, RemoteLiveStroke>();
    private readonly ttlMs: number;

    constructor(ttlMs = REMOTE_LIVE_STROKE_TTL_MS) {
        this.ttlMs = ttlMs;
    }

    get size(): number {
        return this.active.size;
    }

    ingest(msg: StrokeLiveMessage, now = Date.now()): boolean {
        if (msg.phase === 'end' || msg.phase === 'cancel') {
            return this.active.delete(msg.strokeId);
        }

        const existing = this.active.get(msg.strokeId);
        if (!existing || msg.phase === 'start') {
            this.active.set(msg.strokeId, {
                strokeId: msg.strokeId,
                deviceId: msg.deviceId,
                blockId: msg.blockId,
                anchorText: msg.anchorText,
                style: { ...msg.style },
                points: msg.points.slice(),
                lastUpdatedAt: now,
            });
            return true;
        }

        for (let i = 0; i < msg.points.length; i++) {
            existing.points.push(msg.points[i]);
        }
        existing.lastUpdatedAt = now;
        return true;
    }

    clearStroke(strokeId: string): boolean {
        return this.active.delete(strokeId);
    }

    clearPeer(deviceId: string): boolean {
        let removed = false;
        for (const [id, entry] of this.active.entries()) {
            if (entry.deviceId === deviceId) {
                this.active.delete(id);
                removed = true;
            }
        }
        return removed;
    }

    clear(): void {
        this.active.clear();
    }

    pruneExpired(now = Date.now()): boolean {
        let removed = false;
        for (const [id, entry] of this.active.entries()) {
            if (now - entry.lastUpdatedAt > this.ttlMs) {
                this.active.delete(id);
                removed = true;
            }
        }
        return removed;
    }

    /**
     * Paints all active remote live strokes onto the transient live canvas context.
     * Coordinates are projected from normalized `(u, v)` into the local surface's geometry,
     * keeping ink aligned across different screen widths, orientations, zoom levels, and Focus mode.
     */
    paint(
        ctx: CanvasRenderingContext2D,
        resolveGeometry: AnchorGeometryResolver,
        focusedBoxId: string | null,
        now = Date.now(),
    ): void {
        this.pruneExpired(now);
        if (this.active.size === 0) return;

        for (const stroke of this.active.values()) {
            if (focusedBoxId && stroke.blockId !== `space:${focusedBoxId}`) {
                continue;
            }
            const pts = stroke.points;
            if (pts.length < 4) continue;

            const geom = resolveGeometry(stroke.blockId, stroke.anchorText);
            if (!geom || geom.scaleWidth <= 0) continue;

            ctx.save();
            ctx.strokeStyle = stroke.style.color || '#2F6BFF';
            ctx.fillStyle = stroke.style.color || '#2F6BFF';
            ctx.lineCap = stroke.style.lineCap || 'round';
            ctx.lineJoin = 'round';
            const rawOpacity = stroke.style.opacity ?? 1;
            ctx.globalAlpha = rawOpacity > 1 ? Math.min(1, rawOpacity / 100) : Math.max(0.05, Math.min(1, rawOpacity));
            ctx.lineWidth = Math.max(1, stroke.style.width || 2);

            if (stroke.style.pattern === 'dashed') {
                ctx.setLineDash([Math.max(4, ctx.lineWidth * 3), Math.max(4, ctx.lineWidth * 2)]);
            } else if (stroke.style.pattern === 'dotted') {
                ctx.setLineDash([Math.max(1, ctx.lineWidth), Math.max(3, ctx.lineWidth * 2)]);
            }

            const firstX = geom.originX + pts[0] * geom.scaleWidth;
            const firstY = geom.originY + pts[1] * geom.scaleWidth;

            if (pts.length === 4) {
                ctx.beginPath();
                ctx.arc(firstX, firstY, Math.max(1, ctx.lineWidth * 0.5), 0, Math.PI * 2);
                ctx.fill();
            } else {
                ctx.beginPath();
                ctx.moveTo(firstX, firstY);
                for (let i = 4; i < pts.length; i += 4) {
                    const x = geom.originX + pts[i] * geom.scaleWidth;
                    const y = geom.originY + pts[i + 1] * geom.scaleWidth;
                    ctx.lineTo(x, y);
                }
                ctx.stroke();
            }

            // Subtle live stylus tip indicator
            const lastIdx = pts.length - 4;
            const tipX = geom.originX + pts[lastIdx] * geom.scaleWidth;
            const tipY = geom.originY + pts[lastIdx + 1] * geom.scaleWidth;
            ctx.setLineDash([]);
            ctx.globalAlpha = 0.85;
            ctx.beginPath();
            ctx.arc(tipX, tipY, Math.max(3, ctx.lineWidth * 0.8), 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }
    }
}
