import { describe, test } from 'node:test';
import assert from 'node:assert';
import {
    APOLO_SATELLITE_HIDDEN_CLASS,
    applyFileExplorerCloaking,
    buildUserIgnoreFilterPattern,
    cleanOrphanAssets,
    clearKnownApnotes,
    createApnoteManifest,
    createApoloManifestV2,
    DEFAULT_CENTRAL_ASSETS_DIR,
    deleteNoteSatellites,
    detectApnoteFormat,
    ensureCentralAssetsNoMedia,
    exportAsPortableApnote,
    generateNoteId,
    getCentralBoxSvgPath,
    getLocalApoloDir,
    getV2GlobalInkPath,
    getV2ManifestPath,
    importPortableApnote,
    isValidNoteId,
    isZipApnote,
    migrateLegacyBundlesToV2,
    normalizeCentralAssetsDir,
    parseApoloManifestV2,
    parseCentralBoxSvgFilename,
    parseV2DotSatellitePath,
    removeFileExplorerCloaking,
    serializeApnoteManifest,
    serializeApoloManifestV2,
    syncAtomicRename,
    syncVaultUserIgnoreFilter,
    type VaultLike,
} from '../src/io/ApnoteBundle.ts';
import { PersistenceQueue, syncMarkdownFallbackEmbeds } from '../src/io/PersistenceQueue.ts';
import type { PageDocument, StrokeElement } from '../src/core/types.ts';

