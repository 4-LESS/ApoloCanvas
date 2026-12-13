import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { PageDocument, StrokeElement } from '../src/core/types.ts';
import {
    MAX_LIVE_SYNC_MESSAGE_BYTES,
    parseLiveSyncMessage,
    serializeLiveSyncMessage,
} from '../src/sync/LiveSyncProtocol.ts';
import { LiveSyncEngine } from '../src/sync/LiveSyncEngine.ts';
import { RemoteInkOverlay } from '../src/sync/RemoteInkOverlay.ts';
import { LiveSyncSession } from '../src/sync/LiveSyncSession.ts';
import { LiveSyncClient } from '../src/sync/LiveSyncClient.ts';
import { buildPairingUri, parsePairingInput } from '../src/sync/LiveSyncConfig.ts';
import type { MarkdownEditorAdapter, MarkdownTextChange } from '../src/sync/MarkdownLiveSync.ts';
import { createLiveSyncHub } from '../scripts/live-sync-hub.mjs';

function makeDoc(notePath = 'Notas/Clase.md', elements: StrokeElement[] = []): PageDocument {
    return {
        schemaVersion: 1,
        version: 1,
        id: notePath,
        notePath,
        elements: elements.slice(),
        boxes: { box1: { height: 240 } },
        createdAt: 1000,
        updatedAt: 1000,
    };
}

function makeStroke(id: string, color = '#1F4FD8', blockId = 'space:box1'): StrokeElement {
    return {
        id,
        type: 'stroke',
        timestamp: 1000,
        zIndex: 1,
        blockId,
        points: [0.1, 0.1, 0.5, 0, 0.4, 0.4, 0.6, 16],
        style: {
            color,
            width: 3,
            opacity: 1,
            pattern: 'solid',
            profile: 'fountain',
        },
        bounds: { minX: 0.1, maxX: 0.4, minY: 0.1, maxY: 0.4 },
    };
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000, intervalMs = 15): Promise<void> {
    const start = Date.now();
    while (!predicate()) {
        if (Date.now() - start > timeoutMs) {
            throw new Error(`Timed out waiting for condition after ${timeoutMs}ms`);
        }
        await new Promise(resolve => setTimeout(resolve, intervalMs));
    }
}

describe('LiveSyncProtocol validation', () => {
    it('accepts valid messages and rejects malformed or oversized payloads', () => {
        const valid = serializeLiveSyncMessage({
            v: 1,
            type: 'stroke:live',
            noteId: 'n_abc123',
            deviceId: 'dev_a',
            seq: 1,
            strokeId: 'st-1',
            blockId: 'space:box1',
            phase: 'start',
            style: { color: '#ff0000', width: 2, opacity: 1, pattern: 'solid' },
            points: [0.1, 0.2, 0.5, 10],
        });
        assert.ok(parseLiveSyncMessage(valid));

        // Points length not multiple of 4
        assert.equal(parseLiveSyncMessage(JSON.stringify({
            v: 1,
            type: 'stroke:live',
            noteId: 'n_abc123',
            deviceId: 'dev_a',
            seq: 1,
            strokeId: 'st-1',
            blockId: 'space:box1',
            phase: 'move',
            style: { color: '#ff0000', width: 2, opacity: 1, pattern: 'solid' },
            points: [0.1, 0.2, 0.5],
        })), null);

        // Wrong protocol version
        assert.equal(parseLiveSyncMessage(JSON.stringify({ v: 99, type: 'ping', id: 1, sentAt: 100 })), null);

        // Oversized payload
        const huge = 'x'.repeat(MAX_LIVE_SYNC_MESSAGE_BYTES + 10);
        assert.equal(parseLiveSyncMessage(huge), null);
    });
});

