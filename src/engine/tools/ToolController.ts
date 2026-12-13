import type { Editor } from 'obsidian';
import type {
    EraserMode,
    FavoritableTool,
    LassoMode,
    PenFavorite,
    PenProfileId,
    ShapeType,
    StrokeStyle,
    ThicknessPreset,
    ToolType,
    WorkspaceToolState,
} from '../../core/types.ts';
import { DEFAULT_WORKSPACE_TOOL_STATE, cloneWorkspaceToolState } from '../../core/types.ts';
import type { FocusSession } from '../focus/FocusSession.ts';
import type { InkRenderer } from '../render/InkRenderer.ts';
import type { DocumentSession, DocumentSessionHost } from '../document/DocumentSession.ts';
import {
    findMatchingFavorite,
    getNextFavoritePreset,
    toggleFavoritePreset,
    removeFavoriteById,
    reorderFavorites,
    getActiveStrokeProfile,
    getActiveShapeProfile,
    syncLegacyFavoritesSlice,
    getCanonicalFavorites,
    setCanonicalFavorites,
    findMatchingProfile,
    switchStrokeProfile,
    switchShapeProfile,
    createStrokeProfile,
    createShapeProfile,
    renameStrokeProfile,
    deleteStrokeProfile,
    renameShapeProfile,
    deleteShapeProfile,
    renameFavoritePreset,
    type ToolFavoritePreset,
} from '../../ui/favorites/FavoritesStore.ts';
import { DEFAULT_FAVORITES, PEN_PROFILES } from '../../ui/theme.ts';
import type { CanvasControllerOptions } from '../CanvasOptions.ts';
import type { CanvasUI } from '../ui/CanvasUI.ts';
import type { DrawingSession } from '../input/DrawingSession.ts';

interface ToolControllerPorts {
    readonly docSession: Pick<DocumentSession, 'applyStyleToSelectedShapes' | 'selectOnly' | 'setSelectionRegularization'>;
    getDocHost(): DocumentSessionHost;
    readonly options: CanvasControllerOptions;
    schedulePaint(): void;
    updateLayerPointerEvents(): void;
    readonly editor: Editor | undefined;
    readonly ui: Pick<CanvasUI,
        | 'buildEstucheState' | 'estuche' | 'lassoMenu' | 'setHighlighterMode' | 'setPenCursor' | 'toast'
        | 'toolbar'
    >;
    readonly focus: Pick<FocusSession, 'view'>;
    readonly renderer: Pick<InkRenderer, 'renderDirty'>;
    readonly drawing: Pick<DrawingSession, 'hoverSnapPort'>;
}

export class ToolController {
    private readonly deps: ToolControllerPorts;

    constructor(deps: ToolControllerPorts) {
        this.deps = deps;
    }
    toolState!: WorkspaceToolState;
    tool: ToolType = 'pen';
    style!: StrokeStyle;
    shapeType: ShapeType = 'rect';
    penProfileId: PenProfileId = 'fountain';
    penEnabled!: boolean;
    shapeRecognition!: boolean;
    eraserMode: EraserMode = 'whole';
    eraserRadius = 18;
    scribbleToErase = true;
    lassoMode: LassoMode = 'free';
    snapGrid = false;
    gridDensity = 32;
    smoothing = 0.6;
    pressureSensitivity = 0.75;
    favorites!: PenFavorite[];
    activeFavoriteIndex = 0;
    toolPalettes!: Record<'pen' | 'highlighter' | 'shape', { colors: string[]; opacities: number[] }>;
    private activeColorSlots: Record<'pen' | 'highlighter' | 'shape', number> = {
        pen: 0,
        highlighter: 0,
        shape: 0,
    };
    suppressSelectionStyleSync = false;
    straightenLines = false;

    selectColorSlot(index: number): void {
        const paletteKey = this.tool === 'highlighter' ? 'highlighter' : (this.tool === 'shape' ? 'shape' : 'pen');
        this.activeColorSlots[paletteKey] = index;
        this.activeFavoriteIndex = index;
        this.toolState[paletteKey].activeSlotIndex = index;
        const color = this.toolPalettes[paletteKey]?.colors[index] ?? this.favorites[index]?.color ?? '#1F4FD8';
        if (paletteKey === 'highlighter') {
            const op = (this.toolPalettes.highlighter.opacities[index] ?? 75) / 100;
            this.style.opacity = op;
            this.toolState.highlighter.opacity = op;
        } else if (paletteKey === 'pen') {
            const op = (this.toolPalettes.pen.opacities[index] ?? 100) / 100;
            this.style.opacity = op;
            this.toolState.pen.opacity = op;
        } else if (paletteKey === 'shape') {
            const op = (this.toolPalettes.shape.opacities[index] ?? 100) / 100;
            this.style.opacity = op;
            this.toolState.shape.opacity = op;
            this.deps.docSession.applyStyleToSelectedShapes({ opacity: op, color }, this.deps.getDocHost());
        }
        this.setInkColor(color);
        // Note: strictly only changes ink color; does NOT alter current tool, profile, or width
    }

