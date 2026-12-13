import type { TFile } from 'obsidian';
import type { ToolbarSlot, ToolType } from '../../core/types.ts';
import { getLinearPathNodes, linearPathHit, findClosestLinearSegment, getShapePlugin } from '../shapes/index.ts';
import type { FocusSession } from '../focus/FocusSession.ts';
import type { DocumentSession, DocumentSessionHost } from '../document/DocumentSession.ts';
import type { EditorAdapter, EditorAdapterHost } from '../editor/EditorAdapter.ts';
import { Toolbar } from '../../ui/Toolbar.ts';
import { ToolEstuche } from '../../ui/ToolEstuche.ts';
import { LassoMenu } from '../../ui/LassoMenu.ts';
import { BoxMenu } from '../../ui/BoxMenu.ts';
import { ZoomPill } from '../../ui/ZoomPill.ts';
import { Toast } from '../../ui/Toast.ts';
import { PopoverController } from '../../ui/kit/index.ts';
import type { CanvasControllerOptions } from '../CanvasOptions.ts';
import type { ToolController } from '../tools/ToolController.ts';
import type { BoxController } from '../boxes/BoxController.ts';
import type { DrawingSession } from '../input/DrawingSession.ts';
import type { ShapeInteraction } from '../shapes/ShapeInteraction.ts';
import type { CanvasNavigation } from '../camera/CanvasNavigation.ts';

interface CanvasUIPorts {
    readonly options: CanvasControllerOptions;
    getDocHost(): DocumentSessionHost;
    schedulePaint(): void;
    readonly file: TFile;
    getEditorHost(): EditorAdapterHost;
    readonly canvas: HTMLCanvasElement;
    shouldAcceptDrawingPointer(event: PointerEvent): boolean;
    readonly currentScrollLeft: number;
    readonly zoom: number;
    readonly currentScrollTop: number;
    isPenBarrelEvent(e: PointerEvent | MouseEvent): boolean;
    readonly tools: Pick<ToolController,
        | 'activeFavoriteIndex' | 'applyFavorite' | 'applyPenProfile' | 'applyThicknessPreset'
        | 'applyToolFavoritePreset' | 'createFavoriteProfile' | 'cycleActiveToolFavorite'
        | 'deleteToolFavoritePreset' | 'eraserMode' | 'eraserRadius' | 'favorites' | 'getToolFavorites'
        | 'isCurrentToolFavorited' | 'lassoMode' | 'penEnabled' | 'penProfileId' | 'pressureSensitivity'
        | 'renameFavoritePreset' | 'reorderToolFavorites' | 'saveFavoriteAt' | 'scribbleToErase'
        | 'selectColorSlot' | 'setColorCarousels' | 'setEraserMode' | 'setEraserRadius' | 'setInkColor'
        | 'setLassoMode' | 'setLineStyle' | 'setOnlyHighlighter' | 'setOpacity' | 'setPenEnabled'
        | 'setPressure' | 'setRegularize' | 'setScribble' | 'setShapeType' | 'setSmoothing' | 'setSnapGrid'
        | 'setStraightenLines' | 'setTool' | 'setWidth' | 'shapeType' | 'smoothing' | 'snapGrid'
        | 'straightenLines' | 'style' | 'switchFavoriteProfile' | 'toggleEraserMode' | 'toggleEstucheFavorites'
        | 'toggleFavorite' | 'toggleSyncFavoriteProfiles' | 'tool' | 'toolPalettes' | 'toolState'
        | 'updateShapeFillState' | 'updateToolPaletteColor'
    >;
    readonly docSession: Pick<DocumentSession,
        | 'applyStyleToSelection' | 'canRedo' | 'canUndo' | 'changeSelectionOrder' | 'copySelection'
        | 'deleteSelection' | 'duplicateSelection' | 'findShapeAtDocPoint' | 'findSnapPort'
        | 'getSelectedShape' | 'getSelectionDocBounds' | 'getShapeDocGeometry' | 'linkSelection'
        | 'performRedo' | 'performUndo' | 'selectOnly' | 'selection' | 'unlinkSelection'
    >;
    readonly focus: Pick<FocusSession, 'view'>;
    readonly boxes: Pick<BoxController,
        | 'clearBoxContent' | 'deleteBox' | 'findBoxOptionsButtonAt' | 'findSpaceElementsById'
        | 'fitBoxHeightToContent' | 'insertCanvas' | 'lastBoxOptionsTapAt' | 'syncBoxElements'
        | 'updateBoxProperty'
    >;
    readonly drawing: Pick<DrawingSession, 'activeStart' | 'hoverSnapPort' | 'isCtrlDown' | 'penBarrelPressed'>;
    readonly navigation: Pick<CanvasNavigation, 'resetView' | 'stepZoom'>;
    readonly editorAdapter: Pick<EditorAdapter, 'getContentGeometry'>;
    readonly shapes: Pick<ShapeInteraction, 'handleDrag'>;
}

