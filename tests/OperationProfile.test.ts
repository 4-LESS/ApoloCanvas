import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import type { App, TFile } from 'obsidian';
import { OperationProfile } from '../src/diagnostics/OperationProfile.ts';
import { createTestController, dragGesture, setupMockDom } from './helpers/mockDom.ts';
import { createMockVault, makeStroke } from './helpers/mockVault.ts';
import { PersistenceQueue } from '../src/io/PersistenceQueue.ts';
import { RecoveryJournal } from '../src/io/RecoveryJournal.ts';

test('time nested and rejected operations without changing their result or leaking late samples', async t => {
    let now = 1;
    t.mock.method(performance, 'now', () => now);
    const p = new OperationProfile();
    for (const duration of [10, 50, 51, 100, 101]) {
        assert.equal(p.time('history', () => { now += duration; return 42; }), 42);
    }
    assert.deepEqual(p.report().operations.history, { n: 5, sessionCount: 5, sessionTotalMs: 312,
        medianMs: 51, p95Ms: 101, maxMs: 101, over50Ms: 3, over100Ms: 1 });
    await assert.rejects(p.wait('persist', async () => { now += 8; throw new Error('write failed'); }), /write failed/);
    assert.equal(p.report().operations.persist.maxMs, 8);
    const pending = p.wait('vaultWrite', async () => 'saved');
    p.stop();
    assert.equal(await pending, 'saved');
    assert.equal(p.report().operations.vaultWrite, undefined);
});

test('the active view profiles pen, focus, index, cache and history separately and resets them', () => {
    const { teardown } = setupMockDom();
    const { controller, canvas, internals: c, scroller, mockDocument } = createTestController();
    try {
        const source = mockDocument.createElement('div');
        source.className = 'apolo-space-block';
        source.dataset.apoloSpaceId = 'profile-box';
        source.dataset.h = '350';
        scroller.appendChild(source);
        c.boxes.syncBoxElements();
        controller.setSpenDebugHud(true);
        c.focus.open('profile-box', c.getFocusHost());
        dragGesture(canvas, [100, 100], [200, 120]);
        c.renderer.paint(c.getRendererHost());
        c.focus.close(false, c.getFocusHost());
        const data = controller.diagnosticReport()!;
        const ops = data.profile!.operations;
        for (const name of ['focusEnter', 'focusExit', 'paint', 'focusPaint', 'penUp', 'penMove', 'history', 'index']) {
            assert.ok(ops[name]?.n > 0, name);
        }
        assert.equal(ops.penUp.n, 1);
        assert.equal(Object.values(data.breakdownBytes!).reduce((a, b) => a + b, 0), data.bitmapBytes);
        assert.equal(Object.values(data.profile!.peakBreakdownBytes!).reduce((a, b) => a + b, 0), data.peakBitmapBytes);
        assert.ok(data.profile!.cache.builds > 0);
        controller.setSpenDebugHud(true);
        assert.deepEqual(controller.diagnosticReport()!.profile!.operations, {});
    } finally { controller.destroy(); teardown(); }
});

test('persistence profiling follows only the selected document and accounts for every SVG', async () => {
    const path = 'private.md';
    const { vault } = createMockVault({ [path]: '<div data-apolo-space="c_a"></div>\n<div data-apolo-space="c_b"></div>', 'B.md': '# B' });
    const journal = new RecoveryJournal('profile', new IDBFactory());
    const queue = new PersistenceQueue({ vault } as unknown as App, 1000, undefined, journal);
    const p = new OperationProfile();
    queue.setProfile(path, p);
    queue.enqueue(await queue.loadNoteInk('B.md'), { path: 'B.md' } as TFile, 'B.md');
    await queue.flush();
    assert.deepEqual(p.report().operations, {});
    const doc = await queue.loadNoteInk(path);
    doc.elements.push(makeStroke('secret', 'space:c_a'));
    queue.enqueue(doc, { path } as TFile, path);
    await queue.flush();
    const ops = p.report().operations;
    for (const key of ['snapshot', 'idbClone', 'idbPut', 'idbConfirm', 'persist', 'serialize', 'embeds']) {
        assert.equal(ops[key]?.n, 1, key);
    }
    assert.equal(ops.svg.n, 2);
    assert.ok(ops.fingerprint.n > 0 && ops.vaultRead.n > 0 && ops.vaultWrite.n > 0);
    assert.doesNotMatch(JSON.stringify(ops), /secret|private|c_a/);
    queue.clearProfile(p);
    queue.enqueue(doc, { path } as TFile, path);
    await queue.close();
    assert.equal(p.report().operations.persist.n, 1);
});
