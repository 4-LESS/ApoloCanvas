import {
    LIVE_SYNC_PROTOCOL_VERSION,
    parseLiveSyncMessage,
    serializeLiveSyncMessage,
    type LiveSyncMessage,
    type LiveSyncOp,
    type MdSyncMessage,
    type MdUpdateMessage,
    type OpBatchMessage,
    type PeerInfo,
    type StrokeLiveMessage,
    type SyncAckedMessage,
    type SyncHelloMessage,
    type SyncRoleHint,
} from './LiveSyncProtocol.ts';

export type LiveSyncConnectionState = 'disconnected' | 'connecting' | 'connected' | 'auth-error';

export interface LiveSyncClientCallbacks {
    onStateChange?: (state: LiveSyncConnectionState, detail?: string) => void;
    onAuthOk?: (peers: PeerInfo[], sessionId: string) => void;
    onRoomState?: (noteId: string, peers: PeerInfo[], writerDeviceId: string | null, mdSeedDeviceId: string | null) => void;
    onPeersChange?: (peers: PeerInfo[], event: 'join' | 'leave', peer: PeerInfo, writerDeviceId: string | null, mdSeedDeviceId: string | null) => void;
    onStrokeLive?: (msg: StrokeLiveMessage) => void;
    onOpBatch?: (msg: OpBatchMessage) => void;
    onSyncHello?: (msg: SyncHelloMessage) => void;
    onSyncAcked?: (msg: SyncAckedMessage) => void;
    onMdSync?: (msg: MdSyncMessage) => void;
    onMdUpdate?: (msg: MdUpdateMessage) => void;
    onRttSample?: (rttMs: number) => void;
}

export interface LiveSyncClientOptions {
    hubUrl: string;
    token: string;
    deviceId: string;
    deviceName: string;
    roleHint?: SyncRoleHint;
    /** Optional initial room (legacy per-note mode). Leave undefined for global persistent connection. */
    noteId?: string;
    notePath?: string;
    heartbeatMs?: number;
    reconnectBaseMs?: number;
    reconnectMaxMs?: number;
    webSocketFactory?: (url: string) => WebSocket;
}

/**
 * Persistent WebSocket transport client for the Tailscale Live Sync Hub.
 * Supports global connection with instant `joinRoom` / `leaveRoom` switching without reconnecting TLS.
 */
export class LiveSyncClient {
    private readonly options: LiveSyncClientOptions;
    private callbacks: LiveSyncClientCallbacks;
    private ws: WebSocket | null = null;
    private state: LiveSyncConnectionState = 'disconnected';
    private manuallyClosed = false;
    private reconnectAttempts = 0;
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    private pingId = 0;
    private seq = 0;
    private lastRttMs: number | null = null;
    private activeNoteId: string | null = null;
    private activeNotePath = '';
    private activeRoleHint: SyncRoleHint;
    private peers: PeerInfo[] = [];
    private writerDeviceId: string | null = null;
    private mdSeedDeviceId: string | null = null;
    private readonly outboundOpQueue: OpBatchMessage[] = [];
    private readonly maxQueuedBatches = 256;

    constructor(options: LiveSyncClientOptions, callbacks: LiveSyncClientCallbacks = {}) {
        this.options = options;
        this.callbacks = callbacks;
        this.activeRoleHint = options.roleHint ?? 'collaborator';
        if (options.noteId) {
            this.activeNoteId = options.noteId;
            this.activeNotePath = options.notePath ?? '';
        }
    }

    get deviceId(): string {
        return this.options.deviceId;
    }

    get deviceName(): string {
        return this.options.deviceName;
    }

    get connectionState(): LiveSyncConnectionState {
        return this.state;
    }

    get currentNoteId(): string | null {
        return this.activeNoteId;
    }

    get currentPeers(): readonly PeerInfo[] {
        return this.peers;
    }

    get currentWriterDeviceId(): string | null {
        return this.writerDeviceId;
    }

    get currentMdSeedDeviceId(): string | null {
        return this.mdSeedDeviceId;
    }

    get isMdSeedAuthority(): boolean {
        return this.state === 'connected' && this.mdSeedDeviceId === this.options.deviceId;
    }

    get isWriter(): boolean {
        return this.state === 'connected' && this.writerDeviceId === this.options.deviceId;
    }

    get rttMs(): number | null {
        return this.lastRttMs;
    }

