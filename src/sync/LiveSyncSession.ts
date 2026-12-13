import type { BoxMetadata, CanvasElement, PageDocument, StrokeStyle } from '../core/types.ts';
import type { LiveSyncConnectionState, LiveSyncExtensionContext } from './ApoloLiveSyncApi.ts';
import { LiveSyncEngine, type ApplyOpResult } from './LiveSyncEngine.ts';
import {
    LIVE_SYNC_PROTOCOL_VERSION,
    MAX_LIVE_STROKE_POINTS_CHUNK,
    validateLiveSyncMessage,
    type LiveSyncOp,
    type OpBatchMessage,
    type PeerInfo,
    type StrokeLiveMessage,
    type SyncAckedMessage,
    type SyncHelloMessage,
} from './LiveSyncProtocol.ts';
import { RemoteInkOverlay, type AnchorGeometryResolver } from './RemoteInkOverlay.ts';

export interface LiveSyncSessionBridge {
    getDocument(): PageDocument;
    applyRemoteMutations(results: ApplyOpResult[], shouldPersist: boolean): void;
    requestLiveRepaint(): void;
    getFocusedBoxId(): string | null;
    onRoleChanged?: (isWriter: boolean) => void;
}

export interface LiveSyncSessionOptions {
    noteId: string;
    notePath: string;
    context: LiveSyncExtensionContext;
    bridge: LiveSyncSessionBridge;
}

function round4(n: number): number {
    return Math.round(n * 10000) / 10000;
}

/**
 * Ink & Box CRDT Live Sync session for a single note, layered on top of the
 * standalone `apolo-live-sync` plugin's extension channel (`apolo-canvas`).
 */
export class LiveSyncSession {
    readonly noteId: string;
    readonly notePath: string;
    readonly engine: LiveSyncEngine;
    readonly overlay: RemoteInkOverlay;
    private ctx: LiveSyncExtensionContext;
    private readonly bridge: LiveSyncSessionBridge;
    private seq = 0;
    private lastLiveSendAt = 0;
    private pendingLiveStrokeId = '';
    private pendingLiveBlockId = '';
    private pendingLiveAnchorText: string | undefined;
    private pendingLiveStyle: StrokeStyle | null = null;
    private pendingLivePoints: number[] = [];
    private liveFlushTimer: ReturnType<typeof setTimeout> | null = null;
    private lastAckedRev = 0;
    private localSaveRev = 0;
    private lastWriterFlag: boolean | null = null;

    constructor(options: LiveSyncSessionOptions) {
        this.noteId = options.noteId;
        this.notePath = options.notePath;
        this.ctx = options.context;
        this.bridge = options.bridge;

        this.engine = new LiveSyncEngine(options.context.deviceId, options.noteId);
        this.engine.seedFromDocument(options.bridge.getDocument());
        this.overlay = new RemoteInkOverlay();
    }

    get isConnected(): boolean {
        return this.ctx.isConnected;
    }

    get isWriter(): boolean {
        if (!this.ctx.isConnected) return true;
        return this.ctx.isWriter;
    }

    get shouldSuppressVaultWrites(): boolean {
        return this.ctx.shouldSuppressVaultWrites;
    }

    get lastAckedRevision(): number {
        return this.lastAckedRev;
    }

    updateContext(ctx: LiveSyncExtensionContext): void {
        this.ctx = ctx;
    }

    handleConnectionStateChange(state: LiveSyncConnectionState, ctx: LiveSyncExtensionContext): void {
        this.ctx = ctx;
        if (state !== 'connected') {
            this.overlay.clear();
            this.bridge.requestLiveRepaint();
            this.notifyRoleIfChanged(false);
        }
    }

    handleRoomState(ctx: LiveSyncExtensionContext): void {
        this.ctx = ctx;
        this.notifyRoleIfChanged(this.isWriter);
        this.engine.seedFromDocument(this.bridge.getDocument());
        this.sendInkPayload(this.engine.buildHello());
    }

    handlePeersChange(event: 'join' | 'leave', peer: PeerInfo, ctx: LiveSyncExtensionContext): void {
        this.ctx = ctx;
        this.notifyRoleIfChanged(this.isWriter);
        if (event === 'join') {
            this.sendInkPayload(this.engine.buildHello(peer.deviceId), peer.deviceId);
        } else if (event === 'leave') {
            if (this.overlay.clearPeer(peer.deviceId)) {
                this.bridge.requestLiveRepaint();
            }
        }
    }

    handleRoleChange(isWriter: boolean, ctx: LiveSyncExtensionContext): void {
        this.ctx = ctx;
        this.notifyRoleIfChanged(isWriter);
    }

