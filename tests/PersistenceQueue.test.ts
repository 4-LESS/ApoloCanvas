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

const withBox = (id: string) => {
    const doc = note(A, id);
    doc.boxes = { c_box: { height: 240, gridStyle: 'dots' } };
    doc.elements.push(makeStroke('box-' + id, 'space:c_box'));
    return doc;
};

const boxMarkdown = '<div data-apolo-space="c_box" data-h="240"></div>\n';

for (const suffix of ['.global.json', '.svg', '.manifest.json']) {
    test('failed ' + suffix + ' stays pending while B saves, retries the same noteId and confirms once', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const { files, queue, vault, errors, disk, save } = fixture();
        files.set(A, boxMarkdown);
        const state: string[] = [];
        queue.setOnSaveState((path, pending) => state.push(path + (pending ? '+' : '-')));
        const write = vault.adapter.write;
        let fail = true;
        vault.adapter.write = async (p, data) => {
            if (fail && p.endsWith(suffix)) {
                fail = false;
                throw new Error('EIO ' + suffix);
            }
            await write(p, data);
        };
        queue.enqueue(withBox('A1'), { path: A } as TFile, A);
        save(B, 'B1');
        await assert.rejects(queue.flush(), /EIO/);
        assert.ok(queue.hasPendingFor(A));
        assert.ok(!queue.hasPendingFor(B));
        assert.deepEqual((await queue.loadNoteInk(A)).elements.map(e => e.id), ['A1', 'box-A1']);
        assert.equal((await disk(B)).elements[0].id, 'B1');
        assert.equal(errors.length, 1);
        t.mock.timers.tick(999);
        await new Promise(resolve => setImmediate(resolve));
        assert.ok(queue.hasPendingFor(A));
        t.mock.timers.tick(1);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(queue.hasPendingFor(A), false);
        assert.deepEqual((await disk(A)).elements.map(e => e.id), ['A1', 'box-A1']);
        assert.equal([...files.keys()].filter(p => p.endsWith('.svg')).length, 1);
        assert.deepEqual(state, [A + '+', B + '+', B + '-', A + '-']);
    });
}

test('bounded retries stop on a persistent error, then manual flush writes just the newest edit', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { queue, vault, disk, errors, save } = fixture();
    const write = vault.adapter.write;
    vault.adapter.write = async (p, data) => {
        if (p.endsWith('.global.json')) throw new Error('ENOSPC');
        await write(p, data);
    };
    save(A, 'A1');
    await assert.rejects(queue.flush(), /ENOSPC/);
    for (const delay of [1000, 3000, 10000, 60000]) {
        t.mock.timers.tick(delay);
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(errors.length, 4);
    assert.equal(queue.hasPendingFor(A), true);
    save(A, 'A2');
    vault.adapter.write = write;
    await queue.flush();
    t.mock.timers.tick(60000);
    assert.equal((await disk(A)).elements[0].id, 'A2');
    assert.equal(queue.hasPendingFor(A), false);
});

test('a newer edit cancels a scheduled retry for the older failed revision', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { queue, vault, save, disk } = fixture();
    const write = vault.adapter.write;
    const attempts: string[] = [];
    vault.adapter.write = async (p, data) => {
        if (p.endsWith('.global.json')) {
            attempts.push(JSON.parse(data).elements[0].id);
            if (attempts.length === 1) throw new Error('EIO');
        }
        await write(p, data);
    };
    save(A, 'old');
    await assert.rejects(queue.flush(), /EIO/);
    save(A, 'new');
    await queue.flush();
    t.mock.timers.tick(60000);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(attempts, ['old', 'new']);
    assert.equal((await disk(A)).elements[0].id, 'new');
});

test('fallback embeds are applied to the latest Markdown, not the text from the start of a save', async () => {
    const { queue, vault, files } = fixture();
    files.set(A, boxMarkdown);
    const barrier = pauseFirstWrite(vault);
    queue.enqueue(withBox('A1'), { path: A } as TFile, A);
    const flush = queue.flush();
    await barrier.started;
    const latest = 'Uno\n\nDos\n\nTres\n\nCuatro\n\nCinco\n\n' + boxMarkdown;
    files.set(A, latest);
    barrier.release();
    await flush;
    assert.ok(String(files.get(A)).startsWith(latest));
    assert.match(String(files.get(A)), /!\[\[_apolo_assets\/.*\.svg\]\]/);
});

test('a rejected indexed write is reported rather than silently repeated with an unindexed write', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { queue, vault, files } = fixture();
    files.set(A, boxMarkdown);
    queue.enqueue(withBox('before'), { path: A } as TFile, A);
    await queue.flush();
    const modify = vault.modify!;
    vault.modify = async (file, data) => {
        if (file.path.endsWith('.svg')) throw new Error('permission denied');
        await modify(file, data);
    };
    queue.enqueue(withBox('after'), { path: A } as TFile, A);
    await assert.rejects(queue.flush(), /permission denied/);
    assert.ok(queue.hasPendingFor(A));
    vault.modify = modify;
    await queue.flush();
});

test('two editor views share the latest pending document, without leaking mutable references', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { queue, disk } = fixture();
    const one = { path: A } as TFile;
    const two = { path: A } as TFile;
    const first = await queue.loadNoteInk(one);
    first.elements.push(makeStroke('first'));
    queue.enqueue(first, one, 'left');
    const other = await queue.loadNoteInk(two);
    assert.notEqual(other, first);
    other.elements.push(makeStroke('second'));
    assert.deepEqual(queue.getDocument(A)?.elements.map(e => e.id), ['first']);
    queue.enqueue(other, two, 'right');
    assert.deepEqual(queue.getDocument('left')?.elements.map(e => e.id), ['first', 'second']);
    await queue.flush();
    assert.deepEqual((await disk(A)).elements.map(e => e.id), ['first', 'second']);
    await queue.close();
});
