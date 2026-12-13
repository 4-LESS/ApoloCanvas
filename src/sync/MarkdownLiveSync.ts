import * as Y from 'yjs';
import { Annotation, type ChangeSet, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

export const RemoteMdSyncAnnotation = Annotation.define<boolean>();

export interface MarkdownTextChange {
    from: number;
    to: number;
    insert: string;
}

export interface MarkdownEditorAdapter {
    getText(): string;
    applyChanges(changes: MarkdownTextChange[]): void;
}

export function uint8ToBase64(bytes: Uint8Array): string {
    if (typeof globalThis.btoa === 'function') {
        let binary = '';
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
        }
        return globalThis.btoa(binary);
    }
    const NodeBuf = (globalThis as { Buffer?: { from(input: Uint8Array): { toString(enc: string): string } } }).Buffer;
    if (NodeBuf) return NodeBuf.from(bytes).toString('base64');
    return '';
}

export function base64ToUint8(b64: string): Uint8Array {
    if (!b64) return new Uint8Array(0);
    if (typeof globalThis.atob === 'function') {
        const binary = globalThis.atob(b64);
        const out = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
        return out;
    }
    const NodeBuf = (globalThis as { Buffer?: { from(input: string, enc: string): Uint8Array } }).Buffer;
    if (NodeBuf) return new Uint8Array(NodeBuf.from(b64, 'base64'));
    return new Uint8Array(0);
}

export function createCm6MarkdownAdapter(view: EditorView): MarkdownEditorAdapter {
    return {
        getText: () => view.state.doc.toString(),
        applyChanges: (changes) => {
            if (changes.length === 0) return;
            const docLen = view.state.doc.length;
            const clamped = changes.map(c => ({
                from: Math.max(0, Math.min(docLen, c.from)),
                to: Math.max(0, Math.min(docLen, c.to)),
                insert: c.insert,
            }));
            view.dispatch({
                changes: clamped,
                annotations: RemoteMdSyncAnnotation.of(true),
            });
        },
    };
}

/** Computes a minimal single-range diff between two strings to avoid cursor/anchor jumps on initial reconcile. */
export function computeMinimalTextDiff(current: string, target: string): MarkdownTextChange[] {
    if (current === target) return [];
    let start = 0;
    const minLen = Math.min(current.length, target.length);
    while (start < minLen && current.charCodeAt(start) === target.charCodeAt(start)) {
        start++;
    }
    let endCur = current.length;
    let endTgt = target.length;
    while (
        endCur > start
        && endTgt > start
        && current.charCodeAt(endCur - 1) === target.charCodeAt(endTgt - 1)
    ) {
        endCur--;
        endTgt--;
    }
    return [{ from: start, to: endCur, insert: target.slice(start, endTgt) }];
}

export interface MarkdownLiveSyncCallbacks {
    onSendSync: (phase: 'request' | 'state', payloadB64: string, targetDeviceId?: string) => void;
    onSendUpdate: (updateB64: string) => void;
    onRemoteApplied?: () => void;
}

/**
 * Real-time Markdown CRDT engine powered by Yjs (`Y.Text`) for CodeMirror 6.
 *
 * Handshake invariant (prevents duplicate text):
 * - Only the room's designated Writer seeds an empty `Y.Doc` from disk/editor text.
 * - Collaborators request the Yjs state from the Writer on join, reconcile with a minimal diff,
 *   and then both sides edit character-by-character concurrently with ~20ms latency.
 */
export class MarkdownLiveSync {
    readonly ydoc: Y.Doc;
    readonly ytext: Y.Text;
    private readonly adapter: MarkdownEditorAdapter;
    private readonly callbacks: MarkdownLiveSyncCallbacks;
    private seeded = false;
    private applyingRemote = false;
    private destroyed = false;
    private txCount = 0;
    private rxCount = 0;

    constructor(adapter: MarkdownEditorAdapter, callbacks: MarkdownLiveSyncCallbacks) {
        this.adapter = adapter;
        this.callbacks = callbacks;
        this.ydoc = new Y.Doc();
        this.ytext = this.ydoc.getText('markdown');

        this.ydoc.on('update', (update: Uint8Array, origin: unknown) => {
            if (this.destroyed || origin !== 'local') return;
            this.txCount += 1;
            this.callbacks.onSendUpdate(uint8ToBase64(update));
        });

        this.ytext.observe((event: Y.YTextEvent, transaction: Y.Transaction) => {
            if (this.destroyed || transaction.origin === 'local' || transaction.origin === 'seed') return;
            const changes: MarkdownTextChange[] = [];
            let index = 0;
            for (const delta of event.delta) {
                if (typeof delta.retain === 'number') {
                    index += delta.retain;
                } else if (typeof delta.insert === 'string') {
                    changes.push({ from: index, to: index, insert: delta.insert });
                } else if (typeof delta.delete === 'number') {
                    changes.push({ from: index, to: index + delta.delete, insert: '' });
                    index += delta.delete;
                }
            }
            if (changes.length === 0) return;
            this.applyingRemote = true;
            try {
                // If the local editor already matches ytext (e.g. initial reconcile), compute minimal diff safely
                const curText = this.adapter.getText();
                const targetText = this.ytext.toString();
                if (curText !== targetText) {
                    if (transaction.origin === 'remote-state') {
                        const minChanges = computeMinimalTextDiff(curText, targetText);
                        if (minChanges.length > 0) this.adapter.applyChanges(minChanges);
                    } else {
                        this.adapter.applyChanges(changes);
                    }
                    this.callbacks.onRemoteApplied?.();
                }
            } finally {
                this.applyingRemote = false;
            }
        });
    }

