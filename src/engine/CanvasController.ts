import { TabletMetrics } from '../diagnostics/TabletMetrics.ts';
import type { Editor, TFile } from 'obsidian';
import type { EditorView } from '@codemirror/view';
import type { BoundingBox, CanvasElement, PageDocument, ShapeElement, StrokeElement } from '../core/types.ts';
import { cloneElements } from '../core/types.ts';
import { InputManager } from './input/InputManager.ts';
import { type ConnectorGeometryAdapter, getShapePlugin, shapeElementToGeometry } from './shapes/index.ts';
import { CameraController } from './camera/CameraController.ts';
import { FocusSession, type FocusSessionHost } from './focus/FocusSession.ts';
import { InputController, type InputControllerHost } from './input/InputController.ts';
import { InkRenderer, type InkRendererHost } from './render/InkRenderer.ts';
import { DocumentSession, type DocumentSessionHost } from './document/DocumentSession.ts';
import { EditorAdapter, type EditorAdapterHost } from './editor/EditorAdapter.ts';
import type { LiveSyncSession, LiveSyncSessionBridge } from '../sync/LiveSyncSession.ts';
import { PersistenceQueue } from '../io/PersistenceQueue.ts';
import { isConfirmedBarrelPress, isStylusBarrelButton } from './input/StylusCapabilities.ts';
import { isDarkTheme } from '../ui/theme.ts';
import { BoxRegistry } from '../core/BoxRegistry.ts';
import { type DocumentContentBounds, isScreenPointForbidden, type SpaceBlockRegion } from './anchoring/InkBoundary.ts';
import type { CanvasControllerOptions, Anchor } from './CanvasOptions.ts';
import { ToolController } from './tools/ToolController.ts';
import { CanvasUI } from './ui/CanvasUI.ts';
import { BoxController } from './boxes/BoxController.ts';
import { DrawingSession } from './input/DrawingSession.ts';
import { ShapeInteraction } from './shapes/ShapeInteraction.ts';
import { CanvasNavigation } from './camera/CanvasNavigation.ts';

export type { CanvasControllerOptions } from './CanvasOptions.ts';

/** Composes the per-view sessions and owns the Obsidian view lifecycle. */
export class CanvasController {
    private readonly docSession: DocumentSession;
    private readonly camera = new CameraController();
    private readonly focus = new FocusSession();
    private readonly gestureInput = new InputController();
    private readonly renderer = new InkRenderer();
    private readonly editorAdapter = new EditorAdapter();
    readonly boxRegistry: BoxRegistry;
    readonly tools: ToolController;
    readonly ui: CanvasUI;
    readonly boxes: BoxController;
    readonly drawing: DrawingSession;
    readonly shapes: ShapeInteraction;
    readonly navigation: CanvasNavigation;
    pageId: string;
    private readonly layer = document.createElement('div');
    private readonly canvas = document.createElement('canvas');
    private readonly dryCanvas = document.createElement('canvas');
    private readonly highlighterDryCanvas = document.createElement('canvas');
    private readonly context: CanvasRenderingContext2D;
    private readonly dryContext: CanvasRenderingContext2D;
    private readonly highlighterDryContext: CanvasRenderingContext2D;

    // Bind services once per view, outside the pointer and paint loops.
    private readonly hosts: {
        focus?: FocusSessionHost;
        doc?: DocumentSessionHost;
        editor?: EditorAdapterHost;
        input?: InputControllerHost;
        renderer?: InkRendererHost;
    } = {};

    // Engine Core Subsystems
    private readonly input: InputManager | null = null;
    private readonly visible: CanvasElement[] = [];

    // Scroller properties
    private readonly originalStyle: Pick<CSSStyleDeclaration, 'position' | 'overflow' | 'userSelect' | 'webkitUserSelect'>;
    private resizeObserver: ResizeObserver | null = null;
    private sizerObserver: ResizeObserver | null = null;

    private scrollHandler: ((event?: Event) => void) | null = null;
    private lastScrollTop = -1;
    private lastScrollLeft = -1;
    private pendingText?: EditorView['state']['doc'];
    private frame = 0;

    private readonly onAnimationFrame = (): void => {
        this.frame = 0;
        this.renderer.paint(this.getRendererHost());
    };
    private metrics?: TabletMetrics;
    private readonly hud = {
        enabled: false,
        element: null as HTMLElement | null,
        label: '',
        logs: [] as string[],
        lastUpdate: -Infinity,
    };

    /** Anchor-aware document geometry access for magnetic connectors. */
    private readonly connectorAdapter: ConnectorGeometryAdapter = {
        getGeometry: (element) => this.docSession.getShapeDocGeometry(element, this.getDocHost()),
        setGeometry: (element, geom) => {
            const anchor = this.getElementAnchorGeometry(element.blockId, element.anchorText);
            this.docSession.setShapeGeometry(element, geom, anchor);
            this.renderer.strokeCache.delete(element.id);
        },
    };

    public get isDrawing(): boolean {
        return this.drawing.isDrawing;
    }

    get isBoxFocused(): boolean { return !!this.focus.view; }

    private get zoom(): number { return this.focus.view?.projection.scale ?? this.camera.zoom; }

    private set zoom(value: number) { this.camera.zoom = value; }

    private get viewport(): HTMLElement { return this.focus.view?.viewport ?? this.scroller; }
    private destroyed = false;
    private readonly scroller: HTMLElement;
    private readonly editor: Editor | undefined;
    private file: TFile;
    private readonly persistence: PersistenceQueue;
    private readonly options: CanvasControllerOptions;