    updateToolPaletteColor(
        toolKey: 'pen' | 'highlighter' | 'shape',
        slotIdx: number,
        newColor: string,
        opacity: number
    ): void {
        if (!this.toolPalettes[toolKey]) return;
        this.toolPalettes[toolKey].colors[slotIdx] = newColor;
        this.toolPalettes[toolKey].opacities[slotIdx] = opacity;
        this.activeColorSlots[toolKey] = slotIdx;
        this.activeFavoriteIndex = slotIdx;

        this.toolState[toolKey].palette.colors[slotIdx] = newColor;
        this.toolState[toolKey].palette.opacities[slotIdx] = opacity;
        this.toolState[toolKey].activeSlotIndex = slotIdx;
        this.toolState[toolKey].color = newColor;
        const normOp = opacity > 1 ? opacity / 100 : Math.max(0, Math.min(1, opacity));
        this.toolState[toolKey].opacity = normOp;
        this.style.opacity = normOp;
        if (toolKey === 'shape') {
            this.deps.docSession.applyStyleToSelectedShapes({ opacity: normOp, color: newColor }, this.deps.getDocHost());
        }

        // Keep favorites in sync if pen palette changed
        if (toolKey === 'pen' && this.favorites[slotIdx]) {
            this.favorites[slotIdx].color = newColor;
            this.deps.options.onFavoritesChange?.(this.favorites);
        }

        this.deps.options.onToolPalettesChange?.(this.toolPalettes);
        this.setInkColor(newColor);
    }

    applyFavorite(index: number): void {
        const fav = this.favorites[index];
        if (!fav) return;
        this.activeFavoriteIndex = index;
        this.setTool(fav.profile === 'hlr' || fav.profile === 'hlf' ? 'highlighter' : 'pen');
        this.applyPenProfile(fav.profile);
        this.setInkColor(fav.color);
        this.setWidth(fav.width);
        this.deps.ui.toolbar?.setFavorites(this.favorites, this.activeFavoriteIndex);
        this.deps.ui.toast?.show(`Favorito ${index + 1} seleccionado`);
    }

    saveFavoriteAt(index: number): void {
        this.favorites[index] = {
            profile: this.penProfileId,
            color: this.style.color,
            width: this.style.width,
        };
        this.activeFavoriteIndex = index;
        this.deps.ui.toolbar?.setFavorites(this.favorites, this.activeFavoriteIndex);
        this.deps.options.onFavoritesChange?.(this.favorites);
        this.deps.ui.toast?.show(`Favorito ${index + 1} guardado`);
    }

    public getActiveToolFavorites(): ToolFavoritePreset[] {
        if (!this.toolState) return [];
        return getCanonicalFavorites(this.toolState, this.tool as FavoritableTool);
    }

    public getCurrentToolSlice(): any {
        if (this.tool === 'pen') {
            return {
                tool: 'pen',
                profileId: this.penProfileId,
                color: this.style.color,
                width: this.style.width,
                opacity: this.style.opacity ?? 1,
                pattern: this.style.pattern ?? 'solid',
                straightenLines: Boolean(this.straightenLines),
                smoothing: this.smoothing,
            };
        }
        if (this.tool === 'highlighter') {
            return {
                tool: 'highlighter',
                profileId: this.penProfileId === 'hlf' ? 'hlf' : 'hlr',
                color: this.style.color,
                width: this.style.width,
                opacity: this.style.opacity ?? 0.75,
                pattern: this.style.pattern ?? 'solid',
                straightenLines: Boolean(this.straightenLines),
            };
        }
        if (this.tool === 'shape') {
            return {
                tool: 'shape',
                shapeType: this.shapeType,
                color: this.style.color,
                width: this.style.width,
                opacity: this.style.opacity ?? 1,
                pattern: this.style.pattern ?? 'solid',
                fillEnabled: Boolean(this.toolState.shape.fillEnabled),
                fillColor: this.toolState.shape.fillColor,
                fillOpacity: this.toolState.shape.fillOpacity,
            };
        }
        return null;
    }

    public isCurrentToolFavorited(): boolean {
        const slice = this.getCurrentToolSlice();
        if (!slice) return false;
        const list = this.getActiveToolFavorites();
        return Boolean(findMatchingFavorite(list, slice));
    }

    public syncEstucheFavoriteState(): void {
        if (!this.deps.ui.estuche) return;
        const tool = this.tool;
        if (tool === 'pen' || tool === 'highlighter' || tool === 'shape') {
            const favorites = this.getActiveToolFavorites();
            const isCurrentFavorite = this.isCurrentToolFavorited();
            this.deps.ui.estuche.updateState({
                favorites,
                isCurrentFavorite,
                strokeFavoriteProfiles: this.toolState.strokeFavoriteProfiles,
                activeStrokeProfileId: this.toolState.activeStrokeProfileId,
                shapeFavoriteProfiles: this.toolState.shapeFavoriteProfiles,
                activeShapeProfileId: this.toolState.activeShapeProfileId,
                syncFavoriteProfiles: this.toolState.syncFavoriteProfiles,
            });
        }
    }

