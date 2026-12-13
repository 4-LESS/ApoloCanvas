import type { Editor, TFile } from 'obsidian';
import type { EditorView } from '@codemirror/view';
import { Transaction } from '@codemirror/state';
import type { BoundingBox, BoxAccentColor, BoxBgTheme, BoxGridStyle, BoxMetadata, CanvasElement, Point } from '../../core/types.ts';
import type { FocusSession, FocusSessionHost } from '../focus/FocusSession.ts';
import type { InkRenderer } from '../render/InkRenderer.ts';
import type { DocumentSession, DocumentSessionHost } from '../document/DocumentSession.ts';
import type { EditorAdapter, EditorAdapterHost } from '../editor/EditorAdapter.ts';
import { syncBoxPreviewSvg } from '../../io/PersistenceQueue.ts';
import { isConfirmedBarrelPress, isStylusBarrelButton, hasDeliberateStylusMovement } from '../input/StylusCapabilities.ts';
import { type BoxMenuState } from '../../ui/BoxMenu.ts';
import { createSvgIcon } from '../../ui/kit/index.ts';
import { createDotsIcon } from '../../ui/theme.ts';
import type { BoxRegistry } from '../../core/BoxRegistry.ts';
import { normalizeBoxId, type SpaceMutation } from '../../editor/space/SpaceMarkup.ts';
import { insertCanvasIntoMarkdown } from '../../editor/CanvasInsertion.ts';
import type { CanvasControllerOptions } from '../CanvasOptions.ts';
import type { ToolController } from '../tools/ToolController.ts';
import type { CanvasUI } from '../ui/CanvasUI.ts';
import type { DrawingSession } from '../input/DrawingSession.ts';

interface BoxControllerPorts {
    readonly scroller: HTMLElement;
    readonly boxRegistry: BoxRegistry;
    getEditorHost(): EditorAdapterHost;
    getDocHost(): DocumentSessionHost;
    readonly options: CanvasControllerOptions;
    getElementAnchorGeometry(blockId: string, anchorText?: string): { originX: number; scaleWidth: number; originY: number; boxHeight: number; isBox: boolean };
    getElementDocBounds(element: CanvasElement): BoundingBox;
    schedulePaint(): void;
    getFocusHost(): FocusSessionHost;
    readonly editor: Editor | undefined;
    updateDebugHud(e: PointerEvent | MouseEvent, context?: string): void;
    readonly isDrawing: boolean;
    cancelActiveStroke(): void;
    isPenBarrelEvent(e: PointerEvent | MouseEvent): boolean;
    isEventInUiControl(event: Event): boolean;
    readonly canvas: HTMLCanvasElement;
    readonly zoom: number;
    readonly currentScrollTop: number;
    readonly file: TFile;
    readonly docSession: Pick<DocumentSession,
        | 'clearBox' | 'document' | 'persistSoon' | 'rebuildIndex' | 'recordHistory' | 'registerBox'
        | 'removeBox' | 'updateBoxHeight' | 'updateBoxProperty'
    >;
    readonly focus: Pick<FocusSession, 'boxId' | 'layout' | 'open' | 'reserveSpace' | 'view'>;
    readonly editorAdapter: Pick<EditorAdapter,
        | 'blockPositionCache' | 'computeMinLineBelowFreehandInk' | 'flushSpaceMutations'
        | 'getContentGeometry' | 'queueSpaceMutation'
    >;
    readonly renderer: Pick<InkRenderer, 'renderDirty'>;
    readonly ui: Pick<CanvasUI, 'boxMenu' | 'toast'>;
    readonly drawing: Pick<DrawingSession,
        | 'activeAnchor' | 'activeBlockTop' | 'barrelActive' | 'isPenTipDown' | 'lastPointerDownTime'
        | 'movingSelection' | 'penBarrelPressed' | 'pointerDownStartPos'
    >;
    readonly tools: Pick<ToolController, 'gridDensity' | 'setPenEnabled' | 'setTool' | 'snapGrid' | 'tool'>;
}

export class BoxController {
    private readonly deps: BoxControllerPorts;

    constructor(deps: BoxControllerPorts) {
        this.deps = deps;
    }
    activeHandleDrag: {
        boxId: string;
        startY: number;
        initialHeight: number;
        minAllowedHeight: number;
        hasMoved: boolean;
        pointerId: number;
        handleEl: HTMLElement;
        spaceEl: HTMLElement | null;
    } | null = null;
    lastBoxOptionsTapAt = 0;

    private readonly handledBoxEvents = new WeakSet<Event>();

    findSpaceElementsById(boxId: string): HTMLElement[] {
        if (!boxId || typeof this.deps.scroller?.querySelectorAll !== 'function') return [];
        const candidates = this.deps.scroller.querySelectorAll<HTMLElement>(
            '.apolo-space, .apolo-space-block, .apolo-space-widget, [data-apolo-space], [data-apolo-space-id]'
        );
        const matches: HTMLElement[] = [];
        for (let i = 0; i < candidates.length; i++) {
            const el = candidates[i];
            const id = el.dataset?.apoloSpace || el.dataset?.apoloSpaceId || el.getAttribute?.('data-apolo-space') || el.getAttribute?.('data-apolo-space-id');
            if (id === boxId) {
                matches.push(el);
            }
        }
        return matches;
    }