    constructor(
        scroller: HTMLElement,
        editor: Editor | undefined,
        documentModel: PageDocument,
        file: TFile,
        pageId: string,
        persistence: PersistenceQueue,
        options: CanvasControllerOptions,
        sibling?: CanvasController,
    ) {
        this.scroller = scroller;
        this.editor = editor;
        this.file = file;
        this.persistence = persistence;
        this.options = options;
        this.boxRegistry = options.boxRegistry ?? new BoxRegistry(options.defaultBoxBgTheme ?? 'default');
        this.docSession = new DocumentSession(documentModel, sibling?.docSession);
        this.docSession.onSiblingChange = () => {
            if (this.destroyed) return;
            const session = this.docSession;
            session.selection = session.selection.filter(el => session.document.elements.includes(el));
            session.rebuildIndex(this.getDocHost());
            this.renderer.strokeCache.clear();
            this.renderer.renderDirty = true;
            this.ui.toolbar?.setHistory(session.canUndo(), session.canRedo());
            this.schedulePaint();
        };
        // Resolve peers created later through getters. Constructors must not invoke ports.
        // All event handlers are bound once, before input or UI is enabled.
        const canvas = this;
        this.tools = new ToolController({
            docSession: this.docSession,
            getDocHost: this.getDocHost.bind(this),
            options: this.options,
            schedulePaint: this.schedulePaint.bind(this),
            updateLayerPointerEvents: this.updateLayerPointerEvents.bind(this),
            editor: this.editor,
            get ui() { return canvas.ui; },
            focus: this.focus,
            renderer: this.renderer,
            get drawing() { return canvas.drawing; },
        });
        this.ui = new CanvasUI({
            options: this.options,
            getDocHost: this.getDocHost.bind(this),
            schedulePaint: this.schedulePaint.bind(this),
            get file() { return canvas.file; },
            getEditorHost: this.getEditorHost.bind(this),
            canvas: this.canvas,
            shouldAcceptDrawingPointer: this.shouldAcceptDrawingPointer.bind(this),
            get currentScrollLeft() { return canvas.currentScrollLeft; },
            get zoom() { return canvas.zoom; },
            get currentScrollTop() { return canvas.currentScrollTop; },
            isPenBarrelEvent: this.isPenBarrelEvent.bind(this),
            tools: this.tools,
            docSession: this.docSession,
            focus: this.focus,
            get boxes() { return canvas.boxes; },
            get drawing() { return canvas.drawing; },
            get navigation() { return canvas.navigation; },
            editorAdapter: this.editorAdapter,
            get shapes() { return canvas.shapes; },
        });
        this.boxes = new BoxController({
            scroller: this.scroller,
            boxRegistry: this.boxRegistry,
            getEditorHost: this.getEditorHost.bind(this),
            getDocHost: this.getDocHost.bind(this),
            options: this.options,
            getElementAnchorGeometry: this.getElementAnchorGeometry.bind(this),
            getElementDocBounds: this.getElementDocBounds.bind(this),
            schedulePaint: this.schedulePaint.bind(this),
            getFocusHost: this.getFocusHost.bind(this),
            editor: this.editor,
            updateDebugHud: this.updateDebugHud.bind(this),
            get isDrawing() { return canvas.isDrawing; },
            cancelActiveStroke: this.cancelActiveStroke.bind(this),
            isPenBarrelEvent: this.isPenBarrelEvent.bind(this),
            isEventInUiControl: this.isEventInUiControl.bind(this),
            canvas: this.canvas,
            get zoom() { return canvas.zoom; },
            get currentScrollTop() { return canvas.currentScrollTop; },
            get file() { return canvas.file; },
            docSession: this.docSession,
            focus: this.focus,
            editorAdapter: this.editorAdapter,
            renderer: this.renderer,
            ui: this.ui,
            get drawing() { return canvas.drawing; },
            tools: this.tools,
        });
        this.drawing = new DrawingSession({
            isEventInUiControl: this.isEventInUiControl.bind(this),
            boxRegistry: this.boxRegistry,
            updateDebugHud: this.updateDebugHud.bind(this),
            isPenBarrelEvent: this.isPenBarrelEvent.bind(this),
            getDocHost: this.getDocHost.bind(this),
            get currentScrollLeft() { return canvas.currentScrollLeft; },
            get zoom() { return canvas.zoom; },
            get currentScrollTop() { return canvas.currentScrollTop; },
            schedulePaint: this.schedulePaint.bind(this),
            getDocumentContentBounds: this.getDocumentContentBounds.bind(this),
            anchorAt: this.anchorAt.bind(this),
            get metrics() { return canvas.metrics; },
            get surfaceElements() { return canvas.surfaceElements; },
            getElementDocBounds: this.getElementDocBounds.bind(this),
            options: this.options,
            get pageId() { return canvas.pageId; },
            getElementAnchorGeometry: this.getElementAnchorGeometry.bind(this),
            getOrCreateStrokeCache: this.getOrCreateStrokeCache.bind(this),
            get destroyed() { return canvas.destroyed; },
            tools: this.tools,
            ui: this.ui,
            focus: this.focus,
            get shapes() { return canvas.shapes; },
            docSession: this.docSession,
            get navigation() { return canvas.navigation; },
            boxes: this.boxes,
            renderer: this.renderer,
            gestureInput: this.gestureInput,
        });
        this.shapes = new ShapeInteraction({
            docSession: this.docSession,
            getDocHost: this.getDocHost.bind(this),
            get zoom() { return canvas.zoom; },
            getElementAnchorGeometry: this.getElementAnchorGeometry.bind(this),
            schedulePaint: this.schedulePaint.bind(this),
            options: this.options,
            get pageId() { return canvas.pageId; },
            drawing: this.drawing,
            renderer: this.renderer,
            tools: this.tools,
            ui: this.ui,
        });
        this.navigation = new CanvasNavigation({
            focus: this.focus,
            getSizerElement: this.getSizerElement.bind(this),
            scroller: this.scroller,
            layer: this.layer,
            getDocHost: this.getDocHost.bind(this),
            editor: this.editor,
            get frame() { return canvas.frame; },
            set frame(value) { canvas.frame = value; },
            getRendererHost: this.getRendererHost.bind(this),
            get currentScrollLeft() { return canvas.currentScrollLeft; },
            get currentScrollTop() { return canvas.currentScrollTop; },
            get zoom() { return canvas.zoom; },
            get metrics() { return canvas.metrics; },
            options: this.options,
            schedulePaint: this.schedulePaint.bind(this),
            get viewport() { return canvas.viewport; },
            getFocusHost: this.getFocusHost.bind(this),
            camera: this.camera,
            boxes: this.boxes,
            editorAdapter: this.editorAdapter,
            docSession: this.docSession,
            renderer: this.renderer,
            ui: this.ui,
            drawing: this.drawing,
            gestureInput: this.gestureInput,
        });
        this.boxes.restoreRegistry();
        this.pageId = pageId;
        this.tools.initialize(options);
        this.ui.toolbarSlot = options.toolbarSlot ?? 'tc';

        // Disable `desynchronized` in readonly Reading Mode (and on static dry layers) to prevent
        // Chromium/Electron DirectComposition swapchain holes over `.markdown-preview-sizer` in themes
        // with `overflow: hidden` + `border-radius` (e.g. Baseline `layout-viewfinder`).
        const useDesynchronizedWet = !this.options.readonly;

        const context = this.canvas.getContext('2d', { alpha: true, desynchronized: useDesynchronizedWet });
        if (!context) throw new Error('Canvas 2D is unavailable in this Obsidian WebView.');
        this.context = context;

        const dryContext = this.dryCanvas.getContext('2d', { alpha: true, desynchronized: false });
        if (!dryContext) throw new Error('Canvas 2D is unavailable in this Obsidian WebView.');
        this.dryContext = dryContext;

        const highlighterDryContext = this.highlighterDryCanvas.getContext('2d', { alpha: true, desynchronized: false });
        if (!highlighterDryContext) throw new Error('Canvas 2D is unavailable in this Obsidian WebView.');
        this.highlighterDryContext = highlighterDryContext;

        const { position, overflow, userSelect, webkitUserSelect } = scroller.style;
        this.originalStyle = { position, overflow, userSelect, webkitUserSelect };
        if (getComputedStyle(scroller).position === 'static') scroller.style.position = 'relative';

        this.layer.className = 'apolo-canvas-layer';
        this.updateLayerPointerEvents();

        this.canvas.className = 'apolo-canvas-surface apolo-canvas-wet';
        this.dryCanvas.className = 'apolo-canvas-surface apolo-canvas-dry';
        this.highlighterDryCanvas.className = 'apolo-canvas-surface apolo-canvas-highlighter apolo-canvas-dry';
        this.layer.append(this.highlighterDryCanvas, this.dryCanvas, this.canvas);
        scroller.appendChild(this.layer);

        // Mount decoupled UI components if not readonly
        if (!this.options.readonly) {
            this.ui.mount();

            this.hud.enabled = Boolean(options.showSpenDebugHud);

            this.scroller.addEventListener('pointerdown', this.boxes.onCanvasPointerDownHandleCheck, { capture: true, passive: false });
            this.scroller.addEventListener('touchstart', this.boxes.onCanvasTouchStartHandleCheck, { capture: true, passive: false });
            this.canvas.addEventListener('pointerdown', this.boxes.onCanvasPointerDownHandleCheck, { capture: true, passive: false });
            this.canvas.addEventListener('touchstart', this.boxes.onCanvasTouchStartHandleCheck, { capture: true, passive: false });
            this.scroller.addEventListener('pointermove', this.drawing.onPointerMove, { capture: true, passive: false });
            this.canvas.addEventListener('pointermove', this.drawing.onPointerMove, { capture: true, passive: false });
            this.scroller.addEventListener('pointerup', this.drawing.onPointerUp, { capture: true, passive: false });
            this.canvas.addEventListener('pointerup', this.drawing.onPointerUp, { capture: true, passive: false });
            this.scroller.addEventListener('pointercancel', this.drawing.onPointerCancel, { capture: true, passive: false });
            this.canvas.addEventListener('pointercancel', this.drawing.onPointerCancel, { capture: true, passive: false });
            this.scroller.addEventListener('pointerleave', this.drawing.onPointerLeave, { capture: true, passive: false });
            this.canvas.addEventListener('pointerleave', this.drawing.onPointerLeave, { capture: true, passive: false });
            this.canvas.addEventListener('lostpointercapture', this.drawing.onLostPointerCapture);
            this.scroller.addEventListener('contextmenu', this.boxes.onCanvasContextMenu, { capture: true, passive: false });
            this.canvas.addEventListener('contextmenu', this.boxes.onCanvasContextMenu, { capture: true, passive: false });
            this.scroller.addEventListener('selectstart', this.onScrollerSuppressTextSelection, { capture: true, passive: false });
            this.scroller.addEventListener('dragstart', this.onScrollerSuppressTextSelection, { capture: true, passive: false });
            this.scroller.addEventListener('auxclick', this.onScrollerSuppressTextSelection, { capture: true, passive: false });

            this.input = new InputManager(this.canvas, {
                palmRejectionCooldownMs: options.palmRejectionCooldownMs,
                enableMouseDrawing: options.enableMouseDrawing,
                shouldAcceptPointer: (event) => this.shouldAcceptDrawingPointer(event),
                onStrokeStart: (point, barrel, rawEvent) => this.drawing.begin(point, barrel, rawEvent),
                onStrokeMove: (points, barrel, rawEvent) => this.metrics
                    ? this.metrics.profile.time('penMove', () => this.drawing.move(points, barrel, rawEvent))
                    : this.drawing.move(points, barrel, rawEvent),
                onStrokeEnd: (point, barrel, rawEvent) => this.metrics
                    ? this.metrics.profile.time('penUp', () => this.drawing.end(point, barrel, rawEvent.timeStamp, rawEvent))
                    : this.drawing.end(point, barrel, rawEvent.timeStamp, rawEvent),
                onStrokeCancel: () => this.drawing.cancel(),
                onNonDrawingPointerDown: (event) => {
                    if (this.tools.penEnabled) return;
                    if (this.boxes.activeHandleDrag) return;
                    if (this.input?.shouldRejectTouch() || this.input?.isPalmRejected()) return;
                    if (this.input?.isPointerRejected(event.pointerId)) return;
                    if (isScreenPointForbidden(event.clientX, event.clientY)) return;
                    if (this.ui.isAnyMenuOpen()) return;
                    this.editorAdapter.focusEditorAt(event.clientX, event.clientY, this.getEditorHost());
                },
                onHover: (event) => this.ui.updateCursor(event),
                onPointerLeave: () => this.ui.resetCursor(),
                onPenHoverOrContact: () => this.cancelSingleFingerTouch(),
            });

            window.addEventListener('pointermove', this.boxes.onWindowPointerMoveHandleDrag, { passive: false });
            window.addEventListener('pointerup', this.boxes.onWindowPointerUpHandleDrag, { passive: false });
            window.addEventListener('pointercancel', this.boxes.onWindowPointerUpHandleDrag, { passive: false });
            window.addEventListener('pointerup', this.drawing.onPointerUp, { passive: false });
            window.addEventListener('pointercancel', this.drawing.onPointerCancel, { passive: false });

            this.canvas.addEventListener('pointerdown', this.onTouchDown, { passive: false });
            this.canvas.addEventListener('pointermove', this.onTouchMove, { passive: false });
            this.canvas.addEventListener('pointerup', this.onTouchEnd, { passive: false });
            this.canvas.addEventListener('pointercancel', this.onTouchEnd, { passive: false });
            this.canvas.addEventListener('dblclick', this.onCanvasDblClick);
            this.canvas.addEventListener('wheel', this.navigation.onWheel, { passive: false });
            this.scroller.addEventListener('wheel', this.navigation.onWheel, { capture: true, passive: false });
            window.addEventListener('pointerdown', this.ui.onDocumentPointerDown, { capture: true });
            window.addEventListener('touchstart', this.ui.onDocumentTouchStart, { capture: true });
            window.addEventListener('keydown', this.onDocumentKeyDown);
            window.addEventListener('keyup', this.onDocumentKeyUp);
        }

        this.scrollHandler = (event?: Event) => {
            if (this.focus.view) return;
            if (event && event.target && event.target !== this.scroller && event.target !== window && event.target !== document) {
                return;
            }
            const currentTop = this.currentScrollTop;
            const currentLeft = this.currentScrollLeft;
            if (currentTop === this.lastScrollTop && currentLeft === this.lastScrollLeft) return;

            this.metrics?.mark('pan');
            this.lastScrollTop = currentTop;
            this.lastScrollLeft = currentLeft;
            this.renderer.renderDirty = true;
            if (!this.camera.isLiveTransforming) this.renderer.positionLayer(this.layer, Boolean(this.focus.view), this.currentScrollLeft, this.currentScrollTop); // sync, no one-frame lag
            this.schedulePaint();
            this.ui.lassoMenu?.updateViewport(this.zoom, this.currentScrollLeft, this.currentScrollTop);
        };

        scroller.addEventListener('scroll', this.scrollHandler, { passive: true });
        window.addEventListener('scroll', this.scrollHandler, { capture: true, passive: true });

        this.resizeObserver = new ResizeObserver(() => {
            if (this.focus.view) return;
            this.renderer.strokeCache.clear();
            this.renderer.positionLayer(this.layer, Boolean(this.focus.view), this.currentScrollLeft, this.currentScrollTop);
            this.resize();
            if (this.options.readonly) {
                this.reanchorPreview();
            } else {
                this.scheduleReanchor();
            }
            this.renderer.renderDirty = true;
            this.schedulePaint();
            this.ui.toolbar?.setSlot(this.ui.toolbarSlot);
            if (this.ui.estuche?.isOpen()) {
                this.ui.estuche.position();
            }
            this.ui.lassoMenu?.updateViewport(this.zoom, this.currentScrollLeft, this.currentScrollTop);
        });
        this.resizeObserver.observe(scroller);

        this.sizerObserver = new ResizeObserver(() => {
            if (this.focus.view) return;
            this.boxes.syncBoxElements();
            if (this.zoom > 1.0) {
                this.navigation.applyContentZoom();
            }
            this.renderer.renderDirty = true;
            this.schedulePaint();
        });
        this.observeSizer();

        this.boxes.syncBoxElements();
        if (this.options.readonly) {
            this.syncPreviewSpacing();
        }

        this.docSession.rebuildIndex(this.getDocHost());
        this.renderer.positionLayer(this.layer, Boolean(this.focus.view), this.currentScrollLeft, this.currentScrollTop);
        this.resize();
        this.renderer.paint(this.getRendererHost());
        if (this.hud.enabled) this.ensureDebugHud();

        if (this.options.readonly) {
            window.setTimeout(() => this.reanchorPreview(), 60);
            window.setTimeout(() => this.reanchorPreview(), 200);
            window.setTimeout(() => this.reanchorPreview(), 500);
        }
    }

