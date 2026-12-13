import { LiveSyncCoordinator } from './sync/LiveSyncCoordinator.ts';
import { registerPluginCommands } from './plugin/PluginCommands.ts';
import { FavoriteOperations } from './plugin/FavoriteOperations.ts';

import { App, editorInfoField, editorLivePreviewField, MarkdownView, Notice, Plugin, PluginSettingTab, Setting, TFile } from 'obsidian';
import { EngineEventBus } from './core/events.ts';
import type { BoxAccentColor, BoxBgTheme, BoxGridStyle, PenFavorite, ToolbarSlot, WorkspaceToolState } from './core/types.ts';
import { DEFAULT_WORKSPACE_TOOL_STATE, cloneWorkspaceToolState, mergeWorkspaceToolState } from './core/types.ts';
import { createStrokeProfile, createShapeProfile, renameStrokeProfile, deleteStrokeProfile, renameShapeProfile, deleteShapeProfile, type ToolFavoritePreset } from './ui/favorites/FavoritesStore.ts';
import { CanvasController } from './engine/CanvasController.ts';
import { RecoveryJournal } from './io/RecoveryJournal.ts';
import { InkConflictError } from './io/InkWriteGuard.ts';
import { InkRecoveryModal } from './ui/InkRecoveryModal.ts';
import { PersistenceQueue, syncBoxPreviewSvg } from './io/PersistenceQueue.ts';
import { DEFAULT_CENTRAL_ASSETS_DIR, ensureCentralAssetsNoMedia, normalizeCentralAssetsDir, splitNotePath, syncVaultUserIgnoreFilter } from './io/ApnoteBundle.ts';
import { EditorView } from '@codemirror/view';
import { isValidHubUrl, loadLocalLiveSyncConfig, parsePairingInput, saveLocalLiveSyncConfig } from './sync/LiveSyncConfig.ts';

import { createMarkdownLiveSyncExtension, type MarkdownLiveSync } from './sync/MarkdownLiveSync.ts';
import { ApnoteWorkspaceCoordinator } from './io/ApnoteWorkspace.ts';
import { createDotsIcon, DEFAULT_FAVORITES } from './ui/theme.ts';
import { openLocalGraph } from './ui/LinkSuggestModal.ts';
import { BoxRegistry, BoxRegistryManager, boxRegistryUpdateEffect, createApoloSpaceExtension, isDuplicatePreviewSpaceElement, normalizeBoxId } from './editor/ApoloSpaceExtension.ts';
import { ColorPaletteManager } from './ui/settings/ColorPaletteManager.ts';