    findSpaceElementById(boxId: string): HTMLElement | null {
        const list = this.findSpaceElementsById(boxId);
        return list.length > 0 ? list[0] : null;
    }

    updateBoxProperty<K extends keyof BoxMetadata>(boxId: string, key: K, value: BoxMetadata[K]): void {
        this.deps.docSession.updateBoxProperty(boxId, key, value, this.deps.boxRegistry.getHeight(boxId) ?? 120);

        if (key === 'gridStyle') {
            this.deps.boxRegistry.setGridStyle(boxId, value as BoxGridStyle);

        } else if (key === 'bgTheme') {
            this.deps.boxRegistry.setBgTheme(boxId, value as BoxBgTheme);
        } else if (key === 'accentColor') {
            this.deps.boxRegistry.setAccentColor(boxId, value as BoxAccentColor);
        } else if (key === 'gridDensity') {
            this.deps.boxRegistry.setGridDensity(boxId, value as number);
        } else if (key === 'borderOutline') {
            this.deps.boxRegistry.setBorderOutline(boxId, !!value);
        }

        const surfaces = this.findSpaceElementsById(boxId);
        if (this.deps.focus.view && this.deps.focus.boxId === boxId) surfaces.push(this.deps.focus.view.paper);
        for (const el of surfaces) {
            if (key === 'gridStyle') {
                el.dataset.apoloGridStyle = String(value);
                el.dataset.apoloGrid = value !== 'none' ? 'true' : 'false';
            } else if (key === 'bgTheme') {
                el.dataset.apoloBgTheme = String(value);
                const customBg = this.deps.boxRegistry.getCustomBgColor(boxId);
                if (customBg) {
                    el.style.setProperty('background-color', customBg, 'important');
                } else if (value === 'pitch-black') {
                    el.style.setProperty('background-color', '#000000', 'important');
                } else if (value === 'graphite') {
                    el.style.setProperty('background-color', '#27272a', 'important');
                } else if (value === 'transparent') {
                    el.style.setProperty('background-color', 'transparent', 'important');
                } else {
                    el.style.removeProperty('background-color');
                }
            } else if (key === 'accentColor') {
                el.dataset.apoloAccent = String(value);
            } else if (key === 'borderOutline') {
                el.dataset.apoloBorder = value ? 'true' : 'false';
            } else if (key === 'gridDensity') {
                el.dataset.apoloGridDensity = String(value);
                const { width: contentWidth } = this.deps.editorAdapter.getContentGeometry(this.deps.getEditorHost());
                const boxWidth = el.clientWidth || el.offsetWidth || contentWidth || 800;
                const density = Number(value) || 32;
                if (boxWidth > 0 && density > 0) {
                    const stepPx = Math.round((boxWidth / density) * 100) / 100;
                    el.style.setProperty('--apolo-grid-step', `${stepPx}px`);
                }
            } else if (key === 'customBgColor') {
                if (value) {
                    el.style.setProperty('background-color', String(value), 'important');
                } else {
                    el.style.removeProperty('background-color');
                }
            }
        }

        this.deps.docSession.persistSoon(this.deps.getDocHost());
    }

    public updateDefaultBoxBgTheme(theme: BoxBgTheme): void {
        this.deps.options.defaultBoxBgTheme = theme;
        if (this.deps.docSession.document.boxes) {
            for (const boxId of Object.keys(this.deps.docSession.document.boxes)) {
                this.deps.docSession.updateBoxProperty(boxId, 'bgTheme', theme, 120);
            }
        }
        this.syncBoxElements();
        this.deps.docSession.persistSoon(this.deps.getDocHost());
    }

    public setDefaultBoxAccentColor(accent: BoxAccentColor): void {
        this.deps.options.defaultBoxAccentColor = accent;
    }

    private getBoxMinimumHeight(boxId: string): number {
        return Math.max(120, Math.ceil(this.getBoxInkBottom(boxId) + 24));
    }

    getBoxInkBottom(boxId: string): number {
        const spaceBlockId = `space:${boxId}`;
        const geom = this.deps.getElementAnchorGeometry(spaceBlockId);

        let maxDocY = 0;
        let hasContent = false;
        for (const el of this.deps.docSession.document.elements) {
            if (el.blockId === spaceBlockId) {
                hasContent = true;
                const b = this.deps.getElementDocBounds(el);
                if (b.maxY > maxDocY) maxDocY = b.maxY;
            }
        }

        if (hasContent && maxDocY > geom.originY) {
            return maxDocY - geom.originY;
        }
        return 0;
    }

    clearBoxContent(boxId: string): void {
        const removed = this.deps.docSession.clearBox(boxId, this.deps.getDocHost());
        this.deps.docSession.persistSoon(this.deps.getDocHost());
        this.deps.renderer.renderDirty = true;
        this.deps.schedulePaint();
        this.deps.ui.toast?.show(`Espacio limpiado (${removed} trazo/s eliminado/s)`);
    }

