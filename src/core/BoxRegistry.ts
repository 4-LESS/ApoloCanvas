import type { BoxAccentColor, BoxBgTheme, BoxGridStyle, BoxMetadata } from './types.ts';

export type BoxDocumentIdentity = string | { path: string };

export interface BoxRegistryLease {
    readonly registry: BoxRegistry;
    release(): void;
}

function normalizeDocumentKey(identity: BoxDocumentIdentity): string {
    const raw = typeof identity === 'string' ? identity : identity.path;
    return raw.replace(/\\/g, '/').replace(/^\/+/, '');
}

/**
 * Per-document box metadata registry (Phase 3D.1).
 * Each open note gets its own BoxRegistry instance managed by BoxRegistryManager,
 * shared across split views of the same note and isolated from other notes.
 */
export class BoxRegistry {
    private readonly heights = new Map<string, number>();
    private readonly gridVisible = new Map<string, boolean>();
    private readonly snapActive = new Map<string, boolean>();
    private readonly gridStyles = new Map<string, BoxGridStyle>();
    private readonly bgThemes = new Map<string, BoxBgTheme>();
    private readonly accentColors = new Map<string, BoxAccentColor>();
    private readonly gridDensities = new Map<string, number>();
    private readonly borderOutlines = new Map<string, boolean>();
    private readonly customBgColors = new Map<string, string>();
    private readonly listeners = new Set<() => void>();
    private defaultBgTheme: BoxBgTheme;

    constructor(defaultBgTheme: BoxBgTheme = 'default') {
        this.defaultBgTheme = defaultBgTheme;
    }