describe('LiveSyncEngine convergence & collaborative undo', () => {
    it('converges deterministically under out-of-order delivery, duplicates, and concurrent edits', () => {
        const docA = makeDoc();
        const docB = makeDoc();
        const engA = new LiveSyncEngine('dev_a', 'n_test');
        const engB = new LiveSyncEngine('dev_b', 'n_test');
        engA.seedFromDocument(docA);
        engB.seedFromDocument(docB);

        // Both devices edit the same stroke ID concurrently at lamport=1
        const sA = makeStroke('shared', '#E53935');
        const sB = makeStroke('shared', '#10B981');
        const opA = engA.createUpsertOp(sA);
        docA.elements.push(sA);
        const opB = engB.createUpsertOp(sB);
        docB.elements.push(sB);

        // Deliver in opposite orders + duplicate delivery
        engA.applyRemoteOp(opB, docA);
        engA.applyRemoteOp(opB, docA); // duplicate
        engB.applyRemoteOp(opA, docB);
        engB.applyRemoteOp(opA, docB); // duplicate

        // Deterministic LWW tie-break: 'dev_b' > 'dev_a', so both converge to #10B981
        assert.equal(docA.elements.length, 1);
        assert.equal(docB.elements.length, 1);
        assert.equal(docA.elements[0].style.color, '#10B981');
        assert.equal(docB.elements[0].style.color, '#10B981');
    });

    it('prevents stale upserts from resurrecting deleted elements via tombstones', () => {
        const doc = makeDoc();
        const eng = new LiveSyncEngine('dev_a', 'n_test');
        eng.seedFromDocument(doc);

        const s1 = makeStroke('s1');
        const oldUpsert = {
            kind: 'el:upsert' as const,
            opId: 'dev_b:1:1',
            clock: { lamport: 1, deviceId: 'dev_b' },
            element: s1,
        };
        const newerDelete = {
            kind: 'el:delete' as const,
            opId: 'dev_b:2:2',
            clock: { lamport: 2, deviceId: 'dev_b' },
            elementId: 's1',
        };

        // Delete arrives BEFORE the old upsert (out of order)
        assert.equal(eng.applyRemoteOp(newerDelete, doc).applied, true);
        assert.equal(eng.applyRemoteOp(oldUpsert, doc).applied, false);
        assert.equal(doc.elements.length, 0);
    });

    it('undoes only local device edits without erasing remote peer strokes', () => {
        const docA = makeDoc();
        const docB = makeDoc();
        const engA = new LiveSyncEngine('dev_a', 'n_test');
        const engB = new LiveSyncEngine('dev_b', 'n_test');

        const sA = makeStroke('sA', '#1F4FD8');
        const opA = engA.createUpsertOp(sA);
        docA.elements.push(sA);
        engB.applyRemoteOp(opA, docB);

        const sB = makeStroke('sB', '#E53935');
        const opB = engB.createUpsertOp(sB);
        docB.elements.push(sB);
        engA.applyRemoteOp(opB, docA);

        // Device A hits Undo -> only sA is removed on both A and B; sB stays intact!
        const undo = engA.applyLocalUndo(docA);
        assert.equal(undo.ops.length, 1);
        for (const op of undo.ops) engB.applyRemoteOp(op, docB);

        assert.deepEqual(docA.elements.map(e => e.id), ['sB']);
        assert.deepEqual(docB.elements.map(e => e.id), ['sB']);

        // Device A hits Redo -> sA returns on both
        const redo = engA.applyLocalRedo(docA);
        for (const op of redo.ops) engB.applyRemoteOp(op, docB);
        assert.deepEqual(docA.elements.map(e => e.id).sort(), ['sA', 'sB']);
        assert.deepEqual(docB.elements.map(e => e.id).sort(), ['sA', 'sB']);
    });
});

