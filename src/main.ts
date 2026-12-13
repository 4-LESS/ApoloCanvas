import { LiveSyncCoordinator } from './sync/LiveSyncCoordinator.ts';
import { registerPluginCommands } from './plugin/PluginCommands.ts';
import { FavoriteOperations } from './plugin/FavoriteOperations.ts';

import { editorInfoField, editorLivePreviewField, MarkdownRenderChild, MarkdownView, Notice, Plugin, TFile, WorkspaceLeaf } from 'obsidian';
import { EngineEventBus } from './core/events.ts';
import type { BoxAccentColor, BoxBgTheme, BoxGridStyle, PageDocument, PenFavorite, ToolbarSlot, WorkspaceToolState } from './core/types.ts';
import { DEFAULT_WORKSPACE_TOOL_STATE, cloneWorkspaceToolState, mergeWorkspaceToolState } from './core/types.ts';
import { createStrokeProfile, createShapeProfile, renameStrokeProfile, deleteStrokeProfile, renameShapeProfile, deleteShapeProfile, type ToolFavoritePreset } from './ui/favorites/FavoritesStore.ts';
import { CanvasController } from './engine/CanvasController.ts';
import { RecoveryJournal } from './io/RecoveryJournal.ts';
import { InkConflictError } from './io/InkWriteGuard.ts';
import { InkRecoveryModal } from './ui/InkRecoveryModal.ts';
import { PersistenceQueue, syncBoxPreviewSvg } from './io/PersistenceQueue.ts';
import { DEFAULT_CENTRAL_ASSETS_DIR, ensureCentralAssetsNoMedia, normalizeCentralAssetsDir, splitNotePath, syncVaultUserIgnoreFilter } from './io/ApnoteBundle.ts';
import { EditorView } from '@codemirror/view';
import { isValidHubUrl, loadLocalLiveSyncConfig, saveLocalLiveSyncConfig } from './sync/LiveSyncConfig.ts';

import { createMarkdownLiveSyncExtension, type MarkdownLiveSync } from './sync/MarkdownLiveSync.ts';
import { ApnoteWorkspaceCoordinator } from './io/ApnoteWorkspace.ts';
import { createDotsIcon, DEFAULT_FAVORITES } from './ui/theme.ts';
import { openLocalGraph } from './ui/LinkSuggestModal.ts';
import { BoxRegistry, BoxRegistryManager, boxRegistryUpdateEffect, configureBoxRegistryLeaseAcquirer, configureBoxRegistryResolver, createApoloSpaceExtension, isDuplicatePreviewSpaceElement, normalizeBoxId } from './editor/ApoloSpaceExtension.ts';
import { ApoloCanvasSettingsTab } from './ui/settings/ApoloCanvasSettingsTab.ts';
import type { ApoloCanvasSettings } from './ui/settings/SettingsHost.ts';
export type { ApoloCanvasSettings };

export const DEFAULT_SETTINGS: ApoloCanvasSettings = {
    defaultPenColor: '#1F4FD8',
    defaultPenWidth: 3,
    palmRejectionCooldownMs: 400,
    autoSaveDebounceMs: 500,
    penInputEnabled: true,
    enableMouseDrawing: false,
    shapeRecognition: true,
    straightenLines: false,
    showSpenDebugHud: false,
    toolState: DEFAULT_WORKSPACE_TOOL_STATE,
    toolbarSlot: 'tc',
    favorites: [
        { profile: 'fountain', color: '#1F4FD8', width: 3 },
        { profile: 'ball', color: '#D9480F', width: 2 },
        { profile: 'fountain', color: '#6C3FD1', width: 2 },
        { profile: 'pencil', color: '#111827', width: 3 },
    ],
    toolPalettes: {
        pen: {
            colors: ['#E53935', '#1F4FD8', '#10B981', '#111827'],
            opacities: [100, 100, 100, 100],
        },
        highlighter: {
            colors: ['#1E88E5', '#FDD835', '#43A047', '#00ACC1'],
            opacities: [75, 75, 75, 75],
        },
        shape: {
            colors: ['#2F6BFF', '#111827', '#FFA726', '#10B981'],
            opacities: [100, 100, 100, 100],
        },
    },
    hasSeenHelpNotice: false,
    gridDensity: 32,
    defaultBoxHeight: 120,
    defaultBoxGridStyle: 'dots',
    defaultBoxGridDensity: 32,
    defaultBoxBorderOutline: false,
    defaultBoxBgTheme: 'default',
    defaultBoxCustomBgColor: '',
    defaultBoxAccentColor: 'purple',
    centralAssetsDir: DEFAULT_CENTRAL_ASSETS_DIR,
    excludeCentralAssetsFromSearch: true,
};

export default class ApoloCanvasPlugin extends Plugin {
    settings: ApoloCanvasSettings = { ...DEFAULT_SETTINGS };
    readonly favorites = new FavoriteOperations({
        tools: () => this.controller?.tools,
        state: () => this.settings.toolState,
        saveSettings: () => this.saveSettings(),
        debouncedSaveSettings: () => this.debouncedSaveSettings(),
    });
    readonly eventBus = new EngineEventBus();
    readonly boxRegistries = new BoxRegistryManager();
    private persistence!: PersistenceQueue;
    private readonly leafControllers = new Map<WorkspaceLeaf, {
        leaf: WorkspaceLeaf;
        view: MarkdownView;
        controller: CanvasController;
        scroller: HTMLElement;
        filePath: string;
        mode: 'source' | 'preview';
    }>();
    private activeLeaf: WorkspaceLeaf | null = null;
    private get controller(): CanvasController | null {
        return this.activeLeaf ? (this.leafControllers.get(this.activeLeaf)?.controller ?? null) : null;
    }
    private get mountedFilePath(): string {
        return this.activeLeaf ? (this.leafControllers.get(this.activeLeaf)?.filePath ?? '') : '';
    }
    private get mountedMode(): 'source' | 'preview' | '' {
        return this.activeLeaf ? (this.leafControllers.get(this.activeLeaf)?.mode ?? '') : '';
    }
    private mountGeneration = 0;
    private saveStatusBarItem: HTMLElement | null = null;
    readonly liveSync = new LiveSyncCoordinator({
        app: () => this.app,
        controller: () => this.controller,
        mountedMode: () => this.mountedMode,
        mountedFilePath: () => this.mountedFilePath,
        addStatusBarItem: () => this.addStatusBarItem(),
    });
    private recoveryModal: InkRecoveryModal | null = null;
    private readonly failedSaves = new Map<string, Notice>();
    private isShuttingDown = false;
    private mountPromise: Promise<void> = Promise.resolve();
    private apnoteWorkspace: ApnoteWorkspaceCoordinator | null = null;

