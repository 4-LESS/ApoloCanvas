import type { App, EventRef, MarkdownView, TFile } from 'obsidian';
import {
    APOLO_LIVE_SYNC_READY_EVENT,
    APOLO_LIVE_SYNC_UNLOAD_EVENT,
    getInstalledLiveSyncApi,
    type ApoloLiveSyncApi,
    type LiveSyncExtensionContext,
} from './ApoloLiveSyncApi.ts';
import { LiveSyncSession, type LiveSyncSessionBridge } from './LiveSyncSession.ts';

const CHANNEL_ID = 'apolo-canvas';

interface NoteSessionOwner {
    attachLiveSync(session: LiveSyncSession | null): void;
    createLiveSyncBridge(onRoleChanged?: (isWriter: boolean) => void): LiveSyncSessionBridge;
}

interface LiveSyncHost {
    app(): App;
    controller(): NoteSessionOwner | null;
    mountedMode(): string;
    mountedFilePath(): string;
}

/**
 * Lightweight bridge between ApoloCanvas and the standalone `apolo-live-sync` plugin.
 * If `apolo-live-sync` is not installed or disabled, ApoloCanvas runs 100% offline with zero overhead.
 */
export class LiveSyncCoordinator {
    private readonly host: LiveSyncHost;
    private api: ApoloLiveSyncApi | null = null;
    private unregisterExtension: (() => void) | null = null;
    private readyRef: EventRef | null = null;
    private unloadRef: EventRef | null = null;
    private owner: NoteSessionOwner | null = null;
    liveSyncSession: LiveSyncSession | null = null;

    constructor(host: LiveSyncHost) {
        this.host = host;
    }

    get isExtensionAttached(): boolean {
        return this.api !== null;
    }

    get isConnected(): boolean {
        return this.api?.getContext(CHANNEL_ID).isConnected ?? false;
    }

    start(): void {
        const ws = this.host.app().workspace as unknown as {
            on(name: string, cb: (...args: unknown[]) => void): EventRef;
            offref(ref: EventRef): void;
        };

        this.readyRef = ws.on(APOLO_LIVE_SYNC_READY_EVENT, (apiArg: unknown) => {
            const candidate = apiArg as ApoloLiveSyncApi | undefined;
            if (candidate && candidate.version === 1 && typeof candidate.registerExtension === 'function') {
                this.attachApi(candidate);
            }
        });

        this.unloadRef = ws.on(APOLO_LIVE_SYNC_UNLOAD_EVENT, () => {
            this.detachApi();
        });

        const existing = getInstalledLiveSyncApi(this.host.app());
        if (existing) {
            this.attachApi(existing);
        }
    }

    destroy(): void {
        const ws = this.host.app().workspace as unknown as { offref(ref: EventRef): void };
        if (this.readyRef) {
            ws.offref(this.readyRef);
            this.readyRef = null;
        }
        if (this.unloadRef) {
            ws.offref(this.unloadRef);
            this.unloadRef = null;
        }
        this.detachApi();
    }

    private attachApi(api: ApoloLiveSyncApi): void {
        if (this.api === api) return;
        this.detachApi();
        this.api = api;
        this.unregisterExtension = api.registerExtension({
            channel: CHANNEL_ID,
            onConnectionStateChange: (state, ctx) => {
                if (state !== 'connected') this.detachActiveNoteLiveSync();
                else this.currentSession(ctx)?.handleConnectionStateChange(state, ctx);
            },
            onRoomState: (noteId, notePath, ctx) => {
                if (!this.matchesRoom(ctx) || ctx.currentNoteId !== noteId || ctx.currentNotePath !== notePath) return;
                this.attachSessionForRoom(noteId, notePath, ctx);
                this.liveSyncSession?.handleRoomState(ctx);
            },
            onPeersChange: (event, peer, ctx) => {
                this.currentSession(ctx)?.handlePeersChange(event, peer, ctx);
            },
            onRoleChange: (isWriter, _suppress, ctx) => {
                this.currentSession(ctx)?.handleRoleChange(isWriter, ctx);
            },
            onMessage: (_fromDeviceId, payload, ctx) => {
                this.currentSession(ctx)?.handleIncomingMessage(payload, ctx);
            },
            onRoomLeave: () => {
                this.detachActiveNoteLiveSync();
            },
        });
    }

    private detachApi(): void {
        this.detachActiveNoteLiveSync();
        this.unregisterExtension?.();
        this.unregisterExtension = null;
        this.api = null;
    }

    private matchesRoom(ctx: LiveSyncExtensionContext): boolean {
        return !!this.api && !!ctx.currentNoteId && ctx.isConnected &&
            this.host.mountedMode() === 'source' && this.host.mountedFilePath() === ctx.currentNotePath;
    }

    private currentSession(ctx: LiveSyncExtensionContext): LiveSyncSession | null {
        const session = this.liveSyncSession;
        return this.matchesRoom(ctx) && this.owner === this.host.controller() &&
            session?.noteId === ctx.currentNoteId && session?.notePath === ctx.currentNotePath ? session : null;
    }

    async bindActiveNoteToLiveSync(_view: MarkdownView, file: TFile): Promise<void> {
        const ctx = this.api?.getContext(CHANNEL_ID);
        if (!ctx?.currentNoteId || !this.matchesRoom(ctx) || file.path !== ctx.currentNotePath) {
            this.detachActiveNoteLiveSync();
            return;
        }
        if (this.currentSession(ctx)) return;
        this.attachSessionForRoom(ctx.currentNoteId, file.path, ctx);
        this.liveSyncSession?.handleRoomState(ctx);
    }

    private attachSessionForRoom(noteId: string, notePath: string, ctx: LiveSyncExtensionContext): void {
        const controller = this.host.controller();
        if (!controller || this.host.mountedMode() !== 'source' || this.host.mountedFilePath() !== notePath) {
            return;
        }
        if (this.liveSyncSession && this.liveSyncSession.noteId === noteId && this.liveSyncSession.notePath === notePath && this.owner === controller) {
            this.liveSyncSession.updateContext(ctx);
            return;
        }
        this.detachActiveNoteLiveSync();
        const session = new LiveSyncSession({
            noteId,
            notePath,
            context: ctx,
            bridge: controller.createLiveSyncBridge(),
        });
        this.owner = controller;
        this.liveSyncSession = session;
        controller.attachLiveSync(session);
    }

    detachActiveNoteLiveSync(): void {
        const current = this.liveSyncSession;
        this.liveSyncSession = null;
        if (current) {
            current.stop();
            this.owner?.attachLiveSync(null);
            this.owner = null;
        }
    }
}
