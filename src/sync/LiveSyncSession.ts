import type { BoxMetadata, CanvasElement, PageDocument, StrokeStyle } from '../core/types.ts';
import {
    LiveSyncClient,
    type LiveSyncConnectionState,
} from './LiveSyncClient.ts';
import { LiveSyncEngine, type ApplyOpResult } from './LiveSyncEngine.ts';
import {
    MAX_LIVE_STROKE_POINTS_CHUNK,
    type OpBatchMessage,
    type PeerInfo,
    type StrokeLiveMessage,
    type SyncHelloMessage,
} from './LiveSyncProtocol.ts';
import { RemoteInkOverlay, type AnchorGeometryResolver } from './RemoteInkOverlay.ts';

export interface LiveSyncSessionBridge {
    getDocument(): PageDocument;
    applyRemoteMutations(results: ApplyOpResult[]): void;
    requestLiveRepaint(): void;
    getFocusedBoxId(): string | null;
}

export interface LiveSyncSessionStatus {
    state: LiveSyncConnectionState;
    noteId: string;
    notePath: string;
    peers: readonly PeerInfo[];
    rttMs: number | null;
    detail?: string;
}

export interface LiveSyncSessionOptions {
    hubUrl: string;
    token: string;
    deviceId: string;
    deviceName: string;
    noteId: string;
    notePath: string;
    bridge: LiveSyncSessionBridge;
    onStatusChange?: (status: LiveSyncSessionStatus) => void;
    webSocketFactory?: (url: string) => WebSocket;
}

/**
 * Coordinates a live multi-device editing session for a single note (`noteId`).
 * Keeps all network, CRDT, and remote-preview responsibilities isolated from `CanvasController`.
 */
export class LiveSyncSession {
    readonly noteId: string;
    readonly notePath: string;
    readonly engine: LiveSyncEngine;
    readonly overlay: RemoteInkOverlay;
    readonly client: LiveSyncClient;
    private readonly bridge: LiveSyncSessionBridge;
    private readonly onStatusChange?: (status: LiveSyncSessionStatus) => void;
    private lastLiveSendAt = 0;
    private pendingLiveStrokeId = '';
    private pendingLiveBlockId = '';
    private pendingLiveAnchorText: string | undefined;
    private pendingLiveStyle: StrokeStyle | null = null;
    private pendingLivePoints: number[] = [];
    private liveFlushTimer: ReturnType<typeof setTimeout> | null = null;
    private statusDetail?: string;

    constructor(options: LiveSyncSessionOptions) {
        this.noteId = options.noteId;
        this.notePath = options.notePath;
        this.bridge = options.bridge;
        this.onStatusChange = options.onStatusChange;

        this.engine = new LiveSyncEngine(options.deviceId, options.noteId);
        this.engine.seedFromDocument(options.bridge.getDocument());
        this.overlay = new RemoteInkOverlay();

        this.client = new LiveSyncClient(
            {
                hubUrl: options.hubUrl,
                token: options.token,
                deviceId: options.deviceId,
                deviceName: options.deviceName,
                noteId: options.noteId,
                notePath: options.notePath,
                webSocketFactory: options.webSocketFactory,
            },
            {
                onStateChange: (state, detail) => {
                    this.statusDetail = detail;
                    if (state !== 'connected') {
                        this.overlay.clear();
                        this.bridge.requestLiveRepaint();
                    }
                    this.emitStatus();
                },
                onAuthOk: () => {
                    this.engine.seedFromDocument(this.bridge.getDocument());
                    this.client.sendSyncHello(this.engine.buildHello());
                    this.emitStatus();
                },
                onPeersChange: (_peers, event, peer) => {
                    if (event === 'join') {
                        this.client.sendSyncHello(this.engine.buildHello(peer.deviceId));
                    } else if (event === 'leave') {
                        if (this.overlay.clearPeer(peer.deviceId)) {
                            this.bridge.requestLiveRepaint();
                        }
                    }
                    this.emitStatus();
                },
                onStrokeLive: (msg: StrokeLiveMessage) => {
                    if (this.overlay.ingest(msg)) {
                        this.bridge.requestLiveRepaint();
                    }
                },
                onOpBatch: (msg: OpBatchMessage) => {
                    this.handleIncomingOpBatch(msg);
                },
                onSyncHello: (msg: SyncHelloMessage) => {
                    this.handleIncomingHello(msg);
                },
                onRttSample: () => {
                    this.emitStatus();
                },
            },
        );
    }

    getStatus(): LiveSyncSessionStatus {
        return {
            state: this.client.connectionState,
            noteId: this.noteId,
            notePath: this.notePath,
            peers: this.client.currentPeers,
            rttMs: this.client.rttMs,
            detail: this.statusDetail,
        };
    }

    start(): void {
        this.client.connect();
    }

    stop(): void {
        this.clearLiveFlushTimer();
        this.pendingLivePoints.length = 0;
        this.overlay.clear();
        this.client.disconnect();
        this.bridge.requestLiveRepaint();
    }

    paintRemoteOverlay(
        ctx: CanvasRenderingContext2D,
        resolveGeometry: AnchorGeometryResolver,
    ): void {
        this.overlay.paint(ctx, resolveGeometry, this.bridge.getFocusedBoxId());
    }

