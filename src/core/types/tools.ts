export type StrokePattern = 'solid' | 'dashed' | 'dotted';

export type BuiltInShapeType =
    | 'line'
    | 'arrow'
    | 'rectangle'
    | 'ellipse'
    | 'triangle'
    | 'diamond'
    | 'hexagon'
    | 'cylinder'
    | 'blob'
    | 'resistor'
    | 'capacitor'
    | 'power-source'
    | 'ground'
    | 'transistor-npn'
    | 'transistor-pnp'
    | 'transistor-mosfet'
    | 'gate-and'
    | 'gate-or'
    | 'gate-not'
    | 'gate-nand'
    | 'gate-nor'
    | 'gate-xor'
    | 'gate-xnor';

export type ShapeType = BuiltInShapeType | (string & {});
export type ShapeFillPattern = 'solid' | 'hachure' | 'cross-hatch' | 'dots';

export type ToolType = 'pen' | 'highlighter' | 'eraser' | 'lasso' | 'shape' | 'link';
export type ToolbarSlot = 'tl' | 'tc' | 'tr' | 'ml' | 'mr' | 'bl' | 'bc' | 'br';
export type PenProfileId = 'fountain' | 'calli' | 'ball' | 'pencil' | 'hlr' | 'hlf';

export interface PenProfile {
    id: PenProfileId;
    name: string;
    wm: number;
    op: number;
    cap: 'round' | 'square' | 'butt';
    dash: string;
}

export interface PenFavorite {
    profile: PenProfileId;
    color: string;
    width: number;
}

export type EraserMode = 'whole' | 'reticle';
export type LassoMode = 'free' | 'rect';
export type ThicknessPreset = 'fine' | 'medium' | 'thick';

export interface ColorProfileSlot {
    color: string;
    opacity: number; // 0..100
}

export interface ColorCarouselProfile {
    id: string;
    name?: string;
    slots: ColorProfileSlot[];
}

export interface ColorCarouselContextState {
    recentColors: ColorProfileSlot[];
    profiles: ColorCarouselProfile[];
}

export interface WorkspaceColorCarousels {
    pen: ColorCarouselContextState;
    highlighter: ColorCarouselContextState;
    shapeStroke: ColorCarouselContextState;
    shapeFill: ColorCarouselContextState;
    globalProfiles?: ColorCarouselProfile[];
}