describe('RemoteInkOverlay lifecycle', () => {
    it('accumulates live chunks, clears on peer disconnect, and expires stale strokes', () => {
        const overlay = new RemoteInkOverlay(1000);
        const style = { color: '#10B981', width: 3, opacity: 1, pattern: 'solid' as const };

        overlay.ingest({
            v: 1, type: 'stroke:live', noteId: 'n1', deviceId: 'dev_tab', seq: 1,
            strokeId: 'st1', blockId: 'space:box1', phase: 'start', style,
            points: [0.1, 0.1, 0.5, 0],
        }, 100);
        overlay.ingest({
            v: 1, type: 'stroke:live', noteId: 'n1', deviceId: 'dev_tab', seq: 2,
            strokeId: 'st1', blockId: 'space:box1', phase: 'move', style,
            points: [0.2, 0.2, 0.6, 16],
        }, 120);
        assert.equal(overlay.size, 1);

        // Expires after TTL
        assert.equal(overlay.pruneExpired(1500), true);
        assert.equal(overlay.size, 0);

        // Peer disconnect clears orphaned strokes immediately
        overlay.ingest({
            v: 1, type: 'stroke:live', noteId: 'n1', deviceId: 'dev_phone', seq: 1,
            strokeId: 'st2', blockId: 'space:box1', phase: 'start', style,
            points: [0.3, 0.3, 0.5, 0],
        }, 2000);
        assert.equal(overlay.size, 1);
        assert.equal(overlay.clearPeer('dev_phone'), true);
        assert.equal(overlay.size, 0);

        // End phase keeps stroke briefly during grace window (prevents flicker before el:upsert)
        overlay.ingest({
            v: 1, type: 'stroke:live', noteId: 'n1', deviceId: 'dev_tab', seq: 3,
            strokeId: 'st3', blockId: 'space:box1', phase: 'start', style,
            points: [0.2, 0.2, 0.5, 0],
        }, 3000);
        overlay.ingest({
            v: 1, type: 'stroke:live', noteId: 'n1', deviceId: 'dev_tab', seq: 4,
            strokeId: 'st3', blockId: 'space:box1', phase: 'end', style,
            points: [],
        }, 3050);
        assert.equal(overlay.size, 1);
        assert.equal(overlay.pruneExpired(3400), false);
        assert.equal(overlay.pruneExpired(4100), true);
        assert.equal(overlay.size, 0);
    });
});

describe('LiveSync pairing URI', () => {
    it('round-trips obsidian://apolo-live-sync pairing links', () => {
        const uri = buildPairingUri('wss://aless.taild96df4.ts.net/apolo-sync', 'tok-123');
        const parsed = parsePairingInput(uri);
        assert.deepEqual(parsed, {
            hubUrl: 'wss://aless.taild96df4.ts.net/apolo-sync',
            token: 'tok-123',
        });
        assert.equal(parsePairingInput('not-a-valid-link'), null);
    });
});