    setCallbacks(callbacks: LiveSyncClientCallbacks): void {
        this.callbacks = callbacks;
    }

    connect(): void {
        if (this.ws && (this.state === 'connecting' || this.state === 'connected')) return;
        this.manuallyClosed = false;
        this.clearReconnectTimer();
        this.openSocket();
    }

    disconnect(): void {
        this.manuallyClosed = true;
        this.clearReconnectTimer();
        this.clearHeartbeat();
        this.peers = [];
        this.writerDeviceId = null;
        this.mdSeedDeviceId = null;
        this.lastRttMs = null;
        if (this.ws) {
            try {
                this.ws.onopen = null;
                this.ws.onmessage = null;
                this.ws.onerror = null;
                this.ws.onclose = null;
                this.ws.close(1000, 'client disconnect');
            } catch {
                // ignore
            }
            this.ws = null;
        }
        this.setState('disconnected');
    }

    /** Instant room switch over the existing persistent WebSocket connection. */
    joinRoom(noteId: string, notePath: string, roleHint?: SyncRoleHint): void {
        const prevNoteId = this.activeNoteId;
        this.activeNoteId = noteId;
        this.activeNotePath = notePath;
        if (roleHint) this.activeRoleHint = roleHint;
        if (prevNoteId && prevNoteId !== noteId) {
            this.peers = [];
            this.writerDeviceId = null;
            this.mdSeedDeviceId = null;
            this.outboundOpQueue.length = 0;
        }
        if (this.state === 'connected' && this.ws && this.ws.readyState === 1) {
            this.safeSend({
                v: LIVE_SYNC_PROTOCOL_VERSION,
                type: 'room:join',
                noteId,
                notePath,
                roleHint: this.activeRoleHint,
            });
        }
    }

    leaveRoom(): void {
        const prev = this.activeNoteId;
        this.activeNoteId = null;
        this.activeNotePath = '';
        this.peers = [];
        this.writerDeviceId = null;
        this.mdSeedDeviceId = null;
        this.outboundOpQueue.length = 0;
        if (prev && this.state === 'connected' && this.ws && this.ws.readyState === 1) {
            this.safeSend({
                v: LIVE_SYNC_PROTOCOL_VERSION,
                type: 'room:leave',
                noteId: prev,
            });
        }
    }

    claimWriter(): void {
        if (!this.activeNoteId || this.state !== 'connected' || !this.ws || this.ws.readyState !== 1) return;
        this.safeSend({
            v: LIVE_SYNC_PROTOCOL_VERSION,
            type: 'room:claim-writer',
            noteId: this.activeNoteId,
        });
    }

    sendStrokeLive(msg: Omit<StrokeLiveMessage, 'v' | 'type' | 'noteId' | 'deviceId' | 'seq'>): void {
        if (!this.activeNoteId || this.state !== 'connected' || !this.ws || this.ws.readyState !== 1) return;
        const full: StrokeLiveMessage = {
            v: LIVE_SYNC_PROTOCOL_VERSION,
            type: 'stroke:live',
            noteId: this.activeNoteId,
            deviceId: this.options.deviceId,
            seq: ++this.seq,
            ...msg,
        };
        this.safeSend(full);
    }

    sendOpBatch(ops: LiveSyncOp[], targetDeviceId?: string): void {
        if (!this.activeNoteId || ops.length === 0) return;
        const msg: OpBatchMessage = {
            v: LIVE_SYNC_PROTOCOL_VERSION,
            type: 'op:batch',
            noteId: this.activeNoteId,
            deviceId: this.options.deviceId,
            seq: ++this.seq,
            ...(targetDeviceId ? { targetDeviceId } : {}),
            ops,
        };
        if (this.state === 'connected' && this.ws && this.ws.readyState === 1) {
            this.safeSend(msg);
            return;
        }
        if (!targetDeviceId) {
            this.outboundOpQueue.push(msg);
            if (this.outboundOpQueue.length > this.maxQueuedBatches) {
                this.outboundOpQueue.shift();
            }
        }
    }

    sendSyncHello(hello: SyncHelloMessage): void {
        if (!this.activeNoteId || this.state !== 'connected' || !this.ws || this.ws.readyState !== 1) return;
        this.safeSend(hello);
    }

