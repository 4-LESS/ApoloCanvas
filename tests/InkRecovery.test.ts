import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import type { App, TFile } from 'obsidian';
import type { PageDocument } from '../src/core/types.ts';
import { getV2GlobalInkPath, getV2ManifestPath } from '../src/io/ApnoteBundle.ts';
import { PersistenceQueue } from '../src/io/PersistenceQueue.ts';
import { RecoveryJournal } from '../src/io/RecoveryJournal.ts';
import { InkConflictError } from '../src/io/InkWriteGuard.ts';
import { createMockVault, makeStroke } from './helpers/mockVault.ts';

const path = 'Notes/Clase.md';
const content = '# Clase\n\n<div data-apolo-space="c_a" data-h="240"></div>\n';
const globalPath = getV2GlobalInkPath(path);
const manifestPath = getV2ManifestPath(path);

function setup() {
    const factory = new IDBFactory();
    const { vault, files } = createMockVault({ [path]: content });
    const app = { vault } as unknown as App;
    app.vault.create = async (p, data) => {
        if (files.has(p)) throw new Error('EEXIST');
        await vault.adapter.write(p, data);
        return { path: p } as TFile;
    };
    const errors: unknown[] = [];
    const session = (scope = 'personal') => {
        const journal = new RecoveryJournal(scope, factory);
        const queue = new PersistenceQueue(app, 1000, error => errors.push(error), journal);
        return { journal, queue, recovery: queue.recovery! };
    };
    const cold = (p = path) => new PersistenceQueue(app).loadNoteInk(p);
    const file = { path } as TFile;
    return { vault, files, file, factory, session, cold, errors };
}

function mark(doc: PageDocument, id: string) {
    doc.elements = [makeStroke(id), makeStroke('box-' + id, 'space:c_a')];
    doc.boxes = { c_a: { height: 240, accentColor: 'coral' } };
    return doc;
}

test('a checkpoint survives a crash during debounce and is isolated by vault', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, file, cold, files } = setup();
    const original = session();
    const doc = mark(await original.queue.loadNoteInk(file), 'A1');
    original.queue.enqueue(doc, file, path);
    doc.elements.length = 0;
    assert.equal((await original.journal.list()).length, 1);
    assert.equal((await original.recovery.list()).length, 0, 'hide healthy in-flight work');
    assert.equal((await session('other vault').recovery.list()).length, 0);
    assert.equal(files.has(globalPath), false);
    await original.journal.close(); // simulate loss of JS state without flushing
    const restarted = session();
    const [record] = await restarted.recovery.list();
    assert.equal(record.document.elements.length, 2);
    assert.equal(await restarted.recovery.canRestore(record), true);
    assert.equal(await restarted.recovery.recover(record, 'original'), path);
    assert.deepEqual((await cold()).elements.map(e => e.id), ['A1', 'box-A1']);
    assert.deepEqual(await restarted.journal.list(), []);
    await restarted.queue.close();
});

test('a late confirmation cannot delete a newer checkpoint', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, file, cold } = setup();
    const { queue, journal } = session();
    const doc = await queue.loadNoteInk(path);
    queue.enqueue(mark(doc, 'A1'), file, path);
    const [a] = await journal.list();
    queue.enqueue(mark(doc, 'A2'), file, path);
    await journal.confirm(a.id, a.revision);
    const [b] = await journal.list();
    assert.equal(b.id, a.id);
    assert.ok(b.revision > a.revision);
    assert.equal(b.document.elements[0].id, 'A2');
    await queue.close();
    assert.equal((await cold()).elements[0].id, 'A2');
    assert.deepEqual(await session().journal.list(), []);
});

test('a local quota failure prevents a partial write and manual retry resumes once safe', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, file, files, cold, errors } = setup();
    const { queue, journal } = session();
    const put = journal.put.bind(journal);
    journal.put = async () => { throw new Error('QuotaExceededError'); };
    queue.enqueue(mark(await queue.loadNoteInk(path), 'A1'), file, path);
    await assert.rejects(queue.flush(), /QuotaExceeded/);
    assert.ok(queue.hasPendingFor(path));
    assert.ok(!files.has(globalPath));
    assert.equal(errors.length, 1);
    journal.put = put;
    await queue.flush();
    assert.equal((await cold()).elements[0].id, 'A1');
    await queue.close();
});

