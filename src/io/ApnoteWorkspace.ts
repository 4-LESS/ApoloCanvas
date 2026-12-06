import { App, FileView, MarkdownView, Notice, Plugin, TFile, WorkspaceLeaf } from 'obsidian';
import type { CanvasController } from '../engine/CanvasController.ts';
import type { PersistenceQueue } from './PersistenceQueue.ts';
import {
    applyFileExplorerCloaking,
    clearKnownApnotes,
    DEFAULT_CENTRAL_ASSETS_DIR,
    exportAsPortableApnote,
    getApnoteTriggerPath,
    importPortableApnote,
    isZipApnote,
    normalizeCentralAssetsDir,
    normalizeVaultNotePath,
    parseApnoteManifest,
    parseSatelliteFilename,
    registerKnownApnote,
    removeFileExplorerCloaking,
    resolveMdFromTrigger,
    splitNotePath,
    unregisterKnownApnote,
} from './ApnoteBundle.ts';

export const APOLO_NOTE_VIEW_TYPE = 'apolo-note-view';

export interface ApnoteWorkspaceHost {
    plugin: Plugin;
    app: App;
    isShuttingDown: () => boolean;
    getPersistence: () => PersistenceQueue | undefined;
    getController: () => CanvasController | null;
    getMountedFilePath: () => string;
    setMountedFilePath: (path: string) => void;
    getCentralAssetsDir?: () => string;
    destroyController: () => Promise<void>;
    mountActiveEditor: () => Promise<void>;
    onLayoutReadyMount: () => void;
}

class ApoloNoteRedirectView extends FileView {
    constructor(leaf: WorkspaceLeaf, private readonly workspaceCoordinator: ApnoteWorkspaceCoordinator) {
        super(leaf);
        this.allowNoFile = false;
        this.navigation = true;
    }

    getViewType(): string {
        return APOLO_NOTE_VIEW_TYPE;
    }

    getDisplayText(): string {
        return this.file?.basename || 'Apolo Note';
    }

    canAcceptExtension(extension: string): boolean {
        return extension.toLowerCase() === 'apnote';
    }

    async onLoadFile(file: TFile): Promise<void> {
        await super.onLoadFile(file);
        window.setTimeout(() => {
            void this.workspaceCoordinator.handleApnoteFileOpen(file, this.leaf);
        }, 0);
    }
}

/**
 * Coordinates the Obsidian workspace lifecycle for v2 satellite notes (`.apolo/` local + central SVG assets)
 * and portable `.apnote` ZIP import/export (plus legacy v1 `.apnote` redirect compatibility).
 */
export class ApnoteWorkspaceCoordinator {
    private explorerObserver: MutationObserver | null = null;
    private explorerObservedContainers = new WeakSet<Node>();
    private cloakingRafId: number | null = null;
    private syncingRenames = new Set<string>();
    private syncingDeletes = new Set<string>();

    constructor(private readonly host: ApnoteWorkspaceHost) {}

    private getAssetsDir(): string {
        return normalizeCentralAssetsDir(this.host.getCentralAssetsDir?.() ?? DEFAULT_CENTRAL_ASSETS_DIR);
    }

    register(): void {
        const { plugin, app } = this.host;

        plugin.registerView(APOLO_NOTE_VIEW_TYPE, (leaf) => new ApoloNoteRedirectView(leaf, this));
        plugin.registerExtensions(['apnote'], APOLO_NOTE_VIEW_TYPE);
        for (const f of app.vault.getFiles()) {
            if (f.path.toLowerCase().endsWith('.apnote')) {
                registerKnownApnote(f.path);
            }
        }

        plugin.registerEvent(app.workspace.on('active-leaf-change', () => {
            void this.host.mountActiveEditor();
            this.scheduleCloaking();
        }));
        plugin.registerEvent(app.workspace.on('layout-change', () => {
            void this.host.mountActiveEditor();
            this.scheduleCloaking();
        }));
        plugin.registerEvent(app.workspace.on('file-open', (openedFile) => {
            void this.host.mountActiveEditor();
            if (openedFile instanceof TFile && openedFile.extension.toLowerCase() === 'apnote') {
                registerKnownApnote(openedFile.path);
            }
            this.scheduleCloaking();
        }));

        this.registerFileMenu();
        this.registerVaultEvents();
        this.registerLayoutReadySync();
    }