describe('Tailscale Live Sync Hub end-to-end (multi-device WebSocket)', () => {
    it('authenticates peers, streams live ink, converges 3 simultaneous editors, and catches up a late joiner', async () => {
        const hub = createLiveSyncHub({
            host: '127.0.0.1',
            port: 0,
            token: 'secret-tailscale-token',
            quiet: true,
        });
        const info = await hub.start();

        const makeSession = (deviceId: string, deviceName: string, doc: PageDocument, token = info.token) => {
            let liveRepaints = 0;
            let remoteMutationBatches = 0;
            const session = new LiveSyncSession({
                hubUrl: info.url,
                token,
                deviceId,
                deviceName,
                noteId: 'n_shared_class',
                notePath: 'Clases/Física.md',
                bridge: {
                    getDocument: () => doc,
                    applyRemoteMutations: () => { remoteMutationBatches += 1; },
                    requestLiveRepaint: () => { liveRepaints += 1; },
                    getFocusedBoxId: () => null,
                },
            });
            return { session, doc, getLiveRepaints: () => liveRepaints, getRemoteMutationBatches: () => remoteMutationBatches };
        };

        const badClient = makeSession('dev_intruder', 'Intruder', makeDoc(), 'wrong-token');
        const pc = makeSession('dev_pc', 'PC Windows', makeDoc());
        const tab = makeSession('dev_tab', 'Galaxy Tab S10', makeDoc());
        const phone = makeSession('dev_phone', 'Galaxy S25 FE', makeDoc());
        const late = makeSession('dev_linux', 'Linux Late', makeDoc());

        try {
            // 1. Invalid token is rejected cleanly
            badClient.session.start();
            await waitFor(() => badClient.session.getStatus().state === 'auth-error');
            badClient.session.stop();

            // 2. Connect 3 authorized devices simultaneously
            pc.session.start();
            tab.session.start();
            phone.session.start();
            await waitFor(() =>
                pc.session.getStatus().state === 'connected'
                && tab.session.getStatus().state === 'connected'
                && phone.session.getStatus().state === 'connected'
                && pc.session.getStatus().peers.length === 3
            );

            // 3. Ephemeral live stroke streaming from Tab S10 -> visible on PC and Phone overlays
            const liveStyle = { color: '#E53935', width: 3, opacity: 1, pattern: 'solid' as const };
            tab.session.emitLocalStrokeLive('start', 'st_tab_1', 'space:box1', undefined, liveStyle, [0.1, 0.1, 0.5, 0]);
            await waitFor(() => pc.session.overlay.size === 1 && phone.session.overlay.size === 1);
            assert.ok(pc.getLiveRepaints() > 0);

            // 4. Simultaneous confirmed edits from all 3 devices
            const stTab = makeStroke('st_tab_1', '#E53935');
            tab.doc.elements.push(stTab);
            tab.session.emitLocalStrokeLive('end', 'st_tab_1', 'space:box1', undefined, liveStyle, []);
            tab.session.emitLocalElementUpsert(stTab);

            const stPc = makeStroke('st_pc_1', '#1F4FD8');
            pc.doc.elements.push(stPc);
            pc.session.emitLocalElementUpsert(stPc);

            const stPhone = makeStroke('st_phone_1', '#10B981');
            phone.doc.elements.push(stPhone);
            phone.session.emitLocalElementUpsert(stPhone);

            // PC resizes box1 simultaneously
            pc.doc.boxes!.box1 = { height: 420 };
            pc.session.emitLocalBoxMeta('box1', { height: 420 }, { height: 240 });

            await waitFor(() =>
                pc.doc.elements.length === 3
                && tab.doc.elements.length === 3
                && phone.doc.elements.length === 3
                && tab.doc.boxes?.box1?.height === 420
                && phone.doc.boxes?.box1?.height === 420
            );
            assert.equal(pc.session.overlay.size, 0);

            // 5. Collaborative per-device undo on Tab S10 removes only st_tab_1 everywhere
            assert.equal(tab.session.performLocalUndo(), true);
            await waitFor(() =>
                pc.doc.elements.length === 2
                && tab.doc.elements.length === 2
                && phone.doc.elements.length === 2
            );
            assert.deepEqual(pc.doc.elements.map(e => e.id).sort(), ['st_pc_1', 'st_phone_1']);
            assert.deepEqual(phone.doc.elements.map(e => e.id).sort(), ['st_pc_1', 'st_phone_1']);

            // 6. Late 4th device joins and catches up via sync:hello / sync:diff automatically
            late.session.start();
            await waitFor(() =>
                late.session.getStatus().state === 'connected'
                && late.doc.elements.length === 2
                && late.doc.boxes?.box1?.height === 420
            );
            assert.deepEqual(late.doc.elements.map(e => e.id).sort(), ['st_pc_1', 'st_phone_1']);

            // 7. Heartbeat RTT measured
            await waitFor(() => pc.session.getStatus().rttMs !== null);
            assert.ok((pc.session.getStatus().rttMs ?? 999) >= 0);
        } finally {
            badClient.session.stop();
            pc.session.stop();
            tab.session.stop();
            phone.session.stop();
            late.session.stop();
            await hub.stop();
        }
    });

    it('supports global persistent connections, instant room switching, Single-Writer lease, and concurrent Yjs Markdown sync', async () => {
        const hub = createLiveSyncHub({
            host: '127.0.0.1',
            port: 0,
            token: 'global-secret-token',
            quiet: true,
        });
        const info = await hub.start();

        const makeMemoryEditor = (initial: string) => {
            let text = initial;
            const adapter: MarkdownEditorAdapter = {
                getText: () => text,
                applyChanges: (changes: MarkdownTextChange[]) => {
                    // Apply from end to start so indices remain valid
                    const sorted = changes.slice().sort((a, b) => b.from - a.from);
                    for (const ch of sorted) {
                        text = text.slice(0, ch.from) + ch.insert + text.slice(ch.to);
                    }
                },
            };
            return {
                adapter,
                getText: () => text,
                typeLocal(session: LiveSyncSession, from: number, to: number, insert: string) {
                    text = text.slice(0, from) + insert + text.slice(to);
                    session.markdown?.applyLocalChanges([{ from, to, insert }]);
                },
            };
        };

        const clientPc = new LiveSyncClient({
            hubUrl: info.url,
            token: info.token,
            deviceId: 'dev_pc',
            deviceName: 'PC Windows',
            roleHint: 'writer',
        });
        const clientTab = new LiveSyncClient({
            hubUrl: info.url,
            token: info.token,
            deviceId: 'dev_tab',
            deviceName: 'Galaxy Tab S10',
            roleHint: 'collaborator',
        });
        const clientPhone = new LiveSyncClient({
            hubUrl: info.url,
            token: info.token,
            deviceId: 'dev_phone',
            deviceName: 'S25 FE',
            roleHint: 'collaborator',
        });

        let sessionPc: LiveSyncSession | null = null;
        let sessionTab: LiveSyncSession | null = null;
        let sessionPhone: LiveSyncSession | null = null;

        try {
            clientPc.connect();
            clientTab.connect();
            clientPhone.connect();
            await waitFor(() =>
                clientPc.connectionState === 'connected'
                && clientTab.connectionState === 'connected'
                && clientPhone.connectionState === 'connected'
            );

            // Bind PC and Tab to Note 1 over the existing global sockets
            const baseMd = '# Física\n\nEnergía cinética:\n';
            const edPc = makeMemoryEditor(baseMd);
            const edTab = makeMemoryEditor(baseMd);
            const docPc = makeDoc('Física.md');
            const docTab = makeDoc('Física.md');
            let pcPersistedCount = 0;
            let tabPersistedCount = 0;

            sessionPc = new LiveSyncSession({
                client: clientPc,
                deviceId: 'dev_pc',
                deviceName: 'PC Windows',
                roleHint: 'writer',
                noteId: 'n_note_1',
                notePath: 'Física.md',
                markdownAdapter: edPc.adapter,
                bridge: {
                    getDocument: () => docPc,
                    applyRemoteMutations: (_r, shouldPersist) => { if (shouldPersist) pcPersistedCount++; },
                    requestLiveRepaint: () => {},
                    getFocusedBoxId: () => null,
                },
            });
            sessionTab = new LiveSyncSession({
                client: clientTab,
                deviceId: 'dev_tab',
                deviceName: 'Galaxy Tab S10',
                roleHint: 'collaborator',
                noteId: 'n_note_1',
                notePath: 'Física.md',
                markdownAdapter: edTab.adapter,
                bridge: {
                    getDocument: () => docTab,
                    applyRemoteMutations: (_r, shouldPersist) => { if (shouldPersist) tabPersistedCount++; },
                    requestLiveRepaint: () => {},
                    getFocusedBoxId: () => null,
                },
            });

            sessionPc.start();
            sessionTab.start();

            await waitFor(() =>
                sessionPc!.getStatus().peers.length === 2
                && sessionTab!.getStatus().peers.length === 2
                && sessionPc!.isWriter === true
                && sessionTab!.isWriter === false
                && sessionTab!.shouldSuppressVaultWrites === true
                && sessionPc!.markdown?.isSeeded === true
                && sessionTab!.markdown?.isSeeded === true
            );

            // No text duplication after handshake
            assert.equal(edPc.getText(), baseMd);
            assert.equal(edTab.getText(), baseMd);

            // Concurrent Markdown edits from PC (end) and Tab (title) simultaneously
            edPc.typeLocal(sessionPc, edPc.getText().length, edPc.getText().length, 'E = 1/2 m v^2\n');
            edTab.typeLocal(sessionTab, 8, 8, ' I');

            await waitFor(() =>
                edPc.getText() === edTab.getText()
                && edPc.getText().includes('# Física I')
                && edPc.getText().includes('E = 1/2 m v^2')
            );

            // Tab draws a stroke -> PC persists as Single-Writer, Tab suppresses vault writes
            const tabStroke = makeStroke('st_collab', '#E53935');
            docTab.elements.push(tabStroke);
            sessionTab.emitLocalElementUpsert(tabStroke);
            await waitFor(() => docPc.elements.length === 1 && pcPersistedCount === 1);
            assert.equal(tabPersistedCount, 0);

            // 3rd device (Phone) joins late with stale markdown -> catches up both Markdown & ink automatically
            const edPhone = makeMemoryEditor('');
            const docPhone = makeDoc('Física.md');
            sessionPhone = new LiveSyncSession({
                client: clientPhone,
                deviceId: 'dev_phone',
                deviceName: 'S25 FE',
                roleHint: 'collaborator',
                noteId: 'n_note_1',
                notePath: 'Física.md',
                markdownAdapter: edPhone.adapter,
                bridge: {
                    getDocument: () => docPhone,
                    applyRemoteMutations: () => {},
                    requestLiveRepaint: () => {},
                    getFocusedBoxId: () => null,
                },
            });
            sessionPhone.start();
            await waitFor(() =>
                edPhone.getText() === edPc.getText()
                && docPhone.elements.length === 1
            );

            // Instant room switch to Note 2 without reconnecting WebSocket
            sessionPc.stop();
            sessionTab.stop();
            assert.equal(clientPc.connectionState, 'connected');
            assert.equal(clientTab.connectionState, 'connected');

            const edPc2 = makeMemoryEditor('# Química\n');
            const edTab2 = makeMemoryEditor('# Química\n');
            sessionPc = new LiveSyncSession({
                client: clientPc,
                deviceId: 'dev_pc',
                deviceName: 'PC Windows',
                roleHint: 'writer',
                noteId: 'n_note_2',
                notePath: 'Química.md',
                markdownAdapter: edPc2.adapter,
                bridge: {
                    getDocument: () => makeDoc('Química.md'),
                    applyRemoteMutations: () => {},
                    requestLiveRepaint: () => {},
                    getFocusedBoxId: () => null,
                },
            });
            sessionTab = new LiveSyncSession({
                client: clientTab,
                deviceId: 'dev_tab',
                deviceName: 'Galaxy Tab S10',
                roleHint: 'collaborator',
                noteId: 'n_note_2',
                notePath: 'Química.md',
                markdownAdapter: edTab2.adapter,
                bridge: {
                    getDocument: () => makeDoc('Química.md'),
                    applyRemoteMutations: () => {},
                    requestLiveRepaint: () => {},
                    getFocusedBoxId: () => null,
                },
            });
            sessionPc.start();
            sessionTab.start();
            await waitFor(() =>
                sessionPc!.getStatus().peers.length === 2
                && sessionTab!.markdown?.isSeeded === true
            );

            // Tab claims writer role explicitly
            sessionTab.claimWriterRole();
            await waitFor(() => sessionTab!.isWriter === true && sessionPc!.isWriter === false);

            // Reverse join order regression: Collaborator (Phone) joins Note 3 FIRST, then Writer (PC) joins
            sessionPc.stop();
            sessionTab.stop();
            sessionPhone.stop();
            const base3 = '# Orden Inverso\n';
            const edPhone3 = makeMemoryEditor(base3);
            const edPc3 = makeMemoryEditor(base3);
            sessionPhone = new LiveSyncSession({
                client: clientPhone,
                deviceId: 'dev_phone',
                deviceName: 'S25 FE',
                roleHint: 'collaborator',
                noteId: 'n_note_3',
                notePath: 'Orden.md',
                markdownAdapter: edPhone3.adapter,
                bridge: {
                    getDocument: () => makeDoc('Orden.md'),
                    applyRemoteMutations: () => {},
                    requestLiveRepaint: () => {},
                    getFocusedBoxId: () => null,
                },
            });
            sessionPhone.start();
            await waitFor(() => sessionPhone!.markdown?.isSeeded === true);
            edPhone3.typeLocal(sessionPhone, edPhone3.getText().length, edPhone3.getText().length, 'Desde móvil\n');

            sessionPc = new LiveSyncSession({
                client: clientPc,
                deviceId: 'dev_pc',
                deviceName: 'PC Windows',
                roleHint: 'writer',
                noteId: 'n_note_3',
                notePath: 'Orden.md',
                markdownAdapter: edPc3.adapter,
                bridge: {
                    getDocument: () => makeDoc('Orden.md'),
                    applyRemoteMutations: () => {},
                    requestLiveRepaint: () => {},
                    getFocusedBoxId: () => null,
                },
            });
            sessionPc.start();
            await waitFor(() =>
                sessionPc!.isWriter === true
                && sessionPc!.markdown?.isSeeded === true
                && edPc3.getText() === edPhone3.getText()
            );
            assert.equal(edPc3.getText(), '# Orden Inverso\nDesde móvil\n');

            // Now PC types and Phone receives immediately without duplication
            edPc3.typeLocal(sessionPc, edPc3.getText().length, edPc3.getText().length, 'Desde PC\n');
            await waitFor(() => edPhone3.getText() === edPc3.getText());
            assert.equal(edPhone3.getText(), '# Orden Inverso\nDesde móvil\nDesde PC\n');
            assert.ok(sessionPc.getStatus().mdTx >= 1);
            assert.ok(sessionPhone.getStatus().mdRx >= 1);
        } finally {
            sessionPc?.stop();
            sessionTab?.stop();
            sessionPhone?.stop();
            clientPc.disconnect();
            clientTab.disconnect();
            clientPhone.disconnect();
            await hub.stop();
        }
    });
});