test('interrupted manifest save on unload preserves the whole revision for separate recovery', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, file, files, cold, vault } = setup();
    const { queue } = session();
    const write = vault.adapter.write;
    let failures = 0;
    vault.adapter.write = async (p, data) => {
        if (p === manifestPath) { failures++; throw new Error('EIO'); }
        await write(p, data);
    };
    queue.enqueue(mark(await queue.loadNoteInk(path), 'A1'), file, path);
    await assert.rejects(queue.close(), /EIO/);
    t.mock.timers.tick(60000);
    assert.equal(failures, 1, 'no retries after unload');
    assert.equal(files.has(manifestPath), false);
    vault.adapter.write = write;
    const restarted = session();
    const [record] = await restarted.recovery.list(path);
    assert.equal(await restarted.recovery.canRestore(record), false);
    await assert.rejects(restarted.recovery.recover(record, 'original'), InkConflictError);
    const duplicate = await restarted.recovery.recover(record, 'copy');
    assert.notEqual(duplicate, path);
    assert.deepEqual((await cold(duplicate)).elements.map(e => e.id), ['A1', 'box-A1']);
    assert.equal(files.get(path), content);
    assert.equal(files.has(manifestPath), false);
    assert.deepEqual(await restarted.journal.list(), []);
    await restarted.queue.close();
});

test('a same-size external edit blocks overwrite both at save time and at recovery time', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, file, files, cold } = setup();
    const { queue, recovery } = session();
    const doc = mark(await queue.loadNoteInk(path), 'A1');
    queue.enqueue(doc, file, path);
    await queue.flush();
    queue.enqueue(mark(doc, 'A2'), file, path);
    const remote = String(files.get(globalPath)).replace('"A1"', '"B1"');
    files.set(globalPath, remote); // keep mtime unchanged
    await assert.rejects(queue.flush(), InkConflictError);
    assert.equal(files.get(globalPath), remote);
    const [record] = await recovery.list();
    await assert.rejects(recovery.recover(record, 'original'), InkConflictError);
    files.set('Notes/Clase (tinta recuperada).md', 'do not overwrite');
    const copyPath = await recovery.recover(record, 'copy');
    assert.equal(copyPath, 'Notes/Clase (tinta recuperada) 2.md');
    assert.equal(files.get('Notes/Clase (tinta recuperada).md'), 'do not overwrite');
    const copy = await cold(copyPath);
    assert.deepEqual(copy.elements.map(el => el.id), ['A2', 'box-A2']);
    assert.equal(copy.boxes?.c_a?.accentColor, 'coral');
    assert.equal((await cold()).elements[0].id, 'B1');
    assert.equal(queue.hasPendingFor(path), false);
    assert.notEqual(JSON.parse(String(files.get(getV2ManifestPath(copyPath)))).noteId,
        JSON.parse(String(files.get(manifestPath))).noteId);
    await queue.close();
});

test('recheck the disk at confirmation time and preserve deleted boxes in a recovered copy', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, file, files, cold } = setup();
    const old = session();
    old.queue.enqueue(mark(await old.queue.loadNoteInk(path), 'A1'), file, path);
    await old.journal.list();
    const { recovery, queue } = session();
    const [record] = await recovery.list();
    assert.ok(await recovery.canRestore(record));
    files.set(path, '# texto externo');
    await assert.rejects(recovery.recover(record, 'original'), InkConflictError);
    assert.equal((await recovery.list()).length, 1);
    const target = await recovery.recover(record, 'copy');
    assert.deepEqual((await cold(target)).elements.map(el => el.id), ['A1', 'box-A1']);
    assert.equal(files.get(path), '# texto externo');
    await queue.close();
});

test('rename before the debounce follows a mutated TFile and clears the old checkpoint', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, file, vault, files, cold } = setup();
    const { queue, journal } = session();
    queue.enqueue(mark(await queue.loadNoteInk(path), 'A1'), file, path);
    const next = 'Archivo/Álgebra.md';
    await vault.rename!(file, next);
    await queue.onFileRenamed(path, file);
    assert.ok(!files.has(path) && !files.has(globalPath));
    assert.deepEqual((await cold(next)).elements.map(e => e.id), ['A1', 'box-A1']);
    assert.deepEqual(await journal.list(), []);
    await queue.close();
});