/** Screen-space pick radius of shape control handles. */
const SHAPE_HANDLE_HIT_RADIUS_PX = 12;
export class CanvasUI {
    private readonly deps: CanvasUIPorts;

    constructor(deps: CanvasUIPorts) {
        this.deps = deps;
    }

    // UI Components
    readonly uiRoot = document.createElement('div');
    toolbar: Toolbar | null = null;
    estuche: ToolEstuche | null = null;
    lassoMenu: LassoMenu | null = null;
    zoomPill: ZoomPill | null = null;
    toast: Toast | null = null;
    boxMenu: BoxMenu | null = null;

    private readonly popoverController = new PopoverController();
    toolbarSlot: ToolbarSlot = 'tc';

    private mountUiRoot(): void {
        if (this.deps.options.readonly) return;
        this.uiRoot.className = 'apolo-ui';
        if (typeof document !== 'undefined' && document.body) {
            const existingRoots = document.body.querySelectorAll(':scope > .apolo-ui');
            for (let i = 0; i < existingRoots.length; i++) {
                const node = existingRoots[i];
                if (node !== this.uiRoot) {
                    node.remove();
                }
            }
            if (!this.uiRoot.parentElement) {
                document.body.appendChild(this.uiRoot);
            }
        }
    }

    isAnyMenuOpen(): boolean {
        return Boolean(
            this.estuche?.isOpen() ||
            this.boxMenu?.isOpen() ||
            this.lassoMenu?.isOpen()
        );
    }

    private initToolbar(): void {
        this.toolbar = new Toolbar({
            slot: this.toolbarSlot,
            penEnabled: this.deps.tools.penEnabled,
            activeTool: this.deps.tools.tool,
            activeShape: this.deps.tools.shapeType,
            activeColor: this.deps.tools.style.color,
            activeWidth: this.deps.tools.style.width,
            activeProfileId: this.deps.tools.penProfileId,
            activeFavoriteIndex: this.deps.tools.activeFavoriteIndex,
            favorites: this.deps.tools.favorites,
            toolPalettes: this.deps.tools.toolPalettes,
            snapGrid: this.deps.tools.snapGrid,
            canUndo: this.deps.docSession.canUndo(),
            canRedo: this.deps.docSession.canRedo(),
            eraserRadius: this.deps.tools.eraserRadius,
            eraserMode: this.deps.tools.eraserMode,
            onCycleFavorite: (_tool) => {
                this.deps.tools.cycleActiveToolFavorite();
            },
            onToggleEstucheFavorites: (tool) => {
                this.deps.tools.toggleEstucheFavorites(tool);
            },
            onSlotChange: (slot) => {
                this.toolbarSlot = slot;
                this.deps.focus.view?.setSlot(slot);
                this.estuche?.updateState({ slot });
                this.deps.options.onToolbarSlotChange?.(slot);
            },
            onToggleKeyboardMode: () => {
                this.deps.tools.setPenEnabled(!this.deps.tools.penEnabled);
            },
            onSelectTool: (tool) => {
                this.estuche?.close();
                this.deps.tools.setTool(tool);
            },
            onToggleEraserMode: () => {
                this.deps.tools.toggleEraserMode();
            },
            onToggleEstuche: (tool) => {
                if (this.estuche?.isOpen()) {
                    this.estuche.close();
                } else {
                    this.estuche?.open(this.buildEstucheState(tool, false), this.toolbar?.getToolButton(tool));
                }
            },
            onUndo: () => this.deps.docSession.performUndo(this.deps.getDocHost()),
            onRedo: () => this.deps.docSession.performRedo(this.deps.getDocHost()),
            onSelectFavorite: (index) => this.deps.tools.selectColorSlot(index),
            onChangeColor: (color) => this.deps.tools.setInkColor(color),
            onUpdatePaletteColor: (toolKey, slotIdx, newColor, opacity) => {
                this.deps.tools.updateToolPaletteColor(toolKey, slotIdx, newColor, opacity);
            },
            onSelectThickness: (preset) => this.deps.tools.applyThicknessPreset(preset),
            onToggleSnapGrid: () => {
                this.deps.tools.setSnapGrid(!this.deps.tools.snapGrid);
                this.estuche?.updateState({ snapGrid: this.deps.tools.snapGrid });
                this.toast?.show(this.deps.tools.snapGrid ? 'Cuadrícula magnética: Activada' : 'Cuadrícula magnética: Desactivada');
                this.deps.boxes.syncBoxElements();
            },
            onInsertCanvas: () => {
                void this.deps.boxes.insertCanvas();
            },
        }, this.uiRoot);
    }