function createMockVault(initialFiles: Record<string, string | Uint8Array> = {}): {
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

function makeStroke(id: string, blockId?: string): StrokeElement {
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

class MockDomNode {
    readonly classList: {
        _set: Set<string>;
        add(...cls: string[]): void;
        remove(...cls: string[]): void;
        contains(cls: string): boolean;
    };
    readonly dataset: Record<string, string> = {};
    readonly children: MockDomNode[] = [];
    parent: MockDomNode | null = null;
    readonly attrs = new Map<string, string>();

    constructor(classes: string[] = [], dataPath?: string) {
        const set = new Set<string>(classes);
        this.classList = {
            _set: set,
            add(...cls: string[]) { cls.forEach(c => set.add(c)); },
            remove(...cls: string[]) { cls.forEach(c => set.delete(c)); },
            contains(cls: string) { return set.has(cls); },
        };
        if (dataPath !== undefined) {
            this.dataset.path = dataPath;
            this.attrs.set('data-path', dataPath);
        }
    }

    appendChild(child: MockDomNode): MockDomNode {
        child.parent = this;
        this.children.push(child);
        return child;
    }

    getAttribute(name: string): string | null {
        return this.attrs.get(name) ?? null;
    }

    matches(selector: string): boolean {
        const parts = selector.split(',').map(s => s.trim());
        for (const part of parts) {
            let ok = true;
            const hasDataPath = part.includes('[data-path]');
            if (hasDataPath && !this.attrs.has('data-path')) ok = false;
            const clean = part.replace(/\[[^\]]+\]/g, '');
            const classMatches = clean.match(/\.[a-zA-Z0-9_-]+/g) ?? [];
            for (const cm of classMatches) {
                if (!this.classList.contains(cm.slice(1))) {
                    ok = false;
                    break;
                }
            }
            if (ok) return true;
        }
        return false;
    }

    closest(selector: string): MockDomNode | null {
        let cur: MockDomNode | null = this;
        while (cur) {
            if (cur.matches(selector)) return cur;
            cur = cur.parent;
        }
        return null;
    }

    querySelectorAll(selector: string): MockDomNode[] {
        const out: MockDomNode[] = [];
        const walk = (node: MockDomNode) => {
            for (const child of node.children) {
                if (child.matches(selector)) out.push(child);
                walk(child);
            }
        };
        walk(this);
        return out;
    }
}

describe('Apolo v2 Satellite Architecture (Option B: .apolo/ local + central _apolo_assets/)', () => {
    test('v2 path helpers, noteId generation, manifest round-trip, and userIgnoreFilters sync', async () => {
        assert.strictEqual(getLocalApoloDir('Gestión de Calidad/Notas/01 Fundamentos.md'), 'Gestión de Calidad/Notas/.apolo');
        assert.strictEqual(getLocalApoloDir('RootNote.md'), '.apolo');
        assert.strictEqual(getV2GlobalInkPath('Notas/01 Fundamentos.md'), 'Notas/.apolo/01 Fundamentos.global.json');
        assert.strictEqual(getV2ManifestPath('Notas/01 Fundamentos.md'), 'Notas/.apolo/01 Fundamentos.manifest.json');

        const noteId = generateNoteId();
        assert.ok(isValidNoteId(noteId), `Generated noteId "${noteId}" must be valid`);
        const svgPath = getCentralBoxSvgPath(DEFAULT_CENTRAL_ASSETS_DIR, noteId, 'box_1');
        assert.strictEqual(svgPath, `_apolo_assets/${noteId}.box_1.svg`);

        const parsed = parseCentralBoxSvgFilename(svgPath, DEFAULT_CENTRAL_ASSETS_DIR);
        assert.deepStrictEqual(parsed, { assetsDir: '_apolo_assets', noteId, boxId: 'box_1' });

        const manifest = createApoloManifestV2('Notas/01 Fundamentos.md', noteId, ['box_1', 'box_2']);
        const parsedManifest = parseApoloManifestV2(serializeApoloManifestV2(manifest));
        assert.deepStrictEqual(parsedManifest, manifest);

        assert.strictEqual(normalizeCentralAssetsDir(' /custom_assets/ '), 'custom_assets');
        assert.strictEqual(normalizeCentralAssetsDir('.hidden'), DEFAULT_CENTRAL_ASSETS_DIR);

        // Idempotent userIgnoreFilters sync preserves existing user filters
        const { vault, files, config } = createMockVault();
        config.set('userIgnoreFilters', ['^templates/', '^archive/']);

        assert.strictEqual(syncVaultUserIgnoreFilter(vault, '_apolo_assets', true), true);
        assert.deepStrictEqual(config.get('userIgnoreFilters'), ['^templates/', '^archive/', buildUserIgnoreFilterPattern('_apolo_assets')]);
        // Second call is idempotent
        assert.strictEqual(syncVaultUserIgnoreFilter(vault, '_apolo_assets', true), false);

        // Renaming central folder swaps only Apolo's pattern
        assert.strictEqual(syncVaultUserIgnoreFilter(vault, 'my_apolo_svgs', true, '_apolo_assets'), true);
        assert.deepStrictEqual(config.get('userIgnoreFilters'), ['^templates/', '^archive/', '^my_apolo_svgs/']);

        // Disabling removes only Apolo's pattern
        assert.strictEqual(syncVaultUserIgnoreFilter(vault, 'my_apolo_svgs', false), true);
        assert.deepStrictEqual(config.get('userIgnoreFilters'), ['^templates/', '^archive/']);

        await ensureCentralAssetsNoMedia(vault, '_apolo_assets');
        assert.ok(files.has('_apolo_assets/.nomedia'));
    });

    test('PersistenceQueue writes flat v2 satellites, keeps noteId stable on rename, protects duplicates, and cascades delete', async () => {
        const mdPath = 'Notas/01 Fundamentos.md';
        const initialMd = '# Fundamentos\n\n<div data-apolo-space="c_box1" data-apolo-height="240"></div>\n';
        const { vault, files } = createMockVault({ [mdPath]: initialMd });
        const mockApp = { vault } as any;
        const queue = new PersistenceQueue(mockApp, 10);

        const doc: PageDocument = {
            schemaVersion: 1,
            version: 1,
            id: mdPath,
            notePath: mdPath,
            elements: [makeStroke('free-1'), makeStroke('box-1-s1', 'space:c_box1')],
            boxes: { c_box1: { height: 240 } },
            createdAt: 1000,
            updatedAt: 1000,
        };

        const mockFile = { path: mdPath } as any;
        queue.enqueue(doc, mockFile, mdPath);
        await queue.flush();

        // Flat note stays flat, no live .apnote file created
        assert.ok(files.has(mdPath), 'Markdown note must stay flat at its original path');
        assert.ok(!files.has('Notas/01 Fundamentos.apnote'), 'v2 must not create live .apnote files');
        assert.ok(files.has('Notas/.apolo/01 Fundamentos.global.json'));
        assert.ok(files.has('Notas/.apolo/01 Fundamentos.manifest.json'));
        assert.ok(files.has('_apolo_assets/.nomedia'));

        const manifest = parseApoloManifestV2(String(files.get('Notas/.apolo/01 Fundamentos.manifest.json')));
        assert.ok(manifest && isValidNoteId(manifest.noteId));
        const svgPath = getCentralBoxSvgPath('_apolo_assets', manifest.noteId, 'c_box1');
        assert.ok(files.has(svgPath), 'Box SVG must be written to central _apolo_assets/<noteId>.<boxId>.svg');

        const updatedMd = String(files.get(mdPath));
        assert.ok(
            updatedMd.includes(`![[_apolo_assets/${manifest.noteId}.c_box1.svg]]`),
            'Markdown must contain explicit central fallback embed',
        );

        // 1. Rename note -> only .apolo/ local files move; central SVG and embed stay untouched!
        const renamedMdPath = 'Archivo/01 Intro.md';
        await vault.rename!(mockFile, renamedMdPath);
        await queue.onFileRenamed(mdPath, renamedMdPath);

        assert.ok(!files.has('Notas/.apolo/01 Fundamentos.manifest.json'));
        assert.ok(!files.has('Notas/.apolo/01 Fundamentos.global.json'));
        assert.ok(files.has('Archivo/.apolo/01 Intro.manifest.json'));
        assert.ok(files.has('Archivo/.apolo/01 Intro.global.json'));
        assert.ok(files.has(svgPath), 'Central SVG must remain untouched at same noteId path after rename');
        const movedManifest = parseApoloManifestV2(String(files.get('Archivo/.apolo/01 Intro.manifest.json')));
        assert.strictEqual(movedManifest?.noteId, manifest.noteId, 'noteId must remain identical across renames');

        // Cold reload from renamed path recovers both global ink and box stroke
        const coldQueue = new PersistenceQueue(mockApp, 10);
        const reloaded = await coldQueue.loadDocumentForNote(renamedMdPath);
        assert.strictEqual(reloaded.elements.length, 2);

        // 2. Duplicate note (no .manifest.json yet) -> inherits strokes on read, mints NEW noteId on save!
        const dupMdPath = 'Archivo/01 Intro Copia.md';
        files.set(dupMdPath, String(files.get(renamedMdPath)));
        const dupLoaded = await coldQueue.loadDocumentForNote(dupMdPath);
        assert.strictEqual(dupLoaded.elements.length, 1, 'Duplicated note inherits box stroke from embedded central SVG on load');

        const dupFile = { path: dupMdPath } as any;
        coldQueue.enqueue(dupLoaded, dupFile, dupMdPath);
        await coldQueue.flush();

        const dupManifest = parseApoloManifestV2(String(files.get('Archivo/.apolo/01 Intro Copia.manifest.json')));
        assert.ok(dupManifest && isValidNoteId(dupManifest.noteId));
        assert.notStrictEqual(dupManifest.noteId, manifest.noteId, 'Duplicated note must mint a distinct noteId');
        assert.ok(files.has(svgPath), 'Original note SVG must remain intact after duplicate save');
        assert.ok(
            files.has(getCentralBoxSvgPath('_apolo_assets', dupManifest.noteId, 'c_box1')),
            'Duplicated note must write its own central SVG',
        );
        assert.ok(
            String(files.get(dupMdPath)).includes(`![[_apolo_assets/${dupManifest.noteId}.c_box1.svg]]`),
            'Duplicated note embed must be rewritten to its own new noteId',
        );

        // 3. Cascade delete of original note removes its .apolo/ files and central SVG, without touching duplicate
        await queue.onFileDeleted(renamedMdPath);
        assert.ok(!files.has('Archivo/.apolo/01 Intro.manifest.json'));
        assert.ok(!files.has('Archivo/.apolo/01 Intro.global.json'));
        assert.ok(!files.has(svgPath), 'Deleting original note must delete its central SVG');
        assert.ok(
            files.has(getCentralBoxSvgPath('_apolo_assets', dupManifest.noteId, 'c_box1')),
            'Deleting original note must not touch duplicated note SVG',
        );
    });

    test('Dual-read v1 legacy compatibility and safe migration ignoring Make.md Folder Notes', async () => {
        const legacyMdPath = 'Universidad/Notas/01 Tema/01 Tema.md';
        const legacyApnotePath = 'Universidad/Notas/01 Tema/01 Tema.apnote';
        const legacyGlobalPath = 'Universidad/Notas/01 Tema/.01 Tema.global.json';
        const legacySvgPath = 'Universidad/Notas/01 Tema/01 Tema.c_abc1.svg';

        // Make.md Folder Note (NO .apnote file!)
        const makeMdFolderNotePath = 'Universidad/Gestión de Calidad/Gestión de Calidad.md';

        const legacyManifest = createApnoteManifest(legacyMdPath, ['c_abc1']);
        const { vault, files } = createMockVault({
            [legacyMdPath]: '# Tema 1\n\n<div data-apolo-space="c_abc1" data-apolo-height="200"></div>\n\n![[01 Tema.c_abc1.svg]]\n',
            [legacyApnotePath]: serializeApnoteManifest(legacyManifest),
            [legacyGlobalPath]: JSON.stringify({ notePath: legacyMdPath, updatedAt: 1000, elements: [makeStroke('legacy-free')] }),
            [legacySvgPath]: '<svg xmlns="http://www.w3.org/2000/svg" data-apolo-box-id="c_abc1" data-apolo-height="200"></svg>',
            [makeMdFolderNotePath]: '# Gestión de Calidad (Make.md Space)',
        });

        // 1. Dual-read loads legacy v1 note cleanly before migration
        const queue = new PersistenceQueue({ vault } as any, 10);
        const loadedLegacy = await queue.loadDocumentForNote(legacyMdPath);
        assert.strictEqual(loadedLegacy.elements.length, 1);
        assert.strictEqual(loadedLegacy.elements[0].id, 'legacy-free');

        // 2. Run safe v2 migration
        const report = await migrateLegacyBundlesToV2(vault, '_apolo_assets');
        assert.deepStrictEqual(report.errors, []);
        assert.deepStrictEqual(report.migrated, ['Universidad/Notas/01 Tema.md']);

        // Unwrapped to flat v2
        assert.ok(files.has('Universidad/Notas/01 Tema.md'));
        assert.ok(!files.has(legacyMdPath));
        assert.ok(!files.has(legacyApnotePath));
        assert.ok(!files.has(legacyGlobalPath));
        assert.ok(!files.has(legacySvgPath));
        assert.ok(files.has('Universidad/Notas/.apolo/01 Tema.global.json'));
        assert.ok(files.has('Universidad/Notas/.apolo/01 Tema.manifest.json'));

        const v2Manifest = parseApoloManifestV2(String(files.get('Universidad/Notas/.apolo/01 Tema.manifest.json')));
        assert.ok(v2Manifest && isValidNoteId(v2Manifest.noteId));
        assert.ok(files.has(getCentralBoxSvgPath('_apolo_assets', v2Manifest.noteId, 'c_abc1')));
        assert.ok(
            String(files.get('Universidad/Notas/01 Tema.md')).includes(`![[_apolo_assets/${v2Manifest.noteId}.c_abc1.svg]]`),
            'Migrated markdown must rewrite legacy embed to central v2 path',
        );

        // CRITICAL: Make.md Folder Note was NEVER touched!
        assert.ok(files.has(makeMdFolderNotePath), 'Make.md Folder Note must remain completely untouched');
        assert.strictEqual(String(files.get(makeMdFolderNotePath)), '# Gestión de Calidad (Make.md Space)');
    });

    test('exportAsPortableApnote -> importPortableApnote round-trips v2 notes cleanly without leaving live .apnote files', async () => {
        const mdPath = 'Science/Chem.md';
        const { vault: srcVault, files: srcFiles } = createMockVault({
            [mdPath]: '# Chem\n\n<div data-apolo-space="c_mol1" data-apolo-height="220"></div>\n',
        });
        const srcQueue = new PersistenceQueue({ vault: srcVault } as any, 10);
        srcQueue.enqueue({
            schemaVersion: 1,
            version: 1,
            id: mdPath,
            notePath: mdPath,
            elements: [makeStroke('s-free'), makeStroke('s-mol', 'space:c_mol1')],
            boxes: { c_mol1: { height: 220 } },
            createdAt: 1000,
            updatedAt: 1000,
        }, { path: mdPath } as any, mdPath);
        await srcQueue.flush();

        const zipBuf = await exportAsPortableApnote(srcVault, mdPath, '_apolo_assets');
        assert.ok(isZipApnote(zipBuf));
        assert.strictEqual(detectApnoteFormat(zipBuf), 'zip');

        const { vault: dstVault, files: dstFiles } = createMockVault();
        const importedMd = await importPortableApnote(dstVault, zipBuf, 'Shared/Inbox', 'ChemCopy', {
            assetsDir: '_apolo_assets',
        });

        assert.strictEqual(importedMd, 'Shared/Inbox/ChemCopy.md');
        assert.ok(!dstFiles.has('Shared/Inbox/ChemCopy.apnote'), 'Import must not leave a live .apnote file');
        assert.ok(dstFiles.has('Shared/Inbox/.apolo/ChemCopy.global.json'));
        assert.ok(dstFiles.has('Shared/Inbox/.apolo/ChemCopy.manifest.json'));

        const importedManifest = parseApoloManifestV2(String(dstFiles.get('Shared/Inbox/.apolo/ChemCopy.manifest.json')));
        assert.ok(importedManifest && isValidNoteId(importedManifest.noteId));
        assert.ok(dstFiles.has(getCentralBoxSvgPath('_apolo_assets', importedManifest.noteId, 'c_mol1')));
        assert.ok(
            String(dstFiles.get(importedMd)).includes(`![[_apolo_assets/${importedManifest.noteId}.c_mol1.svg]]`),
            'Imported markdown must point to new central SVG path',
        );

        // Collision refusal by default, replace when requested
        await assert.rejects(
            () => importPortableApnote(dstVault, zipBuf, 'Shared/Inbox', 'ChemCopy', { assetsDir: '_apolo_assets' }),
            /already exists/i,
        );
        const replaced = await importPortableApnote(dstVault, zipBuf, 'Shared/Inbox', 'ChemCopy', {
            onCollision: 'replace',
            assetsDir: '_apolo_assets',
        });
        assert.strictEqual(replaced, 'Shared/Inbox/ChemCopy.md');
    });

    test('cleanOrphanAssets removes orphaned SVGs and local .apolo files while preserving live notes', async () => {
        const liveNoteId = 'n_live123456';
        const deadNoteId = 'n_dead987654';
        const liveManifest = createApoloManifestV2('Notas/Live.md', liveNoteId, ['c_live1']);
        const deadManifest = createApoloManifestV2('Notas/Deleted.md', deadNoteId, ['c_dead1']);

        const { vault, files } = createMockVault({
            'Notas/Live.md': `# Live\n\n![[_apolo_assets/${liveNoteId}.c_live1.svg]]\n`,
            'Notas/.apolo/Live.manifest.json': serializeApoloManifestV2(liveManifest),
            'Notas/.apolo/Live.global.json': JSON.stringify({ notePath: 'Notas/Live.md', elements: [] }),
            'Notas/.apolo/Deleted.manifest.json': serializeApoloManifestV2(deadManifest),
            'Notas/.apolo/Deleted.global.json': JSON.stringify({ notePath: 'Notas/Deleted.md', elements: [] }),
            [`_apolo_assets/${liveNoteId}.c_live1.svg`]: '<svg/>',
            [`_apolo_assets/${liveNoteId}.c_removed_box.svg`]: '<svg/>',
            [`_apolo_assets/${deadNoteId}.c_dead1.svg`]: '<svg/>',
            '_apolo_assets/.nomedia': '',
        });

        const report = await cleanOrphanAssets(vault, '_apolo_assets');
        assert.strictEqual(report.removedSvgs.length, 2);
        assert.strictEqual(report.removedLocalFiles.length, 2);
        assert.ok(files.has(`_apolo_assets/${liveNoteId}.c_live1.svg`), 'Live SVG must be preserved');
        assert.ok(files.has('_apolo_assets/.nomedia'), '.nomedia must be preserved');
        assert.ok(!files.has(`_apolo_assets/${deadNoteId}.c_dead1.svg`), 'Deleted note SVG must be removed');
        assert.ok(!files.has(`_apolo_assets/${liveNoteId}.c_removed_box.svg`), 'Removed box SVG must be removed');
        assert.ok(!files.has('Notas/.apolo/Deleted.manifest.json'));
        assert.ok(!files.has('Notas/.apolo/Deleted.global.json'));
        assert.ok(files.has('Notas/.apolo/Live.manifest.json'));
    });

    test('ExplorerCloaking hides ONLY configured central assets folder and never touches Make.md Spaces or Folder Notes', () => {
        clearKnownApnotes();
        const root = new MockDomNode(['mk-path-tree']);

        // Make.md Space with Folder Note (`Gestión de Calidad/Gestión de Calidad.md`)
        const spaceWrapper = root.appendChild(new MockDomNode(['mk-tree-wrapper']));
        const spaceItem = spaceWrapper.appendChild(new MockDomNode(['mk-tree-item', 'nav-folder-title'], 'Universidad/Gestión de Calidad'));

        // Central _apolo_assets root folder
        const assetsWrapper = root.appendChild(new MockDomNode(['mk-tree-wrapper']));
        const assetsItem = assetsWrapper.appendChild(new MockDomNode(['mk-tree-item', 'nav-folder-title'], '_apolo_assets'));

        // Normal flat note
        const noteWrapper = root.appendChild(new MockDomNode(['mk-tree-wrapper']));
        const noteItem = noteWrapper.appendChild(new MockDomNode(['mk-tree-item', 'nav-file-title'], 'Universidad/Gestión de Calidad/Notas/01 Fundamentos.md'));

        const { vault } = createMockVault({
            'Universidad/Gestión de Calidad/Gestión de Calidad.md': '# Space Folder Note',
            'Universidad/Gestión de Calidad/Notas/01 Fundamentos.md': '# Nota',
            '_apolo_assets/n_abc12345.c_1.svg': '<svg/>',
        });

        applyFileExplorerCloaking(root as any, vault, 'Universidad/Gestión de Calidad/Notas/01 Fundamentos.md', '_apolo_assets');

        // Central assets folder is hidden
        assert.ok(assetsWrapper.classList.contains(APOLO_SATELLITE_HIDDEN_CLASS));
        assert.ok(assetsItem.classList.contains(APOLO_SATELLITE_HIDDEN_CLASS));

        // Make.md Space and normal note are completely untouched
        assert.ok(!spaceWrapper.classList.contains(APOLO_SATELLITE_HIDDEN_CLASS));
        assert.ok(!spaceItem.classList.contains(APOLO_SATELLITE_HIDDEN_CLASS));
        assert.ok(!noteWrapper.classList.contains(APOLO_SATELLITE_HIDDEN_CLASS));
        assert.ok(!noteItem.classList.contains(APOLO_SATELLITE_HIDDEN_CLASS));

        // Unload cleanly restores everything
        removeFileExplorerCloaking(root as any);
        assert.ok(!assetsWrapper.classList.contains(APOLO_SATELLITE_HIDDEN_CLASS));
        assert.ok(!assetsItem.classList.contains(APOLO_SATELLITE_HIDDEN_CLASS));
    });

    test('syncMarkdownFallbackEmbeds supports both v2 central embeds and legacy v1 embeds', () => {
        const md = '# Test\n\n<div data-apolo-space="c_1" data-apolo-height="200"></div>\n\n![[Test.c_1.svg]]\n\n![[_apolo_assets/n_old12345.c_deleted.svg]]\n';
        const synced = syncMarkdownFallbackEmbeds(md, 'Test', new Set(['c_1']), {
            noteId: 'n_abcd1234',
            assetsDir: '_apolo_assets',
        });
        assert.ok(synced.includes('![[_apolo_assets/n_abcd1234.c_1.svg]]'));
        assert.ok(!synced.includes('![[Test.c_1.svg]]'));
        assert.ok(!synced.includes('c_deleted'));
    });

    test('deleteNoteSatellites cleans up both v2 central SVGs and local .apolo/ files', async () => {
        const noteId = 'n_del12345';
        const manifest = createApoloManifestV2('Notas/Temp.md', noteId, ['c_1']);
        const { vault, files } = createMockVault({
            'Notas/Temp.md': '# Temp',
            'Notas/.apolo/Temp.manifest.json': serializeApoloManifestV2(manifest),
            'Notas/.apolo/Temp.global.json': JSON.stringify({ notePath: 'Notas/Temp.md', elements: [] }),
            [`_apolo_assets/${noteId}.c_1.svg`]: '<svg/>',
        });

        await deleteNoteSatellites(vault, 'Notas/Temp.md', '_apolo_assets');
        assert.ok(!files.has('Notas/.apolo/Temp.manifest.json'));
        assert.ok(!files.has('Notas/.apolo/Temp.global.json'));
        assert.ok(!files.has(`_apolo_assets/${noteId}.c_1.svg`));
    });

    test('PersistenceQueue detects external Syncthing disk updates and invalidates stale cache', async () => {
        const mdPath = 'Notas/Synced.md';
        const { vault } = createMockVault({
            [mdPath]: '# Synced\n',
        });
        const queue = new PersistenceQueue({ vault } as any, 10);
        const file = { path: mdPath } as any;

        // Initial save from device A
        queue.enqueue({
            schemaVersion: 1,
            version: 1,
            id: mdPath,
            notePath: mdPath,
            elements: [makeStroke('local-1')],
            boxes: {},
            createdAt: 1000,
            updatedAt: 1000,
        }, file, mdPath);
        await queue.flush();

        // Self-write suppression should be active right after persist
        assert.strictEqual(queue.isSelfWrite('Notas/.apolo/Synced.global.json'), true);

        // External sync (e.g. Syncthing from tablet) updates .apolo/Synced.global.json on disk
        await vault.adapter.write(
            'Notas/.apolo/Synced.global.json',
            JSON.stringify({
                notePath: mdPath,
                updatedAt: 2000,
                elements: [makeStroke('local-1'), makeStroke('tablet-2')],
            }),
        );

        // Re-opening note without restarting Obsidian must detect newer disk mtime and load tablet-2!
        const reloaded = await queue.loadDocumentForNote(mdPath);
        assert.strictEqual(reloaded.elements.length, 2);
        assert.deepStrictEqual(new Set(reloaded.elements.map(e => e.id)), new Set(['local-1', 'tablet-2']));

        // parseV2DotSatellitePath maps `.apolo/*.json` back to parent `.md`
        assert.deepStrictEqual(parseV2DotSatellitePath('Notas/.apolo/Synced.global.json'), {
            dir: 'Notas',
            baseName: 'Synced',
            mdPath: 'Notas/Synced.md',
            kind: 'v2-global',
        });
        assert.deepStrictEqual(parseV2DotSatellitePath('.apolo/Root.manifest.json'), {
            dir: '',
            baseName: 'Root',
            mdPath: 'Root.md',
            kind: 'v2-manifest',
        });
    });

    test('PersistenceQueue isolates layoutHint in localStorage and skips unchanged satellite writes', async () => {
        const mdPath = 'Notas/NoChurn.md';
        const { vault, files } = createMockVault({
            [mdPath]: '# No Churn\n\n<div data-apolo-space="c_1" data-h="200"></div>\n',
        });

        // Mock global localStorage
        const storageMap = new Map<string, string>();
        const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
        (globalThis as { localStorage?: unknown }).localStorage = {
            getItem: (k: string) => storageMap.get(k) ?? null,
            setItem: (k: string, v: string) => { storageMap.set(k, v); },
            removeItem: (k: string) => { storageMap.delete(k); },
        };

        try {
            const queue = new PersistenceQueue({ vault } as any, 10);
            const file = { path: mdPath } as any;
            const doc: PageDocument = {
                schemaVersion: 1,
                version: 1,
                id: mdPath,
                notePath: mdPath,
                elements: [makeStroke('s1'), makeStroke('s2', 'space:c_1')],
                boxes: { c_1: { height: 200 } },
                layoutHint: { contentWidth: 700, contentLeft: 40, anchorTops: { 'line:0': 10 } },
                createdAt: 1000,
                updatedAt: 1000,
            };

            queue.enqueue(doc, file, mdPath);
            await queue.flush();

            const globalJson = JSON.parse(String(files.get('Notas/.apolo/NoChurn.global.json')));
            assert.strictEqual(globalJson.layoutHint, undefined, 'layoutHint must not be written into synced .global.json');
            assert.ok(storageMap.size > 0, 'layoutHint must be stored locally in localStorage');

            const manifest = parseApoloManifestV2(String(files.get('Notas/.apolo/NoChurn.manifest.json')));
            assert.ok(manifest);
            const svgPath = getCentralBoxSvgPath('_apolo_assets', manifest.noteId, 'c_1');

            const statGlobalBefore = await vault.adapter.stat!('Notas/.apolo/NoChurn.global.json');
            const statManifestBefore = await vault.adapter.stat!('Notas/.apolo/NoChurn.manifest.json');
            const statSvgBefore = await vault.adapter.stat!(svgPath);

            // Enqueue again with ONLY a different layoutHint (e.g. another screen width) — disk files must NOT be rewritten!
            doc.layoutHint = { contentWidth: 1080, contentLeft: 120, anchorTops: { 'line:0': 24 } };
            queue.enqueue(doc, file, mdPath);
            await queue.flush();

            const statGlobalAfter = await vault.adapter.stat!('Notas/.apolo/NoChurn.global.json');
            const statManifestAfter = await vault.adapter.stat!('Notas/.apolo/NoChurn.manifest.json');
            const statSvgAfter = await vault.adapter.stat!(svgPath);

            assert.strictEqual(statGlobalAfter?.mtime, statGlobalBefore?.mtime, '.global.json must not be rewritten when elements are unchanged');
            assert.strictEqual(statManifestAfter?.mtime, statManifestBefore?.mtime, '.manifest.json must not be rewritten when canvases are unchanged');
            assert.strictEqual(statSvgAfter?.mtime, statSvgBefore?.mtime, 'box SVG must not be rewritten when strokes are unchanged');

            // Reloading from disk recovers layoutHint from localStorage
            const coldQueue = new PersistenceQueue({ vault } as any, 10);
            const reloaded = await coldQueue.loadDocumentForNote(mdPath);
            assert.strictEqual(reloaded.layoutHint?.contentWidth, 1080);
        } finally {
            if (prevStorage === undefined) {
                delete (globalThis as { localStorage?: unknown }).localStorage;
            } else {
                (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
            }
        }
    });
});
