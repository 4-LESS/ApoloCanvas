import {
    type AtomicRenameResult,
    createApnoteManifest,
    createApoloManifestV2,
    DEFAULT_CENTRAL_ASSETS_DIR,
    discoverBoxSvgPaths,
    ensureCentralAssetsNoMedia,
    ensureDirectory,
    ensureNoMediaFile,
    extractReferencedBoxIds,
    generateNoteId,
    getBoxSvgPath,
    getBundledMdPath,
    getCentralBoxSvgPath,
    getGlobalInkPath,
    getLocalApoloDir,
    getV2GlobalInkPath,
    getV2ManifestPath,
    isInsideNoteBundleFolder,
    isZipApnote,
    normalizeCentralAssetsDir,
    normalizeVaultNotePath,
    parseApnoteManifest,
    parseApoloManifestV2,
    parseCentralBoxSvgFilename,
    parseSatelliteFilename,
    registerKnownApnote,
    rewriteSatelliteEmbedLinks,
    sanitizeBoxId,
    serializeApnoteManifest,
    serializeApoloManifestV2,
    splitNotePath,
    unregisterKnownApnote,
    type VaultLike,
} from './ApnotePaths.ts';

export interface MigrationReport {
    migrated: string[];
    skipped: Array<{ path: string; reason: string }>;
    errors: Array<{ path: string; error: string }>;
}

export interface OrphanCleanupReport {
    removedSvgs: string[];
    removedLocalFiles: string[];
}

async function moveFileAcrossVault(vault: VaultLike, fromPath: string, toPath: string): Promise<boolean> {
    if (fromPath === toPath) return false;
    const targetDir = toPath.includes('/') ? toPath.slice(0, toPath.lastIndexOf('/')) : '';
    if (targetDir) {
        await ensureDirectory(vault.adapter, targetDir);
    }
    const abstractFile = vault.getAbstractFileByPath?.(fromPath);
    if (abstractFile && typeof vault.rename === 'function') {
        try {
            await vault.rename(abstractFile, toPath);
            return true;
        } catch {
            // Fall through to adapter.rename
        }
    }
    if (await vault.adapter.exists(fromPath)) {
        await vault.adapter.rename(fromPath, toPath);
        return true;
    }
    return false;
}

/** Removes an empty directory (optionally removing a lone `.nomedia` file inside it). */
async function cleanupEmptyDir(vault: VaultLike, dirPath: string, allowLoneNoMedia = true): Promise<void> {
    if (!dirPath || typeof vault.adapter.list !== 'function') return;
    try {
        const listed = await vault.adapter.list(dirPath);
        if (listed.folders.length > 0) return;
        const remainingFiles = listed.files.filter((f) => {
            if (!allowLoneNoMedia) return true;
            const name = f.slice(f.lastIndexOf('/') + 1);
            return name !== '.nomedia';
        });
        if (remainingFiles.length > 0) return;
        if (allowLoneNoMedia) {
            const noMediaPath = `${dirPath}/.nomedia`;
            if (await vault.adapter.exists(noMediaPath)) {
                await vault.adapter.remove(noMediaPath);
            }
        }
        await vault.adapter.rmdir?.(dirPath, false);
    } catch {
        // Ignore cleanup failure when folder is missing or non-empty
    }
}

/** Removes an empty note bundle folder (along with an orphaned `.nomedia` file inside it). */
async function cleanupEmptyBundleDir(vault: VaultLike, dirPath: string): Promise<void> {
    await cleanupEmptyDir(vault, dirPath, true);
}

/**
 * Ensures an Apolo note and all of its satellites live inside its single dedicated folder
 * (`<parentDir>/<BaseName>/`). Returns the resulting bundled `<BaseName>.md` path.
 */
export async function ensureNoteInBundleFolder(vault: VaultLike, noteOrTriggerPath: string): Promise<string> {
    if (isInsideNoteBundleFolder(noteOrTriggerPath)) {
        return splitNotePath(noteOrTriggerPath).mdPath;
    }
    const targetMdPath = getBundledMdPath(noteOrTriggerPath);
    await syncAtomicRename(vault, noteOrTriggerPath, targetMdPath);
    return targetMdPath;
}

