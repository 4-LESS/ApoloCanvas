import type { FavoriteOperations } from './FavoriteOperations.ts';
import { BUILD, buildLabel } from '../diagnostics/BuildInfo.ts';
import { createTabletScenes } from '../diagnostics/TabletScenes.ts';
import { DiagnosticsModal } from '../ui/DiagnosticsModal.ts';
import { MarkdownView, Notice, Plugin } from 'obsidian';
import { LiveSyncClient } from '../sync/LiveSyncClient.ts';
import { LiveSyncSession } from '../sync/LiveSyncSession.ts';
import { openLocalGraph } from '../ui/LinkSuggestModal.ts';
import type { ApoloCanvasSettings } from '../main.ts';
import { runLegacyBundleMigration, runOrphanAssetCleanup, type MigrationHost } from './PluginMigrations.ts';

interface CommandHost extends MigrationHost {
    readonly controller: (NonNullable<MigrationHost['controller']> & {
        readonly boxes: { insertCanvas(): Promise<string> };
        readonly tools: {
            setPenEnabled(enabled: boolean): void;
            selectTool(tool: 'eraser' | 'lasso' | 'highlighter'): void;
        };
        readonly isBoxFocused: boolean;
        diagnosticReport(): object | undefined;
        setSpenDebugHud(enabled: boolean): void;
        undo(): void;
        redo(): void;
    }) | null;
    readonly apnoteWorkspace: (NonNullable<MigrationHost['apnoteWorkspace']> & {
        exportNoteAsPortablePackage(): Promise<void>;
    }) | null;
    addCommand: Plugin['addCommand'];
    manifest: Plugin['manifest'];
    readonly settings: ApoloCanvasSettings;
    readonly mountedFilePath: string;
    readonly liveSyncClient: LiveSyncClient | null;
    readonly liveSyncSession: LiveSyncSession | null;
    favorites: FavoriteOperations;
    setPenInput(value: boolean): void;
    setMouseDrawing(value: boolean): void;
    saveSettings(): Promise<void>;
    saveNow(path?: string): Promise<void>;
    reviewLocalInk(): Promise<void>;
    disconnectGlobalLiveSync(silent: boolean): void;
    connectGlobalLiveSync(silent: boolean): void;
    copyLiveSyncPairingLink(): Promise<void>;
    showLiveSyncStatusNotice(): void;
}

