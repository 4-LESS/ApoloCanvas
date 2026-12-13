import type { App, EventRef, MarkdownView, TFile } from 'obsidian';
import { getV2ManifestPath, parseApoloManifestV2 } from '../io/ApnoteBundle.ts';
import {
    APOLO_LIVE_SYNC_READY_EVENT,
    APOLO_LIVE_SYNC_UNLOAD_EVENT,
    getInstalledLiveSyncApi,
    type ApoloLiveSyncApi,
    type LiveSyncExtensionContext,
} from './ApoloLiveSyncApi.ts';
import { LiveSyncSession, type LiveSyncSessionBridge } from './LiveSyncSession.ts';
import { NoteBinding } from './NoteBinding.ts';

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
    private readonly pending = new NoteBinding();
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
            resolveNoteId: (file) => this.resolveRoomNoteId(file),
            onConnectionStateChange: (state, ctx) => {
                this.liveSyncSession?.handleConnectionStateChange(state, ctx);
            },
            onRoomState: (noteId, notePath, ctx) => {
                if (this.liveSyncSession && this.liveSyncSession.noteId === noteId) {
                    this.liveSyncSession.handleRoomState(ctx);
                } else if (this.host.mountedMode() === 'source' && this.host.mountedFilePath() === notePath) {
                    this.attachSessionForRoom(noteId, notePath, ctx);
                    this.liveSyncSession?.handleRoomState(ctx);
                }
            },
            onPeersChange: (event, peer, ctx) => {
                this.liveSyncSession?.handlePeersChange(event, peer, ctx);
            },
            onRoleChange: (isWriter, _suppress, ctx) => {
                this.liveSyncSession?.handleRoleChange(isWriter, ctx);
            },
            onMessage: (_fromDeviceId, payload, ctx) => {
                this.liveSyncSession?.handleIncomingMessage(payload, ctx);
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

    async resolveRoomNoteId(file: TFile): Promise<string | null> {
        const manifestPath = getV2ManifestPath(file.path);
        try {
            if (await this.host.app().vault.adapter.exists(manifestPath)) {
                const raw = await this.host.app().vault.adapter.read(manifestPath);
                const parsed = parseApoloManifestV2(raw);
                if (parsed?.noteId) return parsed.noteId;
            }
        } catch (err) {
            console.warn('[ApoloCanvas] Live Sync could not read V2 manifest:', err);
        }
        return null;
    }

    async bindActiveNoteToLiveSync(_view: MarkdownView, file: TFile): Promise<void> {
        if (!this.api) return;
        const controller = this.host.controller();
        if (!controller || this.host.mountedMode() !== 'source' || file.path !== this.host.mountedFilePath()) {
            return;
        }
        const ctx = this.api.getContext(CHANNEL_ID);
        if (!ctx.currentNoteId || ctx.currentNotePath !== file.path) {
            const req = this.pending.begin();
            const resolved = (await this.resolveRoomNoteId(file)) ?? ('path:' + file.path.replace(/\\/g, '/').toLowerCase());
            if (!this.pending.isCurrent(req) || !this.api) return;
            const latestCtx = this.api.getContext(CHANNEL_ID);
            if (this.host.controller() !== controller || this.host.mountedFilePath() !== file.path) return;
            this.attachSessionForRoom(latestCtx.currentNoteId ?? resolved, file.path, latestCtx);
            return;
        }
        this.attachSessionForRoom(ctx.currentNoteId, file.path, ctx);
    }

    private attachSessionForRoom(noteId: string, notePath: string, ctx: LiveSyncExtensionContext): void {
        const controller = this.host.controller();
        if (!controller || this.host.mountedMode() !== 'source' || this.host.mountedFilePath() !== notePath) {
            return;
        }
        if (this.liveSyncSession && this.liveSyncSession.noteId === noteId && this.owner === controller) {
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
        this.pending.cancel();
        const current = this.liveSyncSession;
        this.liveSyncSession = null;
        if (current) {
            current.stop();
            this.owner?.attachLiveSync(null);
            this.owner = null;
        }
    }
}
