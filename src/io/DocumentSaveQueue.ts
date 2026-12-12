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
}

/**
 * Each document owns its debounce interval and latest snapshot. Physical vault
 * operations, including rename/delete, share a single ordered writer.
 */
export class DocumentSaveQueue<T> {
    private readonly entries = new Map<string, Entry<T>>();
    private sequence = 0;
    private tail: Promise<void> = Promise.resolve();

    private readonly write: (save: SaveRevision<T>) => Promise<void>;
    private readonly onFailure: (error: unknown, path: string) => void;

    constructor(
        write: (save: SaveRevision<T>) => Promise<void>,
        onFailure: (error: unknown, path: string) => void,
    ) {
        this.write = write;
        this.onFailure = onFailure;
    }

    get(path: string): SaveRevision<T> | undefined {
        return this.entries.get(path)?.latest;
    }

    put(path: string, value: T, delay: number): SaveRevision<T> {
        const latest = { path, revision: ++this.sequence, value };
        const entry = this.entries.get(path) ?? { latest, confirmed: 0 };
        entry.latest = latest;
        this.entries.set(path, entry);
        this.clearTimer(entry);
        entry.timer = globalThis.setTimeout(() => {
            entry.timer = undefined;
            // The writer reports failures once, even if several callers await it.
            void this.flush(path).catch(() => {});
        }, delay);
        return latest;
    }

    /** Detach a generation before renaming or deleting its files. */
    remove(path: string): SaveRevision<T> | undefined {
        const entry = this.entries.get(path);
        if (!entry) return;
        this.clearTimer(entry);
        this.entries.delete(path);
        return entry.latest;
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
