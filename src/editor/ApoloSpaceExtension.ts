import { EditorSelection, EditorState, type Extension, Prec, RangeSetBuilder, StateEffect, StateField, type Transaction } from '@codemirror/state';
import {
    Decoration,
    type DecorationSet,
    EditorView,
    keymap,
    ViewPlugin,
    type ViewUpdate,
    WidgetType,
} from '@codemirror/view';

import { BoxRegistry } from '../core/BoxRegistry.ts';
import type { BoxAccentColor, BoxBgTheme, BoxGridStyle } from '../core/types.ts';
import { sanitizeBoxId } from '../io/ApnoteBundle.ts';
import { createDotsIcon } from '../ui/theme.ts';
import { escapeRegExp, normalizeBoxId, parseApoloSpaceHtml, parseApoloSpaceBlock } from './space/SpaceMarkup.ts';
export * from './space/SpaceMarkup.ts';
export { BoxRegistry };

export const boxRegistryUpdateEffect = StateEffect.define<void>();

let configuredLivePreviewField: StateField<boolean> | null = null;

/**
 * Configures the Obsidian `editorLivePreviewField` StateField via explicit import
 * from the host entry point (`src/main.ts`), avoiding runtime CommonJS `require` calls
 * in editor extension code.
 */
export function configureLivePreviewField(field: StateField<boolean> | null): void {
    configuredLivePreviewField = field;
}

export function getConfiguredLivePreviewField(): StateField<boolean> | null {
    return configuredLivePreviewField;
}

export interface BoxWidgetSnapshot {
    height: number;
    gridVisible: boolean;
    gridStyle: string;
    bgTheme: string;
    customBgColor?: string;
    accentColor: string;
    gridDensity: number;
    borderOutline: boolean;
    snapActive: boolean;
}

export class ApoloSpaceWidget extends WidgetType {
    readonly height: number;
    readonly id: string;
    readonly snapshot: BoxWidgetSnapshot;

    constructor(height: number, id: string, snapshot?: BoxWidgetSnapshot) {
        super();
        this.height = height;
        this.id = id;
        const sidecarHeight = BoxRegistry.getHeight(id);
        this.snapshot = snapshot ?? {
            height: Math.max(120, sidecarHeight ?? height),
            gridVisible: BoxRegistry.isGridVisible(id),
            gridStyle: BoxRegistry.getGridStyle(id),
            bgTheme: BoxRegistry.getBgTheme(id),
            customBgColor: BoxRegistry.getCustomBgColor(id),
            accentColor: BoxRegistry.getAccentColor(id),
            gridDensity: BoxRegistry.getGridDensity(id),
            borderOutline: BoxRegistry.isBorderOutline(id),
            snapActive: BoxRegistry.isSnapActive(id),
        };
    }

    get estimatedHeight(): number {
        return Math.max(120, BoxRegistry.getHeight(this.id) ?? this.snapshot.height);
    }

    toDOM(): HTMLElement {
        const sidecarHeight = BoxRegistry.getHeight(this.id);
        const effectiveHeight = Math.max(120, sidecarHeight ?? this.snapshot.height);

        const div = document.createElement('div');
        div.className = 'apolo-space-block apolo-space-widget apolo-space';
        div.dataset.apoloSpaceId = this.id;
        div.dataset.apoloSpace = this.id;
        div.dataset.apoloHeight = String(effectiveHeight);
        div.dataset.apoloGrid = (BoxRegistry.isGridVisible(this.id) ?? this.snapshot.gridVisible) ? 'true' : 'false';
        div.dataset.apoloGridStyle = BoxRegistry.getGridStyle(this.id) ?? this.snapshot.gridStyle;
        const effectiveBgTheme = BoxRegistry.getBgTheme(this.id) ?? this.snapshot.bgTheme;
        div.dataset.apoloBgTheme = effectiveBgTheme;
        div.dataset.apoloAccent = BoxRegistry.getAccentColor(this.id) ?? this.snapshot.accentColor;
        div.dataset.apoloBorder = (BoxRegistry.isBorderOutline(this.id) ?? this.snapshot.borderOutline) ? 'true' : 'false';
        div.dataset.apoloSnap = (BoxRegistry.isSnapActive(this.id) ?? this.snapshot.snapActive) ? 'true' : 'false';
        const density = BoxRegistry.getGridDensity(this.id) ?? this.snapshot.gridDensity ?? 32;
        div.dataset.apoloGridDensity = String(density);
        const effectiveWidth = div.clientWidth || div.offsetWidth || 800;
        const stepPx = Math.round((effectiveWidth / density) * 100) / 100;
        div.style.setProperty('--apolo-grid-step', `${stepPx}px`);

        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(() => {
                if (div.isConnected) {
                    const actualW = div.clientWidth || div.offsetWidth || 800;
                    const updatedStep = Math.round((actualW / density) * 100) / 100;
                    div.style.setProperty('--apolo-grid-step', `${updatedStep}px`);
                }
            });
        }