    public toggleFavorite(): void {
        const tool = this.tool;
        if (tool !== 'pen' && tool !== 'highlighter' && tool !== 'shape') return;
        const slice = this.getCurrentToolSlice();
        if (!slice) return;

        const currentList = this.getActiveToolFavorites();
        const result = toggleFavoritePreset(currentList, slice);
        setCanonicalFavorites(this.toolState, tool, result.updatedList);

        this.syncEstucheFavoriteState();
        this.notifyToolStateChange();
        this.deps.options.onToggleFavorite?.();
        if (result.added) {
            this.deps.ui.toast?.show('Guardado en favoritos');
        } else if (result.removedId) {
            this.deps.ui.toast?.show('Eliminado de favoritos');
        }
    }

    public applyToolFavoritePreset(preset: ToolFavoritePreset): void {
        // Arming a favorite configures the tool; it must not restyle a selected shape.
        this.suppressSelectionStyleSync = true;
        try {
            this.applyToolFavoritePresetInner(preset);
        } finally {
            this.suppressSelectionStyleSync = false;
        }
    }

    private applyToolFavoritePresetInner(preset: ToolFavoritePreset): void {
        if (this.tool !== preset.tool) this.setTool(preset.tool, false);

        if (preset.tool === 'pen' || preset.tool === 'highlighter') {
            const targetState = preset.tool === 'pen' ? this.toolState.pen : this.toolState.highlighter;
            this.applyPenProfile(preset.profileId);
            this.setInkColor(preset.color);
            this.setWidth(preset.width);
            if (preset.opacity !== undefined) {
                this.style.opacity = preset.opacity;
                targetState.opacity = preset.opacity;
            }
            if (preset.pattern) {
                this.style.pattern = preset.pattern;
                targetState.pattern = preset.pattern;
            }
            if (preset.straightenLines !== undefined) this.setStraightenLines(preset.straightenLines);
            if (preset.tool === 'pen' && preset.smoothing !== undefined) {
                this.smoothing = preset.smoothing;
                this.toolState.pen.smoothing = preset.smoothing;
            }
        } else if (preset.tool === 'shape') {
            this.shapeType = preset.shapeType;
            this.toolState.shape.shapeType = preset.shapeType;
            this.deps.ui.toolbar?.setShape(preset.shapeType);
            this.deps.ui.toolbar?.setTool('shape', preset.shapeType);
            this.setInkColor(preset.color);
            this.setWidth(preset.width);
            if (preset.opacity !== undefined) {
                this.style.opacity = preset.opacity;
                this.toolState.shape.opacity = preset.opacity;
            }
            if (preset.pattern) {
                this.style.pattern = preset.pattern;
                this.toolState.shape.pattern = preset.pattern;
            }
            if (preset.fillEnabled !== undefined) this.toolState.shape.fillEnabled = preset.fillEnabled;
            if (preset.fillColor !== undefined) this.toolState.shape.fillColor = preset.fillColor;
            if (preset.fillOpacity !== undefined) this.toolState.shape.fillOpacity = preset.fillOpacity;
            if (preset.fillPattern !== undefined) this.toolState.shape.fillPattern = preset.fillPattern;
            if (preset.fillDensity !== undefined) this.toolState.shape.fillDensity = preset.fillDensity;
            if (preset.regularize !== undefined) this.toolState.shape.regularize = preset.regularize;
        }

        this.deps.ui.toolbar?.setStyle(this.style.color, this.style.width, this.penProfileId);
        this.deps.ui.estuche?.updateState({
            tool: this.tool,
            color: this.style.color,
            width: this.style.width,
            profileId: this.penProfileId,
            pattern: this.style.pattern,
            lineStyle: this.style.pattern,
            straightenLines: this.straightenLines,
            shapeType: this.shapeType,
            ...(preset.tool === 'shape' ? {
                regularize: this.toolState.shape.regularize,
                fillEnabled: this.toolState.shape.fillEnabled,
                fillColor: this.toolState.shape.fillColor,
                fillPattern: this.toolState.shape.fillPattern,
                fillDensity: this.toolState.shape.fillDensity,
                fillOpacity: this.toolState.shape.fillOpacity,
            } : {}),
        });
        this.syncEstucheFavoriteState();
        this.deps.schedulePaint();
        this.notifyToolStateChange();
        this.deps.options.onApplyFavorite?.(preset);
    }

    private syncAndNotifyFavorites(): void {
        this.syncEstucheFavoriteState();
        this.notifyToolStateChange();
    }

    public deleteToolFavoritePreset(presetId: string): void {
        const tool = this.tool;
        if (tool !== 'pen' && tool !== 'highlighter' && tool !== 'shape') return;
        setCanonicalFavorites(this.toolState, tool, removeFavoriteById(this.getToolFavorites(tool), presetId));
        this.syncAndNotifyFavorites();
        this.deps.options.onDeleteFavorite?.(presetId);
        this.deps.ui.toast?.show('Favorito eliminado');
    }

    public reorderToolFavorites(fromIndex: number, toIndex: number): void {
        const tool = this.tool;
        if (tool !== 'pen' && tool !== 'highlighter' && tool !== 'shape') return;
        setCanonicalFavorites(this.toolState, tool, reorderFavorites(this.getToolFavorites(tool), fromIndex, toIndex));
        this.syncAndNotifyFavorites();
        this.deps.options.onReorderFavorites?.(fromIndex, toIndex);
    }

    public switchFavoriteProfile(profileId: string): void {
        if (this.tool === 'shape') switchShapeProfile(this.toolState, profileId);
        else switchStrokeProfile(this.toolState, profileId);
        this.syncAndNotifyFavorites();
    }

