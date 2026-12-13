import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FocusSession, type FocusSessionHost } from '../src/engine/focus/FocusSession.ts';
import { setupMockDom } from './helpers/mockDom.ts';

function createHostHarness(overrides: Partial<FocusSessionHost> = {}) {
    const dom = setupMockDom();
    const scroller = document.createElement('div');
    scroller.clientWidth = 1000;
    scroller.clientHeight = 700;
    scroller.scrollTop = 120;
    scroller.scrollLeft = 10;

    const uiRoot = document.createElement('div');
    const layer = document.createElement('div');
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 300;
    const dryCanvas = document.createElement('canvas');
    dryCanvas.width = 400;
    dryCanvas.height = 300;
    const source = document.createElement('div');
    source.getBoundingClientRect = () => ({ left: 0, top: 0, right: 600, bottom: 240, width: 600, height: 240, x: 0, y: 0, toJSON: () => ({}) });

    let boxMenuOpen = false;
    let estucheOpen = false;
    let paintCalls = 0;
    let flushCalls = 0;
    let penEnabled = true;
    const grownHeights: Array<{ boxId: string; height: number }> = [];

    const host: FocusSessionHost = {
        isReadonly: () => false,
        isDestroyed: () => false,
        hasActiveStroke: () => false,
        getNoteZoom: () => 1,
        getCurrentZoom: () => 1,
        getCurrentScroll: () => ({ left: scroller.scrollLeft, top: scroller.scrollTop }),
        surface: {
            scroller: scroller,
            uiRoot: uiRoot,
            layer: layer,
            canvas: canvas,
            freezeSources: [dryCanvas],
        },
        getLayerCopyBytes: () => 4 * dryCanvas.width * dryCanvas.height,
        getDocumentUpdatedAt: () => 1000,
        isDarkTheme: () => false,
        findSpaceElementById: (id) => (id === 'box-1' ? source : null),
        getInitialBoxHeight: () => 240,
        getStoredBoxHeight: () => 240,
        getBoxInkBottom: () => 100,
        getToolbarSlot: () => 'top',
        getPenEnabled: () => penEnabled,
        setSurfacePen: (v) => { penEnabled = v; },
        isBoxMenuOpen: () => boxMenuOpen,
        hideBoxMenu: () => { boxMenuOpen = false; },
        openBoxMenuFor: () => { boxMenuOpen = true; },
        isEstucheOpen: () => estucheOpen,
        closeEstuche: () => { estucheOpen = false; },
        shouldCommitActiveStrokeOnExit: () => false,
        commitActiveStroke: () => {},
        onCanvasContextMenu: () => {},
        cancelMotion: () => {},
        clearWheelCommitTimer: () => {},
        clearSurfaceInteraction: () => {},
        history: { markFocusBoundary() {}, clearFocusBoundary() {} },
        availability: { canUndo: () => false, canRedo: () => false },
        setToolbarFocusBounds: () => {},
        setToolbarHistory: () => {},
        recalculateToolbarLayout: () => {},
        setZoomPill: () => {},
        updateLassoMenuViewport: () => {},
        setZoomAnimRaf: () => {},
        markRenderDirty: () => {},
        schedulePaint: () => {},
        paint: () => { paintCalls++; },
        resize: () => {},
        rebuildIndex: () => {},
        clearBlockPositionCache: () => {},
        onBoxHeightGrown: (boxId, height) => { grownHeights.push({ boxId, height }); },
        flushPersistence: () => { flushCalls++; },
        ...overrides,
    };

    return {
        dom,
        host,
        scroller,
        uiRoot,
        layer,
        canvas,
        getState: () => ({
            boxMenuOpen,
            setBoxMenuOpen: (v: boolean) => { boxMenuOpen = v; },
            estucheOpen,
            setEstucheOpen: (v: boolean) => { estucheOpen = v; },
            paintCalls,
            resetPaintCalls: () => { paintCalls = 0; },
            flushCalls,
            penEnabled,
            grownHeights,
        }),
    };
}