    openBoxMenuFor(boxId: string, anchorEl: HTMLElement): void {
        const anchorRect = anchorEl.getBoundingClientRect();
        const meta = this.deps.docSession.document.boxes?.[boxId];
        const state: BoxMenuState = {
            focused: this.deps.focus.boxId === boxId,
            gridStyle: meta?.gridStyle ?? this.deps.boxRegistry.getGridStyle(boxId),
            bgTheme: meta?.bgTheme ?? this.deps.boxRegistry.getBgTheme(boxId),
            customBgColor: meta?.customBgColor ?? this.deps.boxRegistry.getCustomBgColor(boxId),
            accentColor: meta?.accentColor ?? this.deps.boxRegistry.getAccentColor(boxId),
            gridDensity: meta?.gridDensity ?? this.deps.boxRegistry.getGridDensity(boxId),
            borderOutline: meta?.borderOutline ?? this.deps.boxRegistry.isBorderOutline(boxId),
        };
        this.deps.ui.boxMenu?.show(boxId, anchorRect, state);
    }

    fitBoxHeightToContent(boxId: string): void {
        this.deps.docSession.recordHistory(this.deps.getDocHost());
        const spaceBlockId = `space:${boxId}`;
        const geom = this.deps.getElementAnchorGeometry(spaceBlockId);

        let maxDocY = 0;
        let hasContent = false;
        for (const el of this.deps.docSession.document.elements) {
            if (el.blockId === spaceBlockId) {
                hasContent = true;
                const b = this.deps.getElementDocBounds(el);
                if (b.maxY > maxDocY) maxDocY = b.maxY;
            }
        }

        let newHeight = 120;
        if (hasContent && maxDocY > geom.originY) {
            const inkHeight = maxDocY - geom.originY;
            newHeight = Math.max(120, Math.ceil(inkHeight + 36));
        }

        this.applyBoxHeight(boxId, newHeight);
        this.queueSpaceMutation({ type: 'update', id: boxId, height: newHeight });
        this.deps.docSession.persistSoon(this.deps.getDocHost());
        this.deps.ui.toast?.show(`Altura ajustada: ${newHeight} px`);
    }

    deleteBox(boxId: string): void {
        const normalizedId = normalizeBoxId(boxId);
        this.deps.docSession.removeBox(boxId, normalizedId, this.deps.getDocHost());
        this.queueSpaceMutation({ type: 'delete', id: boxId });
        for (const el of this.findSpaceElementsById(boxId)) {
            el.remove();
        }
        this.requestCmMeasure();
        this.deps.docSession.persistSoon(this.deps.getDocHost());
        this.deps.renderer.renderDirty = true;
        this.deps.schedulePaint();
        this.deps.ui.toast?.show('Espacio eliminado');
    }

    applyBoxHeight(boxId: string, newHeight: number, emitLive = true): void {
        const clampedHeight = Math.max(120, Math.min(3000, newHeight));
        const previousHeight = this.deps.boxRegistry.getHeight(boxId);
        this.deps.boxRegistry.setHeight(boxId, clampedHeight);
        const changed = this.deps.docSession.updateBoxHeight(boxId, clampedHeight, previousHeight, emitLive);

        for (const el of this.findSpaceElementsById(boxId)) {
            el.style.setProperty('height', `${clampedHeight}px`, 'important');
            el.style.setProperty('min-height', `${clampedHeight}px`, 'important');
            el.dataset.apoloHeight = String(clampedHeight);
            const embedParent = el.closest<HTMLElement>('.cm-embed-block');
            if (embedParent) {
                embedParent.style.setProperty('min-height', `${clampedHeight}px`, 'important');
            }
        }

        if (this.deps.focus.view && this.deps.focus.boxId === boxId) {
            this.deps.focus.view.reserveSpace(clampedHeight);
            this.deps.focus.layout(this.deps.getFocusHost());
        }

        if (changed) this.deps.editorAdapter.blockPositionCache.clear();

        this.requestCmMeasure();
        this.deps.renderer.renderDirty = true;
        this.deps.schedulePaint();
    }

    requestCmMeasure(): void {
        if (this.deps.editor) {
            const cm = (this.deps.editor as any)?.cm as EditorView | undefined;
            cm?.requestMeasure();
        }
    }

    findBoxOptionsButtonAt(clientX: number, clientY: number): HTMLElement | null {
        if (this.deps.focus.view) return null;
        if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
        if (typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function') {
            const elements = document.elementsFromPoint(clientX, clientY);
            for (const el of elements) {
                if (el.classList?.contains('apolo-box-options-btn')) {
                    return el as HTMLElement;
                }
                const closest = (el as Element).closest?.('.apolo-box-options-btn');
                if (closest) {
                    return closest as HTMLElement;
                }
            }
        }
        if (typeof this.deps.scroller?.querySelectorAll === 'function') {
            const buttons = this.deps.scroller.querySelectorAll<HTMLElement>('.apolo-box-options-btn');
            const tolerance = 8;
            for (let i = 0; i < buttons.length; i++) {
                const btn = buttons[i];
                const rect = btn.getBoundingClientRect();
                if (rect.width === 0 && rect.height === 0) continue;
                if (
                    clientX >= rect.left - tolerance &&
                    clientX <= rect.right + tolerance &&
                    clientY >= rect.top - tolerance &&
                    clientY <= rect.bottom + tolerance
                ) {
                    return btn;
                }
            }
        }
        return null;
    }

