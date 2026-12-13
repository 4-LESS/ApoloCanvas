import { Notice } from 'obsidian';
import type { StrokeFavoriteProfile, ShapeFavoriteProfile, WorkspaceToolState } from '../core/types.ts';
import { DEFAULT_STROKE_FAVORITE_PROFILES, DEFAULT_SHAPE_FAVORITE_PROFILES } from '../core/types.ts';
import { getNextFavoritePreset, toggleFavoritePreset, removeFavoriteById, reorderFavorites, getActiveStrokeProfile, getActiveShapeProfile, switchStrokeProfile, switchShapeProfile, createStrokeProfile, createShapeProfile, renameStrokeProfile, deleteStrokeProfile, renameShapeProfile, deleteShapeProfile, setCanonicalFavorites, getCanonicalFavorites, type ToolFavoritePreset } from '../ui/favorites/FavoritesStore.ts';
import type { ToolController } from '../engine/tools/ToolController.ts';

interface FavoriteHost {
    tools(): ToolController | undefined;
    state(): WorkspaceToolState;
    saveSettings(): Promise<void>;
    debouncedSaveSettings(): void;
}

export class FavoriteOperations {
    private readonly host: FavoriteHost;

    constructor(host: FavoriteHost) {
        this.host = host;
    }

    toggleActiveToolFavorite(): void {
        const tools = this.host.tools();
        if (tools) {
            tools.toggleFavorite();
            return;
        }
        const tool = this.host.state().activeTool;
        if (tool !== 'pen' && tool !== 'highlighter' && tool !== 'shape') return;
        const list = getCanonicalFavorites(this.host.state(), tool);
        const result = toggleFavoritePreset(list, { tool, ...this.host.state()[tool] } as any);
        setCanonicalFavorites(this.host.state(), tool, result.updatedList);
        this.host.debouncedSaveSettings();
    }

    applyToolFavorite(preset: ToolFavoritePreset): void {
        const tools = this.host.tools();
        if (tools) {
            tools.applyToolFavoritePreset(preset);
            return;
        }
        const st = this.host.state();
        st.activeTool = preset.tool;
        if (preset.tool === 'pen' || preset.tool === 'highlighter') {
            const target = st[preset.tool];
            target.profileId = preset.profileId;
            target.color = preset.color;
            target.width = preset.width;
            target.opacity = preset.opacity;
            target.pattern = preset.pattern;
            if (preset.straightenLines !== undefined) target.straightenLines = preset.straightenLines;
            if (preset.tool === 'pen' && preset.smoothing !== undefined) st.pen.smoothing = preset.smoothing;
        } else if (preset.tool === 'shape') {
            st.shape.shapeType = preset.shapeType;
            st.shape.color = preset.color;
            st.shape.width = preset.width;
            st.shape.opacity = preset.opacity;
            st.shape.pattern = preset.pattern;
            if (preset.fillEnabled !== undefined) st.shape.fillEnabled = preset.fillEnabled;
            if (preset.fillColor !== undefined) st.shape.fillColor = preset.fillColor;
            if (preset.fillOpacity !== undefined) st.shape.fillOpacity = preset.fillOpacity;
        }
        this.host.debouncedSaveSettings();
    }

    deleteToolFavorite(presetId: string): void {
        const tools = this.host.tools();
        if (tools) {
            tools.deleteToolFavoritePreset(presetId);
            return;
        }
        const tool = this.host.state().activeTool;
        if (tool !== 'pen' && tool !== 'highlighter' && tool !== 'shape') return;
        setCanonicalFavorites(this.host.state(), tool, removeFavoriteById(getCanonicalFavorites(this.host.state(), tool), presetId));
        this.host.debouncedSaveSettings();
    }

    reorderToolFavorites(fromIndex: number, toIndex: number): void {
        const tools = this.host.tools();
        if (tools) {
            tools.reorderToolFavorites(fromIndex, toIndex);
            return;
        }
        const tool = this.host.state().activeTool;
        if (tool !== 'pen' && tool !== 'highlighter' && tool !== 'shape') return;
        setCanonicalFavorites(this.host.state(), tool, reorderFavorites(getCanonicalFavorites(this.host.state(), tool), fromIndex, toIndex));
        this.host.debouncedSaveSettings();
    }

    switchToolFavoriteProfile(profileId: string): void {
        const tools = this.host.tools();
        if (tools) {
            tools.switchFavoriteProfile(profileId);
            return;
        }
        if (this.host.state().activeTool === 'shape') switchShapeProfile(this.host.state(), profileId);
        else switchStrokeProfile(this.host.state(), profileId);
        this.host.debouncedSaveSettings();
    }

    createToolFavoriteProfile(name: string): void {
        const tools = this.host.tools();
        if (tools) {
            tools.createFavoriteProfile(name);
            return;
        }
        if (this.host.state().activeTool === 'shape') createShapeProfile(this.host.state(), name);
        else createStrokeProfile(this.host.state(), name);
        this.host.debouncedSaveSettings();
    }

