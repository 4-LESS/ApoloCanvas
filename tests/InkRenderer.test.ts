import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { InkRenderer } from '../src/engine/render/InkRenderer.ts';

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
});
