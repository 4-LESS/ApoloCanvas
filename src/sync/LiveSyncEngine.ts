import {
    cloneElements,
    type BoxMetadata,
    type CanvasElement,
    type PageDocument,
} from '../core/types.ts';
import {
    compareClock,
    LIVE_SYNC_PROTOCOL_VERSION,
    type LiveSyncOp,
    type LogicalClock,
    type SyncHelloMessage,
} from './LiveSyncProtocol.ts';

export interface ApplyOpResult {
    applied: boolean;
    kind: 'upsert' | 'delete' | 'box' | 'ignored';
    isNew?: boolean;
    element?: CanvasElement;
    elementId?: string;
    boxId?: string;
    meta?: BoxMetadata;
}

export type LocalUndoAction =
    | { kind: 'el'; elementId: string; before: CanvasElement | null; after: CanvasElement | null }
    | { kind: 'box'; boxId: string; before: BoxMetadata | null; after: BoxMetadata | null };

function cloneSingleElement(el: CanvasElement): CanvasElement {
    return cloneElements([el])[0];
}

function cloneBoxMeta(meta: BoxMetadata): BoxMetadata {
    return { ...meta };
}

/**
 * Pure, DOM-free CRDT/Op-Log convergence engine for simultaneous multi-device editing.
 * Uses Lamport clocks with deterministic deviceId tie-breaking (LWW) and deletion tombstones.
 */
export class LiveSyncEngine {
    readonly deviceId: string;
    readonly noteId: string;
    private lamport = 0;
    private opCounter = 0;
    private readonly elementClocks = new Map<string, LogicalClock>();
    private readonly tombstones = new Map<string, LogicalClock>();
    private readonly boxClocks = new Map<string, LogicalClock>();
    private readonly seenOpIds = new Set<string>();
    private readonly maxSeenOpIds = 4096;
    private readonly localUndoStack: LocalUndoAction[][] = [];
    private readonly localRedoStack: LocalUndoAction[][] = [];
    private readonly maxUndoEntries = 50;

    constructor(deviceId: string, noteId: string) {
        this.deviceId = deviceId;
        this.noteId = noteId;
    }

    get currentLamport(): number {
        return this.lamport;
    }

    get canLocalUndo(): boolean {
        return this.localUndoStack.length > 0;
    }

    get canLocalRedo(): boolean {
        return this.localRedoStack.length > 0;
    }

    /**
     * Initializes baseline clocks (lamport=0, deviceId='') for elements and boxes already on disk.
     * Any subsequent live edit (lamport>=1) deterministically wins over the shared baseline.
     */
    seedFromDocument(doc: PageDocument): void {
        const baseClock: LogicalClock = { lamport: 0, deviceId: '' };
        for (const el of doc.elements) {
            if (!this.elementClocks.has(el.id) && !this.tombstones.has(el.id)) {
                this.elementClocks.set(el.id, baseClock);
            }
        }
        if (doc.boxes) {
            for (const boxId of Object.keys(doc.boxes)) {
                if (!this.boxClocks.has(boxId)) {
                    this.boxClocks.set(boxId, baseClock);
                }
            }
        }
    }

    private nextClock(): LogicalClock {
        this.lamport += 1;
        return { lamport: this.lamport, deviceId: this.deviceId };
    }

    private nextOpId(): string {
        this.opCounter += 1;
        return `${this.deviceId}:${this.lamport}:${this.opCounter}`;
    }

    private trackOpId(opId: string): boolean {
        if (this.seenOpIds.has(opId)) return false;
        this.seenOpIds.add(opId);
        if (this.seenOpIds.size > this.maxSeenOpIds) {
            const oldest = this.seenOpIds.values().next().value as string | undefined;
            if (oldest) this.seenOpIds.delete(oldest);
        }
        return true;
    }

    private getMaxElementClock(id: string): LogicalClock | undefined {
        const live = this.elementClocks.get(id);
        const dead = this.tombstones.get(id);
        if (!live) return dead;
        if (!dead) return live;
        return compareClock(live, dead) >= 0 ? live : dead;
    }

    private recordLocalUndoBatch(actions: LocalUndoAction[]): void {
        if (actions.length === 0) return;
        this.localUndoStack.push(actions);
        if (this.localUndoStack.length > this.maxUndoEntries) {
            this.localUndoStack.shift();
        }
        this.localRedoStack.length = 0;
    }