    buildEstucheState(tool: ToolType = this.deps.tools.tool, showingFavorites?: boolean): any {
        const isFavTool = tool === 'pen' || tool === 'highlighter' || tool === 'shape';
        return {
            tool,
            slot: this.toolbarSlot,
            color: this.deps.tools.style.color,
            width: this.deps.tools.style.width,
            profileId: this.deps.tools.penProfileId,
            smoothing: this.deps.tools.smoothing,
            pressureSensitivity: this.deps.tools.pressureSensitivity,
            opacity: isFavTool && (this.deps.tools.toolState as any)[tool]?.opacity !== undefined ? (this.deps.tools.toolState as any)[tool].opacity : this.deps.tools.style.opacity,
            lineStyle: this.deps.tools.style.pattern,
            pattern: this.deps.tools.style.pattern,
            favorites: isFavTool ? this.deps.tools.getToolFavorites(tool) : this.deps.tools.favorites,
            isCurrentFavorite: isFavTool ? this.deps.tools.isCurrentToolFavorited() : false,
            ...(showingFavorites !== undefined ? { showingFavorites } : {}),
            strokeFavoriteProfiles: this.deps.tools.toolState.strokeFavoriteProfiles,
            activeStrokeProfileId: this.deps.tools.toolState.activeStrokeProfileId,
            shapeFavoriteProfiles: this.deps.tools.toolState.shapeFavoriteProfiles,
            activeShapeProfileId: this.deps.tools.toolState.activeShapeProfileId,
            syncFavoriteProfiles: this.deps.tools.toolState.syncFavoriteProfiles,
            eraserMode: this.deps.tools.eraserMode,
            eraserRadius: this.deps.tools.eraserRadius,
            scribbleToErase: this.deps.tools.scribbleToErase,
            lassoMode: this.deps.tools.lassoMode,
            shapeType: this.deps.tools.shapeType,
            snapGrid: this.deps.tools.snapGrid,
            straightenLines: this.deps.tools.straightenLines,
            onlyHighlighter: this.deps.tools.toolState.eraser.onlyHighlighter,
            regularize: this.deps.tools.toolState.shape.regularize,
            fillEnabled: this.deps.tools.toolState.shape.fillEnabled,
            fillColor: this.deps.tools.toolState.shape.fillColor,
            fillPattern: this.deps.tools.toolState.shape.fillPattern,
            fillDensity: this.deps.tools.toolState.shape.fillDensity,
            fillOpacity: this.deps.tools.toolState.shape.fillOpacity,
            colorCarousels: this.deps.tools.toolState.colorCarousels,
        };
    }

