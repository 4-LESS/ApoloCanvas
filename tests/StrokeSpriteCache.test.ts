import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BoundedStrokeCache } from '../src/engine/StrokeSpriteCache.ts';

function mockCanvas(width: number, height: number): HTMLCanvasElement {
    return { width, height } as unknown as HTMLCanvasElement;
}

describe('BoundedStrokeCache', () => {
    it('evicts least recently used sprites when exceeding maxBytes and releases dimensions', () => {
        const cache = new BoundedStrokeCache(1024 * 1024); // 1 MiB
        // Each 512x512 RGBA sprite is 1,048,576 bytes (1 MiB)
        const c1 = mockCanvas(512, 512);
        const c2 = mockCanvas(256, 256); // 256 KiB
        const c3 = mockCanvas(512, 256); // 512 KiB

        cache.set('s1', c1);
        assert.equal(cache.size, 1);
        assert.equal(cache.totalBytes, 1024 * 1024);

        // Touch s1 so it is most recently used? No, add s2 -> s1 is oldest and evicted
        cache.set('s2', c2);
        assert.equal(cache.has('s1'), false);
        assert.equal(c1.width, 0);
        assert.equal(c1.height, 0);
        assert.equal(cache.has('s2'), true);

        cache.set('s3', c3);
        assert.equal(cache.size, 2);
        assert.equal(cache.totalBytes, 768 * 1024);

        cache.clear();
        assert.equal(cache.size, 0);
        assert.equal(cache.totalBytes, 0);
        assert.equal(c2.width, 0);
        assert.equal(c3.width, 0);
    });
});
