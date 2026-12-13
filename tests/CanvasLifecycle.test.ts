import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestController, dragGesture, setupMockDom } from './helpers/mockDom.ts';

test('one completed pen gesture is one undo step and survives redo', () => {
    const dom = setupMockDom();
    try {
        const { controller, canvas } = createTestController();
        try {
            dragGesture(canvas, [200, 100], [500, 200], 50);
            const [stroke] = controller.getDocument().elements;
            assert.equal(stroke.type, 'stroke');
            assert.equal(controller.isDrawing, false);
            controller.undo();
            assert.equal(controller.getDocument().elements.length, 0);
            controller.redo();
            assert.deepEqual(controller.getDocument().elements.map(el => el.id), [stroke.id]);
        } finally {
            controller.destroy();
        }
    } finally {
        dom.teardown();
    }
});

test('toolbar and case persist the same snap setting, including after switching tools', () => {
    const dom = setupMockDom();
    const { controller, internals } = createTestController();
    try {
        const initial = controller.tools.getToolState().snapGrid;
        internals.ui.toolbar.options.onToggleSnapGrid();
        controller.tools.setTool('shape');
        assert.equal(controller.tools.getToolState().snapGrid, !initial);
        internals.ui.estuche.callbacks.onToggleSnapGrid(initial);
        assert.equal(controller.tools.getToolState().snapGrid, initial);
    } finally {
        controller.destroy();
        dom.teardown();
    }
});

test('closing the view cancels the editor adapter timers', () => {
    const dom = setupMockDom();
    try {
        const { controller, internals } = createTestController();
        const adapter = internals.editorAdapter;
        adapter.scheduleReanchor(1000, () => assert.fail('stale edit timer'));
        adapter.schedulePreviewReanchor(1000, () => assert.fail('stale preview timer'));
        controller.destroy();
        assert.equal(adapter.reanchorTimer, null);
        assert.equal(adapter.previewReanchorTimer, null);
    } finally {
        dom.teardown();
    }
});

test('history stays local to each view and stops after destruction without a bus', () => {
    const dom = setupMockDom();
    const a = createTestController(), b = createTestController();
    const hits: string[] = [];
    try {
        a.internals.ui.toolbar.setHistory = () => hits.push('a');
        b.internals.ui.toolbar.setHistory = () => hits.push('b');
        const host = a.internals.getDocHost();
        host.publishHistory(true, false);
        a.controller.destroy();
        host.publishHistory(false, true);
        assert.deepEqual(hits, ['a']);
    } finally {
        a.controller.destroy();
        b.controller.destroy();
        dom.teardown();
    }
});
