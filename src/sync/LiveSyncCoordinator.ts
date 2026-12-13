import { type App, MarkdownView, Notice, type TFile } from 'obsidian';
import { getV2ManifestPath, parseApoloManifestV2 } from '../io/ApnoteBundle.ts';
import { EditorView } from '@codemirror/view';
import { buildPairingUri, isValidHubUrl, loadLocalLiveSyncConfig, roleHintFromConfig } from './LiveSyncConfig.ts';
import { LiveSyncClient } from './LiveSyncClient.ts';
import { LiveSyncSession, type LiveSyncSessionBridge, type LiveSyncSessionStatus } from './LiveSyncSession.ts';
import { createCm6MarkdownAdapter } from './MarkdownLiveSync.ts';
import { NoteBinding } from './NoteBinding.ts';

interface NoteSessionOwner {
    attachLiveSync(session: LiveSyncSession | null): void;
    createLiveSyncBridge(onRoleChanged: (isWriter: boolean) => void): LiveSyncSessionBridge;
}

interface LiveSyncHost {
    app(): App;
    controller(): NoteSessionOwner | null;
    mountedMode(): string;
    mountedFilePath(): string;
    addStatusBarItem(): HTMLElement;
}

export class LiveSyncCoordinator {
    private readonly host: LiveSyncHost;
    private readonly pending = new NoteBinding();
    private owner: NoteSessionOwner | null = null;
    private liveSyncStatusBarItem: HTMLElement | null = null;
    liveSyncClient: LiveSyncClient | null = null;
    liveSyncSession: LiveSyncSession | null = null;
    liveSyncViewCm: EditorView | null = null;
    private suppressedMarkdownSave: { view: MarkdownView; original: () => void } | null = null;

    constructor(host: LiveSyncHost) {
        this.host = host;
    }

    connectGlobalLiveSync(silent = false): void {
        const cfg = loadLocalLiveSyncConfig();
        if (!isValidHubUrl(cfg.hubUrl)) {
            if (!silent) new Notice('Live Sync: configura una URL ws:// o wss:// válida en Ajustes → Apolo Canvas → Live Sync.');
            return;
        }
        if (!cfg.token) {
            if (!silent) new Notice('Live Sync: configura el token del Hub en Ajustes → Apolo Canvas → Live Sync.');
            return;
        }

        if (this.liveSyncClient) {
            this.liveSyncClient.disconnect();
            this.liveSyncClient = null;
        }
        this.detachActiveNoteLiveSync();

        const client = new LiveSyncClient(
            {
                hubUrl: cfg.hubUrl,
                token: cfg.token,
                deviceId: cfg.deviceId,
                deviceName: cfg.deviceName,
                roleHint: roleHintFromConfig(cfg),
            },
            {
                onStateChange: (state, detail) => {
                    if (client !== this.liveSyncClient) return;
                    this.updateLiveSyncGlobalBar(state, client.rttMs, detail);
                    if (state === 'auth-error') {
                        new Notice(`Live Sync rechazado: ${detail || 'token inválido'}`, 6000);
                    }
                },
                onRttSample: (rtt) => {
                    if (client === this.liveSyncClient && !this.liveSyncSession) {
                        this.updateLiveSyncGlobalBar(client.connectionState, rtt);
                    }
                },
            },
        );

        this.liveSyncClient = client;
        client.connect();
        if (!silent) {
            new Notice('Live Sync global activado. Cada nota que abras se sincronizará automáticamente.');
        }

        const view = this.host.app().workspace.getActiveViewOfType(MarkdownView);
        const file = view?.file ?? this.host.app().workspace.getActiveFile();
        if (view && file && this.host.controller() && this.host.mountedMode() === 'source' && file.path === this.host.mountedFilePath()) {
            void this.bindActiveNoteToLiveSync(view, file);
        }
    }

    disconnectGlobalLiveSync(silent = false): void {
        this.detachActiveNoteLiveSync();
        const client = this.liveSyncClient;
        this.liveSyncClient = null;
        if (client) {
            client.disconnect();
            this.updateLiveSyncStatusBar(null);
            if (!silent) new Notice('Live Sync global desconectado.');
        } else if (!silent) {
            new Notice('Live Sync no estaba conectado.');
        }
    }

