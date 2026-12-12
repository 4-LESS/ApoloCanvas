import test from 'node:test';
import assert from 'node:assert/strict';
import { focusProjection } from '../src/engine/ViewportMath.ts';
import { createTestController, createTestToolbar, dragGesture, setupMockDom } from './helpers/mockDom.ts';
import { BoxRegistry } from '../src/core/BoxRegistry.ts';

function shortPaper(id: string) {
    const { teardown } = setupMockDom();
    const { controller, internals: c, scroller, mockDocument, canvas } = createTestController();
    const source = mockDocument.createElement('div');
    source.className = 'apolo-space-block';
    source.dataset.apoloSpaceId = id;
    source.dataset.h = '150';
    scroller.appendChild(source);
    c.syncBoxElements();
    c.openBoxFullscreen(id);
    return { c, canvas, source, finish: () => { controller.destroy(); teardown(); } };
}

test('the note and Focus share icon controls, with a single direct action for each direction', () => {
    const { c, source, finish } = shortPaper('icon-controls');
    try {
        const enter = source.querySelector('.apolo-box-expand');
        const options = source.querySelector('.apolo-box-options-btn:not(.apolo-box-expand)');
        const { back, settings, viewport } = c.focusView;
        assert.equal(back.parentElement, viewport);
        assert.equal(settings.parentElement, viewport);
        assert.equal(enter.getAttribute('aria-label'), 'Enfocar canvas');
        assert.equal(back.getAttribute('aria-label'), 'Salir de Focus');
        for (const button of [enter, back, options, settings]) {
            assert.equal(button.textContent, '');
            assert.equal(button.firstChild.tagName.toLowerCase(), 'svg');
        }
        assert.equal(settings.firstChild.children.length, options.firstChild.children.length);
        assert.equal(settings.firstChild.children.length, 3);
        back.dispatchEvent({ type: 'click' });
        assert.equal(c.isBoxFocused, false);
        c.openBoxMenuFor('icon-controls', options);
        const actions = c.boxMenu.container.querySelectorAll('.apolo-box-menu-action-btn');
        assert.equal(actions.length, 3);
        assert.equal(source.querySelectorAll('.apolo-box-handle').length, 1);
        assert.equal(source.querySelectorAll('[role="separator"]').length, 0);
        enter.dispatchEvent({ type: 'click' });
        assert.equal(c.isBoxFocused, true);
    } finally { finish(); }
});

test('extra paper stays temporary when navigating or undoing a low stroke', () => {
    const { c, canvas, source, finish } = shortPaper('undo-height');
    try {
        assert.ok(c.focusView.height > 600);
        dragGesture(canvas, [100, 480], [300, 530]);
        assert.equal(source.dataset.apoloHeight, '150');
        assert.equal(c.pendingSpaceMutations.length, 0);
        c.undo();
        c.closeBoxFullscreen();
        assert.equal(BoxRegistry.getHeight('undo-height'), 150);
        assert.equal(c.pendingSpaceMutations.length, 0);
    } finally { finish(); }
});

test('palm contacts do not join a gesture and pen proximity cancels an existing pinch', () => {
    const { c, finish } = shortPaper('palm');
    try {
        const touch = (pointerId: number, size: number) => c.onTouchDown({
            pointerType: 'touch', pointerId, width: size, height: size,
            clientX: pointerId * 80, clientY: 150, preventDefault() {}, stopPropagation() {},
        });
        touch(1, 60);
        assert.equal(c.touches.size, 0);
        touch(2, 10);
        touch(3, 11);
        assert.equal(c.touches.size, 2);
        c.cancelSingleFingerTouch();
        assert.equal(c.touches.size, 0);
        assert.equal(c.gestureDistance, 0);
        assert.equal(c.focusCamera.zoom, 0.9);
    } finally { finish(); }
});

test('a pen landing during a zoom animation freezes the projection for the stroke', () => {
    const { c, canvas, finish } = shortPaper('interrupt');
    try {
        c.focusView.viewport.animate = () => ({});
        c.stepZoom(-1);
        assert.ok(c.zoomAnimRaf);
        dragGesture(canvas, [180, 200], [310, 250]);
        assert.equal(c.zoomAnimRaf, 0);
        assert.equal(c.focusZoomTarget, null);
        assert.equal(c.surfaceElements.length, 1);
    } finally { finish(); }
});