    private initEstuche(): void {
        this.estuche = new ToolEstuche(
            this.buildEstucheState(this.deps.tools.tool),
            {
                onSelectProfile: (profileId) => this.deps.tools.applyPenProfile(profileId),
                onChangeColor: (color) => this.deps.tools.setInkColor(color),
                onUpdateColorCarousels: (carousels) => this.deps.tools.setColorCarousels(carousels),
                onChangeWidth: (width) => this.deps.tools.setWidth(width),
                onChangeOpacity: (opacity) => this.deps.tools.setOpacity(opacity),
                onChangeSmoothing: (smoothing) => this.deps.tools.setSmoothing(smoothing),
                onChangePressure: (pressure) => this.deps.tools.setPressure(pressure),
                onChangeLineStyle: (pattern) => this.deps.tools.setLineStyle(pattern),
                onUseFavorite: (index) => this.deps.tools.applyFavorite(index),
                onSaveFavorite: (index) => this.deps.tools.saveFavoriteAt(index),
                onToggleFavorite: () => this.deps.tools.toggleFavorite(),
                onApplyFavorite: (preset) => this.deps.tools.applyToolFavoritePreset(preset),
                onDeleteFavorite: (presetId) => this.deps.tools.deleteToolFavoritePreset(presetId),
                onReorderFavorites: (fromIndex, toIndex) => this.deps.tools.reorderToolFavorites(fromIndex, toIndex),
                onRenameFavorite: (presetId, newName) => this.deps.tools.renameFavoritePreset(presetId, newName),
                onSwitchProfile: (profileId) => this.deps.tools.switchFavoriteProfile(profileId),
                onCreateProfile: (name) => this.deps.tools.createFavoriteProfile(name),
                onToggleSyncProfiles: (sync) => this.deps.tools.toggleSyncFavoriteProfiles(sync),
                onSelectEraserMode: (mode) => {
                    this.deps.tools.setEraserMode(mode);
                },
                onChangeEraserRadius: (radius) => this.deps.tools.setEraserRadius(radius),
                onToggleScribble: (enabled) => this.deps.tools.setScribble(enabled),
                onToggleOnlyHighlighter: (enabled) => this.deps.tools.setOnlyHighlighter(enabled),
                onSelectLassoMode: (mode) => this.deps.tools.setLassoMode(mode),
                onSelectShapeType: (shapeType) => this.deps.tools.setShapeType(shapeType),
                onToggleSnapGrid: (enabled) => this.deps.tools.setSnapGrid(enabled),
                onToggleRegularize: (enabled) => this.deps.tools.setRegularize(enabled),
                onToggleFillEnabled: (enabled) => this.deps.tools.updateShapeFillState({ fillEnabled: enabled }),
                onChangeFillColor: (color) => this.deps.tools.updateShapeFillState({ fillColor: color }),
                onChangeFillPattern: (pattern) => this.deps.tools.updateShapeFillState({ fillPattern: pattern }, { fillEnabled: true, fillPattern: pattern }),
                onChangeFillDensity: (density) => this.deps.tools.updateShapeFillState({ fillDensity: density }),
                onChangeFillOpacity: (opacity) => this.deps.tools.updateShapeFillState({ fillOpacity: opacity }),
                onToggleStraighten: (enabled) => {
                    this.deps.tools.setStraightenLines(enabled);
                    this.deps.options.onToggleStraighten?.(enabled);
                },
                onClose: () => undefined,
            },
            this.uiRoot,
            this.popoverController,
        );
    }