    detachActiveNoteLiveSync(): void {
        this.pending.cancel();
        this.restoreSuppressedMarkdownSave();
        this.liveSyncViewCm = null;
        const current = this.liveSyncSession;
        this.liveSyncSession = null;
        if (current) {
            current.stop();
            this.owner?.attachLiveSync(null);
            this.owner = null;
        }
        if (this.liveSyncClient) {
            this.updateLiveSyncGlobalBar(this.liveSyncClient.connectionState, this.liveSyncClient.rttMs);
        } else {
            this.updateLiveSyncStatusBar(null);
        }
    }

    private async resolveRoomNoteId(file: TFile): Promise<string> {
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
        // Fallback deterministic room key by normalized vault path so new notes work seamlessly too
        return 'path:' + file.path.replace(/\\/g, '/').toLowerCase();
    }

    async bindActiveNoteToLiveSync(view: MarkdownView, file: TFile): Promise<void> {
        const client = this.liveSyncClient;
        const controller = this.host.controller();
        if (!client || !controller || this.host.mountedMode() !== 'source' || file.path !== this.host.mountedFilePath()) {
            return;
        }
        const cfg = loadLocalLiveSyncConfig();
        const path = file.path;
        const request = this.pending.begin();
        const noteId = await this.resolveRoomNoteId(file);
        if (!this.pending.isCurrent(request) || !noteId || file.path !== path || this.host.mountedMode() !== 'source') return;
        if (this.liveSyncClient !== client || this.host.controller() !== controller || this.host.mountedFilePath() !== file.path) {
            return;
        }

        this.detachActiveNoteLiveSync();
        const cmView = ((view.editor as any)?.cm as EditorView | undefined) ?? null;
        const mdAdapter = (cfg.syncMarkdown && cmView) ? createCm6MarkdownAdapter(cmView) : null;
        this.liveSyncViewCm = mdAdapter ? cmView : null;

        let lastAnnouncedState = '';
        const session = new LiveSyncSession({
            client,
            deviceId: cfg.deviceId,
            deviceName: cfg.deviceName,
            roleHint: roleHintFromConfig(cfg),
            noteId,
            notePath: file.path,
            markdownAdapter: mdAdapter,
            syncMarkdown: cfg.syncMarkdown,
            bridge: controller.createLiveSyncBridge((isWriter) => {
                if (this.liveSyncSession !== session) return;
                if (session.shouldSuppressVaultWrites) {
                    this.suppressMarkdownSaveForView(view);
                } else {
                    this.restoreSuppressedMarkdownSave();
                }
                if (isWriter && session.isConnected) {
                    this.updateLiveSyncStatusBar(session.getStatus());
                }
            }),
            onStatusChange: (status) => {
                if (this.liveSyncSession !== session) return;
                this.updateLiveSyncStatusBar(status);
                if (status.state === 'auth-error' && lastAnnouncedState !== 'auth-error') {
                    lastAnnouncedState = 'auth-error';
                    new Notice(`Live Sync rechazado: ${status.detail || 'token inválido'}`, 6000);
                } else {
                    lastAnnouncedState = status.state;
                }
            },
        });

        this.owner = controller;
        this.liveSyncSession = session;
        controller.attachLiveSync(session);
        try {
            session.start();
        } catch (error) {
            this.detachActiveNoteLiveSync();
            console.error('[ApoloCanvas] Cannot start note session', error);
        }
    }

    private suppressMarkdownSaveForView(view: MarkdownView): void {
        if (this.suppressedMarkdownSave?.view === view) return;
        this.restoreSuppressedMarkdownSave();
        const orig = (view as any).requestSave;
        if (typeof orig !== 'function') return;
        const bound = orig.bind(view);
        this.suppressedMarkdownSave = { view, original: orig };
        (view as any).requestSave = () => {
            if (!this.liveSyncSession?.shouldSuppressVaultWrites) {
                bound();
            }
        };
    }