    private updateLayerPointerEvents(): void {
        const canDraw = !this.options.readonly && this.tools.penEnabled;
        this.layer.classList.toggle('is-readonly', !!this.options.readonly);
        this.layer.classList.toggle('is-pen-disabled', !canDraw);
        this.layer.style.pointerEvents = canDraw ? 'auto' : 'none';
        this.canvas.style.pointerEvents = canDraw ? 'auto' : 'none';
        this.scroller.classList.toggle('apolo-scroller-pen-active', canDraw);
        this.scroller.style.userSelect = canDraw ? 'none' : this.originalStyle.userSelect;
        (this.scroller.style as unknown as Record<string, string>).webkitUserSelect = canDraw ? 'none' : this.originalStyle.userSelect;
    }

    public setPalmRejectionCooldown(ms: number): void {
        this.options.palmRejectionCooldownMs = ms;
        this.input?.setPalmRejectionCooldown(ms);
    }

    private isPenBarrelEvent(e: PointerEvent | MouseEvent): boolean {
        return isConfirmedBarrelPress(e as PointerEvent) || isStylusBarrelButton(e);
    }

    private isEventInUiControl(event: Event): boolean {
        const target = event.target as { tagName?: string; closest?: (sel: string) => unknown } | null;
        if (!target) return false;
        if (typeof Node !== 'undefined' && target instanceof Node && this.ui.uiRoot?.contains(target)) {
            return true;
        }
        if (typeof target.closest === 'function' && target.closest('.apolo-ui')) {
            return true;
        }
        const tag = target.tagName?.toUpperCase();
        return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    }

    private readonly onScrollerSuppressTextSelection = (event: Event): void => {
        if (!this.tools.penEnabled || this.options.readonly) return;
        if (this.isEventInUiControl(event)) return;
        event.preventDefault();
        event.stopPropagation();
    };

    public cancelActiveStroke(): void {
        this.input?.cancelActiveDrawing();
        this.drawing.cancel();
    }

    public setSpenDebugHud(enabled: boolean): void {
        if (this.metrics) this.persistence.clearProfile?.(this.metrics.profile);
        this.metrics?.stop();
        this.metrics = undefined;
        this.hosts.focus = undefined;
        this.hud.logs.length = 0;
        this.hud.lastUpdate = -Infinity;
        this.hud.enabled = enabled;
        this.hud.element?.remove();
        this.hud.element = null;
        if (enabled) this.ensureDebugHud();
    }

    public toggleSpenDebugHud(): boolean {
        this.setSpenDebugHud(!this.hud.enabled);
        return this.hud.enabled;
    }

    private ensureDebugHud(): void {
        if (this.hud.element) return;
        this.metrics = new TabletMetrics(() => this.refreshMetrics());
        this.persistence.setProfile?.(this.file.path, this.metrics.profile);
        const hud = document.createElement('div');
        hud.className = 'apolo-spen-debug-hud';
        hud.style.cssText = 'position:absolute;bottom:12px;left:12px;z-index:1000;pointer-events:none;font:11px/1.3 monospace;white-space:pre;background:rgba(0,0,0,0.75);color:#00ff66;padding:6px 10px;border-radius:6px;border:1px solid rgba(0,255,102,0.4)';
        hud.textContent = 'S-Pen HUD Activo — Esperando eventos...';
        this.ui.uiRoot.appendChild(hud);
        this.hud.element = hud;
        hud.style.maxWidth = 'calc(100% - 24px)';
        hud.style.overflow = 'hidden';
        this.refreshMetrics();
    }

    diagnosticReport(includeProfile = true) {
        if (!this.metrics) return;
        const bytes = (canvas: HTMLCanvasElement | null) => canvas ? canvas.width * canvas.height * 4 : 0;
        let cache = 0;
        for (const bitmap of this.renderer.strokeCache.values()) cache += bytes(bitmap);
        const breakdownBytes = {
            layers: bytes(this.canvas) + bytes(this.dryCanvas) + bytes(this.highlighterDryCanvas),
            live: bytes(this.drawing.liveBakeState.liveBakeCanvas),
            cache, transitions: this.focus.totalMemoryBytes,
        };
        let visibleStrokes = 0;
        // paintInner includes a 200px prefetch margin. Report only the screen rectangle.
        const { clientWidth, clientHeight } = this.viewport;
        const left = this.currentScrollLeft, top = this.currentScrollTop;
        const onscreen = this.docSession.index.query({
            minX: left / this.zoom, minY: top / this.zoom,
            maxX: (left + clientWidth) / this.zoom, maxY: (top + clientHeight) / this.zoom,
        }, []);
        for (const stroke of onscreen) if (stroke.type === 'stroke') visibleStrokes++;
        return this.metrics.snapshot({
            visibleStrokes, breakdownBytes, bitmapBytes: this.metrics.profile.memory(breakdownBytes), pendingNotes: this.persistence.pendingCount ?? 0,
            zoomPercent: Math.round(100 * (this.focus.view ? this.focus.camera.zoom : this.zoom)),
            focus: !!this.focus.view,
        }, includeProfile);
    }

