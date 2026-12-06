import {
    DEFAULT_CENTRAL_ASSETS_DIR,
    getKnownApnotePaths,
    isSatelliteFile,
    normalizeCentralAssetsDir,
    normalizeVaultNotePath,
    parseSatelliteFilename,
    registerKnownApnote,
    type VaultLike,
} from './ApnotePaths.ts';

export const APOLO_SATELLITE_HIDDEN_CLASS = 'apolo-satellite-hidden';

/** Collects all known and vault-resident `.apnote` trigger paths (legacy v1 support). */
export function collectKnownAndVaultApnotes(
    vault?: VaultLike,
    pathsIndex?: Map<string, unknown>,
): Set<string> {
    const apnoteSet = new Set<string>(getKnownApnotePaths());
    if (vault?.getFiles) {
        for (const f of vault.getFiles()) {
            const norm = normalizeVaultNotePath(f.path);
            if (norm.toLowerCase().endsWith('.apnote')) {
                apnoteSet.add(norm);
                registerKnownApnote(norm);
            }
        }
    }
    if (pathsIndex instanceof Map) {
        for (const rawPath of pathsIndex.keys()) {
            const norm = normalizeVaultNotePath(rawPath);
            if (norm.toLowerCase().endsWith('.apnote')) {
                apnoteSet.add(norm);
                registerKnownApnote(norm);
            }
        }
    }
    return apnoteSet;
}

/**
 * Hides ONLY:
 * 1. The single configured root central SVG assets folder (`_apolo_assets` by default) while Apolo is active.
 * 2. Unmigrated legacy v1 sibling satellites (`<BaseName>.<boxId>.svg`, `.<BaseName>.global.json`)
 *    when a sibling `.apnote` trigger exists.
 *
 * NEVER modifies Make.md Spaces, Folder Notes, custom icons, colors, or collapse chevrons.
 */
export function applyFileExplorerCloaking(
    root: ParentNode,
    vault?: VaultLike,
    _activeFilePath?: string | null,
    centralAssetsDir: string = DEFAULT_CENTRAL_ASSETS_DIR,
): void {
    const cleanAssetsDir = normalizeCentralAssetsDir(centralAssetsDir);
    const items = root.querySelectorAll<HTMLElement>(
        '.nav-file-title[data-path], .nav-folder-title[data-path], .tree-item-self[data-path], .mk-tree-item[data-path]',
    );
    const apnoteSet = collectKnownAndVaultApnotes(vault);

    for (let i = 0; i < items.length; i++) {
        const titleEl = items[i];
        const rawPath = titleEl.dataset?.path || titleEl.getAttribute('data-path') || '';
        const normPath = normalizeVaultNotePath(rawPath);
        if (!normPath) continue;

        const rowEl = (titleEl.closest?.('.nav-folder, .nav-file, .tree-item') as HTMLElement | null) ?? titleEl;
        const mkWrapper = titleEl.closest?.('.mk-tree-wrapper') as HTMLElement | null;
        const mkNode = titleEl.closest?.('.mk-tree-node') as HTMLElement | null;

        // 1. Hide ONLY the single configured central SVG assets root folder (and anything inside it if expanded)
        const isCentralAssetsFolder = normPath === cleanAssetsDir || normPath.startsWith(`${cleanAssetsDir}/`);
        if (isCentralAssetsFolder) {
            rowEl.classList.add(APOLO_SATELLITE_HIDDEN_CLASS);
            titleEl.classList.add(APOLO_SATELLITE_HIDDEN_CLASS);
            mkWrapper?.classList.add(APOLO_SATELLITE_HIDDEN_CLASS);
            mkNode?.classList.add(APOLO_SATELLITE_HIDDEN_CLASS);
            continue;
        }

        // 2. Never hide regular user folders (including Make.md Folder Notes / Spaces)
        if (titleEl.classList.contains('nav-folder-title')) {
            rowEl.classList.remove(APOLO_SATELLITE_HIDDEN_CLASS);
            titleEl.classList.remove(APOLO_SATELLITE_HIDDEN_CLASS);
            mkWrapper?.classList.remove(APOLO_SATELLITE_HIDDEN_CLASS);
            mkNode?.classList.remove(APOLO_SATELLITE_HIDDEN_CLASS);
            continue;
        }

        // 3. Hide unmigrated legacy v1 sibling satellites (only non-.md satellites when a sibling .apnote exists)
        const parsed = parseSatelliteFilename(normPath);
        const shouldHideLegacySatellite =
            parsed !== null &&
            parsed.kind !== 'md' &&
            parsed.kind !== 'apnote' &&
            isSatelliteFile(normPath, (apnotePath) => {
                if (apnoteSet.has(apnotePath)) return true;
                if (vault?.getAbstractFileByPath?.(apnotePath) != null) return true;
                return false;
            });

        if (shouldHideLegacySatellite) {
            rowEl.classList.add(APOLO_SATELLITE_HIDDEN_CLASS);
            titleEl.classList.add(APOLO_SATELLITE_HIDDEN_CLASS);
            mkWrapper?.classList.add(APOLO_SATELLITE_HIDDEN_CLASS);
            mkNode?.classList.add(APOLO_SATELLITE_HIDDEN_CLASS);
        } else {
            rowEl.classList.remove(APOLO_SATELLITE_HIDDEN_CLASS);
            titleEl.classList.remove(APOLO_SATELLITE_HIDDEN_CLASS);
            mkWrapper?.classList.remove(APOLO_SATELLITE_HIDDEN_CLASS);
            mkNode?.classList.remove(APOLO_SATELLITE_HIDDEN_CLASS);
        }
    }
}

/** Removes all File Explorer / Make.md cloaking classes on unload. */
export function removeFileExplorerCloaking(root: ParentNode): void {
    const els = root.querySelectorAll<HTMLElement>(`.${APOLO_SATELLITE_HIDDEN_CLASS}`);
    for (let i = 0; i < els.length; i++) {
        els[i].classList.remove(APOLO_SATELLITE_HIDDEN_CLASS);
    }
}