    get isSeeded(): boolean {
        return this.seeded;
    }

    get stats(): { tx: number; rx: number } {
        return { tx: this.txCount, rx: this.rxCount };
    }

    /** Called when room state updates or on initial join. */
    syncRole(isWriter: boolean, writerDeviceId: string | null): void {
        if (this.destroyed) return;
        if (isWriter) {
            this.ensureSeededFromEditor();
        } else if (!this.seeded && writerDeviceId) {
            const sv = Y.encodeStateVector(this.ydoc);
            this.callbacks.onSendSync('request', uint8ToBase64(sv), writerDeviceId);
        }
    }

    ensureSeededFromEditor(): void {
        if (this.seeded || this.destroyed) return;
        const initial = this.adapter.getText();
        this.ydoc.transact(() => {
            if (this.ytext.length === 0 && initial.length > 0) {
                this.ytext.insert(0, initial);
            }
        }, 'seed');
        this.seeded = true;
    }

    /** Handles local changes coming from a CodeMirror 6 `ChangeSet` or raw `{ from, to, insert }[]`. */
    applyLocalChanges(changes: MarkdownTextChange[]): void {
        if (this.destroyed || this.applyingRemote || changes.length === 0) return;
        if (!this.seeded) {
            // If collaborator edited before initial sync arrived, wait until synced or seed locally if standalone
            return;
        }
        this.ydoc.transact(() => {
            let offset = 0;
            for (const ch of changes) {
                const start = Math.max(0, ch.from + offset);
                const delLen = Math.max(0, ch.to - ch.from);
                if (delLen > 0) {
                    this.ytext.delete(start, Math.min(delLen, Math.max(0, this.ytext.length - start)));
                }
                if (ch.insert.length > 0) {
                    this.ytext.insert(Math.min(start, this.ytext.length), ch.insert);
                }
                offset += ch.insert.length - delLen;
            }
        }, 'local');
    }

    applyLocalCm6ChangeSet(changeSet: ChangeSet): void {
        if (this.destroyed || this.applyingRemote || !this.seeded) return;
        const changes: MarkdownTextChange[] = [];
        changeSet.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
            changes.push({ from: fromA, to: toA, insert: inserted.toString() });
        });
        this.applyLocalChanges(changes);
    }

    handleIncomingSync(
        phase: 'request' | 'state',
        payloadB64: string,
        fromDeviceId: string,
        isWriter: boolean,
    ): void {
        if (this.destroyed) return;
        if (phase === 'request') {
            if (!isWriter && !this.seeded) return;
            if (isWriter) this.ensureSeededFromEditor();
            const remoteSv = base64ToUint8(payloadB64);
            const diffUpdate = remoteSv.length > 0
                ? Y.encodeStateAsUpdate(this.ydoc, remoteSv)
                : Y.encodeStateAsUpdate(this.ydoc);
            this.callbacks.onSendSync('state', uint8ToBase64(diffUpdate), fromDeviceId);
            return;
        }

        // phase === 'state'
        const update = base64ToUint8(payloadB64);
        this.seeded = true;
        if (update.length > 0) {
            Y.applyUpdate(this.ydoc, update, 'remote-state');
        }
        // Final exact reconciliation guard in case ytext was empty and editor had stale content
        const curText = this.adapter.getText();
        const targetText = this.ytext.toString();
        if (curText !== targetText) {
            this.applyingRemote = true;
            try {
                const minChanges = computeMinimalTextDiff(curText, targetText);
                if (minChanges.length > 0) {
                    this.adapter.applyChanges(minChanges);
                    this.callbacks.onRemoteApplied?.();
                }
            } finally {
                this.applyingRemote = false;
            }
        }
    }

    handleIncomingUpdate(updateB64: string): void {
        if (this.destroyed || !updateB64) return;
        const update = base64ToUint8(updateB64);
        if (update.length === 0) return;
        if (!this.seeded) this.seeded = true;
        this.rxCount += 1;
        Y.applyUpdate(this.ydoc, update, 'remote');
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.ydoc.destroy();
    }
}

/**
 * Global CodeMirror 6 extension registered once by the plugin.
 * Forwards local Markdown edits to whichever `MarkdownLiveSync` is currently bound to that EditorView.
 */
export function createMarkdownLiveSyncExtension(
    resolveForView: (view: EditorView) => MarkdownLiveSync | null,
): Extension {
    return EditorView.updateListener.of((update) => {
        if (!update.docChanged) return;
        if (update.transactions.some(tr => tr.annotation(RemoteMdSyncAnnotation))) return;
        const sync = resolveForView(update.view);
        if (sync) {
            sync.applyLocalCm6ChangeSet(update.changes);
        }
    });
}