    public createFavoriteProfile(name: string): void {
        if (this.tool === 'shape') this.createShapeProfile(name);
        else this.createStrokeProfile(name);
    }

    public createStrokeProfile(name: string): void {
        createStrokeProfile(this.toolState, name);
        this.syncAndNotifyFavorites();
        this.deps.ui.toast?.show(`Perfil "${name}" creado`);
    }

    public createShapeProfile(name: string): void {
        createShapeProfile(this.toolState, name);
        this.syncAndNotifyFavorites();
        this.deps.ui.toast?.show(`Perfil "${name}" creado`);
    }

    public renameStrokeProfile(profileId: string, name: string): boolean {
        const ok = renameStrokeProfile(this.toolState, profileId, name);
        if (ok) this.syncAndNotifyFavorites();
        return ok;
    }

    public deleteStrokeProfile(profileId: string): boolean {
        const ok = deleteStrokeProfile(this.toolState, profileId);
        if (ok) this.syncAndNotifyFavorites();
        return ok;
    }

    public renameShapeProfile(profileId: string, name: string): boolean {
        const ok = renameShapeProfile(this.toolState, profileId, name);
        if (ok) this.syncAndNotifyFavorites();
        return ok;
    }

    public deleteShapeProfile(profileId: string): boolean {
        const ok = deleteShapeProfile(this.toolState, profileId);
        if (ok) this.syncAndNotifyFavorites();
        return ok;
    }

    public renameFavoritePreset(presetId: string, newName: string): boolean {
        const ok = renameFavoritePreset(this.toolState, this.tool as FavoritableTool, presetId, newName);
        if (ok) this.syncAndNotifyFavorites();
        return ok;
    }

    public toggleSyncFavoriteProfiles(sync: boolean): void {
        this.toolState.syncFavoriteProfiles = sync;
        if (sync) {
            const activeStroke = getActiveStrokeProfile(this.toolState);
            const currIdx = this.toolState.strokeFavoriteProfiles.findIndex(p => p.id === activeStroke.id);
            const matchingShape = findMatchingProfile(
                this.toolState.shapeFavoriteProfiles,
                activeStroke.id,
                activeStroke.name,
                currIdx,
            );
            if (matchingShape) this.toolState.activeShapeProfileId = matchingShape.id;
            syncLegacyFavoritesSlice(this.toolState);
        }
        this.syncAndNotifyFavorites();
        this.deps.ui.toast?.show(sync ? 'Perfiles sincronizados' : 'Perfiles independientes');
    }

    public getTool(): ToolType {
        return this.tool;
    }

    public getToolFavorites(tool: 'pen' | 'highlighter' | 'shape'): ToolFavoritePreset[] {
        return this.toolState ? getCanonicalFavorites(this.toolState, tool) : [];
    }

    public getActiveToolFavoritesCount(): number {
        const tool = this.tool;
        return (tool === 'pen' || tool === 'highlighter' || tool === 'shape') ? this.getToolFavorites(tool).length : 0;
    }

    public toggleEstucheFavorites(targetTool?: ToolType): void {
        const tool = targetTool || this.tool;
        if (tool !== 'pen' && tool !== 'highlighter' && tool !== 'shape') return;
        if (tool !== this.tool) this.setTool(tool);
        if (this.deps.ui.estuche?.isOpen()) {
            this.deps.ui.estuche.close();
        } else {
            this.deps.ui.estuche?.open(this.deps.ui.buildEstucheState(tool, true), this.deps.ui.toolbar?.getToolButton(tool));
        }
    }

    public cycleActiveToolFavorite(): boolean {
        const tool = this.tool;
        if (tool === 'eraser' || tool === 'lasso') {
            this.setTool('pen');
            this.deps.ui.toast?.show('Herramienta: Pluma');
            return true;
        }
        if (tool !== 'pen' && tool !== 'highlighter' && tool !== 'shape') return false;

        const profile = tool === 'shape' ? getActiveShapeProfile(this.toolState) : getActiveStrokeProfile(this.toolState);
        const list: ToolFavoritePreset[] = tool === 'shape'
            ? (profile as any).shape
            : (profile as any)[tool];

        if (!list || list.length === 0) {
            this.toggleEstucheFavorites();
            this.deps.ui.toast?.show(`${profile.name} · Sin favoritos guardados`);
            return false;
        }

        const next = getNextFavoritePreset(list, this.getCurrentToolSlice());
        if (!next) return false;

        this.applyToolFavoritePreset(next.preset);
        this.deps.ui.toast?.show(`${profile.name} · Favorito ${next.index + 1}/${list.length}`);
        return true;
    }

    public cycleActiveToolProfile(): boolean {
        const isShape = this.tool === 'shape';
        const profiles = isShape ? this.toolState.shapeFavoriteProfiles : this.toolState.strokeFavoriteProfiles;
        const activeId = isShape ? this.toolState.activeShapeProfileId : this.toolState.activeStrokeProfileId;
        if (!profiles || profiles.length === 0) return false;
        const currIdx = profiles.findIndex(p => p.id === activeId);
        const nextProfile = profiles[currIdx !== -1 ? (currIdx + 1) % profiles.length : 0];
        this.switchFavoriteProfile(nextProfile.id);
        this.deps.ui.toast?.show(`Perfil: ${nextProfile.name}`);
        return true;
    }

