import type { App } from 'obsidian';
import type { BoxRegistry } from '../core/BoxRegistry.ts';
import type { BoxAccentColor, BoxBgTheme, BoxGridStyle, PenFavorite, ToolbarSlot, WorkspaceToolState } from '../core/types.ts';
import { EngineEventBus } from '../core/events.ts';
import { type ToolFavoritePreset } from '../ui/favorites/FavoritesStore.ts';

export interface CanvasControllerOptions {
    palmRejectionCooldownMs: number;
    autoSaveDebounceMs: number;
    defaultPenColor: string;
    defaultPenWidth: number;
    enabled: boolean;
    enableMouseDrawing: boolean;
    shapeRecognition: boolean;
    straightenLines?: boolean;
    gridDensity?: number;
    defaultBoxHeight?: number;
    defaultBoxGridStyle?: BoxGridStyle;
    defaultBoxGridDensity?: number;
    defaultBoxBorderOutline?: boolean;
    defaultBoxBgTheme?: BoxBgTheme;
    defaultBoxAccentColor?: BoxAccentColor;
    defaultBoxCustomBgColor?: string;
    boxRegistry?: BoxRegistry;
    releaseBoxRegistry?: () => void;
    eventBus?: EngineEventBus;
    app: App;
    viewContainer?: HTMLElement;
    readonly?: boolean;
    toolbarSlot?: ToolbarSlot;
    showSpenDebugHud?: boolean;
    favorites?: PenFavorite[];
    toolPalettes?: {
        pen?: { colors: string[]; opacities: number[] };
        highlighter?: { colors: string[]; opacities: number[] };
        shape?: { colors: string[]; opacities: number[] };
    };
    toolState?: WorkspaceToolState;
    onToolStateChange?: (state: WorkspaceToolState) => void;
    onPenEnabledChange?: (enabled: boolean) => void;
    onToggleStraighten?: (enabled: boolean) => void;
    onToolbarSlotChange?: (slot: ToolbarSlot) => void;
    onFavoritesChange?: (favorites: PenFavorite[]) => void;
    onToggleFavorite?: () => void;
    onApplyFavorite?: (preset: ToolFavoritePreset) => void;
    onDeleteFavorite?: (presetId: string) => void;
    onReorderFavorites?: (fromIndex: number, toIndex: number) => void;
    onToolPalettesChange?: (palettes: {
        pen: { colors: string[]; opacities: number[] };
        highlighter: { colors: string[]; opacities: number[] };
        shape: { colors: string[]; opacities: number[] };
    }) => void;
}

export interface Anchor {
    blockId: string;
    text: string;
    y: number;
    isBox?: boolean;
}
