import test from 'node:test';
import assert from 'node:assert/strict';
import { focusProjection } from '../src/engine/ViewportMath.ts';
import { createTestToolbar, setupMockDom } from './helpers/mockDom.ts';

test('fit width renders the top of short and tall paper, and clamps both edges', () => {
    const start = { zoom: 1, panX: 0, panY: Infinity };
    for (const h of [120, 2000]) {
        const p = focusProjection(start, 1200, 800, 600, h);
        assert.deepEqual([p.scale, p.left, p.top], [2, 0, 0]);
    }
    const end = focusProjection({ zoom: 2, panX: -5000, panY: -5000 }, 1200, 800, 600, 400);
    assert.deepEqual([end.left, end.top], [1200, 800]);
});

test('same mounted toolbar glides from sidebar to screen edge without changing preference', () => {
    const { mockDoc, teardown } = setupMockDom();
    try {
        let changes = 0;
        const { toolbar } = createTestToolbar({ slot: 'ml', onSlotChange: () => changes++ });
        const node = toolbar.container;
        const editor = mockDoc.createElement('div');
        editor.getBoundingClientRect = () => ({ left: 320, right: 1280, width: 960, height: 800, top: 0, bottom: 800 });
        mockDoc.querySelector = () => editor;
        const screen = mockDoc.createElement('div');
        screen.getBoundingClientRect = () => ({ left: 0, right: 1280, width: 1280, height: 800, top: 0, bottom: 800 });
        toolbar.recalculateLayout();
        assert.equal(node.style.left, '336px');
        toolbar.setFocusBounds(screen);
        assert.equal(node.style.left, '16px');
        toolbar.setFocusBounds(null);
        assert.equal(node.style.left, '336px');
        assert.equal(toolbar.container, node);
        assert.equal(changes, 0);
        toolbar.destroy();
    } finally { teardown(); }
});