    sendSyncAcked(rev: number): void {
        if (!this.activeNoteId || this.state !== 'connected' || !this.ws || this.ws.readyState !== 1) return;
        this.safeSend({
            v: LIVE_SYNC_PROTOCOL_VERSION,
            type: 'sync:acked',
            noteId: this.activeNoteId,
            deviceId: this.options.deviceId,
            rev,
            savedAt: Date.now(),
        });
    }

    sendMdSync(phase: 'request' | 'state', payloadB64: string, targetDeviceId?: string, baseHash?: string): void {
        if (!this.activeNoteId || this.state !== 'connected' || !this.ws || this.ws.readyState !== 1) return;
        this.safeSend({
            v: LIVE_SYNC_PROTOCOL_VERSION,
            type: 'md:sync',
            noteId: this.activeNoteId,
            deviceId: this.options.deviceId,
            ...(targetDeviceId ? { targetDeviceId } : {}),
            phase,
            payloadB64,
            ...(baseHash ? { baseHash } : {}),
        });
    }

    sendMdUpdate(updateB64: string, targetDeviceId?: string): void {
        if (!this.activeNoteId || this.state !== 'connected' || !this.ws || this.ws.readyState !== 1) return;
        this.safeSend({
            v: LIVE_SYNC_PROTOCOL_VERSION,
            type: 'md:update',
            noteId: this.activeNoteId,
            deviceId: this.options.deviceId,
            seq: ++this.seq,
            ...(targetDeviceId ? { targetDeviceId } : {}),
            updateB64,
        });
    }

    private setState(next: LiveSyncConnectionState, detail?: string): void {
        if (this.state === next && !detail) return;
        this.state = next;
        this.callbacks.onStateChange?.(next, detail);
    }

    private openSocket(): void {
        this.setState('connecting');
        let socket: WebSocket;
        try {
            socket = this.options.webSocketFactory
                ? this.options.webSocketFactory(this.options.hubUrl)
                : new WebSocket(this.options.hubUrl);
        } catch (err) {
            this.scheduleReconnect(err instanceof Error ? err.message : 'WebSocket error');
            return;
        }

        this.ws = socket;

        socket.onopen = () => {
            if (this.ws !== socket) return;
            this.safeSend({
                v: LIVE_SYNC_PROTOCOL_VERSION,
                type: 'auth',
                token: this.options.token,
                deviceId: this.options.deviceId,
                deviceName: this.options.deviceName,
                roleHint: this.activeRoleHint,
                ...(this.activeNoteId ? { noteId: this.activeNoteId, notePath: this.activeNotePath } : {}),
            });
        };

        socket.onmessage = (event: MessageEvent) => {
            if (this.ws !== socket) return;
            const raw = typeof event.data === 'string' ? event.data : '';
            const msg = parseLiveSyncMessage(raw);
            if (!msg) return;
            this.handleMessage(msg);
        };

        socket.onerror = () => {
            // `onclose` will fire next and handle reconnection cleanly.
        };

        socket.onclose = (ev: CloseEvent) => {
            if (this.ws !== socket) return;
            this.ws = null;
            this.clearHeartbeat();
            this.peers = [];
            this.writerDeviceId = null;
            this.mdSeedDeviceId = null;
            if (this.manuallyClosed || this.state === 'auth-error') {
                if (this.state !== 'auth-error') this.setState('disconnected');
                return;
            }
            this.scheduleReconnect(ev.reason || `code ${ev.code}`);
        };
    }