    async onload(): Promise<void> {
        await this.loadSettings();
        this.settings.centralAssetsDir = normalizeCentralAssetsDir(this.settings.centralAssetsDir);
        if (typeof this.settings.excludeCentralAssetsFromSearch !== 'boolean') {
            this.settings.excludeCentralAssetsFromSearch = true;
        }
        syncVaultUserIgnoreFilter(
            this.app.vault,
            this.settings.centralAssetsDir,
            this.settings.excludeCentralAssetsFromSearch,
        );
        void ensureCentralAssetsNoMedia(this.app.vault, this.settings.centralAssetsDir).catch((err) => {
            console.warn('[ApoloCanvas] Could not ensure central assets .nomedia:', err);
        });

        this.persistence = new PersistenceQueue(
            this.app,
            this.settings.autoSaveDebounceMs,
            (error, path) => {
                console.error('[ApoloCanvas] Save failed:', path, error);
                if (this.isShuttingDown || this.failedSaves.has(path)) return;
                const action = error instanceof InkConflictError
                    ? 'Hay cambios en el vault. Usa «Revisar tinta recuperable» para crear una copia.'
                    : 'Tinta pendiente. Revisa el almacenamiento y usa «Reintentar guardados pendientes».';
                this.failedSaves.set(path, new Notice('Apolo Canvas · ' + path + '\n' + action, 0));
                this.saveStatusBarItem?.setText('Apolo Canvas: guardado pendiente');
            },
            RecoveryJournal.forVault(this.app),
        );
        this.persistence.setOnSaveState((path, pending, count) => {
            if (!pending) {
                this.failedSaves.get(path)?.hide();
                this.failedSaves.delete(path);
            }
            if (this.settings.showSpenDebugHud) this.controller?.refreshMetrics();
            this.eventBus.emit('save:status', count > 0, Date.now());
        });
        this.persistence.setCentralAssetsDir(this.settings.centralAssetsDir);
        this.persistence.setBoxRegistries(this.boxRegistries);
        this.persistence.setOnPersistComplete(() => this.apnoteWorkspace?.scheduleCloaking());
        this.boxRegistries.setDefaultBgTheme(this.settings.defaultBoxBgTheme || 'default');

        this.apnoteWorkspace = new ApnoteWorkspaceCoordinator({
            plugin: this,
            app: this.app,
            isShuttingDown: () => this.isShuttingDown,
            getPersistence: () => this.persistence,
            getController: () => this.controller,
            getMountedFilePath: () => this.mountedFilePath,
            setMountedFilePath: (path) => {
                if (this.activeLeaf) {
                    const entry = this.leafControllers.get(this.activeLeaf);
                    if (entry) entry.filePath = path;
                }
            },
            getCentralAssetsDir: () => this.settings.centralAssetsDir,
            onExternalNoteChanged: (mdPath) => {
                void this.handleExternalNoteChange(mdPath);
            },
            onNoteRenamed: (oldPath, newPath, renamedFile) => {
                this.boxRegistries.rename(oldPath, newPath, renamedFile);
                for (const entry of this.leafControllers.values()) {
                    if (entry.filePath === oldPath) {
                        entry.filePath = newPath;
                    }
                }
            },
            destroyController: () => this.destroyController(),
            mountActiveEditor: () => this.mountActiveEditor(),
            onLayoutReadyMount: () => {
                void this.mountActiveEditor();
                this.showFirstTimeNoticeIfNeeded();
                void this.reviewLocalInk(true);
            },
        });
        this.apnoteWorkspace.register();

        // Register CM6 Live Preview widget extension for apolo-space blocks
        this.registerEditorExtension(createApoloSpaceExtension(
            editorLivePreviewField,
            (state) => {
                const info = state.field(editorInfoField, false);
                const file = info?.file;
                return file ? this.boxRegistries.peek(file) : null;
            },
            (state) => {
                const info = state.field(editorInfoField, false);
                const file = info?.file;
                return file ? this.boxRegistries.acquire(file) : null;
            },
        ));

        // Register Reading mode codeblock processor for apolo-space blocks
        this.registerMarkdownCodeBlockProcessor('apolo-space', (source, el) => {
            const heightMatch = source.match(/height:\s*(\d+)/i);
            const height = heightMatch ? Math.max(20, Math.min(2000, parseInt(heightMatch[1], 10))) : 200;
            const idMatch = source.match(/(?:^|\r?\n)\s*id:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s\n\r#"']+))/i);
            let rawId = '';
            if (idMatch) {
                if (idMatch[1] !== undefined) {
                    try {
                        rawId = JSON.parse(`"${idMatch[1]}"`);
                    } catch {
                        rawId = idMatch[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
                    }
                } else if (idMatch[2] !== undefined) {
                    rawId = idMatch[2].replace(/\\'/g, "'").replace(/\\\\/g, '\\');
                } else if (idMatch[3] !== undefined) {
                    rawId = idMatch[3];
                }
            }
            const id = normalizeBoxId(rawId);

            const densityMatch = source.match(/gridDensity:\s*(\d+)/i);
            const gridStyleMatch = source.match(/gridStyle:\s*["']?([^\s\r\n"']+)["']?/i);
            const bgThemeMatch = source.match(/bgTheme:\s*["']?([^\s\r\n"']+)["']?/i);
            const accentMatch = source.match(/accentColor:\s*["']?([^\s\r\n"']+)["']?/i);

            el.empty();
            el.addClass('apolo-space-block');
            el.dataset.apoloSpaceId = id;
            el.dataset.apoloSpace = id;
            el.dataset.apoloHeight = String(height);
            if (densityMatch) el.dataset.apoloGridDensity = densityMatch[1];
            if (gridStyleMatch) el.dataset.apoloGridStyle = gridStyleMatch[1];
            if (bgThemeMatch) el.dataset.apoloBgTheme = bgThemeMatch[1];
            if (accentMatch) el.dataset.apoloAccent = accentMatch[1];
            el.style.height = `${height}px`;
            el.style.width = '100%';
            el.style.display = 'block';
            el.style.userSelect = 'none';
        });

        // Register Reading mode section info post-processor for precise paragraph anchoring
        this.registerMarkdownPostProcessor((el, ctx) => {
            // Suppress native fallback satellite embeds (v2 `![[_apolo_assets/<noteId>.<boxId>.svg]]` and v1 `![[<BaseName>.<boxId>.svg]]`) while plugin is active
            const sourceBaseName = ctx?.sourcePath ? splitNotePath(ctx.sourcePath).baseName : '';
            const isFallbackSvgFilename = (filename: string): boolean => {
                const lowerFile = filename.toLowerCase();
                if (/^n_[a-z0-9_-]{6,32}\.[a-z0-9_-]+\.svg$/i.test(filename)) {
                    return true;
                }
                const lowerBase = sourceBaseName.toLowerCase();
                return sourceBaseName
                    ? (lowerFile.startsWith(`${lowerBase}.`) || lowerFile.startsWith(`.${lowerBase}.`)) && lowerFile.endsWith('.svg')
                    : /^\.?[^/\\]+\.[a-z0-9_-]+\.svg$/i.test(filename);
            };

            const embedCandidates: HTMLElement[] = [];
            if (el.matches?.('.internal-embed')) {
                embedCandidates.push(el);
            }
            const foundEmbeds = el.querySelectorAll<HTMLElement>('.internal-embed');
            for (let i = 0; i < foundEmbeds.length; i++) {
                embedCandidates.push(foundEmbeds[i]);
            }
            for (const embedEl of embedCandidates) {
                const src = embedEl.getAttribute('src') || '';
                const filename = src.split(/[\\/]/).pop() || '';
                if (!isFallbackSvgFilename(filename)) continue;

                embedEl.addClass('apolo-fallback-embed-hidden');
                const parentEl = embedEl.parentElement;
                if (parentEl && (parentEl.tagName === 'P' || parentEl.tagName === 'DIV')) {
                    let hasOtherContent = false;
                    for (let c = 0; c < parentEl.childNodes.length; c++) {
                        const child = parentEl.childNodes[c];
                        if (child === embedEl) continue;
                        if (child.nodeType === 3 && !(child.nodeValue ?? '').trim()) continue;
                        if (child instanceof HTMLElement && child.classList.contains('apolo-fallback-embed-hidden')) continue;
                        hasOtherContent = true;
                        break;
                    }
                    if (!hasOtherContent) {
                        parentEl.addClass('apolo-fallback-embed-hidden');
                    }
                }
                const cmEmbedBlock = embedEl.closest<HTMLElement>('.cm-embed-block');
                if (cmEmbedBlock && !cmEmbedBlock.querySelector('.apolo-space-block')) {
                    cmEmbedBlock.addClass('apolo-fallback-embed-hidden');
                }
            }

            // Strip raw fallback embed text when adjacent to an HTML block without a separating blank line
            const rawFallbackLineRe = /^[ \t]*!\[\[\.?[^\]\r\n]+\.[a-z0-9_-]+\.svg(?:\|[^\]]*)?\]\][ \t]*\r?\n?/gim;
            const stripFallbackTextNodes = (node: Node): void => {
                if (node.nodeType === 3) {
                    const val = node.nodeValue;
                    if (val && val.includes('![[') && val.toLowerCase().includes('.svg')) {
                        const cleaned = val.replace(rawFallbackLineRe, (lineText) => {
                            const innerMatch = lineText.match(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/i);
                            const fname = (innerMatch?.[1] || '').split(/[\\/]/).pop() || '';
                            return isFallbackSvgFilename(fname) ? '' : lineText;
                        });
                        if (cleaned !== val) {
                            node.nodeValue = cleaned;
                        }
                    }
                    return;
                }
                for (let i = 0; i < node.childNodes.length; i++) {
                    stripFallbackTextNodes(node.childNodes[i]);
                }
            };
            stripFallbackTextNodes(el);

            const spaceCandidates: HTMLElement[] = [];
            if (el.matches?.('.apolo-space, [data-apolo-space], [data-apolo-space-id]')) {
                spaceCandidates.push(el);
            }
            const foundDescendants = el.querySelectorAll<HTMLElement>('.apolo-space, [data-apolo-space], [data-apolo-space-id]');
            for (let i = 0; i < foundDescendants.length; i++) {
                spaceCandidates.push(foundDescendants[i]);
            }

            const isPreview = !!el.closest('.markdown-preview-view');
            const sourcePath = ctx.sourcePath || '';
            const sourceDoc = sourcePath
                ? (this.mountedFilePath === sourcePath
                    ? (this.controller?.getDocument() ?? this.persistence?.getDocument(sourcePath) ?? null)
                    : (this.persistence?.getDocument(sourcePath) ?? null))
                : null;
            let postProcessLease = spaceCandidates.length > 0 && sourcePath
                ? this.boxRegistries.acquire(sourcePath)
                : null;
            if (postProcessLease && typeof ctx.addChild === 'function') {
                const leaseToRelease = postProcessLease;
                const child = new MarkdownRenderChild(el);
                child.onunload = () => {
                    leaseToRelease.release();
                };
                ctx.addChild(child);
                postProcessLease = null;
            }
            const registry = spaceCandidates.length > 0
                ? (sourcePath
                    ? (this.boxRegistries.peek(sourcePath) ?? new BoxRegistry(this.boxRegistries.getDefaultBgTheme()))
                    : new BoxRegistry(this.boxRegistries.getDefaultBgTheme()))
                : null;
            if (registry && sourceDoc?.boxes) {
                registry.hydrateFromMetadata(sourceDoc.boxes);
            }
            try {
            for (const s of spaceCandidates) {
                if (!registry) break;
                const rawId = s.dataset.apoloSpace || s.dataset.apoloSpaceId;
                const id = rawId ? normalizeBoxId(rawId) : undefined;
                if (isPreview && id && isDuplicatePreviewSpaceElement(s, id)) {
                    s.classList.add('apolo-duplicate-space-hidden');
                    s.classList.remove('apolo-space-block');
                    s.style.setProperty('display', 'none', 'important');
                    s.empty?.();
                    continue;
                }
                s.addClass('apolo-space-block');
                if (id) {
                    s.dataset.apoloSpaceId = id;
                    s.dataset.apoloSpace = id;
                }
                const sidecarH = id ? registry.getHeight(id) : undefined;
                const dataH = s.dataset.h ? parseInt(s.dataset.h, 10) : undefined;
                const hMatch = s.style.height || s.getAttribute('style')?.match(/height:\s*(\d+)px/i)?.[1];
                const h = Math.max(120, sidecarH ?? dataH ?? (hMatch ? parseInt(hMatch, 10) : 280));
                s.dataset.apoloHeight = String(h);
                s.style.setProperty('height', `${h}px`, 'important');
                s.style.setProperty('min-height', `${h}px`, 'important');
                s.style.setProperty('width', '100%', 'important');
                s.style.setProperty('display', 'block', 'important');

                const embedParent = s.closest<HTMLElement>('.cm-embed-block');
                if (embedParent) {
                    embedParent.style.setProperty('min-height', `${h}px`, 'important');
                }

                // Sincronizar BoxRegistry del documento para que Live Preview y el motor de dibujo lo conozcan
                if (id) {
                    if (registry.getHeight(id) === undefined) {
                        registry.setHeight(id, h);
                    }
                    if (s.dataset.apoloGridDensity) {
                        registry.setGridDensity(id, parseInt(s.dataset.apoloGridDensity, 10));
                    }
                    if (s.dataset.apoloGridStyle) {
                        registry.setGridStyle(id, s.dataset.apoloGridStyle as BoxGridStyle);
                    }
                    if (s.dataset.apoloBgTheme && s.dataset.apoloBgTheme !== 'default') {
                        registry.setBgTheme(id, s.dataset.apoloBgTheme as BoxBgTheme);
                    }
                    if (s.dataset.apoloAccent) {
                        registry.setAccentColor(id, s.dataset.apoloAccent as BoxAccentColor);
                    }
                    s.dataset.apoloGrid = registry.isGridVisible(id) ? 'true' : 'false';
                    s.dataset.apoloGridStyle = registry.getGridStyle(id);
                    const effectiveBgTheme = registry.getBgTheme(id);
                    s.dataset.apoloBgTheme = effectiveBgTheme;
                    const density = registry.getGridDensity(id);
                    s.dataset.apoloGridDensity = String(density);
                    const updateGridStep = () => {
                        const parentW = s.parentElement?.clientWidth || s.closest('.markdown-rendered, .markdown-preview-view, .cm-content')?.clientWidth;
                        const w = s.clientWidth || s.offsetWidth || parentW || 800;
                        const step = Math.round((w / density) * 100) / 100;
                        s.style.setProperty('--apolo-grid-step', step + 'px');
                    };
                    updateGridStep();
                    if (!s.clientWidth && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
                        window.requestAnimationFrame(() => updateGridStep());
                    }
                    s.dataset.apoloAccent = registry.getAccentColor(id);
                    s.dataset.apoloBorder = registry.isBorderOutline(id) ? 'true' : 'false';
                    s.dataset.apoloSnap = registry.isSnapActive(id) ? 'true' : 'false';
                    const customBg = registry.getCustomBgColor(id);
                    if (customBg) {
                        s.style.setProperty('background-color', customBg, 'important');
                    } else if (effectiveBgTheme === 'pitch-black') {
                        s.style.setProperty('background-color', '#000000', 'important');
                    } else if (effectiveBgTheme === 'graphite') {
                        s.style.setProperty('background-color', '#27272a', 'important');
                    } else if (effectiveBgTheme === 'transparent') {
                        s.style.setProperty('background-color', 'transparent', 'important');
                    } else {
                        s.style.removeProperty('background-color');
                    }
                }

                // En modo lectura no se muestran asas ni botones de menú; sólo la caja y sus trazos
                const existingHandle = s.querySelector('.apolo-box-handle');
                const existingOptions = s.querySelector('.apolo-box-options-btn:not(.apolo-box-expand)');
                if (isPreview) {
                    if (existingHandle) existingHandle.remove();
                    if (existingOptions) existingOptions.remove();

                    // Render companion SVG faithfully synchronized with text
                    if (id) {
                        const boxElements = sourceDoc?.elements.filter(e => e.blockId === `space:${id}`) || [];
                        const boxW = Math.round(s.clientWidth || s.offsetWidth || 800);
                        syncBoxPreviewSvg(s, id, boxElements, boxW, h, sourceDoc?.boxes?.[id]);
                    }
                } else if (id) {
                    if (!existingOptions) {
                        const optBtn = document.createElement('button');
                        optBtn.className = 'apolo-box-options-btn';
                        optBtn.type = 'button';
                        optBtn.dataset.apoloBoxId = id;
                        optBtn.setAttribute('aria-label', 'Opciones del espacio');
                        optBtn.appendChild(createDotsIcon());
                        s.appendChild(optBtn);
                    }
                    if (!existingHandle) {
                        const handle = document.createElement('div');
                        handle.className = 'apolo-box-handle';
                        handle.dataset.apoloHandleId = id;
                        handle.setAttribute('role', 'button');
                        handle.setAttribute('aria-label', 'Redimensionar caja de dibujo');

                        const bar = document.createElement('div');
                        bar.className = 'apolo-box-handle-bar';

                        handle.appendChild(bar);
                        s.appendChild(handle);
                    }
                }
            }
            } finally {
                postProcessLease?.release();
            }

            const sectionInfo = ctx.getSectionInfo(el);
            if (sectionInfo) {
                el.dataset.apoloLineStart = String(sectionInfo.lineStart);
                el.dataset.apoloLineEnd = String(sectionInfo.lineEnd);
            } else {
                // Fallback: check closest ancestor with line data
                const parent = el.closest<HTMLElement>('[data-apolo-line-start]');
                if (parent) {
                    el.dataset.apoloLineStart = parent.dataset.apoloLineStart;
                    el.dataset.apoloLineEnd = parent.dataset.apoloLineEnd;
                } else {
                    // Fallback: check nearest preceding sibling with line data
                    let prev = el.previousElementSibling;
                    let found = false;
                    while (prev) {
                        if (prev instanceof HTMLElement && prev.dataset.apoloLineEnd) {
                            const end = parseInt(prev.dataset.apoloLineEnd, 10);
                            el.dataset.apoloLineStart = String(end + 1);
                            el.dataset.apoloLineEnd = String(end + 1);
                            found = true;
                            break;
                        }
                        prev = prev.previousElementSibling;
                    }
                    if (!found) {
                        // Fallback: check nearest following sibling with line data
                        let next = el.nextElementSibling;
                        while (next) {
                            if (next instanceof HTMLElement && next.dataset.apoloLineStart) {
                                const start = parseInt(next.dataset.apoloLineStart, 10);
                                const approx = String(Math.max(0, start - 1));
                                el.dataset.apoloLineStart = approx;
                                el.dataset.apoloLineEnd = approx;
                                break;
                            }
                            next = next.nextElementSibling;
                        }
                    }
                }
            }

            // Notify active controller on lazy section rendering in Reading mode
            this.controller?.onPreviewSectionRendered();
        });

        // Status bar item (Desktop + Mobile fallback)
        this.saveStatusBarItem = this.addStatusBarItem();
        this.saveStatusBarItem.setText('Apolo Canvas: Guardado');
        this.eventBus.on('save:status', (isSaving) => {
            if (this.saveStatusBarItem) {
                this.saveStatusBarItem.setText(this.failedSaves.size > 0 ? 'Apolo Canvas: guardado pendiente'
                    : isSaving ? 'Apolo Canvas: Guardando…' : 'Apolo Canvas: Guardado');
            }
        });

        this.eventBus.on('favorites:cycle', () => {
            const tool = this.controller ? this.controller.tools.getTool() : this.settings.toolState.activeTool;
            if (tool === 'eraser' || tool === 'lasso') {
                if (this.controller) {
                    this.controller.tools.setTool('pen');
                } else {
                    this.settings.toolState.activeTool = 'pen';
                }
                new Notice('Apolo: Pluma');
                return;
            }
            const count = this.controller ? this.controller.tools.getActiveToolFavoritesCount() : this.favorites.getActiveToolFavoritesCount();
            if (count < 2) {
                if (this.controller) {
                    this.controller.tools.toggleEstucheFavorites();
                }
            }
        });

        this.addSettingTab(new ApoloCanvasSettingsTab(this.app, this, this));
        const plugin = this;
        registerPluginCommands({
            app: this.app,
            manifest: this.manifest,
            persistence: this.persistence,
            favorites: this.favorites,
            get controller() { return plugin.controller; },
            get apnoteWorkspace() { return plugin.apnoteWorkspace; },
            get settings() { return plugin.settings; },
            get mountedFilePath() { return plugin.mountedFilePath; },
            get liveSyncClient() { return plugin.liveSync.liveSyncClient; },
            get liveSyncSession() { return plugin.liveSync.liveSyncSession; },
            addCommand: this.addCommand.bind(this),
            setPenInput: this.setPenInput.bind(this),
            setMouseDrawing: this.setMouseDrawing.bind(this),
            saveSettings: this.saveSettings.bind(this),
            saveNow: this.saveNow.bind(this),
            reviewLocalInk: this.reviewLocalInk.bind(this),
            disconnectGlobalLiveSync: this.liveSync.disconnectGlobalLiveSync.bind(this.liveSync),
            connectGlobalLiveSync: this.liveSync.connectGlobalLiveSync.bind(this.liveSync),
            copyLiveSyncPairingLink: this.liveSync.copyLiveSyncPairingLink.bind(this.liveSync),
            showLiveSyncStatusNotice: this.liveSync.showLiveSyncStatusNotice.bind(this.liveSync),
        });

        this.registerEvent(this.app.workspace.on('editor-change', (editor, info) => {
            for (const entry of this.leafControllers.values()) {
                if (entry.filePath === info.file?.path && entry.view.editor === editor) {
                    entry.controller.onEditorChange();
                }
            }
        }));

        // App closing / tab hiding / lifecycle hooks: ensure immediate flush of all pending ink data
        const flushOnHide = () => {
            if (this.isShuttingDown) return;
            for (const entry of this.leafControllers.values()) {
                entry.controller.prepareForSave();
            }
            void this.persistence.flush().catch(() => { /* reported per document */ });
        };
        this.registerDomEvent(window, 'beforeunload', flushOnHide);
        this.registerDomEvent(window, 'pagehide', flushOnHide);
        this.registerDomEvent(document, 'visibilitychange', () => {
            if (document.visibilityState === 'hidden') flushOnHide();
        });

        this.registerEditorExtension(createMarkdownLiveSyncExtension((cmView): MarkdownLiveSync | null => {
            if (!this.liveSync.liveSyncSession?.markdown) return null;
            if (this.liveSync.liveSyncViewCm === cmView) {
                return this.liveSync.liveSyncSession.markdown;
            }
            const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
            const activeCm = (activeView?.editor as any)?.cm as EditorView | undefined;
            if (activeView?.file?.path === this.mountedFilePath && activeCm === cmView) {
                this.liveSync.liveSyncViewCm = cmView;
                return this.liveSync.liveSyncSession.markdown;
            }
            return null;
        }));

        this.registerObsidianProtocolHandler('apolo-live-sync', (params) => {
            const hub = typeof params.hub === 'string' ? params.hub.trim() : '';
            const token = typeof params.token === 'string' ? params.token.trim() : '';
            if (!isValidHubUrl(hub) || !token) {
                new Notice('Live Sync: enlace de emparejamiento inválido.');
                return;
            }
            saveLocalLiveSyncConfig({ hubUrl: hub, token, autoConnect: true });
            new Notice('Live Sync emparejado. Conectando globalmente...');
            this.liveSync.connectGlobalLiveSync(true);
        });

        this.registerDomEvent(window, 'keydown', this.onKeyDown, true);
        const initialLiveCfg = loadLocalLiveSyncConfig();
        if (initialLiveCfg.autoConnect && isValidHubUrl(initialLiveCfg.hubUrl) && initialLiveCfg.token) {
            this.liveSync.connectGlobalLiveSync(true);
        }
        console.log('[ApoloCanvas] Ready: S-Pen input, editor overlay and .apnote satellite persistence enabled.');
    }

    onunload(): void {
        this.liveSync.disconnectGlobalLiveSync(true);
        this.recoveryModal?.close();
        this.apnoteWorkspace?.destroy();
        this.apnoteWorkspace = null;
        configureBoxRegistryResolver(null);
        configureBoxRegistryLeaseAcquirer(null);
        this.boxRegistries.clear();
        void this.flushAndDestroy();
        console.log('[ApoloCanvas] Unloaded.');
    }

    private showFirstTimeNoticeIfNeeded(): void {
        if (!this.settings.hasSeenHelpNotice) {
            this.settings.hasSeenHelpNotice = true;
            void this.saveSettings();
            new Notice(
                'Apolo Canvas: Toca otra vez la herramienta activa para abrir su estuche · Arrastra la barra por el asa para moverla.',
                9000,
            );
        }
    }

    async loadSettings(): Promise<void> {
        const saved = await this.loadData() as Partial<ApoloCanvasSettings> | null;
        const initialToolState = mergeWorkspaceToolState(saved?.toolState, {
            ...DEFAULT_WORKSPACE_TOOL_STATE,
            penEnabled: saved?.penInputEnabled ?? DEFAULT_WORKSPACE_TOOL_STATE.penEnabled,
            pen: {
                ...DEFAULT_WORKSPACE_TOOL_STATE.pen,
                color: saved?.defaultPenColor ?? DEFAULT_WORKSPACE_TOOL_STATE.pen.color,
                width: saved?.defaultPenWidth ?? DEFAULT_WORKSPACE_TOOL_STATE.pen.width,
                straightenLines: saved?.straightenLines ?? DEFAULT_WORKSPACE_TOOL_STATE.pen.straightenLines,
                palette: saved?.toolPalettes?.pen?.colors && saved.toolPalettes.pen.colors.length === 4
                    ? { colors: [...saved.toolPalettes.pen.colors], opacities: [...(saved.toolPalettes.pen.opacities ?? [100, 100, 100, 100])] }
                    : DEFAULT_WORKSPACE_TOOL_STATE.pen.palette,
            },
            highlighter: {
                ...DEFAULT_WORKSPACE_TOOL_STATE.highlighter,
                palette: saved?.toolPalettes?.highlighter?.colors && saved.toolPalettes.highlighter.colors.length === 4
                    ? { colors: [...saved.toolPalettes.highlighter.colors], opacities: [...(saved.toolPalettes.highlighter.opacities ?? [75, 75, 75, 75])] }
                    : DEFAULT_WORKSPACE_TOOL_STATE.highlighter.palette,
            },
            shape: {
                ...DEFAULT_WORKSPACE_TOOL_STATE.shape,
                palette: saved?.toolPalettes?.shape?.colors && saved.toolPalettes.shape.colors.length === 4
                    ? { colors: [...saved.toolPalettes.shape.colors], opacities: [...(saved.toolPalettes.shape.opacities ?? [100, 100, 100, 100])] }
                    : DEFAULT_WORKSPACE_TOOL_STATE.shape.palette,
            },
        });

        this.settings = {
            ...DEFAULT_SETTINGS,
            ...(saved ?? {}),
            toolState: initialToolState,
            favorites: saved?.favorites && saved.favorites.length === 4
                ? saved.favorites
                : [...DEFAULT_FAVORITES],
            toolPalettes: {
                pen: { ...initialToolState.pen.palette },
                highlighter: { ...initialToolState.highlighter.palette },
                shape: { ...initialToolState.shape.palette },
            },
        };
    }

    async saveSettings(): Promise<void> {
        await this.saveData(this.settings);
    }

    private toolStateSaveTimer: number | null = null;

    handleToolStateChange(state: WorkspaceToolState, sourceController?: CanvasController): void {
        this.settings.toolState = cloneWorkspaceToolState(state);
        this.settings.penInputEnabled = state.penEnabled;
        this.settings.defaultPenColor = state.pen.color;
        this.settings.defaultPenWidth = state.pen.width;
        this.settings.straightenLines = state.pen.straightenLines;
        this.settings.toolPalettes = {
            pen: { colors: [...state.pen.palette.colors], opacities: [...state.pen.palette.opacities] },
            highlighter: { colors: [...state.highlighter.palette.colors], opacities: [...state.highlighter.palette.opacities] },
            shape: { colors: [...state.shape.palette.colors], opacities: [...state.shape.palette.opacities] },
        };
        for (const entry of this.leafControllers.values()) {
            if (entry.mode === 'source' && entry.controller !== sourceController) {
                entry.controller.tools.applyWorkspaceToolState(this.settings.toolState, true);
            }
        }
        this.debouncedSaveSettings();
    }

    private debouncedSaveSettings(): void {
        if (this.toolStateSaveTimer !== null) {
            window.clearTimeout(this.toolStateSaveTimer);
        }
        this.toolStateSaveTimer = window.setTimeout(() => {
            this.toolStateSaveTimer = null;
            void this.saveSettings();
        }, 300);
    }

    applyWorkspaceToolStateToController(controller: CanvasController): void {
        if (this.settings.toolState) {
            controller.tools.applyWorkspaceToolState(this.settings.toolState, true);
        }
    }

    public syncActiveControllerToolState(): void {
        if (!this.settings.toolState) return;
        for (const entry of this.leafControllers.values()) {
            if (entry.mode === 'source') {
                entry.controller.tools.applyWorkspaceToolState(this.settings.toolState, true);
            }
        }
    }

    setAutoSaveDelay(value: number): void { this.persistence?.setDebounceMs(value); }
    setShapeRecognition(value: boolean): void {
        for (const entry of this.leafControllers.values()) {
            entry.controller.tools.setShapeRecognition(value);
        }
    }
    setStraightenLines(value: boolean): void {
        this.settings.straightenLines = value;
        if (this.settings.toolState) {
            this.settings.toolState.pen.straightenLines = value;
            this.settings.toolState.highlighter.straightenLines = value;
        }
        for (const entry of this.leafControllers.values()) {
            entry.controller.tools.setStraightenLines(value);
        }
        void this.saveSettings();
    }

    setPenInput(value: boolean): void {
        if (this.controller?.isBoxFocused) return;
        this.settings.penInputEnabled = value;
        if (this.settings.toolState) {
            this.settings.toolState.penEnabled = value;
        }
        for (const entry of this.leafControllers.values()) {
            entry.controller.tools.setPenEnabled(value);
        }
        void this.saveSettings();
    }

    setMouseDrawing(value: boolean): void {
        if (this.settings.enableMouseDrawing === value) return;
        this.settings.enableMouseDrawing = value;
        void this.remountActiveEditor();
    }

    private async reviewLocalInk(startup = false): Promise<void> {
        const recovery = this.persistence.recovery;
        if (!recovery || this.recoveryModal) return;
        try {
            if (startup && !(await recovery.list()).length) return;
            if (this.isShuttingDown || this.recoveryModal) return;
            this.recoveryModal = new InkRecoveryModal(this.app, recovery,
                path => this.handleExternalNoteChange(path),
                () => { this.recoveryModal = null; });
            this.recoveryModal.open();
        } catch (err) {
            console.error('[ApoloCanvas] Could not open local journal:', err);
            new Notice('Apolo Canvas: almacenamiento local de recuperación no disponible.', 0);
        }
    }

    private async saveNow(path?: string): Promise<void> {
        this.controller?.prepareForSave();
        try {
            await this.persistence.flush(path);
            new Notice('Apolo Canvas: tinta guardada');
        } catch {
            new Notice('Apolo Canvas: aún hay tinta pendiente de guardar.');
        }
    }

    private readonly onKeyDown = (event: KeyboardEvent): void => {
        if (!this.app.workspace.getActiveViewOfType(MarkdownView) || this.mountedMode !== 'source') return;
        const target = event.target;
        if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;

        // Quick toggle shortcut: Alt+P or Mod+Shift+P to freeze pen and switch to keyboard mode
        if ((event.altKey && event.key.toLowerCase() === 'p') ||
            ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'p')) {
            event.preventDefault();
            this.setPenInput(!this.settings.penInputEnabled);
            return;
        }

        // Undo (Ctrl+Z) and Redo (Ctrl+Shift+Z / Ctrl+Y)
        const isUndo = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !event.shiftKey;
        const isRedo = ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'z') ||
                       ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y');
        if (isUndo) {
            event.preventDefault();
            this.controller?.undo();
            return;
        }
        if (isRedo) {
            event.preventDefault();
            this.controller?.redo();
            return;
        }

