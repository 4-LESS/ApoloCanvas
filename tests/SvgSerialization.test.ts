import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    renderBoxSvg,
    parseBoxSvg,
    renderSvg,
    renderElement,
    computeBoxPreviewSvgHash,
    type BoxSvgRenderMeta,
} from '../src/io/PersistenceQueue.ts';
import { StrokeSvgCache } from '../src/io/svg/StrokeSvgCache.ts';
import { renderBoxSvg as renderBoxSvgDirect } from '../src/io/svg/SvgSerializer.ts';
import type { CanvasElement, PageDocument, ShapeElement, StrokeElement } from '../src/core/types.ts';

function makeStroke(overrides: Partial<StrokeElement> = {}): StrokeElement {
    return {
        id: 'stroke-1',
        type: 'stroke',
        zIndex: 1,
        points: [0.1, 0.1, 0.3, 0, 0.25, 0.2, 0.7, 16, 0.4, 0.25, 0.5, 32],
        bounds: { minX: 0.1, minY: 0.1, maxX: 0.4, maxY: 0.25 },
        style: {
            color: '#1e1e1e',
            width: 3,
            opacity: 1,
            pattern: 'solid',
            profile: 'ball',
            lineCap: 'round',
        },
        ...overrides,
    };
}

function makeShape(overrides: Partial<ShapeElement> = {}): ShapeElement {
    return {
        id: 'shape-1',
        type: 'shape',
        zIndex: 2,
        shapeType: 'rectangle',
        startX: 0.1,
        startY: 0.1,
        endX: 0.45,
        endY: 0.3,
        bounds: { minX: 0.1, minY: 0.1, maxX: 0.45, maxY: 0.3 },
        style: {
            color: '#2563eb',
            width: 2,
            opacity: 1,
            pattern: 'solid',
        },
        ...overrides,
    };
}

