import type { OperationProfile } from '../diagnostics/OperationProfile.ts';
import type { DataAdapter, TFile, Vault } from 'obsidian';
import type { DiskStamp } from './RecoveryJournal.ts';
import { SaveBlockedError } from './DocumentSaveQueue.ts';

export class InkConflictError extends SaveBlockedError {}

/** Compare file contents, including equal-size updates within one timestamp tick. */
export function contentStamp(content: string | null): string | null {
    if (content === null) return null;
    let hash = 0x811c9dc5;
    for (let i = 0; i < content.length; i++) hash = Math.imul(hash ^ content.charCodeAt(i), 0x01000193);
    return content.length + ':' + (hash >>> 0).toString(16);
}

export async function readIfPresent(adapter: DataAdapter, path: string): Promise<string | null> {
    return await adapter.exists(path) ? adapter.read(path) : null;
}

/** Track our own partial writes so a retry can finish without accepting a remote replacement. */
export class InkWriteGuard {
    profile?: OperationProfile;
    readonly stamps: DiskStamp;
    private readonly vault: Vault;

    constructor(vault: Vault, baseline?: DiskStamp) {
        this.vault = vault;
        this.stamps = { ...baseline };
    }

    async read(path: string): Promise<string | null> {
        const content = await (this.profile
            ? this.profile.wait('vaultRead', () => readIfPresent(this.vault.adapter, path))
            : readIfPresent(this.vault.adapter, path));
        this.check(path, content);
        return content;
    }

    stamp(content: string | null): string | null {
        return this.profile ? this.profile.time('fingerprint', () => contentStamp(content)) : contentStamp(content);
    }

    private check(path: string, content: string | null): void {
        const current = this.stamp(content);
        if (Object.hasOwn(this.stamps, path) && current !== this.stamps[path]) {
            throw new InkConflictError('El archivo cambió fuera de Apolo Canvas: ' + path);
        }
        this.stamps[path] = current;
    }

    /** Check again inside Obsidian's read-modify-write when updating an existing file. */
    write(path: string, data: string, indexed = false): Promise<void> {
        return this.profile
            ? this.profile.wait('vaultWrite', () => this.writeFile(path, data, indexed))
            : this.writeFile(path, data, indexed);
    }

    private async writeFile(path: string, data: string, indexed: boolean): Promise<void> {
        const { adapter } = this.vault;
        const file = indexed ? this.vault.getAbstractFileByPath?.(path) as TFile | null : null;
        const update = (current: string) => {
            this.check(path, current);
            return data;
        };
        if (file && typeof this.vault.process === 'function') {
            await this.vault.process(file, update);
        } else if (this.stamps[path] != null && typeof adapter.process === 'function') {
            await adapter.process(path, update);
        } else {
            const current = await this.read(path);
            if (file && typeof this.vault.modify === 'function') await this.vault.modify(file, data);
            else if (indexed && current === null && typeof this.vault.create === 'function') {
                await this.vault.create(path, data);
            } else await adapter.write(path, data);
        }
        this.record(path, data);
    }

    record(path: string, content: string | null): void {
        this.stamps[path] = this.stamp(content);
    }
}