    refreshMetrics(): void {
        const data = this.diagnosticReport(false);
        if (!data || !this.hud.element) return;
        const f = data.frames[data.activity];
        this.hud.label = [
            data.activity + ' · ' + (f.fps ?? '—') + ' FPS · p95 ' + (f.p95Ms ?? '—') + ' ms',
            'Lápiz p95 ' + (data.eventToPaint.p95Ms ?? '—') + ' ms · ' + data.visibleStrokes + ' trazos',
            (data.bitmapBytes / 1048576).toFixed(1) + ' MiB · ' + data.rejectedTouches + ' rechazos · ' + data.pendingNotes + ' pendientes',
        ].join('\n');
        this.hud.element.textContent = [this.hud.label, ...this.hud.logs].join('\n');
    }

    private updateDebugHud(e: PointerEvent | MouseEvent, context?: string): void {
        if (!this.hud.enabled) return;
        this.ensureDebugHud();
        if (!this.hud.element) return;
        const now = performance.now();
        if (e.type === 'pointermove' && !context && now - this.hud.lastUpdate < 150) return;
        this.hud.lastUpdate = now;
        const pEvent = e as PointerEvent;
        const press = typeof pEvent.pressure === 'number' ? pEvent.pressure.toFixed(2) : '0.00';
        const line = `[${e.type}${context ? ` (${context})` : ''}] ptr=${pEvent.pointerType ?? 'mouse'} btn=${e.button ?? -1} btns=${e.buttons ?? 0} p=${press} tipDown=${this.drawing.isPenTipDown} barrel=${this.drawing.penBarrelPressed}`;
        this.hud.logs.push(line);
        if (this.hud.logs.length > 4) this.hud.logs.shift();
        this.hud.element.textContent = [this.hud.label, ...this.hud.logs].join('\n');
    }

    private getSizerElement(): HTMLElement | null {
        return this.scroller.querySelector<HTMLElement>('.cm-sizer')
            ?? this.scroller.querySelector<HTMLElement>('.markdown-preview-sizer');
    }

    private observeSizer(): void {
        const sizer = this.getSizerElement();
        if (sizer && this.sizerObserver) {
            this.sizerObserver.disconnect();
            this.sizerObserver.observe(sizer);
        }
    }

    private getFocusHost(): FocusSessionHost {
        const metrics = this.metrics;
        return this.hosts.focus ??= {
            isReadonly: () => Boolean(this.options.readonly),
            isDestroyed: () => this.destroyed,
            hasActiveStroke: () => Boolean(this.drawing.activeStart),
            getNoteZoom: () => this.camera.zoom,
            getCurrentZoom: () => this.zoom,
            getCurrentScroll: () => ({ left: this.currentScrollLeft, top: this.currentScrollTop }),
            surface: {
                scroller: this.scroller,
                uiRoot: this.ui.uiRoot,
                layer: this.layer,
                canvas: this.canvas,
                freezeSources: [this.highlighterDryCanvas, this.dryCanvas],
            },
            getLayerCopyBytes: () => 4 * (
                this.dryCanvas.width * this.dryCanvas.height
                + this.highlighterDryCanvas.width * this.highlighterDryCanvas.height
            ),
            getDocumentUpdatedAt: () => this.docSession.document.updatedAt ?? 0,
            isDarkTheme: () => typeof globalThis.document !== 'undefined' ? isDarkTheme() : false,
            findSpaceElementById: (boxId) => this.boxes.findSpaceElementById(boxId),
            getInitialBoxHeight: (boxId, source) => this.boxRegistry.getHeight(boxId) ?? source.offsetHeight,
            getStoredBoxHeight: (boxId) => this.boxRegistry.getHeight(boxId) ?? this.docSession.document.boxes?.[boxId]?.height ?? 120,
            getBoxInkBottom: (boxId) => this.boxes.getBoxInkBottom(boxId),
            getToolbarSlot: () => this.ui.toolbar?.getSlot() ?? this.ui.toolbarSlot,
            getPenEnabled: () => this.tools.penEnabled,
            setSurfacePen: (value) => this.setSurfacePen(value),
            isBoxMenuOpen: () => Boolean(this.ui.boxMenu?.isOpen()),
            hideBoxMenu: () => this.ui.boxMenu?.hide(),
            openBoxMenuFor: (boxId, anchor) => this.boxes.openBoxMenuFor(boxId, anchor),
            isEstucheOpen: () => Boolean(this.ui.estuche?.isOpen()),
            closeEstuche: () => this.ui.estuche?.close(),
            shouldCommitActiveStrokeOnExit: () => this.tools.tool !== 'shape' || this.drawing.barrelActive || this.drawing.movingSelection,
            commitActiveStroke: () => this.drawing.commitActiveStroke(),
            onCanvasContextMenu: this.boxes.onCanvasContextMenu,
            cancelMotion: () => this.navigation.cancelMotion(),
            clearWheelCommitTimer: () => this.camera.clearWheelCommitTimer(),
            clearSurfaceInteraction: () => this.clearSurfaceInteraction(),
            history: this.docSession.history,
            availability: this.docSession,
            setToolbarFocusBounds: (bounds) => this.ui.toolbar?.setFocusBounds(bounds),
            setToolbarHistory: (canUndo, canRedo) => this.ui.toolbar?.setHistory(canUndo, canRedo),
            recalculateToolbarLayout: () => this.ui.toolbar?.recalculateLayout(),
            setZoomPill: (zoom) => this.ui.zoomPill?.setZoom(zoom),
            updateLassoMenuViewport: (zoom, scrollLeft, scrollTop) => this.ui.lassoMenu?.updateViewport(zoom, scrollLeft, scrollTop),
            setZoomAnimRaf: (raf) => { this.camera.activeZoomAnimRaf = raf; },
            markRenderDirty: (dirty) => { this.renderer.renderDirty = dirty; },
            schedulePaint: () => this.schedulePaint(),
            paint: () => this.renderer.paint(this.getRendererHost()),
            resize: () => this.resize(),
            rebuildIndex: () => this.docSession.rebuildIndex(this.getDocHost()),
            clearBlockPositionCache: () => this.editorAdapter.blockPositionCache.clear(),
            onBoxHeightGrown: (boxId, neededHeight) => {
                this.boxes.applyBoxHeight(boxId, neededHeight);
                this.boxes.queueSpaceMutation({ type: 'update', id: boxId, height: neededHeight });
                this.docSession.persistSoon(this.getDocHost());
            },
            flushPersistence: () => {
                void this.persistence.flush(this.file.path).catch(() => this.ui.toast?.show('No se pudo guardar la tinta'));
            },
            metrics: metrics ? {
                time: (name, fn) => metrics.profile.time(name, fn),
                finish: (name, start) => metrics.profile.finish(name, start),
                mark: (event) => metrics.mark(event),
                onFocusEntry: () => { metrics.focusEntries++; },
            } : undefined,
        };
    }

    private readonly onCanvasDblClick = (event: MouseEvent): void => {
        if (this.tools.penEnabled) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        this.editorAdapter.focusEditorAt(event.clientX, event.clientY, this.getEditorHost());
    };

    private getEditorHost(): EditorAdapterHost {
        return this.hosts.editor ??= {
            isDestroyed: () => this.destroyed,
            isReadonly: () => Boolean(this.options.readonly),
            isFocusMode: () => Boolean(this.focus.view),
            getFocusWidth: () => this.focus.view?.width ?? 1,
            isPenEnabled: () => this.tools.penEnabled,
            hasActiveHandleDrag: () => Boolean(this.boxes.activeHandleDrag),
            shouldRejectTouch: () => Boolean(this.input?.shouldRejectTouch()),
            isPalmRejected: () => Boolean(this.input?.isPalmRejected()),
            isAnyMenuOpen: () => this.ui.isAnyMenuOpen(),
            getScroller: () => this.scroller,
            getEditor: () => this.editor ?? null,
            getApp: () => this.options.app,
            getFile: () => this.file,
            getZoom: () => this.zoom,
            getCurrentScroll: () => ({ left: this.currentScrollLeft, top: this.currentScrollTop }),
            getElements: () => this.docSession.document.elements,
            reanchorElement: this.docSession.reanchorElement.bind(this.docSession),
            getElementDocBounds: (element) => this.getElementDocBounds(element),
            getDocumentContentBounds: () => this.getDocumentContentBounds(),
            findSpaceElementById: (spaceId) => this.boxes.findSpaceElementById(spaceId),
            getPendingText: () => this.pendingText,
            clearPendingText: () => { this.pendingText = undefined; },
            queueSave: (file) => this.queueSave(file),
            rebuildIndex: () => this.docSession.rebuildIndex(this.getDocHost()),
            persistSoon: () => this.docSession.persistSoon(this.getDocHost()),
            markRenderDirty: (dirty) => { this.renderer.renderDirty = dirty; },
            schedulePaint: () => this.schedulePaint(),
        };
    }

