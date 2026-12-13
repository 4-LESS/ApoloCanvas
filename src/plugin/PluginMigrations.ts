import { App, Notice } from 'obsidian';
import { CanvasController } from '../engine/CanvasController.ts';
import { PersistenceQueue } from '../io/PersistenceQueue.ts';
import { cleanOrphanAssets, migrateLegacyBundlesToV2 } from '../io/ApnoteBundle.ts';
import { ApnoteWorkspaceCoordinator } from '../io/ApnoteWorkspace.ts';

export interface MigrationHost {
    app: App;
    persistence: PersistenceQueue;
    readonly controller: CanvasController | null;
    readonly apnoteWorkspace: ApnoteWorkspaceCoordinator | null;
    readonly settings: { centralAssetsDir: string };
}

export async function runLegacyBundleMigration(host: MigrationHost): Promise<void> {
    try {
        host.controller?.drawing.commitActiveStroke();
        await host.persistence?.flush();
        const report = await migrateLegacyBundlesToV2(host.app.vault, host.settings.centralAssetsDir);
        host.apnoteWorkspace?.scheduleCloaking();
        const summary = `Apolo Canvas: ${report.migrated.length} nota(s) migrada(s) a v2` +
            (report.skipped.length ? `, ${report.skipped.length} omitida(s)` : '') +
            (report.errors.length ? `, ${report.errors.length} error(es)` : '') + '.';
        new Notice(summary, 6000);
    } catch (err) {
        console.error('[ApoloCanvas] Legacy v2 migration failed:', err);
        new Notice('Apolo Canvas: Error al migrar bundles antiguos a v2.');
    }
}

export async function runOrphanAssetCleanup(host: MigrationHost): Promise<void> {
    try {
        host.controller?.drawing.commitActiveStroke();
        await host.persistence?.flush();
        const report = await cleanOrphanAssets(host.app.vault, host.settings.centralAssetsDir);
        const total = report.removedSvgs.length + report.removedLocalFiles.length;
        if (total === 0) {
            new Notice('Apolo Canvas: No se encontraron assets huérfanos.');
        } else {
            new Notice(
                `Apolo Canvas: Limpieza completada (${report.removedSvgs.length} SVG(s) y ${report.removedLocalFiles.length} archivo(s) locales eliminados).`,
                6000,
            );
        }
    } catch (err) {
        console.error('[ApoloCanvas] Orphan asset cleanup failed:', err);
        new Notice('Apolo Canvas: Error al limpiar assets huérfanos.');
    }
}
