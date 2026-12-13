import type {
    EraserMode,
    LassoMode,
    PenProfileId,
    ShapeFillPattern,
    ShapeType,
    StrokePattern,
    ToolType,
    WorkspaceColorCarousels,
} from './tools.ts';

export type FavoritableTool = 'pen' | 'highlighter' | 'shape';
export type FavoriteTool = 'pen' | 'highlighter' | 'shape';

export interface BaseFavoritePreset {
    id: string;
    tool: FavoritableTool;
    name?: string;
    color: string;
    width: number;
    opacity: number; // normalized 0..1 or 10..100 matching WorkspaceToolState convention
    pattern: StrokePattern;
    createdAt: number;
}

export interface PenFavoritePreset extends BaseFavoritePreset {
    tool: 'pen';
    profileId: PenProfileId;
    smoothing?: number;
    straightenLines?: boolean;
}

export interface HighlighterFavoritePreset extends BaseFavoritePreset {
    tool: 'highlighter';
    profileId: 'hlf' | 'hlr';
    straightenLines?: boolean;
}

export interface ShapeFavoritePreset extends BaseFavoritePreset {
    tool: 'shape';
    shapeType: ShapeType;
    regularize?: boolean;
    fillEnabled?: boolean;
    fillColor?: string;
    fillOpacity?: number;
    fillPattern?: ShapeFillPattern;
    fillDensity?: number;
}

export type ToolFavoritePreset =
    | PenFavoritePreset
    | HighlighterFavoritePreset
    | ShapeFavoritePreset;

export interface StrokeFavoriteProfile {
    id: string;
    name: string;
    pen: PenFavoritePreset[];
    highlighter: HighlighterFavoritePreset[];
}

export interface ShapeFavoriteProfile {
    id: string;
    name: string;
    shape: ShapeFavoritePreset[];
}

export interface FavoriteState {
    stroke: {
        activeProfileId: string;
        profiles: StrokeFavoriteProfile[];
    };
    shape: {
        activeProfileId: string;
        profiles: ShapeFavoriteProfile[];
    };
}

export interface LegacyFavoriteSnapshot {
    readonly pen: readonly PenFavoritePreset[];
    readonly highlighter: readonly HighlighterFavoritePreset[];
    readonly shape: readonly ShapeFavoritePreset[];
}

export interface WorkspaceToolState {
    penEnabled: boolean;
    activeTool: ToolType;
    snapGrid: boolean;
    pen: {
        profileId: PenProfileId; // 'fountain' | 'calli' | 'ball' | 'pencil'
        color: string;
        width: number;
        opacity: number;
        smoothing: number;
        pattern: StrokePattern;
        straightenLines: boolean;
        activeSlotIndex: number;
        palette: { colors: string[]; opacities: number[] };
    };
    highlighter: {
        profileId: 'hlf' | 'hlr';
        color: string;
        width: number;
        opacity: number;
        pattern: StrokePattern;
        straightenLines: boolean;
        activeSlotIndex: number;
        palette: { colors: string[]; opacities: number[] };
    };
    shape: {
        shapeType: ShapeType;
        color: string;
        width: number;
        opacity: number;
        pattern: StrokePattern;
        regularize?: boolean;
        fillEnabled?: boolean;
        fillColor?: string;
        fillOpacity?: number;
        fillPattern?: ShapeFillPattern;
        fillDensity?: number;
        activeSlotIndex: number;
        palette: { colors: string[]; opacities: number[] };
    };
    eraser: {
        mode: EraserMode;
        radius: number;
        onlyHighlighter: boolean;
        scribbleToErase: boolean;
    };
    lasso: {
        mode: LassoMode;
    };
    readonly favorites: LegacyFavoriteSnapshot;
    strokeFavoriteProfiles: StrokeFavoriteProfile[];
    activeStrokeProfileId: string;
    shapeFavoriteProfiles: ShapeFavoriteProfile[];
    activeShapeProfileId: string;
    syncFavoriteProfiles: boolean;
    colorCarousels?: WorkspaceColorCarousels;
}
