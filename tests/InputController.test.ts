import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { InputController, type InputControllerHost } from '../src/engine/input/InputController.ts';
import type { RecognizedShape } from '../src/tools/ShapeRecognizer.ts';

function createInputHost(overrides: Partial<InputControllerHost> = {}) {
    const scroller = {
        scrollLeft: 100,
        scrollTop: 200,
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
    } as unknown as HTMLElement;
    const canvas = {
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
        setPointerCapture: () => {},
        hasPointerCapture: () => false,
        releasePointerCapture: () => {},
    } as unknown as HTMLCanvasElement;

    const calls = {
        rejected: 0,
        startGesture: 0,
        updateGesture: 0,
        resetView: 0,
        twoFingerTapToggle: 0,
        dismissMenus: 0,
        focusEditorAt: 0,
        panFocusCamera: [] as Array<{ dx: number; dy: number }>,
        fling: [] as Array<{ vx: number; vy: number }>,
        resetCameraGesture: 0,
    };

    const host: InputControllerHost = {
        isFocusMode: () => false,
        getFocusedBoxId: () => null,
        hasActiveStroke: () => false,
        isPenEnabled: () => true,
        shouldRejectTouch: () => false,
        isPointerRejected: () => false,
        onTouchRejected: () => { calls.rejected++; },
        getViewport: () => scroller,
        getScroller: () => scroller,
        getCanvas: () => canvas,
        getZoom: () => 1,
        getCurrentScroll: () => ({ left: scroller.scrollLeft, top: scroller.scrollTop }),
        cancelMotion: () => {},
        resetCameraGesture: () => { calls.resetCameraGesture++; },
        getSelectedShape: () => null,
        findShapeAtDocPoint: () => null,
        selectShape: () => {},
        getShapeDocGeometry: () => ({ x0: 0, y0: 0, x1: 10, y1: 10, regularize: false }),
        createHistorySnapshot: () => ({ elements: [] }),
        applyLinearSlide: () => false,
        commitLinearSlide: () => {},
        panFocusCamera: (dx, dy) => { calls.panFocusCamera.push({ dx, dy }); },
        startGesture: () => { calls.startGesture++; },
        updateGesture: () => { calls.updateGesture++; },
        consumeTwoFingerTap: () => null,
        resetView: () => { calls.resetView++; },
        twoFingerTapToggle: () => { calls.twoFingerTapToggle++; },
        isGestureDirty: () => false,
        commitZoom: () => {},
        markRenderDirtyAndSchedulePaint: () => {},
        startFling: (vx, vy) => { calls.fling.push({ vx, vy }); },
        dismissMenusOnDrawTap: () => { calls.dismissMenus++; },
        focusEditorAt: () => { calls.focusEditorAt++; },
        schedulePaint: () => {},
        ...overrides,
    };

    return { host, scroller, calls };
}

function pointerEvent(pointerId: number, clientX: number, clientY: number, extra: Partial<PointerEvent> = {}): PointerEvent {
    return {
        pointerType: 'touch',
        pointerId,
        clientX,
        clientY,
        width: 10,
        height: 10,
        preventDefault() {},
        stopPropagation() {},
        ...extra,
    } as unknown as PointerEvent;
}

