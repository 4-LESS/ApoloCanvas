import type { VaultLike } from '../../src/io/ApnoteBundle.ts';
import type { StrokeElement } from '../../src/core/types.ts';

export function createMockVault(initialFiles: Record<string, string | Uint8Array> = {}): {
    vault: VaultLike;
    files: Map<string, string | Uint8Array>;
    directories: Set<string>;
    config: Map<string, unknown>;
} {
    const files = new Map<string, string | Uint8Array>(Object.entries(initialFiles));
    const mtimes = new Map<string, number>();
    let clock = 1000;
    const directories = new Set<string>();
    const config = new Map<string, unknown>();
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    const recordDirsForPath = (path: string) => {
        const parts = path.split('/').filter(Boolean);
        parts.pop();
        let cur = '';
        for (const p of parts) {
            cur = cur ? `${cur}/${p}` : p;
            directories.add(cur);
        }
    };
    for (const p of files.keys()) {
        recordDirsForPath(p);
        mtimes.set(p, ++clock);
    }

    const toBytes = (val: string | Uint8Array): Uint8Array =>
        typeof val === 'string' ? encoder.encode(val) : val;

    const toText = (val: string | Uint8Array): string =>
        typeof val === 'string' ? val : decoder.decode(val);

    const makeTFile = (p: string) => ({
        path: p,
        extension: p.includes('.') ? p.slice(p.lastIndexOf('.') + 1) : '',
    });

    const isDotPath = (p: string) => p.split('/').some(seg => seg.startsWith('.'));

    const vault: VaultLike = {
        getAbstractFileByPath(p: string) {
            if (!isDotPath(p) && files.has(p)) {
                return makeTFile(p);
            }
            return null;
        },
        getFileByPath(p: string) {
            if (!isDotPath(p) && files.has(p)) {
                return makeTFile(p);
            }
            return null;
        },
        getFiles() {
            const list: Array<{ path: string; extension?: string }> = [];
            for (const p of files.keys()) {
                if (!isDotPath(p)) {
                    list.push(makeTFile(p));
                }
            }
            return list;
        },
        getConfig(key: string) {
            return config.get(key);
        },
        setConfig(key: string, value: unknown) {
            config.set(key, value);
        },
        async read(file: { path: string }) {
            const val = files.get(file.path);
            if (val === undefined) throw new Error(`ENOENT: ${file.path}`);
            return toText(val);
        },
        async readBinary(file: { path: string }) {
            const val = files.get(file.path);
            if (val === undefined) throw new Error(`ENOENT: ${file.path}`);
            const bytes = toBytes(val);
            return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        },
        async modify(file: { path: string }, data: string) {
            if (!files.has(file.path)) throw new Error(`ENOENT: ${file.path}`);
            files.set(file.path, data);
            mtimes.set(file.path, ++clock);
        },
        async rename(file: { path: string }, newPath: string) {
            const val = files.get(file.path);
            if (val === undefined) throw new Error(`ENOENT: ${file.path}`);
            files.delete(file.path);
            files.set(newPath, val);
            recordDirsForPath(newPath);
            file.path = newPath;
        },
        async delete(file: { path: string }) {
            files.delete(file.path);
        },
        adapter: {
            async exists(p: string) {
                return files.has(p) || directories.has(p);
            },
            async read(p: string) {
                const val = files.get(p);
                if (val === undefined) throw new Error(`ENOENT: ${p}`);
                return toText(val);
            },
            async readBinary(p: string) {
                const val = files.get(p);
                if (val === undefined) throw new Error(`ENOENT: ${p}`);
                const bytes = toBytes(val);
                return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
            },
            async write(p: string, data: string) {
                recordDirsForPath(p);
                files.set(p, data);
                mtimes.set(p, ++clock);
            },
            async writeBinary(p: string, data: ArrayBuffer) {
                recordDirsForPath(p);
                files.set(p, new Uint8Array(data));
                mtimes.set(p, ++clock);
            },
            async stat(p: string) {
                const val = files.get(p);
                if (val === undefined) return null;
                const size = typeof val === 'string' ? encoder.encode(val).length : val.byteLength;
                return { mtime: mtimes.get(p) ?? 1, size };
            },
            async rename(oldPath: string, newPath: string) {
                const val = files.get(oldPath);
                if (val === undefined) throw new Error(`ENOENT: ${oldPath}`);
                files.delete(oldPath);
                recordDirsForPath(newPath);
                files.set(newPath, val);
            },
            async remove(p: string) {
                files.delete(p);
            },
            async mkdir(p: string) {
                const parts = p.split('/').filter(Boolean);
                let cur = '';
                for (const seg of parts) {
                    cur = cur ? `${cur}/${seg}` : seg;
                    directories.add(cur);
                }
            },
            async rmdir(p: string) {
                directories.delete(p);
            },
            async list(dirPath: string) {
                const prefix = dirPath ? `${dirPath}/` : '';
                const matchedFiles: string[] = [];
                const matchedFolders = new Set<string>();
                for (const fp of files.keys()) {
                    if (!fp.startsWith(prefix)) continue;
                    const rest = fp.slice(prefix.length);
                    if (!rest) continue;
                    const slash = rest.indexOf('/');
                    if (slash < 0) {
                        matchedFiles.push(fp);
                    } else {
                        matchedFolders.add(prefix + rest.slice(0, slash));
                    }
                }
                for (const d of directories) {
                    if (!d.startsWith(prefix) || d === dirPath) continue;
                    const rest = d.slice(prefix.length);
                    if (!rest) continue;
                    const slash = rest.indexOf('/');
                    matchedFolders.add(prefix + (slash < 0 ? rest : rest.slice(0, slash)));
                }
                return { files: matchedFiles, folders: Array.from(matchedFolders) };
            },
        },
    };

    return { vault, files, directories, config };
}

export function makeStroke(id: string, blockId?: string): StrokeElement {
    return {
        id,
        type: 'stroke',
        tool: 'pen',
        profile: 'fountain',
        points: [
            { x: 0.1, y: 20, p: 0.5, t: 0 },
            { x: 0.4, y: 40, p: 0.6, t: 10 },
        ],
        style: {
            color: '#2F6BFF',
            width: 3,
            opacity: 1,
        },
        bbox: { minX: 0.1, minY: 20, maxX: 0.4, maxY: 40 },
        blockId,
        timestamp: Date.now(),
    } as StrokeElement;
}
