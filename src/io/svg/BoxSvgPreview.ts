import type { CanvasElement } from '../../core/types.ts';
import { createSvgFromMarkup, isDarkTheme } from '../../ui/theme.ts';
import { computeBoxPreviewSvgHash, renderBoxSvg } from './SvgSerializer.ts';
import type { BoxSvgRenderMeta } from './SvgTypes.ts';

/** Resolves theme polarity from the active DOM body when no explicit override is provided. */
export function resolveDomDarkTheme(explicit?: boolean): boolean {
    if (explicit !== undefined) return explicit;
    if (typeof document !== 'undefined' && document?.body?.classList) {
        if (document.body.classList.contains('theme-light')) return false;
        if (isDarkTheme()) return true;
    }
    return true;
}

/**
 * Renders or updates the inline `.apolo-box-preview-svg` wrapper inside a Reading View space box.
 */
export function syncBoxPreviewSvg(
    boxEl: HTMLElement,
    boxId: string,
    boxElements: readonly CanvasElement[],
    width: number,
    height: number,
    meta?: BoxSvgRenderMeta,
): void {
    let previewSvgWrap = boxEl.querySelector<HTMLElement>('.apolo-box-preview-svg');
    if (boxElements.length === 0) {
        if (previewSvgWrap) previewSvgWrap.remove();
        return;
    }
    if (!previewSvgWrap) {
        previewSvgWrap = document.createElement('div');
        previewSvgWrap.className = 'apolo-box-preview-svg';
        boxEl.appendChild(previewSvgWrap);
    }
    const targetW = Math.max(1, Math.round(width || 800));
    const effectiveMeta: BoxSvgRenderMeta = {
        ...meta,
        omitDefaultBg: true,
        isDarkTheme: resolveDomDarkTheme(meta?.isDarkTheme),
    };
    const svgHash = computeBoxPreviewSvgHash(boxId, boxElements, targetW, height, effectiveMeta);
    if (previewSvgWrap.dataset.apoloSvgHash !== svgHash || previewSvgWrap.children.length === 0) {
        const svgMarkup = renderBoxSvg(boxId, boxElements, targetW, height, effectiveMeta);
        const parsedSvg = createSvgFromMarkup(svgMarkup);
        previewSvgWrap.replaceChildren(parsedSvg);
        previewSvgWrap.dataset.apoloSvgHash = svgHash;
    }
}