test('intentional deletion during debounce cancels local and scheduled recovery, even on teardown', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, file, vault, files } = setup();
    const { queue, journal } = session();
    const doc = mark(await queue.loadNoteInk(path), 'A1');
    queue.enqueue(doc, file, path);
    await vault.delete!(file);
    await queue.onFileDeleted(path, file);
    queue.enqueue(doc, file, path);
    t.mock.timers.tick(50000);
    await queue.close();
    assert.equal(files.size, 0);
    assert.deepEqual(await journal.list(), []);
    await journal.close();
});

test('a move during a blocked write preserves the latest revision and retires old paths', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, file, vault, files, cold } = setup();
    const { queue, journal } = session();
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const write = vault.adapter.write;
    vault.adapter.write = async (p, data) => {
        if (p === globalPath) { started.resolve(); await resume.promise; }
        await write(p, data);
    };
    const doc = await queue.loadNoteInk(path);
    queue.enqueue(mark(doc, 'A1'), file, path);
    const first = queue.flush();
    await started.promise;
    queue.enqueue(mark(doc, 'A2'), file, path);
    const next = 'Después/Clase.md';
    await vault.rename!(file, next);
    const move = queue.onFileRenamed(path, file);
    resume.resolve();
    await Promise.all([first, move]);
    assert.ok(!files.has(path) && !files.has(globalPath) && !files.has(manifestPath));
    assert.deepEqual((await cold(next)).elements.map(e => e.id), ['A2', 'box-A2']);
    assert.deepEqual(await journal.list(), []);
    assert.equal([...files.keys()].filter(p => p.endsWith('.svg')).length, 1);
    await queue.close();
});

test('a delete during an active write wins and never recreates the Markdown', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, file, vault, files } = setup();
    const { queue, journal } = session();
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const write = vault.adapter.write;
    vault.adapter.write = async (p, data) => {
        if (p === globalPath) { started.resolve(); await resume.promise; }
        if (p === path) assert.fail('Must not recreate deleted note');
        await write(p, data);
    };
    queue.enqueue(mark(await queue.loadNoteInk(path), 'A1'), file, path);
    const flush = queue.flush();
    await started.promise;
    await vault.delete!(file);
    const deletion = queue.onFileDeleted(path, file);
    resume.resolve();
    await Promise.all([deletion, flush]);
    assert.deepEqual([...files.keys()].filter(p => !p.endsWith('.nomedia')), []);
    assert.deepEqual(await journal.list(), []);
    await queue.close();
});

test('journal checkpoint is committed before any satellite write and retained until Markdown finishes', async () => {
    const { session, file, vault } = setup();
    const { queue, journal } = session();
    const write = vault.adapter.write;
    const modify = vault.modify!;
    const seen: string[] = [];
    vault.adapter.write = async (p, data) => {
        assert.equal((await journal.list())[0].document.elements[0].id, 'A1');
        seen.push(p);
        await write(p, data);
    };
    vault.modify = async (f, data) => {
        assert.equal((await journal.list()).length, 1);
        seen.push(f.path);
        await modify(f, data);
    };
    queue.enqueue(mark(await queue.loadNoteInk(path), 'A1'), file, path);
    await queue.flush();
    assert.ok(seen.includes(globalPath) && seen.includes(manifestPath));
    assert.equal(seen.at(-1), path);
    assert.deepEqual(await journal.list(), []);
    await queue.close();
});

test('the original recovery survives a failed attempt to create a separate copy', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, file, vault, files } = setup();
    const old = session();
    old.queue.enqueue(mark(await old.queue.loadNoteInk(path), 'A1'), file, path);
    await old.journal.list();
    const { recovery, queue } = session();
    const [record] = await recovery.list();
    const write = vault.adapter.write;
    vault.adapter.write = async (p, data) => {
        if (p.endsWith('.svg')) throw new Error('quota');
        await write(p, data);
    };
    await assert.rejects(recovery.recover(record, 'copy'), /quota/);
    assert.equal((await recovery.list(path))[0].id, record.id);
    assert.equal(files.get(path), content);
    vault.adapter.write = write;
    await queue.close();
});