describe('FocusSession (Phase 3.2)', () => {
    it('reuses frozen background only when revision, geometry, scroll, zoom, and theme match', () => {
        const session = new FocusSession();
        let removed = false;
        session.noteInkPreview = { remove: () => { removed = true; } } as unknown as HTMLElement;
        const base = {
            updatedAt: 1000,
            zoom: 1.5,
            scrollTop: 200,
            scrollLeft: 0,
            width: 1200,
            height: 800,
            dark: true,
        };
        session.backgroundState = { ...base };
        assert.equal(session.canReuseBackground({ ...base }), true);
        assert.equal(session.canReuseBackground({ ...base, updatedAt: 1001 }), false);
        assert.equal(session.canReuseBackground({ ...base, zoom: 2.0 }), false);
        assert.equal(session.canReuseBackground({ ...base, dark: false }), false);

        session.destroy();
        assert.equal(removed, true);
        assert.equal(session.noteInkPreview, null);
        assert.equal(session.isActive, false);
    });

    it('saves and restores per-box camera bookmark across close and reopen', () => {
        const { host, dom } = createHostHarness();
        try {
            const session = new FocusSession();
            session.open('box-1', host);
            assert.equal(session.isActive, true);
            session.camera = { zoom: 1.8, panX: -40, panY: -90 };
            session.applyCamera(host);
            const expectedZoom = session.camera.zoom;

            session.close(false, host);
            assert.equal(session.isActive, false);
            assert.ok(session.bookmarks.has('box-1'));

            session.open('box-1', host);
            assert.equal(session.isActive, true);
            assert.ok(Math.abs(session.camera.zoom - expectedZoom) < 1e-6);
            session.destroy();
        } finally {
            dom.teardown();
        }
    });

    it('handles Escape key priority (boxMenu -> estuche -> leaveFocus) and detaches listener', () => {
        const { host, dom, getState } = createHostHarness();
        try {
            const session = new FocusSession();
            session.open('box-1', host);
            const state = getState();
            state.setBoxMenuOpen(true);
            state.setEstucheOpen(true);

            const mkEsc = () => ({ key: 'Escape', preventDefault() {}, stopPropagation() {} }) as unknown as KeyboardEvent;
            session.handleEscKey(mkEsc(), host);
            assert.equal(getState().boxMenuOpen, false);
            assert.equal(getState().estucheOpen, true);
            assert.equal(session.isActive, true);

            session.handleEscKey(mkEsc(), host);
            assert.equal(getState().estucheOpen, false);
            assert.equal(session.isActive, true);

            session.handleEscKey(mkEsc(), host);
            assert.equal(session.isActive, false);
            session.destroy();
        } finally {
            dom.teardown();
        }
    });

    it('reserveSpace expands Focus height and shifts camera.panY proportionally', () => {
        const { host, dom } = createHostHarness();
        try {
            const session = new FocusSession();
            session.open('box-1', host);
            const startHeight = session.view!.height;
            const startPanY = session.camera.panY;

            session.reserveSpace(startHeight + 200, host);
            assert.ok(session.view!.height > startHeight);
            assert.notEqual(session.camera.panY, startPanY);
            session.destroy();
        } finally {
            dom.teardown();
        }
    });

    it('grows box height on close when ink exceeds initial bottom and skips background reuse', () => {
        let currentBottom = 100;
        const { host, dom, getState } = createHostHarness({
            getBoxInkBottom: () => currentBottom,
        });
        try {
            const session = new FocusSession();
            session.open('box-1', host);
            currentBottom = 420;
            getState().resetPaintCalls();

            session.close(false, host);
            const state = getState();
            assert.deepEqual(state.grownHeights, [{ boxId: 'box-1', height: 444 }]);
            assert.equal(state.paintCalls, 1);
            assert.equal(state.flushCalls, 1);
            session.destroy();
        } finally {
            dom.teardown();
        }
    });

    it('reuses frozen background on close without triggering full paint when unchanged', () => {
        const { host, dom, scroller, getState } = createHostHarness();
        try {
            const session = new FocusSession();
            session.open('box-1', host);
            session.noteInkPreview = session.freezeInk(scroller, host);
            session.backgroundState = {
                updatedAt: 1000,
                zoom: 1,
                scrollTop: 120,
                scrollLeft: 10,
                width: 1000,
                height: 700,
                dark: false,
            };
            getState().resetPaintCalls();

            session.close(false, host);
            assert.equal(getState().paintCalls, 0);
            assert.equal(session.totalMemoryBytes, 0);
            session.destroy();
        } finally {
            dom.teardown();
        }
    });
});
