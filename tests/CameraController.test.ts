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

    it('clears wheel commit timer on destroy without firing', async () => {
        const cam = new CameraController();
        let fired = false;
        cam.scheduleWheelCommit(25, () => { fired = true; });
        cam.destroy();
        await new Promise(r => setTimeout(r, 50));
        assert.equal(fired, false);
    });
});
