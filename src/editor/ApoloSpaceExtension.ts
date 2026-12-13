import { type Extension, Prec, StateField } from '@codemirror/state';
import { BoxRegistry, BoxRegistryManager } from '../core/BoxRegistry.ts';
import { normalizeBoxId } from './space/SpaceMarkup.ts';
import {
    apoloSpaceField,
    configureBoxRegistryLeaseAcquirer,
    configureBoxRegistryResolver,
    configureLivePreviewField,
    type BoxRegistryLeaseAcquirer,
    type BoxRegistryResolver,
} from './space/SpaceDecorations.ts';
import { apoloSpaceGuardFilter, apoloSpaceNavigationKeymap } from './space/SpaceNavigation.ts';
import { apoloSpaceSyncPlugin } from './space/SpaceSyncController.ts';

export * from './space/SpaceMarkup.ts';
export { BoxRegistry, BoxRegistryManager };
export * from './space/SpaceWidget.ts';
export * from './space/SpaceDecorations.ts';
export * from './space/SpaceNavigation.ts';
export * from './space/SpaceSyncController.ts';

export const apoloSpaceExtension: Extension = [
    Prec.highest(apoloSpaceField),
    apoloSpaceGuardFilter,
    apoloSpaceNavigationKeymap,
    apoloSpaceSyncPlugin,
];

export function createApoloSpaceExtension(
    livePreviewField?: StateField<boolean> | null,
    boxRegistryResolver?: BoxRegistryResolver | null,
    boxRegistryLeaseAcquirer?: BoxRegistryLeaseAcquirer | null,
): Extension {
    if (livePreviewField !== undefined) {
        configureLivePreviewField(livePreviewField);
    }
    if (boxRegistryResolver !== undefined) {
        configureBoxRegistryResolver(boxRegistryResolver);
    }
    if (boxRegistryLeaseAcquirer !== undefined) {
        configureBoxRegistryLeaseAcquirer(boxRegistryLeaseAcquirer);
    }
    return apoloSpaceExtension;
}

/**
 * Returns true if `spaceEl` is a duplicate occurrence of `boxId` inside a Reading Mode
 * preview container (an earlier non-hidden element with the same boxId already precedes it).
 */
export function isDuplicatePreviewSpaceElement(spaceEl: HTMLElement, boxId: string): boolean {
    const normalizedId = normalizeBoxId(boxId);
    if (!normalizedId || !spaceEl) return false;
    const previewRoot = spaceEl.closest?.('.markdown-preview-view, .markdown-rendered');
    if (!previewRoot) return false;

    const candidates = previewRoot.querySelectorAll<HTMLElement>(
        '.apolo-space-block, .apolo-space, [data-apolo-space], [data-apolo-space-id]',
    );
    let foundEarlierMatch = false;
    for (let i = 0; i < candidates.length; i++) {
        const other = candidates[i];
        if (other === spaceEl) {
            return foundEarlierMatch;
        }
        if (other.classList?.contains('apolo-duplicate-space-hidden')) {
            continue;
        }
        const rawOtherId = other.dataset?.apoloSpace
            || other.dataset?.apoloSpaceId
            || other.getAttribute?.('data-apolo-space')
            || other.getAttribute?.('data-apolo-space-id')
            || '';
        if (normalizeBoxId(rawOtherId) === normalizedId) {
            foundEarlierMatch = true;
        }
    }
    return false;
}
