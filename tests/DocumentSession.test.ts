import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasElement, PageDocument, StrokeElement } from '../src/core/types.ts';
import { DocumentSession, type DocumentSessionHost } from '../src/engine/document/DocumentSession.ts';
import type { LiveSyncSession } from '../src/sync/LiveSyncSession.ts';

function makeStroke(id: string, blockId = 'global', minX = 0.1, maxX = 0.3, minY = 0.1, maxY = 0.3): StrokeElement {
    return {
        id,
        type: 'stroke',
        timestamp: 1,
        zIndex: 1,
        blockId,
        points: [minX, minY, 0.5, 0, maxX, maxY, 0.5, 10],
        style: { color: '#000', width: 2, opacity: 1, pattern: 'solid' },
        bounds: { minX, maxX, minY, maxY },
    };
}

function makeDoc(): PageDocument {
    return {
        schemaVersion: 1,
        version: 1,
        id: 'n1',
        notePath: 'n1.md',
        elements: [makeStroke('s1', 'global'), makeStroke('s2', 'space:box1', 0.6, 0.8, 0.6, 0.8)],
        createdAt: 1,
        updatedAt: 1,
    };
}

function createDocHost(overrides: Partial<DocumentSessionHost> = {}) {
    const deletedCacheIds: string[] = [];
    let clearedCache = 0;
    let renderDirty = false;
    let paintCalls = 0;
    let schedulePaintCalls = 0;
    let persistCalls = 0;
    let incrementalCalls = 0;
    const appliedBoxHeights: Array<{ boxId: string; height: number }> = [];

    const host: DocumentSessionHost = {
        isDestroyed: () => false,
        isFocusMode: () => false,
        getFocusedBoxId: () => null,
        getZoom: () => 1,
        getTool: () => 'lasso',
        getEraserRadius: () => 20,
        getEraserMode: () => 'whole',
        isOnlyHighlighterEraser: () => false,
        isSuppressSelectionStyleSync: () => false,
        isHighlighter: () => false,
        getContentGeometry: () => ({ left: 0, width: 100 }),
        getBlockTop: () => 0,
        getElementAnchorGeometry: () => ({ originX: 0, scaleWidth: 100, originY: 0, boxHeight: 0, isBox: false }),
        getElementDocBounds: (el: CanvasElement) => ({
            minX: el.bounds.minX * 100,
            maxX: el.bounds.maxX * 100,
            minY: el.bounds.minY * 100,
            maxY: el.bounds.maxY * 100,
        }),
        anchorAt: () => ({ blockId: 'global', text: '' }),
        getConnectorAdapter: () => ({
            getGeometry: () => ({ x0: 0, y0: 0, x1: 10, y1: 10, regularize: false }),
            applyGeometry: () => {},
        }),
        deleteStrokeCache: (id) => { deletedCacheIds.push(id); },
        clearStrokeCache: () => { clearedCache++; },
        hideLassoMenu: () => {},
        emitSelection: () => {},
        markRenderDirty: (dirty) => { renderDirty = dirty; },
        isRenderDirty: () => renderDirty,
        schedulePaint: () => { schedulePaintCalls++; },
        paint: () => { paintCalls++; },
        paintRemoteElementIncremental: () => { incrementalCalls++; return true; },
        applyBoxHeight: (boxId, height) => { appliedBoxHeights.push({ boxId, height }); },
        getCurrentBoxHeight: () => 180,
        queueSpaceHeightUpdate: () => {},
        getBlockPositionCacheEntries: () => [],
        getBlockPositionTop: () => undefined,
        querySpaceBlocks: () => [],
        enqueuePersistence: () => { persistCalls++; },
        publishHistory: () => {},
        emitCanvasDirty: () => {},
        showToast: () => {},
        timeMetric: (_name, fn) => fn(),
        ...overrides,
    };

    return {
        host,
        getState: () => ({
            deletedCacheIds,
            clearedCache,
            renderDirty,
            paintCalls,
            schedulePaintCalls,
            persistCalls,
            incrementalCalls,
            appliedBoxHeights,
        }),
    };
}

