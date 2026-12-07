import type { App, TFile } from 'obsidian';
import type {
    BoxAccentColor,
    BoxBgTheme,
    BoxGridStyle,
    BoxMetadata,
    CanvasElement,
    LayoutHint,
    PageDocument,
    Point,
    StrokeElement,
} from '../core/types.ts';
import { BoxRegistry } from '../core/BoxRegistry.ts';
import { normalizeBoxId, parseApoloSpaceBlock, parseApoloSpaceHtml } from '../editor/ApoloSpaceExtension.ts';
import { getPenPlugin, type PenSvgOutput } from '../engine/pens/index.ts';
import {
    clearDanglingBindings,
    getShapePlugin,
    sanitizeLoadedShapeElement,
    shapeElementStyle,
    shapeElementToGeometry,
} from '../engine/shapes/index.ts';
import { createSvgFromMarkup, isDarkTheme } from '../ui/theme.ts';
import {
    createApnoteManifest,
    createApoloManifestV2,
    DEFAULT_CENTRAL_ASSETS_DIR,
    deleteNoteSatellites,
    discoverBoxSvgPaths,
    ensureCentralAssetsNoMedia,
    ensureDirectory,
    ensureNoMediaFile,
    generateNoteId,
    getApnoteTriggerPath,
    getBoxSvgPath,
    getCentralBoxSvgPath,
    getGlobalInkPath,
    getLocalApoloDir,
    getV2GlobalInkPath,
    getV2ManifestPath,
    isSatelliteFile,
    normalizeCentralAssetsDir,
    normalizeVaultNotePath,
    parseApnoteManifest,
    parseApoloManifestV2,
    parseCentralBoxSvgFilename,
    parseSatelliteFilename,
    registerKnownApnote,
    resolveMdFromTrigger,
    sanitizeBoxId,
    serializeApnoteManifest,
    serializeApoloManifestV2,
    splitNotePath,
    syncAtomicRename,
    unregisterKnownApnote,
} from './ApnoteBundle.ts';

export {
    getApnoteTriggerPath,
    getBoxSvgPath,
    getGlobalInkPath,
    isSatelliteFile,
    normalizeVaultNotePath,
    resolveMdFromTrigger,
    sanitizeBoxId,
};