    applyThicknessPreset(preset: ThicknessPreset): void {
        if (this.tool === 'eraser') {
            const radii = { fine: 10, medium: 20, thick: 40 };
            this.eraserRadius = radii[preset];
            this.toolState.eraser.radius = this.eraserRadius;
            this.deps.ui.toolbar?.setThicknessValues(this.style.width, this.eraserRadius);
            this.deps.ui.estuche?.updateState({ eraserRadius: this.eraserRadius });
            const labels = {
                fine: 'Borrador fino (10 px)',
                medium: 'Borrador normal (20 px)',
                thick: 'Borrador grande (40 px)',
            };
            this.deps.ui.toast?.show(labels[preset]);
            this.notifyToolStateChange();
        } else if (this.tool === 'highlighter') {
            const widths = { fine: 12, medium: 20, thick: 32 };
            this.setWidth(widths[preset]);
            const labels = {
                fine: 'Resaltador fino (12 px)',
                medium: 'Resaltador normal (20 px)',
                thick: 'Resaltador grueso (32 px)',
            };
            this.deps.ui.toast?.show(labels[preset]);
        } else {
            // Pen / Bolígrafo: 3 grosores rápidos predefinidos (fino para letra pequeña, normal para texto, grueso para títulos)
            const widths = { fine: 1.8, medium: 3.2, thick: 6.0 };
            this.setWidth(widths[preset]);
            const labels = {
                fine: 'Grosor fino (letra pequeña - 1.8 px)',
                medium: 'Grosor normal (texto - 3.2 px)',
                thick: 'Grosor grueso (títulos - 6 px)',
            };
            this.deps.ui.toast?.show(labels[preset]);
        }
    }

    applyPenProfile(profileId: PenProfileId): void {
        const profile = PEN_PROFILES[profileId] || PEN_PROFILES.fountain;
        this.penProfileId = profileId;
        this.style.opacity = profile.op;
        this.style.lineCap = profile.cap;
        this.style.pattern = profile.dash ? 'dashed' : 'solid';

        if (profileId === 'hlr' || profileId === 'hlf') {
            this.tool = 'highlighter';
            this.toolState.activeTool = 'highlighter';
            this.toolState.highlighter.profileId = profileId;
            this.toolState.highlighter.opacity = profile.op;
            this.toolState.highlighter.pattern = this.style.pattern;
            this.style.isHighlighter = true;
            this.deps.ui.setHighlighterMode(true);
        } else {
            this.tool = 'pen';
            this.toolState.activeTool = 'pen';
            this.toolState.pen.profileId = profileId;
            this.toolState.pen.opacity = profile.op;
            this.toolState.pen.pattern = this.style.pattern;
            this.style.isHighlighter = false;
            this.deps.ui.setHighlighterMode(false);
        }

        this.deps.ui.toolbar?.setTool(this.tool, this.shapeType);
        this.deps.ui.toolbar?.setStyle(this.style.color, this.style.width, this.penProfileId);
        this.deps.ui.estuche?.updateState({
            tool: this.tool,
            profileId: this.penProfileId,
            width: this.style.width,
            lineStyle: this.style.pattern,
            pattern: this.style.pattern,
            straightenLines: this.straightenLines,
        });
        this.syncEstucheFavoriteState();
        this.deps.options.eventBus?.emit('tool:changed', this.tool, this.shapeType);
        this.deps.options.eventBus?.emit('style:changed', this.style, this.penProfileId);
        this.deps.schedulePaint();
        this.notifyToolStateChange();
    }

    setInkColor(color: string): void {
        this.style.color = color;
        if (this.tool === 'pen') {
            this.toolState.pen.color = color;
        } else if (this.tool === 'highlighter') {
            this.toolState.highlighter.color = color;
        } else if (this.tool === 'shape') {
            this.toolState.shape.color = color;
        }
        this.deps.docSession.applyStyleToSelectedShapes({ color }, this.deps.getDocHost());
        this.deps.ui.toolbar?.setStyle(color, this.style.width, this.penProfileId);
        this.deps.ui.estuche?.updateState({ color });
        this.syncEstucheFavoriteState();
        this.deps.options.eventBus?.emit('style:changed', { color });
        this.deps.schedulePaint();
        this.notifyToolStateChange();
    }

    setWidth(width: number): void {
        this.style.width = width;
        if (this.tool === 'pen') {
            this.toolState.pen.width = width;
        } else if (this.tool === 'highlighter') {
            this.toolState.highlighter.width = width;
        } else if (this.tool === 'shape') {
            this.toolState.shape.width = width;
        }
        this.deps.docSession.applyStyleToSelectedShapes({ width }, this.deps.getDocHost());
        this.deps.ui.toolbar?.setStyle(this.style.color, width, this.penProfileId);
        this.deps.ui.estuche?.updateState({ width });
        this.syncEstucheFavoriteState();
        this.deps.options.eventBus?.emit('style:changed', { width });
        this.deps.schedulePaint();
        this.notifyToolStateChange();
    }

