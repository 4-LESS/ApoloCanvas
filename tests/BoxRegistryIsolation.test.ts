import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState, StateField } from '@codemirror/state';
import { BoxRegistry, BoxRegistryManager } from '../src/core/BoxRegistry.ts';
import {
    ApoloSpaceSyncController,
    apoloSpaceField,
    configureBoxRegistryLeaseAcquirer,
    configureBoxRegistryResolver,
} from '../src/editor/ApoloSpaceExtension.ts';
import type { App, TFile } from 'obsidian';
import { PersistenceQueue, renderBoxSvg } from '../src/io/PersistenceQueue.ts';
import { createMockVault } from './helpers/mockVault.ts';

describe('BoxRegistry Isolation (Phase 3D.1)', () => {
    it('isolates all attributes and listeners across notes with identical filename in different folders', () => {
        const manager = new BoxRegistryManager();
        const leaseA = manager.acquire('folderA/SharedName.md');
        const leaseB = manager.acquire('folderB/SharedName.md');

        let changesA = 0;
        let changesB = 0;
        const unsubA = leaseA.registry.onChange(() => { changesA++; });
        const unsubB = leaseB.registry.onChange(() => { changesB++; });

        leaseA.registry.setHeight('box-1', 420);
        leaseA.registry.setGridVisible('box-1', false);
        leaseA.registry.setSnapActive('box-1', true);
        leaseA.registry.setGridStyle('box-1', 'lines');
        leaseA.registry.setBgTheme('box-1', 'dark');
        leaseA.registry.setCustomBgColor('box-1', '#112233');
        leaseA.registry.setAccentColor('box-1', 'blue');
        leaseA.registry.setGridDensity('box-1', 48);
        leaseA.registry.setBorderOutline('box-1', true);

        assert.ok(changesA > 0);
        assert.equal(changesB, 0);

        // Note B with the exact same boxId keeps independent defaults
        assert.equal(leaseB.registry.getHeight('box-1'), undefined);
        assert.equal(leaseB.registry.isGridVisible('box-1'), true);
        assert.equal(leaseB.registry.isSnapActive('box-1'), false);
        assert.equal(leaseB.registry.getGridStyle('box-1'), 'dots');
        assert.equal(leaseB.registry.getBgTheme('box-1'), 'default');
        assert.equal(leaseB.registry.getCustomBgColor('box-1'), undefined);
        assert.equal(leaseB.registry.getAccentColor('box-1'), 'purple');
        assert.equal(leaseB.registry.getGridDensity('box-1'), 32);
        assert.equal(leaseB.registry.isBorderOutline('box-1'), false);

        unsubA();
        unsubB();
        leaseA.release();
        leaseB.release();
        assert.equal(manager.activeDocumentCount, 0);
    });

    it('shares state between two views of the same note and disposes only when the last view closes', () => {
        const manager = new BoxRegistryManager();
        const view1 = manager.acquire('notes/Algebra.md');
        const view2 = manager.acquire('notes/Algebra.md');

        assert.equal(view1.registry, view2.registry);
        let view2SawChange = 0;
        view2.registry.onChange(() => { view2SawChange++; });

        view1.registry.setHeight('c_abc', 360);
        assert.equal(view2.registry.getHeight('c_abc'), 360);
        assert.equal(view2SawChange, 1);

        // Closing view1 keeps registry alive for view2
        view1.release();
        assert.equal(manager.activeDocumentCount, 1);
        view2.registry.setAccentColor('c_abc', 'emerald');
        assert.equal(view2.registry.getAccentColor('c_abc'), 'emerald');
        assert.equal(view2SawChange, 2);

        // Closing view2 releases the registry and removes listeners
        view2.release();
        assert.equal(manager.activeDocumentCount, 0);
        assert.equal(view2.registry.listenerCount, 0);
    });

    it('preserves identity and state across file renames', () => {
        const manager = new BoxRegistryManager();
        const fileObj = { path: 'inbox/Draft.md' };
        const lease = manager.acquire(fileObj);
        lease.registry.setHeight('c_1', 512);
        lease.registry.setBgTheme('c_1', 'warm');

        fileObj.path = 'archive/Final.md';
        manager.rename('inbox/Draft.md', 'archive/Final.md', fileObj);

        assert.equal(manager.peek('inbox/Draft.md'), undefined);
        const afterRename = manager.peek('archive/Final.md');
        assert.equal(afterRename, lease.registry);
        assert.equal(afterRename?.getHeight('c_1'), 512);
        assert.equal(afterRename?.getBgTheme('c_1'), 'warm');

        lease.release();
        assert.equal(manager.activeDocumentCount, 0);
    });

    it('propagates global default background theme without overwriting explicit per-box overrides', () => {
        const manager = new BoxRegistryManager();
        const leaseA = manager.acquire('a.md');
        const leaseB = manager.acquire('b.md');
        leaseA.registry.setBgTheme('box-1', 'dark');

        manager.setDefaultBgTheme('warm');
        assert.equal(leaseA.registry.getBgTheme('box-1'), 'dark');
        assert.equal(leaseB.registry.getBgTheme('box-1'), 'warm');

        const leaseC = manager.acquire('c.md');
        assert.equal(leaseC.registry.getBgTheme('box-1'), 'warm');

        manager.clear();
        assert.equal(manager.activeDocumentCount, 0);
    });

    it('hydrates and exports box metadata cleanly on an isolated instance', () => {
        const reg = new BoxRegistry('light');
        reg.hydrateFromMetadata({
            'b1': {
                height: 300,
                gridVisible: true,
                gridStyle: 'grid',
                gridDensity: 40,
                snapToGrid: true,
                bgTheme: 'dark',
                customBgColor: '#202020',
                accentColor: 'amber',
                borderOutline: true,
            },
        });
        assert.deepEqual(reg.exportBoxMetadata('b1'), {
            height: 300,
            gridVisible: true,
            gridStyle: 'grid',
            gridDensity: 40,
            snapToGrid: true,
            bgTheme: 'dark',
            customBgColor: '#202020',
            accentColor: 'amber',
            borderOutline: true,
        });
    });

    it('isolates CM6 decorations and ApoloSpaceSyncController notifications between two open notes with the same boxId', async () => {
        const manager = new BoxRegistryManager();
        const leaseA = manager.acquire('folderA/Note.md');
        const leaseB = manager.acquire('folderB/Note.md');
        leaseA.registry.setHeight('shared-box', 450);
        leaseB.registry.setHeight('shared-box', 180);

        const notePathField = StateField.define<string>({
            create: () => '',
            update: (val) => val,
        });

        configureBoxRegistryResolver((state) => {
            const p = state.field(notePathField, false);
            return p ? manager.peek(p) : null;
        });

        try {
            const docText = '<div class="apolo-space" data-apolo-space="shared-box" style="height:200px;"></div>';
            const stateA = EditorState.create({
                doc: docText,
                extensions: [notePathField.init(() => 'folderA/Note.md'), apoloSpaceField],
            });
            const stateB = EditorState.create({
                doc: docText,
                extensions: [notePathField.init(() => 'folderB/Note.md'), apoloSpaceField],
            });

            const widgetA = (stateA.field(apoloSpaceField).iter().value?.spec as any)?.widget;
            const widgetB = (stateB.field(apoloSpaceField).iter().value?.spec as any)?.widget;
            assert.equal(widgetA.snapshot.height, 450);
            assert.equal(widgetB.snapshot.height, 180);

            let dispatchesA = 0;
            let dispatchesB = 0;
            const syncA = new ApoloSpaceSyncController({
                dom: { isConnected: true },
                state: stateA,
                viewport: { from: 0, to: 100 },
                dispatch: () => { dispatchesA++; },
            } as any);
            const syncB = new ApoloSpaceSyncController({
                dom: { isConnected: true },
                state: stateB,
                viewport: { from: 0, to: 100 },
                dispatch: () => { dispatchesB++; },
            } as any);

            leaseA.registry.setHeight('shared-box', 520);
            await new Promise((r) => setTimeout(r, 30));
            assert.equal(dispatchesA, 1);
            assert.equal(dispatchesB, 0);

            syncA.destroy();
            syncB.destroy();
        } finally {
            configureBoxRegistryResolver(null);
            leaseA.release();
            leaseB.release();
        }
    });

    it('isolates PersistenceQueue load/save box metadata between two notes with the same boxId', async () => {
        const { vault } = createMockVault({
            'folderA/Note.md': '<div class="apolo-space" data-apolo-space="same-box" style="height:200px;"></div>',
            'folderB/Note.md': '<div class="apolo-space" data-apolo-space="same-box" style="height:200px;"></div>',
        });
        const app = { vault } as unknown as App;
        const fileA = { path: 'folderA/Note.md', basename: 'Note', extension: 'md', parent: { path: 'folderA' } } as unknown as TFile;
        const fileB = { path: 'folderB/Note.md', basename: 'Note', extension: 'md', parent: { path: 'folderB' } } as unknown as TFile;

        const manager = new BoxRegistryManager();
        const queue = new PersistenceQueue(app, 20);
        queue.setBoxRegistries(manager);

        const leaseA = manager.acquire(fileA);
        const leaseB = manager.acquire(fileB);
        leaseA.registry.setHeight('same-box', 480);
        leaseA.registry.setBgTheme('same-box', 'pitch-black');
        leaseB.registry.setHeight('same-box', 160);
        leaseB.registry.setBgTheme('same-box', 'transparent');

        const docA = {
            schemaVersion: 1,
            version: 1,
            id: fileA.path,
            notePath: fileA.path,
            elements: [{
                id: 'sA',
                type: 'stroke' as const,
                timestamp: 1,
                zIndex: 1,
                blockId: 'space:same-box',
                points: [0.1, 0.1, 0.5, 0, 0.2, 0.2, 0.5, 10],
                style: { color: '#ff0000', width: 2, opacity: 1, pattern: 'solid' as const },
                bounds: { minX: 0.1, maxX: 0.2, minY: 0.1, maxY: 0.2 },
            }],
            boxes: { 'same-box': leaseA.registry.exportBoxMetadata('same-box') },
            createdAt: 1,
            updatedAt: 1,
        };
        const docB = {
            schemaVersion: 1,
            version: 1,
            id: fileB.path,
            notePath: fileB.path,
            elements: [{
                id: 'sB',
                type: 'stroke' as const,
                timestamp: 2,
                zIndex: 1,
                blockId: 'space:same-box',
                points: [0.4, 0.4, 0.5, 0, 0.6, 0.6, 0.5, 10],
                style: { color: '#0000ff', width: 2, opacity: 1, pattern: 'solid' as const },
                bounds: { minX: 0.4, maxX: 0.6, minY: 0.4, maxY: 0.6 },
            }],
            boxes: { 'same-box': leaseB.registry.exportBoxMetadata('same-box') },
            createdAt: 2,
            updatedAt: 2,
        };

        queue.enqueue(docA, fileA, fileA.path);
        queue.enqueue(docB, fileB, fileB.path);
        await queue.flush(fileA.path);
        await queue.flush(fileB.path);

        // Reload into a fresh manager with active leases and confirm each note hydrates ONLY its own registry
        const freshManager = new BoxRegistryManager();
        const freshQueue = new PersistenceQueue(app, 20);
        freshQueue.setBoxRegistries(freshManager);
        const freshLeaseA = freshManager.acquire(fileA);
        const freshLeaseB = freshManager.acquire(fileB);

        await freshQueue.loadDocumentForNote(fileA);
        await freshQueue.loadDocumentForNote(fileB);

        assert.equal(freshManager.peek(fileA)?.getHeight('same-box'), 480);
        assert.equal(freshManager.peek(fileA)?.getBgTheme('same-box'), 'pitch-black');
        assert.equal(freshManager.peek(fileB)?.getHeight('same-box'), 160);
        assert.equal(freshManager.peek(fileB)?.getBgTheme('same-box'), 'transparent');

        // Pure renderBoxSvg uses explicit metadata without any global static state
        const svg = renderBoxSvg('same-box', [], 800, 160, { bgTheme: 'graphite', gridStyle: 'ruled' });
        assert.ok(svg.includes('#27272a'));

        leaseA.release();
        leaseB.release();
        freshLeaseA.release();
        freshLeaseB.release();
        assert.equal(manager.activeDocumentCount, 0);
        assert.equal(freshManager.activeDocumentCount, 0);
    });

    it('3D.8: keeps BoxRegistry alive while CM6 editor view holds a lease even after controller releases, and disposes on last view close', async () => {
        const manager = new BoxRegistryManager();
        const notePathField = StateField.define<string>({
            create: () => '',
            update: (val) => val,
        });

        configureBoxRegistryResolver((state) => {
            const p = state.field(notePathField, false);
            return p ? manager.peek(p) : null;
        });
        configureBoxRegistryLeaseAcquirer((state) => {
            const p = state.field(notePathField, false);
            return p ? manager.acquire(p) : null;
        });

        try {
            const stateA = EditorState.create({
                doc: '<div class="apolo-space" data-apolo-space="x" style="height:200px;"></div>',
                extensions: [notePathField.init(() => 'A.md'), apoloSpaceField],
            });
            let editorDispatches = 0;
            const editorSync = new ApoloSpaceSyncController({
                dom: { isConnected: true },
                state: stateA,
                viewport: { from: 0, to: 64 },
                dispatch: () => { editorDispatches++; },
            } as any);

            const controllerLease = manager.acquire('A.md');
            assert.equal(manager.getRefCount('A.md'), 2);

            controllerLease.registry.setHeight('x', 480);
            await new Promise((r) => setTimeout(r, 25));
            assert.equal(editorDispatches, 1);

            // Controller destroyed while CM6 editor view is still mounted
            controllerLease.release();
            assert.equal(manager.getRefCount('A.md'), 1);
            assert.equal(manager.peek('A.md')?.getHeight('x'), 480);

            // Further updates still reach the live CM6 editor view
            manager.peek('A.md')!.setHeight('x', 520);
            await new Promise((r) => setTimeout(r, 25));
            assert.equal(editorDispatches, 2);

            // Closing the last view (CM6 editor) releases and disposes the registry completely
            editorSync.destroy();
            assert.equal(manager.getRefCount('A.md'), 0);
            assert.equal(manager.peek('A.md'), undefined);
            assert.equal(manager.size, 0);
        } finally {
            configureBoxRegistryResolver(null);
            configureBoxRegistryLeaseAcquirer(null);
        }
    });

    it('3D.8: repeated open/close of documents does not leak registries and cache reload rehydrates fresh registry', async () => {
        const { vault } = createMockVault({
            'NoteA.md': '<div class="apolo-space" data-apolo-space="box-1" style="height:200px;"></div>',
        });
        const app = { vault } as unknown as App;
        const fileA = { path: 'NoteA.md', basename: 'NoteA', extension: 'md', parent: { path: '' } } as unknown as TFile;

        const manager = new BoxRegistryManager();
        for (let i = 0; i < 40; i++) {
            const lease = manager.acquire(`temp/Doc-${i}.md`);
            lease.registry.setHeight('b', 300 + i);
            lease.release();
        }
        assert.equal(manager.size, 0);

        const queue = new PersistenceQueue(app, 20);
        queue.setBoxRegistries(manager);

        const lease1 = manager.acquire(fileA);
        lease1.registry.setHeight('box-1', 420);
        lease1.registry.setBgTheme('box-1', 'pitch-black');
        lease1.registry.setGridStyle('box-1', 'ruled');

        const docA = {
            schemaVersion: 1 as const,
            version: 1,
            id: fileA.path,
            notePath: fileA.path,
            elements: [],
            boxes: { 'box-1': lease1.registry.exportBoxMetadata('box-1') },
            createdAt: 1,
            updatedAt: 1,
        };
        queue.enqueue(docA, fileA, fileA.path);
        await queue.flush(fileA.path);

        // Simulate switching away from NoteA: release its last lease so its registry is disposed
        lease1.release();
        assert.equal(manager.peek(fileA), undefined);

        // Simulate returning to NoteA: acquire a fresh registry and reload from in-memory cache
        const lease2 = manager.acquire(fileA);
        await queue.loadDocumentForNote(fileA);
        assert.equal(lease2.registry.getHeight('box-1'), 420);
        assert.equal(lease2.registry.getBgTheme('box-1'), 'pitch-black');
        assert.equal(lease2.registry.getGridStyle('box-1'), 'ruled');

        lease2.release();
        assert.equal(manager.size, 0);
    });

    it('3D.9: snapshots complete box metadata at stage() so later registry mutations or disposal never alter a pending write', async () => {
        const { vault } = createMockVault({
            'StageTest.md': '<div class="apolo-space" data-apolo-space="box-stage" style="height:200px;"></div>',
        });
        const app = { vault } as unknown as App;
        const file = { path: 'StageTest.md', basename: 'StageTest', extension: 'md', parent: { path: '' } } as unknown as TFile;

        const manager = new BoxRegistryManager();
        const queue = new PersistenceQueue(app, 50);
        queue.setBoxRegistries(manager);

        const lease = manager.acquire(file);
        lease.registry.setHeight('box-stage', 360);
        lease.registry.setBgTheme('box-stage', 'pitch-black');
        lease.registry.setGridStyle('box-stage', 'grid');
        lease.registry.setAccentColor('box-stage', 'emerald');

        // Document has ONLY partial metadata (height only — bgTheme/gridStyle/accentColor come from live registry at enqueue time)
        const partialDoc = {
            schemaVersion: 1 as const,
            version: 1,
            id: file.path,
            notePath: file.path,
            elements: [{
                id: 's1',
                type: 'stroke' as const,
                timestamp: 1,
                zIndex: 1,
                blockId: 'space:box-stage',
                points: [0.1, 0.1, 0.5, 0, 0.3, 0.3, 0.5, 16],
                style: { color: '#ffffff', width: 2, opacity: 1, pattern: 'solid' as const },
                bounds: { minX: 0.1, maxX: 0.3, minY: 0.1, maxY: 0.3 },
            }],
            boxes: { 'box-stage': { height: 360 } },
            createdAt: 1,
            updatedAt: 1,
        };

        queue.enqueue(partialDoc, file, file.path);

        // Mutate the live registry AFTER enqueue and then destroy it BEFORE flush
        lease.registry.setBgTheme('box-stage', 'graphite');
        lease.registry.setGridStyle('box-stage', 'ruled');
        lease.release();
        assert.equal(manager.peek(file), undefined);

        // Pending write must still complete and persist the exact enqueue-time snapshot ('pitch-black', 'grid', 'emerald')
        await queue.flush(file.path);

        const freshManager = new BoxRegistryManager();
        const freshQueue = new PersistenceQueue(app, 20);
        freshQueue.setBoxRegistries(freshManager);
        const freshLease = freshManager.acquire(file);
        const loaded = await freshQueue.loadDocumentForNote(file);

        assert.equal(loaded.boxes?.['box-stage']?.bgTheme, 'pitch-black');
        assert.equal(loaded.boxes?.['box-stage']?.gridStyle, 'grid');
        assert.equal(loaded.boxes?.['box-stage']?.accentColor, 'emerald');
        assert.equal(freshLease.registry.getBgTheme('box-stage'), 'pitch-black');
        assert.equal(freshLease.registry.getGridStyle('box-stage'), 'grid');

        freshLease.release();
    });

    it('3D.9: renaming a note with a pending write preserves snapshotted metadata and writes to the renamed destination', async () => {
        const { vault } = createMockVault({
            'Original.md': '<div class="apolo-space" data-apolo-space="box-ren" style="height:200px;"></div>',
        });
        const app = { vault } as unknown as App;
        const oldFile = { path: 'Original.md', basename: 'Original', extension: 'md', parent: { path: '' } } as unknown as TFile;

        const manager = new BoxRegistryManager();
        const queue = new PersistenceQueue(app, 50);
        queue.setBoxRegistries(manager);

        const lease = manager.acquire(oldFile);
        lease.registry.setHeight('box-ren', 410);
        lease.registry.setBgTheme('box-ren', 'pitch-black');

        const doc = {
            schemaVersion: 1 as const,
            version: 1,
            id: oldFile.path,
            notePath: oldFile.path,
            elements: [{
                id: 's-ren',
                type: 'stroke' as const,
                timestamp: 1,
                zIndex: 1,
                blockId: 'space:box-ren',
                points: [0.1, 0.1, 0.5, 0, 0.2, 0.2, 0.5, 16],
                style: { color: '#ffaa00', width: 3, opacity: 1, pattern: 'solid' as const },
                bounds: { minX: 0.1, maxX: 0.2, minY: 0.1, maxY: 0.2 },
            }],
            boxes: { 'box-ren': { height: 410 } },
            createdAt: 1,
            updatedAt: 1,
        };

        queue.enqueue(doc, oldFile, oldFile.path);

        // Simulate vault rename while write is pending
        const mdContent = await vault.adapter.read('Original.md');
        await vault.adapter.remove('Original.md');
        await vault.adapter.write('Renamed.md', mdContent);
        (oldFile as any).path = 'Renamed.md';
        (oldFile as any).basename = 'Renamed';
        manager.rename('Original.md', 'Renamed.md', oldFile);
        await queue.onFileRenamed('Original.md', oldFile);

        const freshManager = new BoxRegistryManager();
        const freshQueue = new PersistenceQueue(app, 20);
        freshQueue.setBoxRegistries(freshManager);
        const freshLease = freshManager.acquire(oldFile);
        const reloaded = await freshQueue.loadDocumentForNote(oldFile);

        assert.equal(reloaded.elements.length, 1);
        assert.equal(reloaded.boxes?.['box-ren']?.bgTheme, 'pitch-black');
        assert.equal(reloaded.boxes?.['box-ren']?.height, 410);

        lease.release();
        freshLease.release();
    });

    it('3D.12: preserves legacy orphan space:* strokes without blocking save, while still detecting conflicts on real removed boxes', async () => {
        const orphanGlobal = JSON.stringify({
            notePath: 'OrphanNote.md',
            updatedAt: Date.now(),
            elements: [{
                id: 'legacy-orphan-1',
                type: 'stroke',
                timestamp: Date.now(),
                zIndex: 1,
                blockId: 'space:legacy',
                points: [0.1, 0.1, 0.5, 0, 0.2, 0.2, 0.5, 16],
                style: { color: '#333333', width: 2, opacity: 1, pattern: 'solid' },
                bounds: { minX: 0.1, maxX: 0.2, minY: 0.1, maxY: 0.2 },
            }],
        });
        const { vault } = createMockVault({
            'OrphanNote.md': '# Note without any space blocks\nJust text.',
            '.apolo/OrphanNote.global.json': orphanGlobal,
        });
        const app = { vault } as unknown as App;
        const file = { path: 'OrphanNote.md', basename: 'OrphanNote', extension: 'md', parent: { path: '' } } as unknown as TFile;

        const manager = new BoxRegistryManager();
        const queue = new PersistenceQueue(app, 20);
        queue.setBoxRegistries(manager);
        const lease = manager.acquire(file);

        const loaded = await queue.loadDocumentForNote(file);
        assert.equal(loaded.elements.length, 1);

        // Add new freehand stroke and flush — must NOT throw InkConflictError for the legacy orphan
        loaded.elements.push({
            id: 'freehand-new-1',
            type: 'stroke',
            timestamp: Date.now(),
            zIndex: 2,
            blockId: 'line:0',
            points: [0.3, 0.3, 0.5, 0, 0.4, 0.4, 0.5, 16],
            style: { color: '#1F4FD8', width: 3, opacity: 1, pattern: 'solid' },
            bounds: { minX: 0.3, maxX: 0.4, minY: 0.3, maxY: 0.4 },
        });
        queue.enqueue(loaded, file, file.path);
        await queue.flush(file.path);

        // Reload cold and verify both strokes survive
        const coldQueue = new PersistenceQueue(app, 20);
        const reloaded = await coldQueue.loadDocumentForNote(file);
        assert.equal(reloaded.elements.length, 2);
        assert.ok(reloaded.elements.some((e) => e.id === 'legacy-orphan-1'));
        assert.ok(reloaded.elements.some((e) => e.id === 'freehand-new-1'));

        // Conversely, a real box in document.boxes whose Markdown marker is missing MUST still trigger conflict error
        const errors: unknown[] = [];
        const conflictQueue = new PersistenceQueue(app, 20, (err) => errors.push(err));
        conflictQueue.setBoxRegistries(manager);
        const docWithRealRemovedBox = {
            ...reloaded,
            boxes: { 'real-box': { height: 280 } },
            elements: [{
                id: 'real-box-stroke',
                type: 'stroke' as const,
                timestamp: Date.now(),
                zIndex: 3,
                blockId: 'space:real-box',
                points: [0.1, 0.1, 0.5, 0, 0.2, 0.2, 0.5, 16],
                style: { color: '#ff0000', width: 2, opacity: 1, pattern: 'solid' as const },
                bounds: { minX: 0.1, maxX: 0.2, minY: 0.1, maxY: 0.2 },
            }],
        };
        conflictQueue.enqueue(docWithRealRemovedBox, file, file.path);
        await assert.rejects(() => conflictQueue.flush(file.path), /real-box/);
        assert.equal(errors.length, 1);
        assert.match(String((errors[0] as Error)?.message ?? errors[0]), /real-box/);

        lease.release();
    });

    it('3D.12: preserves BoxRegistry metadata for empty boxes present in Markdown even when document.boxes is empty and registry is disposed before flush', async () => {
        const { vault } = createMockVault({
            'EmptyBox.md': '<div class="apolo-space" data-apolo-space="box-empty" style="height:200px;"></div>',
        });
        const app = { vault } as unknown as App;
        const file = { path: 'EmptyBox.md', basename: 'EmptyBox', extension: 'md', parent: { path: '' } } as unknown as TFile;

        const manager = new BoxRegistryManager();
        const queue = new PersistenceQueue(app, 50);
        queue.setBoxRegistries(manager);

        const lease = manager.acquire(file);
        lease.registry.setHeight('box-empty', 360);
        lease.registry.setBgTheme('box-empty', 'pitch-black');
        lease.registry.setGridStyle('box-empty', 'ruled');

        const emptyDoc = {
            schemaVersion: 1 as const,
            version: 1,
            id: file.path,
            notePath: file.path,
            elements: [],
            boxes: {},
            createdAt: 1,
            updatedAt: 1,
        };
        queue.enqueue(emptyDoc, file, file.path);

        // Mutate & destroy registry before flush
        lease.registry.setBgTheme('box-empty', 'graphite');
        lease.release();

        await queue.flush(file.path);

        const freshManager = new BoxRegistryManager();
        const freshQueue = new PersistenceQueue(app, 20);
        freshQueue.setBoxRegistries(freshManager);
        const freshLease = freshManager.acquire(file);
        const reloaded = await freshQueue.loadDocumentForNote(file);

        assert.equal(reloaded.boxes?.['box-empty']?.height, 360);
        assert.equal(reloaded.boxes?.['box-empty']?.bgTheme, 'pitch-black');
        assert.equal(reloaded.boxes?.['box-empty']?.gridStyle, 'ruled');
        assert.equal(freshLease.registry.getHeight('box-empty'), 360);
        assert.equal(freshLease.registry.getBgTheme('box-empty'), 'pitch-black');

        freshLease.release();
    });
});
