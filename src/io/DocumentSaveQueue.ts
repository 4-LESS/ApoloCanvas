/** A revision is acknowledged only after the writer finishes every required file. */
export interface SaveRevision<T> {
    readonly path: string;
    readonly revision: number;
    readonly value: T;
}

interface Entry<T> {
    latest: SaveRevision<T>;
    timer?: ReturnType<typeof setTimeout>;
    running?: Promise<void>;
    confirmed: number;
    failures: number;
}

const RETRY_DELAYS = [1000, 3000, 10000];

/** A retry cannot resolve a missing destination or a conflicting edit. */
export class SaveBlockedError extends Error {}

/**
 * Each document owns its debounce interval and latest snapshot. Physical vault
 * operations, including rename/delete, share a single ordered writer.
 */
export class DocumentSaveQueue<T> {
    private readonly entries = new Map<string, Entry<T>>();
    private sequence = 0;
    private tail: Promise<void> = Promise.resolve();
    private closed = false;

    private readonly write: (save: SaveRevision<T>) => Promise<void>;
    private readonly onFailure: (error: unknown, path: string) => void;
    onChange?: (path: string, pending: boolean, count: number) => void;

    constructor(
        write: (save: SaveRevision<T>) => Promise<void>,
        onFailure: (error: unknown, path: string) => void,
    ) {
        this.write = write;
        this.onFailure = onFailure;
    }

    get count(): number { return this.entries.size; }

    get(path: string): SaveRevision<T> | undefined {
        return this.entries.get(path)?.latest;
    }

    put(path: string, value: T, delay: number): SaveRevision<T> {
        if (this.closed) throw new Error('The save queue is closed');
        const latest = { path, revision: ++this.sequence, value };
        const entry = this.entries.get(path) ?? { latest, confirmed: 0, failures: 0 };
        entry.latest = latest;
        entry.failures = 0;
        this.entries.set(path, entry);
        this.schedule(entry, delay);
        this.onChange?.(path, true, this.entries.size);
        return latest;
    }

    private schedule(entry: Entry<T>, delay: number): void {
        this.clearTimer(entry);
        entry.timer = globalThis.setTimeout(() => {
            entry.timer = undefined;
            // The writer reports failures once, even if several callers await it.
            void this.flush(entry.latest.path).catch(() => {});
        }, delay);
    }

    /** Detach a generation before renaming or deleting its files. */
    remove(path: string): SaveRevision<T> | undefined {
        const entry = this.entries.get(path);
        if (!entry) return;
        this.clearTimer(entry);
        this.entries.delete(path);
        this.onChange?.(path, false, this.entries.size);
        return entry.latest;
    }

    async close(): Promise<void> {
        this.closed = true;
        try {
            await this.flush();
        } finally {
            await this.tail;
        }
    }

    serialize(operation: () => Promise<void>): Promise<void> {
        const work = this.tail.then(operation);
        // A failed document must not poison subsequent, unrelated writes.
        this.tail = work.catch(() => {});
        return work;
    }

    /** Wait through the revisions present at the call, even if another flush started them. */
    async flush(path?: string): Promise<void> {
        if (path !== undefined) {
            const entry = this.entries.get(path);
            if (entry) await this.drain(entry, entry.latest.revision);
            return;
        }
        const results = await Promise.allSettled(Array.from(this.entries.values(),
            entry => this.drain(entry, entry.latest.revision)));
        const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
        if (errors.length === 1) throw errors[0];
        if (errors.length) throw new AggregateError(errors, 'No se pudieron guardar varias notas');
    }

    private async drain(entry: Entry<T>, target: number): Promise<void> {
        const { path } = entry.latest;
        while (this.entries.get(path) === entry && entry.confirmed < target) {
            this.clearTimer(entry);
            if (!entry.running) {
                entry.running = this.serialize(async () => {
                    if (this.entries.get(path) !== entry) return;
                    // A newer revision can replace work waiting behind a different note.
                    const save = entry.latest;
                    this.clearTimer(entry);
                    try {
                        await this.write(save);
                        entry.confirmed = save.revision;
                        if (this.get(path) === save) this.remove(path);
                    } catch (error) {
                        if (this.get(path) === save) {
                            const retry = RETRY_DELAYS[entry.failures++];
                            if (!this.closed && retry !== undefined && !(error instanceof SaveBlockedError)) {
                                this.schedule(entry, retry);
                            }
                            this.onFailure(error, path);
                            throw error;
                        }
                        // A newer snapshot supersedes the failed one, or the note was removed.
                    } finally {
                        entry.running = undefined;
                    }
                });
            }
            await entry.running;
        }
    }

    private clearTimer(entry: Entry<T>): void {
        if (entry.timer !== undefined) globalThis.clearTimeout(entry.timer);
        entry.timer = undefined;
    }
}
