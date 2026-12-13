import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { App, Editor, TFile } from 'obsidian';
import { EditorAdapter, type EditorAdapterHost } from '../src/engine/editor/EditorAdapter.ts';

function createEditorHost(overrides: Partial<EditorAdapterHost> = {}) {
    let focused = 0;
    const scroller = {
        clientWidth: 900,
        scrollHeight: 1200,
        getBoundingClientRect: () => ({ left: 10, top: 20, right: 910, bottom: 620, width: 900, height: 600 }),
        querySelector: () => null,
        querySelectorAll: () => [],
    } as unknown as HTMLElement;

    const editor = {
        lineCount: () => 20,
        getLine: () => 'sample line',
        focus: () => { focused++; },
        setCursor: () => {},
    } as unknown as Editor;

    const app = {
        metadataCache: {
            getFileCache: () => null,
        },
        vault: {},
    } as unknown as App;

    const file = { path: 'test.md' } as TFile;

    const host: EditorAdapterHost = {
        isDestroyed: () => false,
        isReadonly: () => false,
        isFocusMode: () => false,
        getFocusWidth: () => 640,
        isPenEnabled: () => false,
        hasActiveHandleDrag: () => false,
        shouldRejectTouch: () => false,
        isPalmRejected: () => false,
        isAnyMenuOpen: () => false,
        getScroller: () => scroller,
        getEditor: () => editor,
        getApp: () => app,
        getFile: () => file,
        getZoom: () => 1,
        getCurrentScroll: () => ({ left: 0, top: 0 }),
        getElements: () => [],
        reanchorElement: () => {},
        getElementDocBounds: () => ({ minX: 0, maxX: 0, minY: 0, maxY: 0 }),
        getDocumentContentBounds: () => ({ contentTop: 0 }),
        findSpaceElementById: () => null,
        getPendingText: () => undefined,
        clearPendingText: () => {},
        queueSave: () => {},
        rebuildIndex: () => {},
        persistSoon: () => {},
        markRenderDirty: () => {},
        schedulePaint: () => {},
        ...overrides,
    };

    return { host, scroller, getFocused: () => focused };
}

describe('EditorAdapter (Phase 3.6)', () => {
    it('queues and drains space mutations and cancels pending timers on destroy', async () => {
        const adapter = new EditorAdapter();
        adapter.blockPositionCache.set('space:b1', 120);
        let reanchored = false;
        let previewReanchored = false;
        let flushed = false;

        adapter.scheduleReanchor(30, () => { reanchored = true; });
        adapter.schedulePreviewReanchor(30, () => { previewReanchored = true; });
        adapter.queueSpaceMutation({ type: 'update', id: 'b1', height: 240 }, 30, () => { flushed = true; });
        assert.equal(adapter.pendingSpaceMutations.length, 1);

        adapter.destroy();
        await new Promise(r => setTimeout(r, 50));
        assert.equal(reanchored, false);
        assert.equal(previewReanchored, false);
        assert.equal(flushed, false);
        assert.equal(adapter.blockPositionCache.size, 0);
        assert.equal(adapter.pendingSpaceMutations.length, 0);
    });

    it('getContentGeometry returns focus width in Focus mode and fallback width otherwise', () => {
        const adapter = new EditorAdapter();
        const focus = createEditorHost({ isFocusMode: () => true, getFocusWidth: () => 720 });
        assert.deepEqual(adapter.getContentGeometry(focus.host), { left: 0, width: 720 });

        const editor = createEditorHost({ getZoom: () => 1.5 });
        assert.deepEqual(adapter.getContentGeometry(editor.host), { left: 0, width: 600 });
    });

    it('focusEditorAt respects drawing/menu/palm guards and focuses when allowed', () => {
        const adapter = new EditorAdapter();
        const guarded = createEditorHost({ isPenEnabled: () => true });
        adapter.focusEditorAt(100, 100, guarded.host);
        assert.equal(guarded.getFocused(), 0);

        const menuOpen = createEditorHost({ isAnyMenuOpen: () => true });
        adapter.focusEditorAt(100, 100, menuOpen.host);
        assert.equal(menuOpen.getFocused(), 0);

        const palm = createEditorHost({ isPalmRejected: () => true });
        adapter.focusEditorAt(100, 100, palm.host);
        assert.equal(palm.getFocused(), 0);

        const allowed = createEditorHost();
        adapter.focusEditorAt(100, 100, allowed.host);
        assert.equal(allowed.getFocused(), 1);
    });

    it('getFirstContentLine skips YAML frontmatter fences', () => {
        const adapter = new EditorAdapter();
        const { host } = createEditorHost();
        assert.equal(adapter.getFirstContentLine(host, ['---', 'title: Note', '---', 'Hello']), 3);
        assert.equal(adapter.getFirstContentLine(host, ['# Heading', 'Body']), 0);
    });

    it('getBlockTop returns 0 in Focus mode and caches space block top coordinates', () => {
        const adapter = new EditorAdapter();
        const focus = createEditorHost({ isFocusMode: () => true });
        assert.equal(adapter.getBlockTop('space:b1', undefined, focus.host), 0);

        const spaceEl = {
            getBoundingClientRect: () => ({ left: 10, top: 220, right: 610, bottom: 420, width: 600, height: 200 }),
        } as unknown as HTMLElement;
        const { host } = createEditorHost({
            findSpaceElementById: (id) => (id === 'b1' ? spaceEl : null),
        });
        assert.equal(adapter.getBlockTop('space:b1', undefined, host), 200);
        assert.equal(adapter.blockPositionCache.get('space:b1'), 200);
    });
});