    private handleMessage(msg: LiveSyncMessage): void {
        switch (msg.type) {
            case 'auth:ok':
                this.reconnectAttempts = 0;
                this.peers = msg.peers;
                this.writerDeviceId = msg.writerDeviceId ?? null;
                this.mdSeedDeviceId = msg.mdSeedDeviceId ?? msg.writerDeviceId ?? null;
                this.setState('connected');
                this.startHeartbeat();
                // If activeNoteId was set while connecting (not yet joined in auth), join now
                if (this.activeNoteId && msg.noteId !== this.activeNoteId) {
                    this.safeSend({
                        v: LIVE_SYNC_PROTOCOL_VERSION,
                        type: 'room:join',
                        noteId: this.activeNoteId,
                        notePath: this.activeNotePath,
                        roleHint: this.activeRoleHint,
                    });
                } else if (this.activeNoteId && msg.noteId === this.activeNoteId) {
                    this.flushQueuedOps();
                    this.callbacks.onRoomState?.(this.activeNoteId, this.peers, this.writerDeviceId, this.mdSeedDeviceId);
                }
                this.callbacks.onAuthOk?.(msg.peers, msg.sessionId);
                break;

            case 'auth:err':
                this.manuallyClosed = true;
                this.setState('auth-error', msg.reason);
                try {
                    this.ws?.close(4003, msg.reason);
                } catch {
                    // ignore
                }
                break;

            case 'room:state':
                if (msg.noteId !== this.activeNoteId) return;
                this.peers = msg.peers;
                this.writerDeviceId = msg.writerDeviceId;
                this.mdSeedDeviceId = msg.mdSeedDeviceId ?? msg.writerDeviceId;
                this.flushQueuedOps();
                this.callbacks.onRoomState?.(msg.noteId, msg.peers, msg.writerDeviceId, this.mdSeedDeviceId);
                break;

            case 'peer:join':
            case 'peer:leave':
                if (msg.noteId !== this.activeNoteId) return;
                this.peers = msg.peers;
                if (msg.writerDeviceId !== undefined) {
                    this.writerDeviceId = msg.writerDeviceId;
                }
                if (msg.mdSeedDeviceId !== undefined) {
                    this.mdSeedDeviceId = msg.mdSeedDeviceId;
                }
                this.callbacks.onPeersChange?.(
                    msg.peers,
                    msg.type === 'peer:join' ? 'join' : 'leave',
                    msg.peer,
                    this.writerDeviceId,
                    this.mdSeedDeviceId,
                );
                break;

            case 'pong': {
                const rtt = Math.max(0, Date.now() - msg.sentAt);
                this.lastRttMs = rtt;
                this.callbacks.onRttSample?.(rtt);
                break;
            }

            case 'stroke:live':
                if (msg.noteId !== this.activeNoteId) return;
                this.callbacks.onStrokeLive?.(msg);
                break;

            case 'op:batch':
                if (msg.noteId !== this.activeNoteId) return;
                this.callbacks.onOpBatch?.(msg);
                break;

            case 'sync:hello':
                if (msg.noteId !== this.activeNoteId) return;
                this.callbacks.onSyncHello?.(msg);
                break;

            case 'sync:acked':
                if (msg.noteId !== this.activeNoteId) return;
                this.callbacks.onSyncAcked?.(msg);
                break;

            case 'md:sync':
                if (msg.noteId !== this.activeNoteId) return;
                this.callbacks.onMdSync?.(msg);
                break;

            case 'md:update':
                if (msg.noteId !== this.activeNoteId) return;
                this.callbacks.onMdUpdate?.(msg);
                break;
        }
    }

    private flushQueuedOps(): void {
        while (this.outboundOpQueue.length > 0 && this.state === 'connected' && this.ws?.readyState === 1) {
            const batch = this.outboundOpQueue[0];
            if (!batch || batch.noteId !== this.activeNoteId) {
                this.outboundOpQueue.shift();
                continue;
            }
            this.outboundOpQueue.shift();
            this.safeSend(batch);
        }
    }

    private startHeartbeat(): void {
        this.clearHeartbeat();
        const interval = this.options.heartbeatMs ?? 5000;
        const sendPing = () => {
            if (this.state !== 'connected' || !this.ws || this.ws.readyState !== 1) return;
            this.safeSend({
                v: LIVE_SYNC_PROTOCOL_VERSION,
                type: 'ping',
                id: ++this.pingId,
                sentAt: Date.now(),
            });
        };
        sendPing();
        this.heartbeatTimer = setInterval(sendPing, interval);
    }

    private clearHeartbeat(): void {
        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
        }
    }

    private scheduleReconnect(reason?: string): void {
        this.setState('disconnected', reason);
        const base = this.options.reconnectBaseMs ?? 1000;
        const max = this.options.reconnectMaxMs ?? 15000;
        const delay = Math.min(max, base * Math.pow(2, Math.min(this.reconnectAttempts, 5)));
        this.reconnectAttempts += 1;
        this.clearReconnectTimer();
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            if (!this.manuallyClosed) this.openSocket();
        }, delay);
    }

    private clearReconnectTimer(): void {
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
    }

    private safeSend(msg: LiveSyncMessage): void {
        if (!this.ws || this.ws.readyState !== 1) return;
        try {
            this.ws.send(serializeLiveSyncMessage(msg));
        } catch {
            // Socket close handler will manage reconnection
        }
    }
}