export function registerPluginCommands(host: CommandHost): void {
    let creatingScenes = false;
    host.addCommand({
        id: 'apolo-insert-canvas',
        name: 'Insertar canvas',
        callback: () => {
            host.controller?.boxes.insertCanvas();
        },
    });

    host.addCommand({
        id: 'apolo-toggle-pen',
        name: 'Alternar modo lápiz / modo teclado',
        hotkeys: [
            { modifiers: ['Alt'], key: 'P' },
            { modifiers: ['Mod', 'Shift'], key: 'P' },
        ],
        callback: () => {
            host.setPenInput(!host.settings.penInputEnabled);
        },
    });

    host.addCommand({
        id: 'apolo-focus-editor',
        name: 'Enfocar editor de texto',
        callback: () => {
            if (host.controller?.isBoxFocused) return;
            host.controller?.tools.setPenEnabled(false);
            const view = host.app.workspace.getActiveViewOfType(MarkdownView);
            view?.editor?.focus();
        },
    });

    host.addCommand({
        id: 'apolo-toggle-mouse-drawing',
        name: 'Alternar dibujo con ratón',
        callback: () => {
            host.setMouseDrawing(!host.settings.enableMouseDrawing);
            void host.saveSettings();
        },
    });

    host.addCommand({
        id: 'apolo-save-now',
        name: 'Guardar tinta ahora',
        callback: () => { void host.saveNow(host.mountedFilePath || undefined); },
    });

    host.addCommand({
        id: 'apolo-review-recovery',
        name: 'Revisar tinta recuperable',
        callback: () => { void host.reviewLocalInk(); },
    });

    host.addCommand({
        id: 'apolo-retry-pending',
        name: 'Reintentar guardados pendientes',
        callback: () => { void host.saveNow(); },
    });

    host.addCommand({
        id: 'apolo-export-portable-apnote',
        name: 'Export note as portable .apnote package',
        callback: () => {
            void host.apnoteWorkspace?.exportNoteAsPortablePackage();
        },
    });

    host.addCommand({
        id: 'apolo-migrate-legacy-bundles-v2',
        name: 'Migrar bundles antiguos (.apnote) a estructura v2',
        callback: () => {
            void runLegacyBundleMigration(host);
        },
    });

    host.addCommand({
        id: 'apolo-clean-orphan-assets',
        name: 'Limpiar assets huérfanos',
        callback: () => {
            void runOrphanAssetCleanup(host);
        },
    });

    host.addCommand({
        id: 'apolo-open-local-graph',
        name: 'Abrir grafo local',
        callback: () => openLocalGraph(host.app),
    });

    host.addCommand({
        id: 'apolo-tool-eraser',
        name: 'Seleccionar borrador',
        callback: () => host.controller?.tools.selectTool('eraser'),
    });

    host.addCommand({
        id: 'apolo-tool-lasso',
        name: 'Seleccionar lazo',
        callback: () => host.controller?.tools.selectTool('lasso'),
    });

    host.addCommand({
        id: 'apolo-tool-highlighter',
        name: 'Seleccionar marcador',
        callback: () => host.controller?.tools.selectTool('highlighter'),
    });

    host.addCommand({
        id: 'apolo-cycle-favorite-preset',
        name: 'Ciclar siguiente favorito de la herramienta activa',
        callback: () => {
            host.favorites.cycleActiveToolFavorite();
        },
    });

    host.addCommand({
        id: 'apolo-cycle-favorite-profile',
        name: 'Cambiar al siguiente perfil de favoritos de la herramienta activa',
        callback: () => {
            host.favorites.cycleActiveToolProfile();
        },
    });

    host.addCommand({
        id: 'apolo-build-info',
        name: 'Diagnóstico · Verificar build instalada',
        callback: async () => {
            let status = 'No se pudo leer el manifiesto en disco.';
            try {
                const dir = host.manifest.dir ?? host.app.vault.configDir + '/plugins/' + host.manifest.id;
                const disk = JSON.parse(await host.app.vault.adapter.read(dir + '/manifest.json'));
                status = disk.version === BUILD.version && disk.build === BUILD.build && disk.milestone === BUILD.milestone
                    ? 'Coincide con el manifiesto.'
                    : 'El manifiesto indica ' + disk.version + ' · ' + (disk.build ?? 'sin identificador') + '. Revisa la sincronización y recarga el plugin.';
            } catch (error) { console.warn('[ApoloCanvas] Manifest unavailable', error); }
            new Notice(buildLabel + '\n' + status, 12000);
        },
    });

    host.addCommand({
        id: 'apolo-diagnostic-scenes',
        name: 'Diagnóstico · Crear tres notas de prueba (incluye 8.000 trazos)',
        callback: async () => {
            if (creatingScenes) return;
            creatingScenes = true;
            const status = new Notice('Preparando notas de prueba…', 0);
            try {
                const folder = await createTabletScenes(host.app.vault, host.persistence, name => {
                    status.setMessage('Creando ' + name + '…');
                });
                new Notice('Notas listas en ' + folder, 9000);
            } catch (error) {
                console.error('[ApoloCanvas] Scene creation failed', error);
                new Notice('Creación incompleta. Revisa la carpeta de pruebas y los guardados pendientes.', 9000);
            } finally {
                status.hide();
                creatingScenes = false;
            }
        },
    });

    host.addCommand({
        id: 'apolo-diagnostic-report',
        name: 'Diagnóstico · Ver y copiar informe',
        callback: () => {
            const data = host.controller?.diagnosticReport();
            if (!data) { new Notice('Activa el diagnóstico S-Pen en una nota.'); return; }
            new DiagnosticsModal(host.app, data).open();
        },
    });

    host.addCommand({
        id: 'apolo-diagnostic-reset',
        name: 'Diagnóstico · Reiniciar mediciones',
        callback: () => {
            if (!host.controller || !host.settings.showSpenDebugHud) {
                new Notice('Activa el diagnóstico S-Pen en una nota.');
                return;
            }
            host.controller.setSpenDebugHud(true);
            new Notice('Mediciones reiniciadas.');
        },
    });

    host.addCommand({
        id: 'apolo-toggle-spen-debug-hud',
        name: 'Mostrar/Ocultar diagnóstico de eventos S-Pen en pantalla',
        callback: () => {
            host.settings.showSpenDebugHud = !host.settings.showSpenDebugHud;
            if (host.controller) {
                host.controller.setSpenDebugHud(host.settings.showSpenDebugHud);
            }
            new Notice(`Apolo S-Pen HUD: ${host.settings.showSpenDebugHud ? 'Activado' : 'Desactivado'}`);
            void host.saveSettings();
        },
    });

    host.addCommand({
        id: 'apolo-undo',
        name: 'Deshacer',
        callback: () => host.controller?.undo(),
    });

    host.addCommand({
        id: 'apolo-redo',
        name: 'Rehacer',
        callback: () => host.controller?.redo(),
    });

    host.addCommand({
        id: 'apolo-live-sync-connect',
        name: 'Live Sync (Tailscale) · Conectar / Desconectar (global)',
        callback: () => {
            if (host.liveSyncClient) {
                host.disconnectGlobalLiveSync(false);
            } else {
                host.connectGlobalLiveSync(false);
            }
        },
    });

    host.addCommand({
        id: 'apolo-live-sync-disconnect',
        name: 'Live Sync (Tailscale) · Desconectar',
        callback: () => host.disconnectGlobalLiveSync(false),
    });

    host.addCommand({
        id: 'apolo-live-sync-claim-writer',
        name: 'Live Sync (Tailscale) · Reclamar rol de Escritor en esta nota',
        callback: () => {
            if (!host.liveSyncSession?.isConnected) {
                new Notice('Live Sync: no hay sesión conectada en esta nota.');
                return;
            }
            host.liveSyncSession.claimWriterRole();
            new Notice('Live Sync: rol de Escritor solicitado para este dispositivo.');
        },
    });

    host.addCommand({
        id: 'apolo-live-sync-copy-pair',
        name: 'Live Sync (Tailscale) · Copiar enlace de emparejamiento (1 clic)',
        callback: () => { void host.copyLiveSyncPairingLink(); },
    });

    host.addCommand({
        id: 'apolo-live-sync-status',
        name: 'Live Sync (Tailscale) · Ver estado, rol y RTT',
        callback: () => host.showLiveSyncStatusNotice(),
    });
}
