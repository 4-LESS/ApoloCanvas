import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EditorAdapter } from '../src/engine/editor/EditorAdapter.ts';

describe('EditorAdapter (Phase 3.6)', () => {
    it('queues and drains space mutations and cancels pending timers on destroy', async () => {
        const adapter = new EditorAdapter();
        adapter.blockPositionCache.set('space:b1', 120);
        let reanchored = false;
        let flushed = false;

        adapter.scheduleReanchor(30, () => { reanchored = true; });
        adapter.queueSpaceMutation({ type: 'update', id: 'b1', height: 240 }, 30, () => { flushed = true; });
        assert.equal(adapter.pendingSpaceMutations.length, 1);

        adapter.destroy();
        await new Promise(r => setTimeout(r, 50));
        assert.equal(reanchored, false);
        assert.equal(flushed, false);
        assert.equal(adapter.blockPositionCache.size, 0);
        assert.equal(adapter.pendingSpaceMutations.length, 0);
    });
});
