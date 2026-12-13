import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { InputController } from '../src/engine/input/InputController.ts';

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
});
