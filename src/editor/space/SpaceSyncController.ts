import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { BoxRegistry } from '../../core/BoxRegistry.ts';
import { sanitizeBoxId } from '../../io/ApnoteBundle.ts';
import { normalizeBoxId } from './SpaceMarkup.ts';
import { boxRegistryUpdateEffect, resolveBoxRegistryForState } from './SpaceDecorations.ts';

export class ApoloSpaceSyncController {
    private view: EditorView;
    private activeRegistry: BoxRegistry | null = null;
    private unsubscribe: (() => void) | null = null;
    private lastViewportFrom = -1;
    private lastViewportTo = -1;
    private rafId: any = null;
    private usedRaf = false;

    constructor(view: EditorView) {
        this.view = view;
        this.bindRegistry();
        this.hideFallbackEmbedDomNodes();
    }

    private bindRegistry(): void {
        const nextRegistry = resolveBoxRegistryForState(this.view.state);
        if (nextRegistry === this.activeRegistry) return;
        if (this.unsubscribe) {
            this.unsubscribe();
            this.unsubscribe = null;
        }
        this.activeRegistry = nextRegistry;
        if (nextRegistry) {
            this.unsubscribe = nextRegistry.onChange(() => {
                this.requestSync();
            });
        }
    }

    update(update: ViewUpdate): void {
        this.bindRegistry();
        if (update.viewportChanged) {
            const vp = update.view.viewport;
            if (vp.from !== this.lastViewportFrom || vp.to !== this.lastViewportTo) {
                this.lastViewportFrom = vp.from;
                this.lastViewportTo = vp.to;
                this.requestSync();
            }
        }
        this.hideFallbackEmbedDomNodes();
    }

    private hideFallbackEmbedDomNodes(): void {
        const root = this.view?.dom;
        if (!root || typeof root.querySelectorAll !== 'function') return;

        const docText = this.view.state?.doc?.toString() ?? '';
        const boxSafeIds = new Set<string>();
        const attrRegex = /data-apolo-space(?:-id)?=["']([^"']+)["']/gi;
        let m: RegExpExecArray | null;
        while ((m = attrRegex.exec(docText)) !== null) {
            const boxId = normalizeBoxId(m[1]);
            if (boxId) boxSafeIds.add(sanitizeBoxId(boxId).toLowerCase());
        }
        const codeIdRegex = /id:\s*(?:"([^"]+)"|'([^']+)'|([^\s\r\n#"']+))/gi;
        while ((m = codeIdRegex.exec(docText)) !== null) {
            const boxId = normalizeBoxId(m[1] ?? m[2] ?? m[3] ?? '');
            if (boxId) boxSafeIds.add(sanitizeBoxId(boxId).toLowerCase());
        }

        const embeds = root.querySelectorAll<HTMLElement>('.internal-embed[src$=".svg"], .internal-embed[src$=".SVG"]');
        for (let i = 0; i < embeds.length; i++) {
            const embedEl = embeds[i];
            const src = embedEl.getAttribute('src') || '';
            const filename = (src.split(/[\\/]/).pop() || '').toLowerCase();
            if (!filename) continue;
            let matchesBoxSvg = false;
            for (const safeId of boxSafeIds) {
                if (filename.endsWith(`.${safeId}.svg`)) {
                    matchesBoxSvg = true;
                    break;
                }
            }
            if (!matchesBoxSvg && (/^n_[a-z0-9_-]{6,32}\.[a-z0-9_-]+\.svg$/i.test(filename) || /^\.?[^/\\]+\.c_[a-z0-9]{4,}\.svg$/i.test(filename))) {
                matchesBoxSvg = true;
            }
            if (!matchesBoxSvg) continue;

            embedEl.classList.add('apolo-fallback-embed-hidden');
            const cmEmbedBlock = embedEl.closest?.('.cm-embed-block') as HTMLElement | null;
            if (cmEmbedBlock && !cmEmbedBlock.querySelector('.apolo-space-block')) {
                cmEmbedBlock.classList.add('apolo-fallback-embed-hidden');
            }
        }
    }

    private requestSync(): void {
        if (this.rafId !== null) return;
        if (typeof requestAnimationFrame === 'function') {
            this.usedRaf = true;
            this.rafId = requestAnimationFrame(() => {
                this.rafId = null;
                if (this.view.dom?.isConnected) {
                    this.view.dispatch({
                        effects: boxRegistryUpdateEffect.of(),
                    });
                }
            });
        } else {
            this.usedRaf = false;
            this.rafId = setTimeout(() => {
                this.rafId = null;
                if (this.view.dom?.isConnected) {
                    this.view.dispatch({
                        effects: boxRegistryUpdateEffect.of(),
                    });
                }
            }, 16);
        }
    }

    destroy(): void {
        if (this.rafId !== null) {
            if (this.usedRaf && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(this.rafId);
            } else {
                clearTimeout(this.rafId);
            }
            this.rafId = null;
        }
        if (this.unsubscribe) {
            this.unsubscribe();
            this.unsubscribe = null;
        }
    }
}

export const apoloSpaceSyncPlugin = ViewPlugin.fromClass(ApoloSpaceSyncController);