        const customBg = BoxRegistry.getCustomBgColor(this.id) ?? this.snapshot.customBgColor;
        if (customBg) {
            div.style.setProperty('background-color', customBg, 'important');
        } else if (effectiveBgTheme === 'pitch-black') {
            div.style.setProperty('background-color', '#000000', 'important');
        } else if (effectiveBgTheme === 'graphite') {
            div.style.setProperty('background-color', '#27272a', 'important');
        } else if (effectiveBgTheme === 'transparent') {
            div.style.setProperty('background-color', 'transparent', 'important');
        } else {
            div.style.removeProperty('background-color');
        }
        div.style.setProperty('height', `${effectiveHeight}px`, 'important');
        div.style.setProperty('min-height', `${effectiveHeight}px`, 'important');
        div.style.setProperty('width', '100%', 'important');
        div.style.setProperty('display', 'block', 'important');
        div.style.setProperty('user-select', 'none', 'important');

        // Subtle top-right 3-dots button for space settings
        const optionsBtn = document.createElement('button');
        optionsBtn.className = 'apolo-box-options-btn clickable-icon';
        optionsBtn.type = 'button';
        optionsBtn.dataset.apoloBoxId = this.id;
        optionsBtn.setAttribute('aria-label', 'Opciones del espacio');
        optionsBtn.appendChild(createDotsIcon());
        div.appendChild(optionsBtn);

        // 44px touch-target bottom resize handle (strictly for vertical dragging)
        const handle = document.createElement('div');
        handle.className = 'apolo-box-handle';
        handle.dataset.apoloHandleId = this.id;
        handle.setAttribute('role', 'button');
        handle.setAttribute('aria-label', 'Redimensionar caja de dibujo');

        const bar = document.createElement('div');
        bar.className = 'apolo-box-handle-bar';

        handle.appendChild(bar);
        div.appendChild(handle);

