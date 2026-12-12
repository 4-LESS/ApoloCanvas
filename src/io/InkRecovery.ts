import type { App, TFile } from 'obsidian';
import type { PageDocument } from '../core/types.ts';
import { formatCanvasDivTag } from '../editor/CanvasInsertion.ts';
import {
    getGlobalInkPath, getV2GlobalInkPath, getV2ManifestPath, normalizeVaultNotePath, splitNotePath,
} from './ApnotePaths.ts';
import { RecoveryJournal, type RecoveryRecord } from './RecoveryJournal.ts';
import { contentStamp, InkConflictError, readIfPresent } from './InkWriteGuard.ts';
import { SaveBlockedError } from './DocumentSaveQueue.ts';

interface RecoveryHost {
    active(path: string): { id: string; revision: number; failed: boolean } | undefined;
    restore(document: PageDocument, file: TFile, record: RecoveryRecord): Promise<void>;
    copied(record: RecoveryRecord): void;
    boxIds(markdown: string): Set<string>;
}

/** A recovered copy gets its own Markdown and satellite identity, never the source noteId. */
export class InkRecovery {
    private readonly app: App;
    private readonly journal: RecoveryJournal;
    private readonly host: RecoveryHost;

    constructor(app: App, journal: RecoveryJournal, host: RecoveryHost) {
        this.app = app;
        this.journal = journal;
        this.host = host;
    }

    async list(path?: string): Promise<RecoveryRecord[]> {
        const records = await this.journal.list(path);
        return records.filter(record => {
            const active = this.host.active(record.path);
            return active?.id !== record.id || active.failed;
        });
    }

    async canRestore(record: RecoveryRecord): Promise<boolean> {
        if (!record.baseline || this.host.active(record.path) || !record.baseline[record.path]) return false;
        for (const [path, stamp] of Object.entries(record.baseline)) {
            const current = await readIfPresent(this.app.vault.adapter, path);
            if (contentStamp(current) !== stamp) return false;
        }
        return true;
    }

    async recover(record: RecoveryRecord, destination: 'original' | 'copy'): Promise<string> {
        const { path, id, revision } = record;
        const stored = (await this.list(path)).find(item => item.id === id && item.revision === revision);
        if (!stored || path !== normalizeVaultNotePath(path) || !/\.md$/i.test(path)) {
            throw new SaveBlockedError('La revisión ya no está disponible. Vuelve a revisar las copias.');
        }
        const vault = this.app.vault;
        let file: TFile;
        if (destination === 'original') {
            if (!await this.canRestore(stored)) {
                throw new InkConflictError('Hay cambios en el vault. Recupera la tinta en una copia.');
            }
            const original = vault.getAbstractFileByPath(path);
            if (!original) throw new SaveBlockedError('La nota original ya no existe.');
            file = original as TFile;
        } else {
            const current = await readIfPresent(vault.adapter, path);
            const present = this.host.boxIds(current ?? '');
            let text = current ?? '';
            const boxes = new Set(Object.keys(stored.document.boxes ?? {}));
            for (const el of stored.document.elements) {
                if (el.blockId?.startsWith('space:')) boxes.add(el.blockId.slice(6));
            }
            for (const box of boxes) {
                if (present.has(box)) continue;
                const height = stored.document.boxes?.[box]?.height ?? 280;
                text += '\n\n' + formatCanvasDivTag(box, height) + '\n';
            }
            // create() is exclusive. Do not adopt abandoned sidecars from an older recovery.
            const stem = path.slice(0, -3) + ' (tinta recuperada)';
            let target = stem + '.md';
            for (let index = 2; await this.targetExists(target); index++) target = stem + ' ' + index + '.md';
            file = await vault.create(target, text);
        }
        const doc = { ...stored.document, id: file.path, notePath: file.path };
        await this.host.restore(doc, file, stored);
        // The source checkpoint remains until the entire destination has committed.
        await this.journal.confirm(id, revision);
        if (destination === 'copy') this.host.copied(stored);
        return file.path;
    }

    private async targetExists(path: string): Promise<boolean> {
        const adapter = this.app.vault.adapter;
        for (const candidate of [path, splitNotePath(path).apnotePath, getGlobalInkPath(path),
            getV2GlobalInkPath(path), getV2ManifestPath(path)]) {
            if (await adapter.exists(candidate)) return true;
        }
        return false;
    }
}