    findBoxHandleAt(clientX: number, clientY: number): HTMLElement | null {
        if (this.deps.focus.view) return null;
        if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
        if (typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function') {
            const elements = document.elementsFromPoint(clientX, clientY);
            for (const el of elements) {
                if (el.classList?.contains('apolo-box-handle')) {
                    return el as HTMLElement;
                }
                const closest = (el as Element).closest?.('.apolo-box-handle');
                if (closest) {
                    return closest as HTMLElement;
                }
            }
        }
        if (typeof this.deps.scroller?.querySelectorAll === 'function') {
            const handles = this.deps.scroller.querySelectorAll<HTMLElement>('.apolo-box-handle');
            const tolerance = 6;
            for (let i = 0; i < handles.length; i++) {
                const handle = handles[i];
                const rect = handle.getBoundingClientRect();
                if (rect.width === 0 && rect.height === 0) continue;
                if (
                    clientX >= rect.left - tolerance &&
                    clientX <= rect.right + tolerance &&
                    clientY >= rect.top - tolerance &&
                    clientY <= rect.bottom + tolerance
                ) {
                    return handle;
                }
            }
        }
        return null;
    }

    private toggleBoxMenuFromButton(actualBtn: HTMLElement): void {
        if (actualBtn.dataset.apoloExpand && !this.deps.focus.view) {
            this.deps.focus.open(actualBtn.dataset.apoloExpand, this.deps.getFocusHost());
            return;
        }
        const now = Date.now();
        if (now - this.lastBoxOptionsTapAt < 300) {
            return;
        }
        this.lastBoxOptionsTapAt = now;
        const boxId = actualBtn.dataset.apoloBoxId
            || actualBtn.closest('.apolo-space-block')?.getAttribute('data-apolo-space-id')
            || actualBtn.closest('.apolo-space-block')?.getAttribute('data-apolo-space')
            || '';
        if (boxId) {
            if (this.deps.ui.boxMenu?.isOpen() && this.deps.ui.boxMenu.boxId === boxId) {
                this.deps.ui.boxMenu.hide();
            } else {
                this.openBoxMenuFor(boxId, actualBtn);
            }
        }
    }

    readonly onCanvasContextMenu = (event: MouseEvent | PointerEvent): void => {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();

        // Strictly reject non-pen pointers (mouse, touch)
        if ('pointerType' in event && (event as any).pointerType && (event as any).pointerType !== 'pen') {
            return;
        }

        // Only confirmed physical barrel button signals are allowed to cancel strokes or latch barrel state
        const isConfirmedBarrel = this.deps.drawing.penBarrelPressed || isConfirmedBarrelPress(event as any) || isStylusBarrelButton(event);
        if (!isConfirmedBarrel) {
            this.deps.updateDebugHud(event, 'contextmenu-unconfirmed-ignored');
            return;
        }

        // If the stylus has already demonstrated deliberate drawing movement (>8px from pointerdown),
        // do NOT abort or discard the active stroke on stray contextmenu signals.
        const hasMoved = hasDeliberateStylusMovement(
            this.deps.drawing.pointerDownStartPos,
            { x: event.clientX, y: event.clientY },
            8,
        );
        if (hasMoved) {
            this.deps.updateDebugHud(event, 'contextmenu-ignore-moving-stroke');
            return;
        }

        // Confirmed stationary barrel press: cancel nascent stroke if drawing
        if (this.deps.isDrawing) {
            this.deps.cancelActiveStroke();
        }

        this.deps.drawing.isPenTipDown = false;
        this.deps.drawing.penBarrelPressed = true;
        this.deps.updateDebugHud(event, 'barrel-contextmenu');
    };

