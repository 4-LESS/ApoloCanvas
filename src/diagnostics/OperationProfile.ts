export const SAMPLE_LIMIT = 600;

export class WindowSamples {
    private values: number[] = [];
    private cursor = 0;
    private count = 0;
    private total = 0;

    add(ms: number): void {
        if (!Number.isFinite(ms) || ms < 0) return;
        this.count++;
        this.total += ms;
        this.values[this.cursor] = ms;
        this.cursor = (this.cursor + 1) % SAMPLE_LIMIT;
    }

    summary() {
        const sorted = [...this.values].sort((a, b) => a - b);
        const n = sorted.length;
        const percentile = (p: number) => n ? +sorted[Math.ceil(n * p) - 1].toFixed(2) : null;
        return { n, sessionCount: this.count, sessionTotalMs: +this.total.toFixed(2), medianMs: percentile(.5), p95Ms: percentile(.95), maxMs: percentile(1),
            over50Ms: sorted.filter(x => x > 50).length, over100Ms: sorted.filter(x => x > 100).length };
    }

    frames() {
        const sum = this.values.reduce((a, b) => a + b, 0);
        return { ...this.summary(),
            over120HzBudget: this.values.filter(x => x > 1000 / 120).length,
            over60HzBudget: this.values.filter(x => x > 1000 / 60).length,
            fps: sum ? Math.round(1000 * this.values.length / sum) : null };
    }
}

type SyncOp = 'penMove' | 'penUp' | 'paint' | 'focusPaint' | 'index' | 'history' |
    'cacheBuild' | 'focusEnter' | 'focusExit' | 'freeze' | 'snapshot' | 'serialize' | 'svg' | 'fingerprint' | 'idbClone';
type AsyncOp = 'idbPut' | 'idbConfirm' | 'vaultRead' | 'vaultWrite' | 'persist' | 'embeds';
type Operation = SyncOp | AsyncOp | 'longTask';
export interface BitmapUsage { layers: number; live: number; cache: number; transitions: number }

/** Numeric samples only. Nested operations are inclusive and must not be summed. */
export class OperationProfile {
    private readonly series = new Map<Operation, WindowSamples>();
    private observer?: PerformanceObserver;
    private stopped = false;
    private peak?: BitmapUsage;
    private peakBytes = -1;
    private hits = 0;
    private misses = 0;
    private vectors = 0;

    observe(): void {
        if (typeof PerformanceObserver === 'undefined' || !PerformanceObserver.supportedEntryTypes?.includes('longtask')) return;
        try {
            this.observer = new PerformanceObserver(list => {
                for (const entry of list.getEntries()) this.record('longTask', entry.duration);
            });
            this.observer.observe({ entryTypes: ['longtask'] });
        } catch { this.observer = undefined; }
    }

    private record(key: Operation, ms: number): void {
        if (this.stopped) return;
        let samples = this.series.get(key);
        if (!samples) this.series.set(key, samples = new WindowSamples());
        samples.add(ms);
    }

    finish(key: SyncOp, start: number): void { this.record(key, performance.now() - start); }

    time<T>(key: SyncOp, fn: () => T): T {
        const start = performance.now();
        try { return fn(); } finally { this.finish(key, start); }
    }

    async wait<T>(key: AsyncOp, fn: () => Promise<T>): Promise<T> {
        const start = performance.now();
        try { return await fn(); } finally { this.record(key, performance.now() - start); }
    }

    sprite(start: number, result: HTMLCanvasElement | null, prior?: HTMLCanvasElement): void {
        if (!result) this.vectors++;
        else if (result === prior) this.hits++;
        else { this.misses++; this.finish('cacheBuild', start); }
    }

    memory(usage: BitmapUsage): number {
        const total = usage.layers + usage.live + usage.cache + usage.transitions;
        if (total > this.peakBytes) {
            this.peakBytes = total;
            this.peak = { ...usage };
        }
        return total;
    }

    report() {
        const operations = Object.fromEntries(Array.from(this.series, ([key, samples]) => [key, samples.summary()]));
        return { operations, longTasksSupported: !!this.observer, peakBreakdownBytes: this.peak,
            cache: { hits: this.hits, builds: this.misses, vectorFallbacks: this.vectors } };
    }

    stop(): void {
        this.stopped = true;
        this.observer?.disconnect();
        this.observer = undefined;
    }
}