describe('InputController (Phase 3.3)', () => {
    it('classifies tap vs drag and detects scribble gestures', () => {
        const input = new InputController();
        assert.equal(input.isTapGesture({ x: 10, y: 10 }, { x: 12, y: 11 }), true);
        assert.equal(input.isTapGesture({ x: 10, y: 10 }, { x: 40, y: 10 }), false);

        const scribble = [
            { x: 0, y: 0 }, { x: 30, y: 2 }, { x: 60, y: 4 },
            { x: 20, y: 8 }, { x: 0, y: 10 }, { x: 40, y: 14 },
            { x: 70, y: 16 }, { x: 20, y: 20 }, { x: 0, y: 24 },
            { x: 40, y: 28 }, { x: 65, y: 30 },
        ];
        assert.equal(input.isScribble(scribble), true);
        assert.equal(input.isScribble([{ x: 0, y: 0 }, { x: 10, y: 10 }]), false);
    });

    it('clears dwell timer and touch state on destroy', async () => {
        const input = new InputController();
        let fired = false;
        input.touches.set(1, { x: 10, y: 20 });
        input.scheduleDwellTimer(25, () => { fired = true; });
        input.destroy();
        await new Promise(r => setTimeout(r, 50));
        assert.equal(fired, false);
        assert.equal(input.touches.size, 0);
    });

    it('rejects 1-finger palm touch and clears rejection when 2nd finger lands', () => {
        const input = new InputController();
        let reject = true;
        const { host, calls } = createInputHost({ shouldRejectTouch: () => reject });

        input.onTouchDown(pointerEvent(1, 100, 100), host);
        assert.equal(calls.rejected, 1);
        assert.equal(input.palmRejectedSingleTouch, true);

        reject = false;
        input.onTouchDown(pointerEvent(2, 200, 100), host);
        assert.equal(input.palmRejectedSingleTouch, false);
        assert.equal(calls.startGesture, 1);
    });

    it('pans editor scroller or Focus camera on 1-finger drag', () => {
        const input = new InputController();
        const { host, scroller, calls } = createInputHost();

        input.onTouchDown(pointerEvent(1, 100, 100), host);
        input.onTouchMove(pointerEvent(1, 130, 120), host);
        assert.equal(scroller.scrollLeft, 70);
        assert.equal(scroller.scrollTop, 180);

        const focusInput = new InputController();
        const focusHarness = createInputHost({ getFocusedBoxId: () => 'box-1' });
        focusInput.onTouchDown(pointerEvent(1, 100, 100), focusHarness.host);
        focusInput.onTouchMove(pointerEvent(1, 120, 115), focusHarness.host);
        assert.deepEqual(focusHarness.calls.panFocusCamera, [{ dx: 20, dy: 15 }]);
    });

    it('dismisses menus on tap in pen mode and focuses editor in non-pen mode', () => {
        const input = new InputController();
        let pen = true;
        const { host, calls } = createInputHost({ isPenEnabled: () => pen });

        input.onTouchDown(pointerEvent(1, 50, 50), host);
        input.onTouchEnd(pointerEvent(1, 51, 51), host);
        assert.equal(calls.dismissMenus, 1);
        assert.equal(calls.focusEditorAt, 0);

        pen = false;
        input.onTouchDown(pointerEvent(2, 60, 60), host);
        input.onTouchEnd(pointerEvent(2, 61, 61), host);
        assert.equal(calls.focusEditorAt, 1);
    });

    it('routes two-finger tap to resetView in Focus mode and twoFingerTapToggle in editor', () => {
        const input = new InputController();
        let focused: string | null = 'box-1';
        const { host, calls } = createInputHost({
            getFocusedBoxId: () => focused,
            consumeTwoFingerTap: () => ({ x: 100, y: 100 }),
        });

        input.onTouchDown(pointerEvent(1, 90, 100), host);
        input.onTouchDown(pointerEvent(2, 110, 100), host);
        input.onTouchEnd(pointerEvent(2, 110, 100), host);
        assert.equal(calls.resetView, 1);

        focused = null;
        input.onTouchEnd(pointerEvent(1, 90, 100), host);
        assert.equal(calls.twoFingerTapToggle, 1);
    });

    it('cancelSingleFingerTouch clears touches in Focus mode and marks rejection in editor', () => {
        const input = new InputController();
        let focusMode = true;
        let resetCount = 0;
        input.touches.set(1, { x: 10, y: 10 });
        input.cancelSingleFingerTouch({
            isFocusMode: () => focusMode,
            resetCameraGesture: () => { resetCount++; },
        });
        assert.equal(input.touches.size, 0);
        assert.equal(resetCount, 1);

        focusMode = false;
        input.touches.set(1, { x: 10, y: 10 });
        input.cancelSingleFingerTouch({
            isFocusMode: () => focusMode,
            resetCameraGesture: () => { resetCount++; },
        });
        assert.equal(input.palmRejectedSingleTouch, true);
    });

    it('arms and clears hold-to-snap preview across dwell and movement', () => {
        const input = new InputController();
        const fakeShape: RecognizedShape = {
            type: 'rectangle',
            start: { x: 0, y: 0 },
            end: { x: 50, y: 50 },
            regularize: false,
        };
        let cleared = 0;
        let painted = 0;
        input.trackHoldToSnap({ x: 10, y: 10 }, 1, () => {}, () => { cleared++; });
        input.onHoldToSnapDwell({
            isDestroyed: () => false,
            hasActiveStroke: () => true,
            isHoldToSnapActive: () => true,
            classifyActivePoints: () => fakeShape,
            schedulePaint: () => { painted++; },
        });
        assert.equal(input.snapPreview, fakeShape);
        assert.equal(painted, 1);

        input.trackHoldToSnap({ x: 100, y: 100 }, 1, () => {}, () => { cleared++; });
        assert.equal(input.snapPreview, null);
        assert.equal(cleared, 1);
        input.destroy();
    });
});

it('commits the snapshot taken before a touch segment slide exactly once', () => {
    const input = new InputController();
    const snapshot = { elements: [] };
    const committed: unknown[] = [];
    const { host } = createInputHost({ commitLinearSlide: value => committed.push(value) });
    input.touchSlideState = {
        elementId: 'line', pointerId: 7, segIdx: 0, changed: true, snapshot,
        startGeom: { x0: 0, x1: 50, y0: 0, y1: 0, regularize: false },
    };
    input.onTouchEnd(pointerEvent(7, 50, 20), host);
    assert.equal(committed.length, 1);
    assert.equal(committed[0], snapshot);
    assert.equal(input.touchSlideState, null);
});