describe('DocumentSession (Phase 3.5)', () => {
    it('filters surface elements by focusedBoxId without mutating the full document', () => {
        const doc = makeDoc();
        const session = new DocumentSession(doc);
        assert.equal(session.getSurfaceElements(null).length, 2);
        assert.deepEqual(session.getSurfaceElements('box1').map(e => e.id), ['s2']);
        assert.equal(session.document.elements.length, 2);

        session.replaceDocument({ ...doc, elements: [] });
        assert.equal(session.document.elements.length, 0);
        assert.equal(session.selection.length, 0);
    });

    it('eraseAtPoints removes hit strokes, evicts stroke cache, and clears selection', () => {
        const doc = makeDoc();
        const session = new DocumentSession(doc);
        session.selection = [doc.elements[0]];
        const { host, getState } = createDocHost();

        const modified = session.eraseAtPoints([{ x: 20, y: 20 }], host);
        assert.equal(modified, true);
        assert.deepEqual(session.document.elements.map(e => e.id), ['s2']);
        assert.deepEqual(getState().deletedCacheIds, ['s1']);
        assert.equal(session.selection.length, 0);
    });

    it('supports rect lasso, link/unlink, duplicate, reorder, translate, and delete selection', () => {
        const doc = makeDoc();
        const session = new DocumentSession(doc);
        const { host } = createDocHost();

        session.selectLasso([{ x: 5, y: 5 }, { x: 90, y: 90 }], 'rect', { x: 5, y: 5 }, host);
        assert.equal(session.selection.length, 2);

        session.linkSelection('TargetNote', host);
        assert.equal(session.selection[0].url, '[[TargetNote]]');
        session.unlinkSelection(host);
        assert.equal(session.selection[0].url, undefined);

        session.duplicateSelection(host);
        assert.equal(session.document.elements.length, 4);
        assert.equal(session.selection.length, 2);

        const firstCopyMinX = session.selection[0].bounds.minX;
        session.translateSelection(10, 0, true, host);
        assert.ok(session.selection[0].bounds.minX > firstCopyMinX);

        session.changeSelectionOrder(false, host);
        session.deleteSelection(host);
        assert.equal(session.document.elements.length, 2);
        assert.equal(session.selection.length, 0);
    });

    it('records history and performs undo/redo for both snapshot and add entries', () => {
        const doc = makeDoc();
        const session = new DocumentSession(doc);
        const { host, getState } = createDocHost();

        session.recordHistory(host);
        session.document.elements.pop();
        assert.equal(session.canUndo(), true);

        session.performUndo(host);
        assert.equal(session.document.elements.length, 2);
        assert.equal(session.canRedo(), true);

        session.performRedo(host);
        assert.equal(session.document.elements.length, 1);

        const s3 = makeStroke('s3');
        session.document.elements.push(s3);
        session.history.pushAdd(s3);
        session.performUndo(host);
        assert.equal(session.document.elements.length, 1);
        session.performRedo(host);
        assert.equal(session.document.elements.length, 2);
        assert.ok(getState().paintCalls >= 4);
    });

    it('persistSoon emits liveSync diff and respects shouldSuppressVaultWrites', () => {
        const doc = makeDoc();
        const session = new DocumentSession(doc);
        const { host, getState } = createDocHost();
        let diffEmitted = 0;
        let suppress = true;

        session.liveSync = {
            client: { connectionState: 'connected' },
            engine: { canLocalUndo: false, canLocalRedo: false },
            shouldSuppressVaultWrites: suppress,
            emitLocalElementsDiff: () => { diffEmitted++; },
        } as unknown as LiveSyncSession;
        session.liveSyncBeforeElements = [];

        session.persistSoon(host);
        assert.equal(diffEmitted, 1);
        assert.equal(getState().persistCalls, 0);

        Object.defineProperty(session.liveSync, 'shouldSuppressVaultWrites', { get: () => false });
        session.persistSoon(host);
        assert.equal(getState().persistCalls, 1);
    });

    it('applyRemoteSyncMutations routes new upserts to incremental paint and handles delete + box', () => {
        const doc = makeDoc();
        const session = new DocumentSession(doc);
        const { host, getState } = createDocHost();
        const s3 = makeStroke('s3');
        session.document.elements.push(s3);

        session.applyRemoteSyncMutations([
            { kind: 'upsert', element: s3, isNew: true },
        ], false, host);
        assert.equal(getState().incrementalCalls, 1);
        assert.equal(getState().schedulePaintCalls, 1);

        session.applyRemoteSyncMutations([
            { kind: 'delete', elementId: 's3' },
            { kind: 'box', boxId: 'box1', meta: { height: 320 } },
        ], true, host);
        assert.deepEqual(getState().appliedBoxHeights, [{ boxId: 'box1', height: 320 }]);
        assert.equal(getState().persistCalls, 1);
    });
});