    /**
     * Streams local in-flight stroke points (already normalized to block coordinates)
     * with ~16ms throttling so 120Hz S-Pen input stays smooth without flooding the socket.
     */
    emitLocalStrokeLive(
        phase: 'start' | 'move' | 'end' | 'cancel',
        strokeId: string,
        blockId: string,
        anchorText: string | undefined,
        style: StrokeStyle,
        normalizedPoints: number[],
    ): void {
        if (this.client.connectionState !== 'connected') return;

        if (phase === 'end' || phase === 'cancel') {
            this.flushPendingLivePoints();
            this.client.sendStrokeLive({
                strokeId,
                blockId,
                anchorText,
                phase,
                style,
                points: [],
            });
            this.pendingLiveStrokeId = '';
            return;
        }

        if (phase === 'start') {
            this.flushPendingLivePoints();
            this.pendingLiveStrokeId = strokeId;
            this.pendingLiveBlockId = blockId;
            this.pendingLiveAnchorText = anchorText;
            this.pendingLiveStyle = { ...style };
            this.client.sendStrokeLive({
                strokeId,
                blockId,
                anchorText,
                phase: 'start',
                style,
                points: normalizedPoints.slice(0, MAX_LIVE_STROKE_POINTS_CHUNK),
            });
            this.lastLiveSendAt = Date.now();
            return;
        }

        // phase === 'move'
        if (this.pendingLiveStrokeId !== strokeId) {
            this.pendingLiveStrokeId = strokeId;
            this.pendingLiveBlockId = blockId;
            this.pendingLiveAnchorText = anchorText;
            this.pendingLiveStyle = { ...style };
        }
        for (let i = 0; i < normalizedPoints.length; i++) {
            this.pendingLivePoints.push(normalizedPoints[i]);
        }

        const now = Date.now();
        if (now - this.lastLiveSendAt >= 16 || this.pendingLivePoints.length >= MAX_LIVE_STROKE_POINTS_CHUNK) {
            this.flushPendingLivePoints();
        } else if (!this.liveFlushTimer) {
            this.liveFlushTimer = setTimeout(() => {
                this.liveFlushTimer = null;
                this.flushPendingLivePoints();
            }, 16);
        }
    }

    emitLocalElementUpsert(element: CanvasElement, prevElement: CanvasElement | null = null): void {
        const op = this.engine.createUpsertOp(element, prevElement, true);
        this.client.sendOpBatch([op]);
    }

    emitLocalElementsDiff(
        beforeElements: readonly CanvasElement[],
        afterElements: readonly CanvasElement[],
    ): void {
        const ops = this.engine.diffElementsToOps(beforeElements, afterElements, true);
        if (ops.length > 0) {
            this.client.sendOpBatch(ops);
        }
    }

    emitLocalBoxMeta(boxId: string, meta: BoxMetadata, prevMeta: BoxMetadata | null = null): void {
        const op = this.engine.createBoxMetaOp(boxId, meta, prevMeta, true);
        this.client.sendOpBatch([op]);
    }

    /**
     * Performs per-device collaborative undo (only undoing this device's own edits)
     * and broadcasts the inverse operations to peers.
     */
    performLocalUndo(): boolean {
        if (!this.engine.canLocalUndo) return false;
        const doc = this.bridge.getDocument();
        const { ops, results } = this.engine.applyLocalUndo(doc);
        if (ops.length === 0) return false;
        this.bridge.applyRemoteMutations(results);
        this.client.sendOpBatch(ops);
        return true;
    }

    performLocalRedo(): boolean {
        if (!this.engine.canLocalRedo) return false;
        const doc = this.bridge.getDocument();
        const { ops, results } = this.engine.applyLocalRedo(doc);
        if (ops.length === 0) return false;
        this.bridge.applyRemoteMutations(results);
        this.client.sendOpBatch(ops);
        return true;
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
            this.bridge.applyRemoteMutations(applied);
        } else if (clearedOverlay) {
            this.bridge.requestLiveRepaint();
        }
    }

    private handleIncomingHello(hello: SyncHelloMessage): void {
        const doc = this.bridge.getDocument();
        const diffOps = this.engine.computeDiffForHello(hello, doc);
        if (diffOps.length > 0) {
            // Chunk batches to stay safely within MAX_LIVE_SYNC_MESSAGE_BYTES
            const chunkSize = 200;
            for (let i = 0; i < diffOps.length; i += chunkSize) {
                this.client.sendOpBatch(diffOps.slice(i, i + chunkSize), hello.deviceId);
            }
        }
    }

    private flushPendingLivePoints(): void {
        this.clearLiveFlushTimer();
        if (!this.pendingLiveStrokeId || !this.pendingLiveStyle || this.pendingLivePoints.length === 0) {
            return;
        }
        const chunk = this.pendingLivePoints.splice(0, MAX_LIVE_STROKE_POINTS_CHUNK);
        this.client.sendStrokeLive({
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

    private emitStatus(): void {
        this.onStatusChange?.(this.getStatus());
    }
}
