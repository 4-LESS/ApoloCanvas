import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { InkRenderer, type InkRendererHost } from '../src/engine/render/InkRenderer.ts';
import { PointBuffer } from '../src/engine/input/PointBuffer.ts';
import type { ShapeElement, StrokeElement } from '../src/core/types.ts';
import { setupMockDom } from './helpers/mockDom.ts';

function createRenderHost(overrides: Partial<InkRendererHost> = {}) {
    const dom = setupMockDom();
    const layer = document.createElement('div');
    const scroller = document.createElement('div');
    scroller.clientWidth = 800;
    scroller.clientHeight = 600;
    const wet = document.createElement('canvas');
    const dry = document.createElement('canvas');
    const highlighterDry = document.createElement('canvas');
    wet.width = dry.width = highlighterDry.width = 800;
    wet.height = dry.height = highlighterDry.height = 600;

    const noop = () => {};
    const makeCtx = () => ({
        save: noop,
        restore: noop,
        setTransform: noop,
        clearRect: noop,
        beginPath: noop,
        rect: noop,
        clip: noop,
        moveTo: noop,
        lineTo: noop,
        arc: noop,
        stroke: noop,
        fill: noop,
        setLineDash: noop,
        drawImage: noop,
    } as unknown as CanvasRenderingContext2D);

    let geomCacheBegan = 0;
    let geomCacheEnded = 0;
    const host: InkRendererHost = {
        isDestroyed: () => false,
        isLiveTransforming: () => false,
        isReadonly: () => false,
        isFocusMode: () => false,
        getViewport: () => scroller,
        getScroller: () => scroller,
        getLayer: () => layer,
        getCanvases: () => ({ wet, dry, highlighterDry }),
        getContexts: () => ({ wet: makeCtx(), dry: makeCtx(), highlighterDry: makeCtx() }),
        getZoom: () => 1,
        getLastAppliedZoom: () => 1,
        applyContentZoom: noop,
        getCurrentScroll: () => ({ left: 20, top: 40 }),
        getDpr: () => 1,
        beginPaintGeomCache: () => { geomCacheBegan++; },
        endPaintGeomCache: () => { geomCacheEnded++; },
        getElementAnchorGeometry: () => ({ originX: 0, scaleWidth: 600, originY: 0, boxHeight: 0, isBox: false }),
        queryVisible: () => [],
        findSpaceElementById: () => null,
        findShapeById: () => null,
        getShapeDocGeometry: () => ({ x0: 0, y0: 0, x1: 10, y1: 10, regularize: false }),
        paintRemoteOverlay: noop,
        getHoverSnapPort: () => null,
        getTool: () => 'pen',
        getShapeType: () => 'rectangle',
        isBarrelActive: () => false,
        isMovingSelection: () => false,
        hasHandleDrag: () => false,
        isStraightenLines: () => false,
        isShiftDown: () => false,
        getSnapPreview: () => null,
        getActiveStart: () => null,
        getActiveAnchor: () => null,
        getPoints: () => new PointBuffer(),
        readActivePoints: () => [],
        getLassoMode: () => 'freehand',
        getEraserRadius: () => 16,
        getEraserMode: () => 'whole',
        getStyle: () => ({ color: '#000', width: 2, opacity: 1, pattern: 'solid' }),
        getPenProfileId: () => 'ball',
        getShapeToolState: () => ({}),
        getDocumentContentBounds: () => ({ contentTop: 0 }),
        getLiveBakeState: () => ({
            liveBakeCanvas: null,
            liveBakeKey: '',
            liveBakedCount: 0,
            liveBakeTransform: null,
        }),
        getPrediction: () => ({ active: false, point: { x: 0, y: 0 } }),
        resolveConnectorSnaps: () => ({ start: null, end: null }),
        getAllReferencePoints: () => [],
        setActiveAlignmentGuides: noop,
        getActiveAlignmentGuides: () => [],
        hasSelection: () => false,
        paintSelection: noop,
        ...overrides,
    };

    return {
        dom,
        host,
        layer,
        wet,
        dry,
        highlighterDry,
        getCacheCounts: () => ({ geomCacheBegan, geomCacheEnded }),
    };
}