/** Feeds a string into a running 32-bit FNV-1a accumulator. */
function fnv1aUpdate(hash: number, input: string): number {
    let h = hash;
    for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

export interface BoxRecord {
    boxId: string;
    height: number;
    lastTop?: number;
    gridVisible?: boolean;
    gridStyle?: BoxGridStyle;
    gridDensity?: number;
    snapToGrid?: boolean;
    bgTheme?: BoxBgTheme;
    customBgColor?: string;
    accentColor?: BoxAccentColor;
    borderOutline?: boolean;
    updatedAt: number;
    elements: CanvasElement[];
}

export interface NoteRecord {
    notePath: string;
    updatedAt: number;
    elements: CanvasElement[];
    layoutHint?: LayoutHint;
}

function escapeRegExpLiteral(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface FallbackEmbedSyncOptions {
    /** Stable v2 note ID. When provided, emits `![[<assetsDir>/<noteId>.<safeBoxId>.svg]]`. */
    noteId?: string;
    /** Vault-relative central SVG assets folder (defaults to `_apolo_assets`). */
    assetsDir?: string;
}

/**
 * Ensures every `apolo-space` block in `markdown` has an adjacent standard Obsidian embed
 * (`![[<assetsDir>/<noteId>.<safeBoxId>.svg]]` in v2, or `![[<BaseName>.<safeBoxId>.svg]]` in v1)
 * for native rendering when the plugin is disabled, and removes stale or duplicate fallback embeds.
 */
export function syncMarkdownFallbackEmbeds(
    markdown: string,
    baseName: string,
    activeBoxIds?: ReadonlySet<string>,
    options?: FallbackEmbedSyncOptions,
): string {
    if (!markdown || !baseName) return markdown;
    const eol = markdown.includes('\r\n') ? '\r\n' : '\n';
    const lines = markdown.split(/\r?\n/);
    const escapedBase = escapeRegExpLiteral(baseName);
    const cleanAssetsDir = options?.noteId ? normalizeCentralAssetsDir(options.assetsDir) : '';
    const legacyBoxEmbedRegex = new RegExp(
        `^\\s*!\\[\\[\\.?${escapedBase}\\.([A-Za-z0-9_-]+)\\.svg(?:\\|[^\\]]*)?\\]\\]\\s*$`,
    );
    const centralBoxEmbedRegex = /^\s*!\[\[[^\]\r\n/]+(?:\/[^\]\r\n/]+)*\/n_[A-Za-z0-9_-]{6,32}\.([A-Za-z0-9_-]+)\.svg(?:\|[^\]]*)?\]\]\s*$/;

    const matchAnyBoxEmbed = (line: string): string | null => {
        const centralMatch = line.match(centralBoxEmbedRegex);
        if (centralMatch) return centralMatch[1];
        const legacyMatch = line.match(legacyBoxEmbedRegex);
        if (legacyMatch) return legacyMatch[1];
        return null;
    };

    const activeSafeIds = new Set<string>();
    if (activeBoxIds) {
        for (const id of activeBoxIds) {
            activeSafeIds.add(sanitizeBoxId(id));
        }
    }

    // Pre-scan all box IDs present in markdown blocks
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/^\s*```apolo-space\b/i.test(line)) {
            let end = i + 1;
            const body: string[] = [];
            while (end < lines.length && !/^\s*```\s*$/.test(lines[end])) {
                body.push(lines[end]);
                end++;
            }
            const parsed = parseApoloSpaceBlock(body.join('\n'));
            if (parsed.id) activeSafeIds.add(sanitizeBoxId(parsed.id));
            i = end;
            continue;
        }
        if (line.includes('data-apolo-space')) {
            const parsed = parseApoloSpaceHtml(line);
            if (parsed?.id) activeSafeIds.add(sanitizeBoxId(parsed.id));
        }
    }

    const out: string[] = [];
    const emittedEmbeds = new Set<string>();
    const emittedSpaceIds = new Set<string>();
    let inOtherCodeBlock = false;
    let otherFence = '';

    const skipDuplicateAdjacentEmbed = (blockEndIndex: number, rawId: string): number => {
        if (!rawId) return blockEndIndex;
        const safeId = sanitizeBoxId(rawId);
        let lookahead = blockEndIndex + 1;
        while (lookahead < lines.length && lines[lookahead].trim() === '') {
            lookahead++;
        }
        if (lookahead < lines.length) {
            const matchedBoxId = matchAnyBoxEmbed(lines[lookahead]);
            if (matchedBoxId === safeId) {
                return lookahead;
            }
        }
        return blockEndIndex;
    };

    const emitFallbackEmbedAfterBlock = (blockEndIndex: number, rawId: string): number => {
        if (!rawId) return blockEndIndex;
        const safeId = sanitizeBoxId(rawId);
        const expectedEmbed = options?.noteId
            ? `![[${cleanAssetsDir}/${options.noteId}.${safeId}.svg]]`
            : `![[${baseName}.${safeId}.svg]]`;
        let lookahead = blockEndIndex + 1;
        while (lookahead < lines.length && lines[lookahead].trim() === '') {
            lookahead++;
        }
        let consumedEnd = blockEndIndex;
        if (lookahead < lines.length) {
            const matchedBoxId = matchAnyBoxEmbed(lines[lookahead]);
            if (matchedBoxId === safeId) {
                consumedEnd = lookahead;
            }
        }
        // Blank line terminates any preceding HTML block (CommonMark Type 6) so the embed parses cleanly
        out.push('', expectedEmbed);
        emittedEmbeds.add(safeId);
        if (consumedEnd + 1 < lines.length && lines[consumedEnd + 1].trim() !== '') {
            out.push('');
        }
        return consumedEnd;
    };

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        if (inOtherCodeBlock) {
            out.push(line);
            if (new RegExp(`^\\s*${escapeRegExpLiteral(otherFence)}\\s*$`).test(line)) {
                inOtherCodeBlock = false;
                otherFence = '';
            }
            continue;
        }

        if (/^\s*```apolo-space\b/i.test(line)) {
            const body: string[] = [];
            const blockLines: string[] = [line];
            let j = i + 1;
            while (j < lines.length && !/^\s*```\s*$/.test(lines[j])) {
                body.push(lines[j]);
                blockLines.push(lines[j]);
                j++;
            }
            if (j < lines.length) {
                blockLines.push(lines[j]);
            }
            const parsed = parseApoloSpaceBlock(body.join('\n'));
            if (parsed.id && emittedSpaceIds.has(parsed.id)) {
                i = skipDuplicateAdjacentEmbed(j, parsed.id);
                continue;
            }
            if (parsed.id) {
                emittedSpaceIds.add(parsed.id);
            }
            out.push(...blockLines);
            i = parsed.id ? emitFallbackEmbedAfterBlock(j, parsed.id) : j;
            continue;
        }

        const otherFenceMatch = line.match(/^\s*(```|~~~)/);
        if (otherFenceMatch) {
            inOtherCodeBlock = true;
            otherFence = otherFenceMatch[1];
            out.push(line);
            continue;
        }

        if (line.includes('data-apolo-space')) {
            const parsed = parseApoloSpaceHtml(line);
            if (parsed?.id && emittedSpaceIds.has(parsed.id)) {
                i = skipDuplicateAdjacentEmbed(i, parsed.id);
                continue;
            }
            if (parsed?.id) {
                emittedSpaceIds.add(parsed.id);
            }
            out.push(line);
            if (parsed?.id) {
                i = emitFallbackEmbedAfterBlock(i, parsed.id);
            }
            continue;
        }

        const embedSafeId = matchAnyBoxEmbed(line);
        if (embedSafeId) {
            if (!activeSafeIds.has(embedSafeId) || emittedEmbeds.has(embedSafeId)) {
                // Drop stale or duplicate fallback embed line
                continue;
            }
        }

        out.push(line);
    }

    return out.join(eol);
}

/** Extracts box IDs referenced in markdown `apolo-space` HTML divs and codeblocks. */
function scanMarkdownBoxIds(content: string): Set<string> {
    const boxIds = new Set<string>();
    const htmlDivRegex = /<div\s+[^>]*data-apolo-space(?:-id)?=(?:"[^"]+"|'[^']+'|[^\s>]+)[^>]*>/gi;
    let match: RegExpExecArray | null;
    while ((match = htmlDivRegex.exec(content)) !== null) {
        const parsed = parseApoloSpaceHtml(`${match[0]}</div>`);
        if (parsed?.id) {
            boxIds.add(parsed.id);
        }
    }
    const attrFallbackRegex = /data-apolo-space(?:-id)?=["']([^"']+)["']/gi;
    while ((match = attrFallbackRegex.exec(content)) !== null) {
        const norm = normalizeBoxId(match[1]);
        if (norm) {
            boxIds.add(norm);
        }
    }
    const codeRegex = /```apolo-space\b([\s\S]*?)```/gi;
    while ((match = codeRegex.exec(content)) !== null) {
        const parsed = parseApoloSpaceBlock(match[1]);
        if (parsed?.id) {
            boxIds.add(parsed.id);
        }
    }
    return boxIds;
}

/** Debounced, serialized vault writes using v2 `.apolo/` local satellites + central SVG assets (with v1 fallback). */
export class PersistenceQueue {
    private timer: ReturnType<typeof setTimeout> | null = null;
    private pending: { document: PageDocument; file: TFile; pageId: string } | null = null;
    private chain: Promise<void> = Promise.resolve();
    private debounceMs: number;
    private centralAssetsDir = DEFAULT_CENTRAL_ASSETS_DIR;
    private readonly internalRenamePaths = new Set<string>();
    private readonly selfWriteUntilByPath = new Map<string, number>();
    private readonly cacheFingerprintByPageId = new Map<string, string>();
    private readonly cachedSvgPathsByPageId = new Map<string, string[]>();
    private onPersistComplete?: (mdPath: string, manifestPath: string) => void;
    private readonly app: App;
    private readonly onError?: (error: unknown) => void;
    private readonly cacheByPageId = new Map<string, PageDocument>();

    constructor(app: App, debounceMs = 500, onError?: (error: unknown) => void) {
        this.app = app;
        this.debounceMs = debounceMs;
        this.onError = onError;
    }

    setDebounceMs(value: number): void { this.debounceMs = Math.max(50, value); }
    setCentralAssetsDir(dir: string): void { this.centralAssetsDir = normalizeCentralAssetsDir(dir); }
    getCentralAssetsDir(): string { return this.centralAssetsDir; }
    /** @deprecated Disabled in v2: notes always remain flat Markdown files to stay Make.md-compatible. */
    setAutoBundleNoteFolder(_enabled: boolean): void { /* no-op */ }
    setOnPersistComplete(cb?: (mdPath: string, manifestPath: string) => void): void { this.onPersistComplete = cb; }
    isInternalRename(oldPath: string, newPath?: string): boolean {
        return this.internalRenamePaths.has(oldPath) || (newPath ? this.internalRenamePaths.has(newPath) : false);
    }

    /** Marks a vault-relative path as recently written by Apolo so external-sync listeners ignore self-writes. */
    private markSelfWrite(filePath: string, ttlMs = 2500): void {
        const norm = normalizeVaultNotePath(filePath);
        if (norm) {
            this.selfWriteUntilByPath.set(norm, Date.now() + ttlMs);
        }
    }

    /** Returns `true` if `filePath` was written by Apolo within the suppression window. */
    isSelfWrite(filePath: string): boolean {
        const norm = normalizeVaultNotePath(filePath);
        const until = this.selfWriteUntilByPath.get(norm);
        if (!until) return false;
        if (Date.now() <= until) return true;
        this.selfWriteUntilByPath.delete(norm);
        return false;
    }

    /** Returns `true` when unsaved local edits are queued for `notePath`. */
    hasPendingFor(notePath: string): boolean {
        if (!this.pending) return false;
        const norm = normalizeVaultNotePath(notePath);
        return normalizeVaultNotePath(this.pending.file.path) === norm || normalizeVaultNotePath(this.pending.pageId) === norm;
    }

    /** Invalidates the in-memory `PageDocument` cache for `notePath` (or all notes if omitted). */
    invalidateCache(notePath?: string): void {
        if (!notePath) {
            this.cacheByPageId.clear();
            this.cacheFingerprintByPageId.clear();
            return;
        }
        const norm = normalizeVaultNotePath(notePath);
        const split = splitNotePath(norm);
        this.cacheByPageId.delete(notePath);
        this.cacheByPageId.delete(norm);
        this.cacheByPageId.delete(split.mdPath);
        this.cacheFingerprintByPageId.delete(notePath);
        this.cacheFingerprintByPageId.delete(norm);
        this.cacheFingerprintByPageId.delete(split.mdPath);
        this.cachedSvgPathsByPageId.delete(notePath);
        this.cachedSvgPathsByPageId.delete(norm);
        this.cachedSvgPathsByPageId.delete(split.mdPath);
    }

    /** Computes a lightweight disk mtime/size fingerprint for a note's ink satellites (excludes `.md` auto-saves). */
    private async computeDiskFingerprint(filePath: string): Promise<string | null> {
        const adapter = this.app.vault.adapter as { stat?: (p: string) => Promise<{ mtime: number; size: number } | null> };
        if (typeof adapter.stat !== 'function') return null;
        const split = splitNotePath(filePath);
        const probePaths = [
            getV2ManifestPath(split.mdPath),
            getV2GlobalInkPath(split.mdPath),
            getGlobalInkPath(split.mdPath),
            split.apnotePath,
            ...(this.cachedSvgPathsByPageId.get(split.mdPath) ?? this.cachedSvgPathsByPageId.get(filePath) ?? []),
        ];
        const parts: string[] = [];
        for (const p of probePaths) {
            try {
                const st = await adapter.stat(p);
                if (st) {
                    parts.push(`${p}:${st.mtime}:${st.size}`);
                }
            } catch {
                // Ignore missing/unreadable path
            }
        }
        return parts.join('|');
    }

    /** Returns `true` when ink satellites on disk have a different mtime/size than the cached fingerprint. */
    async hasSatelliteDiskChange(notePath: string): Promise<boolean> {
        const split = splitNotePath(notePath);
        const cachedFp = this.cacheFingerprintByPageId.get(split.mdPath) ?? this.cacheFingerprintByPageId.get(notePath);
        if (cachedFp === undefined) return true;
        const diskFp = await this.computeDiskFingerprint(split.mdPath);
        if (diskFp === null) return true;
        return diskFp !== cachedFp;
    }

    private getLayoutHintStorageKey(mdPath: string): string {
        const vaultName = (this.app.vault as { getName?: () => string } | undefined)?.getName?.() ?? 'vault';
        return `apolo:layoutHint:${vaultName}:${normalizeVaultNotePath(mdPath)}`;
    }

    private loadLocalLayoutHint(mdPath: string): LayoutHint | undefined {
        try {
            const storage = (globalThis as { localStorage?: Storage }).localStorage;
            if (!storage) return undefined;
            const raw = storage.getItem(this.getLayoutHintStorageKey(mdPath));
            if (!raw) return undefined;
            const parsed = JSON.parse(raw) as LayoutHint;
            return parsed && typeof parsed === 'object' ? parsed : undefined;
        } catch {
            return undefined;
        }
    }

    private saveLocalLayoutHint(mdPath: string, hint: LayoutHint | undefined): void {
        try {
            const storage = (globalThis as { localStorage?: Storage }).localStorage;
            if (!storage) return;
            const key = this.getLayoutHintStorageKey(mdPath);
            if (hint) {
                storage.setItem(key, JSON.stringify(hint));
            } else {
                storage.removeItem(key);
            }
        } catch {
            // Ignore localStorage quota/availability errors
        }
    }

    /** Returns the latest in-memory document state for a page, eliminating race conditions on tab switch. */
    getDocument(pageId: string): PageDocument | null {
        const cached = this.cacheByPageId.get(pageId);
        if (cached) {
            return JSON.parse(JSON.stringify(cached)) as PageDocument;
        }
        if (this.pending && this.pending.pageId === pageId) {
            return JSON.parse(JSON.stringify(this.pending.document)) as PageDocument;
        }
        return null;
    }

    enqueue(document: PageDocument, file: TFile, pageId: string): void {
        const copy = JSON.parse(JSON.stringify(document)) as PageDocument;
        this.cacheByPageId.set(pageId, copy);
        this.cacheByPageId.set(file.path, copy);
        this.pending = { document: copy, file, pageId };
        if (this.timer !== null) globalThis.clearTimeout(this.timer);
        this.timer = globalThis.setTimeout(() => {
            this.timer = null;
            this.flushSave().catch((error: unknown) => {
                console.error('[ApoloCanvas] Save failed:', error);
                this.onError?.(error);
            });
        }, this.debounceMs);
    }

    async flush(): Promise<void> {
        return this.flushSave();
    }

    /** Immediately writes pending note-local satellites (`.global.json`, `.<boxId>.svg`, `.apnote`) and fallback embeds. */
    async flushSave(): Promise<void> {
        if (this.timer !== null) {
            globalThis.clearTimeout(this.timer);
            this.timer = null;
        }
        const batch = this.pending;
        this.pending = null;
        if (!batch) return this.chain;
        this.chain = this.chain
            .catch(() => undefined)
            .then(() => this.persist(batch.document, batch.file, batch.pageId));
        return this.chain;
    }

    /** Loads global ink from `.<BaseName>.global.json` and per-box elements from `.<BaseName>.<boxId>.svg`. */
    async loadDocumentForNote(fileOrPath: TFile | string): Promise<PageDocument> {
        return this.loadNoteInk(fileOrPath);
    }

    /** Loads global ink from `.<BaseName>.global.json` and per-box elements from `.<BaseName>.<boxId>.svg`. */
    async loadNoteInk(fileOrPath: TFile | string): Promise<PageDocument> {
        const filePath = typeof fileOrPath === 'string' ? fileOrPath : fileOrPath.path;
        const file = typeof fileOrPath === 'string'
            ? ((this.app.vault.getAbstractFileByPath?.(filePath) as TFile | null) ?? ({ path: filePath } as TFile))
            : fileOrPath;

        // 1. Check pending edits or fresh in-memory cache (validating disk mtime so Syncthing updates are never masked)
        if (this.hasPendingFor(filePath)) {
            const pendingDoc = this.getDocument(filePath);
            if (pendingDoc) {
                pendingDoc.notePath = filePath;
                return pendingDoc;
            }
        }

        const inMemory = this.getDocument(filePath);
        if (inMemory) {
            const cachedFp = this.cacheFingerprintByPageId.get(filePath);
            const diskFp = await this.computeDiskFingerprint(filePath);
            if (diskFp === null || cachedFp === undefined || cachedFp === diskFp) {
                inMemory.notePath = filePath;
                return inMemory;
            }
            // Disk satellites changed externally (e.g. Syncthing); drop stale cache and reload
            this.invalidateCache(filePath);
        }

        const adapter = this.app.vault.adapter;
        const split = splitNotePath(filePath);

        let content = '';
        try {
            content = await this.app.vault.read(file);
        } catch {
            try {
                if (await adapter.exists(split.mdPath)) {
                    content = await adapter.read(split.mdPath);
                }
            } catch {
                content = '';
            }
        }

        // 2. Scan box IDs present in the note (HTML blocks and codeblocks)
        const boxIds = scanMarkdownBoxIds(content);

        // 2b. Check v2 manifest (<dir>/.apolo/<BaseName>.manifest.json)
        let v2Manifest = null;
        const v2ManifestPath = getV2ManifestPath(filePath);
        if (await adapter.exists(v2ManifestPath)) {
            try {
                v2Manifest = parseApoloManifestV2(await adapter.read(v2ManifestPath));
            } catch {
                v2Manifest = null;
            }
        }

        // Read-only fallback map from embedded central SVG links (helps duplicated notes inherit strokes before first save)
        const embeddedCentralSvgBySafeBoxId = new Map<string, string>();
        if (!v2Manifest && content) {
            const centralEmbedRe = /!\[\[([^\]\r\n/]+(?:\/[^\]\r\n/]+)*)\/(n_[A-Za-z0-9_-]{6,32})\.([A-Za-z0-9_-]+)\.svg(?:\|[^\]]*)?\]\]/g;
            let em: RegExpExecArray | null;
            while ((em = centralEmbedRe.exec(content)) !== null) {
                embeddedCentralSvgBySafeBoxId.set(em[3], normalizeVaultNotePath(`${em[1]}/${em[2]}.${em[3]}.svg`));
            }
        }

        // 3. Load global freehand ink: v2 (<dir>/.apolo/<BaseName>.global.json) -> fallback v1 (<dir>/.<BaseName>.global.json)
        const v2GlobalFile = getV2GlobalInkPath(filePath);
        const legacyGlobalFile = getGlobalInkPath(filePath);
        const globalFile = (await adapter.exists(v2GlobalFile))
            ? v2GlobalFile
            : (await adapter.exists(legacyGlobalFile))
                ? legacyGlobalFile
                : null;
        let freehandElements: CanvasElement[] = [];
        let layoutHint: LayoutHint | undefined = this.loadLocalLayoutHint(split.mdPath);

        if (globalFile) {
            try {
                const noteData = JSON.parse(await adapter.read(globalFile)) as NoteRecord;
                freehandElements = noteData.elements || [];
                if (!layoutHint && noteData.layoutHint) {
                    layoutHint = noteData.layoutHint;
                }

                // Silently clean up orphaned strokes older than 30 days
                const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
                const checkTime = Date.now();
                freehandElements = freehandElements.filter(el => {
                    if (el.blockId && el.blockId.startsWith('space:')) {
                        const bId = normalizeBoxId(el.blockId.slice(6));
                        if (!boxIds.has(bId)) {
                            const age = checkTime - (el.timestamp || 0);
                            if (age > THIRTY_DAYS_MS) {
                                return false;
                            }
                        }
                    }
                    return true;
                });
            } catch (err) {
                console.error(`[ApoloCanvas] Could not read global ink for ${filePath}:`, err);
            }
        }

        // 4. Load boxes: v2 central SVG -> duplicated-note central embed -> legacy v1 sibling SVG
        const boxElements: CanvasElement[] = [];
        const boxesMeta: Record<string, BoxMetadata> = {};
        const loadedSvgPaths: string[] = [];

        for (const boxId of boxIds) {
            const safeBoxId = sanitizeBoxId(boxId);
            const candidates: string[] = [];
            if (v2Manifest) {
                const manifestDir = normalizeCentralAssetsDir(v2Manifest.assetsDir || this.centralAssetsDir);
                candidates.push(getCentralBoxSvgPath(manifestDir, v2Manifest.noteId, boxId));
                if (manifestDir !== this.centralAssetsDir) {
                    candidates.push(getCentralBoxSvgPath(this.centralAssetsDir, v2Manifest.noteId, boxId));
                }
            } else {
                const embeddedCandidate = embeddedCentralSvgBySafeBoxId.get(safeBoxId);
                if (embeddedCandidate) {
                    candidates.push(embeddedCandidate);
                }
            }
            candidates.push(getBoxSvgPath(filePath, boxId));

            let boxSvgFile: string | null = null;
            for (const candidate of candidates) {
                if (await adapter.exists(candidate)) {
                    boxSvgFile = candidate;
                    loadedSvgPaths.push(candidate);
                    break;
                }
            }

            if (boxSvgFile) {
                try {
                    const rawSvg = await adapter.read(boxSvgFile);
                    const boxData = parseBoxSvg(rawSvg, boxId);
                    if (!boxData) continue;

                    boxesMeta[boxId] = {
                        height: boxData.height,
                        lastTop: boxData.lastTop,
                        gridVisible: boxData.gridVisible,
                        gridStyle: boxData.gridStyle,
                        gridDensity: boxData.gridDensity,
                        snapToGrid: boxData.snapToGrid,
                        bgTheme: boxData.bgTheme,
                        customBgColor: boxData.customBgColor,
                        accentColor: boxData.accentColor,
                        borderOutline: boxData.borderOutline,
                    };
                    BoxRegistry.setHeight(boxId, boxData.height);
                    if (boxData.gridVisible !== undefined) BoxRegistry.setGridVisible(boxId, boxData.gridVisible);
                    if (boxData.gridStyle) BoxRegistry.setGridStyle(boxId, boxData.gridStyle);
                    if (boxData.gridDensity) BoxRegistry.setGridDensity(boxId, boxData.gridDensity);
                    if (boxData.snapToGrid !== undefined) BoxRegistry.setSnapActive(boxId, boxData.snapToGrid);
                    if (boxData.bgTheme) BoxRegistry.setBgTheme(boxId, boxData.bgTheme);
                    if (boxData.customBgColor !== undefined) BoxRegistry.setCustomBgColor(boxId, boxData.customBgColor);
                    if (boxData.accentColor) BoxRegistry.setAccentColor(boxId, boxData.accentColor);
                    if (boxData.borderOutline !== undefined) BoxRegistry.setBorderOutline(boxId, boxData.borderOutline);
                    if (boxData.elements) {
                        boxElements.push(...boxData.elements);
                    }
                } catch (err) {
                    console.error(`[ApoloCanvas] Could not read box SVG ${boxSvgFile}:`, err);
                }
            }
        }

        const elements = [...freehandElements, ...boxElements];
        for (const el of elements) {
            if (el.type === 'shape') sanitizeLoadedShapeElement(el);
        }
        // Connectors whose target shape was not loaded must not dangle
        clearDanglingBindings(elements);

        if (await adapter.exists(split.apnotePath)) {
            registerKnownApnote(split.apnotePath);
        }

        const now = Date.now();
        const doc: PageDocument = {
            schemaVersion: 1,
            version: 1,
            id: filePath,
            notePath: filePath,
            elements,
            boxes: boxesMeta,
            layoutHint,
            createdAt: now,
            updatedAt: now,
        };
        this.cacheByPageId.set(filePath, doc);
        this.cachedSvgPathsByPageId.set(filePath, loadedSvgPaths);
        this.cachedSvgPathsByPageId.set(split.mdPath, loadedSvgPaths);
        const loadedFp = await this.computeDiskFingerprint(filePath);
        if (loadedFp !== null) {
            this.cacheFingerprintByPageId.set(filePath, loadedFp);
        }
        return doc;
    }

    /** Discharges pending writes immediately and synchronizes all note-local satellites on rename/move. */
    async onFileRenamed(oldPath: string, newFileOrPath: TFile | string): Promise<void> {
        const newPath = typeof newFileOrPath === 'string' ? newFileOrPath : newFileOrPath.path;
        const oldSplit = splitNotePath(oldPath);
        const newSplit = splitNotePath(newPath);

        const cachedKeys = Array.from(this.cacheByPageId.keys());
        for (const key of cachedKeys) {
            const doc = this.cacheByPageId.get(key);
            if (!doc) continue;
            if (doc.notePath === oldSplit.mdPath || doc.notePath === oldPath) {
                doc.notePath = newSplit.mdPath;
                doc.id = newSplit.mdPath;
                this.cacheByPageId.delete(key);
                this.cacheByPageId.set(newSplit.mdPath, doc);
            }
        }

        if (this.pending && (this.pending.file.path === oldPath || this.pending.file.path === oldSplit.mdPath)) {
            const fallbackFile = typeof newFileOrPath === 'string'
                ? ({ path: newSplit.mdPath } as TFile)
                : newFileOrPath;
            const targetMdFile = (this.app.vault.getAbstractFileByPath?.(newSplit.mdPath) as TFile | null) ?? fallbackFile;
            this.pending.file = targetMdFile;
            this.pending.pageId = newSplit.mdPath;
            this.pending.document.notePath = newSplit.mdPath;
            this.pending.document.id = newSplit.mdPath;
        }

        try {
            await syncAtomicRename(this.app.vault, oldPath, newPath, this.centralAssetsDir);
        } catch (err) {
            console.warn('[ApoloCanvas] Could not synchronize satellite rename:', err);
        }

        await this.flushSave();
    }

    /** Cleans up all note-local satellites when a `.md` note is deleted (or an orphan `.apnote` trigger whose `.md` is already gone). */
    async onFileDeleted(deletedPath: string): Promise<void> {
        const parsed = parseSatelliteFilename(deletedPath);
        if (parsed?.kind === 'apnote') {
            unregisterKnownApnote(parsed.apnotePath);
            const mdExists = !!this.app.vault.getAbstractFileByPath?.(parsed.mdPath)
                || await this.app.vault.adapter.exists(parsed.mdPath);
            if (mdExists) {
                // Only the .apnote trigger was deleted; retain the Markdown note's ink and box SVGs.
                return;
            }
        }

        const split = splitNotePath(deletedPath);
        this.cacheByPageId.delete(deletedPath);
        this.cacheByPageId.delete(split.mdPath);
        try {
            await deleteNoteSatellites(this.app.vault, deletedPath, this.centralAssetsDir);
        } catch (e) {
            console.warn('[ApoloCanvas] Could not remove deleted note satellites:', e);
        }
    }

    private async persist(document: PageDocument, file: TFile, _pageId: string): Promise<void> {
        const adapter = this.app.vault.adapter;
        const split = splitNotePath(file.path);

        // Unmigrated legacy v1 notes (explicit `<BaseName>.apnote` on disk and no v2 manifest) stay in-place in v1
        // until the user explicitly runs the v2 migration command.
        const v2ManifestPath = getV2ManifestPath(split.mdPath);
        const hasV2Manifest = await adapter.exists(v2ManifestPath);
        const isLegacyV1Note = !hasV2Manifest && (await adapter.exists(split.apnotePath));

        if (isLegacyV1Note) {
            await this.persistLegacyV1(document, file, split);
            return;
        }

        const cleanAssetsDir = normalizeCentralAssetsDir(this.centralAssetsDir);

        // 1. Ensure local `<dir>/.apolo/` and central `<assetsDir>/.nomedia` exist
        await ensureDirectory(adapter, getLocalApoloDir(split.mdPath));
        await ensureCentralAssetsNoMedia(this.app.vault, cleanAssetsDir);

        // 2. Read current markdown & inspect existing v2 manifest / central SVGs
        let currentMd: string | null = null;
        try {
            currentMd = await this.app.vault.read(file);
        } catch {
            try {
                if (await adapter.exists(split.mdPath)) {
                    currentMd = await adapter.read(split.mdPath);
                }
            } catch {
                currentMd = null;
            }
        }
        const markdownBoxIds = currentMd !== null ? scanMarkdownBoxIds(currentMd) : new Set<string>();

        let existingManifest = null;
        if (hasV2Manifest) {
            try {
                existingManifest = parseApoloManifestV2(await adapter.read(v2ManifestPath));
            } catch {
                existingManifest = null;
            }
        }

        // Stable noteId: reuse existing v2 manifest noteId, or mint a brand-new ID (also protects duplicated notes)
        const noteId = existingManifest?.noteId ?? generateNoteId();
        const prevManifestCanvases = new Set<string>(existingManifest?.canvases ?? []);

        const existingSvgPaths: string[] = [];
        const existingSvgSafeIds = new Set<string>();
        if (existingManifest) {
            const dirsToCheck = new Set<string>([
                normalizeCentralAssetsDir(existingManifest.assetsDir || cleanAssetsDir),
                cleanAssetsDir,
            ]);
            for (const dir of dirsToCheck) {
                if (typeof adapter.list === 'function' && (await adapter.exists(dir))) {
                    try {
                        const listed = await adapter.list(dir);
                        for (const p of listed.files) {
                            const parsed = parseCentralBoxSvgFilename(p, dir);
                            if (parsed && parsed.noteId === noteId) {
                                const normP = normalizeVaultNotePath(p);
                                if (!existingSvgPaths.includes(normP)) {
                                    existingSvgPaths.push(normP);
                                    existingSvgSafeIds.add(parsed.boxId);
                                }
                            }
                        }
                    } catch {
                        // Ignore list error
                    }
                }
                for (const prevId of existingManifest.canvases) {
                    const candidate = getCentralBoxSvgPath(dir, noteId, prevId);
                    if ((await adapter.exists(candidate)) && !existingSvgPaths.includes(candidate)) {
                        existingSvgPaths.push(candidate);
                        existingSvgSafeIds.add(sanitizeBoxId(prevId));
                    }
                }
            }
        }

        // 3. Partition elements into global freehand annotations vs per-box elements
        const { freehandElements, activeBoxes, activeSafeIds } = this.partitionDocumentElements(
            document,
            currentMd,
            markdownBoxIds,
            existingSvgSafeIds,
            prevManifestCanvases,
        );

        // 4. Persist device-local layoutHint in localStorage (never in synced .global.json)
        this.saveLocalLayoutHint(split.mdPath, document.layoutHint);

        // Write global ink to <dir>/.apolo/<BaseName>.global.json ONLY when elements or notePath actually changed
        const v2GlobalPath = getV2GlobalInkPath(split.mdPath);
        let shouldWriteGlobal = true;
        if (await adapter.exists(v2GlobalPath)) {
            try {
                const existingGlobal = JSON.parse(await adapter.read(v2GlobalPath)) as Partial<NoteRecord>;
                if (
                    existingGlobal &&
                    existingGlobal.notePath === split.mdPath &&
                    JSON.stringify(existingGlobal.elements ?? []) === JSON.stringify(freehandElements)
                ) {
                    shouldWriteGlobal = false;
                }
            } catch {
                shouldWriteGlobal = true;
            }
        }
        if (shouldWriteGlobal) {
            const noteRecord: NoteRecord = {
                notePath: split.mdPath,
                updatedAt: Date.now(),
                elements: freehandElements,
            };
            this.markSelfWrite(v2GlobalPath);
            await adapter.write(v2GlobalPath, JSON.stringify(noteRecord));
        }

        // 5. Render and write each active box to <centralAssetsDir>/<noteId>.<safeBoxId>.svg ONLY if SVG changed
        const savedSvgPaths: string[] = [];
        for (const [boxId, elements] of activeBoxes.entries()) {
            const renderMeta = this.buildBoxRenderMeta(document, boxId);
            const boxSvgPath = getCentralBoxSvgPath(cleanAssetsDir, noteId, boxId);
            const boxSvgContent = renderBoxSvg(boxId, elements, 800, renderMeta.height ?? 280, renderMeta);
            savedSvgPaths.push(boxSvgPath);
            let svgChanged = true;
            if (await adapter.exists(boxSvgPath)) {
                try {
                    if ((await adapter.read(boxSvgPath)) === boxSvgContent) {
                        svgChanged = false;
                    }
                } catch {
                    svgChanged = true;
                }
            }
            if (svgChanged) {
                this.markSelfWrite(boxSvgPath);
                await this.writeIndexedFile(boxSvgPath, boxSvgContent);
            }
        }
        this.cachedSvgPathsByPageId.set(split.mdPath, savedSvgPaths);

        // 6. Delete stale central SVGs for removed boxes (or old assetsDir if renamed)
        for (const oldSvgPath of existingSvgPaths) {
            const parsed = parseCentralBoxSvgFilename(oldSvgPath);
            if (!parsed) continue;
            const isStaleBox = !activeSafeIds.has(parsed.boxId);
            const isOldDir = parsed.assetsDir !== cleanAssetsDir;
            if (isStaleBox || isOldDir) {
                try {
                    if (await adapter.exists(oldSvgPath)) {
                        this.markSelfWrite(oldSvgPath);
                        await adapter.remove(oldSvgPath);
                    }
                } catch (err) {
                    console.warn(`[ApoloCanvas] Could not delete stale box SVG "${oldSvgPath}":`, err);
                }
            }
        }

        // 7. Write/update <dir>/.apolo/<BaseName>.manifest.json ONLY if manifest content changed
        const manifestV2 = createApoloManifestV2(split.mdPath, noteId, activeBoxes.keys(), cleanAssetsDir);
        const serializedManifest = serializeApoloManifestV2(manifestV2);
        let manifestChanged = !hasV2Manifest;
        if (hasV2Manifest) {
            try {
                if ((await adapter.read(v2ManifestPath)) !== serializedManifest) {
                    manifestChanged = true;
                }
            } catch {
                manifestChanged = true;
            }
        }
        if (manifestChanged) {
            this.markSelfWrite(v2ManifestPath);
            await adapter.write(v2ManifestPath, serializedManifest);
        }

        // 8. Sync native plugin-disabled fallback embeds ![[<assetsDir>/<noteId>.<boxId>.svg]] inside <BaseName>.md
        if (currentMd !== null && (markdownBoxIds.size > 0 || existingSvgPaths.length > 0)) {
            const updatedMd = syncMarkdownFallbackEmbeds(
                currentMd,
                split.baseName,
                new Set(activeBoxes.keys()),
                { noteId, assetsDir: cleanAssetsDir },
            );
            if (updatedMd !== currentMd) {
                this.markSelfWrite(split.mdPath);
                try {
                    if (typeof this.app.vault.modify === 'function') {
                        await this.app.vault.modify(file, updatedMd);
                    } else {
                        await adapter.write(split.mdPath, updatedMd);
                    }
                } catch {
                    await adapter.write(split.mdPath, updatedMd);
                }
            }
        }

        const savedFp = await this.computeDiskFingerprint(split.mdPath);
        if (savedFp !== null) {
            this.cacheFingerprintByPageId.set(split.mdPath, savedFp);
        }

        this.onPersistComplete?.(split.mdPath, v2ManifestPath);
    }

    private partitionDocumentElements(
        document: PageDocument,
        currentMd: string | null,
        markdownBoxIds: ReadonlySet<string>,
        existingSvgSafeIds: ReadonlySet<string>,
        prevManifestCanvases: ReadonlySet<string>,
    ): {
        freehandElements: CanvasElement[];
        activeBoxes: Map<string, CanvasElement[]>;
        activeSafeIds: Set<string>;
    } {
        const freehandElements: CanvasElement[] = [];
        const boxElementsMap = new Map<string, CanvasElement[]>();
        const docBoxIds = new Set<string>();

        if (document.boxes) {
            for (const rawBoxId of Object.keys(document.boxes)) {
                const boxId = normalizeBoxId(rawBoxId) || rawBoxId;
                if (boxId) {
                    docBoxIds.add(boxId);
                    boxElementsMap.set(boxId, []);
                }
            }
        }

        for (const mdBoxId of markdownBoxIds) {
            if (!boxElementsMap.has(mdBoxId)) {
                boxElementsMap.set(mdBoxId, []);
            }
        }

        for (const el of document.elements) {
            if (el.blockId && el.blockId.startsWith('space:')) {
                const rawBoxId = el.blockId.slice(6);
                const boxId = normalizeBoxId(rawBoxId) || rawBoxId;
                if (boxId) {
                    let list = boxElementsMap.get(boxId);
                    if (!list) {
                        list = [];
                        boxElementsMap.set(boxId, list);
                    }
                    list.push(el);
                }
            } else {
                freehandElements.push(el);
            }
        }

        const activeBoxes = new Map<string, CanvasElement[]>();
        const activeSafeIds = new Set<string>();

        for (const [boxId, els] of boxElementsMap.entries()) {
            const safeId = sanitizeBoxId(boxId);
            const wasPersistedBefore = existingSvgSafeIds.has(safeId) || prevManifestCanvases.has(boxId);
            const presentInMarkdown = markdownBoxIds.has(boxId);
            const presentInDocBoxes = docBoxIds.has(boxId);

            if (currentMd !== null && wasPersistedBefore && !presentInMarkdown) {
                continue;
            }
            if (!presentInMarkdown && !presentInDocBoxes) {
                continue;
            }
            activeBoxes.set(boxId, els);
            activeSafeIds.add(safeId);
        }

        return { freehandElements, activeBoxes, activeSafeIds };
    }

    private buildBoxRenderMeta(document: PageDocument, boxId: string): BoxSvgRenderMeta {
        const meta = document.boxes?.[boxId];
        const boxH = meta?.height ?? BoxRegistry.getHeight(boxId) ?? 280;
        return {
            height: boxH,
            lastTop: meta?.lastTop,
            gridVisible: meta?.gridVisible ?? BoxRegistry.isGridVisible(boxId),
            gridStyle: meta?.gridStyle ?? BoxRegistry.getGridStyle(boxId),
            gridDensity: meta?.gridDensity ?? BoxRegistry.getGridDensity(boxId),
            snapToGrid: meta?.snapToGrid ?? BoxRegistry.isSnapActive(boxId),
            bgTheme: meta?.bgTheme ?? BoxRegistry.getBgTheme(boxId),
            customBgColor: meta?.customBgColor ?? BoxRegistry.getCustomBgColor(boxId),
            accentColor: meta?.accentColor ?? BoxRegistry.getAccentColor(boxId),
            borderOutline: meta?.borderOutline ?? BoxRegistry.isBorderOutline(boxId),
        };
    }

    /** In-place persistence for unmigrated legacy v1 notes that still have an `.apnote` manifest. */
    private async persistLegacyV1(
        document: PageDocument,
        file: TFile,
        split: ReturnType<typeof splitNotePath>,
    ): Promise<void> {
        const adapter = this.app.vault.adapter;
        await ensureNoMediaFile(this.app.vault, split.dir);

        let currentMd: string | null = null;
        try {
            currentMd = await this.app.vault.read(file);
        } catch {
            try {
                if (await adapter.exists(split.mdPath)) {
                    currentMd = await adapter.read(split.mdPath);
                }
            } catch {
                currentMd = null;
            }
        }
        const markdownBoxIds = currentMd !== null ? scanMarkdownBoxIds(currentMd) : new Set<string>();

        const existingSvgPaths = await discoverBoxSvgPaths(this.app.vault, split.mdPath);
        const existingSvgSafeIds = new Set<string>();
        for (const svgPath of existingSvgPaths) {
            const parsed = parseSatelliteFilename(svgPath);
            if (parsed?.boxId) existingSvgSafeIds.add(parsed.boxId);
        }

        const prevManifestCanvases = new Set<string>();
        try {
            const manifest = parseApnoteManifest(await adapter.read(split.apnotePath));
            if (manifest) {
                for (const id of manifest.canvases) prevManifestCanvases.add(id);
            }
        } catch {
            // Ignore unreadable manifest
        }

        const { freehandElements, activeBoxes, activeSafeIds } = this.partitionDocumentElements(
            document,
            currentMd,
            markdownBoxIds,
            existingSvgSafeIds,
            prevManifestCanvases,
        );

        const noteRecord: NoteRecord = {
            notePath: split.mdPath,
            updatedAt: Date.now(),
            elements: freehandElements,
            layoutHint: document.layoutHint,
        };
        await adapter.write(getGlobalInkPath(split.mdPath), JSON.stringify(noteRecord));

        for (const [boxId, elements] of activeBoxes.entries()) {
            const renderMeta = this.buildBoxRenderMeta(document, boxId);
            const boxSvgPath = getBoxSvgPath(split.mdPath, boxId);
            const boxSvgContent = renderBoxSvg(boxId, elements, 800, renderMeta.height ?? 280, renderMeta);
            await this.writeIndexedFile(boxSvgPath, boxSvgContent);
        }

        for (const oldSvgPath of existingSvgPaths) {
            const parsed = parseSatelliteFilename(oldSvgPath);
            if (parsed?.boxId && !activeSafeIds.has(parsed.boxId)) {
                try {
                    if (await adapter.exists(oldSvgPath)) {
                        await adapter.remove(oldSvgPath);
                    }
                } catch (err) {
                    console.warn(`[ApoloCanvas] Could not delete stale box SVG "${oldSvgPath}":`, err);
                }
            }
        }

        const manifest = createApnoteManifest(split.mdPath, activeBoxes.keys());
        await this.writeIndexedFile(split.apnotePath, serializeApnoteManifest(manifest));
        registerKnownApnote(split.apnotePath);

        if (currentMd !== null && (markdownBoxIds.size > 0 || existingSvgPaths.length > 0)) {
            const updatedMd = syncMarkdownFallbackEmbeds(
                currentMd,
                split.baseName,
                new Set(activeBoxes.keys()),
            );
            if (updatedMd !== currentMd) {
                try {
                    if (typeof this.app.vault.modify === 'function') {
                        await this.app.vault.modify(file, updatedMd);
                    } else {
                        await adapter.write(split.mdPath, updatedMd);
                    }
                } catch {
                    await adapter.write(split.mdPath, updatedMd);
                }
            }
        }

        this.onPersistComplete?.(split.mdPath, split.apnotePath);
    }

    /** Writes a non-dot satellite/trigger file through Vault APIs so Obsidian indexes it immediately. */
    private async writeIndexedFile(path: string, content: string): Promise<void> {
        const existing = this.app.vault.getAbstractFileByPath?.(path);
        if (existing && typeof this.app.vault.modify === 'function') {
            try {
                await this.app.vault.modify(existing as TFile, content);
                return;
            } catch {
                // Fall through to adapter.write
            }
        }
        if (!existing && typeof (this.app.vault as { create?: (p: string, d: string) => Promise<unknown> }).create === 'function') {
            try {
                await (this.app.vault as { create: (p: string, d: string) => Promise<unknown> }).create(path, content);
                return;
            } catch {
                // Fall through to adapter.write
            }
        }
        await this.app.vault.adapter.write(path, content);
    }
}

export interface BoxSvgRenderMeta {
    height?: number;
    lastTop?: number;
    gridVisible?: boolean;
    gridStyle?: string;
    gridDensity?: number;
    snapToGrid?: boolean;
    bgTheme?: string;
    customBgColor?: string;
    accentColor?: BoxAccentColor;
    borderOutline?: boolean;
    /** When true, `'default'` background stays transparent so the host CSS box theme renders natively. */
    omitDefaultBg?: boolean;
    /** Explicit theme polarity override for standalone SVG export when no DOM theme class is present. */
    isDarkTheme?: boolean;
}

function resolveRenderBoxDarkTheme(meta?: BoxSvgRenderMeta): boolean {
    if (meta?.isDarkTheme !== undefined) return meta.isDarkTheme;
    if (typeof document !== 'undefined' && document?.body?.classList) {
        if (document.body.classList.contains('theme-light')) return false;
        if (isDarkTheme()) return true;
    }
    return true;
}

function stripTransientElementProps(elements: readonly CanvasElement[]): CanvasElement[] {
    return elements.map((el) => {
        if (el.type === 'stroke' && 'cacheCanvas' in el && el.cacheCanvas !== undefined) {
            const { cacheCanvas: _dropped, ...rest } = el;
            return rest as StrokeElement;
        }
        return el;
    });
}

export function renderBoxSvg(
    boxId: string,
    elements: CanvasElement[],
    width = 800,
    height = 280,
    meta?: BoxSvgRenderMeta,
): string {
    const scale = width;
    let gridDef = '';
    const gridStyle = meta?.gridStyle ?? BoxRegistry.getGridStyle(boxId);
    const density = meta?.gridDensity ?? BoxRegistry.getGridDensity(boxId) ?? 32;
    const step = Math.round((width / density) * 100) / 100;
    const safeBoxId = sanitizeBoxId(boxId);

    const bgTheme = meta?.bgTheme ?? BoxRegistry.getBgTheme(boxId);
    const customBg = meta?.customBgColor ?? BoxRegistry.getCustomBgColor(boxId);
    const isDark = resolveRenderBoxDarkTheme(meta);
    let bgFill = 'transparent';
    if (customBg) {
        bgFill = customBg;
    } else if (bgTheme === 'pitch-black') {
        bgFill = '#000000';
    } else if (bgTheme === 'graphite') {
        bgFill = '#27272a';
    } else if (bgTheme === 'default' && !meta?.omitDefaultBg) {
        bgFill = isDark ? '#1f1f21' : '#f4f5f8';
    }
    const bgRect = bgFill !== 'transparent' ? `<rect width="100%" height="100%" fill="${escapeXml(bgFill)}"/>` : '';

    if (gridStyle === 'dots') {
        gridDef = `<pattern id="apolo-grid-${safeBoxId}" width="${step}" height="${step}" patternUnits="userSpaceOnUse"><circle cx="${step / 2}" cy="${step / 2}" r="1.5" fill="rgba(128,128,128,0.3)"/></pattern><rect width="100%" height="100%" fill="url(#apolo-grid-${safeBoxId})"/>`;
    } else if (gridStyle === 'grid') {
        gridDef = `<pattern id="apolo-grid-${safeBoxId}" width="${step}" height="${step}" patternUnits="userSpaceOnUse"><path d="M ${step} 0 L 0 0 0 ${step}" fill="none" stroke="rgba(128,128,128,0.2)" stroke-width="1"/></pattern><rect width="100%" height="100%" fill="url(#apolo-grid-${safeBoxId})"/>`;
    } else if (gridStyle === 'ruled') {
        gridDef = `<pattern id="apolo-grid-${safeBoxId}" width="100%" height="${step}" patternUnits="userSpaceOnUse"><line x1="0" y1="${step}" x2="100%" y2="${step}" stroke="rgba(128,128,128,0.2)" stroke-width="1"/></pattern><rect width="100%" height="100%" fill="url(#apolo-grid-${safeBoxId})"/>`;
    }

    const { defsMarkup, contentMarkup } = collectDefsAndRenderElements(elements, scale);
    const defsTag = defsMarkup ? `<defs>${defsMarkup}</defs>` : '<defs/>';

    let recordAttr = '';
    if (!meta?.omitDefaultBg) {
        const recordPayload = {
            boxId,
            height,
            ...(meta?.lastTop !== undefined ? { lastTop: meta.lastTop } : {}),
            gridVisible: meta?.gridVisible ?? BoxRegistry.isGridVisible(boxId),
            gridStyle,
            gridDensity: density,
            snapToGrid: meta?.snapToGrid ?? BoxRegistry.isSnapActive(boxId),
            bgTheme,
            ...(customBg ? { customBgColor: customBg } : {}),
            accentColor: meta?.accentColor ?? BoxRegistry.getAccentColor(boxId),
            borderOutline: meta?.borderOutline ?? BoxRegistry.isBorderOutline(boxId),
            elements: stripTransientElementProps(elements),
        };
        recordAttr = ` data-apolo-box-record="${escapeXml(JSON.stringify(recordPayload))}"`;
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"${recordAttr}>${defsTag}${bgRect}${gridDef}<g fill="none" stroke-linecap="round" stroke-linejoin="round">${contentMarkup}</g></svg>`;
}

/** Parses embedded box metadata and parametric element payloads from a standalone `.<BaseName>.<boxId>.svg` file. */
export function parseBoxSvg(svgContent: string, fallbackBoxId?: string): BoxRecord | null {
    if (!svgContent) return null;
    const attrMatch = svgContent.match(/\bdata-apolo-box-record=(?:"([^"]*)"|'([^']*)')/i);
    if (!attrMatch) return null;

    const encoded = attrMatch[1] ?? attrMatch[2] ?? '';
    if (!encoded) return null;

    try {
        const jsonStr = unescapeXml(encoded);
        const parsed = JSON.parse(jsonStr) as Partial<BoxRecord>;
        if (!parsed || typeof parsed !== 'object') return null;

        const rawElements = Array.isArray(parsed.elements) ? parsed.elements : [];
        const elements: CanvasElement[] = [];
        for (const el of rawElements) {
            if (!el || typeof el !== 'object') continue;
            if (el.type === 'shape') {
                sanitizeLoadedShapeElement(el);
            }
            elements.push(el);
        }

        const height = typeof parsed.height === 'number' && Number.isFinite(parsed.height) ? parsed.height : 280;
        return {
            boxId: typeof parsed.boxId === 'string' && parsed.boxId ? parsed.boxId : (fallbackBoxId ?? ''),
            height,
            lastTop: typeof parsed.lastTop === 'number' ? parsed.lastTop : undefined,
            gridVisible: typeof parsed.gridVisible === 'boolean' ? parsed.gridVisible : undefined,
            gridStyle: parsed.gridStyle,
            gridDensity: typeof parsed.gridDensity === 'number' ? parsed.gridDensity : undefined,
            snapToGrid: typeof parsed.snapToGrid === 'boolean' ? parsed.snapToGrid : undefined,
            bgTheme: parsed.bgTheme,
            customBgColor: typeof parsed.customBgColor === 'string' ? parsed.customBgColor : undefined,
            accentColor: parsed.accentColor,
            borderOutline: typeof parsed.borderOutline === 'boolean' ? parsed.borderOutline : undefined,
            updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
            elements,
        };
    } catch (err) {
        console.warn('[ApoloCanvas] Failed to parse embedded box record from SVG:', err);
        return null;
    }
}

/**
 * Computes a deterministic cache key covering container geometry, box styling, theme polarity,
 * and every element's style, geometry, and stroke/shape payload.
 */
export function computeBoxPreviewSvgHash(
    boxId: string,
    elements: readonly CanvasElement[],
    width: number,
    height: number,
    meta?: BoxSvgRenderMeta,
): string {
    const gridStyle = meta?.gridStyle ?? BoxRegistry.getGridStyle(boxId);
    const density = meta?.gridDensity ?? BoxRegistry.getGridDensity(boxId) ?? 32;
    const bgTheme = meta?.bgTheme ?? BoxRegistry.getBgTheme(boxId);
    const customBg = meta?.customBgColor ?? BoxRegistry.getCustomBgColor(boxId);
    const isDark = resolveRenderBoxDarkTheme(meta);

    let hash = 0x811c9dc5;
    hash = fnv1aUpdate(
        hash,
        `${boxId}|${width}x${height}|${gridStyle}|${density}|${bgTheme}|${customBg ?? ''}|${meta?.omitDefaultBg ? 1 : 0}|${isDark ? 'd' : 'l'}|${elements.length}`,
    );

    for (const el of elements) {
        const s = el.style;
        hash = fnv1aUpdate(
            hash,
            `|${el.id}:${el.type}:${el.zIndex}:${s.color}:${s.width}:${s.opacity}:${s.pattern}:${s.profile ?? ''}:${s.isHighlighter ? 1 : 0}`,
        );
        hash = fnv1aUpdate(hash, `:${el.bounds.minX},${el.bounds.minY},${el.bounds.maxX},${el.bounds.maxY}`);
        if (el.type === 'stroke') {
            const pts = el.points;
            const len = pts.length;
            const mid = Math.floor(len / 4) * 4;
            hash = fnv1aUpdate(
                hash,
                `:${len}:${pts[0] ?? ''},${pts[1] ?? ''},${pts[mid] ?? ''},${pts[mid + 1] ?? ''},${pts[len - 4] ?? ''},${pts[len - 3] ?? ''}`,
            );
        } else {
            hash = fnv1aUpdate(
                hash,
                `:${el.shapeType}:${el.startX},${el.startY},${el.endX},${el.endY}:${el.rotation ?? 0}:${el.cornerRadius ?? 0}:${el.regularize ? 1 : 0}:${el.fillEnabled ? 1 : 0}:${el.fillColor ?? ''}:${el.fillOpacity ?? ''}:${el.fillPattern ?? ''}:${el.fillDensity ?? ''}:${JSON.stringify(el.shapeParams ?? null)}:${JSON.stringify(el.controlPoint ?? null)}:${JSON.stringify(el.vertices ?? null)}:${el.startBinding?.elementId ?? ''}:${el.endBinding?.elementId ?? ''}:${el.pathNodes?.length ?? 0}`,
            );
            if (el.pathNodes && el.pathNodes.length > 0) {
                for (const n of el.pathNodes) {
                    hash = fnv1aUpdate(hash, `;${n.x},${n.y},${n.handleIn?.x ?? ''},${n.handleIn?.y ?? ''},${n.handleOut?.x ?? ''},${n.handleOut?.y ?? ''}`);
                }
            }
        }
    }

    return `${elements.length}:${width}:${height}:${hash.toString(16).padStart(8, '0')}`;
}

/**
 * Renders or updates the inline `.apolo-box-preview-svg` wrapper inside a Reading View space box.
 */
export function syncBoxPreviewSvg(
    boxEl: HTMLElement,
    boxId: string,
    boxElements: CanvasElement[],
    width: number,
    height: number,
    meta?: BoxSvgRenderMeta,
): void {
    let previewSvgWrap = boxEl.querySelector<HTMLElement>('.apolo-box-preview-svg');
    if (boxElements.length === 0) {
        if (previewSvgWrap) previewSvgWrap.remove();
        return;
    }
    if (!previewSvgWrap) {
        previewSvgWrap = document.createElement('div');
        previewSvgWrap.className = 'apolo-box-preview-svg';
        boxEl.appendChild(previewSvgWrap);
    }
    const targetW = Math.max(1, Math.round(width || 800));
    const effectiveMeta: BoxSvgRenderMeta = { ...meta, omitDefaultBg: true };
    const svgHash = computeBoxPreviewSvgHash(boxId, boxElements, targetW, height, effectiveMeta);
    if (previewSvgWrap.dataset.apoloSvgHash !== svgHash || previewSvgWrap.children.length === 0) {
        const svgMarkup = renderBoxSvg(boxId, boxElements, targetW, height, effectiveMeta);
        const parsedSvg = createSvgFromMarkup(svgMarkup);
        previewSvgWrap.replaceChildren(parsedSvg);
        previewSvgWrap.dataset.apoloSvgHash = svgHash;
    }
}

export function renderSvg(document: PageDocument): string {
    const scale = 800;
    let minX = 0; let minY = 0; let maxX = 800; let maxY = 600;
    if (document.elements.length) {
        minX = document.elements[0].bounds.minX * scale; minY = document.elements[0].bounds.minY * scale;
        maxX = document.elements[0].bounds.maxX * scale; maxY = document.elements[0].bounds.maxY * scale;
        for (const element of document.elements) {
            minX = Math.min(minX, element.bounds.minX * scale); minY = Math.min(minY, element.bounds.minY * scale);
            maxX = Math.max(maxX, element.bounds.maxX * scale); maxY = Math.max(maxY, element.bounds.maxY * scale);
        }
    }
    const padding = 16;
    const { defsMarkup, contentMarkup } = collectDefsAndRenderElements(document.elements, scale);
    const defsTag = defsMarkup ? `<defs>${defsMarkup}</defs>` : '';
    const width = Math.max(1, maxX - minX + padding * 2);
    const height = Math.max(1, maxY - minY + padding * 2);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX - padding} ${minY - padding} ${width} ${height}" width="${width}" height="${height}">${defsTag}<g fill="none" stroke-linecap="round" stroke-linejoin="round">${contentMarkup}</g></svg>`;
}