    readonly onCanvasPointerDownHandleCheck = (event: PointerEvent): void => {
        if (event.pointerType === 'pen') {
            this.deps.drawing.isPenTipDown = true;
            if (isConfirmedBarrelPress(event) || this.deps.isPenBarrelEvent(event)) {
                this.deps.drawing.penBarrelPressed = true;
                if (!this.deps.isEventInUiControl(event)) {
                    event.preventDefault();
                }
            } else {
                this.deps.drawing.penBarrelPressed = false;
            }
        }
        this.deps.drawing.lastPointerDownTime = performance.now();
        this.deps.drawing.pointerDownStartPos = { x: event.clientX, y: event.clientY };
        this.deps.updateDebugHud(event);

        if (this.handledBoxEvents.has(event)) return;

        const elements = (typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function')
            ? document.elementsFromPoint(event.clientX, event.clientY)
            : [];

        // 1. Check if tap is on top-left 3-dots options button
        const optionsBtn = this.findBoxOptionsButtonAt(event.clientX, event.clientY);

        // Instant menu dismissal if box menu is open and tap is outside it
        if (this.deps.ui.boxMenu?.isOpen()) {
            const isInsideMenu = (event.target instanceof Node && this.deps.ui.boxMenu.container.contains(event.target))
                || elements.some(el => this.deps.ui.boxMenu?.container.contains(el));
            if (!isInsideMenu && !optionsBtn) {
                this.deps.ui.boxMenu.hide();
            }
        }

        if (optionsBtn) {
            this.handledBoxEvents.add(event);
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation?.();
            this.toggleBoxMenuFromButton(optionsBtn);
            return;
        }

        // 2. Check if tap is on bottom drag handle
        const handleEl = this.findBoxHandleAt(event.clientX, event.clientY);

        if (handleEl) {
            this.handledBoxEvents.add(event);
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation?.();
            this.startHandleDrag(event, handleEl);
        }
    };

    readonly onCanvasTouchStartHandleCheck = (event: TouchEvent): void => {
        if (this.handledBoxEvents.has(event)) return;
        const touch = event.touches?.[0] ?? event.changedTouches?.[0];
        if (!touch) return;

        const optionsBtn = this.findBoxOptionsButtonAt(touch.clientX, touch.clientY);
        if (optionsBtn) {
            this.handledBoxEvents.add(event);
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation?.();
            this.toggleBoxMenuFromButton(optionsBtn);
            return;
        }

        const handleEl = this.findBoxHandleAt(touch.clientX, touch.clientY);
        if (handleEl) {
            this.handledBoxEvents.add(event);
            event.stopPropagation();
        }
    };

    private startHandleDrag(event: PointerEvent, handleEl: HTMLElement): void {
        const boxId = handleEl.dataset.apoloHandleId
            || handleEl.closest('.apolo-space-block')?.getAttribute('data-apolo-space-id')
            || handleEl.closest('.apolo-space-block')?.getAttribute('data-apolo-space')
            || '';
        if (!boxId) return;

        this.deps.docSession.recordHistory(this.deps.getDocHost());

        const spaceEl = handleEl.closest<HTMLElement>('.apolo-space, .apolo-space-block');
        if (spaceEl) {
            spaceEl.classList.add('is-resizing');
        }

        handleEl.classList.add('is-dragging');
        const currentHeight = this.deps.boxRegistry.getHeight(boxId)
            ?? (handleEl.parentElement ? handleEl.parentElement.offsetHeight : 120);

        const minAllowedHeight = this.getBoxMinimumHeight(boxId);

        this.activeHandleDrag = {
            boxId,
            startY: event.clientY,
            initialHeight: currentHeight,
            minAllowedHeight,
            hasMoved: false,
            pointerId: event.pointerId,
            handleEl,
            spaceEl: spaceEl ?? null,
        };

        try {
            this.deps.canvas.setPointerCapture(event.pointerId);
        } catch { /* best effort */ }
    }

    readonly onWindowPointerMoveHandleDrag = (event: PointerEvent): void => {
        if (!this.activeHandleDrag || event.pointerId !== this.activeHandleDrag.pointerId) return;
        const deltaY = (event.clientY - this.activeHandleDrag.startY) / this.deps.zoom;
        if (Math.abs(deltaY) > 3) {
            this.activeHandleDrag.hasMoved = true;
        }

        if (this.activeHandleDrag.hasMoved) {
            event.preventDefault();
            const minH = this.activeHandleDrag.minAllowedHeight;
            const newHeight = Math.max(minH, Math.min(3000, Math.round(this.activeHandleDrag.initialHeight + deltaY)));
            this.applyBoxHeight(this.activeHandleDrag.boxId, newHeight);
        }
    };

    readonly onWindowPointerUpHandleDrag = (event: PointerEvent): void => {
        if (!this.activeHandleDrag || event.pointerId !== this.activeHandleDrag.pointerId) return;
        const drag = this.activeHandleDrag;
        this.activeHandleDrag = null;
        drag.handleEl.classList.remove('is-dragging');
        if (drag.spaceEl) {
            drag.spaceEl.classList.remove('is-resizing');
        }

        try {
            if (this.deps.canvas.hasPointerCapture(event.pointerId)) {
                this.deps.canvas.releasePointerCapture(event.pointerId);
            }
        } catch { /* best effort */ }

        if (drag.hasMoved) {
            // Drag completed: commit mutation and persist
            const finalHeight = this.deps.boxRegistry.getHeight(drag.boxId) ?? drag.initialHeight;
            this.queueSpaceMutation({ type: 'update', id: drag.boxId, height: finalHeight });
            this.deps.docSession.persistSoon(this.deps.getDocHost());
        }
        // Notice: bottom handle is strictly for manual drag; no menu popup on tap
    };

    checkAutoScroll(event: PointerEvent): void {
        if (this.deps.focus.view) return;
        const scrollerRect = this.deps.scroller.getBoundingClientRect();
        const bottomThreshold = scrollerRect.bottom - 60;
        const topThreshold = scrollerRect.top + 40;

        if (event.clientY > bottomThreshold) {
            const dist = scrollerRect.bottom - event.clientY;
            const delta = Math.min(20, Math.max(4, Math.round((60 - dist) / 2)));
            this.deps.scroller.scrollTop += delta;
        } else if (event.clientY < topThreshold && this.deps.scroller.scrollTop > 0) {
            const dist = event.clientY - scrollerRect.top;
            const delta = Math.min(20, Math.max(4, Math.round((40 - dist) / 2)));
            this.deps.scroller.scrollTop = Math.max(0, this.deps.scroller.scrollTop - delta);
        }
    }

    checkAutoGrowth(rawPoints: Point[]): void {
        if (this.deps.focus.view && this.deps.focus.boxId) {
            if (this.deps.tools.tool !== 'pen' && this.deps.tools.tool !== 'highlighter' || this.deps.drawing.movingSelection || this.deps.drawing.barrelActive) return;
            const bottom = rawPoints.reduce((max, pt) => Math.max(max, (pt.y + this.deps.currentScrollTop) / this.deps.zoom), 0);
            this.deps.focus.reserveSpace(bottom, this.deps.getFocusHost());
            return;
        }
        if (!this.deps.drawing.activeAnchor || !this.deps.drawing.activeAnchor.blockId.startsWith('space:') || rawPoints.length === 0) return;
        const spaceId = this.deps.drawing.activeAnchor.blockId.slice(6);
        const boxEl = this.findSpaceElementById(spaceId);
        if (!boxEl) return;

        const scrollerRect = this.deps.scroller.getBoundingClientRect();
        const boxTop = this.deps.drawing.activeBlockTop > 0
            ? this.deps.drawing.activeBlockTop
            : (boxEl.getBoundingClientRect().top - scrollerRect.top + this.deps.currentScrollTop) / this.deps.zoom;
        const currentHeight = this.deps.boxRegistry.getHeight(spaceId) ?? boxEl.offsetHeight;

        let maxDocY = 0;
        for (let i = 0; i < rawPoints.length; i++) {
            const docY = (rawPoints[i].y + this.deps.currentScrollTop) / this.deps.zoom;
            if (docY > maxDocY) maxDocY = docY;
        }

        const yInBox = maxDocY - boxTop;
        const TRIGGER_MARGIN = 40; // Umbral de anticipación en px antes del fondo

        if (yInBox + TRIGGER_MARGIN > currentHeight) {
            const neededHeight = Math.min(3000, Math.ceil(yInBox + TRIGGER_MARGIN));
            // Apply continuous growth smoothly when needed increment >= 10px
            if (neededHeight > currentHeight + 10) {
                this.applyBoxHeight(spaceId, neededHeight);
            }
        }
    }

    private checkAndFixDuplicateBoxIds(): void {
        if (!this.deps.editor) return;
        const cm = (this.deps.editor as any)?.cm as EditorView | undefined;
        if (!cm || !cm.state || !cm.state.doc) return;
        const doc = cm.state.doc;
        const seenIds = new Set<string>();
        const changes: { from: number; to: number; insert: string }[] = [];

        for (let l = 1; l <= doc.lines; l++) {
            const line = doc.line(l);
            const match = line.text.match(/data-apolo-space(?:-id)?=["']([^"']+)["']/i);
            if (match) {
                const id = match[1];
                if (seenIds.has(id)) {
                    // Duplicate box ID found in editor! Generate clean unique ID
                    const newId = 'c_' + Math.random().toString(36).slice(2, 8);
                    const prevH = this.deps.boxRegistry.getHeight(id) ?? 280;
                    this.deps.boxRegistry.setHeight(newId, prevH);
                    this.deps.boxRegistry.setGridStyle(newId, this.deps.boxRegistry.getGridStyle(id));
                    this.deps.boxRegistry.setBgTheme(newId, this.deps.boxRegistry.getBgTheme(id));
                    this.deps.boxRegistry.setAccentColor(newId, this.deps.boxRegistry.getAccentColor(id));
                    this.deps.boxRegistry.setGridDensity(newId, this.deps.boxRegistry.getGridDensity(id));
                    this.deps.boxRegistry.setBorderOutline(newId, this.deps.boxRegistry.isBorderOutline(id));

                    const newLineText = line.text.replace(match[0], `data-apolo-space="${newId}"`);
                    changes.push({ from: line.from, to: line.to, insert: newLineText });
                    seenIds.add(newId);
                } else {
                    seenIds.add(id);
                }
            }
        }

        if (changes.length > 0) {
            cm.dispatch({
                changes,
                annotations: Transaction.addToHistory.of(false),
            });
            cm.requestMeasure();
        }
    }

    public syncBoxElements(): void {
        if (this.deps.focus.view) return;
        this.checkAndFixDuplicateBoxIds();
        const boxEls = this.deps.scroller.querySelectorAll<HTMLElement>(
            '.apolo-space, .apolo-space-block, .apolo-space-widget, [data-apolo-space], [data-apolo-space-id]'
        );
        const isPreview = !!this.deps.options.readonly || !!this.deps.scroller.closest('.markdown-preview-view');
        for (let i = 0; i < boxEls.length; i++) {
            const el = boxEls[i];
            const id = el.dataset.apoloSpace || el.dataset.apoloSpaceId || el.getAttribute('data-apolo-space') || el.getAttribute('data-apolo-space-id');
            if (!id) continue;

            const sidecarH = this.deps.boxRegistry.getHeight(id);
            const dataH = el.dataset.h ? parseInt(el.dataset.h, 10) : undefined;
            const h = Math.max(120, sidecarH ?? dataH ?? 120);
            if (this.deps.boxRegistry.getHeight(id) === undefined) {
                this.deps.boxRegistry.setHeight(id, h);
            }

            el.style.setProperty('height', `${h}px`, 'important');
            el.style.setProperty('min-height', `${h}px`, 'important');
            el.style.setProperty('display', 'block', 'important');
            el.style.setProperty('width', '100%', 'important');
            el.dataset.apoloHeight = String(h);
            el.dataset.apoloSpace = id;
            el.dataset.apoloSpaceId = id;
            el.dataset.apoloGrid = this.deps.boxRegistry.isGridVisible(id) ? 'true' : 'false';
            el.dataset.apoloGridStyle = this.deps.boxRegistry.getGridStyle(id);
            el.dataset.apoloBgTheme = this.deps.boxRegistry.getBgTheme(id);
            el.dataset.apoloAccent = this.deps.boxRegistry.getAccentColor(id);
            el.dataset.apoloBorder = this.deps.boxRegistry.isBorderOutline(id) ? 'true' : 'false';
            el.dataset.apoloSnap = (this.deps.boxRegistry.isSnapActive(id) || this.deps.tools.snapGrid) ? 'true' : 'false';
            const density = this.deps.boxRegistry.getGridDensity(id) || this.deps.docSession.document.boxes?.[id]?.gridDensity || this.deps.tools.gridDensity || 32;
            el.dataset.apoloGridDensity = String(density);
            const { width: contentWidth } = this.deps.editorAdapter.getContentGeometry(this.deps.getEditorHost());
            const boxWidth = el.clientWidth || el.offsetWidth || contentWidth || 800;
            if (boxWidth > 0 && density > 0) {
                const stepPx = Math.round((boxWidth / density) * 100) / 100;
                el.style.setProperty('--apolo-grid-step', `${stepPx}px`);
            }

            const effectiveBgTheme = this.deps.boxRegistry.getBgTheme(id);
            el.dataset.apoloBgTheme = effectiveBgTheme;
            const customBg = this.deps.boxRegistry.getCustomBgColor(id);
            if (customBg) {
                el.style.setProperty('background-color', customBg, 'important');
            } else if (effectiveBgTheme === 'pitch-black') {
                el.style.setProperty('background-color', '#000000', 'important');
            } else if (effectiveBgTheme === 'graphite') {
                el.style.setProperty('background-color', '#27272a', 'important');
            } else if (effectiveBgTheme === 'transparent') {
                el.style.setProperty('background-color', 'transparent', 'important');
            } else {
                el.style.removeProperty('background-color');
            }

            const embedWrapper = el.closest<HTMLElement>('.cm-embed-block');
            if (embedWrapper) {
                embedWrapper.style.setProperty('min-height', `${h}px`, 'important');
            }

            const existingHandle = el.querySelector<HTMLElement>('.apolo-box-handle');
            const existingOptions = el.querySelector<HTMLElement>('.apolo-box-options-btn:not(.apolo-box-expand)');

            const expand = el.querySelector<HTMLElement>('.apolo-box-expand');
            if (isPreview) expand?.remove();
            else if (!expand) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'apolo-box-options-btn apolo-box-expand';
                button.dataset.apoloExpand = id;
                button.setAttribute('aria-label', 'Enfocar canvas');
                button.title = 'Enfocar canvas';
                button.appendChild(createSvgIcon('focusIn', { size: 18 }));
                button.addEventListener('click', () => this.deps.focus.open(id, this.deps.getFocusHost()));
                el.appendChild(button);
            }

            if (isPreview) {
                if (existingHandle) existingHandle.remove();
                if (existingOptions) existingOptions.remove();

                const boxElements = this.deps.docSession.document.elements.filter(e => e.blockId === `space:${id}`);
                syncBoxPreviewSvg(el, id, boxElements, Math.round(boxWidth || 800), h, this.deps.docSession.document.boxes?.[id]);
            } else {
                const existingPreviewSvg = el.querySelector<HTMLElement>('.apolo-box-preview-svg');
                if (existingPreviewSvg) existingPreviewSvg.remove();

                // 1. Subtle top-right 3-dots button
                if (!existingOptions) {
                    const optBtn = document.createElement('button');
                    optBtn.className = 'apolo-box-options-btn';
                    optBtn.type = 'button';
                    optBtn.dataset.apoloBoxId = id;
                    optBtn.setAttribute('aria-label', 'Opciones del espacio');
                    optBtn.appendChild(createDotsIcon());
                    el.appendChild(optBtn);
                }

                // 2. 44px touch-target bottom resize handle
                if (!existingHandle) {
                    const handle = document.createElement('div');
                    handle.className = 'apolo-box-handle';
                    handle.dataset.apoloHandleId = id;
                    handle.setAttribute('role', 'button');
                    handle.setAttribute('aria-label', 'Redimensionar caja de dibujo');

                    const bar = document.createElement('div');
                    bar.className = 'apolo-box-handle-bar';
                    handle.appendChild(bar);
                    el.appendChild(handle);
                }
            }
        }
    }