describe('Phase 3D.4 · SVG serialization and preview reference suite', () => {
    test('renderSvg produces deterministic full-page SVG for empty and populated documents', () => {
        const emptyDoc: PageDocument = {
            version: 2,
            elements: [],
        };
        const emptySvg = renderSvg(emptyDoc);
        assert.ok(emptySvg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="-16 -16 832 632" width="832" height="632">'));
        assert.ok(!emptySvg.includes('<defs>'));

        const stroke = makeStroke();
        const rect = makeShape({
            fillEnabled: true,
            fillColor: '#93c5fd',
            fillOpacity: 0.4,
            fillPattern: 'hachure',
        });
        const doc: PageDocument = {
            version: 2,
            elements: [stroke, rect],
        };
        const svgA = renderSvg(doc);
        const svgB = renderSvg(doc);
        assert.strictEqual(svgA, svgB);
        assert.ok(svgA.includes('<defs>'));
        assert.ok(svgA.includes('viewBox="64 64 312 192"'));
    });

    test('renderBoxSvg handles light/dark themes, named themes, custom backgrounds, and omitDefaultBg', () => {
        const lightSvg = renderBoxSvg('box-theme', [], 600, 240, { bgTheme: 'default', isDarkTheme: false });
        const darkSvg = renderBoxSvg('box-theme', [], 600, 240, { bgTheme: 'default', isDarkTheme: true });
        const pitchSvg = renderBoxSvg('box-theme', [], 600, 240, { bgTheme: 'pitch-black', isDarkTheme: false });
        const graphiteSvg = renderBoxSvg('box-theme', [], 600, 240, { bgTheme: 'graphite', isDarkTheme: false });
        const customSvg = renderBoxSvg('box-theme', [], 600, 240, { customBgColor: '#fef3c7', isDarkTheme: true });
        const inlineSvg = renderBoxSvg('box-theme', [], 600, 240, { bgTheme: 'default', omitDefaultBg: true, isDarkTheme: true });

        assert.ok(lightSvg.includes('fill="#f4f5f8"'));
        assert.ok(darkSvg.includes('fill="#1f1f21"'));
        assert.ok(pitchSvg.includes('fill="#000000"'));
        assert.ok(graphiteSvg.includes('fill="#27272a"'));
        assert.ok(customSvg.includes('fill="#fef3c7"'));
        assert.ok(!inlineSvg.includes('fill="#1f1f21"'));
        assert.ok(!inlineSvg.includes('data-apolo-box-record='));
        assert.ok(darkSvg.includes('data-apolo-box-record='));
    });

    test('renderBoxSvg renders dots, grid, ruled, and none grid styles with expected step density', () => {
        const dots = renderBoxSvg('grid-box', [], 800, 280, { gridStyle: 'dots', gridDensity: 32, isDarkTheme: true });
        const grid = renderBoxSvg('grid-box', [], 800, 280, { gridStyle: 'grid', gridDensity: 20, isDarkTheme: true });
        const ruled = renderBoxSvg('grid-box', [], 800, 280, { gridStyle: 'ruled', gridDensity: 25, isDarkTheme: true });
        const none = renderBoxSvg('grid-box', [], 800, 280, { gridStyle: 'none', gridDensity: 32, isDarkTheme: true });

        assert.ok(dots.includes('id="apolo-grid-grid-box" width="25" height="25"'));
        assert.ok(dots.includes('<circle'));
        assert.ok(grid.includes('width="40" height="40"'));
        assert.ok(grid.includes('M 40 0 L 0 0 0 40'));
        assert.ok(ruled.includes('height="32"'));
        assert.ok(ruled.includes('<line x1="0" y1="32" x2="100%" y2="32"'));
        assert.ok(!none.includes('apolo-grid-'));
    });

    test('renderElement renders solid pressure strokes, single dots, dashed/dotted strokes, highlighters, and rotated shapes', () => {
        const pressure = renderElement(makeStroke({ style: { color: '#111111', width: 4, opacity: 1, pattern: 'solid', profile: 'fountain' } }), 800);
        const dot = renderElement(makeStroke({
            id: 'dot-1',
            points: [0.5, 0.25, 0.5, 0],
            style: { color: '#ef4444', width: 6, opacity: 0.8, pattern: 'dashed' },
        }), 800);
        const dashed = renderElement(makeStroke({
            id: 'dash-1',
            style: { color: '#10b981', width: 3, opacity: 0.9, pattern: 'dashed' },
        }), 800);
        const dotted = renderElement(makeStroke({
            id: 'dotted-1',
            style: { color: '#3b82f6', width: 3, opacity: 0.9, pattern: 'dotted' },
        }), 800);
        const highlighter = renderElement(makeStroke({
            id: 'hl-1',
            style: { color: '#fde047', width: 16, opacity: 0.35, pattern: 'solid', isHighlighter: true, profile: 'hlr' },
        }), 800);
        const rotated = renderElement(makeShape({
            id: 'rot-1',
            rotation: Math.PI / 4,
            fillEnabled: true,
            fillColor: '#a78bfa',
            fillOpacity: 0.5,
            fillPattern: 'solid',
        }), 800);

        assert.ok(pressure.length > 0 && pressure.includes('<path'));
        assert.ok(dot.includes('<circle cx="400" cy="200" r="3" fill="#ef4444" opacity="0.8"/>'));
        assert.ok(dashed.includes('stroke-dasharray="9 6"') && dashed.includes('stroke-linecap="butt"'));
        assert.ok(dotted.includes('stroke-dasharray="0.5 6.6"') && dotted.includes('stroke-linecap="round"'));
        assert.ok(highlighter.includes('<path d="M 80 80 L 200 160 L 320 200"') && highlighter.includes('stroke-width="16"'));
        assert.ok(rotated.includes('transform="rotate(45.00'));
    });

    test('renderBoxSvg and parseBoxSvg escape XML safely, strip cacheCanvas, and round-trip metadata', () => {
        const strokeWithCache = makeStroke({
            id: 's-cache',
            style: { color: '#111" onclick="x', width: 3, opacity: 1, pattern: 'dashed' },
        });
        (strokeWithCache as StrokeElement & { cacheCanvas?: unknown }).cacheCanvas = { dummy: true };

        const meta: BoxSvgRenderMeta = {
            height: 360,
            lastTop: 120,
            gridVisible: false,
            gridStyle: 'ruled',
            gridDensity: 24,
            snapToGrid: true,
            bgTheme: 'custom',
            customBgColor: '#fff" data-x="<&>',
            accentColor: 'teal',
            borderOutline: true,
            isDarkTheme: false,
        };

        const svg = renderBoxSvg('box&"<1>', [strokeWithCache, makeShape()], 800, 360, meta);
        assert.ok(svg.includes('fill="#fff&quot; data-x=&quot;&lt;&amp;&gt;"'));
        assert.ok(!svg.includes('cacheCanvas'));

        const parsed = parseBoxSvg(svg, 'fallback-id');
        assert.ok(parsed);
        assert.strictEqual(parsed.boxId, 'box&"<1>');
        assert.strictEqual(parsed.height, 360);
        assert.strictEqual(parsed.lastTop, 120);
        assert.strictEqual(parsed.gridVisible, false);
        assert.strictEqual(parsed.gridStyle, 'ruled');
        assert.strictEqual(parsed.gridDensity, 24);
        assert.strictEqual(parsed.snapToGrid, true);
        assert.strictEqual(parsed.bgTheme, 'custom');
        assert.strictEqual(parsed.customBgColor, '#fff" data-x="<&>');
        assert.strictEqual(parsed.accentColor, 'teal');
        assert.strictEqual(parsed.borderOutline, true);
        assert.strictEqual(parsed.elements.length, 2);
        assert.strictEqual('cacheCanvas' in parsed.elements[0], false);
    });

    test('parseBoxSvg remains compatible with legacy single-quoted records and rejects malformed SVG', () => {
        const legacyPayload = JSON.stringify({
            height: 410,
            elements: [makeShape({ id: 'legacy-shape' })],
        }).replace(/'/g, '&apos;');
        const legacySvg = `<svg xmlns="http://www.w3.org/2000/svg" data-apolo-box-record='${legacyPayload}'></svg>`;

        const parsed = parseBoxSvg(legacySvg, 'legacy-fallback-box');
        assert.ok(parsed);
        assert.strictEqual(parsed.boxId, 'legacy-fallback-box');
        assert.strictEqual(parsed.height, 410);
        assert.strictEqual(parsed.elements.length, 1);

        assert.strictEqual(parseBoxSvg(''), null);
        assert.strictEqual(parseBoxSvg('<svg></svg>'), null);
        assert.strictEqual(parseBoxSvg('<svg data-apolo-box-record="{not-json}"></svg>'), null);
    });

    test('computeBoxPreviewSvgHash is deterministic and sensitive to theme, layout, and element changes', () => {
        const stroke = makeStroke();
        const shape = makeShape();
        const baseMeta: BoxSvgRenderMeta = {
            gridStyle: 'dots',
            gridDensity: 32,
            bgTheme: 'default',
            isDarkTheme: true,
        };

        const h1 = computeBoxPreviewSvgHash('box-h', [stroke, shape], 800, 280, baseMeta);
        const h2 = computeBoxPreviewSvgHash('box-h', [stroke, shape], 800, 280, baseMeta);
        assert.strictEqual(h1, h2);

        const hLight = computeBoxPreviewSvgHash('box-h', [stroke, shape], 800, 280, { ...baseMeta, isDarkTheme: false });
        const hGrid = computeBoxPreviewSvgHash('box-h', [stroke, shape], 800, 280, { ...baseMeta, gridStyle: 'grid' });
        const hMovedStroke = computeBoxPreviewSvgHash('box-h', [
            makeStroke({ points: [0.2, 0.1, 0.3, 0, 0.25, 0.2, 0.7, 16, 0.4, 0.25, 0.5, 32] }),
            shape,
        ], 800, 280, baseMeta);

        assert.notStrictEqual(h1, hLight);
        assert.notStrictEqual(h1, hGrid);
        assert.notStrictEqual(h1, hMovedStroke);
    });

    test('serialization and hashing do not mutate input elements, metadata, or documents', () => {
        const stroke = makeStroke();
        const shape = makeShape();
        const elements: CanvasElement[] = [stroke, shape];
        const meta: BoxSvgRenderMeta = {
            height: 280,
            gridStyle: 'dots',
            gridDensity: 32,
            bgTheme: 'default',
            isDarkTheme: true,
        };
        const doc: PageDocument = { version: 2, elements };

        const beforeElements = JSON.stringify(elements);
        const beforeMeta = JSON.stringify(meta);

        renderBoxSvg('box-immut', elements, 800, 280, meta);
        computeBoxPreviewSvgHash('box-immut', elements, 800, 280, meta);
        renderSvg(doc);

        assert.strictEqual(JSON.stringify(elements), beforeElements);
        assert.strictEqual(JSON.stringify(meta), beforeMeta);
    });

    test('two notes with identical stroke IDs and different geometries render independent SVGs', () => {
        const strokeNoteA = makeStroke({
            id: 'shared-stroke-id',
            points: [0.05, 0.05, 0.5, 0, 0.15, 0.10, 0.5, 16, 0.25, 0.15, 0.5, 32],
            bounds: { minX: 0.05, minY: 0.05, maxX: 0.25, maxY: 0.15 },
        });
        const strokeNoteB = makeStroke({
            id: 'shared-stroke-id',
            points: [0.55, 0.45, 0.5, 0, 0.70, 0.50, 0.5, 16, 0.85, 0.65, 0.5, 32],
            bounds: { minX: 0.55, minY: 0.45, maxX: 0.85, maxY: 0.65 },
        });

        const svgA = renderBoxSvg('box-1', [strokeNoteA], 800, 280, { isDarkTheme: true });
        const svgB = renderBoxSvg('box-1', [strokeNoteB], 800, 280, { isDarkTheme: true });
        assert.notStrictEqual(svgA, svgB);

        const parsedA = parseBoxSvg(svgA);
        const parsedB = parseBoxSvg(svgB);
        assert.ok(parsedA && parsedB);
        assert.strictEqual((parsedA.elements[0] as StrokeElement).points[0], 0.05);
        assert.strictEqual((parsedB.elements[0] as StrokeElement).points[0], 0.55);
    });

    test('StrokeSvgCache never collides on identical id + start point + pointLength with different trajectory', () => {
        const sharedCache = new StrokeSvgCache();
        const strokeA = makeStroke({
            id: 'same-id-same-start',
            points: [0.1, 0.1, 0.5, 0, 0.2, 0.15, 0.5, 16, 0.3, 0.2, 0.5, 32],
            bounds: { minX: 0.1, minY: 0.1, maxX: 0.3, maxY: 0.2 },
        });
        const strokeB = makeStroke({
            id: 'same-id-same-start',
            points: [0.1, 0.1, 0.5, 0, 0.6, 0.75, 0.5, 16, 0.9, 0.85, 0.5, 32],
            bounds: { minX: 0.1, minY: 0.1, maxX: 0.9, maxY: 0.85 },
        });

        const svgA = renderBoxSvgDirect('box-1', [strokeA], 800, 280, { isDarkTheme: true }, sharedCache);
        const svgB = renderBoxSvgDirect('box-1', [strokeB], 800, 280, { isDarkTheme: true }, sharedCache);
        assert.notStrictEqual(svgA, svgB, 'Strokes with identical id and start point but different trajectory must never collide');

        const isolatedCache = new StrokeSvgCache();
        const svgBFromCold = renderBoxSvgDirect('box-1', [strokeB], 800, 280, { isDarkTheme: true }, isolatedCache);
        assert.strictEqual(svgB, svgBFromCold, 'Warm cache and isolated cold cache must produce identical SVG');
        assert.strictEqual(isolatedCache.size, 1);
        isolatedCache.clear();
        assert.strictEqual(isolatedCache.size, 0);
    });

    test('3D.10: computeBoxPreviewSvgHash detects interior trajectory and pressure-only edits with identical endpoints and bounds', () => {
        const strokeA = makeStroke({
            id: 'same-id-preview',
            points: [0.1, 0.1, 0.5, 0, 0.25, 0.15, 0.5, 16, 0.4, 0.25, 0.5, 32],
            bounds: { minX: 0.1, minY: 0.1, maxX: 0.4, maxY: 0.25 },
        });
        const strokeDifferentInterior = makeStroke({
            id: 'same-id-preview',
            points: [0.1, 0.1, 0.5, 0, 0.30, 0.22, 0.5, 16, 0.4, 0.25, 0.5, 32],
            bounds: { minX: 0.1, minY: 0.1, maxX: 0.4, maxY: 0.25 },
        });
        const strokeDifferentPressure = makeStroke({
            id: 'same-id-preview',
            points: [0.1, 0.1, 0.15, 0, 0.25, 0.15, 0.95, 16, 0.4, 0.25, 0.2, 32],
            bounds: { minX: 0.1, minY: 0.1, maxX: 0.4, maxY: 0.25 },
        });

        const meta: BoxSvgRenderMeta = { isDarkTheme: true };
        const hashA = computeBoxPreviewSvgHash('box-p', [strokeA], 800, 500, meta);
        const hashInterior = computeBoxPreviewSvgHash('box-p', [strokeDifferentInterior], 800, 500, meta);
        const hashPressure = computeBoxPreviewSvgHash('box-p', [strokeDifferentPressure], 800, 500, meta);

        assert.notStrictEqual(hashA, hashInterior, 'Preview hash must invalidate when interior points change');
        assert.notStrictEqual(hashA, hashPressure, 'Preview hash must invalidate when pressure changes');

        // Shape interior geometry (controlPoint / pathNodes) changes must also invalidate preview hash
        const shapeA = makeShape({
            id: 'curve-1',
            shapeType: 'arrow',
            controlPoint: { x: 0.25, y: 0.15 },
        });
        const shapeB = makeShape({
            id: 'curve-1',
            shapeType: 'arrow',
            controlPoint: { x: 0.30, y: 0.25 },
        });
        assert.notStrictEqual(
            computeBoxPreviewSvgHash('box-p', [shapeA], 800, 500, meta),
            computeBoxPreviewSvgHash('box-p', [shapeB], 800, 500, meta),
        );
    });
});