test('reserve paper without a camera jump and save just the ink extent on exit', () => {
    const { c, canvas, source, finish } = shortPaper('grow-height');
    try {
        const start = c.focusView.height;
        c.focusCamera.panY -= 130;
        c.applyFocusedBoxCamera();
        const top = c.currentScrollTop;
        dragGesture(canvas, [100, 440], [210, 540]);
        assert.ok(c.focusView.height > start);
        assert.equal(c.currentScrollTop, top);
        assert.equal(source.dataset.apoloHeight, '150');
        const expected = Math.ceil(c.getBoxInkBottom('grow-height') + 24);
        assert.ok(expected < c.focusView.height);
        c.closeBoxFullscreen();
        assert.equal(BoxRegistry.getHeight('grow-height'), expected);
        assert.equal(c.pendingSpaceMutations.length, 1);
    } finally { finish(); }
});

test('zoom out centers the paper, rejects margin ink and keeps page settings live', () => {
    const { c, source, finish } = shortPaper('page-settings');
    try {
        for (let i = 0; i < 5; i++) c.stepZoom(-1);
        assert.equal(c.focusCamera.zoom, 0.5);
        assert.equal(c.currentScrollLeft, -200);
        assert.equal(c.shouldAcceptDrawingPointer({ clientX: 50, clientY: 50 }), false);
        assert.equal(c.shouldAcceptDrawingPointer({ clientX: 400, clientY: 50 }), true);
        c.focusView.settings.dispatchEvent({ type: 'click' });
        assert.ok(c.boxMenu.isOpen());
        c.updateBoxProperty('page-settings', 'accentColor', 'blue');
        c.updateBoxProperty('page-settings', 'gridStyle', 'ruled');
        for (const el of [source, c.focusView.paper]) {
            assert.equal(el.dataset.apoloAccent, 'blue');
            assert.equal(el.dataset.apoloGridStyle, 'ruled');
        }
        c.closeBoxFullscreen();
        assert.equal(c.boxMenu.isOpen(), false);
        assert.equal(c.zoom, 1);
    } finally { finish(); }
});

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
        scroller.scrollLeft = 67;
        const toolbar = c.toolbar.container;
        let saved: string[] = [];
        c.persistence.enqueue = (doc: typeof docModel) => { saved = doc.elements.map(e => e.blockId); };
        c.recordHistory();
        c.openBoxFullscreen('exercise');
        assert.ok(c.focusView);
        assert.equal(c.focusView.width, 400);
        assert.equal(c.focusCamera.zoom, 0.9);
        c.focusCamera = { zoom: 1, panX: 0, panY: Infinity };
        c.applyFocusedBoxCamera();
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
        assert.equal(scroller.scrollLeft, 67);
        assert.equal(c.zoom, 2);
        assert.equal(c.surfaceElements.length, 3);
        c.openBoxFullscreen('exercise');
        assert.equal(c.focusCamera.zoom, 1.25);
        assert.equal(c.canUndo(), false);
        c.resetView();
        assert.equal(c.focusCamera.zoom, 1);
        scroller.scrollTop = 0;
        scroller.scrollLeft = 0;
        c.closeBoxFullscreen();
        assert.equal(scroller.scrollTop, 230);
        assert.equal(scroller.scrollLeft, 67);
        assert.equal(c.zoom, 2);
        assert.equal(c.toolbar.container, toolbar);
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

test('the editor ink is ready before the Focus fade starts', () => {
    const { c, finish } = shortPaper('fade');
    try {
        const view = c.focusView;
        Object.defineProperty(view, 'canAnimate', { value: true });
        let started = false;
        view.leave = (_rect: unknown, done: () => void) => {
            started = true;
            assert.equal(c.layer.parentElement, c.scroller);
            assert.equal(c.focusView, null);
            assert.equal(c.renderDirty, false);
            const preview = view.viewport.children.at(-1);
            assert.equal(preview.style.pointerEvents, 'none');
            assert.equal(preview.children.length, 2);
            done();
        };
        c.leaveFocus();
        assert.ok(started);
    } finally { finish(); }
});