        return div;
    }

    updateDOM(dom: HTMLElement): boolean {
        const effectiveHeight = this.snapshot.height;
        dom.style.setProperty('height', `${effectiveHeight}px`, 'important');
        dom.style.setProperty('min-height', `${effectiveHeight}px`, 'important');
        dom.dataset.apoloHeight = String(effectiveHeight);
        dom.dataset.apoloGrid = this.snapshot.gridVisible ? 'true' : 'false';
        const effectiveBgTheme = (this.snapshot.bgTheme as BoxBgTheme) || BoxRegistry.getBgTheme(this.id);
        dom.dataset.apoloBgTheme = effectiveBgTheme;
        dom.dataset.apoloAccent = this.snapshot.accentColor;
        dom.dataset.apoloBorder = this.snapshot.borderOutline ? 'true' : 'false';
        dom.dataset.apoloSnap = this.snapshot.snapActive ? 'true' : 'false';
        const density = this.snapshot.gridDensity ?? BoxRegistry.getGridDensity(this.id) ?? 32;
        dom.dataset.apoloGridDensity = String(density);
        const effectiveWidth = dom.clientWidth || dom.offsetWidth || 800;
        const stepPx = Math.round((effectiveWidth / density) * 100) / 100;
        dom.style.setProperty('--apolo-grid-step', `${stepPx}px`);

        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(() => {
                if (dom.isConnected) {
                    const actualW = dom.clientWidth || dom.offsetWidth || 800;
                    const updatedStep = Math.round((actualW / density) * 100) / 100;
                    dom.style.setProperty('--apolo-grid-step', `${updatedStep}px`);
                }
            });
        }

        const customBg = this.snapshot.customBgColor ?? BoxRegistry.getCustomBgColor(this.id);
        if (customBg) {
            dom.style.setProperty('background-color', customBg, 'important');
        } else if (effectiveBgTheme === 'pitch-black') {
            dom.style.setProperty('background-color', '#000000', 'important');
        } else if (effectiveBgTheme === 'graphite') {
            dom.style.setProperty('background-color', '#27272a', 'important');
        } else if (effectiveBgTheme === 'transparent') {
            dom.style.setProperty('background-color', 'transparent', 'important');
        } else {
            dom.style.removeProperty('background-color');
        }
        return true;
    }

    ignoreEvent(): boolean {
        return true;
    }

    eq(other: ApoloSpaceWidget): boolean {
        return (
            this.id === other.id &&
            this.snapshot.height === other.snapshot.height &&
            this.snapshot.gridVisible === other.snapshot.gridVisible &&
            this.snapshot.gridStyle === other.snapshot.gridStyle &&
            this.snapshot.bgTheme === other.snapshot.bgTheme &&
            this.snapshot.customBgColor === other.snapshot.customBgColor &&
            this.snapshot.accentColor === other.snapshot.accentColor &&
            this.snapshot.gridDensity === other.snapshot.gridDensity &&
            this.snapshot.borderOutline === other.snapshot.borderOutline &&
            this.snapshot.snapActive === other.snapshot.snapActive
        );
    }
}

interface SpaceDecorationItem {
    from: number;
    to: number;
    height: number;
    id: string;
    hidden?: boolean;
}

export function isLivePreviewState(
    state: EditorState,
    field: StateField<boolean> | null = configuredLivePreviewField,
): boolean {
    if (!field) return true;
    try {
        const lp = state.field(field, false);
        return lp === undefined ? true : Boolean(lp);
    } catch {
        return true;
    }
}

function buildBoxIdPattern(boxIds: Iterable<string>): string {
    const variants: string[] = [];
    const seen = new Set<string>();
    for (const rawId of boxIds) {
        if (!rawId) continue;
        const safeId = sanitizeBoxId(rawId);
        for (const candidate of [safeId, rawId]) {
            if (candidate && !seen.has(candidate)) {
                seen.add(candidate);
                variants.push(escapeRegExp(candidate));
            }
        }
    }
    return variants.join('|');
}

function extendToAdjacentFallbackEmbed(doc: EditorState['doc'], endLineNumber: number, boxId: string): number {
    const baseEndLine = doc.line(endLineNumber);
    let lineNum = endLineNumber + 1;
    while (lineNum <= doc.lines && doc.line(lineNum).text.trim() === '') {
        lineNum++;
    }
    if (lineNum > doc.lines) return baseEndLine.to;
    const candidateLine = doc.line(lineNum);
    const idPattern = buildBoxIdPattern([boxId]);
    if (!idPattern) return baseEndLine.to;
    const embedLineRegex = new RegExp(
        `^\\s*!\\[\\[\\.?[^\\]\\r\\n]+\\.(?:${idPattern})\\.svg(?:\\|[^\\]]*)?\\]\\]\\s*$`,
        'i',
    );
    if (embedLineRegex.test(candidateLine.text)) {
        return candidateLine.to;
    }
    return baseEndLine.to;
}

