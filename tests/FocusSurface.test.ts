import test from 'node:test';
import assert from 'node:assert/strict';
import { focusProjection } from '../src/engine/ViewportMath.ts';
import { createTestController, createTestToolbar, dragGesture, setupMockDom } from './helpers/mockDom.ts';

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

test('focus edits one box, keeps the complete save and restores the original viewport', async () => {
    const { teardown } = setupMockDom();
    const { controller, canvas, internals: c, scroller, mockDocument, docModel } = createTestController();
    try {
        const source = mockDocument.createElement('div');
        source.className = 'apolo-space-block';
        source.dataset.apoloSpaceId = 'exercise';
        source.dataset.h = '500';
        source.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 1000 });
        scroller.appendChild(source);
        c.syncBoxElements();
        c.zoom = 2;
        scroller.scrollTop = 230;
        const toolbar = c.toolbar.container;
        let saved: string[] = [];
        c.persistence.enqueue = (doc: typeof docModel) => { saved = doc.elements.map(e => e.blockId); };
        c.recordHistory();
        c.openBoxFullscreen('exercise');
        assert.ok(c.focusView);
        assert.equal(c.focusView.width, 400);
        assert.equal(c.toolbar.container, toolbar);
        assert.equal(c.layer.parentElement, c.focusView.viewport);
        assert.equal(c.canUndo(), false);
        dragGesture(canvas, [100, 100], [300, 200]);
        const stroke = docModel.elements[0];
        assert.equal(stroke.blockId, 'space:exercise');
        assert.equal(stroke.bounds.minX, 0.125);
        assert.equal(stroke.bounds.minY, 0.125);
        docModel.elements.push({ ...stroke, id: 'second', blockId: 'space:other' },
            { ...stroke, id: 'free', blockId: 'line:0' });
        c.rebuildIndex();
        assert.deepEqual(c.surfaceElements.map((e: any) => e.id), [stroke.id]);
        controller.setTool('eraser');
        dragGesture(canvas, [160, 80], [160, 240]);
        assert.deepEqual(saved, ['space:other', 'line:0']);
        controller.undo();
        assert.deepEqual(saved, ['space:exercise', 'space:other', 'line:0']);
        c.stepZoom(1);
        assert.equal(c.zoom, 2.5);
        c.closeBoxFullscreen();
        assert.equal(c.toolbar.container, toolbar);
        assert.equal(c.layer.parentElement, scroller);
        assert.equal(scroller.scrollTop, 230);
        assert.equal(c.zoom, 2);
        assert.equal(c.surfaceElements.length, 3);
        c.openBoxFullscreen('exercise');
        assert.equal(c.focusCamera.zoom, 1.25);
        assert.equal(c.canUndo(), false);
        c.resetView();
        assert.equal(c.focusCamera.zoom, 1);
        c.closeBoxFullscreen();
        await controller.flush();
    } finally {
        controller.destroy();
        teardown();
    }
});

test('resizing keeps the top pinned or restores the same paper position, then releases Focus', () => {
    const { teardown } = setupMockDom();
    const { controller, internals: c, scroller, mockDocument } = createTestController();
    try {
        const source = mockDocument.createElement('div');
        source.className = 'apolo-space-block';
        source.dataset.apoloSpaceId = 'tall';
        source.dataset.h = '1900';
        scroller.appendChild(source);
        c.syncBoxElements();
        controller.setPenEnabled(false);
        c.openBoxFullscreen('tall');
        assert.equal(c.penEnabled, true);
        assert.equal(controller.getToolState().penEnabled, false);
        const view = c.focusView;
        view.viewport.clientWidth = 1000;
        c.layoutFocus();
        assert.equal(c.currentScrollTop, 0);
        c.focusCamera.panY -= 600;
        c.applyFocusedBoxCamera();
        const bookmark = view.bookmark();
        view.viewport.clientWidth = 700;
        view.viewport.clientHeight = 800;
        c.layoutFocus();
        assert.ok(Math.abs(view.bookmark().centerV - bookmark.centerV) < 1e-6);
        c.closeBoxFullscreen();
        assert.equal(c.penEnabled, false);
        c.openBoxFullscreen('tall');
        assert.ok(Math.abs(c.focusView.bookmark().centerV - bookmark.centerV) < 1e-6);
        controller.destroy();
        assert.equal(controller.isBoxFocused, false);
        assert.equal(mockDocument.body.querySelector('.apolo-focus-view'), null);
    } finally {
        controller.destroy();
        teardown();
    }
});
