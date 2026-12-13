import type {
    BoxMetadata,
    StrokeElement,
    BoundingBox,
    CanvasElement,
    EraserMode,
    LassoMode,
    PageDocument,
    Point,
    ShapeElement,
    ShapeType,
    StrokePattern,
    ToolType,
} from '../../core/types.ts';
import { cloneElements } from '../../core/types.ts';
import { HistoryManager } from '../HistoryManager.ts';
import { SpatialGrid } from '../spatial/SpatialGrid.ts';
import { shapeHitDoc, splitStrokeDoc, strokeHitDoc } from '../eraser/StrokeEraser.ts';
import { splitShapeDoc } from '../eraser/ShapeEraser.ts';
import {
    MAGNETIC_SNAP_RADIUS_PX,
    clearDanglingBindings,
    findNearestSnapPort,
    followBoundConnectors,
    getShapeKeyPoints,
    applyGeometryToShapeElement,
    getShapePlugin,
    mapShapeElementPoints,
    pointInPolygon,
    releaseDetachedBindings,
    rotatePoint,
    setBinding,
    shapeElementToGeometry,
    type ConnectorGeometryAdapter,
    type ReferencePoint,
    type ShapeRenderGeometry,
    type SnapPortHit,
} from '../shapes/index.ts';
import type { ApplyOpResult } from '../../sync/LiveSyncEngine.ts';
import type { LiveSyncSession, LiveSyncSessionBridge } from '../../sync/LiveSyncSession.ts';
import type { AnchorGeometry } from '../render/InkRenderer.ts';

const SHAPE_TAP_SLOP_PX = 8;
const SHAPE_STYLE_HISTORY_COALESCE_MS = 700;

export interface HistorySnapshot {
    elements: CanvasElement[];
    boxHeights?: Record<string, number>;
}

export interface ShapeStylePatch {
    color?: string;
    width?: number;
    opacity?: number;
    pattern?: StrokePattern;
    fillEnabled?: boolean;
    fillColor?: string;
    fillPattern?: ShapeElement['fillPattern'];
    fillOpacity?: number;
    fillDensity?: number;
}

export interface DocumentSessionHost {
    isDestroyed(): boolean;
    isFocusMode(): boolean;
    getFocusedBoxId(): string | null;
    getZoom(): number;
    getTool(): ToolType;
    getEraserRadius(): number;
    getEraserMode(): EraserMode;
    isOnlyHighlighterEraser(): boolean;
    isSuppressSelectionStyleSync(): boolean;
    isHighlighter(el: CanvasElement): boolean;
    getContentGeometry(): { left: number; width: number };
    getBlockTop(blockId: string, anchorText?: string): number;
    getElementAnchorGeometry(blockId: string, anchorText?: string): AnchorGeometry;
    getElementDocBounds(element: CanvasElement): BoundingBox;
    anchorAt(docX: number, docY: number): { blockId: string; text: string };
    getConnectorAdapter(): ConnectorGeometryAdapter;
    deleteStrokeCache(id: string): void;
    clearStrokeCache(): void;
    hideLassoMenu(): void;
    emitSelection(): void;
    markRenderDirty(dirty: boolean): void;
    isRenderDirty(): boolean;
    schedulePaint(): void;
    paint(): void;
    paintRemoteElementIncremental(el: CanvasElement): boolean;
    applyBoxHeight(boxId: string, height: number, emitLive?: boolean): void;
    getCurrentBoxHeight(boxId: string): number | undefined;
    queueSpaceHeightUpdate(boxId: string, height: number): void;
    getBlockPositionCacheEntries(): Iterable<[string, number]>;
    getBlockPositionTop(key: string): number | undefined;
    querySpaceBlocks(): HTMLElement[];
    enqueuePersistence(): void;
    publishHistory(canUndo: boolean, canRedo: boolean): void;
    emitCanvasDirty(): void;
    showToast(msg: string): void;
    timeMetric<T>(name: 'history' | 'index', fn: () => T): T;
}

function createEmptyDocument(): PageDocument {
    return {
        schemaVersion: 1,
        version: 1,
        id: '',
        notePath: '',
        elements: [],
        createdAt: 0,
        updatedAt: 0,
    };
}

