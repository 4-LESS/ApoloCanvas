import test from 'node:test';
import assert from 'node:assert/strict';
import { clampZoom, zoomRasterBucket, focalScroll, flingStep, fitZoom, easeOutCubic } from '../src/engine/ViewportMath.ts';

test('ViewportMath', async (t) => {
    await t.test('clamp and buckets', () => {
        assert.equal(clampZoom(0.4), 1);
        assert.equal(clampZoom(9), 3);
        assert.equal(zoomRasterBucket(1.01), 1.5);
        assert.equal(zoomRasterBucket(1.7), 2);
        assert.equal(zoomRasterBucket(2.4), 3);
    });
    await t.test('focal scroll keeps the world point fixed and is not rounded', () => {
        assert.equal(focalScroll(100, 2, 50, 1000), 150);
        assert.equal(focalScroll(10.5, 1.5, 0, 1000), 15.75);
        assert.equal(focalScroll(1, 2, 500, 1000), 0);
        assert.equal(focalScroll(900, 3, 0, 1000), 1000);
    });
    await t.test('fling decays and terminates', () => {
        const s = { vx: 2, vy: 0 };
        let total = 0;
        let n = 0;
        for (; n < 1000; n++) {
            const r = flingStep(s, 16);
            total += r.dx;
            if (r.done) break;
        }
        assert.ok(n < 1000 && total > 0);
    });
    await t.test('fitZoom', () => {
        assert.ok(fitZoom(1000, 600, 500, 250) > 1.5);
        assert.equal(fitZoom(1000, 600, 1000, 600, 2), 2);
        assert.equal(easeOutCubic(1), 1);
    });
});