    createUpsertOp(
        element: CanvasElement,
        prevElement: CanvasElement | null = null,
        recordUndo = true,
    ): LiveSyncOp {
        const clock = this.nextClock();
        const opId = this.nextOpId();
        const cloned = cloneSingleElement(element);
        this.elementClocks.set(cloned.id, clock);
        this.tombstones.delete(cloned.id);
        this.trackOpId(opId);
        if (recordUndo) {
            this.recordLocalUndoBatch([{
                kind: 'el',
                elementId: cloned.id,
                before: prevElement ? cloneSingleElement(prevElement) : null,
                after: cloned,
            }]);
        }
        return { kind: 'el:upsert', opId, clock, element: cloned };
    }

    createDeleteOp(
        elementId: string,
        prevElement: CanvasElement | null = null,
        recordUndo = true,
    ): LiveSyncOp {
        const clock = this.nextClock();
        const opId = this.nextOpId();
        this.tombstones.set(elementId, clock);
        this.elementClocks.delete(elementId);
        this.trackOpId(opId);
        if (recordUndo) {
            this.recordLocalUndoBatch([{
                kind: 'el',
                elementId,
                before: prevElement ? cloneSingleElement(prevElement) : null,
                after: null,
            }]);
        }
        return { kind: 'el:delete', opId, clock, elementId };
    }

    createBoxMetaOp(
        boxId: string,
        meta: BoxMetadata,
        prevMeta: BoxMetadata | null = null,
        recordUndo = true,
    ): LiveSyncOp {
        const clock = this.nextClock();
        const opId = this.nextOpId();
        const cloned = cloneBoxMeta(meta);
        this.boxClocks.set(boxId, clock);
        this.trackOpId(opId);
        if (recordUndo) {
            this.recordLocalUndoBatch([{
                kind: 'box',
                boxId,
                before: prevMeta ? cloneBoxMeta(prevMeta) : null,
                after: cloned,
            }]);
        }
        return { kind: 'box:meta', opId, clock, boxId, meta: cloned };
    }

    /**
     * Diffs a previous snapshot of elements against the current document to emit exact
     * upsert/delete operations for bulk local mutations (eraser, lasso move/recolor/delete, etc.).
     */
    diffElementsToOps(
        beforeElements: readonly CanvasElement[],
        afterElements: readonly CanvasElement[],
        recordUndo = true,
    ): LiveSyncOp[] {
        const beforeById = new Map<string, CanvasElement>();
        for (const el of beforeElements) beforeById.set(el.id, el);
        const afterById = new Map<string, CanvasElement>();
        for (const el of afterElements) afterById.set(el.id, el);

        const ops: LiveSyncOp[] = [];
        const undoActions: LocalUndoAction[] = [];

        // Deleted elements
        for (const [id, prevEl] of beforeById.entries()) {
            if (!afterById.has(id)) {
                ops.push(this.createDeleteOp(id, prevEl, false));
                undoActions.push({ kind: 'el', elementId: id, before: cloneSingleElement(prevEl), after: null });
            }
        }

        // Added or modified elements
        for (const [id, nextEl] of afterById.entries()) {
            const prevEl = beforeById.get(id);
            if (!prevEl || JSON.stringify(prevEl) !== JSON.stringify(nextEl)) {
                ops.push(this.createUpsertOp(nextEl, prevEl ?? null, false));
                undoActions.push({
                    kind: 'el',
                    elementId: id,
                    before: prevEl ? cloneSingleElement(prevEl) : null,
                    after: cloneSingleElement(nextEl),
                });
            }
        }

        if (recordUndo && undoActions.length > 0) {
            this.recordLocalUndoBatch(undoActions);
        }
        return ops;
    }