interface CachedStrokeSvg {
    profile: string;
    color: string;
    width: number;
    opacity: number;
    contentWidth: number;
    anchorOffsetY: number;
    pointLength: number;
    firstX: number;
    firstY: number;
    out: PenSvgOutput;
}

const strokeSvgWeakCache = new WeakMap<StrokeElement, CachedStrokeSvg>();
const strokeSvgIdCache = new Map<string, CachedStrokeSvg>();

function getOrRenderSolidStrokeSvg(
    el: StrokeElement,
    contentWidth: number,
    anchorOffsetY = 0,
): PenSvgOutput {
    const data = el.points;
    if (data.length < 4) return { defs: {}, body: '' };

    const profile = el.style.profile ?? 'ball';
    const color = escapeXml(el.style.color || '#1e1e1e');
    const width = el.style.width || 3;
    const opacity = el.style.opacity !== undefined ? el.style.opacity : 1;
    const firstX = data[0];
    const firstY = data[1];

    const matchesCache = (hit: CachedStrokeSvg | undefined): hit is CachedStrokeSvg =>
        Boolean(
            hit &&
            hit.profile === profile &&
            hit.color === color &&
            hit.width === width &&
            hit.opacity === opacity &&
            Math.abs(hit.contentWidth - contentWidth) < 1e-3 &&
            Math.abs(hit.anchorOffsetY - anchorOffsetY) < 1e-3 &&
            hit.pointLength === data.length &&
            hit.firstX === firstX &&
            hit.firstY === firstY,
        );

    const weakHit = strokeSvgWeakCache.get(el);
    if (matchesCache(weakHit)) {
        return weakHit.out;
    }

    if (el.id) {
        const idHit = strokeSvgIdCache.get(el.id);
        if (matchesCache(idHit)) {
            strokeSvgWeakCache.set(el, idHit);
            return idHit.out;
        }
    }

    const pixelPoints: Point[] = [];
    for (let i = 0; i < data.length; i += 4) {
        pixelPoints.push({
            x: data[i] * contentWidth,
            y: data[i + 1] * contentWidth + anchorOffsetY,
            pressure: data[i + 2],
            time: data[i + 3],
        });
    }

    const out = getPenPlugin(profile).renderSvg(pixelPoints, {
        ...el.style,
        color,
        width,
        opacity,
    });

    const entry: CachedStrokeSvg = {
        profile,
        color,
        width,
        opacity,
        contentWidth,
        anchorOffsetY,
        pointLength: data.length,
        firstX,
        firstY,
        out,
    };

    strokeSvgWeakCache.set(el, entry);
    if (el.id) {
        if (strokeSvgIdCache.size > 2000) {
            strokeSvgIdCache.clear();
        }
        strokeSvgIdCache.set(el.id, entry);
    }
    return out;
}

