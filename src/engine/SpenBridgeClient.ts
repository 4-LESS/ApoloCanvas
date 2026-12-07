export type SpenBridgeAction = 'hold-erase' | 'toggle-erase' | 'cycle-favorite';

export type SpenBridgeConnectionState = 'connected' | 'waiting_for_shizuku' | 'disconnected';

export interface SpenBridgeStatusMessage {
    type: 'status';
    ready: boolean;
    device?: string;
    reason?: string;
}

export interface SpenBridgeBarrelMessage {
    type: 'barrel';
    pressed: boolean;
    ts?: number;
}

export type SpenBridgeMessage = SpenBridgeStatusMessage | SpenBridgeBarrelMessage;

export interface WebSocketLike {
    readyState: number;
    onopen: ((ev: unknown) => void) | null;
    onmessage: ((ev: { data: unknown }) => void) | null;
    onerror: ((ev: unknown) => void) | null;
    onclose: ((ev: unknown) => void) | null;
    close(code?: number, reason?: string): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface SpenBridgeClientOptions {
    url?: string;
    enabled?: boolean;
    webSocketFactory?: WebSocketFactory;
    onBarrelStateChange?: (pressed: boolean) => void;
    onStatusChange?: (state: SpenBridgeConnectionState, device: string | null) => void;
}

const DEFAULT_BRIDGE_URL = 'ws://127.0.0.1:8765';
const BACKOFF_STEPS_MS = [1000, 2000, 5000, 10000];
const WS_OPEN = 1;

export class SpenBridgeClient {
    private url: string;
    private enabled: boolean;
    private readonly webSocketFactory: WebSocketFactory;
    private onBarrelStateChange?: (pressed: boolean) => void;
    private onStatusChange?: (state: SpenBridgeConnectionState, device: string | null) => void;

    private socket: WebSocketLike | null = null;
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private backoffIndex = 0;
    private destroyed = false;

    private socketOpen = false;
    private bridgeReady = false;
    private devicePath: string | null = null;
    private barrelPressed = false;
    private connectionState: SpenBridgeConnectionState = 'disconnected';

    constructor(options: SpenBridgeClientOptions = {}) {
        this.url = (options.url || DEFAULT_BRIDGE_URL).trim() || DEFAULT_BRIDGE_URL;
        this.enabled = options.enabled ?? false;
        this.onBarrelStateChange = options.onBarrelStateChange;
        this.onStatusChange = options.onStatusChange;
        this.webSocketFactory = options.webSocketFactory ?? ((url: string) => new WebSocket(url) as unknown as WebSocketLike);

        if (this.enabled) {
            this.connect();
        }
    }

    get isHardwareReady(): boolean {
        return this.enabled && this.socketOpen && this.bridgeReady;
    }

    get state(): SpenBridgeConnectionState {
        return this.connectionState;
    }

    get device(): string | null {
        return this.devicePath;
    }

    get isPressed(): boolean {
        return this.barrelPressed;
    }

    setHandlers(handlers: {
        onBarrelStateChange?: (pressed: boolean) => void;
        onStatusChange?: (state: SpenBridgeConnectionState, device: string | null) => void;
    }): void {
        if ('onBarrelStateChange' in handlers) {
            this.onBarrelStateChange = handlers.onBarrelStateChange;
        }
        if ('onStatusChange' in handlers) {
            this.onStatusChange = handlers.onStatusChange;
        }
    }

    configure(enabled: boolean, url?: string): void {
        const nextUrl = (url || this.url || DEFAULT_BRIDGE_URL).trim() || DEFAULT_BRIDGE_URL;
        const urlChanged = nextUrl !== this.url;
        const enabledChanged = enabled !== this.enabled;
        this.url = nextUrl;
        this.enabled = enabled;

        if (!this.enabled) {
            this.disconnect();
            return;
        }

        if (enabledChanged || urlChanged || (!this.socket && !this.reconnectTimer)) {
            this.backoffIndex = 0;
            this.disconnectSocketOnly();
            this.connect();
        }
    }

    destroy(): void {
        this.destroyed = true;
        this.enabled = false;
        this.disconnect();
    }