        // While the paper owns input, keep typing shortcuts away from the underlying note.
        if (this.controller?.isBoxFocused) return;
        // Printable text key press -> switch to text editing mode automatically
        if (this.settings.penInputEnabled && !event.ctrlKey && !event.altKey && !event.metaKey && (event.key.length === 1 || event.key === 'Backspace' || event.key === 'Enter')) {
            const view = this.app.workspace.getActiveViewOfType(MarkdownView);
            if (view && view.getMode() === 'source' && view.editor) {
                this.setPenInput(false);
                view.editor.focus();
            }
        }
    };

    private async mountActiveEditor(force = false): Promise<void> {
        if (this.isShuttingDown) return;
        this.mountPromise = this.mountPromise.then(async () => {
            if (this.isShuttingDown) return;
            await this.doMountActiveEditor(force);
        }).catch((err) => {
            console.error('[ApoloCanvas] Error during mountActiveEditor:', err);
        });
        await this.mountPromise;
    }

    private resolveViewScroller(view: MarkdownView, mode: 'source' | 'preview'): HTMLElement | null {
        return mode === 'source'
            ? (view.contentEl.querySelector<HTMLElement>('.cm-scroller') ?? null)
            : (view.contentEl.querySelector<HTMLElement>('.markdown-preview-view')
                ?? ((view as any).previewMode?.containerEl as HTMLElement | undefined)?.querySelector<HTMLElement>('.markdown-preview-view')
                ?? null);
    }

    private ensureViewHeaderActions(view: MarkdownView): void {
        const container = view.contentEl.parentElement;
        if (container && !container.dataset.apoloActionsAdded) {
            container.dataset.apoloActionsAdded = 'true';
            view.addAction('git-fork', 'Apolo Canvas: Grafo local', () => {
                openLocalGraph(this.app);
            });
            view.addAction('file-down', 'Apolo Canvas: Exportar paquete portátil .apnote', () => {
                void this.apnoteWorkspace?.exportNoteAsPortablePackage(view.file);
            });
        }
    }

    private async doMountActiveEditor(force = false): Promise<void> {
        const generation = ++this.mountGeneration;
        const liveTargets = new Map<WorkspaceLeaf, {
            leaf: WorkspaceLeaf;
            view: MarkdownView;
            file: TFile;
            mode: 'source' | 'preview';
            scroller: HTMLElement;
        }>();
        let needsRetry = false;

        this.app.workspace.iterateAllLeaves((leaf) => {
            const view = leaf.view;
            if (!(view instanceof MarkdownView)) return;
            const file = view.file;
            const mode = view.getMode();
            if (!file || (mode !== 'source' && mode !== 'preview')) return;
            const scroller = this.resolveViewScroller(view, mode);
            if (!scroller || !scroller.isConnected) {
                if (view.contentEl?.isConnected) {
                    needsRetry = true;
                }
                return;
            }
            liveTargets.set(leaf, { leaf, view, file, mode, scroller });
        });

        // 1. Destroy controllers for closed, detached, non-Markdown, or changed leaves (never wiping other visible notes!)
        const inMemoryDocsByPath = new Map<string, PageDocument>();
        for (const [leaf, entry] of Array.from(this.leafControllers.entries())) {
            const target = liveTargets.get(leaf);
            const stillValid = Boolean(
                !force &&
                target &&
                entry.scroller === target.scroller &&
                entry.filePath === target.file.path &&
                entry.mode === target.mode &&
                entry.scroller.isConnected,
            );
            if (!stillValid) {
                if (target && entry.filePath === target.file.path) {
                    inMemoryDocsByPath.set(entry.filePath, entry.controller.getDocument());
                }
                await this.destroyLeafController(leaf);
            }
        }

        // 2. Mount controllers for all visible Markdown leaves that are not yet mounted
        const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
        const preferredActiveLeaf = activeView?.leaf && liveTargets.has(activeView.leaf)
            ? activeView.leaf
            : (this.activeLeaf && liveTargets.has(this.activeLeaf)
                ? this.activeLeaf
                : (liveTargets.keys().next().value ?? null));

        for (const [leaf, target] of liveTargets.entries()) {
            this.ensureViewHeaderActions(target.view);
            if (this.leafControllers.has(leaf)) continue;

            const { view, file, mode, scroller } = target;
            const pageId = file.path;
            const documentModel = inMemoryDocsByPath.get(file.path) ?? (await this.persistence.loadDocumentForNote(file));
            if (generation !== this.mountGeneration || !scroller.isConnected || view.getMode() !== mode || view.file?.path !== file.path) {
                continue;
            }

            const boxLease = this.boxRegistries.acquire(file);
            if (documentModel.boxes) {
                boxLease.registry.hydrateFromMetadata(documentModel.boxes);
            }
            const leafController = new CanvasController(
                scroller,
                view.editor,
                documentModel,
                file,
                pageId,
                this.persistence,
                {
                    boxRegistry: boxLease.registry,
                    releaseBoxRegistry: boxLease.release,
                    palmRejectionCooldownMs: this.settings.palmRejectionCooldownMs,
                    autoSaveDebounceMs: this.settings.autoSaveDebounceMs,
                    defaultPenColor: this.settings.defaultPenColor,
                    defaultPenWidth: this.settings.defaultPenWidth,
                    enabled: this.settings.penInputEnabled,
                    enableMouseDrawing: this.settings.enableMouseDrawing,
                    shapeRecognition: this.settings.shapeRecognition,
                    straightenLines: this.settings.straightenLines,
                    toolbarSlot: this.settings.toolbarSlot,
                    showSpenDebugHud: this.settings.showSpenDebugHud,
                    favorites: this.settings.favorites,
                    gridDensity: this.settings.gridDensity,
                    defaultBoxHeight: this.settings.defaultBoxHeight,
                    defaultBoxGridStyle: this.settings.defaultBoxGridStyle,
                    defaultBoxGridDensity: this.settings.defaultBoxGridDensity,
                    defaultBoxBorderOutline: this.settings.defaultBoxBorderOutline,
                    defaultBoxBgTheme: this.settings.defaultBoxBgTheme,
                    defaultBoxAccentColor: this.settings.defaultBoxAccentColor,
                    defaultBoxCustomBgColor: this.settings.defaultBoxCustomBgColor,
                    eventBus: this.eventBus,
                    app: this.app,
                    viewContainer: view.contentEl,
                    readonly: mode !== 'source',
                    onPenEnabledChange: (enabled: boolean) => {
                        this.settings.penInputEnabled = enabled;
                        void this.saveSettings();
                    },
                    onToggleStraighten: (enabled: boolean) => {
                        this.settings.straightenLines = enabled;
                        void this.saveSettings();
                        for (const entry of this.leafControllers.values()) {
                            entry.controller.tools.setStraightenLines(enabled);
                        }
                    },
                    onToolbarSlotChange: (slot: ToolbarSlot) => {
                        this.settings.toolbarSlot = slot;
                        void this.saveSettings();
                    },
                    onFavoritesChange: (favs: PenFavorite[]) => {
                        this.settings.favorites = favs;
                        void this.saveSettings();
                    },
                    onToggleFavorite: () => {
                        this.debouncedSaveSettings();
                    },
                    onApplyFavorite: (_preset: ToolFavoritePreset) => {
                        this.debouncedSaveSettings();
                    },
                    onDeleteFavorite: (_presetId: string) => {
                        this.debouncedSaveSettings();
                    },
                    onReorderFavorites: (_fromIndex: number, _toIndex: number) => {
                        this.debouncedSaveSettings();
                    },
                    toolState: this.settings.toolState,
                    onToolStateChange: (state: WorkspaceToolState) => {
                        this.handleToolStateChange(state, leafController);
                    },
                    toolPalettes: this.settings.toolPalettes,
                    onToolPalettesChange: (palettes) => {
                        this.settings.toolPalettes = palettes;
                        if (this.settings.favorites) {
                            palettes.pen.colors.forEach((col, idx) => {
                                if (this.settings.favorites[idx]) {
                                    this.settings.favorites[idx].color = col;
                                }
                            });
                        }
                        void this.saveSettings();
                    },
                },
            );

            this.leafControllers.set(leaf, {
                leaf,
                view,
                controller: leafController,
                scroller,
                filePath: file.path,
                mode,
            });

            if (mode === 'source') {
                this.applyWorkspaceToolStateToController(leafController);
            } else {
                leafController.syncPreviewSpacing();
            }

            requestAnimationFrame(() => {
                const mounted = this.leafControllers.get(leaf);
                if (mounted && mounted.controller === leafController && mounted.scroller === scroller) {
                    leafController.requestPaint();
                }
            });
            window.setTimeout(() => {
                const mounted = this.leafControllers.get(leaf);
                if (mounted && mounted.controller === leafController && mounted.scroller === scroller) {
                    leafController.requestPaint();
                }
            }, 80);
        }

        // 3. Update active leaf, show floating UI only on the active Markdown leaf, and sync Live Sync
        const prevActiveLeaf = this.activeLeaf;
        this.activeLeaf = preferredActiveLeaf && this.leafControllers.has(preferredActiveLeaf)
            ? preferredActiveLeaf
            : (this.leafControllers.keys().next().value ?? null);

        for (const [leaf, entry] of this.leafControllers.entries()) {
            entry.controller.setActiveSurface(leaf === this.activeLeaf);
        }

        this.apnoteWorkspace?.scheduleCloaking();

        const activeEntry = this.activeLeaf ? this.leafControllers.get(this.activeLeaf) : null;
        if (activeEntry && activeEntry.mode === 'source' && this.liveSync.liveSyncClient && activeEntry.view.file) {
            if (prevActiveLeaf !== this.activeLeaf || this.liveSync.liveSyncSession?.notePath !== activeEntry.filePath) {
                void this.liveSync.bindActiveNoteToLiveSync(activeEntry.view, activeEntry.view.file);
            }
        } else if (!activeEntry) {
            this.liveSync.detachActiveNoteLiveSync();
        }

        if (needsRetry) {
            window.setTimeout(() => {
                if (generation === this.mountGeneration && !this.isShuttingDown) {
                    void this.mountActiveEditor(force);
                }
            }, 50);
        }
    }

    private async remountActiveEditor(): Promise<void> {
        for (const entry of this.leafControllers.values()) {
            await entry.controller.flush();
        }
        await this.mountActiveEditor(true);
    }

    /** Reloads any mounted note views in-place when Syncthing updates its `.apolo/` or SVG files. */
    private async handleExternalNoteChange(mdPath: string): Promise<void> {
        if (this.isShuttingDown) return;
        const matchingEntries = Array.from(this.leafControllers.values()).filter(e => e.filePath === mdPath);
        if (matchingEntries.length === 0) return;
        // While Live Sync is connected for this note, in-memory CRDT state is authoritative;
        // reloading stale Syncthing files would cause stroke flicker and exit Focus mode.
        if (this.liveSync.liveSyncSession?.isConnected && this.liveSync.liveSyncSession.notePath === mdPath) return;
        if (matchingEntries.some(e => e.controller.isDrawing) || this.persistence.hasPendingFor(mdPath)) return;

        const file = this.app.vault.getAbstractFileByPath(mdPath);
        if (!(file instanceof TFile)) return;

        this.persistence.invalidateCache(mdPath);
        const nextDoc = await this.persistence.loadDocumentForNote(file);
        if (this.isShuttingDown || this.persistence.hasPendingFor(mdPath)) return;

        for (const entry of this.leafControllers.values()) {
            if (entry.filePath === mdPath && !entry.controller.isDrawing) {
                entry.controller.reloadDocument(nextDoc);
            }
        }
    }

    private async destroyLeafController(leaf: WorkspaceLeaf): Promise<void> {
        const entry = this.leafControllers.get(leaf);
        if (!entry) return;
        this.leafControllers.delete(leaf);
        if (this.activeLeaf === leaf) {
            this.liveSync.detachActiveNoteLiveSync();
            this.activeLeaf = null;
        }
        try {
            entry.controller.drawing.commitActiveStroke();
            await entry.controller.flush();
        } catch (error) {
            console.error('[ApoloCanvas] Final save failed:', error);
        } finally {
            entry.controller.destroy();
        }
    }

    private async destroyController(): Promise<void> {
        this.liveSync.detachActiveNoteLiveSync();
        for (const leaf of Array.from(this.leafControllers.keys())) {
            await this.destroyLeafController(leaf);
        }
        this.activeLeaf = null;
    }

    async updateGlobalBgTheme(newTheme: BoxBgTheme): Promise<void> {
        this.settings.defaultBoxBgTheme = newTheme;
        await this.saveSettings();

        // 1. Update BoxRegistryManager and trigger Live Preview update
        this.boxRegistries.updateAllBgThemes(newTheme);

        // 2. Update all mounted controllers
        for (const entry of this.leafControllers.values()) {
            entry.controller.boxes.updateDefaultBoxBgTheme(newTheme);
        }

        // 3. Immediately dispatch boxRegistryUpdateEffect to all open CM6 editor leaves
        try {
            this.app.workspace.iterateAllLeaves(leaf => {
                const cm = (leaf.view as any)?.editor?.cm;
                if (cm && typeof cm.dispatch === 'function') {
                    cm.dispatch({
                        effects: boxRegistryUpdateEffect.of(),
                    });
                }
            });
        } catch (err) {
            console.error('[ApoloCanvas] Failed to dispatch update effect to leaves:', err);
        }

        // 4. Update all DOM elements in workspace (Reading mode, CM views)
        try {
            this.app.workspace.iterateAllLeaves(leaf => {
                const leafFile = (leaf.view as any)?.file as TFile | undefined;
                const leafRegistry = leafFile ? this.boxRegistries.peek(leafFile) : undefined;
                const container = (leaf.view as any)?.containerEl as HTMLElement | undefined;
                if (!container) return;
                const spaceEls = container.querySelectorAll<HTMLElement>(
                    '.apolo-space, .apolo-space-block, .apolo-space-widget, [data-apolo-space], [data-apolo-space-id]',
                );
                for (const el of Array.from(spaceEls)) {
                    el.dataset.apoloBgTheme = newTheme;
                    const boxId = el.dataset.apoloSpaceId || el.dataset.apoloSpace;
                    const customBg = boxId ? leafRegistry?.getCustomBgColor(boxId) : null;
                    if (customBg) {
                        el.style.setProperty('background-color', customBg, 'important');
                    } else if (newTheme === 'pitch-black') {
                        el.style.setProperty('background-color', '#000000', 'important');
                    } else if (newTheme === 'graphite') {
                        el.style.setProperty('background-color', '#27272a', 'important');
                    } else if (newTheme === 'transparent') {
                        el.style.setProperty('background-color', 'transparent', 'important');
                    } else {
                        el.style.removeProperty('background-color');
                    }
                }
            });
        } catch {
            // ignore
        }
    }

    setDefaultBoxAccentColor(accent: BoxAccentColor): void {
        this.settings.defaultBoxAccentColor = accent;
        for (const entry of this.leafControllers.values()) {
            entry.controller.boxes.setDefaultBoxAccentColor(accent);
        }
    }

    setPalmRejectionCooldown(ms: number): void {
        this.settings.palmRejectionCooldownMs = ms;
        for (const entry of this.leafControllers.values()) {
            entry.controller.setPalmRejectionCooldown(ms);
        }
    }

    setSpenDebugHud(enabled: boolean): void {
        this.settings.showSpenDebugHud = enabled;
        for (const entry of this.leafControllers.values()) {
            entry.controller.setSpenDebugHud(enabled);
        }
    }

    updateCentralAssetsDir(nextDir: string, prevDir?: string): void {
        const cleanNext = normalizeCentralAssetsDir(nextDir);
        this.settings.centralAssetsDir = cleanNext;
        this.persistence?.setCentralAssetsDir(cleanNext);
        syncVaultUserIgnoreFilter(
            this.app.vault,
            cleanNext,
            this.settings.excludeCentralAssetsFromSearch,
            prevDir,
        );
        this.apnoteWorkspace?.scheduleCloaking();
    }

    private async flushAndDestroy(): Promise<void> {
        if (this.isShuttingDown) return;
        this.isShuttingDown = true;
        this.mountGeneration++;
        try {
            await this.destroyController();
            await this.persistence?.close();
        } catch (error) {
            console.error('[ApoloCanvas] Flush failed during unload:', error);
        } finally {
            for (const notice of this.failedSaves.values()) notice.hide();
            this.failedSaves.clear();
        }
    }
}