function uuid(): string {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
    return `apolo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function contains(bounds: BoundingBox, x: number, y: number, padding: number): boolean {
    return x >= bounds.minX - padding && x <= bounds.maxX + padding && y >= bounds.minY - padding && y <= bounds.maxY + padding;
}

/**
 * Owns the in-memory `PageDocument`, undo/redo `HistoryManager`, `SpatialGrid` index,
 * selection, clipboard, eraser, connector bindings, persistence metadata, and `LiveSyncSession` (Phase 3.5).
 */
export class DocumentSession {
    private readonly shared: {
        document: PageDocument;
        history: HistoryManager;
        liveSync: LiveSyncSession | null;
        views: Set<DocumentSession>;
    };
    onSiblingChange?: () => void;
    get document(): PageDocument { return this.shared.document; }
    get history(): HistoryManager { return this.shared.history; }
    get liveSync(): LiveSyncSession | null { return this.shared.liveSync; }
    set liveSync(value: LiveSyncSession | null) { this.shared.liveSync = value; }

    notifySiblings(): void {
        for (const view of this.shared.views) {
            if (view !== this) view.onSiblingChange?.();
        }
    }
    readonly index = new SpatialGrid();
    selection: CanvasElement[] = [];
    clipboard: CanvasElement[] = [];
    activeLiveStrokeId = '';
    liveSyncBeforeElements: CanvasElement[] | null = null;
    lastShapeStyleEdit = { at: 0, key: '' };

    constructor(document?: PageDocument, sibling?: DocumentSession) {
        this.shared = sibling?.shared ?? {
            document: document ?? createEmptyDocument(), history: new HistoryManager(30),
            liveSync: null, views: new Set<DocumentSession>(),
        };
        this.shared.views.add(this);
        this.document.elements ??= [];
    }

    replaceDocument(nextDoc: PageDocument): void {
        this.shared.document = nextDoc;
        this.document.elements ??= [];
        this.history.clear();
        this.selection = [];
        this.index.clear();
        this.liveSyncBeforeElements = null;
    }


    selectOnly(element?: CanvasElement): void {
        this.selection = element ? [element] : [];
    }

    copySelection(): void {
        this.clipboard = cloneElements(this.selection);
    }

    setSelectionRegularization(enabled: boolean, host: DocumentSessionHost): void {
        const shapes = this.selection.filter((el): el is ShapeElement => el.type === 'shape');
        if (!shapes.length) return;
        this.recordHistory(host);
        for (const shape of shapes) {
            shape.regularize = enabled;
            host.deleteStrokeCache(shape.id);
        }
        this.rebuildIndex(host);
        host.markRenderDirty(true);
        host.schedulePaint();
        this.persistSoon(host);
    }

    reanchorElement(element: CanvasElement, line: number, text?: string, deltaV = 0): void {
        element.blockId = 'line:' + line;
        if (text !== undefined) element.anchorText = text;
        if (!deltaV) return;
        element.bounds.minY += deltaV;
        element.bounds.maxY += deltaV;
        if (element.type === 'stroke') {
            for (let i = 1; i < element.points.length; i += 4) element.points[i] += deltaV;
        } else {
            mapShapeElementPoints(element, (u, v) => ({ x: u, y: v + deltaV }));
        }
    }

    rename(path: string): void {
        this.document.id = path;
        this.document.notePath = path;
    }

    registerBox(id: string, metadata: BoxMetadata): void {
        (this.document.boxes ??= {})[id] = metadata;
    }

    updateBoxProperty<K extends keyof BoxMetadata>(id: string, key: K, value: BoxMetadata[K], height: number): void {
        const boxes = this.document.boxes ??= {};
        const box = boxes[id] ??= { height };
        box[key] = value;
        if (key === 'gridStyle') box.gridVisible = value !== 'none';
    }

    updateBoxHeight(id: string, height: number, previousHeight: number | undefined, emitLive: boolean): boolean {
        const boxes = this.document.boxes ??= {};
        const previous = boxes[id] ? { ...boxes[id] } : null;
        if (boxes[id]) boxes[id].height = height;
        else boxes[id] = { height, gridVisible: true };
        if ((previous?.height ?? previousHeight) === height) return false;
        if (emitLive) this.liveSync?.emitLocalBoxMeta(id, boxes[id], previous);
        return true;
    }

    clearBox(id: string, host: DocumentSessionHost): number {
        this.recordHistory(host);
        const count = this.document.elements.length;
        this.document.elements = this.document.elements.filter(el => el.blockId !== 'space:' + id);
        this.rebuildIndex(host);
        return count - this.document.elements.length;
    }

    removeBox(boxId: string, normalizedId: string, host: DocumentSessionHost): void {
        if (this.document.boxes) {
            delete this.document.boxes[boxId];
            delete this.document.boxes[normalizedId];
        }
        const rawBlockId = `space:${boxId}`;
        const normalizedBlockId = `space:${normalizedId}`;
        this.document.elements = this.document.elements.filter(
            el => el.blockId !== rawBlockId && el.blockId !== normalizedBlockId
        );
        this.rebuildIndex(host);
    }

    restoreHandleSnapshot(snapshot: HistorySnapshot, id: string, host: DocumentSessionHost): void {
        this.document.elements = cloneElements(snapshot.elements);
        const restored = this.document.elements.find(el => el.id === id);
        this.selection = restored ? [restored] : [];
        host.deleteStrokeCache(id);
        this.rebuildIndex(host);
        host.emitSelection();
    }

    setShapeGeometry(shape: ShapeElement, geometry: ShapeRenderGeometry, anchor: AnchorGeometry, regularize?: boolean): void {
        applyGeometryToShapeElement(shape, geometry, anchor.originX, anchor.originY, anchor.scaleWidth);
        if (regularize !== undefined) shape.regularize = regularize;
    }

    bindEndpoint(shape: ShapeElement, endpoint: 'start' | 'end', snap: SnapPortHit | null): void {
        setBinding(shape, endpoint, snap ? { elementId: snap.elementId, portId: snap.portId } : null);
    }

    // A shape belongs to the gesture's snapshot, including recognized freehand shapes.
    addShape(element: ShapeElement): void {
        this.document.elements.push(element);
    }

    addStroke(element: StrokeElement, hadLiveStroke: boolean, host: DocumentSessionHost): void {
        this.document.elements.push(element);
        if (this.liveSync) {
            if (hadLiveStroke) {
                this.liveSync.emitLocalStrokeLive('end', element.id, element.blockId, element.anchorText ?? '', element.style, []);
            }
            this.liveSync.emitLocalElementUpsert(element, null);
        }
        host.timeMetric('history', () => this.history.pushAdd(element));
        const undo = this.canUndo();
        host.publishHistory(undo, false);
        if (!host.isFocusMode() || element.blockId === 'space:' + host.getFocusedBoxId()) {
            this.indexElement(element, host);
        }
        host.markRenderDirty(true);
    }

    getSurfaceElements(focusedBoxId: string | null): CanvasElement[] {
        const elements = this.document?.elements ?? [];
        if (!focusedBoxId) return elements;
        const blockId = 'space:' + focusedBoxId;
        return elements.filter(element => element.blockId === blockId);
    }

    private surfaceElements(host: DocumentSessionHost): CanvasElement[] {
        return this.getSurfaceElements(host.isFocusMode() ? host.getFocusedBoxId() : null);
    }

    eraseAtPoints(points: Point[], host: DocumentSessionHost): boolean {
        if (points.length === 0) return false;
        const radius = Math.max(10, host.getEraserRadius());
        const { left: contentLeft, width: contentWidth } = host.getContentGeometry();
        const kept: CanvasElement[] = [];
        let modified = false;
        const focusMode = host.isFocusMode();
        const focusedBoxId = host.getFocusedBoxId();
        const onlyHighlighter = host.isOnlyHighlighterEraser();
        const eraserMode = host.getEraserMode();

        for (const element of this.document.elements) {
            if (focusMode && element.blockId !== 'space:' + focusedBoxId) {
                kept.push(element);
                continue;
            }
            if (onlyHighlighter && !host.isHighlighter(element)) {
                kept.push(element);
                continue;
            }
            const blockTop = host.getBlockTop(element.blockId, element.anchorText);
            if (element.type === 'stroke') {
                if (eraserMode === 'reticle') {
                    const fragments = splitStrokeDoc(element, points, radius, contentLeft, contentWidth, blockTop, uuid);
                    if (fragments) {
                        kept.push(...fragments);
                        modified = true;
                    } else {
                        kept.push(element);
                    }
                } else if (strokeHitDoc(element, points, radius, contentLeft, contentWidth, blockTop)) {
                    modified = true;
                } else {
                    kept.push(element);
                }
            } else if (eraserMode === 'reticle') {
                const fragments = splitShapeDoc(element, points, radius, contentLeft, contentWidth, blockTop, uuid);
                if (fragments) {
                    kept.push(...fragments);
                    modified = true;
                } else {
                    kept.push(element);
                }
            } else if (shapeHitDoc(element, points, radius, contentLeft, contentWidth, blockTop)) {
                modified = true;
            } else {
                kept.push(element);
            }
        }

        if (modified) {
            const keptIds = new Set(kept.map(el => el.id));
            for (const el of this.document.elements) {
                if (!keptIds.has(el.id)) host.deleteStrokeCache(el.id);
            }
            this.document.elements = kept;
            clearDanglingBindings(this.surfaceElements(host));
            this.selection = [];
            host.hideLassoMenu();
            host.emitSelection();
            this.rebuildIndex(host);
        }
        return modified;
    }

    selectLasso(points: Point[], lassoMode: LassoMode, activeStart: Point | null, host: DocumentSessionHost): void {
        const surface = this.surfaceElements(host);
        if (lassoMode === 'rect' && activeStart && points.length > 0) {
            const end = points[points.length - 1];
            const rxMin = Math.min(activeStart.x, end.x);
            const rxMax = Math.max(activeStart.x, end.x);
            const ryMin = Math.min(activeStart.y, end.y);
            const ryMax = Math.max(activeStart.y, end.y);
            this.selection = surface.filter(element => {
                const b = host.getElementDocBounds(element);
                return b.minX <= rxMax && b.maxX >= rxMin && b.minY <= ryMax && b.maxY >= ryMin;
            });
        } else {
            if (points.length < 3) {
                if (points.length > 0) this.selectAt(points[0], host);
                else this.selection = [];
                return;
            }
            this.selection = surface.filter(element => {
                const b = host.getElementDocBounds(element);
                return pointInPolygon((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, points);
            });
        }
        host.emitSelection();
    }

    selectAt(point: Point, host: DocumentSessionHost): void {
        const surface = this.surfaceElements(host);
        const hit = [...surface].reverse().find(element => {
            if (element.type === 'shape') return this.hitTestShapeElement(element, point, 14, host);
            return contains(host.getElementDocBounds(element), point.x, point.y, 14);
        });
        if (hit) {
            this.selection = hit.url ? surface.filter(el => el.url === hit.url) : [hit];
        } else {
            this.selection = [];
        }
        host.emitSelection();
    }

    getSelectionDocBounds(host: DocumentSessionHost): BoundingBox | null {
        if (this.selection.length === 0) return null;
        let bounds = host.getElementDocBounds(this.selection[0]);
        for (let i = 1; i < this.selection.length; i++) {
            const b = host.getElementDocBounds(this.selection[i]);
            bounds = {
                minX: Math.min(bounds.minX, b.minX),
                minY: Math.min(bounds.minY, b.minY),
                maxX: Math.max(bounds.maxX, b.maxX),
                maxY: Math.max(bounds.maxY, b.maxY),
            };
        }
        return bounds;
    }

    getSelectedShape(): ShapeElement | null {
        if (this.selection.length !== 1) return null;
        const selected = this.selection[0];
        if (selected.type !== 'shape') return null;
        return this.document.elements.includes(selected) ? selected : null;
    }

    getAllReferencePoints(host: DocumentSessionHost, excludeElementId?: string): ReferencePoint[] {
        const points: ReferencePoint[] = [];
        const selSet = new Set(this.selection.map(el => el.id));
        for (const el of this.surfaceElements(host)) {
            if (el.id === excludeElementId || selSet.has(el.id)) continue;
            if (el.type === 'shape') {
                const geom = this.getShapeDocGeometry(el, host);
                const ports = getShapePlugin(el.shapeType).getSnapPorts(geom);
                points.push(...getShapeKeyPoints(geom, ports));
            }
        }
        return points;
    }

    getShapeDocGeometry(shape: ShapeElement, host: DocumentSessionHost): ShapeRenderGeometry {
        const anchor = host.getElementAnchorGeometry(shape.blockId, shape.anchorText);
        return shapeElementToGeometry(shape, anchor.originX, anchor.originY, anchor.scaleWidth);
    }

    hitTestShapeElement(shape: ShapeElement, point: Point, tolerance: number, host: DocumentSessionHost): boolean {
        const geom = this.getShapeDocGeometry(shape, host);
        const rot = geom.rotation ?? shape.rotation ?? 0;
        if (rot !== 0) {
            const plugin = getShapePlugin(shape.shapeType);
            const norm = plugin.normalizeGeometry(geom);
            const cx = (norm.x0 + norm.x1) / 2;
            const cy = (norm.y0 + norm.y1) / 2;
            const inv = rotatePoint(point.x, point.y, cx, cy, -rot);
            return plugin.hitTest(geom, inv, tolerance);
        }
        return getShapePlugin(shape.shapeType).hitTest(geom, point, tolerance);
    }

    isTapGesture(start: Point, end: Point | undefined): boolean {
        if (!end) return true;
        return Math.hypot(end.x - start.x, end.y - start.y) < SHAPE_TAP_SLOP_PX;
    }

    findShapeAtDocPoint(point: Point, tolerance: number, host: DocumentSessionHost): ShapeElement | null {
        return [...this.surfaceElements(host)].reverse().find(
            (el): el is ShapeElement => el.type === 'shape' && this.hitTestShapeElement(el, point, tolerance, host),
        ) ?? null;
    }

    selectShapeAt(point: Point, host: DocumentSessionHost): void {
        const hit = this.findShapeAtDocPoint(point, 14, host);
        this.selection = hit ? [hit] : [];
        host.emitSelection();
    }

    findSnapPort(point: { x: number; y: number }, host: DocumentSessionHost, excludeId?: string): SnapPortHit | null {
        return findNearestSnapPort(
            this.surfaceElements(host),
            point,
            MAGNETIC_SNAP_RADIUS_PX / host.getZoom(),
            host.getConnectorAdapter(),
            excludeId,
        );
    }

    resolveConnectorSnaps(
        shapeType: ShapeType,
        start: { x: number; y: number },
        end: { x: number; y: number },
        host: DocumentSessionHost,
    ): { start: SnapPortHit | null; end: SnapPortHit | null } {
        if (getShapePlugin(shapeType).isClosed) return { start: null, end: null };
        const startSnap = this.findSnapPort(start, host);
        let endSnap = this.findSnapPort(end, host);
        if (endSnap && startSnap && endSnap.elementId === startSnap.elementId && endSnap.portId === startSnap.portId) {
            endSnap = null;
        }
        return { start: startSnap, end: endSnap };
    }

    followConnectors(changedIds: ReadonlySet<string>, host: DocumentSessionHost): boolean {
        if (changedIds.size === 0) return false;
        const updated = followBoundConnectors(this.surfaceElements(host), changedIds, host.getConnectorAdapter());
        if (updated.length > 0) host.markRenderDirty(true);
        return updated.length > 0;
    }

    applyStyleToSelectedShapes(patch: ShapeStylePatch, host: DocumentSessionHost): boolean {
        if (host.isSuppressSelectionStyleSync()) return false;
        const tool = host.getTool();
        if (tool !== 'shape' && tool !== 'lasso') return false;
        const shapes = this.selection.filter((el): el is ShapeElement => el.type === 'shape');
        if (shapes.length === 0) return false;

        const now = Date.now();
        const key = `${shapes.map(s => s.id).join(',')}|${Object.keys(patch).sort().join(',')}`;
        if (now - this.lastShapeStyleEdit.at > SHAPE_STYLE_HISTORY_COALESCE_MS || this.lastShapeStyleEdit.key !== key) {
            this.recordHistory(host);
        }
        this.lastShapeStyleEdit = { at: now, key };

        for (const shape of shapes) {
            if (patch.color !== undefined) shape.style.color = patch.color;
            if (patch.width !== undefined) shape.style.width = patch.width;
            if (patch.opacity !== undefined) shape.style.opacity = patch.opacity;
            if (patch.pattern !== undefined) shape.style.pattern = patch.pattern;
            if (getShapePlugin(shape.shapeType).isClosed) {
                if (patch.fillEnabled !== undefined) shape.fillEnabled = patch.fillEnabled;
                if (patch.fillColor !== undefined) shape.fillColor = patch.fillColor;
                if (patch.fillPattern !== undefined) shape.fillPattern = patch.fillPattern;
                if (patch.fillOpacity !== undefined) shape.fillOpacity = patch.fillOpacity;
                if (patch.fillDensity !== undefined) shape.fillDensity = patch.fillDensity;
            }
            host.deleteStrokeCache(shape.id);
        }

        this.rebuildIndex(host);
        host.markRenderDirty(true);
        host.schedulePaint();
        this.persistSoon(host);
        host.emitCanvasDirty();
        return true;
    }

    linkSelection(target: string, host: DocumentSessionHost): void {
        if (this.selection.length === 0 || !target) return;
        this.recordHistory(host);
        const formatted = target.startsWith('[[') || /^https?:/i.test(target) ? target : `[[${target}]]`;
        for (const element of this.selection) {
            element.url = formatted;
        }
        this.rebuildIndex(host);
        host.emitSelection();
        this.persistSoon(host);
        host.schedulePaint();
        host.showToast(`Enlazado a ${formatted}`);
    }

    unlinkSelection(host: DocumentSessionHost): void {
        if (this.selection.length === 0) return;
        this.recordHistory(host);
        for (const element of this.selection) {
            delete element.url;
        }
        this.rebuildIndex(host);
        host.emitSelection();
        this.persistSoon(host);
        host.schedulePaint();
        host.showToast('Enlace eliminado de la selección');
    }

    shiftElementNormalized(element: CanvasElement, du: number, dv: number): void {
        element.bounds.minX += du;
        element.bounds.maxX += du;
        element.bounds.minY += dv;
        element.bounds.maxY += dv;
        if (element.type === 'shape') {
            mapShapeElementPoints(element, (u, v) => ({ x: u + du, y: v + dv }));
        } else {
            for (let i = 0; i < element.points.length; i += 4) {
                element.points[i] += du;
                element.points[i + 1] += dv;
            }
        }
    }

    duplicateSelection(host: DocumentSessionHost): void {
        const source = this.clipboard.length > 0 ? this.clipboard : this.selection;
        if (source.length === 0) return;
        this.recordHistory(host);
        const copies = JSON.parse(JSON.stringify(source)) as CanvasElement[];
        const offset = this.document.elements.length;
        const { width: contentWidth } = host.getContentGeometry();
        const du = 20 / contentWidth;
        const dv = 20 / contentWidth;
        const idMap = new Map<string, string>();
        for (let i = 0; i < copies.length; i++) {
            const newId = uuid();
            idMap.set(copies[i].id, newId);
            copies[i].id = newId;
            copies[i].zIndex = offset + i;
            this.shiftElementNormalized(copies[i], du, dv);
            this.document.elements.push(copies[i]);
        }
        for (const copy of copies) {
            if (copy.type !== 'shape') continue;
            for (const end of ['start', 'end'] as const) {
                const binding = end === 'start' ? copy.startBinding : copy.endBinding;
                if (!binding) continue;
                const mapped = idMap.get(binding.elementId);
                setBinding(copy, end, mapped ? { elementId: mapped, portId: binding.portId } : null);
            }
        }
        this.selection = copies;
        this.rebuildIndex(host);
        host.emitSelection();
        this.persistSoon(host);
        host.schedulePaint();
        host.showToast(`${copies.length} elemento(s) pegado(s)`);
    }

    deleteSelection(host: DocumentSessionHost): void {
        if (this.selection.length === 0) return;
        this.recordHistory(host);
        const ids = new Set(this.selection.map(element => element.id));
        for (const id of ids) host.deleteStrokeCache(id);
        this.document.elements = this.document.elements.filter(element => !ids.has(element.id));
        clearDanglingBindings(this.surfaceElements(host));
        this.selection = [];
        host.hideLassoMenu();
        this.rebuildIndex(host);
        this.persistSoon(host);
        host.schedulePaint();
        host.showToast('Elementos eliminados');
    }

    applyStyleToSelection(patch: { color?: string; width?: number; pattern?: StrokePattern }, host: DocumentSessionHost): void {
        if (this.selection.length === 0) return;
        this.recordHistory(host);
        for (const element of this.selection) {
            if (patch.color) element.style.color = patch.color;
            if (patch.width !== undefined) element.style.width = patch.width;
            if (patch.pattern) element.style.pattern = patch.pattern;
            host.deleteStrokeCache(element.id);
        }
        this.rebuildIndex(host);
        host.emitSelection();
        this.persistSoon(host);
        host.schedulePaint();
        host.showToast('Estilo aplicado a la selección');
    }

    changeSelectionOrder(front: boolean, host: DocumentSessionHost): void {
        if (this.selection.length === 0) return;
        this.recordHistory(host);
        const selectedIds = new Set(this.selection.map(element => element.id));
        const surface = this.surfaceElements(host);
        const selected = surface.filter(element => selectedIds.has(element.id));
        const remaining = surface.filter(element => !selectedIds.has(element.id));
        const ordered = front ? [...remaining, ...selected] : [...selected, ...remaining];
        const focusMode = host.isFocusMode();
        const focusedBoxId = host.getFocusedBoxId();
        let index = 0;
        this.document.elements = this.document.elements.map((element, zIndex) => {
            if (focusMode && element.blockId !== 'space:' + focusedBoxId) return element;
            const next = ordered[index++];
            next.zIndex = zIndex;
            return next;
        });
        this.rebuildIndex(host);
        this.persistSoon(host);
        host.schedulePaint();
        host.showToast(front ? 'Selección traída al frente' : 'Selección enviada al fondo');
    }

    translateSelection(dx: number, dy: number, persist: boolean, host: DocumentSessionHost): void {
        if (Math.abs(dx) + Math.abs(dy) < 0.5) return;
        const { width: contentWidth } = host.getContentGeometry();
        const du = dx / contentWidth;
        const dv = dy / contentWidth;
        for (const element of this.selection) {
            this.shiftElementNormalized(element, du, dv);
            host.deleteStrokeCache(element.id);
        }
        releaseDetachedBindings(this.selection);
        this.followConnectors(new Set(this.selection.map(element => element.id)), host);
        this.rebuildIndex(host);
        host.emitSelection();
        host.markRenderDirty(true);
        if (persist) this.persistSoon(host);
        host.schedulePaint();
    }

    reanchorSelection(host: DocumentSessionHost): void {
        for (const element of this.selection) {
            const bounds = host.getElementDocBounds(element);
            const centerX = (bounds.minX + bounds.maxX) / 2;
            const centerY = (bounds.minY + bounds.maxY) / 2;
            const newAnchor = host.anchorAt(centerX, centerY);

            if (newAnchor.blockId !== element.blockId) {
                const oldGeom = host.getElementAnchorGeometry(element.blockId, element.anchorText);
                const newGeom = host.getElementAnchorGeometry(newAnchor.blockId, newAnchor.text);

                if (element.type === 'stroke') {
                    for (let i = 0; i < element.points.length; i += 4) {
                        const docX = oldGeom.originX + element.points[i] * oldGeom.scaleWidth;
                        const docY = oldGeom.originY + element.points[i + 1] * oldGeom.scaleWidth;
                        let newU = (docX - newGeom.originX) / newGeom.scaleWidth;
                        let newV = (docY - newGeom.originY) / newGeom.scaleWidth;
                        if (newGeom.isBox) {
                            newU = Math.max(0, Math.min(1, newU));
                            newV = Math.max(0, newV);
                        }
                        element.points[i] = newU;
                        element.points[i + 1] = newV;
                    }
                    let minU = element.points[0];
                    let maxU = element.points[0];
                    let minV = element.points[1];
                    let maxV = element.points[1];
                    for (let i = 4; i < element.points.length; i += 4) {
                        minU = Math.min(minU, element.points[i]);
                        maxU = Math.max(maxU, element.points[i]);
                        minV = Math.min(minV, element.points[i + 1]);
                        maxV = Math.max(maxV, element.points[i + 1]);
                    }
                    element.bounds = { minX: minU, maxX: maxU, minY: minV, maxY: maxV };
                } else {
                    mapShapeElementPoints(element, (u, v) => {
                        const docX = oldGeom.originX + u * oldGeom.scaleWidth;
                        const docY = oldGeom.originY + v * oldGeom.scaleWidth;
                        let newU = (docX - newGeom.originX) / newGeom.scaleWidth;
                        let newV = (docY - newGeom.originY) / newGeom.scaleWidth;
                        if (newGeom.isBox) {
                            newU = Math.max(0, Math.min(1, newU));
                            newV = Math.max(0, newV);
                        }
                        return { x: newU, y: newV };
                    }, oldGeom.scaleWidth / newGeom.scaleWidth);
                }

                element.blockId = newAnchor.blockId;
                element.anchorText = newAnchor.text;

                if (newGeom.isBox) {
                    const boxId = newAnchor.blockId.slice(6);
                    const inkBottomPx = element.bounds.maxY * newGeom.scaleWidth;
                    if (inkBottomPx + 36 > newGeom.boxHeight) {
                        const neededH = Math.max(120, Math.ceil(inkBottomPx + 48));
                        host.applyBoxHeight(boxId, neededH);
                        host.queueSpaceHeightUpdate(boxId, neededH);
                    }
                }
            }
        }
    }

    getBoxHeightsSnapshot(): Record<string, number> {
        const heights: Record<string, number> = {};
        if (this.document.boxes) {
            for (const [id, meta] of Object.entries(this.document.boxes)) {
                heights[id] = meta.height;
            }
        }
        return heights;
    }

    restoreBoxHeights(targetHeights: Record<string, number>, host: DocumentSessionHost): void {
        for (const [boxId, targetH] of Object.entries(targetHeights)) {
            const currentH = host.getCurrentBoxHeight(boxId);
            if (currentH !== targetH) {
                host.applyBoxHeight(boxId, targetH);
                host.queueSpaceHeightUpdate(boxId, targetH);
            }
        }
    }

    canUndo(): boolean {
        if (this.liveSync && this.liveSync.isConnected) {
            return this.liveSync.engine.canLocalUndo;
        }
        return this.history.canUndo();
    }

    canRedo(): boolean {
        if (this.liveSync && this.liveSync.isConnected) {
            return this.liveSync.engine.canLocalRedo;
        }
        return this.history.canRedo();
    }

    performUndo(host: DocumentSessionHost): void {
        if (this.liveSync && this.liveSync.isConnected) {
            if (this.liveSync.performLocalUndo()) {
                this.persistSoon(host);
                host.showToast('Deshecho');
            }
            return;
        }
        const entry = this.history.popUndo();
        if (!entry) return;
        this.selection = [];
        host.hideLassoMenu();
        if (entry.kind === 'add') {
            this.history.pushRedoEntry(entry);
            const idx = this.document.elements.findIndex(el => el.id === entry.element.id);
            if (idx !== -1) this.document.elements.splice(idx, 1);
            this.index.remove(entry.element.id);
            host.deleteStrokeCache(entry.element.id);
            host.markRenderDirty(true);
            host.paint();
        } else {
            this.history.pushRedoEntry({
                kind: 'snapshot',
                elements: cloneElements(this.document.elements),
                boxHeights: this.getBoxHeightsSnapshot(),
            });
            this.document.elements = cloneElements(entry.elements);
            if (entry.boxHeights) this.restoreBoxHeights(entry.boxHeights, host);
            host.clearStrokeCache();
            this.rebuildIndex(host);
            host.markRenderDirty(true);
            host.paint();
        }
        this.persistSoon(host);
        host.publishHistory(this.canUndo(), this.canRedo());
        host.showToast('Deshecho');
    }

    performRedo(host: DocumentSessionHost): void {
        if (this.liveSync && this.liveSync.isConnected) {
            if (this.liveSync.performLocalRedo()) {
                this.persistSoon(host);
                host.showToast('Rehecho');
            }
            return;
        }
        const entry = this.history.popRedo();
        if (!entry) return;
        this.selection = [];
        host.hideLassoMenu();
        if (entry.kind === 'add') {
            this.history.pushUndoEntry(entry);
            this.document.elements.push(entry.element);
            if (!host.isFocusMode() || entry.element.blockId === 'space:' + host.getFocusedBoxId()) {
                this.indexElement(entry.element, host);
            }
            host.markRenderDirty(true);
            host.paint();
        } else {
            this.history.pushUndoEntry({
                kind: 'snapshot',
                elements: cloneElements(this.document.elements),
                boxHeights: this.getBoxHeightsSnapshot(),
            });
            this.document.elements = cloneElements(entry.elements);
            if (entry.boxHeights) this.restoreBoxHeights(entry.boxHeights, host);
            host.clearStrokeCache();
            this.rebuildIndex(host);
            host.markRenderDirty(true);
            host.paint();
        }
        this.persistSoon(host);
        host.publishHistory(this.canUndo(), this.canRedo());
        host.showToast('Rehecho');
    }

    recordHistory(host: DocumentSessionHost): void {
        if (this.liveSync && !this.liveSyncBeforeElements) {
            this.liveSyncBeforeElements = cloneElements(this.document.elements);
        }
        this.commitHistorySnapshot(this.createHistorySnapshot(host), host);
    }

    createHistorySnapshot(host: DocumentSessionHost): HistorySnapshot {
        return host.timeMetric('history', () => ({
            elements: cloneElements(this.document.elements),
            boxHeights: this.getBoxHeightsSnapshot(),
        }));
    }

    commitHistorySnapshot(snapshot: HistorySnapshot, host: DocumentSessionHost): void {
        this.history.pushSnapshot(snapshot.elements, snapshot.boxHeights);
        host.publishHistory(this.canUndo(), false);
    }

    rebuildIndex(host: DocumentSessionHost): void {
        host.timeMetric('index', () => {
            this.index.clear();
            for (const element of this.surfaceElements(host)) {
                this.index.add(element, host.getElementDocBounds(element));
            }
            host.markRenderDirty(true);
        });
    }

    indexElement(element: CanvasElement, host: DocumentSessionHost): void {
        host.timeMetric('index', () => {
            this.index.add(element, host.getElementDocBounds(element));
        });
        host.markRenderDirty(true);
    }

    updateDocumentLayoutHint(host: DocumentSessionHost): void {
        if (host.isFocusMode()) return;
        const { left: contentLeft, width: contentWidth } = host.getContentGeometry();
        if (contentWidth > 0) {
            const anchorTops: Record<string, number> = {};
            for (const [key, val] of host.getBlockPositionCacheEntries()) {
                anchorTops[key] = val;
            }
            this.document.layoutHint = {
                contentWidth,
                contentLeft,
                updatedAt: Date.now(),
                anchorTops,
            };
        }
    }

    updateBoxesMetadata(host: DocumentSessionHost): void {
        const spaceBlocks = host.querySpaceBlocks();
        if (!this.document.boxes) {
            this.document.boxes = {};
        }
        for (const blockEl of spaceBlocks) {
            const spaceId = blockEl.dataset.apoloSpaceId || blockEl.dataset.apoloSpace;
            if (!spaceId) continue;
            const h = parseInt(blockEl.dataset.apoloHeight || blockEl.style.height || '180', 10);
            const existing = this.document.boxes[spaceId] || { height: h };
            existing.height = h;
            const top = host.getBlockPositionTop(`space:${spaceId}`);
            if (top !== undefined) {
                existing.lastTop = top;
            }
            this.document.boxes[spaceId] = existing;
        }
    }

    persistSoon(host: DocumentSessionHost): void {
        if (this.liveSync && this.liveSyncBeforeElements) {
            const before = this.liveSyncBeforeElements;
            this.liveSyncBeforeElements = null;
            this.liveSync.emitLocalElementsDiff(before, this.document.elements);
        }
        this.document.updatedAt = Date.now();
        this.notifySiblings();
        if (this.liveSync?.shouldSuppressVaultWrites) {
            return;
        }
        this.updateDocumentLayoutHint(host);
        this.updateBoxesMetadata(host);
        host.enqueuePersistence();
    }

    attachLiveSync(session: LiveSyncSession | null, host: DocumentSessionHost): void {
        this.liveSync = session;
        this.activeLiveStrokeId = '';
        this.liveSyncBeforeElements = null;
        host.publishHistory(this.canUndo(), this.canRedo());
        host.schedulePaint();
    }

    createLiveSyncBridge(host: DocumentSessionHost, onRoleChanged?: (isWriter: boolean) => void): LiveSyncSessionBridge {
        return {
            getDocument: () => this.document,
            applyRemoteMutations: (results: ApplyOpResult[], shouldPersist: boolean) =>
                this.applyRemoteSyncMutations(results, shouldPersist, host),
            requestLiveRepaint: () => host.schedulePaint(),
            getFocusedBoxId: () => host.getFocusedBoxId(),
            onRoleChanged,
        };
    }

    applyRemoteSyncMutations(results: ApplyOpResult[], shouldPersist: boolean, host: DocumentSessionHost): void {
        if (host.isDestroyed() || results.length === 0) return;
        let needsFullRepaint = false;
        let touchedSurface = false;
        const focusMode = host.isFocusMode();
        const focusedBoxId = host.getFocusedBoxId();

        for (const res of results) {
            if (res.kind === 'upsert' && res.element) {
                host.deleteStrokeCache(res.element.id);
                const onSurface = !focusMode || res.element.blockId === 'space:' + focusedBoxId;
                if (onSurface) {
                    const prevDirty = host.isRenderDirty();
                    this.indexElement(res.element, host);
                    if (res.isNew && !prevDirty && !needsFullRepaint) {
                        host.markRenderDirty(false);
                        if (!host.paintRemoteElementIncremental(res.element)) {
                            needsFullRepaint = true;
                        }
                    } else {
                        needsFullRepaint = true;
                    }
                    touchedSurface = true;
                }
            } else if (res.kind === 'delete' && res.elementId) {
                this.index.remove(res.elementId);
                host.deleteStrokeCache(res.elementId);
                needsFullRepaint = true;
                touchedSurface = true;
            } else if (res.kind === 'box' && res.boxId && res.meta) {
                host.applyBoxHeight(res.boxId, res.meta.height, false);
                this.rebuildIndex(host);
                needsFullRepaint = true;
                touchedSurface = true;
            }
        }

        if (needsFullRepaint) host.markRenderDirty(true);
        if (touchedSurface) host.schedulePaint();
        if (shouldPersist) this.persistSoon(host);
        else if (touchedSurface) this.notifySiblings();
        host.publishHistory(this.canUndo(), this.canRedo());
    }

    destroy(): void {
        this.shared.views.delete(this);
        this.onSiblingChange = undefined;
        if (!this.shared.views.size) {
            this.history.clear();
            this.liveSync = null;
        }
        this.index.clear();
        this.selection = [];
        this.clipboard = [];
        this.activeLiveStrokeId = '';
        this.liveSyncBeforeElements = null;
    }
}
