import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SpatialGrid } from '../src/engine/spatial/SpatialGrid.ts';
import type { StrokeElement, CanvasElement } from '../src/core/types.ts';

function makeStroke(id: string, x: number, y: number, w = 40, h = 20): StrokeElement {
    return {
        id,
        type: 'stroke',
        timestamp: 1000,
        zIndex: 1,
        blockId: 'global',
        points: [0, 0, 0.5, 0, 1, 1, 0.5, 10],
        style: {
            color: '#ffffff',
            width: 2,
            opacity: 1,
            pattern: 'solid',
        },
        bounds: { minX: x, maxX: x + w, minY: y, maxY: y + h },
    };
}

describe('SpatialGrid incremental insertion', () => {
    it('matches full rebuild query results after incremental additions', () => {
        const incremental = new SpatialGrid(512);
        const rebuilt = new SpatialGrid(512);
        const elements: StrokeElement[] = [];

        for (let i = 0; i < 200; i++) {
            const el = makeStroke(`s-${i}`, (i % 10) * 180, Math.floor(i / 10) * 140);
            elements.push(el);
            incremental.add(el, el.bounds);
        }

        for (const el of elements) {
            rebuilt.add(el, el.bounds);
        }

        const viewports = [
            { minX: 0, maxX: 600, minY: 0, maxY: 600 },
            { minX: 400, maxX: 1200, minY: 500, maxY: 1400 },
            { minX: 1500, maxX: 2000, minY: 2000, maxY: 3000 },
        ];

        const outInc: CanvasElement[] = [];
        const outReb: CanvasElement[] = [];

        for (const vp of viewports) {
            incremental.query(vp, outInc);
            rebuilt.query(vp, outReb);
            const incIds = outInc.map(e => e.id).sort();
            const rebIds = outReb.map(e => e.id).sort();
            assert.deepEqual(incIds, rebIds);
        }
    });
});