    getDocument(): PageDocument {
        return this.docSession.document;
    }

    /** Replaces the in-memory document in-place (e.g. after Syncthing updates) without tearing down the UI. */
    reloadDocument(nextDoc: PageDocument): void {
        if (this.destroyed) return;
        if (this.focus.view) this.focus.close(false, this.getFocusHost());
        this.pendingText = undefined;
        this.focus.clearBookmarks();
        this.clearSurfaceInteraction();
        // Undo snapshots belong to the version that was just replaced.
        this.docSession.replaceDocument(nextDoc);
        this.boxes.restoreRegistry();
        this.ui.toolbar?.setHistory(false, false);
        this.editorAdapter.blockPositionCache.clear();

        this.renderer.strokeCache.clear();
        this.boxes.syncBoxElements();
        if (this.options.readonly) {
            this.syncPreviewSpacing();
        }
        this.docSession.rebuildIndex(this.getDocHost());
        this.renderer.positionLayer(this.layer, Boolean(this.focus.view), this.currentScrollLeft, this.currentScrollTop);
        this.resize();
        this.renderer.renderDirty = true;
        this.renderer.paint(this.getRendererHost());
    }

    requestPaint(): void {
        this.renderer.positionLayer(this.layer, Boolean(this.focus.view), this.currentScrollLeft, this.currentScrollTop);
        this.renderer.renderDirty = true;
        this.renderer.paint(this.getRendererHost());
    }

    undo(): void { if (!this.options.readonly) this.docSession.performUndo(this.getDocHost()); }

    redo(): void { if (!this.options.readonly) this.docSession.performRedo(this.getDocHost()); }

    onEditorChange(): void {
        // CodeMirror may reuse this editor for another note before the debounce fires.
        this.pendingText = ((this.editor as any)?.cm as EditorView | undefined)?.state?.doc;
        this.editorAdapter.blockPositionCache.clear();
        if (!this.options.readonly) this.scheduleReanchor();
    }

    cancelSingleFingerTouch(): void {
        this.gestureInput.cancelSingleFingerTouch({
            isFocusMode: () => Boolean(this.focus.view),
            resetCameraGesture: () => this.camera.resetGesture(),
        });
    }

    onFileRenamed(newFile: TFile, oldPath: string): void {
        if (this.file.path === oldPath || this.docSession.document.notePath === oldPath) {
            this.file = newFile;
            if (this.metrics) this.persistence.setProfile?.(newFile.path, this.metrics.profile);
            this.pageId = newFile.path;
            this.docSession.rename(newFile.path);
            this.docSession.persistSoon(this.getDocHost());
        }
    }

    prepareForSave(): void {
        this.drawing.commitActiveStroke();
        if (this.pendingText && !this.focus.view) {
            this.editorAdapter.reanchor(this.getEditorHost());
        }
    }

    async flush(): Promise<void> {
        this.prepareForSave();
        this.docSession.updateDocumentLayoutHint(this.getDocHost());
        this.docSession.updateBoxesMetadata(this.getDocHost());
        await this.boxes.flushSpaceMutations();
        await this.persistence.flush(this.file.path);
    }

    private getDocHost(): DocumentSessionHost {
        return this.hosts.doc ??= {
            isDestroyed: () => this.destroyed,
            isFocusMode: () => Boolean(this.focus.view),
            getFocusedBoxId: () => this.focus.boxId,
            getZoom: () => this.zoom,
            getTool: () => this.tools.tool,
            getEraserRadius: () => this.tools.eraserRadius,
            getEraserMode: () => this.tools.eraserMode,
            isOnlyHighlighterEraser: () => Boolean(this.tools.toolState.eraser.onlyHighlighter),
            isSuppressSelectionStyleSync: () => this.tools.suppressSelectionStyleSync,
            isHighlighter: (el) => this.renderer.isHighlighter(el),
            getContentGeometry: () => this.editorAdapter.getContentGeometry(this.getEditorHost()),
            getBlockTop: (blockId, anchorText) => this.editorAdapter.getBlockTop(blockId, anchorText, this.getEditorHost()),
            getElementAnchorGeometry: (blockId, anchorText) => this.getElementAnchorGeometry(blockId, anchorText),
            getElementDocBounds: (element) => this.getElementDocBounds(element),
            anchorAt: (docX, docY) => this.anchorAt(docX, docY),
            getConnectorAdapter: () => this.connectorAdapter,
            deleteStrokeCache: (id) => this.renderer.strokeCache.delete(id),
            clearStrokeCache: () => this.renderer.strokeCache.clear(),
            hideLassoMenu: () => this.ui.lassoMenu?.hide(),
            emitSelection: () => this.ui.emitSelection(),
            markRenderDirty: (dirty) => { this.renderer.renderDirty = dirty; },
            isRenderDirty: () => this.renderer.renderDirty,
            schedulePaint: () => this.schedulePaint(),
            paint: () => this.renderer.paint(this.getRendererHost()),
            paintRemoteElementIncremental: (el) => this.renderer.paintRemoteElementIncremental(el, this.getRendererHost()),
            applyBoxHeight: (boxId, height, emitLive = true) => this.boxes.applyBoxHeight(boxId, height, emitLive),
            getCurrentBoxHeight: (boxId) => this.boxRegistry.getHeight(boxId),
            queueSpaceHeightUpdate: (boxId, height) => this.boxes.queueSpaceMutation({ type: 'update', id: boxId, height }),
            getBlockPositionCacheEntries: () => this.editorAdapter.blockPositionCache.entries(),
            getBlockPositionTop: (key) => this.editorAdapter.blockPositionCache.get(key),
            querySpaceBlocks: () => Array.from(
                this.scroller.querySelectorAll<HTMLElement>('.apolo-space-block, [data-apolo-space], [data-apolo-space-id]'),
            ),
            enqueuePersistence: () => this.persistence.enqueue(this.docSession.document, this.file, this.pageId),
            publishHistory: (undo, redo) => {
                if (this.destroyed) return;
                this.ui.toolbar?.setHistory(undo, redo);
                this.options.eventBus?.emit('history:changed', undo, redo);
            },
            emitCanvasDirty: () => this.options.eventBus?.emit('canvas:dirty', this.pageId),
            showToast: (msg) => this.ui.toast?.show(msg),
            timeMetric: (name, fn) => this.metrics ? this.metrics.profile.time(name, fn) : fn(),
        };
    }

    attachLiveSync(session: LiveSyncSession | null): void {
        this.docSession.attachLiveSync(session, this.getDocHost());
    }

    createLiveSyncBridge(onRoleChanged?: (isWriter: boolean) => void): LiveSyncSessionBridge {
        return this.docSession.createLiveSyncBridge(this.getDocHost(), onRoleChanged);
    }