test('fresh edits arriving while an earlier checkpoint commits are still covered by flush', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, file, cold } = setup();
    const { queue, journal } = session();
    const doc = await queue.loadNoteInk(path);
    const put = journal.put.bind(journal);
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    journal.put = async record => {
        await put(record);
        if (record.revision === 1) {
            entered.resolve();
            await gate.promise;
        }
    };
    queue.enqueue(mark(doc, 'A1'), file, path);
    const first = queue.flush();
    await entered.promise;
    queue.enqueue(mark(doc, 'A2'), file, path);
    gate.resolve();
    await first;
    assert.ok((await cold()).elements.length, 'flush must wait until at least A1 reaches disk');
    await queue.close();
    assert.equal((await cold()).elements[0].id, 'A2');
});

test('a remote update inside the adapter transaction aborts instead of overwriting a new version', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, vault, file, files } = setup();
    const { queue, journal } = session();
    const doc = mark(await queue.loadNoteInk(path), 'A1');
    queue.enqueue(doc, file, path);
    await queue.flush();
    const remote = String(files.get(globalPath)).replace('"A1"', '"R1"');
    Object.assign(vault.adapter, {
        process: async (p: string, update: (raw: string) => string) => {
            if (p === globalPath) files.set(p, remote);
            const value = update(String(files.get(p)));
            await vault.adapter.write(p, value);
            return value;
        },
    });
    queue.enqueue(mark(doc, 'A2'), file, path);
    await assert.rejects(queue.flush(), InkConflictError);
    assert.equal(files.get(globalPath), remote);
    assert.equal((await journal.list())[0].document.elements[0].id, 'A2');
    await journal.close();
});

test('a synced SVG change is detected before updating the global JSON', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, file, files } = setup();
    const { queue, recovery } = session();
    const doc = mark(await queue.loadNoteInk(path), 'A1');
    queue.enqueue(doc, file, path);
    await queue.flush();
    const oldGlobal = files.get(globalPath);
    const svg = [...files.keys()].find(p => p.endsWith('.svg'))!;
    const remote = String(files.get(svg)).replace('box-A1', 'box-B1');
    assert.notEqual(remote, files.get(svg));
    files.set(svg, remote);
    queue.enqueue(mark(doc, 'A2'), file, path);
    await assert.rejects(queue.flush(), InkConflictError);
    assert.equal(files.get(globalPath), oldGlobal);
    assert.equal(files.get(svg), remote);
    const [record] = await recovery.list(path);
    await recovery.recover(record, 'copy');
    assert.equal(files.get(svg), remote);
    await queue.close();
});

test('moving and deleting a note also moves and removes dormant crash records', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, file, vault } = setup();
    const original = session();
    original.queue.enqueue(mark(await original.queue.loadNoteInk(path), 'A1'), file, path);
    await original.journal.list();
    await original.journal.close();
    const { queue, recovery } = session();
    const next = 'Carpeta/Movida.md';
    await vault.rename!(file, next);
    await queue.onFileRenamed(path, file);
    const [moved] = await recovery.list(next);
    assert.equal(moved.document.notePath, next);
    assert.deepEqual(await recovery.list(path), []);
    assert.equal(await recovery.canRestore(moved), false);
    await vault.delete!(file);
    await queue.onFileDeleted(next, file);
    assert.deepEqual(await recovery.list(), []);
    await queue.close();
});

for (const when of ['during debounce', 'during a satellite write']) {
    test('a box removed externally ' + when + ' keeps unconfirmed ink recoverable', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const { session, file, files, vault, cold } = setup();
        const { queue, recovery } = session();
        const doc = mark(await queue.loadNoteInk(path), 'A1');
        queue.enqueue(doc, file, path);
        await queue.flush();
        const svg = [...files.keys()].find(p => p.endsWith('.svg'))!;
        const original = files.get(svg);
        queue.enqueue(mark(doc, 'A2'), file, path);
        const write = vault.adapter.write;
        const remote = '# Clase editada en otro dispositivo';
        if (when === 'during debounce') files.set(path, remote);
        else vault.adapter.write = async (p, value) => {
            await write(p, value);
            if (p === globalPath) files.set(path, remote);
        };
        await assert.rejects(queue.flush(), InkConflictError);
        assert.equal(files.get(path), remote);
        if (when === 'during debounce') assert.equal(files.get(svg), original);
        assert.ok(queue.hasPendingFor(path));
        const [record] = await recovery.list(path);
        const copyPath = await recovery.recover(record, 'copy');
        assert.deepEqual((await cold(copyPath)).elements.map(el => el.id), ['A2', 'box-A2']);
        assert.equal(files.get(path), remote);
        await queue.close();
    });
}