function buildApoloSpaceDecorations(state: EditorState): DecorationSet {
    if (!isLivePreviewState(state)) {
        return Decoration.none;
    }

    const builder = new RangeSetBuilder<Decoration>();
    const doc = state.doc;
    const text = doc.toString();
    const items: SpaceDecorationItem[] = [];
    const seenIds = new Set<string>();

    // 1. Match HTML div blocks: <div class="apolo-space" data-apolo-space="..." style="height:...px;"></div>
    const htmlRegex = /<div\s+[^>]*data-apolo-space(?:-id)?=(?:"[^"]+"|'[^']+'|[^\s>]+)[^>]*>\s*<\/div>/gi;
    let match: RegExpExecArray | null;
    while ((match = htmlRegex.exec(text)) !== null) {
        const parsed = parseApoloSpaceHtml(match[0]);
        if (parsed && parsed.id && !seenIds.has(parsed.id)) {
            seenIds.add(parsed.id);
            if (parsed.gridDensity !== undefined) {
                BoxRegistry.setGridDensity(parsed.id, parsed.gridDensity);
            }
            if (parsed.gridStyle !== undefined) {
                BoxRegistry.setGridStyle(parsed.id, parsed.gridStyle);
            }
            if (parsed.bgTheme !== undefined && parsed.bgTheme !== 'default') {
                BoxRegistry.setBgTheme(parsed.id, parsed.bgTheme);
            }
            if (parsed.accentColor !== undefined) {
                BoxRegistry.setAccentColor(parsed.id, parsed.accentColor);
            }
            const line = doc.lineAt(match.index);
            items.push({
                from: line.from,
                to: extendToAdjacentFallbackEmbed(doc, line.number, parsed.id),
                height: parsed.height,
                id: parsed.id,
            });
        }
    }

    // 2. Match ```apolo-space ... ``` codeblocks
    const codeRegex = /```apolo-space\b([\s\S]*?)```/gi;
    while ((match = codeRegex.exec(text)) !== null) {
        const parsed = parseApoloSpaceBlock(match[1]);
        if (parsed && parsed.id && !seenIds.has(parsed.id)) {
            seenIds.add(parsed.id);
            if (parsed.gridDensity !== undefined) {
                BoxRegistry.setGridDensity(parsed.id, parsed.gridDensity);
            }
            if (parsed.gridStyle !== undefined) {
                BoxRegistry.setGridStyle(parsed.id, parsed.gridStyle);
            }
            if (parsed.bgTheme !== undefined && parsed.bgTheme !== 'default') {
                BoxRegistry.setBgTheme(parsed.id, parsed.bgTheme);
            }
            if (parsed.accentColor !== undefined) {
                BoxRegistry.setAccentColor(parsed.id, parsed.accentColor);
            }
            const startLine = doc.lineAt(match.index);
            const endLine = doc.lineAt(match.index + match[0].length);
            items.push({
                from: startLine.from,
                to: extendToAdjacentFallbackEmbed(doc, endLine.number, parsed.id),
                height: parsed.height,
                id: parsed.id,
            });
        }
    }

    // 3. Also hide any standalone/non-adjacent fallback SVG embed lines for active boxes
    if (seenIds.size > 0) {
        const allIdsPattern = buildBoxIdPattern(seenIds);
        if (allIdsPattern) {
            const standaloneEmbedRegex = new RegExp(
                `^\\s*!\\[\\[\\.?[^\\]\\r\\n]+\\.(?:${allIdsPattern})\\.svg(?:\\|[^\\]]*)?\\]\\]\\s*$`,
                'i',
            );
            for (let lineNum = 1; lineNum <= doc.lines; lineNum++) {
                const line = doc.line(lineNum);
                const covered = items.some((it) => line.from >= it.from && line.to <= it.to);
                if (!covered && standaloneEmbedRegex.test(line.text)) {
                    items.push({
                        from: line.from,
                        to: line.to,
                        height: 0,
                        id: '',
                        hidden: true,
                    });
                }
            }
        }
    }

    // Sort items monotonically by start position as required by RangeSetBuilder
    items.sort((a, b) => a.from - b.from);

    for (const item of items) {
        if (item.from <= item.to) {
            if (item.hidden) {
                builder.add(
                    item.from,
                    item.to,
                    Decoration.replace({
                        block: true,
                    }),
                );
            } else {
                builder.add(
                    item.from,
                    item.to,
                    Decoration.replace({
                        widget: new ApoloSpaceWidget(item.height, item.id),
                        block: true,
                    }),
                );
            }
        } else {
            console.warn('[ApoloCanvas] Skipping malformed space block range:', item);
        }
    }

    return builder.finish();
}