export interface ApoloCanvasSettings {
    defaultPenColor: string;
    defaultPenWidth: number;
    palmRejectionCooldownMs: number;
    autoSaveDebounceMs: number;
    penInputEnabled: boolean;
    enableMouseDrawing: boolean;
    shapeRecognition: boolean;
    straightenLines: boolean;
    toolState: WorkspaceToolState;
    toolbarSlot: ToolbarSlot;
    favorites: PenFavorite[];
    toolPalettes: Record<'pen' | 'highlighter' | 'shape', { colors: string[]; opacities: number[] }>;
    hasSeenHelpNotice: boolean;
    gridDensity: number;
    defaultBoxHeight: number;
    defaultBoxGridStyle: BoxGridStyle;
    defaultBoxGridDensity: number;
    defaultBoxBorderOutline: boolean;
    defaultBoxBgTheme: BoxBgTheme;
    defaultBoxCustomBgColor: string;
    defaultBoxAccentColor: BoxAccentColor;
    centralAssetsDir: string;
    excludeCentralAssetsFromSearch: boolean;
    showSpenDebugHud?: boolean;
}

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
    private controller: CanvasController | null = null;
    private mountedScroller: HTMLElement | null = null;
    private mountedFilePath = '';
    private mountedMode: 'source' | 'preview' | '' = '';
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
            setMountedFilePath: (path) => { this.mountedFilePath = path; },
            getCentralAssetsDir: () => this.settings.centralAssetsDir,
            onExternalNoteChanged: (mdPath) => {
                void this.handleExternalNoteChange(mdPath);
            },
            onNoteRenamed: (oldPath, newPath, renamedFile) => {
                this.boxRegistries.rename(oldPath, newPath, renamedFile);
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
                return file ? this.boxRegistries.getOrCreate(file) : null;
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
            const registry = sourcePath
                ? this.boxRegistries.getOrCreate(sourcePath)
                : new BoxRegistry(this.boxRegistries.getDefaultBgTheme());
            const sourceDoc = sourcePath
                ? (this.mountedFilePath === sourcePath
                    ? (this.controller?.getDocument() ?? this.persistence?.getDocument(sourcePath) ?? null)
                    : (this.persistence?.getDocument(sourcePath) ?? null))
                : null;
            for (const s of spaceCandidates) {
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

        this.addSettingTab(new ApoloCanvasSettingsTab(this.app, this));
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
            if (info.file?.path === this.mountedFilePath && info.editor === editor) this.controller?.onEditorChange();
        }));

        // App closing / tab hiding / lifecycle hooks: ensure immediate flush of all pending ink data
        const flushOnHide = () => {
            if (this.isShuttingDown) return;
            this.controller?.prepareForSave();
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

    handleToolStateChange(state: WorkspaceToolState): void {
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
        if (this.controller && this.settings.toolState) {
            this.controller.tools.applyWorkspaceToolState(this.settings.toolState, true);
        }
    }

    setAutoSaveDelay(value: number): void { this.persistence?.setDebounceMs(value); }
    setShapeRecognition(value: boolean): void { this.controller?.tools.setShapeRecognition(value); }
    setStraightenLines(value: boolean): void {
        this.settings.straightenLines = value;
        if (this.settings.toolState) {
            this.settings.toolState.pen.straightenLines = value;
            this.settings.toolState.highlighter.straightenLines = value;
        }
        this.controller?.tools.setStraightenLines(value);
        void this.saveSettings();
    }

    setPenInput(value: boolean): void {
        if (this.controller?.isBoxFocused) return;
        this.settings.penInputEnabled = value;
        if (this.settings.toolState) {
            this.settings.toolState.penEnabled = value;
        }
        this.controller?.tools.setPenEnabled(value);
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
        if (this.mountedMode !== 'source') return;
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

    private async doMountActiveEditor(force = false): Promise<void> {
        const generation = ++this.mountGeneration;
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        const file = view?.file;
        const mode = view?.getMode();

        if (!view || !file || (mode !== 'source' && mode !== 'preview')) {
            await this.destroyController();
            return;
        }

        // Add view header action icons once per view container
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

        const scroller = mode === 'source'
            ? (view.contentEl.querySelector<HTMLElement>('.cm-scroller') ?? null)
            : (view.contentEl.querySelector<HTMLElement>('.markdown-preview-view')
                ?? ((view as any).previewMode?.containerEl as HTMLElement | undefined)?.querySelector<HTMLElement>('.markdown-preview-view')
                ?? null);

        if (!scroller || !scroller.isConnected) {
            window.setTimeout(() => {
                if (generation === this.mountGeneration && this.app.workspace.getActiveViewOfType(MarkdownView) === view) {
                    void this.mountActiveEditor(force);
                }
            }, 50);
            return;
        }

        if (!force && this.controller && this.mountedScroller === scroller && this.mountedFilePath === file.path && this.mountedMode === mode) {
            return;
        }

        const inMemoryDoc = (this.controller && this.mountedFilePath === file.path) ? this.controller.getDocument() : null;
        await this.destroyController();
        const pageId = file.path;

        const documentModel = inMemoryDoc ?? (await this.persistence.loadDocumentForNote(file));
        if (generation !== this.mountGeneration || this.app.workspace.getActiveFile()?.path !== file.path || !scroller.isConnected || view.getMode() !== mode) {
            return;
        }

        const boxLease = this.boxRegistries.acquire(file);
        this.controller = new CanvasController(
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
                    this.controller?.tools.setStraightenLines(enabled);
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
                    this.handleToolStateChange(state);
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

        this.mountedScroller = scroller;
        this.mountedFilePath = file.path;
        this.mountedMode = mode;
        this.apnoteWorkspace?.scheduleCloaking();

        if (mode === 'source') {
            this.applyWorkspaceToolStateToController(this.controller);
            if (this.liveSync.liveSyncClient) {
                void this.liveSync.bindActiveNoteToLiveSync(view, file);
            }
        }

        if (mode === 'preview') {
            this.controller.syncPreviewSpacing();
        }

        requestAnimationFrame(() => {
            if (this.controller && this.mountedScroller === scroller && this.mountedMode === mode) {
                this.controller.requestPaint();
            }
        });
        window.setTimeout(() => {
            if (this.controller && this.mountedScroller === scroller && this.mountedMode === mode) {
                this.controller.requestPaint();
            }
        }, 80);
    }

    private async remountActiveEditor(): Promise<void> {
        await this.controller?.flush();
        await this.mountActiveEditor(true);
    }

    /** Reloads the currently mounted note's ink in-place when Syncthing updates its `.apolo/` or SVG files. */
    private async handleExternalNoteChange(mdPath: string): Promise<void> {
        if (this.isShuttingDown || this.mountedFilePath !== mdPath) return;
        // While Live Sync is connected for this note, in-memory CRDT state is authoritative;
        // reloading stale Syncthing files would cause stroke flicker and exit Focus mode.
        if (this.liveSync.liveSyncSession?.isConnected && this.liveSync.liveSyncSession.notePath === mdPath) return;
        if (this.controller?.isDrawing || this.persistence.hasPendingFor(mdPath)) return;

        const file = this.app.vault.getAbstractFileByPath(mdPath);
        if (!(file instanceof TFile)) return;

        this.persistence.invalidateCache(mdPath);
        const nextDoc = await this.persistence.loadDocumentForNote(file);
        if (this.isShuttingDown || this.mountedFilePath !== mdPath || !this.controller) return;
        if (this.controller.isDrawing || this.persistence.hasPendingFor(mdPath)) return;

        this.controller.reloadDocument(nextDoc);
    }

    private async destroyController(): Promise<void> {
        this.liveSync.detachActiveNoteLiveSync();
        if (this.controller) {
            const current = this.controller;
            this.controller = null;
            try {
                current.drawing.commitActiveStroke();
                await current.flush();
            } catch (error) {
                console.error('[ApoloCanvas] Final save failed:', error);
            } finally {
                current.destroy();
            }
        }
        this.mountedScroller = null;
        this.mountedFilePath = '';
        this.mountedMode = '';
    }

    async updateGlobalBgTheme(newTheme: BoxBgTheme): Promise<void> {
        this.settings.defaultBoxBgTheme = newTheme;
        await this.saveSettings();

        // 1. Update BoxRegistryManager and trigger Live Preview update
        this.boxRegistries.updateAllBgThemes(newTheme);

        // 2. Update active controller if mounted
        if (this.controller) {
            this.controller.boxes.updateDefaultBoxBgTheme(newTheme);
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
        if (this.controller) {
            this.controller.boxes.setDefaultBoxAccentColor(accent);
        }
    }

    setPalmRejectionCooldown(ms: number): void {
        this.settings.palmRejectionCooldownMs = ms;
        this.controller?.setPalmRejectionCooldown(ms);
    }

    setSpenDebugHud(enabled: boolean): void {
        this.settings.showSpenDebugHud = enabled;
        this.controller?.setSpenDebugHud(enabled);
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

class ApoloCanvasSettingsTab extends PluginSettingTab {
    private readonly plugin: ApoloCanvasPlugin;
    private colorPaletteManager?: ColorPaletteManager;

    constructor(app: App, plugin: ApoloCanvasPlugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    override hide(): void {
        super.hide();
        this.colorPaletteManager?.destroy();
        this.colorPaletteManager = undefined;
    }

    display(): void {
        const { containerEl } = this;
        containerEl.empty();
        containerEl.createEl('h2', { text: 'Apolo Canvas' });

        new Setting(containerEl)
            .setName('Posición de la barra')
            .setDesc('Ranura inicial donde se acopla la barra flotante.')
            .addDropdown(dd => dd
                .addOption('tc', 'Arriba centro (horizontal)')
                .addOption('tl', 'Arriba izquierda (horizontal)')
                .addOption('tr', 'Arriba derecha (horizontal)')
                .addOption('ml', 'Borde izquierdo (vertical)')
                .addOption('mr', 'Borde derecho (vertical)')
                .addOption('bc', 'Abajo centro (horizontal)')
                .addOption('bl', 'Abajo izquierda (horizontal)')
                .addOption('br', 'Abajo derecha (horizontal)')
                .setValue(this.plugin.settings.toolbarSlot)
                .onChange(async value => {
                    this.plugin.settings.toolbarSlot = value as ToolbarSlot;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Color por defecto de la pluma')
            .addColorPicker(color => color
                .setValue(this.plugin.settings.defaultPenColor)
                .onChange(async value => {
                    this.plugin.settings.defaultPenColor = value;
                    if (this.plugin.settings.toolState) {
                        this.plugin.settings.toolState.pen.color = value;
                    }
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Grosor por defecto')
            .addSlider(slider => slider
                .setLimits(1, 12, 0.5)
                .setValue(this.plugin.settings.defaultPenWidth)
                .setDynamicTooltip()
                .onChange(async value => {
                    this.plugin.settings.defaultPenWidth = value;
                    if (this.plugin.settings.toolState) {
                        this.plugin.settings.toolState.pen.width = value;
                    }
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Rechazo de palma S-Pen')
            .setDesc('Milisegundos de enfriamiento tras contacto del lápiz en que los toques de los dedos se ignoran.')
            .addSlider(slider => slider
                .setLimits(100, 1000, 25)
                .setValue(this.plugin.settings.palmRejectionCooldownMs)
                .setDynamicTooltip()
                .onChange(async value => {
                    this.plugin.setPalmRejectionCooldown(value);
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Demora de autoguardado')
            .addSlider(slider => slider
                .setLimits(100, 2000, 100)
                .setValue(this.plugin.settings.autoSaveDebounceMs)
                .setDynamicTooltip()
                .onChange(async value => {
                    this.plugin.settings.autoSaveDebounceMs = value;
                    this.plugin.setAutoSaveDelay(value);
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Modo lápiz activo')
            .setDesc('Permite dibujar directamente con el S-Pen sobre la nota.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.penInputEnabled)
                .onChange(async value => {
                    this.plugin.settings.penInputEnabled = value;
                    this.plugin.setPenInput(value);
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Dibujo con ratón en escritorio')
            .setDesc('Permite dibujar usando el ratón además del S-Pen / stylus.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.enableMouseDrawing)
                .onChange(async value => {
                    this.plugin.setMouseDrawing(value);
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Hold-to-snap (Formas automáticas)')
            .setDesc('Al mantener quieto el lápiz ~360 ms al final del trazo, se convierte en una forma editable (línea, flecha, rectángulo, elipse, triángulo o diamante).')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.shapeRecognition)
                .onChange(async value => {
                    this.plugin.settings.shapeRecognition = value;
                    this.plugin.setShapeRecognition(value);
                    await this.plugin.saveSettings();
                }));

        containerEl.createEl('h3', { text: 'Perfiles de Favoritos' });

        new Setting(containerEl)
            .setName('Sincronizar perfiles de favoritos (Lápices y Formas)')
            .setDesc('Al cambiar de perfil de favoritos en Lápices o Marcadores, cambia automáticamente al perfil equivalente en Formas.')
            .addToggle(toggle => toggle
                .setValue(Boolean(this.plugin.settings.toolState?.syncFavoriteProfiles))
                .onChange(async value => {
                    this.plugin.favorites.toggleSyncFavoriteProfiles(value);
                    await this.plugin.saveSettings();
                }));

        const renderProfileSection = (
            heading: string,
            profiles: Array<{ id: string; name: string }>,
            addLabel: string,
            placeholder: string,
            onRename: (id: string, val: string) => Promise<boolean>,
            onDelete: (id: string) => Promise<boolean>,
            onCreate: (name: string) => Promise<void>,
        ) => {
            containerEl.createEl('h4', { text: heading });
            const canDelete = profiles.length > 1;
            profiles.forEach((prof) => {
                const setting = new Setting(containerEl)
                    .addText(text => text.setValue(prof.name).setPlaceholder('Nombre del perfil').onChange(async val => { await onRename(prof.id, val); }))
                    .addExtraButton(btn => btn
                        .setIcon('trash')
                        .setTooltip(canDelete ? 'Eliminar perfil' : 'No se puede eliminar el único perfil')
                        .setDisabled(!canDelete)
                        .onClick(async () => { if (canDelete) { await onDelete(prof.id); this.display(); } }));
                setting.settingEl.style.borderTop = 'none';
                setting.settingEl.style.padding = '4px 0';
            });
            let newName = '';
            new Setting(containerEl)
                .setName(addLabel)
                .addText(text => text.setPlaceholder(placeholder).onChange(val => { newName = val; }))
                .addButton(btn => btn.setButtonText('+ Añadir').setCta().onClick(async () => {
                    await onCreate(newName.trim() || 'Nuevo perfil');
                    newName = '';
                    this.display();
                }));
        };

        renderProfileSection(
            'Perfiles de Trazos (Plumas y Marcadores)',
            this.plugin.favorites.getStrokeFavoriteProfiles(),
            'Añadir perfil de trazos',
            'Ej: Matemáticas',
            (id, val) => this.plugin.favorites.renameStrokeProfile(id, val),
            (id) => this.plugin.favorites.deleteStrokeProfile(id),
            (name) => this.plugin.favorites.createStrokeProfile(name),
        );
        renderProfileSection(
            'Perfiles de Formas',
            this.plugin.favorites.getShapeFavoriteProfiles(),
            'Añadir perfil de formas',
            'Ej: Diagramas',
            (id, val) => this.plugin.favorites.renameShapeProfile(id, val),
            (id) => this.plugin.favorites.deleteShapeProfile(id),
            (name) => this.plugin.favorites.createShapeProfile(name),
        );

        this.colorPaletteManager?.destroy();
        this.colorPaletteManager = new ColorPaletteManager(this.plugin);
        const paletteContainer = containerEl.createDiv();
        this.colorPaletteManager.render(paletteContainer);

        containerEl.createEl('h3', { text: 'Cajas de Dibujo (Canvas)' });

        new Setting(containerEl)
            .setName('Altura inicial por defecto')
            .setDesc('Altura en píxeles al insertar un nuevo canvas debajo del bloque activo.')
            .addText(text => text
                .setPlaceholder('280')
                .setValue(String(this.plugin.settings.defaultBoxHeight || 280))
                .onChange(async value => {
                    const num = parseInt(value, 10);
                    if (!isNaN(num) && num >= 120 && num <= 3000) {
                        this.plugin.settings.defaultBoxHeight = num;
                        await this.plugin.saveSettings();
                    }
                }));

        new Setting(containerEl)
            .setName('Estilo de rejilla por defecto')
            .setDesc('Patrón de fondo para nuevas cajas de dibujo.')
            .addDropdown(dd => dd
                .addOption('dots', 'Puntos (Dots)')
                .addOption('grid', 'Cuadrícula (Grid)')
                .addOption('ruled', 'Rayas horizontales (Ruled)')
                .addOption('none', 'En blanco (Sin rejilla)')
                .setValue(this.plugin.settings.defaultBoxGridStyle || 'dots')
                .onChange(async value => {
                    this.plugin.settings.defaultBoxGridStyle = value as BoxGridStyle;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Densidad de la rejilla por defecto')
            .setDesc('Número de divisiones relativas al ancho de la columna (ancho / N).')
            .addDropdown(dd => dd
                .addOption('40', 'Fina (40 divisiones)')
                .addOption('32', 'Normal (32 divisiones)')
                .addOption('24', 'Amplia (24 divisiones)')
                .setValue(String(this.plugin.settings.defaultBoxGridDensity || 32))
                .onChange(async value => {
                    this.plugin.settings.defaultBoxGridDensity = parseInt(value, 10);
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Tema de fondo por defecto')
            .setDesc('Color y apariencia del fondo de las cajas de dibujo (afecta a todos los canvas retroactivamente).')
            .addDropdown(dd => dd
                .addOption('default', 'Gris oscuro (#1f1f21)')
                .addOption('pitch-black', 'Negro puro (#000000 - OLED)')
                .addOption('graphite', 'Gris grafito (#27272a)')
                .addOption('transparent', 'Transparente (Sin fondo)')
                .setValue(this.plugin.settings.defaultBoxBgTheme || 'default')
                .onChange(async value => {
                    await this.plugin.updateGlobalBgTheme(value as BoxBgTheme);
                }));

        new Setting(containerEl)
            .setName('Color de fondo personalizado (Opcional)')
            .setDesc('Color hexadecimal si deseas un tono específico en lugar de los predefinidos (ej. #18181b).')
            .addText(text => text
                .setPlaceholder('#1f1f21')
                .setValue(this.plugin.settings.defaultBoxCustomBgColor || '')
                .onChange(async value => {
                    this.plugin.settings.defaultBoxCustomBgColor = value.trim();
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Color de acento lateral por defecto')
            .setDesc('Franja de color identificativa en el borde izquierdo de la caja (solo para nuevos espacios).')
            .addDropdown(dd => dd
                .addOption('purple', 'Morado (#a98bff)')
                .addOption('blue', 'Azul (#3b82f6)')
                .addOption('emerald', 'Esmeralda (#10b981)')
                .addOption('amber', 'Ámbar (#f59e0b)')
                .addOption('coral', 'Coral (#f43f5e)')
                .addOption('neutral', 'Gris neutro')
                .addOption('none', 'Desactivado (Sin barra)')
                .setValue(this.plugin.settings.defaultBoxAccentColor || 'purple')
                .onChange(async value => {
                    this.plugin.setDefaultBoxAccentColor(value as BoxAccentColor);
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Contorno exterior (Borde de 1px)')
            .setDesc('Activa un sutil borde perimetral de 1px alrededor de toda la tarjeta además del acento izquierdo.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.defaultBoxBorderOutline ?? false)
                .onChange(async value => {
                    this.plugin.settings.defaultBoxBorderOutline = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Diagnóstico de eventos S-Pen en pantalla')
            .setDesc('Muestra eventos, FPS, latencia de software y memoria estimada. Usa «Diagnóstico · Ver y copiar informe» antes de cambiar de nota.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.showSpenDebugHud ?? false)
                .onChange(async value => {
                    this.plugin.setSpenDebugHud(value);
                    await this.plugin.saveSettings();
                }));

        containerEl.createEl('h3', { text: 'Almacenamiento y Compatibilidad (v2)' });

        let pendingAssetsDir = this.plugin.settings.centralAssetsDir || DEFAULT_CENTRAL_ASSETS_DIR;
        new Setting(containerEl)
            .setName('Carpeta central de SVGs')
            .setDesc('Carpeta única en la raíz del vault donde se guardan los SVGs de respaldo de las cajas de dibujo (por defecto: _apolo_assets).')
            .addText(text => {
                text.setPlaceholder(DEFAULT_CENTRAL_ASSETS_DIR)
                    .setValue(pendingAssetsDir)
                    .onChange(value => {
                        pendingAssetsDir = value;
                    });
                text.inputEl.addEventListener('blur', () => {
                    void (async () => {
                        const prevDir = this.plugin.settings.centralAssetsDir;
                        const nextDir = normalizeCentralAssetsDir(pendingAssetsDir);
                        if (nextDir !== pendingAssetsDir) {
                            text.setValue(nextDir);
                        }
                        if (nextDir === prevDir) return;
                        this.plugin.settings.centralAssetsDir = nextDir;
                        this.plugin.updateCentralAssetsDir(nextDir, prevDir);
                        await this.plugin.saveSettings();
                        await ensureCentralAssetsNoMedia(this.plugin.app.vault, nextDir);
                    })();
                });
            });

        new Setting(containerEl)
            .setName('Excluir carpeta de SVGs de búsqueda y grafo')
            .setDesc('Añade automáticamente la carpeta central de SVGs a "Archivos excluidos" (userIgnoreFilters) de Obsidian para que no aparezcan en el buscador, Quick Switcher, grafo ni autocompletado [[, manteniendo el renderizado nativo de embeds.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.excludeCentralAssetsFromSearch ?? true)
                .onChange(async value => {
                    this.plugin.settings.excludeCentralAssetsFromSearch = value;
                    await this.plugin.saveSettings();
                    syncVaultUserIgnoreFilter(
                        this.plugin.app.vault,
                        this.plugin.settings.centralAssetsDir,
                        value,
                    );
                }));

        containerEl.createEl('h3', { text: 'Live Sync sobre Tailscale (Global · Tinta + Markdown)' });
        containerEl.createEl('p', {
            text: 'Configuración local por dispositivo (localStorage). Nunca se guarda en data.json ni se sincroniza por Syncthing.',
            cls: 'setting-item-description',
        });

        const liveCfg = loadLocalLiveSyncConfig();

        new Setting(containerEl)
            .setName('Conexión global permanente')
            .setDesc('Se conecta automáticamente al abrir Obsidian y cambia de sala al instante cuando cambias de nota.')
            .addToggle(toggle => toggle
                .setValue(liveCfg.autoConnect)
                .onChange(value => {
                    saveLocalLiveSyncConfig({ autoConnect: value });
                    if (value) this.plugin.liveSync.connectGlobalLiveSync(false);
                    else this.plugin.liveSync.disconnectGlobalLiveSync(false);
                }));

        new Setting(containerEl)
            .setName('Sincronizar texto Markdown en vivo (Yjs)')
            .setDesc('Transmite cada tecla e inserción de cajas en tiempo real por el mismo WebSocket de Tailscale.')
            .addToggle(toggle => toggle
                .setValue(liveCfg.syncMarkdown)
                .onChange(value => {
                    saveLocalLiveSyncConfig({ syncMarkdown: value });
                }));

        new Setting(containerEl)
            .setName('Preferir rol de Escritor (evita conflictos Syncthing)')
            .setDesc('Solo el Escritor (recomendado: PC) persiste tinta y Markdown al vault durante la sesión; los demás colaboran sin generar archivos .sync-conflict.')
            .addToggle(toggle => toggle
                .setValue(liveCfg.preferWriter)
                .onChange(value => {
                    saveLocalLiveSyncConfig({ preferWriter: value });
                }));

        let pairPasteValue = '';
        new Setting(containerEl)
            .setName('Emparejamiento en 1 paso')
            .setDesc('Pega el enlace obsidian://apolo-live-sync?... o cópialo desde el PC para configurar otro dispositivo.')
            .addText(text => text
                .setPlaceholder('obsidian://apolo-live-sync?hub=...&token=...')
                .onChange(v => { pairPasteValue = v; }))
            .addButton(btn => btn
                .setButtonText('Aplicar')
                .onClick(() => {
                    const parsed = parsePairingInput(pairPasteValue);
                    if (!parsed) {
                        new Notice('Enlace de emparejamiento inválido.');
                        return;
                    }
                    saveLocalLiveSyncConfig({ hubUrl: parsed.hubUrl, token: parsed.token, autoConnect: true });
                    this.plugin.liveSync.connectGlobalLiveSync(false);
                    this.display();
                }))
            .addButton(btn => btn
                .setButtonText('Copiar enlace')
                .onClick(() => { void this.plugin.liveSync.copyLiveSyncPairingLink(); }));

        new Setting(containerEl)
            .setName('URL del Hub WebSocket')
            .setDesc('Recomendado con TLS: wss://aless.taild96df4.ts.net/apolo-sync')
            .addText(text => text
                .setPlaceholder('wss://aless.taild96df4.ts.net/apolo-sync')
                .setValue(liveCfg.hubUrl)
                .onChange(value => {
                    saveLocalLiveSyncConfig({ hubUrl: value });
                }));

        new Setting(containerEl)
            .setName('Token de sesión del Hub')
            .setDesc('Debe coincidir en todos los dispositivos conectados al mismo Hub.')
            .addText(text => {
                text.inputEl.type = 'password';
                text.setPlaceholder('Token secreto del Hub')
                    .setValue(liveCfg.token)
                    .onChange(value => {
                        saveLocalLiveSyncConfig({ token: value });
                    });
            });

        new Setting(containerEl)
            .setName('Nombre de este dispositivo')
            .setDesc(`Identificador local: ${liveCfg.deviceId}`)
            .addText(text => text
                .setPlaceholder('Galaxy Tab S10 / PC Windows')
                .setValue(liveCfg.deviceName)
                .onChange(value => {
                    saveLocalLiveSyncConfig({ deviceName: value });
                }));
    }
}
