import type { BoxMetadata, LayoutHint } from './boxes.ts';
import type { PenProfileId, ShapeFillPattern, ShapeType, StrokePattern } from './tools.ts';

export interface Point {
    x: number;
    y: number;
    pressure?: number;
    time?: number;
}

export interface BoundingBox {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}

export interface StrokeStyle {
    color: string;
    width: number;
    pattern: StrokePattern;
    opacity: number;
    lineCap?: 'round' | 'square' | 'butt';
    profile?: PenProfileId;
    isHighlighter?: boolean;
}

export interface InkElementBase {
    id: string;
    timestamp: number;
    blockId: string;        // Markdown block/paragraph anchor ID in CodeMirror (e.g. line:N)
    anchorText?: string;    // Source line fingerprint used to keep ink with edited text
    url?: string;           // Obsidian WikiLink (e.g. [[Note#Heading]]) or URL
    zIndex: number;
}

export type StrokeCache = Map<string, HTMLCanvasElement>;

export interface StrokeElement extends InkElementBase {
    type: 'stroke';
    points: number[];       // Interleaved: [u0, v0, p0, t0, u1, v1, p1, t1, ...] normalized by column width
    style: StrokeStyle;
    bounds: BoundingBox;    // Normalized bounds: minU, minV, maxU, maxV
    cacheCanvas?: HTMLCanvasElement;
}

export type PathNodeKind = 'sharp' | 'smooth' | 'symmetric';

export interface ShapePathNode {
    /** Anchor point in world/normalized coordinates */
    x: number;
    y: number;
    /** Optional incoming cubic Bezier tangent control point (absolute coords) */
    handleIn?: { x: number; y: number } | null;
    /** Optional outgoing cubic Bezier tangent control point (absolute coords) */
    handleOut?: { x: number; y: number } | null;
    /** Node continuity mode: 'sharp' (cusp/corner), 'smooth' (collinear tangents), 'symmetric' (equal length collinear tangents) */
    nodeKind?: PathNodeKind;
}

export interface ShapeCustomParams {
    /** Cylinder top-cap vertical aspect ratio (default 0.22, range 0.08..0.48) */
    capRatio?: number;
    /** Hexagon horizontal bevel inset ratio (default 0.25, range 0.10..0.50) */
    bevelRatio?: number;
}

export interface NormalizedShapePoint {
    x: number;
    y: number;
}

/** Magnetic snap ports exposed by shapes ('start' / 'end' for linear shapes). */
export type ShapePortId =
    | 'n' | 's' | 'e' | 'w' | 'center'
    | 'v0' | 'v1' | 'v2'
    | 'start' | 'end'
    | 'base' | 'collector' | 'emitter'
    | 'gate' | 'drain' | 'source'
    | 'in' | 'in1' | 'in2' | 'out';

export interface ShapeConnectorBinding {
    elementId: string;
    portId: string;
}

export interface ShapeElement extends InkElementBase {
    type: 'shape';
    shapeType: ShapeType;
    startX: number;         // u0 normalized by column width
    startY: number;         // v0 normalized by column width
    endX: number;           // u1 normalized by column width
    endY: number;           // v1 normalized by column width
    style: StrokeStyle;
    fillColor?: string;
    fillEnabled?: boolean;
    fillOpacity?: number;
    fillPattern?: ShapeFillPattern;
    fillDensity?: number;
    regularize?: boolean;
    rotation?: number;      // Radians clockwise around center
    // Parametric edits (all normalized by column width, like startX..endY)
    cornerRadius?: number;  // Rectangle corner radius, 0..min(w, h) / 2
    controlPoint?: NormalizedShapePoint; // Quadratic Bezier control point for curved 'line' / 'arrow'
    vertices?: NormalizedShapePoint[];   // Independent vertex overrides (e.g. 3 detached triangle vertices)
    pathNodes?: ShapePathNode[];        // Multi-segment straight/curved Bezier path nodes (normalized)
    shapeParams?: ShapeCustomParams;    // Custom shape parametric modifiers (capRatio, bevelRatio)
    // Magnetic auto-connect ('line' / 'arrow' only): endpoint glued to a port of another shape
    startBinding?: ShapeConnectorBinding | null;
    endBinding?: ShapeConnectorBinding | null;
    bounds: BoundingBox;    // Normalized bounds: minU, minV, maxU, maxV
}

export type CanvasElement = StrokeElement | ShapeElement;

export interface PageDocument {
    schemaVersion: 1;
    version: number;
    id: string;             // apolo-page-id UUID
    notePath: string;       // Vault path of parent note
    elements: CanvasElement[];
    boxes?: Record<string, BoxMetadata>;  // Source of truth for box heights and properties
    layoutHint?: LayoutHint;              // Layout snapshot for offline SVG export
    createdAt: number;
    updatedAt: number;
}