    async insertCanvas(heightOverride?: number): Promise<string> {
        if (this.deps.focus.view) return '';
        let boxId = '';
        const existingEditorContent = this.deps.editor ? this.deps.editor.getValue() : '';
        do {
            boxId = 'c_' + Math.random().toString(36).slice(2, 8);
        } while (
            this.deps.docSession.document.boxes?.[boxId]
            || (existingEditorContent && existingEditorContent.includes(boxId))
        );
        const defHeight = heightOverride ?? this.deps.options.defaultBoxHeight ?? 120;
        const defGridStyle = this.deps.options.defaultBoxGridStyle ?? 'dots';
        const defGridDensity = this.deps.options.defaultBoxGridDensity ?? 32;
        const defBorder = this.deps.options.defaultBoxBorderOutline ?? false;
        const defBgTheme = this.deps.options.defaultBoxBgTheme ?? 'default';
        const defAccent = this.deps.options.defaultBoxAccentColor ?? 'purple';
        const defCustomBg = this.deps.options.defaultBoxCustomBgColor ?? '';

        // 1. Register box metadata in sidecar and memory BEFORE editor mutations
        this.deps.docSession.registerBox(boxId, {
            height: defHeight,
            gridVisible: defGridStyle !== 'none',
            gridStyle: defGridStyle,
            bgTheme: defBgTheme,
            customBgColor: defCustomBg || undefined,
            accentColor: defAccent,
            gridDensity: defGridDensity,
            borderOutline: defBorder,
        });
        this.deps.boxRegistry.setHeight(boxId, defHeight);
        this.deps.boxRegistry.setGridVisible(boxId, defGridStyle !== 'none');
        this.deps.boxRegistry.setGridStyle(boxId, defGridStyle);
        this.deps.boxRegistry.setBgTheme(boxId, defBgTheme);
        if (defCustomBg) this.deps.boxRegistry.setCustomBgColor(boxId, defCustomBg);
        this.deps.boxRegistry.setAccentColor(boxId, defAccent);
        this.deps.boxRegistry.setGridDensity(boxId, defGridDensity);
        this.deps.boxRegistry.setBorderOutline(boxId, defBorder);

        // 2. Insert into Markdown (clearing any existing freehand ink above/at end of note)
        if (this.deps.editor) {
            const cursor = this.deps.editor.getCursor?.();
            const content = this.deps.editor.getValue();
            const cursorLine = cursor ? cursor.line : undefined;
            const minLine = this.deps.editorAdapter.computeMinLineBelowFreehandInk(content, this.deps.getEditorHost(), cursorLine);
            const { updatedContent, insertedLine } = insertCanvasIntoMarkdown(
                content,
                boxId,
                defHeight,
                cursorLine,
                minLine > 0 ? { minLine } : undefined,
            );

            if (updatedContent !== content) {
                this.deps.editor.setValue(updatedContent);
                // Move cursor to line after the new canvas box so Live Preview replaces the block immediately
                try {
                    this.deps.editor.setCursor({ line: Math.min(insertedLine + 1, updatedContent.split('\n').length - 1), ch: 0 });
                } catch { /* best effort */ }
                this.requestCmMeasure();
            }
        } else {
            const currentContent = await this.deps.options.app.vault.cachedRead(this.deps.file);
            const minLine = this.deps.editorAdapter.computeMinLineBelowFreehandInk(currentContent, this.deps.getEditorHost());
            await this.deps.options.app.vault.process(this.deps.file, (content) => {
                const res = insertCanvasIntoMarkdown(
                    content,
                    boxId,
                    defHeight,
                    undefined,
                    minLine > 0 ? { minLine } : undefined,
                );
                return res.updatedContent;
            });
        }

        // 3. Clear cache and rebuild index
        this.deps.editorAdapter.blockPositionCache.clear();
        this.deps.docSession.rebuildIndex(this.deps.getDocHost());
        this.deps.docSession.persistSoon(this.deps.getDocHost());

        // 4. Activate pen tool
        this.deps.tools.setPenEnabled(true);
        this.deps.tools.setTool('pen');

        // Scroll to the new box and apply fluid entrance animation
        window.setTimeout(() => {
            const boxEl = this.findSpaceElementById(boxId);
            if (boxEl) {
                boxEl.classList.add('apolo-box-enter');
                boxEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        }, 80);

        this.deps.ui.toast?.show('Canvas insertado');
        return boxId;
    }

    restoreRegistry(): void {
        if (this.deps.docSession.document.boxes) {
            for (const [id, meta] of Object.entries(this.deps.docSession.document.boxes)) {
                this.deps.boxRegistry.setHeight(id, meta.height);
                if (meta.gridVisible !== undefined) this.deps.boxRegistry.setGridVisible(id, meta.gridVisible);
                if (meta.gridStyle !== undefined) this.deps.boxRegistry.setGridStyle(id, meta.gridStyle);
                if (meta.bgTheme !== undefined) this.deps.boxRegistry.setBgTheme(id, meta.bgTheme);
                if (meta.customBgColor !== undefined) this.deps.boxRegistry.setCustomBgColor(id, meta.customBgColor);
                if (meta.accentColor !== undefined) this.deps.boxRegistry.setAccentColor(id, meta.accentColor);
                if (meta.gridDensity !== undefined) this.deps.boxRegistry.setGridDensity(id, meta.gridDensity);
                if (meta.borderOutline !== undefined) this.deps.boxRegistry.setBorderOutline(id, meta.borderOutline);
                if (meta.snapToGrid !== undefined) this.deps.boxRegistry.setSnapActive(id, meta.snapToGrid);
            }
        }
    }

    queueSpaceMutation(mutation: SpaceMutation): void {
        this.deps.editorAdapter.queueSpaceMutation(mutation, 300, () => {
            void this.flushSpaceMutations();
        });
    }

    async flushSpaceMutations(): Promise<void> {
        await this.deps.editorAdapter.flushSpaceMutations(this.deps.editor, this.deps.options.app, this.deps.file);
    }
}