/**
 * Synchronizes all note-local satellites when a note is moved or renamed across folders or basenames.
 * - For v2 notes (`.apolo/<BaseName>.global.json` + `.manifest.json`), only local `.apolo/` files
 *   move; central SVGs in `<assetsDir>/<noteId>.<boxId>.svg` and their embeds remain untouched.
 * - For unmigrated legacy v1 notes (`.apnote` + sibling satellites), legacy sync is preserved.
 */
export async function syncAtomicRename(
    vault: VaultLike,
    oldPath: string,
    newPath: string,
    assetsDir: string = DEFAULT_CENTRAL_ASSETS_DIR,
): Promise<AtomicRenameResult | null> {
    const oldParsed = parseSatelliteFilename(oldPath);
    const newParsed = parseSatelliteFilename(newPath);
    if (!oldParsed || !newParsed) return null;
    if (oldParsed.kind !== 'apnote' && oldParsed.kind !== 'md') return null;
    if (newParsed.kind !== 'apnote' && newParsed.kind !== 'md') return null;

    const oldSplit = splitNotePath(oldParsed.mdPath);
    const newSplit = splitNotePath(newParsed.mdPath);
    const movedPaths: string[] = [];

    // --- v2 local `.apolo/` satellite move (SVGs in central assetsDir stay untouched by noteId) ---
    const oldV2Manifest = getV2ManifestPath(oldSplit.mdPath);
    const newV2Manifest = getV2ManifestPath(newSplit.mdPath);
    const oldV2Global = getV2GlobalInkPath(oldSplit.mdPath);
    const newV2Global = getV2GlobalInkPath(newSplit.mdPath);
    const hasV2Manifest = await vault.adapter.exists(oldV2Manifest);
    const hasV2Global = await vault.adapter.exists(oldV2Global);

    if (hasV2Manifest || hasV2Global) {
        await ensureDirectory(vault.adapter, getLocalApoloDir(newSplit.mdPath));

        if (hasV2Global && !(await vault.adapter.exists(newV2Global))) {
            if (await moveFileAcrossVault(vault, oldV2Global, newV2Global)) {
                movedPaths.push(newV2Global);
            }
        }
        if (await vault.adapter.exists(newV2Global)) {
            try {
                const parsedGlobal = JSON.parse(await vault.adapter.read(newV2Global)) as Record<string, unknown>;
                if (parsedGlobal && typeof parsedGlobal === 'object' && parsedGlobal.notePath !== newSplit.mdPath) {
                    parsedGlobal.notePath = newSplit.mdPath;
                    await vault.adapter.write(newV2Global, JSON.stringify(parsedGlobal));
                }
            } catch {
                // Preserve existing file on parse error
            }
        }

        if (hasV2Manifest && !(await vault.adapter.exists(newV2Manifest))) {
            if (await moveFileAcrossVault(vault, oldV2Manifest, newV2Manifest)) {
                movedPaths.push(newV2Manifest);
            }
        }
        if (await vault.adapter.exists(newV2Manifest)) {
            try {
                const existing = parseApoloManifestV2(await vault.adapter.read(newV2Manifest));
                if (existing) {
                    const updated = createApoloManifestV2(
                        newSplit.mdPath,
                        existing.noteId,
                        existing.canvases,
                        existing.assetsDir || assetsDir,
                    );
                    await vault.adapter.write(newV2Manifest, serializeApoloManifestV2(updated));
                }
            } catch {
                // Preserve existing manifest on parse error
            }
        }

        const oldApoloDir = getLocalApoloDir(oldSplit.mdPath);
        const newApoloDir = getLocalApoloDir(newSplit.mdPath);
        if (oldApoloDir !== newApoloDir) {
            await cleanupEmptyDir(vault, oldApoloDir, false);
        }
    }

    // --- Legacy v1 satellite sync (only when legacy v1 files exist) ---
    const oldGlobal = getGlobalInkPath(oldSplit.mdPath);
    const hasLegacyApnote = await vault.adapter.exists(oldSplit.apnotePath);
    const hasLegacyGlobal = await vault.adapter.exists(oldGlobal);
    const legacySvgs = hasLegacyApnote || hasLegacyGlobal ? await discoverBoxSvgPaths(vault, oldSplit.mdPath) : [];
    const hasLegacyFiles = hasLegacyApnote || hasLegacyGlobal || legacySvgs.length > 0;

    if (!hasLegacyFiles) {
        return {
            oldMdPath: oldSplit.mdPath,
            newMdPath: newSplit.mdPath,
            oldApnotePath: oldSplit.apnotePath,
            newApnotePath: newSplit.apnotePath,
            movedPaths,
        };
    }

    await ensureNoMediaFile(vault, newSplit.dir || '');

    if (!(await vault.adapter.exists(newSplit.mdPath)) && (await vault.adapter.exists(oldSplit.mdPath))) {
        if (await moveFileAcrossVault(vault, oldSplit.mdPath, newSplit.mdPath)) {
            movedPaths.push(newSplit.mdPath);
        }
    }

    if (!(await vault.adapter.exists(newSplit.apnotePath)) && hasLegacyApnote) {
        if (await moveFileAcrossVault(vault, oldSplit.apnotePath, newSplit.apnotePath)) {
            movedPaths.push(newSplit.apnotePath);
        }
    }

    const newGlobal = getGlobalInkPath(newSplit.mdPath);
    if (hasLegacyGlobal) {
        if (await moveFileAcrossVault(vault, oldGlobal, newGlobal)) {
            movedPaths.push(newGlobal);
        }
    }
    if (await vault.adapter.exists(newGlobal)) {
        try {
            const parsedGlobal = JSON.parse(await vault.adapter.read(newGlobal)) as Record<string, unknown>;
            if (parsedGlobal && typeof parsedGlobal === 'object' && parsedGlobal.notePath !== newSplit.mdPath) {
                parsedGlobal.notePath = newSplit.mdPath;
                await vault.adapter.write(newGlobal, JSON.stringify(parsedGlobal));
            }
        } catch {
            // Preserve existing file on parse error
        }
    }

    const boxIds: string[] = [];
    const oldSvgCandidates = new Set<string>(legacySvgs);

    if (await vault.adapter.exists(newSplit.apnotePath)) {
        try {
            const manifest = parseApnoteManifest(await vault.adapter.read(newSplit.apnotePath));
            if (manifest) {
                for (const id of manifest.canvases) {
                    oldSvgCandidates.add(getBoxSvgPath(oldSplit.mdPath, id));
                }
            }
        } catch {
            // Ignore unreadable manifest
        }
    }

    if (typeof vault.adapter.list === 'function') {
        try {
            const listed = await vault.adapter.list(oldSplit.dir);
            for (const filePath of listed.files) {
                const parsed = parseSatelliteFilename(filePath);
                if (parsed && parsed.kind === 'box-svg' && parsed.baseName === oldSplit.baseName && parsed.dir === oldSplit.dir) {
                    oldSvgCandidates.add(normalizeVaultNotePath(filePath));
                }
            }
        } catch {
            // Directory may already be gone
        }
    }

    if (await vault.adapter.exists(newSplit.mdPath)) {
        try {
            const mdText = await vault.adapter.read(newSplit.mdPath);
            for (const boxId of extractReferencedBoxIds(mdText, oldSplit.baseName)) {
                oldSvgCandidates.add(getBoxSvgPath(oldSplit.mdPath, boxId));
            }
        } catch {
            // Ignore read failure
        }
    }

    for (const oldSvgPath of oldSvgCandidates) {
        const parsedSvg = parseSatelliteFilename(oldSvgPath);
        if (!parsedSvg?.boxId) continue;
        if (!boxIds.includes(parsedSvg.boxId)) {
            boxIds.push(parsedSvg.boxId);
        }
        const newSvgPath = getBoxSvgPath(newSplit.mdPath, parsedSvg.boxId);
        if (await vault.adapter.exists(oldSvgPath) && !(await vault.adapter.exists(newSvgPath))) {
            if (await moveFileAcrossVault(vault, oldSvgPath, newSvgPath)) {
                movedPaths.push(newSvgPath);
            }
        }
    }

    if (oldSplit.baseName !== newSplit.baseName && (await vault.adapter.exists(newSplit.mdPath))) {
        try {
            const mdFile = vault.getAbstractFileByPath?.(newSplit.mdPath);
            const currentMd = mdFile && typeof vault.read === 'function'
                ? await vault.read(mdFile)
                : await vault.adapter.read(newSplit.mdPath);
            const updatedMd = rewriteSatelliteEmbedLinks(currentMd, oldSplit.baseName, newSplit.baseName);
            if (updatedMd !== currentMd) {
                if (mdFile && typeof vault.modify === 'function') {
                    await vault.modify(mdFile, updatedMd);
                } else {
                    await vault.adapter.write(newSplit.mdPath, updatedMd);
                }
            }
        } catch {
            // Best effort markdown link rewrite
        }
    }

    if (await vault.adapter.exists(newSplit.apnotePath)) {
        try {
            let isZip = false;
            if (typeof vault.adapter.readBinary === 'function') {
                isZip = isZipApnote(await vault.adapter.readBinary(newSplit.apnotePath));
            } else {
                isZip = isZipApnote(await vault.adapter.read(newSplit.apnotePath));
            }
            if (!isZip) {
                const existingManifest = parseApnoteManifest(await vault.adapter.read(newSplit.apnotePath));
                const mergedCanvases = existingManifest?.canvases.length ? existingManifest.canvases : boxIds;
                const nextManifest = createApnoteManifest(newSplit.mdPath, mergedCanvases);
                await vault.adapter.write(newSplit.apnotePath, serializeApnoteManifest(nextManifest));
            }
        } catch {
            // Ignore manifest update failure
        }
    }

    unregisterKnownApnote(oldSplit.apnotePath);
    registerKnownApnote(newSplit.apnotePath);

    if (oldSplit.dir && oldSplit.dir !== newSplit.dir && isInsideNoteBundleFolder(oldSplit.mdPath)) {
        await cleanupEmptyBundleDir(vault, oldSplit.dir);
    }

    return {
        oldMdPath: oldSplit.mdPath,
        newMdPath: newSplit.mdPath,
        oldApnotePath: oldSplit.apnotePath,
        newApnotePath: newSplit.apnotePath,
        movedPaths,
    };
}