    destroy(): void {
        if (this.destroyed) return;
        if (this.focus.boxId) this.focus.close(false, this.getFocusHost());
        this.focus.destroy();
        if (this.metrics) this.persistence.clearProfile?.(this.metrics.profile);
        this.metrics?.stop();
        this.metrics = undefined;
        this.destroyed = true;

        this.drawing.clearPenDwell();
        this.gestureInput.destroy();
        this.docSession.destroy();
        this.options.releaseBoxRegistry?.();
        this.input?.destroy();
        if (this.scrollHandler) {
            this.scroller.removeEventListener('scroll', this.scrollHandler);
            window.removeEventListener('scroll', this.scrollHandler, { capture: true });
        }
        if (this.editorAdapter.pendingSpaceMutations.length > 0) {
            void this.boxes.flushSpaceMutations();
        }
        this.editorAdapter.destroy();
        this.resizeObserver?.disconnect();
        this.sizerObserver?.disconnect();

        this.scroller.removeEventListener('pointerdown', this.boxes.onCanvasPointerDownHandleCheck, { capture: true });
        this.scroller.removeEventListener('touchstart', this.boxes.onCanvasTouchStartHandleCheck, { capture: true });
        this.canvas.removeEventListener('pointerdown', this.boxes.onCanvasPointerDownHandleCheck, { capture: true });
        this.canvas.removeEventListener('touchstart', this.boxes.onCanvasTouchStartHandleCheck, { capture: true });
        this.scroller.removeEventListener('pointermove', this.drawing.onPointerMove, { capture: true });
        this.canvas.removeEventListener('pointermove', this.drawing.onPointerMove, { capture: true });
        this.scroller.removeEventListener('pointerup', this.drawing.onPointerUp, { capture: true });
        this.canvas.removeEventListener('pointerup', this.drawing.onPointerUp, { capture: true });
        this.scroller.removeEventListener('pointercancel', this.drawing.onPointerCancel, { capture: true });
        this.canvas.removeEventListener('pointercancel', this.drawing.onPointerCancel, { capture: true });
        this.scroller.removeEventListener('pointerleave', this.drawing.onPointerLeave, { capture: true });
        this.canvas.removeEventListener('pointerleave', this.drawing.onPointerLeave, { capture: true });
        this.canvas.removeEventListener('lostpointercapture', this.drawing.onLostPointerCapture);
        this.scroller.removeEventListener('contextmenu', this.boxes.onCanvasContextMenu, { capture: true });
        this.canvas.removeEventListener('contextmenu', this.boxes.onCanvasContextMenu, { capture: true });
        this.scroller.removeEventListener('selectstart', this.onScrollerSuppressTextSelection, { capture: true });
        this.scroller.removeEventListener('dragstart', this.onScrollerSuppressTextSelection, { capture: true });
        this.scroller.removeEventListener('auxclick', this.onScrollerSuppressTextSelection, { capture: true });
        window.removeEventListener('pointermove', this.boxes.onWindowPointerMoveHandleDrag);
        window.removeEventListener('pointerup', this.boxes.onWindowPointerUpHandleDrag);
        window.removeEventListener('pointercancel', this.boxes.onWindowPointerUpHandleDrag);
        window.removeEventListener('pointerup', this.drawing.onPointerUp);
        window.removeEventListener('pointercancel', this.drawing.onPointerCancel);
        this.canvas.removeEventListener('pointerdown', this.onTouchDown);
        this.canvas.removeEventListener('pointermove', this.onTouchMove);
        this.canvas.removeEventListener('pointerup', this.onTouchEnd);
        this.canvas.removeEventListener('pointercancel', this.onTouchEnd);
        this.canvas.removeEventListener('dblclick', this.onCanvasDblClick);
        this.canvas.removeEventListener('wheel', this.navigation.onWheel);
        this.scroller.removeEventListener('wheel', this.navigation.onWheel, { capture: true });
        window.removeEventListener('pointerdown', this.ui.onDocumentPointerDown, { capture: true });
        window.removeEventListener('touchstart', this.ui.onDocumentTouchStart, { capture: true });
        window.removeEventListener('keydown', this.onDocumentKeyDown);
        window.removeEventListener('keyup', this.onDocumentKeyUp);

        if (this.frame) cancelAnimationFrame(this.frame);
        this.camera.destroy(this.layer);

        this.ui.destroy();
        if (this.hud.element) {
            this.hud.element.remove();
            this.hud.element = null;
        }

        this.layer.remove();
        const sizer = this.getSizerElement();
        if (sizer) {
            sizer.style.transform = '';
            sizer.style.transformOrigin = '';
            sizer.style.marginBottom = '';
            sizer.style.marginRight = '';
        }
        Object.assign(this.scroller.style, this.originalStyle);
        this.scroller.classList.remove('apolo-scroller-pen-active');
    }

    private readonly onDocumentKeyDown = (event: KeyboardEvent): void => {
        if (event.key === 'Shift') {
            this.drawing.isShiftDown = true;
            if (this.tools.tool === 'shape' && this.drawing.activeStart) {
                this.schedulePaint();
            }
        }
        if (event.key === 'Control' || event.key === 'Meta') {
            this.drawing.isCtrlDown = true;
        }
        if (event.key === 'Escape') {
            this.ui.estuche?.close();
            this.ui.boxMenu?.hide();
            this.ui.lassoMenu?.hide();
        }
    };

    private readonly onDocumentKeyUp = (event: KeyboardEvent): void => {
        if (event.key === 'Shift') {
            this.drawing.isShiftDown = false;
            if (this.tools.tool === 'shape' && this.drawing.activeStart) {
                this.schedulePaint();
            }
        }
        if (event.key === 'Control' || event.key === 'Meta') {
            this.drawing.isCtrlDown = false;
        }
    };

    private getDocumentContentBounds(): DocumentContentBounds {
        if (this.focus.view) {
            const { width, height } = this.focus.view;
            return { contentLeft: 0, contentWidth: width, contentTop: 0, contentBottom: height,
                spaceBlocks: [{ top: 0, bottom: height }] };
        }
        const { left: contentLeft, width: contentWidth } = this.editorAdapter.getContentGeometry(this.getEditorHost());
        const scrollerRect = this.scroller.getBoundingClientRect();

        let contentTop = 0;
        let contentBottom = 0;

        // Collect any explicit apolo-space blocks
        const spaceBlocks: SpaceBlockRegion[] = [];
        const spaceEls = Array.from(
            this.scroller.querySelectorAll<HTMLElement>('.apolo-space-block, [data-apolo-space], [data-apolo-space-id]')
        );
        for (const s of spaceEls) {
            const rect = s.getBoundingClientRect();
            const top = (rect.top - scrollerRect.top + this.currentScrollTop) / this.zoom;
            const bottom = (rect.bottom - scrollerRect.top + this.currentScrollTop) / this.zoom;
            spaceBlocks.push({ top, bottom });
        }

        if (!this.options.readonly && this.editor) {
            const cm = (this.editor as any)?.cm as EditorView | undefined;
            if (cm && cm.state && cm.state.doc) {
                const { top: baseTop, scale } = this.editorAdapter.editorMetrics(cm, scrollerRect.top, this.getEditorHost());

                // Determine first content line (skipping frontmatter properties)
                const firstContentLine = this.editorAdapter.getFirstContentLine(this.getEditorHost());

                const firstLineNum = Math.min(cm.state.doc.lines, Math.max(1, firstContentLine + 1));
                const firstBlock = cm.lineBlockAt(cm.state.doc.line(firstLineNum).from);
                contentTop = baseTop + firstBlock.top / scale;

                const lastBlock = cm.lineBlockAt(cm.state.doc.line(cm.state.doc.lines).from);
                contentBottom = baseTop + lastBlock.bottom / scale;
            }
        } else {
            // Reading Mode: use rendered content blocks + preview header floor
            const previewFloor = this.editorAdapter.getPreviewContentTop(this.getEditorHost());
            const rendered = Array.from(
                this.scroller.querySelectorAll<HTMLElement>('[data-apolo-line-start]')
            );
            if (rendered.length > 0) {
                const firstContentLine = this.editorAdapter.getFirstContentLine(this.getEditorHost());

                let minTop = Number.POSITIVE_INFINITY;
                let maxBottom = Number.NEGATIVE_INFINITY;
                for (const el of rendered) {
                    const start = parseInt(el.dataset.apoloLineStart || '0', 10);
                    if (start >= firstContentLine) {
                        const r = el.getBoundingClientRect();
                        const t = (r.top - scrollerRect.top + this.currentScrollTop) / this.zoom;
                        const b = (r.bottom - scrollerRect.top + this.currentScrollTop) / this.zoom;
                        if (t < minTop) minTop = t;
                        if (b > maxBottom) maxBottom = b;
                    }
                }
                if (Number.isFinite(minTop)) {
                    contentTop = previewFloor > 0 ? Math.min(minTop, previewFloor) : minTop;
                } else {
                    contentTop = previewFloor;
                }
                contentBottom = Number.isFinite(maxBottom) ? maxBottom : this.scroller.scrollHeight / this.zoom;
            } else {
                contentTop = previewFloor;
                contentBottom = this.scroller.scrollHeight / this.zoom;
            }
        }

        return { contentLeft, contentWidth, contentTop, contentBottom, spaceBlocks };
    }

    private shouldAcceptDrawingPointer(event: PointerEvent): boolean {
        if (this.focus.view) {
            const rect = this.canvas.getBoundingClientRect();
            const x = event.clientX - rect.left, y = event.clientY - rect.top;
            const paperX = x + this.currentScrollLeft;
            return this.tools.penEnabled && x >= 0 && y >= 0 && x <= rect.width && y <= rect.height
                && paperX >= 0 && paperX <= this.focus.view.width * this.zoom
                && y + this.currentScrollTop <= this.focus.view.height * this.zoom;
        }
        if (!this.tools.penEnabled) return false;

        if (this.boxes.findBoxOptionsButtonAt(event.clientX, event.clientY) || this.boxes.findBoxHandleAt(event.clientX, event.clientY)) {
            return false;
        }

        // 1. Check if the screen pointer hit a forbidden DOM element (toolbar, estuche, menus, frontmatter, gutters, interactive controls)
        if (isScreenPointForbidden(event.clientX, event.clientY)) {
            return false;
        }

        // 2. Check if pointer is above the forbidden header boundary (title/properties)
        const scrollerRect = this.scroller.getBoundingClientRect();
        const docY = (event.clientY - scrollerRect.top + this.currentScrollTop) / this.zoom;
        const bounds = this.getDocumentContentBounds();
        if (bounds.contentTop > 0 && docY < bounds.contentTop - 4) {
            return false;
        }

        return true;
    }

    private getElementAnchorGeometry(blockId: string, anchorText?: string): { originX: number; scaleWidth: number; originY: number; boxHeight: number; isBox: boolean } {
        const cache = this.paintGeomCache;
        if (!cache) return this.computeElementAnchorGeometry(blockId, anchorText);
        const key = `${blockId}\u0000${anchorText ?? ''}`;
        let hit = cache.get(key);
        if (!hit) {
            hit = this.computeElementAnchorGeometry(blockId, anchorText);
            cache.set(key, hit);
        }
        return hit;
    }