    private registerFileMenu(): void {
        const { plugin, app } = this.host;
        plugin.registerEvent(app.workspace.on('file-menu', (menu, abstractFile) => {
            if (!(abstractFile instanceof TFile)) return;
            const ext = abstractFile.extension.toLowerCase();
            if (ext !== 'md' && ext !== 'apnote') return;

            menu.addItem((item) => {
                item.setTitle('Export note as portable .apnote package')
                    .setIcon('package')
                    .onClick(() => {
                        void this.exportNoteAsPortablePackage(abstractFile);
                    });
            });
        }));
    }

    private registerVaultEvents(): void {
        const { plugin, app } = this.host;

        plugin.registerEvent(app.vault.on('create', (file) => {
            if (!(file instanceof TFile)) return;
            const ext = file.extension.toLowerCase();
            if (ext === 'apnote') {
                registerKnownApnote(file.path);
                this.scheduleCloaking();
            } else if (ext === 'md') {
                this.scheduleCloaking();
            }
        }));

        plugin.registerEvent(app.vault.on('rename', async (file, oldPath) => {
            await this.handleVaultRename(file, oldPath);
        }));

        plugin.registerEvent(app.vault.on('delete', async (file) => {
            if (!(file instanceof TFile)) return;
            if (this.syncingDeletes.has(file.path)) return;

            const parsed = parseSatelliteFilename(file.path);
            if (!parsed || (parsed.kind !== 'md' && parsed.kind !== 'apnote')) {
                this.scheduleCloaking();
                return;
            }

            if (parsed.kind === 'apnote') {
                unregisterKnownApnote(parsed.apnotePath);
                const mdStillExists = !!app.vault.getAbstractFileByPath(parsed.mdPath)
                    || await app.vault.adapter.exists(parsed.mdPath);
                if (mdStillExists) {
                    // Deleting only a legacy .apnote trigger must not destroy the Markdown note's ink/SVGs.
                    this.scheduleCloaking();
                    return;
                }
            }

            this.syncingDeletes.add(parsed.mdPath);
            this.syncingDeletes.add(parsed.apnotePath);
            try {
                if (this.host.getMountedFilePath() === parsed.mdPath || this.host.getMountedFilePath() === file.path) {
                    await this.host.destroyController();
                }
                await this.host.getPersistence()?.onFileDeleted(file.path);
            } finally {
                this.syncingDeletes.delete(parsed.mdPath);
                this.syncingDeletes.delete(parsed.apnotePath);
                this.scheduleCloaking();
            }
        }));
    }

    private async handleVaultRename(file: unknown, oldPath: string): Promise<void> {
        const { app } = this.host;
        const persistence = this.host.getPersistence();
        const controller = this.host.getController();

        if (persistence?.isInternalRename(oldPath, (file as { path?: string }).path)) {
            const newPath = (file as { path: string }).path;
            if (this.host.getMountedFilePath() === oldPath) {
                this.host.setMountedFilePath(newPath);
            }
            if (file instanceof TFile) {
                controller?.onFileRenamed(file, oldPath);
            }
            this.scheduleCloaking();
            return;
        }

        if (!(file instanceof TFile)) {
            this.scheduleCloaking();
            return;
        }
        if (this.syncingRenames.has(oldPath) || this.syncingRenames.has(file.path)) return;

        const parsedOld = parseSatelliteFilename(oldPath);
        const parsedNew = parseSatelliteFilename(file.path);
        const isPrimaryNoteOrTrigger =
            (parsedOld && (parsedOld.kind === 'md' || parsedOld.kind === 'apnote')) ||
            (parsedNew && (parsedNew.kind === 'md' || parsedNew.kind === 'apnote'));

        if (!isPrimaryNoteOrTrigger) {
            this.scheduleCloaking();
            return;
        }

        const oldMdPath = parsedOld?.mdPath ?? oldPath;
        const newMdPath = parsedNew?.mdPath ?? file.path;
        const oldApnotePath = parsedOld?.apnotePath ?? getApnoteTriggerPath(oldPath);
        const newApnotePath = parsedNew?.apnotePath ?? getApnoteTriggerPath(file.path);

        const trackedPaths = [oldPath, file.path, oldMdPath, newMdPath, oldApnotePath, newApnotePath];
        trackedPaths.forEach((p) => this.syncingRenames.add(p));

        try {
            try {
                controller?.commitActiveStroke();
                await persistence?.flush();
            } catch (err) {
                console.error('[ApoloCanvas] Flush failed before rename:', err);
            }

            const mounted = this.host.getMountedFilePath();
            if (mounted === oldMdPath || mounted === oldPath || mounted === file.path) {
                this.host.setMountedFilePath(newMdPath);
            }

            await persistence?.onFileRenamed(oldPath, newMdPath);

            const movedMdFile = app.vault.getAbstractFileByPath(newMdPath);
            if (movedMdFile instanceof TFile) {
                controller?.onFileRenamed(movedMdFile, oldMdPath);
            } else {
                controller?.onFileRenamed(file, oldMdPath);
            }
        } finally {
            trackedPaths.forEach((p) => this.syncingRenames.delete(p));
            this.scheduleCloaking();
        }
    }