/** Removes v2 (`.apolo/` + central SVGs by `noteId`) and legacy v1 satellites when a note is deleted. */
export async function deleteNoteSatellites(
    vault: VaultLike,
    noteOrTriggerPath: string,
    assetsDir: string = DEFAULT_CENTRAL_ASSETS_DIR,
): Promise<void> {
    const split = splitNotePath(noteOrTriggerPath);
    const pathsToRemove = new Set<string>();

    // --- v2 cleanup ---
    const v2ManifestPath = getV2ManifestPath(split.mdPath);
    const v2GlobalPath = getV2GlobalInkPath(split.mdPath);
    pathsToRemove.add(v2ManifestPath);
    pathsToRemove.add(v2GlobalPath);

    if (await vault.adapter.exists(v2ManifestPath)) {
        try {
            const manifest = parseApoloManifestV2(await vault.adapter.read(v2ManifestPath));
            if (manifest) {
                const candidateDirs = new Set<string>([
                    normalizeCentralAssetsDir(manifest.assetsDir),
                    normalizeCentralAssetsDir(assetsDir),
                ]);
                for (const dir of candidateDirs) {
                    for (const boxId of manifest.canvases) {
                        pathsToRemove.add(getCentralBoxSvgPath(dir, manifest.noteId, boxId));
                    }
                    if (typeof vault.adapter.list === 'function' && (await vault.adapter.exists(dir))) {
                        try {
                            const listed = await vault.adapter.list(dir);
                            for (const filePath of listed.files) {
                                const parsed = parseCentralBoxSvgFilename(filePath, dir);
                                if (parsed && parsed.noteId === manifest.noteId) {
                                    pathsToRemove.add(normalizeVaultNotePath(filePath));
                                }
                            }
                        } catch {
                            // Ignore list errors
                        }
                    }
                }
            }
        } catch {
            // Ignore unreadable v2 manifest
        }
    }

    // --- legacy v1 cleanup ---
    const svgPaths = await discoverBoxSvgPaths(vault, split.mdPath);
    pathsToRemove.add(split.apnotePath);
    pathsToRemove.add(getGlobalInkPath(split.mdPath));
    for (const p of svgPaths) pathsToRemove.add(p);

    for (const targetPath of pathsToRemove) {
        try {
            if (await vault.adapter.exists(targetPath)) {
                await vault.adapter.remove(targetPath);
            }
        } catch {
            // Ignore deletion failure
        }
    }

    unregisterKnownApnote(split.apnotePath);

    await cleanupEmptyDir(vault, getLocalApoloDir(split.mdPath), false);

    if (split.dir && isInsideNoteBundleFolder(split.mdPath)) {
        await cleanupEmptyBundleDir(vault, split.dir);
    }
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Rewrites legacy `![[<BaseName>.<boxId>.svg]]` embeds inside markdown to v2 explicit
 * central embeds `![[<assetsDir>/<noteId>.<boxId>.svg]]`.
 */
export function rewriteLegacyEmbedsToCentral(
    markdown: string,
    baseName: string,
    noteId: string,
    assetsDir: string = DEFAULT_CENTRAL_ASSETS_DIR,
): string {
    if (!markdown || !baseName || !noteId) return markdown;
    const cleanAssetsDir = normalizeCentralAssetsDir(assetsDir);
    const escapedBase = escapeRegExp(baseName);
    const legacyRegex = new RegExp(`!\\[\\[\\.?${escapedBase}\\.([A-Za-z0-9_-]+)\\.svg(\\|[^\\]]*)?\\]\\]`, 'g');
    return markdown.replace(legacyRegex, (_full, boxId: string, alias?: string) => {
        const safeBoxId = sanitizeBoxId(boxId);
        return `![[${cleanAssetsDir}/${noteId}.${safeBoxId}.svg${alias ?? ''}]]`;
    });
}

/**
 * Safely migrates legacy v1 `.apnote` bundles (`<parent>/<BaseName>/<BaseName>.md` + `<BaseName>.apnote`)
 * and flat legacy `.apnote` notes to the v2 structure (`.apolo/` local + central `<assetsDir>/`).
 *
 * Folders without an explicit `<BaseName>.apnote` file (such as Make.md Folder Notes) are NEVER touched.
 */
export async function migrateLegacyBundlesToV2(
    vault: VaultLike,
    assetsDir: string = DEFAULT_CENTRAL_ASSETS_DIR,
): Promise<MigrationReport> {
    const report: MigrationReport = { migrated: [], skipped: [], errors: [] };
    const cleanAssetsDir = normalizeCentralAssetsDir(assetsDir);
    const apnoteFiles: string[] = [];

    if (typeof vault.getFiles === 'function') {
        for (const f of vault.getFiles()) {
            const norm = normalizeVaultNotePath(f.path);
            if (norm.toLowerCase().endsWith('.apnote')) {
                apnoteFiles.push(norm);
            }
        }
    }

    if (apnoteFiles.length === 0) {
        return report;
    }

    await ensureCentralAssetsNoMedia(vault, cleanAssetsDir);

    for (const apnotePath of apnoteFiles) {
        try {
            // Skip portable ZIP .apnote archives; only migrate uncompressed v1 manifests
            const rawBytes = vault.adapter.readBinary
                ? await vault.adapter.readBinary(apnotePath)
                : await vault.adapter.read(apnotePath);
            if (isZipApnote(rawBytes)) {
                report.skipped.push({ path: apnotePath, reason: 'Portable ZIP archive (not an unpacked v1 bundle).' });
                continue;
            }

            const split = splitNotePath(apnotePath);
            if (!(await vault.adapter.exists(split.mdPath))) {
                report.skipped.push({ path: apnotePath, reason: `Missing sibling markdown "${split.mdPath}".` });
                continue;
            }

            const inBundleFolder = isInsideNoteBundleFolder(apnotePath);
            let targetMdPath = split.mdPath;
            if (inBundleFolder) {
                const parentDir = split.dir.includes('/') ? split.dir.slice(0, split.dir.lastIndexOf('/')) : '';
                const unwrappedMdPath = parentDir ? `${parentDir}/${split.baseName}.md` : `${split.baseName}.md`;
                if (unwrappedMdPath !== split.mdPath && (await vault.adapter.exists(unwrappedMdPath))) {
                    report.skipped.push({
                        path: apnotePath,
                        reason: `Collision: "${unwrappedMdPath}" already exists in parent folder.`,
                    });
                    continue;
                }
                targetMdPath = unwrappedMdPath;
            }

            const noteId = generateNoteId();
            const targetApoloDir = getLocalApoloDir(targetMdPath);
            await ensureDirectory(vault.adapter, targetApoloDir);

            // 1. Migrate global ink -> <targetDir>/.apolo/<BaseName>.global.json
            const oldGlobalPath = getGlobalInkPath(split.mdPath);
            const newGlobalPath = getV2GlobalInkPath(targetMdPath);
            if (await vault.adapter.exists(oldGlobalPath)) {
                let globalRaw = await vault.adapter.read(oldGlobalPath);
                try {
                    const parsed = JSON.parse(globalRaw) as Record<string, unknown>;
                    if (parsed && typeof parsed === 'object') {
                        parsed.notePath = targetMdPath;
                        globalRaw = JSON.stringify(parsed);
                    }
                } catch {
                    // Keep raw JSON on parse error
                }
                await vault.adapter.write(newGlobalPath, globalRaw);
            }

            // 2. Migrate box SVGs -> <cleanAssetsDir>/<noteId>.<boxId>.svg
            const legacySvgs = await discoverBoxSvgPaths(vault, split.mdPath);
            const migratedBoxIds: string[] = [];
            for (const oldSvgPath of legacySvgs) {
                const parsedSvg = parseSatelliteFilename(oldSvgPath);
                if (!parsedSvg?.boxId) continue;
                const svgContent = await vault.adapter.read(oldSvgPath);
                const newSvgPath = getCentralBoxSvgPath(cleanAssetsDir, noteId, parsedSvg.boxId);
                await vault.adapter.write(newSvgPath, svgContent);
                if (!migratedBoxIds.includes(parsedSvg.boxId)) {
                    migratedBoxIds.push(parsedSvg.boxId);
                }
            }

            // 3. Write v2 manifest -> <targetDir>/.apolo/<BaseName>.manifest.json
            const v2Manifest = createApoloManifestV2(targetMdPath, noteId, migratedBoxIds, cleanAssetsDir);
            await vault.adapter.write(getV2ManifestPath(targetMdPath), serializeApoloManifestV2(v2Manifest));

            // 4. Move markdown out of bundle folder (if wrapped) and rewrite embeds to central path
            if (targetMdPath !== split.mdPath) {
                await moveFileAcrossVault(vault, split.mdPath, targetMdPath);
            }
            const mdFile = vault.getAbstractFileByPath?.(targetMdPath);
            const currentMd = mdFile && typeof vault.read === 'function'
                ? await vault.read(mdFile)
                : await vault.adapter.read(targetMdPath);
            const rewrittenMd = rewriteLegacyEmbedsToCentral(currentMd, split.baseName, noteId, cleanAssetsDir);
            if (rewrittenMd !== currentMd) {
                if (mdFile && typeof vault.modify === 'function') {
                    await vault.modify(mdFile, rewrittenMd);
                } else {
                    await vault.adapter.write(targetMdPath, rewrittenMd);
                }
            }

            // 5. Remove legacy satellites (.apnote, .global.json, sibling SVGs) and empty bundle folder
            const legacyPathsToRemove = [apnotePath, oldGlobalPath, ...legacySvgs];
            for (const legacyPath of legacyPathsToRemove) {
                if (await vault.adapter.exists(legacyPath)) {
                    await vault.adapter.remove(legacyPath);
                }
            }
            unregisterKnownApnote(apnotePath);

            if (inBundleFolder) {
                await cleanupEmptyBundleDir(vault, split.dir);
            }

            report.migrated.push(targetMdPath);
        } catch (err) {
            report.errors.push({ path: apnotePath, error: err instanceof Error ? err.message : String(err) });
        }
    }

    return report;
}

/**
 * Scans `<assetsDir>` and local `.apolo/` directories for orphaned SVGs and JSON satellites whose
 * parent `.md` note no longer exists, and removes them safely.
 */
export async function cleanOrphanAssets(
    vault: VaultLike,
    assetsDir: string = DEFAULT_CENTRAL_ASSETS_DIR,
): Promise<OrphanCleanupReport> {
    const report: OrphanCleanupReport = { removedSvgs: [], removedLocalFiles: [] };
    const cleanAssetsDir = normalizeCentralAssetsDir(assetsDir);

    const existingMdPaths = new Set<string>();
    const dirsToScan = new Set<string>(['']);

    if (typeof vault.getFiles === 'function') {
        for (const f of vault.getFiles()) {
            const norm = normalizeVaultNotePath(f.path);
            if (norm.toLowerCase().endsWith('.md')) {
                existingMdPaths.add(norm);
            }
            const slash = norm.lastIndexOf('/');
            if (slash > 0) {
                dirsToScan.add(norm.slice(0, slash));
            }
        }
    }

    // Also discover any folders via adapter.list recursively so empty parent dirs with `.apolo/` are found
    if (typeof vault.adapter.list === 'function') {
        const queue: string[] = [''];
        const visited = new Set<string>();
        while (queue.length > 0) {
            const dir = queue.shift()!;
            if (visited.has(dir)) continue;
            visited.add(dir);
            dirsToScan.add(dir);
            try {
                const listed = await vault.adapter.list(dir);
                for (const filePath of listed.files) {
                    const norm = normalizeVaultNotePath(filePath);
                    if (norm.toLowerCase().endsWith('.md')) {
                        existingMdPaths.add(norm);
                    }
                }
                for (const subFolder of listed.folders) {
                    const normSub = normalizeVaultNotePath(subFolder);
                    const seg = normSub.slice(normSub.lastIndexOf('/') + 1);
                    if (!normSub || seg === '.obsidian' || seg === '.git' || seg === '.trash' || seg === '.apolo' || normSub === cleanAssetsDir) {
                        continue;
                    }
                    queue.push(normSub);
                }
            } catch {
                // Ignore unreadable directories
            }
        }
    }

    const referencedSvgPaths = new Set<string>();
    const referencedNoteIds = new Set<string>();

    // 1. Inspect every `.apolo/` folder: keep manifests/globals for live notes, delete orphaned ones
    if (typeof vault.adapter.list === 'function') {
        for (const parentDir of dirsToScan) {
            const apoloDir = parentDir ? `${parentDir}/.apolo` : '.apolo';
            if (!(await vault.adapter.exists(apoloDir))) continue;
            try {
                const listed = await vault.adapter.list(apoloDir);
                for (const rawFile of listed.files) {
                    const normFile = normalizeVaultNotePath(rawFile);
                    const fileName = normFile.slice(normFile.lastIndexOf('/') + 1);
                    let baseName: string | null = null;
                    let isManifest = false;
                    if (fileName.endsWith('.manifest.json')) {
                        baseName = fileName.slice(0, -'.manifest.json'.length);
                        isManifest = true;
                    } else if (fileName.endsWith('.global.json')) {
                        baseName = fileName.slice(0, -'.global.json'.length);
                    }
                    if (!baseName) continue;

                    const expectedMd = parentDir ? `${parentDir}/${baseName}.md` : `${baseName}.md`;
                    if (!existingMdPaths.has(expectedMd)) {
                        await vault.adapter.remove(normFile);
                        report.removedLocalFiles.push(normFile);
                        continue;
                    }

                    if (isManifest) {
                        try {
                            const manifest = parseApoloManifestV2(await vault.adapter.read(normFile));
                            if (manifest) {
                                referencedNoteIds.add(manifest.noteId);
                                for (const boxId of manifest.canvases) {
                                    referencedSvgPaths.add(
                                        getCentralBoxSvgPath(manifest.assetsDir || cleanAssetsDir, manifest.noteId, boxId),
                                    );
                                }
                            }
                        } catch {
                            // Ignore unreadable manifest
                        }
                    }
                }
                await cleanupEmptyDir(vault, apoloDir, false);
            } catch {
                // Ignore unreadable .apolo dir
            }
        }
    }

    // 2. Also scan existing `.md` files for central SVG embeds (protects duplicated/unmanifested notes)
    const centralEmbedRe = new RegExp(
        `!\\[\\[${escapeRegExp(cleanAssetsDir)}/(n_[A-Za-z0-9_-]{6,32})\\.([A-Za-z0-9_-]+)\\.svg(?:\\|[^\\]]*)?\\]\\]`,
        'g',
    );
    for (const mdPath of existingMdPaths) {
        try {
            const mdText = await vault.adapter.read(mdPath);
            let m: RegExpExecArray | null;
            centralEmbedRe.lastIndex = 0;
            while ((m = centralEmbedRe.exec(mdText)) !== null) {
                referencedNoteIds.add(m[1]);
                referencedSvgPaths.add(getCentralBoxSvgPath(cleanAssetsDir, m[1], m[2]));
            }
        } catch {
            // Ignore unreadable markdown
        }
    }

    // 3. Remove unreferenced SVGs from `<cleanAssetsDir>`
    if (typeof vault.adapter.list === 'function' && (await vault.adapter.exists(cleanAssetsDir))) {
        try {
            const listed = await vault.adapter.list(cleanAssetsDir);
            for (const rawFile of listed.files) {
                const normFile = normalizeVaultNotePath(rawFile);
                const parsed = parseCentralBoxSvgFilename(normFile, cleanAssetsDir);
                if (!parsed) continue;
                if (!referencedSvgPaths.has(normFile)) {
                    await vault.adapter.remove(normFile);
                    report.removedSvgs.push(normFile);
                }
            }
        } catch {
            // Ignore unreadable assets dir
        }
    }

    return report;
}