export const apoloSpaceField = StateField.define<DecorationSet>({
    create(state: EditorState): DecorationSet {
        return buildApoloSpaceDecorations(state);
    },
    update(decorations: DecorationSet, tr): DecorationSet {
        const hasBoxEffect = tr.effects.some((e) => e.is(boxRegistryUpdateEffect));
        if (tr.docChanged || tr.reconfigured || hasBoxEffect) {
            return buildApoloSpaceDecorations(tr.state);
        }
        return decorations.map(tr.changes);
    },
    provide: (field) => [
        EditorView.decorations.from(field),
        EditorView.atomicRanges.of((view) => view.state.field(field, false) ?? Decoration.none),
    ],
});

export function collectSpaceRanges(state: EditorState): Array<{ from: number; to: number }> {
    const decos = state.field(apoloSpaceField, false);
    if (!decos) return [];
    const ranges: Array<{ from: number; to: number }> = [];
    const iter = decos.iter();
    while (iter.value) {
        ranges.push({ from: iter.from, to: iter.to });
        iter.next();
    }
    return ranges;
}

function isInsideAnySpaceRange(
    pos: number,
    ranges: ReadonlyArray<{ from: number; to: number }>,
): { from: number; to: number } | null {
    for (const r of ranges) {
        if (pos >= r.from && pos <= r.to) return r;
    }
    return null;
}

function findLineAboveSpace(
    state: EditorState,
    from: number,
    ranges: ReadonlyArray<{ from: number; to: number }>,
) {
    const doc = state.doc;
    let lineNum = doc.lineAt(from).number - 1;
    while (lineNum >= 1) {
        const line = doc.line(lineNum);
        const hit = isInsideAnySpaceRange(line.from, ranges);
        if (!hit) return line;
        lineNum = doc.lineAt(hit.from).number - 1;
    }
    return null;
}

function findLineBelowSpace(
    state: EditorState,
    to: number,
    ranges: ReadonlyArray<{ from: number; to: number }>,
) {
    const doc = state.doc;
    let lineNum = doc.lineAt(to).number + 1;
    while (lineNum <= doc.lines) {
        const line = doc.line(lineNum);
        const hit = isInsideAnySpaceRange(line.from, ranges);
        if (!hit) return line;
        lineNum = doc.lineAt(hit.to).number + 1;
    }
    return null;
}

export const apoloSpaceGuardFilter = EditorState.transactionFilter.of((tr: Transaction) => {
    if (!tr.selection || !isLivePreviewState(tr.state)) return tr;
    const sel = tr.selection.main;
    if (!sel.empty) return tr;

    const ranges = collectSpaceRanges(tr.state);
    if (ranges.length === 0) return tr;

    const hit = isInsideAnySpaceRange(sel.head, ranges);
    if (!hit) return tr;

    const above = findLineAboveSpace(tr.state, hit.from, ranges);
    const below = findLineBelowSpace(tr.state, hit.to, ranges);
    if (!above && !below) return tr;

    const prevHead = tr.startState.selection.main.head;
    let targetPos: number;
    if (prevHead < hit.from && below) {
        targetPos = below.from;
    } else if (prevHead > hit.to && above) {
        targetPos = above.to;
    } else if (above && below) {
        targetPos = (sel.head - hit.from) <= (hit.to - sel.head) ? above.to : below.from;
    } else {
        targetPos = above ? above.to : below!.from;
    }

    return [tr, { selection: EditorSelection.cursor(targetPos), scrollIntoView: true }];
});