    setStraightenLines(enabled: boolean): void {
        this.straightenLines = enabled;
        if (this.tool === 'pen') {
            this.toolState.pen.straightenLines = enabled;
        } else if (this.tool === 'highlighter') {
            this.toolState.highlighter.straightenLines = enabled;
        }
        this.deps.ui.estuche?.updateState({ straightenLines: enabled });
        this.syncEstucheFavoriteState();
        this.deps.options.eventBus?.emit('straighten:changed', enabled);
        this.notifyToolStateChange();
    }

    getStraightenLines(): boolean {
        return this.straightenLines;
    }

    getToolState(): WorkspaceToolState {
        return cloneWorkspaceToolState(this.toolState);
    }

    applyWorkspaceToolState(state: WorkspaceToolState, updateUi = true): void {
        this.toolState = cloneWorkspaceToolState(state);
        this.penEnabled = !!this.deps.focus.view || state.penEnabled;
        this.snapGrid = state.snapGrid;
        this.toolPalettes = {
            pen: { colors: [...state.pen.palette.colors], opacities: [...state.pen.palette.opacities] },
            highlighter: { colors: [...state.highlighter.palette.colors], opacities: [...state.highlighter.palette.opacities] },
            shape: { colors: [...state.shape.palette.colors], opacities: [...state.shape.palette.opacities] },
        };
        this.activeColorSlots = {
            pen: state.pen.activeSlotIndex,
            highlighter: state.highlighter.activeSlotIndex,
            shape: state.shape.activeSlotIndex,
        };

        this.eraserMode = state.eraser.mode;
        this.eraserRadius = state.eraser.radius;
        this.scribbleToErase = state.eraser.scribbleToErase;
        this.lassoMode = state.lasso.mode;
        this.shapeType = state.shape.shapeType;

        this.setTool(state.activeTool, false);

        if (updateUi) {
            this.deps.ui.toolbar?.setToolPalettes(this.toolPalettes);
            this.deps.ui.toolbar?.setPenEnabled(this.penEnabled);
            this.deps.ui.toolbar?.setSnapGrid(this.snapGrid);
            this.deps.ui.toolbar?.setEraserMode(this.eraserMode);
            this.deps.ui.toolbar?.setShape(this.shapeType);
            this.deps.ui.toolbar?.setTool(this.tool, this.shapeType);
            this.deps.ui.toolbar?.setStyle(this.style.color, this.style.width, this.penProfileId);
            this.deps.ui.toolbar?.setThicknessValues(this.style.width, this.eraserRadius);
            this.deps.ui.estuche?.updateState(this.deps.ui.buildEstucheState(this.tool));
            this.syncEstucheFavoriteState();
            this.deps.updateLayerPointerEvents();
        }
        this.deps.renderer.renderDirty = true;
        this.deps.schedulePaint();
    }

    notifyToolStateChange(): void {
        this.deps.options.onToolStateChange?.(this.getToolState());
    }

    setColorCarousels(carousels: WorkspaceToolState['colorCarousels']): void {
        this.toolState.colorCarousels = carousels;
        this.notifyToolStateChange();
    }

    setOpacity(opacity: number): void {
        const norm = opacity > 1 ? opacity / 100 : Math.max(0, Math.min(1, opacity));
        this.style.opacity = norm;
        if (this.tool === 'pen') {
            this.toolState.pen.opacity = norm;
        } else if (this.tool === 'highlighter') {
            this.toolState.highlighter.opacity = norm;
        } else if (this.tool === 'shape') {
            this.toolState.shape.opacity = norm;
        }
        this.deps.docSession.applyStyleToSelectedShapes({ opacity: norm }, this.deps.getDocHost());
        this.deps.ui.estuche?.updateState({ opacity: norm });
        this.deps.renderer.renderDirty = true;
        this.deps.schedulePaint();
        this.notifyToolStateChange();
    }

    setSmoothing(smoothing: number): void {
        this.smoothing = smoothing;
        this.toolState.pen.smoothing = smoothing;
        this.syncEstucheFavoriteState();
        this.notifyToolStateChange();
    }

    setPressure(pressure: number): void {
        this.pressureSensitivity = pressure;
        this.deps.renderer.renderDirty = true;
        this.deps.schedulePaint();
    }

    setLineStyle(pattern: StrokeStyle['pattern']): void {
        this.style.pattern = pattern;
        if (this.tool === 'pen') {
            this.toolState.pen.pattern = pattern;
        } else if (this.tool === 'highlighter') {
            this.toolState.highlighter.pattern = pattern;
        } else if (this.tool === 'shape') {
            this.toolState.shape.pattern = pattern;
        }
        this.deps.docSession.applyStyleToSelectedShapes({ pattern }, this.deps.getDocHost());
        this.deps.ui.estuche?.updateState({ lineStyle: pattern, pattern });
        this.deps.options.eventBus?.emit('style:changed', { pattern });
        this.syncEstucheFavoriteState();
        this.deps.schedulePaint();
        this.notifyToolStateChange();
    }

    setEraserRadius(radius: number): void {
        this.eraserRadius = radius;
        this.toolState.eraser.radius = radius;
        this.deps.ui.toolbar?.setThicknessValues(this.style.width, this.eraserRadius);
        this.notifyToolStateChange();
    }