    private registerLayoutReadySync(): void {
        const { app } = this.host;
        app.workspace.onLayoutReady(() => {
            for (const f of app.vault.getFiles()) {
                if (f.path.toLowerCase().endsWith('.apnote')) {
                    registerKnownApnote(f.path);
                }
            }
            this.refreshCloaking();
            this.host.onLayoutReadyMount();

            // Redirect any open .apnote leaves (legacy trigger or dropped portable ZIP)
            const apnoteLeaves = app.workspace.getLeavesOfType(APOLO_NOTE_VIEW_TYPE);
            for (const leaf of apnoteLeaves) {
                const viewFile = (leaf.view as FileView | undefined)?.file;
                const stateFilePath = (leaf.getViewState()?.state as { file?: string } | undefined)?.file;
                const candidatePath = viewFile instanceof TFile ? viewFile.path : stateFilePath;
                if (!candidatePath) continue;
                const targetApnote = app.vault.getAbstractFileByPath(candidatePath);
                if (targetApnote instanceof TFile) {
                    void this.handleApnoteFileOpen(targetApnote, leaf);
                }
            }
        });
    }

    scheduleCloaking(): void {
        if (this.host.isShuttingDown() || typeof document === 'undefined') return;
        if (typeof requestAnimationFrame !== 'function') {
            this.refreshCloaking();
            return;
        }
        if (this.cloakingRafId !== null) return;
        this.cloakingRafId = requestAnimationFrame(() => {
            this.cloakingRafId = null;
            this.refreshCloaking();
        });
    }

    private refreshCloaking(): void {
        if (this.host.isShuttingDown() || typeof document === 'undefined') return;
        const { app } = this.host;
        applyFileExplorerCloaking(
            document,
            app.vault,
            app.workspace.getActiveFile()?.path,
            this.getAssetsDir(),
        );

        if (typeof MutationObserver === 'undefined') return;
        if (!this.explorerObserver) {
            this.explorerObserver = new MutationObserver(() => {
                this.scheduleCloaking();
            });
        }
        const containers = document.querySelectorAll('.nav-files-container, .mk-path-tree');
        for (let i = 0; i < containers.length; i++) {
            const container = containers[i];
            if (!this.explorerObservedContainers.has(container)) {
                this.explorerObservedContainers.add(container);
                this.explorerObserver.observe(container, { childList: true, subtree: true });
            }
        }
    }