function handleArrowJump(
    view: EditorView,
    direction: 'up' | 'down' | 'left' | 'right',
): boolean {
    if (!isLivePreviewState(view.state) || !view.state.selection.main.empty) return false;
    const head = view.state.selection.main.head;
    const doc = view.state.doc;
    const ranges = collectSpaceRanges(view.state);
    if (ranges.length === 0) return false;

    const curLine = doc.lineAt(head);
    const forward = direction === 'down' || direction === 'right';
    const hit = isInsideAnySpaceRange(head, ranges)
        ?? (direction === 'down'
            ? ranges.find((r) => doc.lineAt(r.from).number === curLine.number + 1) ?? null
            : direction === 'up'
                ? ranges.find((r) => doc.lineAt(r.to).number === curLine.number - 1) ?? null
                : direction === 'right' && head === curLine.to
                    ? ranges.find((r) => doc.lineAt(r.from).number === curLine.number + 1) ?? null
                    : direction === 'left' && head === curLine.from
                        ? ranges.find((r) => doc.lineAt(r.to).number === curLine.number - 1) ?? null
                        : null);
    if (!hit) return false;

    if (forward) {
        const below = findLineBelowSpace(view.state, hit.to, ranges);
        if (!below) return false;
        const target = direction === 'down'
            ? Math.min(below.from + (head - curLine.from), below.to)
            : below.from;
        view.dispatch({ selection: EditorSelection.cursor(target), scrollIntoView: true });
        return true;
    }

    const above = findLineAboveSpace(view.state, hit.from, ranges);
    if (!above) return false;
    const target = direction === 'up'
        ? Math.min(above.from + (head - curLine.from), above.to)
        : above.to;
    view.dispatch({ selection: EditorSelection.cursor(target), scrollIntoView: true });
    return true;
}

export const apoloSpaceNavigationKeymap = Prec.high(keymap.of([
    { key: 'ArrowDown', run: (view) => handleArrowJump(view, 'down') },
    { key: 'ArrowUp', run: (view) => handleArrowJump(view, 'up') },
    { key: 'ArrowRight', run: (view) => handleArrowJump(view, 'right') },
    { key: 'ArrowLeft', run: (view) => handleArrowJump(view, 'left') },
    {
        key: 'Backspace',
        run: (view) => {
            if (!isLivePreviewState(view.state) || !view.state.selection.main.empty) return false;
            const head = view.state.selection.main.head;
            const doc = view.state.doc;
            const ranges = collectSpaceRanges(view.state);
            if (ranges.length === 0) return false;
            const curLine = doc.lineAt(head);
            const hit = isInsideAnySpaceRange(head, ranges)
                ?? (head === curLine.from
                    ? ranges.find((r) => doc.lineAt(r.to).number === curLine.number - 1) ?? null
                    : null);
            if (!hit) return false;
            const above = findLineAboveSpace(view.state, hit.from, ranges);
            if (above) {
                view.dispatch({ selection: EditorSelection.cursor(above.to), scrollIntoView: true });
            }
            return true;
        },
    },
    {
        key: 'Delete',
        run: (view) => {
            if (!isLivePreviewState(view.state) || !view.state.selection.main.empty) return false;
            const head = view.state.selection.main.head;
            const doc = view.state.doc;
            const ranges = collectSpaceRanges(view.state);
            if (ranges.length === 0) return false;
            const curLine = doc.lineAt(head);
            const hit = isInsideAnySpaceRange(head, ranges)
                ?? (head === curLine.to
                    ? ranges.find((r) => doc.lineAt(r.from).number === curLine.number + 1) ?? null
                    : null);
            if (!hit) return false;
            const below = findLineBelowSpace(view.state, hit.to, ranges);
            if (below) {
                view.dispatch({ selection: EditorSelection.cursor(below.from), scrollIntoView: true });
            }
            return true;
        },
    },
]));

export class ApoloSpaceSyncController {
    private view: EditorView;
    private unsubscribe: (() => void) | null = null;
    private lastViewportFrom = -1;
    private lastViewportTo = -1;
    private rafId: any = null;
    private usedRaf = false;

    constructor(view: EditorView) {
        this.view = view;
        this.unsubscribe = BoxRegistry.onChange(() => {
            this.requestSync();
        });
        this.hideFallbackEmbedDomNodes();
    }

    update(update: ViewUpdate): void {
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

export const apoloSpaceExtension: Extension = [
    Prec.highest(apoloSpaceField),
    apoloSpaceGuardFilter,
    apoloSpaceNavigationKeymap,
    apoloSpaceSyncPlugin,
];

export function createApoloSpaceExtension(livePreviewField?: StateField<boolean> | null): Extension {
    if (livePreviewField !== undefined) {
        configureLivePreviewField(livePreviewField);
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
