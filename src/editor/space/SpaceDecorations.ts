import { EditorState, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view';
import { BoxRegistry, type BoxRegistryLease } from '../../core/BoxRegistry.ts';
import { sanitizeBoxId } from '../../io/ApnoteBundle.ts';
import { escapeRegExp, parseApoloSpaceHtml, parseApoloSpaceBlock } from './SpaceMarkup.ts';
import { ApoloSpaceWidget } from './SpaceWidget.ts';

export const boxRegistryUpdateEffect = StateEffect.define<void>();

export type BoxRegistryResolver = (state: EditorState) => BoxRegistry | null | undefined;
export type BoxRegistryLeaseAcquirer = (state: EditorState) => BoxRegistryLease | null | undefined;

let configuredLivePreviewField: StateField<boolean> | null = null;
let configuredBoxRegistryResolver: BoxRegistryResolver | null = null;
let configuredBoxRegistryLeaseAcquirer: BoxRegistryLeaseAcquirer | null = null;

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

export function configureBoxRegistryResolver(resolver: BoxRegistryResolver | null): void {
    configuredBoxRegistryResolver = resolver;
}

export function configureBoxRegistryLeaseAcquirer(acquirer: BoxRegistryLeaseAcquirer | null): void {
    configuredBoxRegistryLeaseAcquirer = acquirer;
}

export function hasBoxRegistryLeaseAcquirer(): boolean {
    return configuredBoxRegistryLeaseAcquirer !== null;
}

export function resolveBoxRegistryForState(state: EditorState): BoxRegistry | null {
    try {
        return configuredBoxRegistryResolver?.(state) ?? null;
    } catch {
        return null;
    }
}

export function acquireBoxRegistryLeaseForState(state: EditorState): BoxRegistryLease | null {
    try {
        return configuredBoxRegistryLeaseAcquirer?.(state) ?? null;
    } catch {
        return null;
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
    const registry = resolveBoxRegistryForState(state) ?? new BoxRegistry();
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
                registry.setGridDensity(parsed.id, parsed.gridDensity);
            }
            if (parsed.gridStyle !== undefined) {
                registry.setGridStyle(parsed.id, parsed.gridStyle);
            }
            if (parsed.bgTheme !== undefined && parsed.bgTheme !== 'default') {
                registry.setBgTheme(parsed.id, parsed.bgTheme);
            }
            if (parsed.accentColor !== undefined) {
                registry.setAccentColor(parsed.id, parsed.accentColor);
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
                registry.setGridDensity(parsed.id, parsed.gridDensity);
            }
            if (parsed.gridStyle !== undefined) {
                registry.setGridStyle(parsed.id, parsed.gridStyle);
            }
            if (parsed.bgTheme !== undefined && parsed.bgTheme !== 'default') {
                registry.setBgTheme(parsed.id, parsed.bgTheme);
            }
            if (parsed.accentColor !== undefined) {
                registry.setAccentColor(parsed.id, parsed.accentColor);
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
                        widget: new ApoloSpaceWidget(item.height, item.id, registry),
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