    getStrokeFavoriteProfiles(): StrokeFavoriteProfile[] {
        if (!Array.isArray(this.host.state().strokeFavoriteProfiles) || this.host.state().strokeFavoriteProfiles.length === 0) {
            this.host.state().strokeFavoriteProfiles = DEFAULT_STROKE_FAVORITE_PROFILES.map(sp => ({
                ...sp, pen: [...sp.pen], highlighter: [...sp.highlighter],
            }));
        }
        return this.host.state().strokeFavoriteProfiles;
    }

    getShapeFavoriteProfiles(): ShapeFavoriteProfile[] {
        if (!Array.isArray(this.host.state().shapeFavoriteProfiles) || this.host.state().shapeFavoriteProfiles.length === 0) {
            this.host.state().shapeFavoriteProfiles = DEFAULT_SHAPE_FAVORITE_PROFILES.map(shp => ({
                ...shp, shape: [...shp.shape],
            }));
        }
        return this.host.state().shapeFavoriteProfiles;
    }

    async renameStrokeProfile(profileId: string, name: string): Promise<boolean> {
        const tools = this.host.tools();
        if (tools) return tools.renameStrokeProfile(profileId, name);
        const ok = renameStrokeProfile(this.host.state(), profileId, name);
        if (ok) await this.host.saveSettings();
        return ok;
    }

    async deleteStrokeProfile(profileId: string): Promise<boolean> {
        const tools = this.host.tools();
        if (tools) return tools.deleteStrokeProfile(profileId);
        const ok = deleteStrokeProfile(this.host.state(), profileId);
        if (ok) await this.host.saveSettings();
        return ok;
    }

    async createStrokeProfile(name: string): Promise<void> {
        const tools = this.host.tools();
        if (tools) return tools.createStrokeProfile(name);
        createStrokeProfile(this.host.state(), name);
        await this.host.saveSettings();
    }

    async renameShapeProfile(profileId: string, name: string): Promise<boolean> {
        const tools = this.host.tools();
        if (tools) return tools.renameShapeProfile(profileId, name);
        const ok = renameShapeProfile(this.host.state(), profileId, name);
        if (ok) await this.host.saveSettings();
        return ok;
    }

    async deleteShapeProfile(profileId: string): Promise<boolean> {
        const tools = this.host.tools();
        if (tools) return tools.deleteShapeProfile(profileId);
        const ok = deleteShapeProfile(this.host.state(), profileId);
        if (ok) await this.host.saveSettings();
        return ok;
    }

    async createShapeProfile(name: string): Promise<void> {
        const tools = this.host.tools();
        if (tools) return tools.createShapeProfile(name);
        createShapeProfile(this.host.state(), name);
        await this.host.saveSettings();
    }

    toggleSyncFavoriteProfiles(sync: boolean): void {
        const tools = this.host.tools();
        if (tools) {
            tools.toggleSyncFavoriteProfiles(sync);
            return;
        }
        this.host.state().syncFavoriteProfiles = sync;
        this.host.debouncedSaveSettings();
    }

    getActiveToolFavoritesCount(): number {
        const tool = this.host.state().activeTool;
        if (tool === 'pen' || tool === 'highlighter' || tool === 'shape') {
            return getCanonicalFavorites(this.host.state(), tool).length;
        }
        return 0;
    }

    cycleActiveToolFavorite(): boolean {
        const tools = this.host.tools();
        if (tools) return tools.cycleActiveToolFavorite();
        const tool = this.host.state().activeTool;
        if (tool === 'eraser' || tool === 'lasso') {
            this.host.state().activeTool = 'pen';
            new Notice('Apolo: Pluma');
            this.host.debouncedSaveSettings();
            return true;
        }
        if (tool !== 'pen' && tool !== 'highlighter' && tool !== 'shape') return false;

        const profile = tool === 'shape' ? getActiveShapeProfile(this.host.state()) : getActiveStrokeProfile(this.host.state());
        const list = getCanonicalFavorites(this.host.state(), tool);
        if (!list || list.length < 2) {
            new Notice(`${profile.name}: Sin favoritos para ciclar`);
            return false;
        }

        const next = getNextFavoritePreset(list, { tool, ...this.host.state()[tool] } as any);
        if (!next) return false;

        this.applyToolFavorite(next.preset);
        new Notice(`${profile.name} · Favorito ${next.index + 1}/${list.length}`);
        return true;
    }

    cycleActiveToolProfile(): boolean {
        const tools = this.host.tools();
        if (tools) return tools.cycleActiveToolProfile();
        const isShape = this.host.state().activeTool === 'shape';
        const profiles = isShape ? this.host.state().shapeFavoriteProfiles : this.host.state().strokeFavoriteProfiles;
        const activeId = isShape ? this.host.state().activeShapeProfileId : this.host.state().activeStrokeProfileId;
        if (!profiles || profiles.length === 0) return false;
        const currIdx = profiles.findIndex(p => p.id === activeId);
        const nextProfile = profiles[currIdx !== -1 ? (currIdx + 1) % profiles.length : 0];
        this.switchToolFavoriteProfile(nextProfile.id);
        new Notice(`Perfil: ${nextProfile.name}`);
        return true;
    }
}
