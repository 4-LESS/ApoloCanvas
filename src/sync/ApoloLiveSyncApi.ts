import type { App, TFile } from 'obsidian';
import type { PeerInfo } from './LiveSyncProtocol.ts';

export type LiveSyncConnectionState = 'disconnected' | 'connecting' | 'connected' | 'auth-error';

export interface LiveSyncExtensionContext {
    readonly deviceId: string;
    readonly deviceName: string;
    readonly state: LiveSyncConnectionState;
    readonly isConnected: boolean;
    readonly isHostingHub: boolean;
    readonly isWriter: boolean;
    readonly shouldSuppressVaultWrites: boolean;
    readonly currentNoteId: string | null;
    readonly currentNotePath: string;
    readonly peers: readonly PeerInfo[];
    readonly writerDeviceId: string | null;
    readonly rttMs: number | null;
    send(payload: unknown, targetDeviceId?: string, queueIfOffline?: boolean): void;
    claimWriter(): void;
}

export interface LiveSyncExtension {
    readonly channel: string;
    resolveNoteId?(file: TFile): Promise<string | null>;
    onConnectionStateChange?(state: LiveSyncConnectionState, ctx: LiveSyncExtensionContext): void;
    onRoomState?(noteId: string, notePath: string, ctx: LiveSyncExtensionContext): void;
    onPeersChange?(event: 'join' | 'leave', peer: PeerInfo, ctx: LiveSyncExtensionContext): void;
    onRoleChange?(isWriter: boolean, shouldSuppressVaultWrites: boolean, ctx: LiveSyncExtensionContext): void;
    onMessage?(fromDeviceId: string, payload: unknown, ctx: LiveSyncExtensionContext): void;
    onRoomLeave?(ctx: LiveSyncExtensionContext): void;
}

export interface ApoloLiveSyncApi {
    readonly version: 1;
    registerExtension(ext: LiveSyncExtension): () => void;
    getContext(channel?: string): LiveSyncExtensionContext;
    triggerRediscover(): Promise<void>;
}

export const APOLO_LIVE_SYNC_PLUGIN_ID = 'apolo-live-sync';
export const APOLO_LIVE_SYNC_READY_EVENT = 'apolo-live-sync:ready';
export const APOLO_LIVE_SYNC_UNLOAD_EVENT = 'apolo-live-sync:unload';

export function getInstalledLiveSyncApi(app: App): ApoloLiveSyncApi | null {
    const plugins = (app as unknown as { plugins?: { plugins?: Record<string, { api?: ApoloLiveSyncApi }> } }).plugins?.plugins;
    const api = plugins?.[APOLO_LIVE_SYNC_PLUGIN_ID]?.api;
    if (api && api.version === 1 && typeof api.registerExtension === 'function') {
        return api;
    }
    return null;
}