    setScribble(enabled: boolean): void {
        this.scribbleToErase = enabled;
        this.toolState.eraser.scribbleToErase = enabled;
        this.notifyToolStateChange();
    }

    setOnlyHighlighter(enabled: boolean): void {
        this.toolState.eraser.onlyHighlighter = enabled;
        this.notifyToolStateChange();
    }

    setLassoMode(mode: LassoMode): void {
        this.lassoMode = mode;
        this.toolState.lasso.mode = mode;
        this.notifyToolStateChange();
    }

    setShapeType(shapeType: ShapeType): void {
        this.shapeType = shapeType;
        this.toolState.shape.shapeType = shapeType;
        this.deps.drawing.hoverSnapPort = null;
        this.deps.ui.toolbar?.setShape(shapeType);
        this.deps.ui.toolbar?.setTool('shape', shapeType);
        this.syncEstucheFavoriteState();
        this.notifyToolStateChange();
        this.deps.schedulePaint();
    }

    setSnapGrid(enabled: boolean): void {
        this.snapGrid = enabled;
        this.toolState.snapGrid = enabled;
        this.deps.ui.toolbar?.setSnapGrid(enabled);
        this.deps.renderer.renderDirty = true;
        this.deps.schedulePaint();
        this.notifyToolStateChange();
    }

    setRegularize(enabled: boolean): void {
        this.toolState.shape.regularize = enabled;
        this.deps.ui.estuche?.updateState({ regularize: enabled });
        this.deps.docSession.setSelectionRegularization(enabled, this.deps.getDocHost());
        this.syncEstucheFavoriteState();
        this.notifyToolStateChange();
    }

    updateShapeFillState(
        patch: Partial<Pick<WorkspaceToolState['shape'], 'fillEnabled' | 'fillColor' | 'fillPattern' | 'fillDensity' | 'fillOpacity'>>,
        selectedPatch: Partial<Pick<WorkspaceToolState['shape'], 'fillEnabled' | 'fillColor' | 'fillPattern' | 'fillDensity' | 'fillOpacity'>> = patch,
    ): void {
        Object.assign(this.toolState.shape, patch);
        this.deps.docSession.applyStyleToSelectedShapes(selectedPatch, this.deps.getDocHost());
        this.deps.ui.estuche?.updateState(patch);
        this.syncEstucheFavoriteState();
        this.notifyToolStateChange();
    }

    setPenEnabled(enabled: boolean): void {
        if (this.deps.focus.view && !enabled) return;
        if (this.deps.options.readonly) return;
        this.penEnabled = enabled;
        this.toolState.penEnabled = enabled;
        this.deps.ui.setPenCursor(enabled);
        this.deps.updateLayerPointerEvents();
        this.deps.ui.toolbar?.setPenEnabled(enabled);
        this.deps.options.onPenEnabledChange?.(enabled);
        this.deps.options.eventBus?.emit('pen:changed', enabled);
        this.notifyToolStateChange();

        if (!enabled && this.deps.editor) {
            this.deps.ui.toast?.show('Modo teclado activo: toca el texto para editar');
            this.deps.editor.focus();
        } else if (enabled) {
            this.deps.ui.toast?.show('Modo lápiz activo');
        }
    }

    setShapeRecognition(enabled: boolean): void {
        this.shapeRecognition = enabled;
    }

    selectTool(tool: ToolType): void {
        if (!this.deps.options.readonly) this.setTool(tool);
    }

    setTool(tool: ToolType, notify = true): void {
        this.tool = tool;
        this.toolState.activeTool = tool;
        this.deps.drawing.hoverSnapPort = null;

        if (tool === 'pen') {
            const slice = this.toolState.pen;
            this.penProfileId = slice.profileId;
            const profile = PEN_PROFILES[slice.profileId] || PEN_PROFILES.fountain;
            this.style.color = slice.color;
            this.style.width = slice.width;
            this.style.opacity = slice.opacity;
            this.style.pattern = slice.pattern;
            this.style.lineCap = profile.cap;
            this.style.isHighlighter = false;
            this.smoothing = slice.smoothing;
            this.straightenLines = slice.straightenLines;
            this.deps.ui.setHighlighterMode(false);
        } else if (tool === 'highlighter') {
            const slice = this.toolState.highlighter;
            this.penProfileId = slice.profileId;
            const profile = PEN_PROFILES[slice.profileId] || PEN_PROFILES.hlr;
            this.style.color = slice.color;
            this.style.width = slice.width;
            this.style.opacity = slice.opacity;
            this.style.pattern = slice.pattern;
            this.style.lineCap = profile.cap;
            this.style.isHighlighter = true;
            this.straightenLines = slice.straightenLines;
            this.deps.ui.setHighlighterMode(true);
        } else if (tool === 'shape') {
            const slice = this.toolState.shape;
            this.shapeType = slice.shapeType;
            this.style.color = slice.color;
            this.style.width = slice.width;
            this.style.opacity = slice.opacity;
            this.style.pattern = slice.pattern;
            this.style.lineCap = 'round';
            this.style.isHighlighter = false;
            this.deps.ui.setHighlighterMode(false);
        } else if (tool === 'eraser') {
            const slice = this.toolState.eraser;
            this.eraserMode = slice.mode;
            this.eraserRadius = slice.radius;
            this.scribbleToErase = slice.scribbleToErase;
            this.deps.docSession.selectOnly();
            this.deps.ui.lassoMenu?.hide();
            this.deps.ui.setHighlighterMode(false);
        } else if (tool === 'lasso') {
            const slice = this.toolState.lasso;
            this.lassoMode = slice.mode;
            this.deps.ui.setHighlighterMode(false);
        } else {
            this.deps.ui.setHighlighterMode(false);
        }

        this.deps.ui.toolbar?.setTool(tool, this.shapeType);
        this.deps.ui.toolbar?.setStyle(this.style.color, this.style.width, this.penProfileId);
        this.deps.ui.toolbar?.setThicknessValues(this.style.width, this.eraserRadius);
        if (tool === 'eraser') {
            this.deps.ui.toolbar?.setEraserMode(this.eraserMode);
        }

        this.deps.ui.estuche?.updateState({
            tool,
            color: this.style.color,
            width: this.style.width,
            profileId: this.penProfileId,
            lineStyle: this.style.pattern,
            pattern: this.style.pattern,
            straightenLines: this.straightenLines,
            smoothing: this.smoothing,
            eraserMode: this.eraserMode,
            eraserRadius: this.eraserRadius,
            scribbleToErase: this.scribbleToErase,
            shapeType: this.shapeType,
            snapGrid: this.snapGrid,
        });
        this.syncEstucheFavoriteState();

        this.deps.options.eventBus?.emit('tool:changed', tool, this.shapeType);
        this.deps.options.eventBus?.emit('style:changed', this.style, this.penProfileId);
        this.deps.schedulePaint();

        if (notify) {
            this.notifyToolStateChange();
        }
    }

