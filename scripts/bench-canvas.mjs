import assert from 'node:assert/strict';
import { createTestController, dragGesture, setupMockDom } from '../tests/helpers/mockDom.ts';

// Includes event dispatch, normalization, history and indexing. No GPU or real frame clock.
const dom = setupMockDom();
const times = [];
try {
    for (let trial = 0; trial < 7; trial++) {
        const { controller, canvas, docModel } = createTestController();
        try {
            const start = performance.now();
            for (let i = 0; i < 200; i++) {
                dragGesture(canvas, [200, 100 + i], [500, 200 + i], 50);
            }
            times.push(performance.now() - start);
            assert.equal(docModel.elements.length, 200);
        } finally {
            controller.destroy();
        }
    }
} finally {
    dom.teardown();
}
console.log(JSON.stringify({ times, median: [...times].sort((a, b) => a - b)[3] }));
