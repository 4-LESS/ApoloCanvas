import type {
    BoxAccentColor,
    BoxBgTheme,
    BoxGridStyle,
    PenFavorite,
    ToolbarSlot,
    WorkspaceToolState,
} from '../../core/types.ts';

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

export interface ColorPaletteHost {
    settings: ApoloCanvasSettings;
    saveSettings(): Promise<void>;
    syncActiveControllerToolState(): void;
}

export interface SettingsFavoritesPort {
    toggleSyncFavoriteProfiles(enabled: boolean): void;
    getStrokeFavoriteProfiles(): Array<{ id: string; name: string }>;
    renameStrokeProfile(id: string, name: string): Promise<boolean>;
    deleteStrokeProfile(id: string): Promise<boolean>;
    createStrokeProfile(name: string): Promise<void>;
    getShapeFavoriteProfiles(): Array<{ id: string; name: string }>;
    renameShapeProfile(id: string, name: string): Promise<boolean>;
    deleteShapeProfile(id: string): Promise<boolean>;
    createShapeProfile(name: string): Promise<void>;
}

export interface SettingsLiveSyncPort {
    connectGlobalLiveSync(showNotice?: boolean): void;
    disconnectGlobalLiveSync(showNotice?: boolean): void;
    copyLiveSyncPairingLink(): Promise<void>;
}

export interface SettingsHost extends ColorPaletteHost {
    readonly favorites: SettingsFavoritesPort;
    readonly liveSync: SettingsLiveSyncPort;
    setPalmRejectionCooldown(ms: number): void;
    setAutoSaveDelay(ms: number): void;
    setPenInput(enabled: boolean): void;
    setMouseDrawing(enabled: boolean): void;
    setShapeRecognition(enabled: boolean): void;
    updateGlobalBgTheme(theme: BoxBgTheme): Promise<void>;
    setDefaultBoxAccentColor(accent: BoxAccentColor): void;
    setSpenDebugHud(enabled: boolean): void;
    updateCentralAssetsDir(nextDir: string, prevDir?: string): void;
}
