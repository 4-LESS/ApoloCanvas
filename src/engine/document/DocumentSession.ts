import type { CanvasElement, PageDocument } from '../../core/types.ts';
import { HistoryManager } from '../HistoryManager.ts';
import { SpatialGrid } from '../spatial/SpatialGrid.ts';

/**
 * Owns the in-memory `PageDocument`, undo/redo `HistoryManager`,
 * `SpatialGrid` index, and active element selection for a mounted note.
 */
export class DocumentSession {
    document: PageDocument;
    readonly history = new HistoryManager(30);
    readonly index = new SpatialGrid();
    selection: CanvasElement[] = [];

    constructor(document: PageDocument) {
        this.document = document;
    }

    replaceDocument(nextDoc: PageDocument): void {
        this.document = nextDoc;
        this.history.clear();
        this.selection = [];
        this.index.clear();
    }

    getSurfaceElements(focusedBoxId: string | null): CanvasElement[] {
        const elements = this.document?.elements ?? [];
        if (!focusedBoxId) return elements;
        const blockId = 'space:' + focusedBoxId;
        return elements.filter(element => element.blockId === blockId);
    }

    destroy(): void {
        this.history.clear();
        this.index.clear();
        this.selection = [];
    }
}
