import {
    LIVE_SYNC_PROTOCOL_VERSION,
    parseLiveSyncMessage,
    serializeLiveSyncMessage,
    type LiveSyncMessage,
    type LiveSyncOp,
    type OpBatchMessage,
    type PeerInfo,
    type StrokeLiveMessage,
    type SyncHelloMessage,
} from './LiveSyncProtocol.ts';

export type LiveSyncConnectionState = 'disconnected' | 'connecting' | 'connected' | 'auth-error';

export interface LiveSyncClientCallbacks {
    onStateChange?: (state: LiveSyncConnectionState, detail?: string) => void;
    onAuthOk?: (peers: PeerInfo[], sessionId: string) => void;
    onPeersChange?: (peers: PeerInfo[], event: 'join' | 'leave', peer: PeerInfo) => void;
    onStrokeLive?: (msg: StrokeLiveMessage) => void;
    onOpBatch?: (msg: OpBatchMessage) => void;
    onSyncHello?: (msg: SyncHelloMessage) => void;
    onRttSample?: (rttMs: number) => void;
}

export interface LiveSyncClientOptions {
    hubUrl: string;
    token: string;
    deviceId: string;
    deviceName: string;
    noteId: string;
    notePath: string;
    heartbeatMs?: number;
    reconnectBaseMs?: number;
    reconnectMaxMs?: number;
    webSocketFactory?: (url: string) => WebSocket;
}

/**
 * WebSocket transport client for the Tailscale Live Sync Hub.
 * Handles authentication, heartbeat/RTT measurement, exponential backoff reconnection,
 * and buffering of outbound confirmed ops while reconnecting.
 */
export class LiveSyncClient {
    private readonly options: LiveSyncClientOptions;
    private readonly callbacks: LiveSyncClientCallbacks;
    private ws: WebSocket | null = null;
    private state: LiveSyncConnectionState = 'disconnected';
    private manuallyClosed = false;
    private reconnectAttempts = 0;
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    private pingId = 0;
    private seq = 0;
    private lastRttMs: number | null = null;
    private peers: PeerInfo[] = [];
    private readonly outboundOpQueue: OpBatchMessage[] = [];
    private readonly maxQueuedBatches = 256;

    constructor(options: LiveSyncClientOptions, callbacks: LiveSyncClientCallbacks = {}) {
        this.options = options;
        this.callbacks = callbacks;
    }

    get connectionState(): LiveSyncConnectionState {
        return this.state;
    }

    get currentPeers(): readonly PeerInfo[] {
        return this.peers;
    }

    get rttMs(): number | null {
        return this.lastRttMs;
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

    sendStrokeLive(msg: Omit<StrokeLiveMessage, 'v' | 'type' | 'noteId' | 'deviceId' | 'seq'>): void {
        if (this.state !== 'connected' || !this.ws || this.ws.readyState !== 1) return;
        const full: StrokeLiveMessage = {
            v: LIVE_SYNC_PROTOCOL_VERSION,
            type: 'stroke:live',
            noteId: this.options.noteId,
            deviceId: this.options.deviceId,
            seq: ++this.seq,
            ...msg,
        };
        this.safeSend(full);
    }

    sendOpBatch(ops: LiveSyncOp[], targetDeviceId?: string): void {
        if (ops.length === 0) return;
        const msg: OpBatchMessage = {
            v: LIVE_SYNC_PROTOCOL_VERSION,
            type: 'op:batch',
            noteId: this.options.noteId,
            deviceId: this.options.deviceId,
            seq: ++this.seq,
            ...(targetDeviceId ? { targetDeviceId } : {}),
            ops,
        };
        if (this.state === 'connected' && this.ws && this.ws.readyState === 1) {
            this.safeSend(msg);
            return;
        }
        // Buffer broadcast ops while reconnecting so no local edit is lost
        if (!targetDeviceId) {
            this.outboundOpQueue.push(msg);
            if (this.outboundOpQueue.length > this.maxQueuedBatches) {
                this.outboundOpQueue.shift();
            }
        }
    }

    sendSyncHello(hello: SyncHelloMessage): void {
        if (this.state !== 'connected' || !this.ws || this.ws.readyState !== 1) return;
        this.safeSend(hello);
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
                noteId: this.options.noteId,
                notePath: this.options.notePath,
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
                this.setState('connected');
                this.startHeartbeat();
                this.flushQueuedOps();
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

            case 'peer:join':
                this.peers = msg.peers;
                this.callbacks.onPeersChange?.(msg.peers, 'join', msg.peer);
                break;

            case 'peer:leave':
                this.peers = msg.peers;
                this.callbacks.onPeersChange?.(msg.peers, 'leave', msg.peer);
                break;

            case 'pong': {
                const rtt = Math.max(0, Date.now() - msg.sentAt);
                this.lastRttMs = rtt;
                this.callbacks.onRttSample?.(rtt);
                break;
            }

            case 'stroke:live':
                this.callbacks.onStrokeLive?.(msg);
                break;

            case 'op:batch':
                this.callbacks.onOpBatch?.(msg);
                break;

            case 'sync:hello':
                this.callbacks.onSyncHello?.(msg);
                break;
        }
    }

    private flushQueuedOps(): void {
        while (this.outboundOpQueue.length > 0 && this.state === 'connected' && this.ws?.readyState === 1) {
            const batch = this.outboundOpQueue.shift();
            if (batch) this.safeSend(batch);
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
