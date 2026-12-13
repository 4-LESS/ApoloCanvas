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

    destroy(): void {
        this.strokeCache.clear();
        this.lastPaintState = null;
        this.renderDirty = true;
        this.liveBase = false;
    }
}
