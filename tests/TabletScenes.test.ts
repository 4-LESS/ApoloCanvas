import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { App } from 'obsidian';
import { IDBFactory } from 'fake-indexeddb';
import { buildScene, createTabletScenes, SCENES } from '../src/diagnostics/TabletScenes.ts';
import { RecoveryJournal } from '../src/io/RecoveryJournal.ts';
import { PersistenceQueue } from '../src/io/PersistenceQueue.ts';
import { createMockVault } from './helpers/mockVault.ts';

test('each scene has deterministic geometry with valid box and text anchors', () => {
    for (const scene of SCENES) {
        const { markdown, boxes, elements } = buildScene(scene, 'stable');
        assert.deepEqual(buildScene(scene, 'stable').elements, elements);
        assert.equal(Object.keys(boxes).length, scene.pages);
        assert.equal(new Set(elements.map(e => e.id)).size, elements.length);
        for (const el of elements) {
            if (el.blockId.startsWith('space:')) {
                const id = el.blockId.slice(6);
                assert.ok(boxes[id] && markdown.includes('"' + id + '"'));
                assert.ok(el.bounds.maxY * 800 < boxes[id].height);
            } else {
                assert.equal(markdown.split('\n')[Number(el.blockId.slice(5))], el.anchorText);
            }
            assert.ok(el.bounds.minX > 0 && el.bounds.maxX < 1 && el.bounds.minY > 0);
        }
    }
});

test('create isolated fixtures, confirm the journal and reopen all 8000 strokes cold', async () => {
    const original = 'Apolo Canvas - Pruebas/01 Caja corta.md';
    const { vault, files } = createMockVault({ [original]: 'untouched' });
    Object.assign(vault, {
        createFolder: (p: string) => vault.adapter.mkdir(p),
        create: async (path: string, data: string) => {
            assert.ok(!files.has(path));
            await vault.adapter.write(path, data);
            return { path };
        },
    });
    const app = { vault } as unknown as App;
    const journal = new RecoveryJournal('tests', new IDBFactory());
    const queue = new PersistenceQueue(app, 1000, undefined, journal);
    const progress: string[] = [];
    const folder = await createTabletScenes(app.vault, queue, name => progress.push(name));
    assert.equal(folder, 'Apolo Canvas - Pruebas 2');
    assert.equal(files.get(original), 'untouched');
    assert.equal(queue.pendingCount, 0);
    assert.deepEqual(await journal.list(), []);
    await queue.close();
    assert.deepEqual(progress, SCENES.map(s => s.name));
    const cold = new PersistenceQueue(app);
    for (const [index, scene] of SCENES.entries()) {
        const path = folder + '/' + scene.name + '.md';
        const doc = await cold.loadNoteInk(path);
        assert.equal(doc.elements.length, [24, 396, 8000][index]);
        assert.equal(Object.keys(doc.boxes!).length, scene.pages);
        assert.equal(String(files.get(path)).match(/!\[\[.*?\.svg\]\]/g)?.length, scene.pages);
        const expected = buildScene(scene, 'reference').elements;
        const byZ = [...doc.elements].sort((a, b) => a.zIndex - b.zIndex);
        for (const [i, element] of byZ.entries()) {
            assert.ok(element.type === 'stroke');
            assert.deepEqual(element.points, expected[i].points);
        }
    }
    await cold.close();
});