import { sanitizeBoxId } from '../../io/ApnoteBundle.ts';
import { Transaction } from '@codemirror/state';
import type { App, Editor, TFile } from 'obsidian';
import type { EditorView } from '@codemirror/view';
import type { BoundingBox, CanvasElement } from '../../core/types.ts';
import {
    applySpaceMutationToMarkdown, escapeRegExp, htmlEscapeAttribute,
    findApoloSpaceBlockLineInMarkdown,
    normalizeBoxId,
    scanApoloSpaceLines,
    type SpaceMutation,
} from '../../editor/ApoloSpaceExtension.ts';
import { findCanvasInsertionLine } from '../../editor/CanvasInsertion.ts';
import {
    findBestMatchingLine,
    findBestMatchingPreviewBlock,
    type PreviewBlockInfo,
} from '../anchoring/SmartAnchor.ts';
import { isScreenPointForbidden } from '../anchoring/InkBoundary.ts';

export interface EditorAdapterHost {
    isDestroyed(): boolean;
    isReadonly(): boolean;
    isFocusMode(): boolean;
    getFocusWidth(): number;
    isPenEnabled(): boolean;
    hasActiveHandleDrag(): boolean;
    shouldRejectTouch(): boolean;
    isPalmRejected(): boolean;
    isAnyMenuOpen(): boolean;
    getScroller(): HTMLElement;
    getEditor(): Editor | null;
    getApp(): App;
    getFile(): TFile;
    getZoom(): number;
    getCurrentScroll(): { left: number; top: number };
    getElements(): readonly CanvasElement[];
    reanchorElement(element: CanvasElement, line: number, text?: string, deltaV?: number): void;
    getElementDocBounds(element: CanvasElement): BoundingBox;
    getDocumentContentBounds(): { contentTop: number };
    findSpaceElementById(spaceId: string): HTMLElement | null;
    getPendingText(): EditorView['state']['doc'] | undefined;
    clearPendingText(): void;
    queueSave(file: TFile): void;
    rebuildIndex(): void;
    persistSoon(): void;
    markRenderDirty(dirty: boolean): void;
    schedulePaint(): void;
}

/**
 * Encapsulates CodeMirror/DOM editor-adapter logic (Phase 3.6):
 * - Block position cache & debounced reanchor / preview-reanchor timers
 * - Pending space mutations queue
 * - CodeMirror & Reading-mode block coordinate lookup and smart re-anchoring
 * - Preview spacing synchronization & canvas insertion line calculation
 * - Safe editor focusing guards against drawing boxes, menus, and palm rejection
 */
export class EditorAdapter {
    readonly blockPositionCache = new Map<string, number>();
    readonly pendingSpaceMutations: SpaceMutation[] = [];
    private reanchorTimer: number | null = null;
    private previewReanchorTimer: number | null = null;
    private spacerDebounceTimer: number | null = null;

    clearPositionCache(): void {
        this.blockPositionCache.clear();
    }

    scheduleReanchor(delayMs: number, onReanchor: () => void): void {
        if (this.reanchorTimer !== null) {
            clearTimeout(this.reanchorTimer);
        }
        this.reanchorTimer = setTimeout(() => {
            this.reanchorTimer = null;
            onReanchor();
        }, delayMs) as unknown as number;
    }

    schedulePreviewReanchor(delayMs: number, onReanchor: () => void): void {
        if (this.previewReanchorTimer !== null) {
            clearTimeout(this.previewReanchorTimer);
        }
        this.previewReanchorTimer = setTimeout(() => {
            this.previewReanchorTimer = null;
            onReanchor();
        }, delayMs) as unknown as number;
    }

    queueSpaceMutation(mutation: SpaceMutation, delayMs: number, onFlush: () => void): void {
        this.pendingSpaceMutations.push(mutation);
        if (this.spacerDebounceTimer !== null) {
            clearTimeout(this.spacerDebounceTimer);
        }
        this.spacerDebounceTimer = setTimeout(() => {
            this.spacerDebounceTimer = null;
            onFlush();
        }, delayMs) as unknown as number;
    }

