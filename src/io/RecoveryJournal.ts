import type { OperationProfile } from '../diagnostics/OperationProfile.ts';
import type { App } from 'obsidian';
import type { BoxMetadata, PageDocument } from '../core/types.ts';
import { generateNoteId } from './ApnotePaths.ts';

/** Content hashes for the Markdown and satellites on which the edit was based. */
export type DiskStamp = Record<string, string | null>;

export interface RecoveryRecord {
    id: string;
    path: string;
    revision: number;
    savedAt: number;
    baseline: DiskStamp | null;
    document: PageDocument;
    boxRenderMetadata?: Record<string, BoxMetadata>;
}

/** One local record per unconfirmed editing session, independent of the synced vault. */
export class RecoveryJournal {
    private readonly name: string;
    private readonly factory: IDBFactory;
    private connection?: Promise<IDBDatabase>;

    constructor(scope: string, factory: IDBFactory = globalThis.indexedDB) {
        this.factory = factory;
        this.name = 'apolo-canvas-recovery-v1:' + scope;
    }

    static forVault(app: App): RecoveryJournal {
        // Obsidian's local storage is scoped by vault. Older versions use the
        // filesystem base path, or the vault name on mobile.
        const key = 'apolo-canvas:journal-id';
        let scope: string | undefined;
        if (typeof app.loadLocalStorage === 'function' && typeof app.saveLocalStorage === 'function') {
            try {
                scope = app.loadLocalStorage(key);
                if (!scope) {
                    const id = generateNoteId();
                    app.saveLocalStorage(key, id);
                    scope = id;
                }
            } catch { /* e.g. a full localStorage quota */ }
        }
        const adapter = app.vault.adapter as { getBasePath?(): string };
        return new RecoveryJournal(scope || adapter.getBasePath?.() || app.vault.getName());
    }

    private open(): Promise<IDBDatabase> {
        if (!this.connection) {
            this.connection = new Promise<IDBDatabase>((resolve, reject) => {
                const request = this.factory.open(this.name, 1);
                request.onupgradeneeded = () => {
                    const store = request.result.createObjectStore('notes', { keyPath: 'id' });
                    store.createIndex('path', 'path');
                    store.createIndex('revision', ['id', 'revision'], { unique: true });
                };
                request.onsuccess = () => {
                    const db = request.result;
                    db.onversionchange = () => { db.close(); this.connection = undefined; };
                    resolve(db);
                };
                request.onerror = () => reject(request.error);
            }).catch(err => {
                this.connection = undefined;
                throw err;
            });
        }
        return this.connection;
    }

    /** Resolve on transaction commit, never just on put success. */
    private async run(mode: IDBTransactionMode, start: (store: IDBObjectStore) => void): Promise<void> {
        const db = await this.open();
        return new Promise<void>((resolve, reject) => {
            const tx = db.transaction('notes', mode);
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error ?? new Error('Recovery transaction aborted'));
            start(tx.objectStore('notes'));
        });
    }

    async put(record: RecoveryRecord, profile?: OperationProfile): Promise<void> {
        await this.run('readwrite', store => {
            if (profile) profile.time('idbClone', () => store.put(record));
            else store.put(record);
        });
    }

    async list(path?: string): Promise<RecoveryRecord[]> {
        let records: RecoveryRecord[] = [];
        await this.run('readonly', store => {
            const request = path === undefined ? store.getAll() : store.index('path').getAll(path);
            request.onsuccess = () => { records = request.result; };
        });
        return records.sort((a, b) => b.savedAt - a.savedAt);
    }

    /** A late acknowledgement of A1 must never delete the newer A2 backup. */
    async confirm(id: string, revision: number): Promise<void> {
        await this.run('readwrite', store => {
            // Read only the key: avoid cloning a whole lecture to acknowledge a save.
            const request = store.index('revision').getKey([id, revision]);
            request.onsuccess = () => {
                if (request.result === id) store.delete(id);
            };
        });
    }

    /** Rename and delete include orphaned sessions left behind by a previous process. */
    async relocate(path: string, newPath?: string): Promise<void> {
        await this.run('readwrite', store => {
            const request = store.index('path').openCursor(path);
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) return;
                if (newPath) {
                    const record: RecoveryRecord = cursor.value;
                    record.path = record.document.notePath = record.document.id = newPath;
                    // A moved file needs a new comparison before any in-place recovery.
                    record.baseline = null;
                    cursor.update(record);
                } else {
                    cursor.delete();
                }
                cursor.continue();
            };
        });
    }

    async close(): Promise<void> {
        const connection = this.connection;
        this.connection = undefined;
        if (connection) (await connection).close();
    }
}
