import test from 'node:test';
import assert from 'node:assert/strict';
import { CanvasController } from '../src/engine/CanvasController.ts';
import { focusTransform } from '../src/engine/ViewportMath.ts';

test('a focused pinch keeps its original scale while the fingers move together', () => {
    const controller = Object.assign(Object.create(CanvasController.prototype), {
        scroller: { clientWidth: 400, clientHeight: 300, scrollLeft: 0, scrollTop: 0 },
        zoom: 1, focusedBoxId: 'box', focusCamera: { zoom: 1, panX: 0, panY: 0 },
        touches: [{ x: 150, y: 150 }, { x: 250, y: 150 }],
        applyFocusedBoxCamera() {},
    });
    controller.startGesture();
    for (let i = 0; i < 12; i++) {
        controller.touches = [{ x: 140 + i, y: 150 - i }, { x: 260 + i, y: 150 - i }];
        controller.updateGesture();
        assert.equal(controller.focusCamera.zoom, 1.2);
        assert.equal(controller.focusCamera.panX, i);
        assert.equal(controller.focusCamera.panY, 0 - i);
    }
    controller.startGesture();
    controller.touches[1].x += 120;
    controller.updateGesture();
    assert.equal(controller.focusCamera.zoom, 2.4);
    assert.equal(controller.zoom, 1);
});

test('zoom limits keep the off-center focal point fixed', () => {
    const initial = { zoom: 2, panX: 10, panY: -10 };
    const focus = { x: 50, y: 30 };
    assert.deepEqual(focusTransform(initial, 5, focus), { zoom: 4, panX: -30, panY: -50 });
    assert.deepEqual(focusTransform(initial, 0.1, focus), { zoom: 0.5, panX: 40, panY: 20 });
});

test('focused ink uses the scaled DOM width exactly once', () => {
    const controller = Object.assign(Object.create(CanvasController.prototype), {
        scroller: { getBoundingClientRect: () => ({ left: 0, top: 0 }), scrollLeft: 0, scrollTop: 0 },
        zoom: 1, focusedBoxId: 'box',
        findSpaceElementById: () => ({
            getBoundingClientRect: () => ({ left: 10, top: 20, width: 800, height: 400 }),
        }),
    });
    for (const id of ['box', 'other']) {
        const geometry = controller.computeElementAnchorGeometry('space:' + id);
        assert.deepEqual([geometry.originX, geometry.originY, geometry.scaleWidth], [10, 20, 800]);
    }
});
