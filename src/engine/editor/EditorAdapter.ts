import type { SpaceMutation } from '../../editor/ApoloSpaceExtension.ts';

/**
 * Encapsulates CodeMirror/DOM editor-adapter state:
 * block position cache, debounced reanchor timer, pending space mutations queue,
 * and clean teardown on unmount/destroy.
 */
export class EditorAdapter {
    readonly blockPositionCache = new Map<string, number>();
    readonly pendingSpaceMutations: SpaceMutation[] = [];
    private reanchorTimer: number | null = null;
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

    drainSpaceMutations(): SpaceMutation[] {
        if (this.pendingSpaceMutations.length === 0) return [];
        const copy = this.pendingSpaceMutations.slice();
        this.pendingSpaceMutations.length = 0;
        return copy;
    }

    destroy(): void {
        if (this.reanchorTimer !== null) {
            clearTimeout(this.reanchorTimer);
            this.reanchorTimer = null;
        }
        if (this.spacerDebounceTimer !== null) {
            clearTimeout(this.spacerDebounceTimer);
            this.spacerDebounceTimer = null;
        }
        this.blockPositionCache.clear();
        this.pendingSpaceMutations.length = 0;
    }
}
