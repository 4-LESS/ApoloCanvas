import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CameraController } from '../src/engine/camera/CameraController.ts';

describe('CameraController (Phase 3.1)', () => {
    it('projects screen <-> document coordinates accurately across zoom and scroll', () => {
        const cam = new CameraController();
        cam.zoom = 2.0;
        const doc = cam.screenToDoc(120, 80, 200, 400);
        assert.deepEqual(doc, { x: 160, y: 240 });
        const screen = cam.docToScreen(doc.x, doc.y, 200, 400);
        assert.deepEqual(screen, { x: 120, y: 80 });
    });

    it('keeps focal world point invariant across zoom changes', () => {
        const cam = new CameraController();
        cam.zoom = 1.5;
        const world = cam.screenToDoc(300, 200, 150, 90);
        const nextScroll = cam.computeFocalScroll(world.x, world.y, 300, 200, 2.5);
        cam.zoom = 2.5;
        const checkScreen = cam.docToScreen(world.x, world.y, nextScroll.left, nextScroll.top);
        assert.ok(Math.abs(checkScreen.x - 300) < 1e-6);
        assert.ok(Math.abs(checkScreen.y - 200) < 1e-6);
    });

    it('computes discrete step zoom levels up and down within bounds', () => {
        const cam = new CameraController();
        cam.zoom = 1.0;
        assert.equal(cam.computeStepZoom(1), 1.25);
        cam.zoom = 1.5;
        assert.equal(cam.computeStepZoom(1), 2.0);
        assert.equal(cam.computeStepZoom(-1), 1.25);
        cam.zoom = 3.0;
        assert.equal(cam.computeStepZoom(1), null);
    });

    it('computes Focus and Editor wheel transforms accurately', () => {
        const cam = new CameraController();
        cam.zoom = 1.5;
        const panned = cam.computeFocusWheel({ zoom: 1, panX: 10, panY: 20 }, 5, -15, false, { x: 0, y: 0 });
        assert.deepEqual(panned, { zoom: 1, panX: 5, panY: 35 });

        const zoomed = cam.computeFocusWheel({ zoom: 1, panX: 0, panY: 0 }, 0, -50, true, { x: 40, y: -20 });
        assert.ok(zoomed.zoom > 1);

        assert.equal(cam.computeEditorWheelZoom(0, 100, 100, 0, 0), null);
        const ed = cam.computeEditorWheelZoom(-100, 150, 90, 300, 150);
        assert.ok(ed !== null);
        assert.ok(ed!.newZoom > 1.5);
        assert.equal(ed!.worldX, (150 + 300) / 1.5);
        assert.equal(ed!.worldY, (90 + 150) / 1.5);
    });

    it('handles two-finger gesture threshold, Focus pinch/pan, and Editor pinch', () => {
        const cam = new CameraController();
        cam.zoom = 1.0;
        cam.startGesture({ x: 100, y: 100 }, { x: 200, y: 100 }, 0, 0, { zoom: 1, panX: 0, panY: 0 }, 1000);

        // Below 14px threshold -> 'none'
        const small = cam.updateGesture({ x: 102, y: 100 }, { x: 202, y: 100 }, 0, 0, 400, 300, true, { zoom: 1, panX: 0, panY: 0 }, 1010);
        assert.equal(small.kind, 'none');

        // Above 14px threshold in Focus -> 'focus' with scaled zoom
        const foc = cam.updateGesture({ x: 50, y: 100 }, { x: 250, y: 100 }, 0, 0, 400, 300, true, { zoom: 1, panX: 0, panY: 0 }, 1020);
        assert.equal(foc.kind, 'focus');
        if (foc.kind === 'focus') {
            assert.equal(foc.camera.zoom, 2.0);
        }

        // Editor pinch
        cam.startGesture({ x: 100, y: 100 }, { x: 200, y: 100 }, 0, 0, { zoom: 1, panX: 0, panY: 0 }, 2000);
        const ed = cam.updateGesture({ x: 50, y: 100 }, { x: 250, y: 100 }, 0, 0, 400, 300, false, { zoom: 1, panX: 0, panY: 0 }, 2020);
        assert.equal(ed.kind, 'editor');
        if (ed.kind === 'editor') {
            assert.equal(ed.newZoom, 2.0);
            assert.equal(ed.zoomChanged, true);
        }
    });

    it('detects quick two-finger tap and rejects moved or palm-rejected taps', () => {
        const cam = new CameraController();
        cam.startGesture({ x: 100, y: 100 }, { x: 200, y: 100 }, 0, 0, { zoom: 1, panX: 0, panY: 0 }, 1000);
        assert.deepEqual(cam.consumeTwoFingerTap(false, 1100), { x: 150, y: 100 });

        // Palm rejected
        cam.startGesture({ x: 100, y: 100 }, { x: 200, y: 100 }, 0, 0, { zoom: 1, panX: 0, panY: 0 }, 2000);
        assert.equal(cam.consumeTwoFingerTap(true, 2100), null);

        // Too slow (> 300ms)
        cam.startGesture({ x: 100, y: 100 }, { x: 200, y: 100 }, 0, 0, { zoom: 1, panX: 0, panY: 0 }, 3000);
        assert.equal(cam.consumeTwoFingerTap(false, 3500), null);
    });

    it('computes two-finger tap target (reset, fit-box, or 2x)', () => {
        const cam = new CameraController();
        const rect = { left: 0, top: 0, clientWidth: 800, clientHeight: 600 };

        cam.zoom = 1.8;
        assert.deepEqual(cam.computeTwoFingerTapTarget(100, 100, rect, 0, 0, []), { kind: 'reset' });

        cam.zoom = 1.0;
        assert.deepEqual(cam.computeTwoFingerTapTarget(100, 100, rect, 0, 0, []), {
            kind: 'zoom-point',
            targetZoom: 2,
            cx: 100,
            cy: 100,
        });

        const fit = cam.computeTwoFingerTapTarget(100, 150, rect, 0, 0, [
            { left: 20, top: 100, bottom: 300, width: 400, height: 200 },
        ]);
        assert.equal(fit.kind, 'fit-box');
    });

    it('manages GPU liveTransform lifecycle and clears timers on destroy', async () => {
        const cam = new CameraController();
        const layer = { style: { transformOrigin: '', willChange: '', transform: '' } } as unknown as HTMLElement;
        const scroller = {
            scrollLeft: 0,
            scrollTop: 0,
            getBoundingClientRect: () => ({ left: 0, top: 0 }),
        } as unknown as HTMLElement;

        cam.zoom = 1.0;
        cam.beginLiveTransform(layer, null, scroller, { zoom: 1.0, sx: 50, sy: 100 });
        assert.equal(cam.isLiveTransforming, true);
        cam.zoom = 2.0;
        cam.updateLiveTransform(layer);
        assert.ok(layer.style.transform.includes('scale(2)'));

        let fired = false;
        cam.scheduleWheelCommit(25, () => { fired = true; });
        cam.destroy(layer);
        assert.equal(cam.isLiveTransforming, false);
        assert.equal(layer.style.transform, '');
        await new Promise(r => setTimeout(r, 50));
        assert.equal(fired, false);
    });
});
