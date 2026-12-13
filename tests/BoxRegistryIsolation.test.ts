import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState, StateField } from '@codemirror/state';
import { BoxRegistry, BoxRegistryManager } from '../src/core/BoxRegistry.ts';
import {
    ApoloSpaceSyncController,
    apoloSpaceField,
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

        // Reload into a fresh manager and confirm each note hydrates ONLY its own registry
        const freshManager = new BoxRegistryManager();
        const freshQueue = new PersistenceQueue(app, 20);
        freshQueue.setBoxRegistries(freshManager);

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
        freshManager.clear();
        assert.equal(manager.activeDocumentCount, 0);
        assert.equal(freshManager.activeDocumentCount, 0);
    });
});