    onChange(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    get listenerCount(): number {
        return this.listeners.size;
    }

    private notifyChange(): void {
        for (const listener of this.listeners) {
            try {
                listener();
            } catch (err) {
                console.error('[BoxRegistry] Error in change listener:', err);
            }
        }
    }

    setHeight(boxId: string, height: number): void {
        if (this.heights.get(boxId) === height) return;
        this.heights.set(boxId, height);
        this.notifyChange();
    }

    getHeight(boxId: string): number | undefined {
        return this.heights.get(boxId);
    }

    setGridVisible(boxId: string, visible: boolean): void {
        if (this.gridVisible.get(boxId) === visible) return;
        this.gridVisible.set(boxId, visible);
        this.notifyChange();
    }

    isGridVisible(boxId: string): boolean {
        return this.gridVisible.get(boxId) ?? true;
    }

    setSnapActive(boxId: string, active: boolean): void {
        if (this.snapActive.get(boxId) === active) return;
        this.snapActive.set(boxId, active);
        this.notifyChange();
    }

    isSnapActive(boxId: string): boolean {
        return this.snapActive.get(boxId) ?? false;
    }

    setGridStyle(boxId: string, style: BoxGridStyle): void {
        const prev = this.gridStyles.get(boxId);
        this.gridStyles.set(boxId, style);
        if (style === 'none') {
            this.gridVisible.set(boxId, false);
        } else {
            this.gridVisible.set(boxId, true);
        }
        if (prev !== style) {
            this.notifyChange();
        }
    }

    getGridStyle(boxId: string): BoxGridStyle {
        return this.gridStyles.get(boxId) ?? 'dots';
    }

    setDefaultBgTheme(theme: BoxBgTheme): void {
        this.defaultBgTheme = theme;
        this.notifyChange();
    }

    getDefaultBgTheme(): BoxBgTheme {
        return this.defaultBgTheme;
    }

    updateAllBgThemes(theme: BoxBgTheme): void {
        this.defaultBgTheme = theme;
        const allBoxes = new Set([...this.heights.keys(), ...this.bgThemes.keys()]);
        for (const boxId of allBoxes) {
            this.bgThemes.set(boxId, theme);
        }
        this.notifyChange();
    }

    getKnownBoxIds(): string[] {
        return Array.from(new Set([...this.heights.keys(), ...this.bgThemes.keys()]));
    }

    setBgTheme(boxId: string, theme: BoxBgTheme): void {
        if (this.bgThemes.get(boxId) === theme) return;
        this.bgThemes.set(boxId, theme);
        this.notifyChange();
    }

    getBgTheme(boxId: string): BoxBgTheme {
        const val = this.bgThemes.get(boxId);
        if (!val || val === 'default') {
            return this.defaultBgTheme;
        }
        return val;
    }

    setCustomBgColor(boxId: string, color: string): void {
        if (this.customBgColors.get(boxId) === color) return;
        this.customBgColors.set(boxId, color);
        this.notifyChange();
    }

    getCustomBgColor(boxId: string): string | undefined {
        return this.customBgColors.get(boxId);
    }

    setAccentColor(boxId: string, accent: BoxAccentColor): void {
        if (this.accentColors.get(boxId) === accent) return;
        this.accentColors.set(boxId, accent);
        this.notifyChange();
    }

    getAccentColor(boxId: string): BoxAccentColor {
        return this.accentColors.get(boxId) ?? 'purple';
    }

    setGridDensity(boxId: string, density: number): void {
        if (this.gridDensities.get(boxId) === density) return;
        this.gridDensities.set(boxId, density);
        this.notifyChange();
    }

    getGridDensity(boxId: string): number {
        return this.gridDensities.get(boxId) ?? 32;
    }

    setBorderOutline(boxId: string, outline: boolean): void {
        if (this.borderOutlines.get(boxId) === outline) return;
        this.borderOutlines.set(boxId, outline);
        this.notifyChange();
    }

    isBorderOutline(boxId: string): boolean {
        return this.borderOutlines.get(boxId) ?? false;
    }

    hydrateFromMetadata(boxes?: Record<string, BoxMetadata>): void {
        if (!boxes) return;
        let changed = false;
        for (const [boxId, meta] of Object.entries(boxes)) {
            if (!meta) continue;
            if (typeof meta.height === 'number' && this.heights.get(boxId) !== meta.height) {
                this.heights.set(boxId, meta.height);
                changed = true;
            }
            if (meta.gridVisible !== undefined && this.gridVisible.get(boxId) !== meta.gridVisible) {
                this.gridVisible.set(boxId, meta.gridVisible);
                changed = true;
            }
            if (meta.gridStyle !== undefined && this.gridStyles.get(boxId) !== meta.gridStyle) {
                this.gridStyles.set(boxId, meta.gridStyle);
                this.gridVisible.set(boxId, meta.gridStyle !== 'none');
                changed = true;
            }
            if (meta.gridDensity !== undefined && this.gridDensities.get(boxId) !== meta.gridDensity) {
                this.gridDensities.set(boxId, meta.gridDensity);
                changed = true;
            }
            if (meta.snapToGrid !== undefined && this.snapActive.get(boxId) !== meta.snapToGrid) {
                this.snapActive.set(boxId, meta.snapToGrid);
                changed = true;
            }
            if (meta.bgTheme !== undefined && this.bgThemes.get(boxId) !== meta.bgTheme) {
                this.bgThemes.set(boxId, meta.bgTheme);
                changed = true;
            }
            if (meta.customBgColor !== undefined && this.customBgColors.get(boxId) !== meta.customBgColor) {
                this.customBgColors.set(boxId, meta.customBgColor);
                changed = true;
            }
            if (meta.accentColor !== undefined && this.accentColors.get(boxId) !== meta.accentColor) {
                this.accentColors.set(boxId, meta.accentColor);
                changed = true;
            }
            if (meta.borderOutline !== undefined && this.borderOutlines.get(boxId) !== meta.borderOutline) {
                this.borderOutlines.set(boxId, meta.borderOutline);
                changed = true;
            }
        }
        if (changed) {
            this.notifyChange();
        }
    }

    exportBoxMetadata(boxId: string, fallbackHeight = 280): BoxMetadata {
        return {
            height: this.getHeight(boxId) ?? fallbackHeight,
            gridVisible: this.isGridVisible(boxId),
            gridStyle: this.getGridStyle(boxId),
            gridDensity: this.getGridDensity(boxId),
            snapToGrid: this.isSnapActive(boxId),
            bgTheme: this.getBgTheme(boxId),
            customBgColor: this.getCustomBgColor(boxId),
            accentColor: this.getAccentColor(boxId),
            borderOutline: this.isBorderOutline(boxId),
        };
    }

    clear(): void {
        this.defaultBgTheme = 'default';
        this.heights.clear();
        this.gridVisible.clear();
        this.snapActive.clear();
        this.gridStyles.clear();
        this.bgThemes.clear();
        this.accentColors.clear();
        this.gridDensities.clear();
        this.borderOutlines.clear();
        this.customBgColors.clear();
        this.notifyChange();
    }

    dispose(): void {
        this.heights.clear();
        this.gridVisible.clear();
        this.snapActive.clear();
        this.gridStyles.clear();
        this.bgThemes.clear();
        this.accentColors.clear();
        this.gridDensities.clear();
        this.borderOutlines.clear();
        this.customBgColors.clear();
        this.listeners.clear();
    }

    // -------------------------------------------------------------------------
    // Temporary static bridge for unmigrated callers (removed in 3D.3)
    // -------------------------------------------------------------------------
    private static readonly legacyDefault = new BoxRegistry();

    static onChange(listener: () => void): () => void { return this.legacyDefault.onChange(listener); }
    static setHeight(boxId: string, height: number): void { this.legacyDefault.setHeight(boxId, height); }
    static getHeight(boxId: string): number | undefined { return this.legacyDefault.getHeight(boxId); }
    static setGridVisible(boxId: string, visible: boolean): void { this.legacyDefault.setGridVisible(boxId, visible); }
    static isGridVisible(boxId: string): boolean { return this.legacyDefault.isGridVisible(boxId); }
    static setSnapActive(boxId: string, active: boolean): void { this.legacyDefault.setSnapActive(boxId, active); }
    static isSnapActive(boxId: string): boolean { return this.legacyDefault.isSnapActive(boxId); }
    static setGridStyle(boxId: string, style: BoxGridStyle): void { this.legacyDefault.setGridStyle(boxId, style); }
    static getGridStyle(boxId: string): BoxGridStyle { return this.legacyDefault.getGridStyle(boxId); }
    static setDefaultBgTheme(theme: BoxBgTheme): void { this.legacyDefault.setDefaultBgTheme(theme); }
    static getDefaultBgTheme(): BoxBgTheme { return this.legacyDefault.getDefaultBgTheme(); }
    static updateAllBgThemes(theme: BoxBgTheme): void { this.legacyDefault.updateAllBgThemes(theme); }
    static getKnownBoxIds(): string[] { return this.legacyDefault.getKnownBoxIds(); }
    static setBgTheme(boxId: string, theme: BoxBgTheme): void { this.legacyDefault.setBgTheme(boxId, theme); }
    static getBgTheme(boxId: string): BoxBgTheme { return this.legacyDefault.getBgTheme(boxId); }
    static setCustomBgColor(boxId: string, color: string): void { this.legacyDefault.setCustomBgColor(boxId, color); }
    static getCustomBgColor(boxId: string): string | undefined { return this.legacyDefault.getCustomBgColor(boxId); }
    static setAccentColor(boxId: string, accent: BoxAccentColor): void { this.legacyDefault.setAccentColor(boxId, accent); }
    static getAccentColor(boxId: string): BoxAccentColor { return this.legacyDefault.getAccentColor(boxId); }
    static setGridDensity(boxId: string, density: number): void { this.legacyDefault.setGridDensity(boxId, density); }
    static getGridDensity(boxId: string): number { return this.legacyDefault.getGridDensity(boxId); }
    static setBorderOutline(boxId: string, outline: boolean): void { this.legacyDefault.setBorderOutline(boxId, outline); }
    static isBorderOutline(boxId: string): boolean { return this.legacyDefault.isBorderOutline(boxId); }
    static clear(): void { this.legacyDefault.clear(); }
}

interface ManagedRegistryEntry {
    key: string;
    registry: BoxRegistry;
    refCount: number;
}

/**
 * Owns per-document BoxRegistry instances keyed by full normalized note path
 * (with optional TFile object identity tracking across renames).
 */
export class BoxRegistryManager {
    private readonly entriesByKey = new Map<string, ManagedRegistryEntry>();
    private readonly fileKeys = new WeakMap<object, string>();
    private globalDefaultBgTheme: BoxBgTheme = 'default';

