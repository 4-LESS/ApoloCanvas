import type { CanvasElement } from '../core/types.ts';

export interface HistorySnapshotEntry {
    kind: 'snapshot';
    elements: CanvasElement[];
    boxHeights?: Record<string, number>;
}

export interface HistoryAddEntry {
    kind: 'add';
    element: CanvasElement;
}

export type HistoryEntry = HistorySnapshotEntry | HistoryAddEntry;

/**
 * Manages undo/redo stacks with O(1) incremental entries for simple stroke additions
 * and full-snapshot fallback for complex mutations.
 */
export class HistoryManager {
    private readonly undoStack: HistoryEntry[] = [];
    private readonly redoStack: HistoryEntry[] = [];
    private focusBoundary = new Set<HistoryEntry>();
    private readonly maxEntries: number;

    constructor(maxEntries = 30) {
        this.maxEntries = Math.max(1, maxEntries);
    }

    clear(): void {
        this.undoStack.length = 0;
        this.redoStack.length = 0;
        this.focusBoundary.clear();
    }

    markFocusBoundary(): void {
        this.focusBoundary = new Set([...this.undoStack, ...this.redoStack]);
    }

    clearFocusBoundary(): void {
        this.focusBoundary.clear();
    }

    canUndo(): boolean {
        return this.undoStack.length > 0 && !this.focusBoundary.has(this.undoStack[this.undoStack.length - 1]);
    }

    canRedo(): boolean {
        return this.redoStack.length > 0 && !this.focusBoundary.has(this.redoStack[this.redoStack.length - 1]);
    }

    pushSnapshot(elements: CanvasElement[], boxHeights?: Record<string, number>): void {
        this.pushEntry({ kind: 'snapshot', elements, boxHeights });
    }

    pushAdd(element: CanvasElement): void {
        this.pushEntry({ kind: 'add', element });
    }

    popUndo(): HistoryEntry | undefined {
        if (!this.canUndo()) return undefined;
        return this.undoStack.pop();
    }

    pushRedoEntry(entry: HistoryEntry): void {
        this.redoStack.push(entry);
        if (this.redoStack.length > this.maxEntries) {
            this.redoStack.shift();
        }
    }

    popRedo(): HistoryEntry | undefined {
        if (!this.canRedo()) return undefined;
        return this.redoStack.pop();
    }

    pushUndoEntry(entry: HistoryEntry): void {
        this.undoStack.push(entry);
        if (this.undoStack.length > this.maxEntries) {
            this.undoStack.shift();
        }
    }

    private pushEntry(entry: HistoryEntry): void {
        this.undoStack.push(entry);
        if (this.undoStack.length > this.maxEntries) {
            this.undoStack.shift();
        }
        this.redoStack.length = 0;
    }
}