describe('DocumentSession mutation boundaries', () => {
    it('broadcasts the final sample before the upsert and adds exactly one history entry', () => {
        const session = new DocumentSession();
        const events: string[] = [];
        session.liveSync = {
            client: { connectionState: 'connected' },
            engine: { canLocalUndo: true },
            emitLocalStrokeLive: (phase: string) => events.push(phase),
            emitLocalElementUpsert: (element: CanvasElement) => events.push(element.id),
        } as unknown as LiveSyncSession;
        const { host, getState } = createDocHost({
            publishHistory: (undo, redo) => events.push([undo, redo].join('/')),
        });
        session.addStroke(makeStroke('local'), true, host);
        assert.deepEqual(events, ['end', 'local', 'true/false']);
        assert.equal(getState().renderDirty, true);
        session.liveSync = null;
        session.performUndo(host);
        assert.equal(session.document.elements.length, 0);
        assert.equal(session.canUndo(), false);
    });

    it('preserves prior box metadata and suppresses unchanged and remote height echoes', () => {
        const session = new DocumentSession();
        const emitted: number[] = [];
        session.liveSync = {
            emitLocalBoxMeta: (_id: string, _next: unknown, prev: { height: number }) => emitted.push(prev.height),
        } as unknown as LiveSyncSession;
        session.registerBox('a', { height: 200, gridVisible: false });
        assert.equal(session.updateBoxHeight('a', 300, undefined, true), true);
        assert.equal(session.updateBoxHeight('a', 300, undefined, true), false);
        assert.equal(session.updateBoxHeight('a', 400, undefined, false), true);
        assert.deepEqual(emitted, [200]);
        assert.deepEqual(session.document.boxes?.a, { height: 400, gridVisible: false });
    });

    it('moves detached box ink and its bounds together when reanchoring to Markdown', () => {
        const session = new DocumentSession(makeDoc());
        const stroke = session.document.elements[1] as StrokeElement;
        session.reanchorElement(stroke, 9, 'title', 0.25);
        assert.equal(stroke.blockId, 'line:9');
        assert.equal(stroke.anchorText, 'title');
        assert.equal(stroke.points[1], 0.85);
        assert.equal(stroke.bounds.minY, 0.85);
        assert.equal(stroke.points[5], 1.05);
        assert.equal(stroke.bounds.maxY, 1.05);
    });
});

it('two leaves persist both edits and release their local state independently', async () => {
    const { createMockVault } = await import('./helpers/mockVault.ts');
    const { PersistenceQueue } = await import('../src/io/PersistenceQueue.ts');
    const { vault } = createMockVault({ 'n1.md': 'test' });
    const file = { path: 'n1.md', basename: 'n1', extension: 'md', parent: { path: '' } } as any;
    const q = new PersistenceQueue({ vault } as any, 5000);
    const a = new DocumentSession(await q.loadDocumentForNote(file));
    const b = new DocumentSession(await q.loadDocumentForNote(file), a);
    let refresh = 0;
    b.onSiblingChange = () => { refresh++; };
    assert.notEqual(a.index, b.index);
    assert.equal(a.history, b.history);
    for (const [session, id] of [[a, 'a'], [b, 'b']] as const) {
        session.document.elements.push(makeStroke(id));
        session.persistSoon(createDocHost({enqueuePersistence: () => q.enqueue(session.document, file, file.path)}).host);
    }
    assert.equal(refresh, 1);
    a.destroy();
    assert.equal(b.document.elements.length, 2);
    await q.flush();
    const disk = await new PersistenceQueue({ vault } as any).loadDocumentForNote(file);
    assert.deepEqual(disk.elements.map(e => e.id), ['a','b']);
    b.destroy();
});
