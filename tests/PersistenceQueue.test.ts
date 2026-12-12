import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { App, TFile } from 'obsidian';
import type { PageDocument } from '../src/core/types.ts';
import { getV2GlobalInkPath, getV2ManifestPath } from '../src/io/ApnoteBundle.ts';
import { PersistenceQueue } from '../src/io/PersistenceQueue.ts';
import { createMockVault, makeStroke } from './helpers/mockVault.ts';

const A = 'Clase/A.md';
const B = 'Clase/B.md';

function note(path: string, id: string): PageDocument {
    return {
        schemaVersion: 1, version: 1, id: path, notePath: path, elements: [makeStroke(id)],
        boxes: {}, createdAt: 1, updatedAt: 1,
    };
}

function fixture(paths = [A, B]) {
    const { vault, files } = createMockVault(Object.fromEntries(paths.map(p => [p, '# Nota\n'])));
    const app = { vault } as unknown as App;
    const errors: unknown[] = [];
    const queue = new PersistenceQueue(app, 100, error => errors.push(error));
    const disk = (path: string) => new PersistenceQueue(app).loadNoteInk(path);
    const save = (path: string, id: string) => queue.enqueue(note(path, id), { path } as TFile, path);
    return { app, vault, files, queue, save, disk, errors };
}

function pauseFirstWrite(vault: ReturnType<typeof fixture>['vault'], path = getV2GlobalInkPath(A)) {
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const write = vault.adapter.write;
    let waiting = true;
    vault.adapter.write = async (p, data) => {
        if (waiting && p === path) {
            waiting = false;
            started.resolve();
            await resume.promise;
        }
        await write(p, data);
    };
    return { started: started.promise, release: () => resume.resolve() };
}

test('debounce coalesces A1 → B1 → A2 per note and snapshots mutable inputs', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { queue, save, disk, files } = fixture();
    save(A, 'A1');
    t.mock.timers.tick(20);
    save(B, 'B1');
    t.mock.timers.tick(20);
    const doc = note(A, 'A2');
    queue.enqueue(doc, { path: A } as TFile, 'view-2');
    doc.elements.length = 0;
    assert.ok(queue.hasPendingFor(B));
    assert.equal(queue.getDocument(A)?.elements[0].id, 'A2');
    t.mock.timers.tick(80);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(files.has(getV2GlobalInkPath(B)));
    assert.ok(!files.has(getV2GlobalInkPath(A)));
    await queue.flush();
    assert.equal((await disk(A)).elements[0].id, 'A2');
    assert.equal((await disk(B)).elements[0].id, 'B1');
});

test('a blocked write stays visible until acknowledged and cannot hide newer revisions', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { queue, save, disk, files, vault } = fixture();
    const barrier = pauseFirstWrite(vault);
    save(A, 'A1');
    const first = queue.flush();
    await Promise.race([barrier.started, first.then(() => assert.fail("Flush skipped A"))]);
    try {
        assert.ok(queue.hasPendingFor(A), 'in-flight is still pending');
        save(B, 'B1');
        queue.enqueue(note(A, 'A2'), { path: A } as TFile, 'other-view');
        queue.invalidateCache(A);
        assert.equal((await queue.loadNoteInk(A)).elements[0].id, 'A2');
        assert.ok(!files.has(getV2GlobalInkPath(B)));
    } finally {
        barrier.release();
    }
    await Promise.all([first, queue.flush(), queue.flush()]);
    assert.equal((await disk(A)).elements[0].id, 'A2');
    assert.equal((await disk(B)).elements[0].id, 'B1');
    assert.ok(!queue.hasPendingFor(A) && !queue.hasPendingFor(B));
});

test('a scoped flush waits for the requested note only, including active writes', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { queue, save, files, vault } = fixture();
    const barrier = pauseFirstWrite(vault);
    save(A, 'A1');
    save(B, 'B1');
    const first = queue.flush(A);
    await Promise.race([barrier.started, first.then(() => assert.fail("Flush skipped A"))]);
    let done = false;
    const wait = queue.flush(A).then(() => { done = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(done, false);
    barrier.release();
    await Promise.all([first, wait]);
    assert.ok(files.has(getV2ManifestPath(A)));
    assert.equal(files.has(getV2GlobalInkPath(B)), false);
    assert.ok(queue.hasPendingFor(B));
    await queue.flush();
});

test('ten notes survive switching, a full flush and a cold read of both free and boxed ink', async () => {
    const paths = Array.from({ length: 10 }, (_, i) => 'Clase/Módulo ' + i + '/Notas.md');
    const { queue, disk, files } = fixture(paths);
    const expected = paths.map((p, i) => {
        const box = 'c_' + i;
        files.set(p, '<div data-apolo-space="' + box + '" data-h="230"></div>');
        const doc = note(p, 'free-' + i);
        doc.elements.push(makeStroke('inside-' + i, 'space:' + box));
        doc.boxes = { [box]: { height: 230 + i, accentColor: 'purple', gridStyle: 'dots', gridDensity: 24 } };
        queue.enqueue(doc, { path: p } as TFile, p);
        return doc;
    });
    await queue.flush();
    for (const doc of expected) {
        const loaded = await disk(doc.notePath);
        assert.deepEqual(JSON.parse(JSON.stringify(loaded.elements)), JSON.parse(JSON.stringify(doc.elements)));
        for (const [id, meta] of Object.entries(doc.boxes!)) {
            assert.ok(loaded.boxes?.[id]);
            for (const [k, value] of Object.entries(meta)) assert.equal(loaded.boxes[id][k], value);
        }
        assert.match(String(files.get(doc.notePath)), /!\[\[_apolo_assets\/.*\.svg\]\]/);
    }
});