    handleIncomingMessage(payload: unknown, ctx: LiveSyncExtensionContext): void {
        this.ctx = ctx;
        const msg = validateLiveSyncMessage(payload);
        if (!msg) return;

        switch (msg.type) {
            case 'stroke:live':
                if (msg.noteId !== this.noteId) return;
                if (this.overlay.ingest(msg)) {
                    this.bridge.requestLiveRepaint();
                }
                break;

            case 'op:batch':
                if (msg.noteId !== this.noteId) return;
                this.handleIncomingOpBatch(msg);
                break;

            case 'sync:hello':
                if (msg.noteId !== this.noteId) return;
                this.handleIncomingHello(msg);
                break;

            case 'sync:acked':
                if (msg.noteId !== this.noteId) return;
                if (msg.rev > this.lastAckedRev) {
                    this.lastAckedRev = msg.rev;
                }
                break;
        }
    }

    stop(): void {
        this.clearLiveFlushTimer();
        this.pendingLivePoints.length = 0;
        this.overlay.clear();
        this.bridge.requestLiveRepaint();
    }

    claimWriterRole(): void {
        this.ctx.claimWriter();
    }

    notifyWriterPersisted(): void {
        if (!this.isConnected || !this.ctx.isWriter) return;
        this.localSaveRev += 1;
        this.lastAckedRev = this.localSaveRev;
        const msg: SyncAckedMessage = {
            v: LIVE_SYNC_PROTOCOL_VERSION,
            type: 'sync:acked',
            noteId: this.noteId,
            deviceId: this.ctx.deviceId,
            rev: this.localSaveRev,
            savedAt: Date.now(),
        };
        this.sendInkPayload(msg);
    }

    paintRemoteOverlay(
        ctx: CanvasRenderingContext2D,
        resolveGeometry: AnchorGeometryResolver,
    ): void {
        this.overlay.paint(ctx, resolveGeometry, this.bridge.getFocusedBoxId());
    }

    emitLocalStrokeLive(
        phase: 'start' | 'move' | 'end' | 'cancel',
        strokeId: string,
        blockId: string,
        anchorText: string | undefined,
        style: StrokeStyle,
        normalizedPoints: number[],
    ): void {
        if (!this.ctx.isConnected) return;

        if (phase === 'end' || phase === 'cancel') {
            this.flushPendingLivePoints();
            this.sendStrokeLive({ strokeId, blockId, anchorText, phase, style, points: [] });
            this.pendingLiveStrokeId = '';
            return;
        }

        const compact = new Array<number>(normalizedPoints.length);
        for (let i = 0; i < normalizedPoints.length; i += 4) {
            compact[i] = round4(normalizedPoints[i]);
            compact[i + 1] = round4(normalizedPoints[i + 1]);
            compact[i + 2] = Math.round(normalizedPoints[i + 2] * 1000) / 1000;
            compact[i + 3] = Math.round(normalizedPoints[i + 3]);
        }

        if (phase === 'start') {
            this.flushPendingLivePoints();
            this.pendingLiveStrokeId = strokeId;
            this.pendingLiveBlockId = blockId;
            this.pendingLiveAnchorText = anchorText;
            this.pendingLiveStyle = { ...style };
            this.sendStrokeLive({
                strokeId,
                blockId,
                anchorText,
                phase: 'start',
                style,
                points: compact.slice(0, MAX_LIVE_STROKE_POINTS_CHUNK),
            });
            this.lastLiveSendAt = Date.now();
            return;
        }

        if (this.pendingLiveStrokeId !== strokeId) {
            this.pendingLiveStrokeId = strokeId;
            this.pendingLiveBlockId = blockId;
            this.pendingLiveAnchorText = anchorText;
            this.pendingLiveStyle = { ...style };
        }
        for (let i = 0; i < compact.length; i++) {
            this.pendingLivePoints.push(compact[i]);
        }

        const now = Date.now();
        if (now - this.lastLiveSendAt >= 8 || this.pendingLivePoints.length >= MAX_LIVE_STROKE_POINTS_CHUNK) {
            this.flushPendingLivePoints();
        } else if (!this.liveFlushTimer) {
            this.liveFlushTimer = setTimeout(() => {
                this.liveFlushTimer = null;
                this.flushPendingLivePoints();
            }, 8);
        }
    }

    emitLocalElementUpsert(element: CanvasElement, prevElement: CanvasElement | null = null): void {
        const op = this.engine.createUpsertOp(element, prevElement, true);
        this.sendOpBatch([op]);
    }

    emitLocalElementsDiff(
        beforeElements: readonly CanvasElement[],
        afterElements: readonly CanvasElement[],
    ): void {
        const ops = this.engine.diffElementsToOps(beforeElements, afterElements, true);
        if (ops.length > 0) {
            this.sendOpBatch(ops);
        }
    }

