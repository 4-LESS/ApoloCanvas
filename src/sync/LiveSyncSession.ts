import type { BoxMetadata, CanvasElement, PageDocument, StrokeStyle } from '../core/types.ts';
import {
    LiveSyncClient,
    type LiveSyncConnectionState,
} from './LiveSyncClient.ts';
import { LiveSyncEngine, type ApplyOpResult } from './LiveSyncEngine.ts';
import {
    MAX_LIVE_STROKE_POINTS_CHUNK,
    type MdSyncMessage,
    type MdUpdateMessage,
    type OpBatchMessage,
    type PeerInfo,
    type StrokeLiveMessage,
    type SyncAckedMessage,
    type SyncHelloMessage,
    type SyncRoleHint,
} from './LiveSyncProtocol.ts';
import { RemoteInkOverlay, type AnchorGeometryResolver } from './RemoteInkOverlay.ts';
import { MarkdownLiveSync, type MarkdownEditorAdapter } from './MarkdownLiveSync.ts';

export interface LiveSyncSessionBridge {
    getDocument(): PageDocument;
    applyRemoteMutations(results: ApplyOpResult[], shouldPersist: boolean): void;
    requestLiveRepaint(): void;
    getFocusedBoxId(): string | null;
    onRoleChanged?: (isWriter: boolean) => void;
}

export interface LiveSyncSessionStatus {
    state: LiveSyncConnectionState;
    noteId: string;
    notePath: string;
    peers: readonly PeerInfo[];
    writerDeviceId: string | null;
    isWriter: boolean;
    rttMs: number | null;
    lastAckedRev: number;
    markdownSynced: boolean;
    mdTx: number;
    mdRx: number;
    detail?: string;
}

export interface LiveSyncSessionOptions {
    /** Pass an existing persistent global `LiveSyncClient` OR provide hub connection options to create one. */
    client?: LiveSyncClient;
    hubUrl?: string;
    token?: string;
    deviceId: string;
    deviceName: string;
    roleHint?: SyncRoleHint;
    noteId: string;
    notePath: string;
    bridge: LiveSyncSessionBridge;
    markdownAdapter?: MarkdownEditorAdapter | null;
    syncMarkdown?: boolean;
    onStatusChange?: (status: LiveSyncSessionStatus) => void;
    webSocketFactory?: (url: string) => WebSocket;
}

function round4(n: number): number {
    return Math.round(n * 10000) / 10000;
}

/**
 * Coordinates a live multi-device editing session (ink + boxes + Markdown CRDT + Single-Writer lease)
 * for a single note (`noteId`) over a shared persistent `LiveSyncClient` (or a dedicated one).
 */
export class LiveSyncSession {
    readonly noteId: string;
    readonly notePath: string;
    readonly engine: LiveSyncEngine;
    readonly overlay: RemoteInkOverlay;
    readonly client: LiveSyncClient;
    readonly markdown: MarkdownLiveSync | null;
    private readonly ownsClient: boolean;
    private readonly roleHint: SyncRoleHint;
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
    private lastAckedRev = 0;
    private localSaveRev = 0;
    private lastWriterFlag: boolean | null = null;