    private clearSurfaceInteraction(): void {
        this.input?.cancelActiveDrawing();
        this.drawing.cancel();
        this.docSession.selectOnly();
        this.ui.lassoMenu?.hide();
        this.gestureInput.releaseAllTouches(this.canvas);
        this.camera.resetGesture();
        // Stroke sprites validate their own scale and style across surfaces.
    }

    /** Temporarily enable pen input without persisting a preference or opening the keyboard on exit. */
    private setSurfacePen(value: boolean): void {
        this.tools.penEnabled = value;
        this.updateLayerPointerEvents();
        this.ui.toolbar?.setPenEnabled(value);
    }

    private computeElementAnchorGeometry(blockId: string, anchorText?: string): { originX: number; scaleWidth: number; originY: number; boxHeight: number; isBox: boolean } {
        if (this.focus.view) {
            return { originX: 0, originY: 0, scaleWidth: this.focus.view.width, boxHeight: this.focus.view.height, isBox: true };
        }
        const scrollerRect = this.scroller.getBoundingClientRect();
        if (blockId.startsWith('space:')) {
            const spaceId = blockId.slice(6);
            const boxH = this.boxRegistry.getHeight(spaceId) ?? 280;
            const spaceEl = this.boxes.findSpaceElementById(spaceId);
            if (spaceEl) {
                const rect = spaceEl.getBoundingClientRect();
                const originX = (rect.left - scrollerRect.left + this.currentScrollLeft) / this.zoom;
                const scaleWidth = Math.max(1, rect.width / this.zoom);
                const originY = (rect.top - scrollerRect.top + this.currentScrollTop) / this.zoom;
                const elH = Math.max(120, rect.height / this.zoom);
                return { originX, scaleWidth, originY, boxHeight: elH || boxH, isBox: true };
            }
            const cachedTop = this.editorAdapter.getBlockTop(blockId, undefined, this.getEditorHost());
            const { left: contentLeft, width: contentWidth } = this.editorAdapter.getContentGeometry(this.getEditorHost());
            return { originX: contentLeft, scaleWidth: contentWidth, originY: cachedTop ?? 0, boxHeight: boxH, isBox: true };
        }
        const { left: contentLeft, width: contentWidth } = this.editorAdapter.getContentGeometry(this.getEditorHost());
        const blockTop = this.editorAdapter.getBlockTop(blockId, anchorText, this.getEditorHost());
        return { originX: contentLeft, scaleWidth: contentWidth, originY: blockTop, boxHeight: 0, isBox: false };
    }

    private getElementDocBounds(element: CanvasElement): BoundingBox {
        const geom = this.getElementAnchorGeometry(element.blockId, element.anchorText);
        const halfWidth = (element.style.width || 2) / 2;
        if (element.type === 'shape') {
            const plugin = getShapePlugin(element.shapeType);
            return plugin.computeBounds(
                shapeElementToGeometry(element, geom.originX, geom.originY, geom.scaleWidth),
                element.style.width || 2,
            );
        }
        return {
            minX: geom.originX + element.bounds.minX * geom.scaleWidth - halfWidth,
            maxX: geom.originX + element.bounds.maxX * geom.scaleWidth + halfWidth,
            minY: geom.originY + element.bounds.minY * geom.scaleWidth - halfWidth,
            maxY: geom.originY + element.bounds.maxY * geom.scaleWidth + halfWidth,
        };
    }

    private anchorAt(docX: number, docY: number): Anchor {
        if (this.focus.view) return { blockId: 'space:' + this.focus.boxId, text: '', y: 0, isBox: true };
        const scrollerRect = this.scroller.getBoundingClientRect();

        // 1. Check if (docX, docY) falls inside any apolo-space box (both Live Preview & Reading mode).
        // Strokes starting within the box bounds belong to that box.
        // Strokes starting in the margins are freehand ink and are NOT assigned to the box.
        const spaceBlocks = Array.from(
            this.scroller.querySelectorAll<HTMLElement>('.apolo-space-block, [data-apolo-space], [data-apolo-space-id]')
        );
        for (const blockEl of spaceBlocks) {
            const spaceId = blockEl.dataset.apoloSpaceId || blockEl.dataset.apoloSpace;
            if (!spaceId) continue;
            const rect = blockEl.getBoundingClientRect();
            const boxLeft = (rect.left - scrollerRect.left + this.currentScrollLeft) / this.zoom;
            const boxRight = (rect.right - scrollerRect.left + this.currentScrollLeft) / this.zoom;
            const blockTop = (rect.top - scrollerRect.top + this.currentScrollTop) / this.zoom;
            const blockBottom = (rect.bottom - scrollerRect.top + this.currentScrollTop) / this.zoom;
            if (docX >= boxLeft && docX <= boxRight && docY >= blockTop && docY <= blockBottom) {
                const spaceBlockId = `space:${spaceId}`;
                this.editorAdapter.blockPositionCache.set(spaceBlockId, blockTop);
                return {
                    blockId: spaceBlockId,
                    text: '',
                    y: blockTop,
                    isBox: true,
                };
            }
        }

        // 2. Edit mode: CodeMirror 6 exact layout coordinate lookup
        if (!this.options.readonly && this.editor) {
            const cm = (this.editor as any)?.cm as EditorView | undefined;
            if (cm && cm.state && cm.state.doc) {
                const { top, scale } = this.editorAdapter.editorMetrics(cm, scrollerRect.top, this.getEditorHost());
                const lineBlock = cm.lineBlockAtHeight(Math.max(0, docY - top) * scale);
                const line = cm.state.doc.lineAt(lineBlock.from);
                const lineIndex = line.number - 1; // 0-based
                let text = line.text.trim();
                let anchorLine = lineIndex;
                let from = line.from;

                // If drawing on an empty line, look upwards for nearest preceding line with real text
                // so we don't anchor with empty text to frontmatter '---'
                if (!text) {
                    for (let l = line.number - 1; l >= 1; l--) {
                        const prevLine = cm.state.doc.line(l);
                        const prevText = prevLine.text.trim();
                        if (prevText && prevText !== '---') {
                            text = prevText;
                            anchorLine = l - 1;
                            from = prevLine.from;
                            break;
                        }
                    }
                }

                const blockTop = this.editorAdapter.editorLineTop(cm, from, scrollerRect.top, this.getEditorHost());
                const resBlockId = `line:${anchorLine}`;
                this.editorAdapter.blockPositionCache.set(resBlockId, blockTop);
                if (text) {
                    this.editorAdapter.blockPositionCache.set(`${resBlockId}#${text}`, blockTop);
                }
                return {
                    blockId: resBlockId,
                    text,
                    y: blockTop,
                };
            }
        }
        return { blockId: 'line:0', text: '', y: 0 };
    }

    /** Queries and hit tests are scoped. Persistence and history retain the complete document. */
    private get surfaceElements(): CanvasElement[] {
        return this.docSession.getSurfaceElements(this.focus.view ? this.focus.boxId : null);
    }

    private queueSave(file: TFile): void {
        this.docSession.notifySiblings();
        if (this.docSession.liveSync?.shouldSuppressVaultWrites) return;
        this.persistence.enqueue(this.docSession.document, file, this.pageId);
    }

    private scheduleReanchor(): void {
        if (this.options.readonly || !this.editor) return;
        this.editorAdapter.scheduleReanchor(180, () => this.editorAdapter.reanchor(this.getEditorHost()));
    }

    onPreviewSectionRendered(): void {
        if (!this.options.readonly) return;
        this.schedulePreviewReanchor();
    }

    private schedulePreviewReanchor(): void {
        if (!this.options.readonly) return;
        this.editorAdapter.schedulePreviewReanchor(50, () => this.reanchorPreview());
    }

    reanchorPreview(): void {
        this.editorAdapter.reanchorPreview(this.getEditorHost());
    }

    syncPreviewSpacing(): void {
        this.editorAdapter.syncPreviewSpacing(this.getEditorHost());
    }

    private get currentScrollTop(): number {
        return this.focus.view?.projection.top ?? this.scroller.scrollTop;
    }

    private get currentScrollLeft(): number {
        return this.focus.view?.projection.left ?? this.scroller.scrollLeft;
    }

    private updateGridStepProperty(): void {
        const { width: contentWidth } = this.editorAdapter.getContentGeometry(this.getEditorHost());
        if (contentWidth > 0 && this.tools.gridDensity > 0) {
            const stepPx = Math.round((contentWidth / this.tools.gridDensity) * 100) / 100;
            this.scroller.style.setProperty('--apolo-grid-step', `${stepPx}px`);
        }
    }