    private initLassoMenu(): void {
        this.lassoMenu = new LassoMenu({
            onCopy: () => {
                this.deps.docSession.copySelection();
                this.toast?.show(`${this.deps.docSession.selection.length} elemento(s) copiado(s)`);
            },
            onPaste: () => this.deps.docSession.duplicateSelection(this.deps.getDocHost()),
            onLink: () => {
                void import('../../ui/LinkSuggestModal.ts').then(({ LinkSuggestModal }) => {
                    new LinkSuggestModal(this.deps.options.app, (target) => {
                        this.deps.docSession.linkSelection(target, this.deps.getDocHost());
                    }).open();
                });
            },
            onBringToFront: () => this.deps.docSession.changeSelectionOrder(true, this.deps.getDocHost()),
            onSendToBack: () => this.deps.docSession.changeSelectionOrder(false, this.deps.getDocHost()),
            onDelete: () => this.deps.docSession.deleteSelection(this.deps.getDocHost()),
            onApplyColor: (color) => this.deps.docSession.applyStyleToSelection({ color }, this.deps.getDocHost()),
            onApplyWidth: (width) => this.deps.docSession.applyStyleToSelection({ width }, this.deps.getDocHost()),
            onApplyPattern: (pattern) => this.deps.docSession.applyStyleToSelection({ pattern }, this.deps.getDocHost()),
            onOpenLinkedNote: (target) => {
                this.deps.options.app.workspace.openLinkText(target, this.deps.file.path);
            },
            onUnlink: () => this.deps.docSession.unlinkSelection(this.deps.getDocHost()),
            onDeselect: () => {
                this.deps.docSession.selectOnly();
                this.lassoMenu?.hide();
                this.deps.schedulePaint();
            },
        }, this.uiRoot);
    }

    private initZoomPill(): void {
        this.zoomPill = new ZoomPill({
            onZoomIn: () => this.deps.navigation.stepZoom(1),
            onZoomOut: () => this.deps.navigation.stepZoom(-1),
            onZoomFit: () => this.deps.navigation.resetView(),
        }, this.uiRoot);
    }

    private initBoxMenu(): void {
        this.boxMenu = new BoxMenu({
            onSetGridStyle: (boxId, style) => {
                this.deps.boxes.updateBoxProperty(boxId, 'gridStyle', style);
                this.toast?.show(`Rejilla: ${style === 'dots' ? 'Puntos' : style === 'grid' ? 'Cuadrícula' : style === 'ruled' ? 'Rayas' : 'En blanco'}`);
            },
            onSetBgTheme: (boxId, theme) => {
                this.deps.boxes.updateBoxProperty(boxId, 'bgTheme', theme);
                this.toast?.show('Fondo actualizado');
            },
            onSetAccentColor: (boxId, accent) => {
                this.deps.boxes.updateBoxProperty(boxId, 'accentColor', accent);
                this.toast?.show('Acento lateral actualizado');
            },
            onSetGridDensity: (boxId, density) => {
                this.deps.boxes.updateBoxProperty(boxId, 'gridDensity', density);
                const { width: contentWidth } = this.deps.editorAdapter.getContentGeometry(this.deps.getEditorHost());
                if (contentWidth > 0 && density > 0) {
                    const stepPx = Math.round((contentWidth / density) * 100) / 100;
                    for (const el of this.deps.boxes.findSpaceElementsById(boxId)) {
                        el.style.setProperty('--apolo-grid-step', `${stepPx}px`);
                    }
                }
                this.toast?.show(`Espaciado: ${density === 40 ? 'Fino' : density === 32 ? 'Normal' : 'Amplio'}`);
            },
            onToggleBorderOutline: (boxId, outline) => {
                this.deps.boxes.updateBoxProperty(boxId, 'borderOutline', outline);
                this.toast?.show(outline ? 'Contorno 1px activado' : 'Contorno 1px desactivado');
            },
            onFitHeight: (boxId) => {
                this.deps.boxes.fitBoxHeightToContent(boxId);
            },
            onClearContent: (boxId) => {
                this.deps.boxes.clearBoxContent(boxId);
            },
            onDeleteBox: (boxId) => {
                this.deps.boxes.deleteBox(boxId);
            },
            onExportSvg: () => {
                this.toast?.show('Exportación SVGcompanion disponible en paso d');
            },
        }, this.uiRoot, this.popoverController);
    }

    public getEstuche(): ToolEstuche | null {
        return this.estuche;
    }