    toggleEraserMode(): EraserMode {
        this.eraserMode = this.eraserMode === 'whole' ? 'reticle' : 'whole';
        this.toolState.eraser.mode = this.eraserMode;
        this.deps.ui.toolbar?.setEraserMode(this.eraserMode);
        this.deps.ui.estuche?.updateState({ eraserMode: this.eraserMode });
        const label = this.eraserMode === 'whole'
            ? 'Borrador: Trazo completo (borra líneas enteras)'
            : 'Borrador: Retícula (corte de trazo)';
        this.deps.ui.toast?.show(label);
        this.notifyToolStateChange();
        return this.eraserMode;
    }

    setEraserMode(mode: EraserMode): void {
        this.eraserMode = mode;
        this.toolState.eraser.mode = mode;
        this.deps.ui.toolbar?.setEraserMode(mode);
        this.deps.ui.estuche?.updateState({ eraserMode: mode });
        this.notifyToolStateChange();
    }

    initialize(options: CanvasControllerOptions): void {
        this.shapeRecognition = options.shapeRecognition;
        this.gridDensity = options.gridDensity ?? 32;
        this.favorites = options.favorites && options.favorites.length === 4
            ? [...options.favorites]
            : [...DEFAULT_FAVORITES];

        if (options.toolState) {
            this.toolState = cloneWorkspaceToolState(options.toolState);
        } else {
            this.toolState = cloneWorkspaceToolState(DEFAULT_WORKSPACE_TOOL_STATE);
            if (options.defaultPenColor) this.toolState.pen.color = options.defaultPenColor;
            if (options.defaultPenWidth) this.toolState.pen.width = options.defaultPenWidth;
            if (options.straightenLines !== undefined) this.toolState.pen.straightenLines = options.straightenLines;
            if (options.enabled !== undefined) this.toolState.penEnabled = options.enabled;
            if (options.favorites && options.favorites.length === 4) {
                this.toolState.pen.palette.colors = options.favorites.map(f => f.color);
            }
            if (options.toolPalettes) {
                if (options.toolPalettes.pen) {
                    this.toolState.pen.palette = {
                        colors: [...options.toolPalettes.pen.colors],
                        opacities: [...options.toolPalettes.pen.opacities],
                    };
                }
                if (options.toolPalettes.highlighter) {
                    this.toolState.highlighter.palette = {
                        colors: [...options.toolPalettes.highlighter.colors],
                        opacities: [...options.toolPalettes.highlighter.opacities],
                    };
                }
                if (options.toolPalettes.shape) {
                    this.toolState.shape.palette = {
                        colors: [...options.toolPalettes.shape.colors],
                        opacities: [...options.toolPalettes.shape.opacities],
                    };
                }
            }
        }

        this.penEnabled = this.toolState.penEnabled;
        this.straightenLines = this.toolState.pen.straightenLines;
        this.toolPalettes = {
            pen: { colors: [...this.toolState.pen.palette.colors], opacities: [...this.toolState.pen.palette.opacities] },
            highlighter: { colors: [...this.toolState.highlighter.palette.colors], opacities: [...this.toolState.highlighter.palette.opacities] },
            shape: { colors: [...this.toolState.shape.palette.colors], opacities: [...this.toolState.shape.palette.opacities] },
        };

        this.style = {
            color: this.toolState.pen.color,
            width: this.toolState.pen.width,
            opacity: this.toolState.pen.opacity,
            pattern: this.toolState.pen.pattern,
            lineCap: 'round',
        };

        this.applyWorkspaceToolState(this.toolState, false);
    }
}