    /**
     * Applies a remote (or replayed) operation to `doc` using deterministic LWW ordering.
     * Safe under duplicates, out-of-order delivery, and concurrent edits.
     */
    applyRemoteOp(op: LiveSyncOp, doc: PageDocument): ApplyOpResult {
        if (op.clock.lamport > this.lamport) {
            this.lamport = op.clock.lamport;
        }
        if (!this.trackOpId(op.opId)) {
            return { applied: false, kind: 'ignored' };
        }

        if (op.kind === 'el:upsert') {
            const id = op.element.id;
            const currentClock = this.getMaxElementClock(id);
            if (currentClock && compareClock(op.clock, currentClock) <= 0) {
                return { applied: false, kind: 'ignored' };
            }
            const cloned = cloneSingleElement(op.element);
            const idx = doc.elements.findIndex(e => e.id === id);
            const isNew = idx < 0;
            if (idx >= 0) {
                doc.elements[idx] = cloned;
            } else {
                doc.elements.push(cloned);
            }
            this.elementClocks.set(id, { ...op.clock });
            this.tombstones.delete(id);
            doc.updatedAt = Date.now();
            return { applied: true, kind: 'upsert', isNew, element: cloned, elementId: id };
        }

        if (op.kind === 'el:delete') {
            const id = op.elementId;
            const currentClock = this.getMaxElementClock(id);
            if (currentClock && compareClock(op.clock, currentClock) <= 0) {
                return { applied: false, kind: 'ignored' };
            }
            const idx = doc.elements.findIndex(e => e.id === id);
            if (idx >= 0) {
                doc.elements.splice(idx, 1);
            }
            this.tombstones.set(id, { ...op.clock });
            this.elementClocks.delete(id);
            doc.updatedAt = Date.now();
            return { applied: true, kind: 'delete', elementId: id };
        }

        // box:meta
        const currentBoxClock = this.boxClocks.get(op.boxId);
        if (currentBoxClock && compareClock(op.clock, currentBoxClock) <= 0) {
            return { applied: false, kind: 'ignored' };
        }
        if (!doc.boxes) doc.boxes = {};
        const clonedMeta = cloneBoxMeta(op.meta);
        doc.boxes[op.boxId] = clonedMeta;
        this.boxClocks.set(op.boxId, { ...op.clock });
        doc.updatedAt = Date.now();
        return { applied: true, kind: 'box', boxId: op.boxId, meta: clonedMeta };
    }

    /**
     * Undoes only the last local batch created by this device, mutating `doc` and returning
     * the inverse operations to broadcast to peers.
     */
    applyLocalUndo(doc: PageDocument): { ops: LiveSyncOp[]; results: ApplyOpResult[] } {
        const batch = this.localUndoStack.pop();
        if (!batch) return { ops: [], results: [] };
        this.localRedoStack.push(batch);
        if (this.localRedoStack.length > this.maxUndoEntries) this.localRedoStack.shift();

        const ops: LiveSyncOp[] = [];
        const results: ApplyOpResult[] = [];
        for (let i = batch.length - 1; i >= 0; i--) {
            const action = batch[i];
            if (action.kind === 'el') {
                if (action.before) {
                    const op = this.createUpsertOp(action.before, action.after, false);
                    ops.push(op);
                    const idx = doc.elements.findIndex(e => e.id === action.elementId);
                    const restored = cloneSingleElement(action.before);
                    if (idx >= 0) doc.elements[idx] = restored;
                    else doc.elements.push(restored);
                    results.push({ applied: true, kind: 'upsert', element: restored, elementId: action.elementId });
                } else {
                    const op = this.createDeleteOp(action.elementId, action.after, false);
                    ops.push(op);
                    const idx = doc.elements.findIndex(e => e.id === action.elementId);
                    if (idx >= 0) doc.elements.splice(idx, 1);
                    results.push({ applied: true, kind: 'delete', elementId: action.elementId });
                }
            } else if (action.kind === 'box' && action.before) {
                const op = this.createBoxMetaOp(action.boxId, action.before, action.after, false);
                ops.push(op);
                if (!doc.boxes) doc.boxes = {};
                const restored = cloneBoxMeta(action.before);
                doc.boxes[action.boxId] = restored;
                results.push({ applied: true, kind: 'box', boxId: action.boxId, meta: restored });
            }
        }
        doc.updatedAt = Date.now();
        return { ops, results };
    }