    private restoreSuppressedMarkdownSave(): void {
        if (!this.suppressedMarkdownSave) return;
        const { view, original } = this.suppressedMarkdownSave;
        this.suppressedMarkdownSave = null;
        try {
            (view as any).requestSave = original;
        } catch {
            // ignore if view already unloaded
        }
    }

    async copyLiveSyncPairingLink(): Promise<void> {
        const cfg = loadLocalLiveSyncConfig();
        if (!isValidHubUrl(cfg.hubUrl) || !cfg.token) {
            new Notice('Live Sync: primero configura la URL y el token en Ajustes → Apolo Canvas.');
            return;
        }
        const uri = buildPairingUri(cfg.hubUrl, cfg.token);
        try {
            await navigator.clipboard.writeText(uri);
            new Notice('Enlace de emparejamiento copiado. Ábrelo o pégalo en tu tablet/celular.');
        } catch {
            new Notice(`Enlace: ${uri}`, 10000);
        }
    }

    showLiveSyncStatusNotice(): void {
        if (!this.liveSyncClient) {
            new Notice('Live Sync: desconectado.');
            return;
        }
        if (!this.liveSyncSession) {
            const rtt = this.liveSyncClient.rttMs !== null ? `${this.liveSyncClient.rttMs} ms` : 'midiendo...';
            new Notice(`Live Sync global (${this.liveSyncClient.connectionState}) · Sin nota editable activa · RTT: ${rtt}`, 5000);
            return;
        }
        const s = this.liveSyncSession.getStatus();
        const names = s.peers.map(p => p.deviceName).join(', ') || 'ninguno';
        const rtt = s.rttMs !== null ? `${s.rttMs} ms` : 'midiendo...';
        const role = s.isWriter ? 'Escritor (guarda al vault)' : 'Colaborador (sin conflictos Syncthing)';
        const md = s.markdownSynced
            ? `Markdown en vivo: OK (tx:${s.mdTx} / rx:${s.mdRx})`
            : 'Markdown en vivo: esperando';
        new Notice(
            `Live Sync (${s.state})\nRol: ${role}\n${md}\nDispositivos (${s.peers.length}): ${names}\nRTT: ${rtt}`,
            7000,
        );
    }

    private updateLiveSyncGlobalBar(state: string, rttMs: number | null, _detail?: string): void {
        if (!this.liveSyncStatusBarItem) {
            this.liveSyncStatusBarItem = this.host.addStatusBarItem();
            this.liveSyncStatusBarItem.addClass('apolo-live-sync-status');
        }
        if (state === 'disconnected') {
            this.liveSyncStatusBarItem.setText('Live Sync · reconectando...');
        } else if (state === 'connecting') {
            this.liveSyncStatusBarItem.setText('Live Sync · conectando...');
        } else if (state === 'auth-error') {
            this.liveSyncStatusBarItem.setText('Live Sync · error auth');
        } else {
            const rtt = rttMs !== null ? ` · ${rttMs}ms` : '';
            this.liveSyncStatusBarItem.setText(`Live Sync · listo${rtt}`);
        }
    }

    private updateLiveSyncStatusBar(status: LiveSyncSessionStatus | null): void {
        if (!status || status.state === 'disconnected') {
            if (this.liveSyncStatusBarItem) {
                this.liveSyncStatusBarItem.setText(this.liveSyncClient ? 'Live Sync · reconectando...' : '');
            }
            return;
        }
        if (!this.liveSyncStatusBarItem) {
            this.liveSyncStatusBarItem = this.host.addStatusBarItem();
            this.liveSyncStatusBarItem.addClass('apolo-live-sync-status');
        }
        if (status.state === 'connecting') {
            this.liveSyncStatusBarItem.setText('Live Sync · conectando...');
        } else if (status.state === 'auth-error') {
            this.liveSyncStatusBarItem.setText('Live Sync · error auth');
        } else {
            const roleTag = status.isWriter ? 'W' : 'C';
            const rtt = status.rttMs !== null ? ` · ${status.rttMs}ms` : '';
            this.liveSyncStatusBarItem.setText(`Live Sync [${roleTag}] · ${status.peers.length}p${rtt}`);
        }
    }
}