    private disconnect(): void {
        this.clearReconnectTimer();
        this.disconnectSocketOnly();
        this.resetBarrelIfNeeded();
        this.socketOpen = false;
        this.bridgeReady = false;
        this.devicePath = null;
        this.updateConnectionState('disconnected', null);
    }

    private disconnectSocketOnly(): void {
        if (!this.socket) return;
        const sock = this.socket;
        this.socket = null;
        sock.onopen = null;
        sock.onmessage = null;
        sock.onerror = null;
        sock.onclose = null;
        try {
            sock.close(1000, 'client_disconnect');
        } catch {
            // Silent fail
        }
    }

    private clearReconnectTimer(): void {
        if (this.reconnectTimer !== null) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
    }

    private resetBarrelIfNeeded(): void {
        if (this.barrelPressed) {
            this.barrelPressed = false;
            try {
                this.onBarrelStateChange?.(false);
            } catch {
                // Silent fail
            }
        }
    }

    private updateConnectionState(next: SpenBridgeConnectionState, device: string | null): void {
        const changed = next !== this.connectionState || device !== this.devicePath;
        this.connectionState = next;
        this.devicePath = device;
        if (changed) {
            try {
                this.onStatusChange?.(next, device);
            } catch {
                // Silent fail
            }
        }
    }

    private connect(): void {
        if (this.destroyed || !this.enabled) return;
        this.clearReconnectTimer();

        if (typeof WebSocket === 'undefined' && !this.webSocketFactory) {
            return;
        }

        let sock: WebSocketLike;
        try {
            sock = this.webSocketFactory(this.url);
        } catch {
            this.scheduleReconnect();
            return;
        }

        this.socket = sock;
        this.socketOpen = sock.readyState === WS_OPEN;

        sock.onopen = () => {
            if (this.destroyed || this.socket !== sock) return;
            this.socketOpen = true;
            this.backoffIndex = 0;
            this.updateConnectionState(
                this.bridgeReady ? 'connected' : 'waiting_for_shizuku',
                this.devicePath,
            );
        };

        sock.onmessage = (ev: { data: unknown }) => {
            if (this.destroyed || this.socket !== sock) return;
            if (typeof ev.data !== 'string') return;
            let msg: SpenBridgeMessage;
            try {
                msg = JSON.parse(ev.data) as SpenBridgeMessage;
            } catch {
                return;
            }
            if (!msg || typeof msg !== 'object') return;

            if (msg.type === 'status') {
                const ready = Boolean(msg.ready);
                const dev = typeof msg.device === 'string' ? msg.device : null;
                this.bridgeReady = ready;
                if (!ready) {
                    this.resetBarrelIfNeeded();
                    this.updateConnectionState('waiting_for_shizuku', null);
                } else {
                    this.updateConnectionState('connected', dev);
                }
            } else if (msg.type === 'barrel') {
                if (!this.isHardwareReady) return;
                const nextPressed = Boolean(msg.pressed);
                if (nextPressed !== this.barrelPressed) {
                    this.barrelPressed = nextPressed;
                    try {
                        this.onBarrelStateChange?.(nextPressed);
                    } catch {
                        // Silent fail
                    }
                }
            }
        };

        sock.onerror = () => {
            // Silent: onclose handles cleanup and reconnect scheduling
        };

        sock.onclose = () => {
            if (this.socket !== sock) return;
            this.socket = null;
            this.socketOpen = false;
            this.bridgeReady = false;
            this.resetBarrelIfNeeded();
            this.updateConnectionState('disconnected', null);
            if (!this.destroyed && this.enabled) {
                this.scheduleReconnect();
            }
        };
    }

    private scheduleReconnect(): void {
        if (this.destroyed || !this.enabled || this.reconnectTimer !== null) return;
        const delay = BACKOFF_STEPS_MS[Math.min(this.backoffIndex, BACKOFF_STEPS_MS.length - 1)];
        this.backoffIndex = Math.min(this.backoffIndex + 1, BACKOFF_STEPS_MS.length - 1);
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.connect();
        }, delay);
    }
}