    private isEventInOverlayOrMenuButton(event: PointerEvent | TouchEvent): boolean {
        if (this.deps.focus.view?.settings.contains(event.target as Node)) return true;
        const target = event.target;
        if (target instanceof Node) {
            if (
                this.toolbar?.container.contains(target) ||
                this.estuche?.container.contains(target) ||
                this.lassoMenu?.container.contains(target) ||
                this.zoomPill?.container.contains(target) ||
                this.boxMenu?.container.contains(target)
            ) {
                return true;
            }
            const targetEl = typeof (target as any).closest === 'function' ? (target as Element) : null;
            if (targetEl?.closest?.('.apolo-box-options-btn, .apolo-tool-btn')) {
                return true;
            }
        }
        const pe = event as PointerEvent;
        const te = event as TouchEvent;
        const touch = te.touches?.[0] ?? te.changedTouches?.[0];
        const clientX = typeof pe.clientX === 'number' ? pe.clientX : touch?.clientX;
        const clientY = typeof pe.clientY === 'number' ? pe.clientY : touch?.clientY;

        if (typeof clientX === 'number' && typeof clientY === 'number') {
            if (this.deps.boxes.findBoxOptionsButtonAt(clientX, clientY)) {
                return true;
            }
            if (typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function') {
                const hits = document.elementsFromPoint(clientX, clientY);
                for (const el of hits) {
                    if (
                        this.toolbar?.container.contains(el) ||
                        this.estuche?.container.contains(el) ||
                        this.estuche?.containsTarget(el) ||
                        this.lassoMenu?.container.contains(el) ||
                        this.zoomPill?.container.contains(el) ||
                        this.boxMenu?.container.contains(el) ||
                        Boolean((el as Element).closest?.('.color-picker-popover, .apolo-thickness-popover, .apolo-popover-shell, .apolo-estuche-popover'))
                    ) {
                        return true;
                    }
                    if (
                        el.classList?.contains('apolo-box-options-btn') ||
                        el.classList?.contains('apolo-tool-btn') ||
                        Boolean((el as Element).closest?.('.apolo-box-options-btn, .apolo-tool-btn'))
                    ) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    readonly onDocumentPointerDown = (event: PointerEvent): void => {
        if (!(event.target instanceof Node)) return;
        if (this.isEventInOverlayOrMenuButton(event)) {
            return;
        }
        this.estuche?.close();
        this.boxMenu?.hide();
    };

    readonly onDocumentTouchStart = (event: TouchEvent): void => {
        if (!(event.target instanceof Node)) return;
        if (this.isEventInOverlayOrMenuButton(event)) {
            return;
        }
        this.estuche?.close();
        if (Date.now() - this.deps.boxes.lastBoxOptionsTapAt >= 300) {
            this.boxMenu?.hide();
        }
    };

    updateCursor(event: PointerEvent): void {
        if (!this.deps.tools.penEnabled) {
            this.deps.canvas.style.cursor = '';
            if (this.deps.drawing.hoverSnapPort) {
                this.deps.drawing.hoverSnapPort = null;
                this.deps.schedulePaint();
            }
            return;
        }

        const isForbidden = !this.deps.shouldAcceptDrawingPointer(event);
        if (isForbidden) {
            this.deps.canvas.style.cursor = 'not-allowed';
            if (this.deps.drawing.hoverSnapPort) {
                this.deps.drawing.hoverSnapPort = null;
                this.deps.schedulePaint();
            }
            return;
        }

        const rect = this.deps.canvas.getBoundingClientRect();
        const docX = (event.clientX - rect.left + this.deps.currentScrollLeft) / this.deps.zoom;
        const docY = (event.clientY - rect.top + this.deps.currentScrollTop) / this.deps.zoom;

        const nextHoverSnap = !this.deps.drawing.activeStart && !this.deps.shapes.handleDrag && this.deps.tools.tool === 'shape' && !getShapePlugin(this.deps.tools.shapeType).isClosed
            ? this.deps.docSession.findSnapPort({ x: docX, y: docY }, this.deps.getDocHost())
            : null;
        if (
            nextHoverSnap?.elementId !== this.deps.drawing.hoverSnapPort?.elementId ||
            nextHoverSnap?.portId !== this.deps.drawing.hoverSnapPort?.portId
        ) {
            this.deps.drawing.hoverSnapPort = nextHoverSnap;
            this.deps.schedulePaint();
        }

        const barrelModifierActive = event.pointerType === 'pen' && (this.deps.drawing.penBarrelPressed || this.deps.isPenBarrelEvent(event));
        if (event.ctrlKey || event.metaKey || this.deps.drawing.isCtrlDown || barrelModifierActive) {
            let shape = this.deps.docSession.getSelectedShape();
            if (!shape || (shape.shapeType !== 'line' && shape.shapeType !== 'arrow')) {
                const hit = this.deps.docSession.findShapeAtDocPoint({ x: docX, y: docY }, 18, this.deps.getDocHost());
                if (hit && (hit.shapeType === 'line' || hit.shapeType === 'arrow')) {
                    shape = hit;
                }
            }
            if (shape && (shape.shapeType === 'line' || shape.shapeType === 'arrow')) {
                const geom = this.deps.docSession.getShapeDocGeometry(shape, this.deps.getDocHost());
                const hitRadius = (SHAPE_HANDLE_HIT_RADIUS_PX + 4) / this.deps.zoom;
                if (linearPathHit(geom, { x: docX, y: docY }, hitRadius)) {
                    const nodes = getLinearPathNodes(geom);
                    if (nodes.length >= 2) {
                        const segIdx = findClosestLinearSegment(geom, { x: docX, y: docY });
                        const pA = nodes[segIdx];
                        const pB = nodes[Math.min(segIdx + 1, nodes.length - 1)];
                        const isHorizontal = Math.abs(pA.y - pB.y) <= Math.abs(pA.x - pB.x);
                        this.deps.canvas.style.cursor = isHorizontal ? 'row-resize' : 'col-resize';
                        return;
                    }
                }
            }
        }

        this.deps.canvas.style.cursor = 'crosshair';
    }

    resetCursor(): void {
        this.deps.canvas.style.cursor = this.deps.tools.penEnabled ? 'crosshair' : '';
        if (this.deps.drawing.hoverSnapPort) {
            this.deps.drawing.hoverSnapPort = null;
            this.deps.schedulePaint();
        }
    }

    emitSelection(): void {
        const bounds = this.deps.docSession.getSelectionDocBounds(this.deps.getDocHost());
        this.deps.options.eventBus?.emit('selection:changed', this.deps.docSession.selection, bounds);
        if (this.deps.docSession.selection.length > 0 && bounds) {
            const anchorName = this.deps.docSession.selection[0].blockId ?? 'bloque 1';
            this.lassoMenu?.setSelection(
                this.deps.docSession.selection,
                bounds,
                anchorName,
                this.deps.zoom,
                this.deps.currentScrollLeft,
                this.deps.currentScrollTop,
            );
        } else {
            this.lassoMenu?.hide();
        }
    }

    setHighlighterMode(active: boolean): void {
        if (active) this.deps.canvas.classList.add('is-highlighter-mode');
        else this.deps.canvas.classList.remove('is-highlighter-mode');
    }

    setPenCursor(enabled: boolean): void {
        if (enabled) this.deps.canvas.style.cursor = 'crosshair';
        else this.resetCursor();
    }

    /** Shows or hides the floating toolbar and popovers while keeping the ink canvas mounted and visible. */
    setUiVisible(visible: boolean): void {
        this.uiRoot.style.display = visible ? '' : 'none';
        if (!visible) {
            this.estuche?.close();
            this.boxMenu?.hide();
            this.lassoMenu?.hide();
        }
    }

    mount(): void {
        this.mountUiRoot();

        this.toast = new Toast(this.uiRoot);
        this.initToolbar();
        this.initEstuche();
        this.initLassoMenu();
        this.initZoomPill();
        this.initBoxMenu();
    }

    destroy(): void {
        this.toolbar?.destroy();
        this.estuche?.destroy();
        this.lassoMenu?.destroy();
        this.zoomPill?.destroy();
        this.toast?.destroy();
        this.boxMenu?.destroy();
        this.popoverController.destroy();
        this.toolbar = null;
        this.estuche = null;
        this.lassoMenu = null;
        this.zoomPill = null;
        this.toast = null;
        this.boxMenu = null;
        this.uiRoot.replaceChildren();
        this.uiRoot.remove();
    }
}