    emitLocalBoxMeta(boxId: string, meta: BoxMetadata, prevMeta: BoxMetadata | null = null): void {
        const op = this.engine.createBoxMetaOp(boxId, meta, prevMeta, true);
        this.sendOpBatch([op]);
    }

    performLocalUndo(): boolean {
        if (!this.engine.canLocalUndo) return false;
        const doc = this.bridge.getDocument();
        const { ops, results } = this.engine.applyLocalUndo(doc);
        if (ops.length === 0) return false;
        this.bridge.applyRemoteMutations(results, !this.shouldSuppressVaultWrites);
        this.sendOpBatch(ops);
        return true;
    }

    performLocalRedo(): boolean {
        if (!this.engine.canLocalRedo) return false;
        const doc = this.bridge.getDocument();
        const { ops, results } = this.engine.applyLocalRedo(doc);
        if (ops.length === 0) return false;
        this.bridge.applyRemoteMutations(results, !this.shouldSuppressVaultWrites);
        this.sendOpBatch(ops);
        return true;
    }

    private sendStrokeLive(msg: Omit<StrokeLiveMessage, 'v' | 'type' | 'noteId' | 'deviceId' | 'seq'>): void {
        if (!this.ctx.isConnected) return;
        const full: StrokeLiveMessage = {
            v: LIVE_SYNC_PROTOCOL_VERSION,
            type: 'stroke:live',
            noteId: this.noteId,
            deviceId: this.ctx.deviceId,
            seq: ++this.seq,
            ...msg,
        };
        this.sendInkPayload(full);
    }

    private sendOpBatch(ops: LiveSyncOp[], targetDeviceId?: string): void {
        if (ops.length === 0) return;
        const msg: OpBatchMessage = {
            v: LIVE_SYNC_PROTOCOL_VERSION,
            type: 'op:batch',
            noteId: this.noteId,
            deviceId: this.ctx.deviceId,
            seq: ++this.seq,
            ...(targetDeviceId ? { targetDeviceId } : {}),
            ops,
        };
        this.sendInkPayload(msg, targetDeviceId, !targetDeviceId);
    }

    private sendInkPayload(payload: unknown, targetDeviceId?: string, queueIfOffline = false): void {
        this.ctx.send(payload, targetDeviceId, queueIfOffline);
    }

    private handleIncomingOpBatch(msg: OpBatchMessage): void {
        const doc = this.bridge.getDocument();
        const applied: ApplyOpResult[] = [];
        let clearedOverlay = false;

        for (const op of msg.ops) {
            const res = this.engine.applyRemoteOp(op, doc);
            if (res.applied) {
                applied.push(res);
                if (res.elementId && this.overlay.clearStroke(res.elementId)) {
                    clearedOverlay = true;
                }
            }
        }

        if (applied.length > 0) {
            this.bridge.applyRemoteMutations(applied, this.ctx.isWriter);
        } else if (clearedOverlay) {
            this.bridge.requestLiveRepaint();
        }
    }

    private handleIncomingHello(hello: SyncHelloMessage): void {
        const doc = this.bridge.getDocument();
        const diffOps = this.engine.computeDiffForHello(hello, doc);
        if (diffOps.length > 0) {
            const chunkSize = 200;
            for (let i = 0; i < diffOps.length; i += chunkSize) {
                this.sendOpBatch(diffOps.slice(i, i + chunkSize), hello.deviceId);
            }
        }
    }

    private flushPendingLivePoints(): void {
        this.clearLiveFlushTimer();
        if (!this.pendingLiveStrokeId || !this.pendingLiveStyle || this.pendingLivePoints.length === 0) {
            return;
        }
        const chunk = this.pendingLivePoints.splice(0, MAX_LIVE_STROKE_POINTS_CHUNK);
        this.sendStrokeLive({
            strokeId: this.pendingLiveStrokeId,
            blockId: this.pendingLiveBlockId,
            anchorText: this.pendingLiveAnchorText,
            phase: 'move',
            style: this.pendingLiveStyle,
            points: chunk,
        });
        this.lastLiveSendAt = Date.now();
        if (this.pendingLivePoints.length > 0) {
            this.flushPendingLivePoints();
        }
    }

    private clearLiveFlushTimer(): void {
        if (this.liveFlushTimer) {
            clearTimeout(this.liveFlushTimer);
            this.liveFlushTimer = null;
        }
    }

    private notifyRoleIfChanged(isWriter: boolean): void {
        if (this.lastWriterFlag !== isWriter) {
            this.lastWriterFlag = isWriter;
            this.bridge.onRoleChanged?.(isWriter);
        }
    }
}