    /**
     * Redoes only the last locally undone batch, returning the operations to broadcast.
     */
    applyLocalRedo(doc: PageDocument): { ops: LiveSyncOp[]; results: ApplyOpResult[] } {
        const batch = this.localRedoStack.pop();
        if (!batch) return { ops: [], results: [] };
        this.localUndoStack.push(batch);
        if (this.localUndoStack.length > this.maxUndoEntries) this.localUndoStack.shift();

        const ops: LiveSyncOp[] = [];
        const results: ApplyOpResult[] = [];
        for (const action of batch) {
            if (action.kind === 'el') {
                if (action.after) {
                    const op = this.createUpsertOp(action.after, action.before, false);
                    ops.push(op);
                    const idx = doc.elements.findIndex(e => e.id === action.elementId);
                    const restored = cloneSingleElement(action.after);
                    if (idx >= 0) doc.elements[idx] = restored;
                    else doc.elements.push(restored);
                    results.push({ applied: true, kind: 'upsert', element: restored, elementId: action.elementId });
                } else {
                    const op = this.createDeleteOp(action.elementId, action.before, false);
                    ops.push(op);
                    const idx = doc.elements.findIndex(e => e.id === action.elementId);
                    if (idx >= 0) doc.elements.splice(idx, 1);
                    results.push({ applied: true, kind: 'delete', elementId: action.elementId });
                }
            } else if (action.kind === 'box' && action.after) {
                const op = this.createBoxMetaOp(action.boxId, action.after, action.before, false);
                ops.push(op);
                if (!doc.boxes) doc.boxes = {};
                const restored = cloneBoxMeta(action.after);
                doc.boxes[action.boxId] = restored;
                results.push({ applied: true, kind: 'box', boxId: action.boxId, meta: restored });
            }
        }
        doc.updatedAt = Date.now();
        return { ops, results };
    }

    buildHello(targetDeviceId?: string): SyncHelloMessage {
        const elementClocks: Record<string, LogicalClock> = {};
        for (const [id, clk] of this.elementClocks.entries()) elementClocks[id] = clk;
        const tombstones: Record<string, LogicalClock> = {};
        for (const [id, clk] of this.tombstones.entries()) tombstones[id] = clk;
        const boxClocks: Record<string, LogicalClock> = {};
        for (const [id, clk] of this.boxClocks.entries()) boxClocks[id] = clk;

        return {
            v: LIVE_SYNC_PROTOCOL_VERSION,
            type: 'sync:hello',
            noteId: this.noteId,
            deviceId: this.deviceId,
            ...(targetDeviceId ? { targetDeviceId } : {}),
            elementClocks,
            tombstones,
            boxClocks,
        };
    }

    /**
     * Computes all operations we hold that are strictly newer than (or missing from) the peer's hello.
     */
    computeDiffForHello(hello: SyncHelloMessage, doc: PageDocument): LiveSyncOp[] {
        const ops: LiveSyncOp[] = [];
        const peerMaxElementClock = (id: string): LogicalClock | undefined => {
            const live = hello.elementClocks[id];
            const dead = hello.tombstones[id];
            if (!live) return dead;
            if (!dead) return live;
            return compareClock(live, dead) >= 0 ? live : dead;
        };

        const byId = new Map<string, CanvasElement>();
        for (const el of doc.elements) byId.set(el.id, el);

        // Live elements we have that peer lacks or has older version of
        for (const [id, ourClock] of this.elementClocks.entries()) {
            const peerClock = peerMaxElementClock(id);
            if (!peerClock || compareClock(ourClock, peerClock) > 0) {
                const el = byId.get(id);
                if (el) {
                    ops.push({
                        kind: 'el:upsert',
                        opId: `sync:${this.deviceId}:${id}:${ourClock.lamport}:${ourClock.deviceId}`,
                        clock: { ...ourClock },
                        element: cloneSingleElement(el),
                    });
                }
            }
        }

        // Tombstones we have that supersede peer's live/older state
        for (const [id, ourDeadClock] of this.tombstones.entries()) {
            const peerClock = peerMaxElementClock(id);
            if (!peerClock || compareClock(ourDeadClock, peerClock) > 0) {
                ops.push({
                    kind: 'el:delete',
                    opId: `sync:del:${this.deviceId}:${id}:${ourDeadClock.lamport}:${ourDeadClock.deviceId}`,
                    clock: { ...ourDeadClock },
                    elementId: id,
                });
            }
        }

        // Box metadata
        if (doc.boxes) {
            for (const [boxId, ourBoxClock] of this.boxClocks.entries()) {
                const peerBoxClock = hello.boxClocks[boxId];
                if (!peerBoxClock || compareClock(ourBoxClock, peerBoxClock) > 0) {
                    const meta = doc.boxes[boxId];
                    if (meta) {
                        ops.push({
                            kind: 'box:meta',
                            opId: `sync:box:${this.deviceId}:${boxId}:${ourBoxClock.lamport}:${ourBoxClock.deviceId}`,
                            clock: { ...ourBoxClock },
                            boxId,
                            meta: cloneBoxMeta(meta),
                        });
                    }
                }
            }
        }

        return ops;
    }
}