    async handleApnoteFileOpen(file: TFile, leaf: WorkspaceLeaf): Promise<void> {
        const { app } = this.host;
        try {
            let bytes: ArrayBuffer;
            if (typeof app.vault.readBinary === 'function') {
                bytes = await app.vault.readBinary(file);
            } else {
                bytes = await app.vault.adapter.readBinary(file.path);
            }

            let targetMdPath = resolveMdFromTrigger(file.path);
            if (isZipApnote(bytes)) {
                const { dir, baseName } = splitNotePath(file.path);
                targetMdPath = await importPortableApnote(app.vault, bytes, dir, baseName, {
                    assetsDir: this.getAssetsDir(),
                });
                // Remove the consumed portable .apnote ZIP archive after unpacking into flat v2 structure
                try {
                    await app.vault.delete(file);
                } catch {
                    if (await app.vault.adapter.exists(file.path)) {
                        await app.vault.adapter.remove(file.path);
                    }
                }
                unregisterKnownApnote(file.path);
                this.scheduleCloaking();
                new Notice(`Apolo Canvas: Paquete .apnote importado (${baseName}).`);
            } else if (typeof TextDecoder !== 'undefined') {
                registerKnownApnote(file.path);
                const rawText = new TextDecoder().decode(bytes);
                const manifest = parseApnoteManifest(rawText);
                if (manifest?.markdown) {
                    const { dir } = splitNotePath(file.path);
                    const manifestMd = normalizeVaultNotePath(dir ? `${dir}/${manifest.markdown}` : manifest.markdown);
                    if (manifestMd.toLowerCase().endsWith('.md')) {
                        targetMdPath = manifestMd;
                    }
                }
            }

            let targetFile = app.vault.getAbstractFileByPath(targetMdPath);
            if (!(targetFile instanceof TFile)) {
                await new Promise(resolve => setTimeout(resolve, 60));
                targetFile = app.vault.getAbstractFileByPath(targetMdPath);
            }
            if (!(targetFile instanceof TFile)) {
                if (await app.vault.adapter.exists(targetMdPath)) {
                    await new Promise(resolve => setTimeout(resolve, 80));
                    targetFile = app.vault.getAbstractFileByPath(targetMdPath);
                } else {
                    try {
                        targetFile = await app.vault.create(targetMdPath, '');
                    } catch {
                        targetFile = app.vault.getAbstractFileByPath(targetMdPath);
                    }
                }
            }

            for (let i = 0; i < 30 && (leaf as { working?: boolean }).working; i++) {
                await new Promise(resolve => setTimeout(resolve, 15));
            }

            if (targetFile instanceof TFile) {
                await leaf.openFile(targetFile);
                this.scheduleCloaking();
            } else {
                new Notice(`Apolo Canvas: No se encontró la nota Markdown asociada (${targetMdPath}).`);
            }
        } catch (err) {
            console.error('[ApoloCanvas] Error opening .apnote file:', err);
            new Notice('Apolo Canvas: No se pudo abrir el archivo .apnote.');
        }
    }

    async exportNoteAsPortablePackage(targetFile?: TFile | null): Promise<void> {
        const { app } = this.host;
        const persistence = this.host.getPersistence();
        const controller = this.host.getController();
        const sourceFile = targetFile ?? app.workspace.getActiveViewOfType(MarkdownView)?.file ?? app.workspace.getActiveFile();
        if (!sourceFile) {
            new Notice('Apolo Canvas: Abre o selecciona una nota para exportar como .apnote.');
            return;
        }

        const ext = sourceFile.extension.toLowerCase();
        if (ext !== 'md' && ext !== 'apnote') {
            new Notice('Apolo Canvas: Solo se pueden exportar notas Markdown o manifiestos .apnote.');
            return;
        }

        const mdPath = ext === 'apnote' ? resolveMdFromTrigger(sourceFile.path) : sourceFile.path;
        const { baseName } = splitNotePath(mdPath);

        try {
            controller?.commitActiveStroke();
            await persistence?.flush();
            const zipBuffer = await exportAsPortableApnote(app.vault, mdPath, this.getAssetsDir());

            if (
                typeof document !== 'undefined' &&
                typeof Blob !== 'undefined' &&
                typeof URL !== 'undefined' &&
                typeof URL.createObjectURL === 'function'
            ) {
                const blob = new Blob([zipBuffer], { type: 'application/zip' });
                const url = URL.createObjectURL(blob);
                const anchor = document.createElement('a');
                anchor.href = url;
                anchor.download = `${baseName}.apnote`;
                document.body.appendChild(anchor);
                anchor.click();
                anchor.remove();
                window.setTimeout(() => URL.revokeObjectURL(url), 1000);
            }

            new Notice(`Apolo Canvas: Paquete portátil ${baseName}.apnote exportado (${zipBuffer.byteLength} bytes).`);
        } catch (err) {
            console.error('[ApoloCanvas] Failed to export portable .apnote package:', err);
            new Notice('Apolo Canvas: Error al exportar el paquete portátil .apnote.');
        }
    }

    destroy(): void {
        if (this.cloakingRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this.cloakingRafId);
            this.cloakingRafId = null;
        }
        if (this.explorerObserver) {
            this.explorerObserver.disconnect();
            this.explorerObserver = null;
        }
        if (typeof document !== 'undefined') {
            removeFileExplorerCloaking(document);
            const hiddenEmbeds = document.querySelectorAll('.apolo-fallback-embed-hidden');
            for (let i = 0; i < hiddenEmbeds.length; i++) {
                hiddenEmbeds[i].classList.remove('apolo-fallback-embed-hidden');
            }
        }
        clearKnownApnotes();
    }
}
