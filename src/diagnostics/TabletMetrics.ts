type Activity = 'ink' | 'pan' | 'zoom' | 'focus';
export const SAMPLE_LIMIT = 600;

class WindowSamples {
    private values: number[] = [];
    private cursor = 0;

    add(ms: number): void {
        if (!Number.isFinite(ms) || ms < 0) return;
        this.values[this.cursor] = ms;
        this.cursor = (this.cursor + 1) % SAMPLE_LIMIT;
    }

    summary() {
        const sorted = [...this.values].sort((a, b) => a - b);
        const n = sorted.length;
        const percentile = (p: number) => n ? +sorted[Math.ceil(n * p) - 1].toFixed(2) : null;
        const sum = sorted.reduce((a, b) => a + b, 0);
        return { n, medianMs: percentile(.5), p95Ms: percentile(.95),
            over120HzBudget: sorted.filter(x => x > 1000 / 120).length,
            over60HzBudget: sorted.filter(x => x > 1000 / 60).length,
            fps: sum ? Math.round(1000 * n / sum) : null };
    }
}

export interface SurfaceStats {
    visibleStrokes: number;
    bitmapBytes: number;
    pendingNotes: number;
    zoomPercent: number;
    focus: boolean;
}

/** One anonymous session per mounted view. Sample rAF only during interaction. */
export class TabletMetrics {
    private readonly frames = { ink: new WindowSamples(), pan: new WindowSamples(),
        zoom: new WindowSamples(), focus: new WindowSamples() };
    private readonly latency = new WindowSamples();
    private firstInput?: number;
    private previous?: number;
    private until = 0;
    private raf?: number;
    private lastRefresh = -Infinity;
    private activity: Activity = 'ink';
    private firstBytes?: number;
    private peakBytes = 0;
    private readonly refresh: () => void;
    rejected = 0;
    focusEntries = 0;

    constructor(refresh: () => void) { this.refresh = refresh; }

    mark(kind: Activity): void {
        const now = performance.now();
        if (now > this.until) this.previous = undefined;
        // Zoom also adjusts scroll offsets. Do not label those frames as a separate pan.
        if (kind === 'pan' && this.activity !== 'pan' && now < this.until) return;
        if (this.activity !== kind) this.previous = undefined;
        this.activity = kind;
        this.until = now + (kind === 'focus' ? 350 : 110);
        if (this.raf === undefined) this.raf = requestAnimationFrame(this.tick);
    }

    private readonly tick = (now: number): void => {
        this.raf = undefined;
        if (document.hidden) { this.previous = undefined; return; }
        if (this.previous !== undefined && now > this.previous) this.frames[this.activity].add(now - this.previous);
        this.previous = now;
        if (now >= this.until || now - this.lastRefresh >= 250) {
            this.lastRefresh = now;
            this.refresh();
        }
        if (now < this.until) this.raf = requestAnimationFrame(this.tick);
        else this.previous = undefined;
    };

    pen(timestamp: number): void {
        if (timestamp > 0 && timestamp <= performance.now()) this.firstInput ??= timestamp;
        this.mark('ink');
    }

    painted(now: number): void {
        if (this.firstInput !== undefined) this.latency.add(now - this.firstInput);
        this.firstInput = undefined;
    }

    cancelPen(): void { this.firstInput = undefined; }

    stop(): void {
        if (this.raf !== undefined) cancelAnimationFrame(this.raf);
        this.raf = undefined;
        this.previous = undefined;
        this.cancelPen();
    }

    snapshot(surface: SurfaceStats) {
        this.firstBytes ??= surface.bitmapBytes;
        this.peakBytes = Math.max(this.peakBytes, surface.bitmapBytes);
        const { n, medianMs, p95Ms } = this.latency.summary();
        return { ...surface, firstBitmapBytes: this.firstBytes, peakBitmapBytes: this.peakBytes,
            focusEntries: this.focusEntries, rejectedTouches: this.rejected,
            eventToPaint: { n, medianMs, p95Ms }, activity: this.activity,
            frames: { ink: this.frames.ink.summary(), pan: this.frames.pan.summary(),
                zoom: this.frames.zoom.summary(), focus: this.frames.focus.summary() } };
    }
}