    private resolveKey(identity: BoxDocumentIdentity): string {
        if (typeof identity !== 'string') {
            const tracked = this.fileKeys.get(identity);
            const normalized = normalizeDocumentKey(identity);
            if (tracked && tracked !== normalized && this.entriesByKey.has(tracked) && !this.entriesByKey.has(normalized)) {
                this.rename(tracked, normalized, identity);
            }
            this.fileKeys.set(identity, normalized);
            return normalized;
        }
        return normalizeDocumentKey(identity);
    }

    private ensureEntry(identity: BoxDocumentIdentity): ManagedRegistryEntry {
        const key = this.resolveKey(identity);
        let entry = this.entriesByKey.get(key);
        if (!entry) {
            entry = {
                key,
                registry: new BoxRegistry(this.globalDefaultBgTheme),
                refCount: 0,
            };
            this.entriesByKey.set(key, entry);
        }
        return entry;
    }

    acquire(identity: BoxDocumentIdentity): BoxRegistryLease {
        const entry = this.ensureEntry(identity);
        entry.refCount++;
        let released = false;
        return {
            registry: entry.registry,
            release: () => {
                if (released) return;
                released = true;
                entry.refCount = Math.max(0, entry.refCount - 1);
                if (entry.refCount === 0 && this.entriesByKey.get(entry.key) === entry) {
                    this.entriesByKey.delete(entry.key);
                    entry.registry.dispose();
                }
            },
        };
    }