    private getRendererHost(): InkRendererHost {
        return this.hosts.renderer ??= {
            isDestroyed: () => this.destroyed,
            isLiveTransforming: () => this.camera.isLiveTransforming,
            isReadonly: () => Boolean(this.options.readonly),
            isFocusMode: () => Boolean(this.focus.view),
            getViewport: () => this.viewport,
            getScroller: () => this.scroller,
            getLayer: () => this.layer,
            getCanvases: () => ({ wet: this.canvas, dry: this.dryCanvas, highlighterDry: this.highlighterDryCanvas }),
            getContexts: () => ({ wet: this.context, dry: this.dryContext, highlighterDry: this.highlighterDryContext }),
            getZoom: () => this.zoom,
            getLastAppliedZoom: () => this.camera.lastAppliedZoom,
            applyContentZoom: () => this.navigation.applyContentZoom(),
            getCurrentScroll: () => ({ left: this.currentScrollLeft, top: this.currentScrollTop }),
            getDpr: () => Math.max(1, (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1),
            beginPaintGeomCache: () => { this.paintGeomCache = new Map(); },
            endPaintGeomCache: () => { this.paintGeomCache = null; },
            getElementAnchorGeometry: (blockId, anchorText) => this.getElementAnchorGeometry(blockId, anchorText),
            queryVisible: (viewport) => {
                this.docSession.index.query(viewport, this.visible);
                return this.visible;
            },
            findSpaceElementById: (spaceId) => this.boxes.findSpaceElementById(spaceId),
            findShapeById: (elementId) => {
                const target = this.docSession.document.elements.find(el => el.id === elementId);
                return target && target.type === 'shape' ? target : null;
            },
            getShapeDocGeometry: (shape) => this.docSession.getShapeDocGeometry(shape, this.getDocHost()),
            paintRemoteOverlay: (ctx) => {
                if (this.docSession.liveSync) {
                    this.docSession.liveSync.paintRemoteOverlay(ctx, (b, t) => this.getElementAnchorGeometry(b, t));
                }
            },
            tools: this.tools,
            drawing: this.drawing,
            hasHandleDrag: () => Boolean(this.shapes.handleDrag),
            getSnapPreview: () => this.gestureInput.snapPreview,
            readActivePoints: () => this.drawing.readActivePoints(),
            getShapeToolState: () => this.tools.toolState.shape,
            getDocumentContentBounds: () => this.getDocumentContentBounds(),
            getLiveBakeState: () => this.drawing.liveBakeState,
            resolveConnectorSnaps: (shapeType, start, end) => this.docSession.resolveConnectorSnaps(shapeType, start, end, this.getDocHost()),
            getAllReferencePoints: () => this.docSession.getAllReferencePoints(this.getDocHost()),
            setActiveAlignmentGuides: (guides) => { this.shapes.activeAlignmentGuides = guides; },
            getActiveAlignmentGuides: () => this.shapes.activeAlignmentGuides,
            hasSelection: () => this.docSession.selection.length > 0,
            paintSelection: () => this.paintSelection(),
            metrics: {
                time: (name, fn) => this.metrics ? this.metrics.profile.time(name, fn) : fn(),
                painted: (now) => this.metrics?.painted(now),
                sprite: (start, result, prior) => this.metrics?.profile.sprite(start, result, prior),
            },
        };
    }

    private resize(): void {
        if (this.destroyed) return;
        if (!this.focus.view) {
            this.updateGridStepProperty();
            this.boxes.syncBoxElements();
        }
        const ratio = Math.max(1, (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1);
        this.renderer.resizeCanvases(
            this.layer,
            { wet: this.canvas, dry: this.dryCanvas, highlighterDry: this.highlighterDryCanvas },
            this.viewport.clientWidth,
            this.viewport.clientHeight,
            ratio,
        );
    }

    private schedulePaint(): void {
        if (this.frame || this.destroyed) return;
        this.frame = requestAnimationFrame(this.onAnimationFrame);
    }

    private paintGeomCache: Map<string, { originX: number; scaleWidth: number; originY: number; boxHeight: number; isBox: boolean }> | null = null;

    private getOrCreateStrokeCache(el: StrokeElement): HTMLCanvasElement | null {
        const geom = this.getElementAnchorGeometry(el.blockId, el.anchorText);
        const ratio = Math.max(1, (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1);
        return this.renderer.getOrCreateStrokeCache(el, geom, this.zoom, ratio, (start, result, prior) => this.metrics?.profile.sprite(start, result, prior));
    }

    private paintSelection(): void {
        const selectedShape = this.docSession.getSelectedShape();
        if (selectedShape) {
            this.paintShapeSelection(selectedShape);
            return;
        }
        const bounds = this.docSession.getSelectionDocBounds(this.getDocHost());
        if (!bounds) return;
        this.renderer.paintSelectionBox(this.context, bounds, this.zoom);
    }

    /** Selection chrome of a single shape: light outline plus its parametric control handles. */
    private paintShapeSelection(shape: ShapeElement): void {
        const activeHandleId = this.shapes.handleDrag?.elementId === shape.id ? this.shapes.handleDrag.handleId : '';
        const dragSnap = this.shapes.handleDrag?.elementId === shape.id ? (this.shapes.handleDrag.snap ?? null) : null;
        this.renderer.paintShapeSelection(
            this.context,
            shape,
            this.docSession.getShapeDocGeometry(shape, this.getDocHost()),
            this.zoom,
            activeHandleId,
            dragSnap,
            (hits) => this.renderer.paintSnapTargets(this.context, hits, this.zoom, (id) => {
                const target = this.docSession.document.elements.find(el => el.id === id);
                return target && target.type === 'shape' ? target : null;
            }, (shape) => this.docSession.getShapeDocGeometry(shape, this.getDocHost())),
        );
    }

    private getInputHost(): InputControllerHost {
        return this.hosts.input ??= {
            isFocusMode: () => Boolean(this.focus.view),
            getFocusedBoxId: () => this.focus.boxId,
            hasActiveStroke: () => Boolean(this.drawing.activeStart),
            isPenEnabled: () => this.tools.penEnabled,
            shouldRejectTouch: () => this.input ? this.input.shouldRejectTouch() : false,
            isPointerRejected: (pointerId) => this.input ? this.input.isPointerRejected(pointerId) : false,
            onTouchRejected: () => { if (this.metrics) this.metrics.rejected++; },
            getViewport: () => this.viewport,
            getScroller: () => this.scroller,
            getCanvas: () => this.canvas,
            getZoom: () => this.zoom,
            getCurrentScroll: () => ({ left: this.currentScrollLeft, top: this.currentScrollTop }),
            navigation: this.navigation,
            resetCameraGesture: () => this.camera.resetGesture(),
            getSelectedShape: () => this.docSession.getSelectedShape(),
            findShapeAtDocPoint: (pt, tolerance) => this.docSession.findShapeAtDocPoint(pt, tolerance, this.getDocHost()),
            selectShape: (shape) => {
                this.docSession.selectOnly(shape);
                this.ui.emitSelection();
            },
            getShapeDocGeometry: (shape) => this.docSession.getShapeDocGeometry(shape, this.getDocHost()),
            createHistorySnapshot: () => this.docSession.createHistorySnapshot(this.getDocHost()),
            applyLinearSlide: this.shapes.applyLinearSlide.bind(this.shapes),
            commitLinearSlide: this.shapes.commitLinearSlide.bind(this.shapes),
            panFocusCamera: (dx, dy) => {
                this.focus.camera.panX += dx;
                this.focus.camera.panY += dy;
                this.focus.applyCamera(this.getFocusHost());
            },
            consumeTwoFingerTap: (wasPalmRejected) => this.camera.consumeTwoFingerTap(wasPalmRejected),
            twoFingerTapToggle: (x, y) => this.navigation.twoFingerTapToggle(x, y),
            isGestureDirty: () => this.camera.gestureDirty,
            markRenderDirtyAndSchedulePaint: () => {
                this.renderer.renderDirty = true;
                this.schedulePaint();
            },
            startFling: (vx, vy) => this.navigation.startFling(vx, vy),
            dismissMenusOnDrawTap: () => {
                if (this.ui.lassoMenu?.isOpen()) {
                    this.docSession.selectOnly();
                    this.ui.lassoMenu.hide();
                    this.ui.emitSelection();
                    this.schedulePaint();
                }
                if (this.ui.boxMenu?.isOpen()) {
                    this.ui.boxMenu.hide();
                }
            },
            focusEditorAt: (clientX, clientY) => this.editorAdapter.focusEditorAt(clientX, clientY, this.getEditorHost()),
            schedulePaint: () => this.schedulePaint(),
        };
    }

    // Touch gesture handling (Pinch-to-zoom & 2-finger navigation scroll with 1-finger palm rejection)
    private readonly onTouchDown = (event: PointerEvent): void => {
        this.gestureInput.onTouchDown(event, this.getInputHost());
    };

    private readonly onTouchMove = (event: PointerEvent): void => {
        this.gestureInput.onTouchMove(event, this.getInputHost());
    };

    private readonly onTouchEnd = (event: PointerEvent): void => {
        this.gestureInput.onTouchEnd(event, this.getInputHost());
    };

    /** Toggles floating UI visibility so inactive split/window views keep their ink visible without duplicate toolbars. */
    setActiveSurface(active: boolean): void {
        this.ui.setUiVisible(active);
    }
}

export { cloneElements };
