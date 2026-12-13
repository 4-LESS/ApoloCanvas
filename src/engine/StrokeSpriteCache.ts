/**
 * LRU byte-bounded cache for offscreen stroke sprites (`HTMLCanvasElement`).
 * Implements the subset of `Map<string, HTMLCanvasElement>` used by `StrokeCache`.
 */
export class BoundedStrokeCache {
    private readonly map = new Map<string, HTMLCanvasElement>();
    private readonly bytesById = new Map<string, number>();
    private currentBytes = 0;
    readonly maxBytes: number;

    constructor(maxBytes = 64 * 1024 * 1024) {
        this.maxBytes = Math.max(1024 * 1024, maxBytes);
    }

    get totalBytes(): number {
        return this.currentBytes;
    }

    get size(): number {
        return this.map.size;
    }

    has(id: string): boolean {
        return this.map.has(id);
    }

    get(id: string): HTMLCanvasElement | undefined {
        const value = this.map.get(id);
        if (value !== undefined) {
            // Refresh LRU order
            this.map.delete(id);
            this.map.set(id, value);
        }
        return value;
    }

    set(id: string, canvas: HTMLCanvasElement): this {
        if (this.map.has(id)) {
            this.removeEntry(id, false);
        }
        const entryBytes = Math.max(0, (canvas.width || 0) * (canvas.height || 0) * 4);
        this.map.set(id, canvas);
        this.bytesById.set(id, entryBytes);
        this.currentBytes += entryBytes;
        this.evictIfNeeded(id);
        return this;
    }

    delete(id: string): boolean {
        return this.removeEntry(id, false);
    }

    clear(): void {
        for (const canvas of this.map.values()) {
            try {
                canvas.width = 0;
                canvas.height = 0;
            } catch {
                // Ignore read-only mock objects in tests
            }
        }
        this.map.clear();
        this.bytesById.clear();
        this.currentBytes = 0;
    }

    values(): IterableIterator<HTMLCanvasElement> {
        return this.map.values();
    }

    private removeEntry(id: string, releaseBitmap: boolean): boolean {
        const canvas = this.map.get(id);
        if (!canvas) return false;
        if (releaseBitmap) {
            try {
                canvas.width = 0;
                canvas.height = 0;
            } catch {
                // Ignore read-only mock objects in tests
            }
        }
        const entryBytes = this.bytesById.get(id) ?? 0;
        this.currentBytes = Math.max(0, this.currentBytes - entryBytes);
        this.bytesById.delete(id);
        this.map.delete(id);
        return true;
    }

    private evictIfNeeded(keepId: string): void {
        while (this.currentBytes > this.maxBytes && this.map.size > 1) {
            const oldestId = this.map.keys().next().value as string | undefined;
            if (!oldestId || oldestId === keepId) break;
            this.removeEntry(oldestId, true);
        }
    }
}
