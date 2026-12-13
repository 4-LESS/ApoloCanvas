import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SAMPLE_LIMIT, TabletMetrics } from '../src/diagnostics/TabletMetrics.ts';
import { setupMockDom, createTestController } from './helpers/mockDom.ts';

const surface = { visibleStrokes: 1, bitmapBytes: 20, pendingNotes: 0, zoomPercent: 100, focus: false };

test('bounded event samples, rAF intervals, cancellation and peak size', t => {
    const { teardown } = setupMockDom();
    try {
        let now = 1000;
        let frame: FrameRequestCallback | undefined;
        t.mock.method(performance, 'now', () => now);
        t.mock.method(globalThis, 'requestAnimationFrame', (cb: FrameRequestCallback) => { frame = cb; return 1; });
        t.mock.method(globalThis, 'cancelAnimationFrame', () => { frame = undefined; });
        const metrics = new TabletMetrics(() => {});
        assert.equal(metrics.snapshot(surface).eventToPaint.p95Ms, null);
        for (let i = 0; i <= SAMPLE_LIMIT; i++) {
            metrics.pen(now - (i ? 5 : 100));
            metrics.pen(now - 1);
            metrics.painted(now);
        }
        metrics.pen(now - 25);
        metrics.cancelPen();
        metrics.painted(now);
        frame!(now);
        frame!(now += 8);
        frame!(now += 18);
        metrics.mark('zoom');
        frame!(now += 10);
        frame!(now += 10);
        const report = metrics.snapshot({ ...surface, bitmapBytes: 1234 });
        assert.equal(report.eventToPaint.n, SAMPLE_LIMIT);
        assert.equal(report.eventToPaint.sessionCount, SAMPLE_LIMIT + 1);
        assert.equal(report.eventToPaint.medianMs, 5);
        assert.equal(report.eventToPaint.p95Ms, 5);
        assert.equal(report.eventToPaint.maxMs, 5);
        assert.equal(report.frames.ink.n, 2);
        assert.equal(report.frames.ink.p95Ms, 18);
        assert.equal(report.frames.ink.over120HzBudget, 1);
        assert.equal(report.frames.zoom.fps, 100);
        assert.equal(report.firstBitmapBytes, 20);
        assert.equal(report.peakBitmapBytes, 1234);
        metrics.stop();
        assert.equal(frame, undefined);
    } finally { t.mock.restoreAll(); teardown(); }
});

test('diagnostics are off by default, reset in place and never expose document data', () => {
    const { teardown } = setupMockDom();
    const { controller, internals: c } = createTestController(undefined, { notePath: 'Private.md' });
    try {
        assert.equal(controller.diagnosticReport(), undefined);
        controller.setSpenDebugHud(true);
        c.docSession.index.add({ type: 'stroke', id: 'on' }, { minX: 2, maxX: 5, minY: 2, maxY: 5 });
        c.docSession.index.add({ type: 'stroke', id: 'margin' }, { minX: -50, maxX: -30, minY: 2, maxY: 5 });
        c.input.shouldRejectTouch = () => true;
        c.onTouchDown({ pointerType: 'touch', pointerId: 1, width: 50, height: 50, clientX: 20, clientY: 20,
            preventDefault() {}, stopPropagation() {} });
        c.persistence.pendingCount = 2;
        const report = controller.diagnosticReport()!;
        assert.ok(report.bitmapBytes > 0);
        assert.equal(report.visibleStrokes, 1);
        assert.equal(report.pendingNotes, 2);
        assert.equal(report.rejectedTouches, 1);
        assert.doesNotMatch(JSON.stringify(report), /Private|pointerId|points|anchorText/);
        controller.setSpenDebugHud(true);
        assert.equal(controller.diagnosticReport()?.rejectedTouches, 0);
        controller.setSpenDebugHud(false);
        assert.equal(controller.diagnosticReport(), undefined);
    } finally { controller.destroy(); teardown(); }
});