    constructor(options: LiveSyncSessionOptions) {
        this.noteId = options.noteId;
        this.notePath = options.notePath;
        this.bridge = options.bridge;
        this.onStatusChange = options.onStatusChange;
        this.roleHint = options.roleHint ?? 'collaborator';

        this.engine = new LiveSyncEngine(options.deviceId, options.noteId);
        this.engine.seedFromDocument(options.bridge.getDocument());
        this.overlay = new RemoteInkOverlay();

        if (options.client) {
            this.client = options.client;
            this.ownsClient = false;
        } else {
            this.client = new LiveSyncClient({
                hubUrl: options.hubUrl ?? '',
                token: options.token ?? '',
                deviceId: options.deviceId,
                deviceName: options.deviceName,
                roleHint: this.roleHint,
                noteId: options.noteId,
                notePath: options.notePath,
                webSocketFactory: options.webSocketFactory,
            });
            this.ownsClient = true;
        }

        if (options.markdownAdapter && options.syncMarkdown !== false) {
            this.markdown = new MarkdownLiveSync(options.markdownAdapter, {
                onSendSync: (phase, payloadB64, targetDeviceId) => {
                    this.client.sendMdSync(phase, payloadB64, targetDeviceId);
                },
                onSendUpdate: (updateB64) => {
                    this.client.sendMdUpdate(updateB64);
                },
            });
        } else {
            this.markdown = null;
        }

        this.client.setCallbacks({
            onStateChange: (state, detail) => {
                this.statusDetail = detail;
                if (state !== 'connected') {
                    this.overlay.clear();
                    this.bridge.requestLiveRepaint();
                    this.notifyRoleIfChanged(false);
                }
                this.emitStatus();
            },
            onRoomState: (_noteId, _peers, _writerDeviceId, mdSeedDeviceId) => {
                const isWriter = this.client.isWriter;
                const isMdSeed = this.client.isMdSeedAuthority;
                this.notifyRoleIfChanged(isWriter);
                this.engine.seedFromDocument(this.bridge.getDocument());
                this.client.sendSyncHello(this.engine.buildHello());
                this.markdown?.syncRole(isMdSeed, mdSeedDeviceId);
                this.emitStatus();
            },
            onPeersChange: (_peers, event, peer, _writerDeviceId, mdSeedDeviceId) => {
                const isWriter = this.client.isWriter;
                const isMdSeed = this.client.isMdSeedAuthority;
                this.notifyRoleIfChanged(isWriter);
                if (event === 'join') {
                    this.client.sendSyncHello(this.engine.buildHello(peer.deviceId));
                } else if (event === 'leave') {
                    if (this.overlay.clearPeer(peer.deviceId)) {
                        this.bridge.requestLiveRepaint();
                    }
                    this.markdown?.syncRole(isMdSeed, mdSeedDeviceId);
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
            onSyncAcked: (msg: SyncAckedMessage) => {
                if (msg.rev > this.lastAckedRev) {
                    this.lastAckedRev = msg.rev;
                    this.emitStatus();
                }
            },
            onMdSync: (msg: MdSyncMessage) => {
                this.markdown?.handleIncomingSync(msg.phase, msg.payloadB64, msg.deviceId, this.client.isMdSeedAuthority);
                this.emitStatus();
            },
            onMdUpdate: (msg: MdUpdateMessage) => {
                this.markdown?.handleIncomingUpdate(msg.updateB64);
            },
            onRttSample: () => {
                this.emitStatus();
            },
        });
    }

    get isConnected(): boolean {
        return this.client.connectionState === 'connected';
    }

    /** True when this device is the designated Single-Writer for the active room (or disconnected/solo). */
    get isWriter(): boolean {
        if (this.client.connectionState !== 'connected') return true;
        return this.client.isWriter;
    }

    /** Collaborators connected alongside an active Writer pause vault writes to prevent Syncthing conflicts. */
    get shouldSuppressVaultWrites(): boolean {
        return this.client.connectionState === 'connected'
            && this.client.currentWriterDeviceId !== null
            && !this.client.isWriter;
    }

    getStatus(): LiveSyncSessionStatus {
        return {
            state: this.client.connectionState,
            noteId: this.noteId,
            notePath: this.notePath,
            peers: this.client.currentPeers,
            writerDeviceId: this.client.currentWriterDeviceId,
            isWriter: this.isWriter,
            rttMs: this.client.rttMs,
            lastAckedRev: this.lastAckedRev,
            markdownSynced: this.markdown ? this.markdown.isSeeded : false,
            mdTx: this.markdown ? this.markdown.stats.tx : 0,
            mdRx: this.markdown ? this.markdown.stats.rx : 0,
            detail: this.statusDetail,
        };
    }

    start(): void {
        if (this.ownsClient) {
            this.client.connect();
        } else {
            this.client.joinRoom(this.noteId, this.notePath, this.roleHint);
            if (this.client.connectionState !== 'connected' && this.client.connectionState !== 'connecting') {
                this.client.connect();
            }
        }
    }

    stop(): void {
        this.clearLiveFlushTimer();
        this.pendingLivePoints.length = 0;
        this.overlay.clear();
        this.markdown?.destroy();
        if (this.ownsClient) {
            this.client.disconnect();
        } else {
            this.client.leaveRoom();
            this.client.setCallbacks({});
        }
        this.bridge.requestLiveRepaint();
    }

    claimWriterRole(): void {
        this.client.claimWriter();
    }

    notifyWriterPersisted(): void {
        if (!this.isConnected || !this.client.isWriter) return;
        this.localSaveRev += 1;
        this.lastAckedRev = this.localSaveRev;
        this.client.sendSyncAcked(this.localSaveRev);
        this.emitStatus();
    }

    paintRemoteOverlay(
        ctx: CanvasRenderingContext2D,
        resolveGeometry: AnchorGeometryResolver,
    ): void {
        this.overlay.paint(ctx, resolveGeometry, this.bridge.getFocusedBoxId());
    }

    /**
     * Streams local in-flight stroke points (normalized to block coordinates, rounded to 4 decimals)
     * with ~8ms throttling (~120Hz) for symmetric low latency in both directions.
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
            this.client.sendStrokeLive({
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

    performLocalUndo(): boolean {
        if (!this.engine.canLocalUndo) return false;
        const doc = this.bridge.getDocument();
        const { ops, results } = this.engine.applyLocalUndo(doc);
        if (ops.length === 0) return false;
        this.bridge.applyRemoteMutations(results, !this.shouldSuppressVaultWrites);
        this.client.sendOpBatch(ops);
        return true;
    }

    performLocalRedo(): boolean {
        if (!this.engine.canLocalRedo) return false;
        const doc = this.bridge.getDocument();
        const { ops, results } = this.engine.applyLocalRedo(doc);
        if (ops.length === 0) return false;
        this.bridge.applyRemoteMutations(results, !this.shouldSuppressVaultWrites);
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
            // Only the designated Single-Writer persists incoming remote ink to disk (zero Syncthing conflicts)
            this.bridge.applyRemoteMutations(applied, this.client.isWriter);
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

    private notifyRoleIfChanged(isWriter: boolean): void {
        if (this.lastWriterFlag !== isWriter) {
            this.lastWriterFlag = isWriter;
            this.bridge.onRoleChanged?.(isWriter);
        }
    }

    private emitStatus(): void {
        this.onStatusChange?.(this.getStatus());
    }
}