    /** Returns an existing registry for the document or creates a transient/cached one without incrementing refCount. */
    getOrCreate(identity: BoxDocumentIdentity): BoxRegistry {
        return this.ensureEntry(identity).registry;
    }

    peek(identity: BoxDocumentIdentity): BoxRegistry | undefined {
        const key = this.resolveKey(identity);
        return this.entriesByKey.get(key)?.registry;
    }

    rename(oldPath: string, newPath: string, file?: { path: string }): void {
        const oldKey = normalizeDocumentKey(oldPath);
        const newKey = normalizeDocumentKey(newPath);
        if (oldKey === newKey) return;
        const entry = this.entriesByKey.get(oldKey);
        if (!entry) return;
        this.entriesByKey.delete(oldKey);
        entry.key = newKey;
        this.entriesByKey.set(newKey, entry);
        if (file) {
            this.fileKeys.set(file, newKey);
        }
    }

    setDefaultBgTheme(theme: BoxBgTheme): void {
        this.globalDefaultBgTheme = theme;
        for (const entry of this.entriesByKey.values()) {
            entry.registry.setDefaultBgTheme(theme);
        }
    }

    getDefaultBgTheme(): BoxBgTheme {
        return this.globalDefaultBgTheme;
    }

    updateAllBgThemes(theme: BoxBgTheme): void {
        this.globalDefaultBgTheme = theme;
        for (const entry of this.entriesByKey.values()) {
            entry.registry.updateAllBgThemes(theme);
        }
    }

    get activeDocumentCount(): number {
        return this.entriesByKey.size;
    }

    clear(): void {
        for (const entry of this.entriesByKey.values()) {
            entry.registry.dispose();
        }
        this.entriesByKey.clear();
    }
}