function collectDefsAndRenderElements(
    elements: readonly CanvasElement[],
    scale: number,
): { defsMarkup: string; contentMarkup: string } {
    const defsMap = new Map<string, string>();
    const bodies: string[] = [];

    for (const el of elements) {
        const { defs, body } = renderElementWithDefs(el, scale, 0);
        if (defs) {
            if (typeof defs === 'string') {
                if (!defsMap.has(defs)) defsMap.set(defs, defs);
            } else {
                for (const [k, v] of Object.entries(defs)) {
                    if (v && !defsMap.has(k)) {
                        defsMap.set(k, v);
                    }
                }
            }
        }
        if (body) {
            bodies.push(body);
        }
    }

    return {
        defsMarkup: Array.from(defsMap.values()).join(''),
        contentMarkup: bodies.join('\n'),
    };
}

function isHighlighterStroke(el: StrokeElement): boolean {
    if (el.style.isHighlighter) return true;
    if (el.style.profile === 'hlr' || el.style.profile === 'hlf') return true;
    return false;
}

function renderElementWithDefs(element: CanvasElement, scale = 800, anchorOffsetY = 0): PenSvgOutput {
    const strokeWidth = element.style.width;
    const pattern = element.style.pattern;
    const lineCap = pattern === 'dashed' ? 'butt' : pattern === 'dotted' ? 'round' : element.style.lineCap ?? 'round';
    const dashArray = pattern === 'dashed'
        ? `${Math.max(6, strokeWidth * 3)} ${Math.max(4, strokeWidth * 2)}`
        : pattern === 'dotted'
            ? `0.5 ${Math.round(Math.max(4, strokeWidth * 2.2) * 10) / 10}`
            : '';
    const dash = dashArray ? ` stroke-dasharray="${dashArray}"` : '';
    const style = `stroke="${escapeXml(element.style.color)}" opacity="${element.style.opacity}" stroke-linecap="${lineCap}" stroke-linejoin="round"${dash}`;

    if (element.type === 'stroke') {
        const points = element.points;
        if (points.length < 4) return { defs: {}, body: '' };

        if (pattern === 'solid' && !isHighlighterStroke(element)) {
            return getOrRenderSolidStrokeSvg(element, scale, anchorOffsetY);
        }

        if (points.length === 4) {
            return {
                defs: {},
                body: `<circle cx="${points[0] * scale}" cy="${points[1] * scale + anchorOffsetY}" r="${element.style.width / 2}" fill="${escapeXml(element.style.color)}" opacity="${element.style.opacity}"/>`,
            };
        }

        let path = `M ${points[0] * scale} ${points[1] * scale + anchorOffsetY}`;
        for (let i = 4; i < points.length; i += 4) {
            path += ` L ${points[i] * scale} ${points[i + 1] * scale + anchorOffsetY}`;
        }
        return {
            defs: {},
            body: `<path d="${path}" ${style} stroke-width="${element.style.width}"/>`,
        };
    }

    const plugin = getShapePlugin(element.shapeType);
    const geom = shapeElementToGeometry(element, 0, anchorOffsetY, scale);
    const rotDeg = geom.rotation ? (geom.rotation * 180 / Math.PI) : 0;
    const svgOut = plugin.renderSvg(geom, {
        ...shapeElementStyle(element),
        ...(rotDeg !== 0 ? { shapeRotationDeg: rotDeg } as any : {}),
    });
    if (geom.rotation) {
        const norm = plugin.normalizeGeometry(geom);
        const cx = (norm.x0 + norm.x1) / 2;
        const cy = (norm.y0 + norm.y1) / 2;
        const deg = (geom.rotation * 180 / Math.PI).toFixed(2);
        return {
            defs: svgOut.defs,
            body: `<g transform="rotate(${deg} ${cx.toFixed(1)} ${cy.toFixed(1)})">\n  ${svgOut.body}\n</g>`,
        };
    }
    return svgOut;
}

export function renderElement(element: CanvasElement, scale = 800): string {
    return renderElementWithDefs(element, scale, 0).body;
}

function escapeXml(value: string): string {
    return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character] ?? character);
}

function unescapeXml(value: string): string {
    return value
        .replace(/&apos;|&#39;/g, "'")
        .replace(/&quot;|&#34;/g, '"')
        .replace(/&gt;/g, '>')
        .replace(/&lt;/g, '<')
        .replace(/&amp;/g, '&');
}
