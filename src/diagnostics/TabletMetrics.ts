import { OperationProfile, WindowSamples, type BitmapUsage } from './OperationProfile.ts';
export { SAMPLE_LIMIT } from './OperationProfile.ts';
type Activity = 'ink' | 'pan' | 'zoom' | 'focus';
export interface SurfaceStats {
    visibleStrokes: number;
    bitmapBytes: number;
    breakdownBytes?: BitmapUsage;
    pendingNotes: number;
    zoomPercent: number;
    focus: boolean;
}

/** One anonymous session per mounted view. Sample rAF only during interaction. */
export class TabletMetrics {
    readonly profile = new OperationProfile();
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

    constructor(refresh: () => void) { this.refresh = refresh; this.profile.observe(); }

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
        this.profile.stop();
        if (this.raf !== undefined) cancelAnimationFrame(this.raf);
        this.raf = undefined;
        this.previous = undefined;
        this.cancelPen();
    }

    snapshot(surface: SurfaceStats, includeProfile = true) {
        this.firstBytes ??= surface.bitmapBytes;
        this.peakBytes = Math.max(this.peakBytes, surface.bitmapBytes);
        const eventToPaint = this.latency.summary();
        return { ...surface, profile: includeProfile ? this.profile.report() : undefined, firstBitmapBytes: this.firstBytes, peakBitmapBytes: this.peakBytes,
            focusEntries: this.focusEntries, rejectedTouches: this.rejected,
            eventToPaint, activity: this.activity,
            frames: { ink: this.frames.ink.frames(), pan: this.frames.pan.frames(),
                zoom: this.frames.zoom.frames(), focus: this.frames.focus.frames() } };
    }
}