describe('InkRenderer (Phase 3.4)', () => {
    it('caps DPR backing dimensions at 4096px and estimates layer + cache memory', () => {
        const renderer = new InkRenderer();
        assert.deepEqual(renderer.computeBackingSize(1400, 876, 2), { width: 2800, height: 1752 });
        assert.deepEqual(renderer.computeBackingSize(3000, 2500, 2), { width: 4096, height: 4096 });

        renderer.strokeCache.set('s1', { width: 100, height: 100 } as unknown as HTMLCanvasElement);
        const stats = renderer.estimateMemoryBytes([{ width: 1000, height: 500 }]);
        assert.equal(stats.layerBytes, 1000 * 500 * 4);
        assert.equal(stats.cacheBytes, 100 * 100 * 4);
        assert.equal(stats.totalBytes, stats.layerBytes + stats.cacheBytes);

        renderer.destroy();
        assert.equal(renderer.strokeCache.size, 0);
        assert.equal(renderer.lastPaintState, null);
    });

    it('positionLayer pins to 0px in Focus mode and scroll offset in editor mode', () => {
        const { dom, layer } = createRenderHost();
        try {
            const renderer = new InkRenderer();
            renderer.positionLayer(layer, true, 120, 340);
            assert.equal(layer.style.top, '0px');
            assert.equal(layer.style.left, '0px');

            renderer.positionLayer(layer, false, 120, 340);
            assert.equal(layer.style.top, '340px');
            assert.equal(layer.style.left, '120px');
        } finally {
            dom.teardown();
        }
    });

    it('resizeCanvases caps at 4096px and marks renderDirty only when backing dimensions change', () => {
        const { dom, layer, wet, dry, highlighterDry } = createRenderHost();
        try {
            const renderer = new InkRenderer();
            renderer.renderDirty = false;
            const changed = renderer.resizeCanvases(layer, { wet, dry, highlighterDry }, 3000, 2500, 2);
            assert.equal(changed, true);
            assert.equal(wet.width, 4096);
            assert.equal(wet.height, 4096);
            assert.equal(renderer.renderDirty, true);

            renderer.renderDirty = false;
            const unchanged = renderer.resizeCanvases(layer, { wet, dry, highlighterDry }, 3000, 2500, 2);
            assert.equal(unchanged, false);
            assert.equal(renderer.renderDirty, false);
        } finally {
            dom.teardown();
        }
    });

    it('isHighlighter classifies highlighter strokes and rejects shapes', () => {
        const renderer = new InkRenderer();
        const mkStroke = (style: StrokeElement['style']): StrokeElement => ({
            id: 's1',
            type: 'stroke',
            blockId: 'line:0',
            points: [0, 0, 0.5, 0],
            style,
            bounds: { minX: 0, maxX: 1, minY: 0, maxY: 1 },
            zIndex: 1,
        });
        assert.equal(renderer.isHighlighter(mkStroke({ color: '#000', width: 2, opacity: 1, pattern: 'solid', isHighlighter: true })), true);
        assert.equal(renderer.isHighlighter(mkStroke({ color: '#000', width: 2, opacity: 1, pattern: 'solid', profile: 'hlr' })), true);
        assert.equal(renderer.isHighlighter(mkStroke({ color: '#F5C400', width: 6, opacity: 0.45, pattern: 'solid' })), true);
        assert.equal(renderer.isHighlighter(mkStroke({ color: '#000', width: 2, opacity: 1, pattern: 'solid' })), false);
        assert.equal(renderer.isHighlighter({ id: 'sh1', type: 'shape' } as unknown as ShapeElement), false);
    });

    it('paintRemoteElementIncremental requires clean renderDirty and matching lastPaintState', () => {
        const { dom, host } = createRenderHost();
        try {
            const renderer = new InkRenderer();
            const stroke: StrokeElement = {
                id: 's-remote',
                type: 'stroke',
                blockId: 'line:0',
                points: [0.1, 0.1, 0.5, 0, 0.2, 0.2, 0.5, 10],
                style: { color: '#000', width: 2, opacity: 1, pattern: 'solid' },
                bounds: { minX: 0.1, maxX: 0.2, minY: 0.1, maxY: 0.2 },
                zIndex: 1,
            };

            assert.equal(renderer.paintRemoteElementIncremental(stroke, host), false);
            renderer.renderDirty = false;
            renderer.lastPaintState = { zoom: 1.5, sx: 20, sy: 40 };
            assert.equal(renderer.paintRemoteElementIncremental(stroke, host), false);

            renderer.lastPaintState = { zoom: 1, sx: 20, sy: 40 };
            assert.equal(renderer.paintRemoteElementIncremental(stroke, host), true);
        } finally {
            dom.teardown();
        }
    });

    it('paint updates lastPaintState, clears renderDirty, and skips when liveTransforming', () => {
        let liveTransforming = true;
        const { dom, host, getCacheCounts } = createRenderHost({
            isLiveTransforming: () => liveTransforming,
        });
        try {
            const renderer = new InkRenderer();
            renderer.paint(host);
            assert.equal(getCacheCounts().geomCacheBegan, 0);

            liveTransforming = false;
            renderer.paint(host);
            assert.equal(getCacheCounts().geomCacheBegan, 1);
            assert.equal(getCacheCounts().geomCacheEnded, 1);
            assert.equal(renderer.renderDirty, false);
            assert.deepEqual(renderer.lastPaintState, { zoom: 1, sx: 20, sy: 40 });
        } finally {
            dom.teardown();
        }
    });
});