test('a corrupt embedded record on first load cannot be overwritten by a new free stroke', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, file, files } = setup();
    const initial = session();
    initial.queue.enqueue(mark(await initial.queue.loadNoteInk(path), 'A1'), file, path);
    await initial.queue.close();
    const svg = [...files.keys()].find(p => p.endsWith('.svg'))!;
    const oldGlobal = files.get(globalPath);
    const invalid = '<svg data-apolo-box-record=""><path d="M2 2 L3 3"/></svg>';
    files.set(svg, invalid);
    const { queue, recovery } = session();
    const doc = await queue.loadNoteInk(path);
    doc.elements.push(makeStroke('added'));
    queue.enqueue(doc, file, path);
    await assert.rejects(queue.flush(), InkConflictError);
    assert.equal(files.get(svg), invalid);
    assert.equal(files.get(globalPath), oldGlobal);
    const [record] = await recovery.list(path);
    await recovery.recover(record, 'copy');
    assert.equal(files.get(svg), invalid);
    await queue.close();
});

test('deleting a box and its ink together is still a valid save', async () => {
    const { session, file, files, cold } = setup();
    const { queue, journal } = session();
    const doc = mark(await queue.loadNoteInk(path), 'A1');
    queue.enqueue(doc, file, path);
    await queue.flush();
    doc.boxes = {};
    doc.elements = doc.elements.slice(0, 1);
    files.set(path, '# Clase');
    queue.enqueue(doc, file, path);
    await queue.flush();
    assert.equal([...files.keys()].some(p => p.endsWith('.svg')), false);
    assert.deepEqual((await cold()).elements.map(el => el.id), ['A1']);
    assert.deepEqual(await journal.list(), []);
    await queue.close();
});

test('a disk change while the pen is down cannot erase the loaded baseline', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, files, file } = setup();
    const { queue, recovery } = session();
    const doc = mark(await queue.loadNoteInk(path), 'A1');
    queue.enqueue(doc, file, path);
    await queue.flush();
    const external = String(files.get(globalPath)).replace('"A1"', '"B1"');
    files.set(globalPath, external);
    queue.invalidateCache(path);
    // The asynchronous read can complete while the mounted controller still owns A1.
    assert.equal((await queue.loadNoteInk(path)).elements[0].id, 'B1');
    queue.enqueue(mark(doc, 'A2'), file, path);
    await assert.rejects(queue.flush(path), InkConflictError);
    assert.equal(files.get(globalPath), external);
    const [record] = await recovery.list(path);
    await recovery.recover(record, 'copy');
    assert.equal(files.get(globalPath), external);
    await queue.close();
});

for (const destination of ['original', 'copy'] as const) {
    test('recovery preserves registry-only empty boxes in ' + destination, async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const { BoxRegistryManager } = await import('../src/core/BoxRegistry.ts');
        const { session, file, cold } = setup();
        const { queue, journal } = session();
        const manager = new BoxRegistryManager();
        queue.setBoxRegistries(manager);
        const doc = await queue.loadNoteInk(file);
        const lease = manager.acquire(file);
        lease.registry.setHeight('c_a', 360);
        lease.registry.setBgTheme('c_a', 'pitch-black');
        queue.enqueue(doc, file, path);
        lease.release();
        await journal.list();
        await journal.close();
        const restarted = session();
        const [record] = await restarted.recovery.list();
        assert.equal(record.document.boxes?.c_a, undefined);
        const saved = await restarted.recovery.recover(record, destination);
        const loaded = await cold(saved);
        assert.equal(loaded.boxes?.c_a.height, 360);
        assert.equal(loaded.boxes?.c_a.bgTheme, 'pitch-black');
        await restarted.queue.close();
    });
}