    async flushSpaceMutations(editor: Editor | undefined, app: App, file: TFile): Promise<void> {
        if (this.spacerDebounceTimer !== null) clearTimeout(this.spacerDebounceTimer);
        this.spacerDebounceTimer = null;
        const mutations = this.drainSpaceMutations();
        if (mutations.length === 0) return;

        // If in Edit mode, update the active editor via CodeMirror transaction without
        // polluting the editor's undo history (Transaction.addToHistory.of(false))!
        if (editor) {
            try {
                const cm = (editor as any)?.cm as EditorView | undefined;
                if (cm && cm.state && cm.state.doc) {
                    const doc = cm.state.doc;
                    const changes: { from: number; to: number; insert: string }[] = [];
                    for (const mut of mutations) {
                        const isDelete = !!mut.remove || mut.type === 'delete';
                        const isInsert = !!mut.isNew || mut.type === 'insert';
                        if (isInsert) continue;

                        const height = mut.height ?? 240;
                        const normalizedMutId = normalizeBoxId(mut.id);
                        const safeMutId = escapeRegExp(normalizedMutId);
                        const safeEscapedMutId = escapeRegExp(htmlEscapeAttribute(normalizedMutId));
                        const mutPattern = safeEscapedMutId === safeMutId ? safeMutId : `(?:${safeEscapedMutId}|${safeMutId})`;
                        const idRegex = new RegExp(`<div\\s+[^>]*data-apolo-space(?:-id)?=["']${mutPattern}["'][^>]*>`, 'i');

                        for (let l = 1; l <= doc.lines; l++) {
                            const line = doc.line(l);
                            if (line.text.includes('data-apolo-space') && idRegex.test(line.text)) {
                                if (isDelete) {
                                    let endLineNum = l;
                                    let probeLineNum = l + 1;
                                    while (probeLineNum <= doc.lines && doc.line(probeLineNum).text.trim() === '') {
                                        probeLineNum++;
                                    }
                                    if (probeLineNum <= doc.lines) {
                                        const candidateLine = doc.line(probeLineNum);
                                        const safeSvgId = escapeRegExp(sanitizeBoxId(normalizedMutId));
                                        const rawSvgId = escapeRegExp(normalizedMutId);
                                        const fallbackPattern = safeSvgId === rawSvgId ? safeSvgId : `(?:${safeSvgId}|${rawSvgId})`;
                                        const fallbackRegex = new RegExp(`^\\s*!\\[\\[\\.?[^\\]\\r\\n]+\\.${fallbackPattern}\\.svg(?:\\|[^\\]]*)?\\]\\]\\s*$`, 'i');
                                        if (fallbackRegex.test(candidateLine.text)) {
                                            endLineNum = probeLineNum;
                                        }
                                    }
                                    const from = line.from;
                                    const to = endLineNum < doc.lines ? doc.line(endLineNum + 1).from : doc.line(endLineNum).to;
                                    changes.push({ from, to, insert: '' });
                                } else {
                                    const match = line.text.match(idRegex);
                                    if (match) {
                                        const oldTag = match[0];
                                        let newTag = oldTag;
                                        if (/data-h=["']\d+["']/i.test(newTag)) {
                                            newTag = newTag.replace(/data-h=["']\d+["']/i, `data-h="${height}"`);
                                        } else {
                                            newTag = newTag.replace(/>$/, ` data-h="${height}">`);
                                        }
                                        if (/height:\s*\d+px/i.test(newTag)) {
                                            newTag = newTag.replace(/(height:\s*)\d+px/i, `$1${height}px`);
                                        }
                                        if (newTag !== oldTag) {
                                            const newText = line.text.replace(oldTag, () => newTag);
                                            changes.push({ from: line.from, to: line.to, insert: newText });
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if (changes.length > 0) {
                        changes.sort((a, b) => a.from - b.from);
                        cm.dispatch({
                            changes,
                            annotations: Transaction.addToHistory.of(false),
                        });
                        cm.requestMeasure();
                    }

                    // Fallback path ONLY for insert type mutations
                    const insertMutations = mutations.filter(m => !!m.isNew || m.type === 'insert');
                    if (insertMutations.length > 0) {
                        const currentDoc = cm.state.doc;
                        const docStr = currentDoc.toString();
                        let updated = docStr;
                        for (const mut of insertMutations) {
                            updated = applySpaceMutationToMarkdown(updated, mut);
                        }
                        if (updated !== docStr) {
                            cm.dispatch({
                                changes: { from: 0, to: currentDoc.length, insert: updated },
                                annotations: Transaction.addToHistory.of(false),
                            });
                            cm.requestMeasure();
                        }
                    }
                    return;
                }
            } catch (err) {
                console.error('[ApoloCanvas] Error updating space block via editor transaction:', err);
            }
        }

        try {
            await app.vault.process(file, (content) => {
                let updated = content;
                for (const mut of mutations) {
                    updated = applySpaceMutationToMarkdown(updated, mut);
                }
                return updated;
            });
        } catch (err) {
            console.error('[ApoloCanvas] Error updating space block via vault.process:', err);
        }
    }

    drainSpaceMutations(): SpaceMutation[] {
        if (this.pendingSpaceMutations.length === 0) return [];
        const copy = this.pendingSpaceMutations.slice();
        this.pendingSpaceMutations.length = 0;
        return copy;
    }

    getContentGeometry(host: EditorAdapterHost): { left: number; width: number } {
        if (host.isFocusMode()) return { left: 0, width: host.getFocusWidth() };
        const scroller = host.getScroller();
        const zoom = host.getZoom();
        const scroll = host.getCurrentScroll();
        const scrollerRect = scroller.getBoundingClientRect();
        const candidateSelectors = [
            '.cm-content',
            '.markdown-preview-sizer',
            '.markdown-preview-section',
            '.cm-sizer',
        ];
        let contentEl: HTMLElement | null = null;
        for (const sel of candidateSelectors) {
            const el = scroller.querySelector<HTMLElement>(sel);
            if (el && el.offsetWidth > 0) {
                contentEl = el;
                break;
            }
        }
        if (!contentEl) {
            return { left: 0, width: Math.max(1, scroller.clientWidth / zoom) };
        }
        const rect = contentEl.getBoundingClientRect();
        const left = (rect.left - scrollerRect.left + scroll.left) / zoom;
        const width = Math.max(1, rect.width / zoom);
        return { left, width };
    }

    /** CM measures line blocks in scaled pixels. Its last measured scale can lag a live gesture. */
    editorMetrics(cm: EditorView, scrollerTop: number, host: EditorAdapterHost): { top: number; scale: number } {
        const zoom = host.getZoom();
        const scroll = host.getCurrentScroll();
        const scale = cm.scaleY > 0 ? cm.scaleY : zoom;
        const content = cm.contentDOM ?? host.getScroller().querySelector<HTMLElement>('.cm-content');
        const top = content ? (content.getBoundingClientRect().top - scrollerTop + scroll.top) / zoom : 0;
        return { top: top + (cm.documentPadding?.top ?? 0) / scale, scale };
    }

    editorLineTop(cm: EditorView, from: number, scrollerTop: number, host: EditorAdapterHost): number {
        const coords = cm.coordsAtPos(from);
        const zoom = host.getZoom();
        const scroll = host.getCurrentScroll();
        if (coords) return (coords.top - scrollerTop + scroll.top) / zoom;
        const { top, scale } = this.editorMetrics(cm, scrollerTop, host);
        return top + cm.lineBlockAt(from).top / scale;
    }

    getElementComputedStyle(el: HTMLElement): CSSStyleDeclaration | null {
        const fn = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
            ? window.getComputedStyle.bind(window)
            : (typeof getComputedStyle === 'function' ? getComputedStyle : null);
        return fn ? fn(el) : null;
    }

    getFirstContentLine(host: EditorAdapterHost, lines?: string[]): number {
        try {
            const cache = host.getApp().metadataCache.getFileCache(host.getFile());
            if (cache?.frontmatterPosition) {
                return cache.frontmatterPosition.end.line + 1;
            }
        } catch {
            // ignore
        }
        if (lines && lines.length > 1 && lines[0].trim() === '---') {
            for (let i = 1; i < lines.length; i++) {
                if (lines[i].trim() === '---') {
                    return i + 1;
                }
            }
        }
        return 0;
    }

    getPreviewContentTop(host: EditorAdapterHost): number {
        const scroller = host.getScroller();
        const zoom = host.getZoom();
        const scroll = host.getCurrentScroll();
        const scrollerRect = scroller.getBoundingClientRect();
        let floorTop = 0;
        const headerEls = Array.from(
            scroller.querySelectorAll<HTMLElement>('.mod-header, .inline-title, .metadata-container'),
        );
        for (const el of headerEls) {
            const rect = el.getBoundingClientRect();
            if (rect.height <= 0 && rect.width <= 0) continue;
            const style = this.getElementComputedStyle(el);
            const marginBottom = parseFloat(style?.marginBottom || '0') || 0;
            const bottom = (rect.bottom - scrollerRect.top + scroll.top) / zoom + marginBottom / zoom;
            if (bottom > floorTop) floorTop = bottom;
        }
        const sectionEl = scroller.querySelector<HTMLElement>('.markdown-preview-section')
            ?? scroller.querySelector<HTMLElement>('.markdown-preview-sizer');
        if (sectionEl) {
            const rect = sectionEl.getBoundingClientRect();
            const sectionTop = (rect.top - scrollerRect.top + scroll.top) / zoom;
            if (sectionTop > floorTop) floorTop = sectionTop;
        }
        return floorTop;
    }

    getPreviewLineHeight(scroller: HTMLElement): number {
        const pEl = scroller.querySelector<HTMLElement>(
            '.markdown-preview-section p, .markdown-preview-sizer p, .markdown-preview-section li',
        );
        const targetEl = pEl
            ?? scroller.querySelector<HTMLElement>('.markdown-preview-section')
            ?? scroller.querySelector<HTMLElement>('.markdown-preview-sizer');
        if (targetEl) {
            const style = this.getElementComputedStyle(targetEl);
            const lh = parseFloat(style?.lineHeight || '');
            if (!Number.isNaN(lh) && lh > 0) return lh;
            const fs = parseFloat(style?.fontSize || '');
            if (!Number.isNaN(fs) && fs > 0) return fs * 1.5;
        }
        return 24;
    }

    getBlockTop(blockId: string, anchorText: string | undefined, host: EditorAdapterHost): number {
        if (host.isFocusMode()) return 0;
        const cacheKey = anchorText ? `${blockId}#${anchorText}` : blockId;
        const cachedEarly = this.blockPositionCache.get(cacheKey);
        if (cachedEarly !== undefined) return cachedEarly;

        const scroller = host.getScroller();
        const zoom = host.getZoom();
        const scroll = host.getCurrentScroll();
        const scrollerRect = scroller.getBoundingClientRect();
        const editor = host.getEditor();

        // 1. Space block anchor
        if (blockId.startsWith('space:')) {
            const spaceId = blockId.slice(6);
            const spaceEl = host.findSpaceElementById(spaceId);
            if (spaceEl) {
                const top = (spaceEl.getBoundingClientRect().top - scrollerRect.top + scroll.top) / zoom;
                this.blockPositionCache.set(cacheKey, top);
                this.blockPositionCache.set(blockId, top);
                return top;
            }
            const cached = this.blockPositionCache.get(blockId);
            if (cached !== undefined) return cached;

            if (editor) {
                const cm = (editor as unknown as { cm?: EditorView }).cm;
                if (cm && cm.state && cm.state.doc) {
                    const line = findApoloSpaceBlockLineInMarkdown(cm.state.doc.toString(), spaceId);
                    if (line >= 0) {
                        const metrics = this.editorMetrics(cm, scrollerRect.top, host);
                        const lineBlock = cm.lineBlockAt(cm.state.doc.line(line + 1).from);
                        const top = metrics.top + lineBlock.top / metrics.scale;
                        this.blockPositionCache.set(cacheKey, top);
                        this.blockPositionCache.set(blockId, top);
                        return top;
                    }
                }
            }
            return 0;
        }

        // 2. Reading mode (preview) anchor resolution
        if (host.isReadonly()) {
            const lineMatch = blockId.match(/^line:(\d+)$/);
            if (lineMatch) {
                const targetLine = parseInt(lineMatch[1], 10);
                const rendered = Array.from(scroller.querySelectorAll<HTMLElement>('[data-apolo-line-start]'));

                if (rendered.length > 0) {
                    const blockInfos: PreviewBlockInfo[] = rendered.map(el => ({
                        el,
                        start: parseInt(el.dataset.apoloLineStart || '0', 10),
                        end: parseInt(el.dataset.apoloLineEnd || '0', 10),
                        text: el.textContent || '',
                    }));

                    const bestBlockEl = findBestMatchingPreviewBlock(blockInfos, anchorText || '', targetLine);
                    if (bestBlockEl) {
                        const rect = bestBlockEl.getBoundingClientRect();
                        const start = parseInt(bestBlockEl.dataset.apoloLineStart || '0', 10);
                        const end = parseInt(bestBlockEl.dataset.apoloLineEnd || '0', 10);
                        let lineFraction = 0;
                        if (targetLine >= start && targetLine <= end) {
                            const lineOffset = targetLine - start;
                            const totalLinesInBlock = Math.max(1, end - start + 1);
                            lineFraction = lineOffset / totalLinesInBlock;
                        }
                        const top = (rect.top - scrollerRect.top + scroll.top) / zoom + (rect.height / zoom) * lineFraction;
                        this.blockPositionCache.set(cacheKey, top);
                        this.blockPositionCache.set(blockId, top);
                        return top;
                    }

                    const cachedOffscreen = this.blockPositionCache.get(cacheKey) ?? this.blockPositionCache.get(blockId);
                    if (cachedOffscreen !== undefined) return cachedOffscreen;

                    let prevBlock: HTMLElement | null = null;
                    let nextBlock: HTMLElement | null = null;
                    let maxStartBefore = -1;
                    let minStartAfter = Number.POSITIVE_INFINITY;

                    for (const el of rendered) {
                        const start = parseInt(el.dataset.apoloLineStart || '0', 10);
                        const end = parseInt(el.dataset.apoloLineEnd || '0', 10);
                        if (end < targetLine && end > maxStartBefore) {
                            maxStartBefore = end;
                            prevBlock = el;
                        }
                        if (start > targetLine && start < minStartAfter) {
                            minStartAfter = start;
                            nextBlock = el;
                        }
                    }

                    const previewLh = this.getPreviewLineHeight(scroller);
                    const previewFloor = this.getPreviewContentTop(host);
                    if (prevBlock) {
                        const rect = prevBlock.getBoundingClientRect();
                        const prevBottom = (rect.bottom - scrollerRect.top + scroll.top) / zoom;
                        const prevEnd = parseInt(prevBlock.dataset.apoloLineEnd || '0', 10);
                        const deltaLines = targetLine - prevEnd;
                        const estimatedTop = prevBottom + Math.max(0, deltaLines - 1) * previewLh;
                        this.blockPositionCache.set(cacheKey, estimatedTop);
                        return estimatedTop;
                    } else if (nextBlock) {
                        const rect = nextBlock.getBoundingClientRect();
                        const nextTop = (rect.top - scrollerRect.top + scroll.top) / zoom;
                        const nextStart = parseInt(nextBlock.dataset.apoloLineStart || '0', 10);
                        const deltaLines = nextStart - targetLine;
                        const estimatedTop = Math.max(previewFloor, nextTop - deltaLines * previewLh);
                        this.blockPositionCache.set(cacheKey, estimatedTop);
                        return estimatedTop;
                    }
                }
            }
        } else if (editor) {
            // 3. Edit mode: CodeMirror 6 exact layout coordinate lookup
            const lineMatch = blockId.match(/^line:(\d+)$/);
            if (lineMatch) {
                let targetLine = parseInt(lineMatch[1], 10);
                const cm = (editor as unknown as { cm?: EditorView }).cm;
                if (cm && cm.state && cm.state.doc) {
                    if (anchorText) {
                        const docLines: string[] = cm.state.doc.toJSON();
                        const match = findBestMatchingLine(docLines, anchorText, targetLine, 60);
                        if (match) targetLine = match.line;
                    }
                    const clampedLineNum = Math.min(cm.state.doc.lines, Math.max(1, targetLine + 1));
                    const line = cm.state.doc.line(clampedLineNum);
                    const top = this.editorLineTop(cm, line.from, scrollerRect.top, host);
                    this.blockPositionCache.set(cacheKey, top);
                    this.blockPositionCache.set(blockId, top);
                    return top;
                }
            }
        }

        const cached = this.blockPositionCache.get(cacheKey) ?? this.blockPositionCache.get(blockId);
        if (cached !== undefined) return cached;

        const lineMatch = blockId.match(/^line:(\d+)$/);
        if (lineMatch) {
            const lineNum = parseInt(lineMatch[1], 10);
            if (host.isReadonly()) {
                const firstContentLine = this.getFirstContentLine(host);
                const previewTop = this.getPreviewContentTop(host);
                return previewTop + Math.max(0, lineNum - firstContentLine) * this.getPreviewLineHeight(scroller);
            }
            const lineCount = Math.max(1, editor ? editor.lineCount() : 1);
            const avgLineHeight = editor ? (scroller.scrollHeight / lineCount) : 26;
            return lineNum * avgLineHeight;
        }

        return 0;
    }

    focusEditorAt(clientX: number, clientY: number, host: EditorAdapterHost): void {
        if (host.isFocusMode() || host.isPenEnabled()) return;
        const editor = host.getEditor();
        if (!editor || host.hasActiveHandleDrag()) return;
        if (host.shouldRejectTouch() || host.isPalmRejected()) return;
        if (isScreenPointForbidden(clientX, clientY)) return;
        if (host.isAnyMenuOpen()) return;

        if (typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function') {
            const hits = document.elementsFromPoint(clientX, clientY);
            if (hits.some(el =>
                el.classList?.contains('apolo-space-block')
                || el.classList?.contains('apolo-box-handle')
                || el.closest?.('.apolo-space-block') !== null,
            )) {
                return;
            }
        }

        try {
            const ed = editor as unknown as Record<string, unknown>;
            let targetPos: { line: number; ch: number } | null = null;
            if (typeof ed.posAtCoords === 'function') {
                const pos = (ed.posAtCoords as (c: { x: number; y: number }) => { line: number; ch: number } | null)({ x: clientX, y: clientY });
                if (pos) targetPos = pos;
            } else if (ed.cm && typeof (ed.cm as Record<string, unknown>).posAtCoords === 'function') {
                const offset = ((ed.cm as Record<string, unknown>).posAtCoords as (c: { x: number; y: number }) => number | null)({ x: clientX, y: clientY });
                if (typeof offset === 'number' && typeof editor.offsetToPos === 'function') {
                    targetPos = editor.offsetToPos(offset);
                }
            }

            if (targetPos) {
                const lineContent = editor.getLine(targetPos.line) ?? '';
                if (lineContent.includes('data-apolo-space') || lineContent.includes('```apolo-space')) {
                    return;
                }
                (editor.setCursor as (p: unknown) => void)(targetPos);
            }
        } catch {
            // Coordinate resolution is best-effort
        }
        editor.focus();
    }

    reanchor(host: EditorAdapterHost): void {
        if (this.reanchorTimer !== null) clearTimeout(this.reanchorTimer);
        this.reanchorTimer = null;
        if (host.isFocusMode() || host.isReadonly()) return;
        const editor = host.getEditor();
        const elements = host.getElements();
        if (!editor || elements.length === 0) return;

        let changed = false;
        const snapshot = host.getPendingText();
        host.clearPendingText();
        const allLines = snapshot?.toJSON() ?? Array.from({ length: editor.lineCount() }, (_, i) => editor.getLine(i));
        const boxes = scanApoloSpaceLines(allLines.join('\n'));
        const current = (editor as unknown as { cm?: EditorView }).cm;
        const detached = snapshot && snapshot !== current?.state.doc;
        const cm = detached ? undefined : current;
        const { width: contentWidth } = this.getContentGeometry(host);
        const scroller = host.getScroller();

        for (const element of elements) {
            if (element.anchorText && element.blockId.startsWith('line:')) {
                const match = element.blockId.match(/^line:(\d+)$/);
                if (match) {
                    const oldLine = parseInt(match[1], 10);
                    const best = findBestMatchingLine(allLines, element.anchorText, oldLine, 80);
                    if (best && best.line !== oldLine) {
                        host.reanchorElement(element, best.line, best.confidence > 0.8 ? allLines[best.line].trim() : undefined);
                        changed = true;
                    }
                }
            } else if (element.blockId.startsWith('space:')) {
                const spaceId = element.blockId.slice(6);
                if (!boxes.has(normalizeBoxId(spaceId))) {
                    const cachedTop = this.blockPositionCache.get(element.blockId);
                    if (cachedTop !== undefined && cm && cm.state && cm.state.doc) {
                        const scrollerTop = scroller.getBoundingClientRect().top;
                        const { top, scale } = this.editorMetrics(cm, scrollerTop, host);
                        const lineBlock = cm.lineBlockAtHeight(Math.max(0, cachedTop - top) * scale);
                        const line = cm.state.doc.lineAt(lineBlock.from);
                        const newLine = line.number - 1;
                        const newLineTop = this.editorLineTop(cm, line.from, scrollerTop, host);
                        const deltaV = (cachedTop - newLineTop) / contentWidth;

                        host.reanchorElement(element, newLine, line.text.trim(), deltaV);
                        changed = true;
                    }
                }
            }
        }

        if (detached) {
            if (changed) host.queueSave(host.getFile());
            return;
        }
        this.blockPositionCache.clear();
        host.rebuildIndex();
        if (changed) host.persistSoon();
        host.schedulePaint();
    }

    reanchorPreview(host: EditorAdapterHost): void {
        if (!host.isReadonly()) return;
        this.syncPreviewSpacing(host);
        if (host.getElements().length === 0) return;
        this.blockPositionCache.clear();
        host.rebuildIndex();
        host.markRenderDirty(true);
        host.schedulePaint();
    }

    computeMinLineBelowFreehandInk(content: string, host: EditorAdapterHost, cursorLine?: number): number {
        const nonBoxElements = host.getElements().filter(el => !el.blockId.startsWith('space:'));
        if (nonBoxElements.length === 0) return 0;

        const targetLine = findCanvasInsertionLine(content, cursorLine);
        const lines = content.split('\n');
        const hasNonBlankAfterTarget = lines.slice(targetLine + 1).some(l => l.trim() !== '');
        if (hasNonBlankAfterTarget) return 0;

        let maxInkBottomDocY = Number.NEGATIVE_INFINITY;
        for (const el of nonBoxElements) {
            const b = host.getElementDocBounds(el);
            if (b.maxY > maxInkBottomDocY) maxInkBottomDocY = b.maxY;
        }
        if (!Number.isFinite(maxInkBottomDocY)) return 0;

        const firstContentLine = this.getFirstContentLine(host, lines);
        let lastNonBlankLine = -1;
        for (let i = Math.min(targetLine, lines.length - 1); i >= firstContentLine; i--) {
            if (lines[i].trim() !== '') {
                lastNonBlankLine = i;
                break;
            }
        }

        let lineHeight = 24;
        let anchorDocY = 0;
        const scroller = host.getScroller();
        const editor = host.getEditor();

        if (!host.isReadonly() && editor) {
            const cm = (editor as unknown as { cm?: EditorView }).cm;
            const scrollerRect = scroller.getBoundingClientRect();
            const contentEl = scroller.querySelector<HTMLElement>('.cm-content');
            const scroll = host.getCurrentScroll();
            const zoom = host.getZoom();
            const contentTop = contentEl
                ? (contentEl.getBoundingClientRect().top - scrollerRect.top + scroll.top) / zoom
                : host.getDocumentContentBounds().contentTop;
            if (cm && cm.state && cm.state.doc) {
                const cmLh = (cm as unknown as { defaultLineHeight?: number }).defaultLineHeight;
                if (typeof cmLh === 'number' && cmLh > 0) {
                    lineHeight = cmLh;
                } else {
                    const lineEl = scroller.querySelector<HTMLElement>('.cm-line');
                    if (lineEl) {
                        const lh = parseFloat(this.getElementComputedStyle(lineEl)?.lineHeight || '');
                        if (!Number.isNaN(lh) && lh > 0) lineHeight = lh;
                    }
                }
                if (lastNonBlankLine >= firstContentLine) {
                    const lineNum = Math.min(cm.state.doc.lines, lastNonBlankLine + 1);
                    const lb = cm.lineBlockAt(cm.state.doc.line(lineNum).from);
                    anchorDocY = contentTop + lb.bottom;
                } else {
                    const lineNum = Math.min(cm.state.doc.lines, firstContentLine + 1);
                    const lb = cm.lineBlockAt(cm.state.doc.line(lineNum).from);
                    anchorDocY = contentTop + lb.top;
                }
            } else {
                const bounds = host.getDocumentContentBounds();
                anchorDocY = bounds.contentTop + (lastNonBlankLine >= firstContentLine
                    ? (lastNonBlankLine - firstContentLine + 1) * lineHeight
                    : 0);
            }
        } else {
            lineHeight = this.getPreviewLineHeight(scroller);
            const previewTop = this.getPreviewContentTop(host);
            anchorDocY = previewTop + (lastNonBlankLine >= firstContentLine
                ? (lastNonBlankLine - firstContentLine + 1) * lineHeight
                : 0);
        }

        const clearancePx = 16;
        if (maxInkBottomDocY + clearancePx <= anchorDocY) return 0;

        const blankLinesNeeded = Math.max(
            1,
            Math.ceil((maxInkBottomDocY + clearancePx - anchorDocY) / Math.max(8, lineHeight)),
        );
        const baseBlankStartLine = lastNonBlankLine >= firstContentLine ? lastNonBlankLine + 1 : firstContentLine;
        return baseBlankStartLine + blankLinesNeeded;
    }

    syncPreviewSpacing(host: EditorAdapterHost): void {
        if (!host.isReadonly()) return;
        const scroller = host.getScroller();
        const rendered = Array.from(scroller.querySelectorAll<HTMLElement>('[data-apolo-line-start]'));
        if (rendered.length === 0) return;

        const topLevelBlocks = rendered.filter(el => !rendered.some(other => other !== el && other.contains(el)));
        topLevelBlocks.sort((a, b) => (
            parseInt(a.dataset.apoloLineStart || '0', 10) - parseInt(b.dataset.apoloLineStart || '0', 10)
        ));

        const lineHeight = this.getPreviewLineHeight(scroller);
        const app = host.getApp();
        const file = host.getFile();
        let cache: ReturnType<typeof app.metadataCache.getFileCache> | null = null;
        try {
            cache = app.metadataCache.getFileCache(file);
        } catch {
            // ignore
        }
        const firstContentLine = cache?.frontmatterPosition ? cache.frontmatterPosition.end.line + 1 : 0;
        const hasSectionBetween = (startInclusive: number, endExclusive: number): boolean => {
            const sections = cache?.sections;
            if (!sections || endExclusive <= startInclusive) return false;
            return sections.some(
                sec =>
                    sec.type !== 'yaml'
                    && sec.position.start.line >= startInclusive
                    && sec.position.start.line < endExclusive,
            );
        };
        const isElementVirtualizedPusher = (el: Element | null): boolean => {
            if (!el || typeof el !== 'object') return false;
            const htmlEl = el as HTMLElement;
            if (!htmlEl.classList?.contains('markdown-preview-pusher')) return false;
            const h = htmlEl.getBoundingClientRect().height || parseFloat(htmlEl.style?.height || '0') || 0;
            return h > 0;
        };
        const hasUnannotatedSiblingBetween = (a: HTMLElement, b: HTMLElement): boolean => {
            if (a.parentElement !== b.parentElement) return false;
            let cursor = a.nextElementSibling;
            while (cursor && cursor !== b) {
                if (isElementVirtualizedPusher(cursor)) return true;
                if ((cursor.textContent || '').trim().length > 0) return true;
                cursor = cursor.nextElementSibling;
            }
            return false;
        };

        for (let i = 0; i < topLevelBlocks.length; i++) {
            const current = topLevelBlocks[i];
            const currentStart = parseInt(current.dataset.apoloLineStart || '0', 10);
            if (i === 0) {
                const hasPrecedingSection = hasSectionBetween(firstContentLine, currentStart)
                    || isElementVirtualizedPusher(current.previousElementSibling);
                if (!hasPrecedingSection) {
                    const leadingBlankLines = currentStart - firstContentLine;
                    current.style.marginTop = leadingBlankLines > 0 ? `${leadingBlankLines * lineHeight}px` : '';
                }
            } else {
                const prev = topLevelBlocks[i - 1];
                const prevEnd = parseInt(prev.dataset.apoloLineEnd || prev.dataset.apoloLineStart || '0', 10);
                const isDirectSibling = current.previousElementSibling === prev;
                const noInterveningSection = !hasSectionBetween(prevEnd + 1, currentStart)
                    && !hasUnannotatedSiblingBetween(prev, current);
                if (isDirectSibling || noInterveningSection) {
                    const blankLines = currentStart - prevEnd - 1;
                    current.style.marginTop = blankLines > 0 ? `${blankLines * lineHeight}px` : '';
                }
            }
        }

        if (topLevelBlocks.length > 0 && typeof app?.vault?.cachedRead === 'function') {
            const firstBlock = topLevelBlocks[0];
            const firstStart = parseInt(firstBlock.dataset.apoloLineStart || '0', 10);
            const lastBlock = topLevelBlocks[topLevelBlocks.length - 1];
            const lastBlockEnd = parseInt(lastBlock.dataset.apoloLineEnd || lastBlock.dataset.apoloLineStart || '0', 10);
            void app.vault.cachedRead(file).then(content => {
                if (host.isDestroyed()) return;
                const lines = content.split('\n');
                const effectiveFirstContentLine = this.getFirstContentLine(host, lines);
                let layoutChanged = false;

                if (firstStart > effectiveFirstContentLine) {
                    const leadingSlice = lines.slice(effectiveFirstContentLine, firstStart);
                    if (leadingSlice.length > 0 && leadingSlice.every(l => l.trim() === '')) {
                        const expectedTop = `${leadingSlice.length * lineHeight}px`;
                        if (firstBlock.style.marginTop !== expectedTop) {
                            firstBlock.style.marginTop = expectedTop;
                            layoutChanged = true;
                        }
                    }
                }

                for (let i = 1; i < topLevelBlocks.length; i++) {
                    const prev = topLevelBlocks[i - 1];
                    const current = topLevelBlocks[i];
                    const prevEnd = parseInt(prev.dataset.apoloLineEnd || prev.dataset.apoloLineStart || '0', 10);
                    const currentStart = parseInt(current.dataset.apoloLineStart || '0', 10);
                    const betweenSlice = lines.slice(prevEnd + 1, currentStart);
                    if (betweenSlice.length > 0 && betweenSlice.every(l => l.trim() === '')) {
                        const expectedTop = `${betweenSlice.length * lineHeight}px`;
                        if (current.style.marginTop !== expectedTop) {
                            current.style.marginTop = expectedTop;
                            layoutChanged = true;
                        }
                    }
                }

                const trailingSlice = lines.slice(lastBlockEnd + 1);
                const areAllTrailingBlank = trailingSlice.length > 0 && trailingSlice.every(l => l.trim() === '');
                const nextMarginBottom = areAllTrailingBlank ? `${trailingSlice.length * lineHeight}px` : '';
                if (lastBlock.style.marginBottom !== nextMarginBottom) {
                    lastBlock.style.marginBottom = nextMarginBottom;
                    layoutChanged = true;
                }

                if (layoutChanged) {
                    this.blockPositionCache.clear();
                    host.rebuildIndex();
                    host.markRenderDirty(true);
                    host.schedulePaint();
                }
            }).catch(() => { /* ignore */ });
        }
    }

    destroy(): void {
        if (this.reanchorTimer !== null) {
            clearTimeout(this.reanchorTimer);
            this.reanchorTimer = null;
        }
        if (this.previewReanchorTimer !== null) {
            clearTimeout(this.previewReanchorTimer);
            this.previewReanchorTimer = null;
        }
        if (this.spacerDebounceTimer !== null) {
            clearTimeout(this.spacerDebounceTimer);
            this.spacerDebounceTimer = null;
        }
        this.blockPositionCache.clear();
        this.pendingSpaceMutations.length = 0;
    }
}
