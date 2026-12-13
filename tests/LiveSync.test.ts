import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { PageDocument, StrokeElement } from '../src/core/types.ts';
import type { LiveSyncExtensionContext } from '../src/sync/ApoloLiveSyncApi.ts';
import {
    MAX_LIVE_SYNC_MESSAGE_BYTES,
    parseLiveSyncMessage,
    serializeLiveSyncMessage,
} from '../src/sync/LiveSyncProtocol.ts';
import { LiveSyncEngine } from '../src/sync/LiveSyncEngine.ts';
import { RemoteInkOverlay } from '../src/sync/RemoteInkOverlay.ts';
import { LiveSyncSession } from '../src/sync/LiveSyncSession.ts';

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

function createInMemoryBus() {
    const endpoints = new Map<string, {
        session?: LiveSyncSession;
        ctx: LiveSyncExtensionContext;
    }>();

    const register = (deviceId: string, deviceName: string, isWriter: boolean, noteId = 'note_1') => {
        const ctx: LiveSyncExtensionContext = {
            deviceId,
            deviceName,
            state: 'connected',
            isConnected: true,
            isHostingHub: isWriter,
            isWriter,
            shouldSuppressVaultWrites: !isWriter,
            currentNoteId: noteId,
            currentNotePath: 'Notas/Clase.md',
            peers: [],
            writerDeviceId: isWriter ? deviceId : 'dev_pc',
            rttMs: 5,
            send(payload: unknown, targetDeviceId?: string) {
                for (const [id, entry] of endpoints.entries()) {
                    if (id === deviceId) continue;
                    if (targetDeviceId && id !== targetDeviceId) continue;
                    entry.session?.handleIncomingMessage(payload, entry.ctx);
                }
            },
            claimWriter() {
                // no-op in mock
            },
        };
        const entry = { ctx, session: undefined as LiveSyncSession | undefined };
        endpoints.set(deviceId, entry);
        return entry;
    };

    return { register };
}

describe('ApoloCanvas · LiveSyncProtocol & Engine', () => {
    it('validates and round-trips ink protocol messages and rejects oversized payloads', () => {
        const msg = {
            v: 1 as const,
            type: 'stroke:live' as const,
            noteId: 'n_1',
            deviceId: 'dev_a',
            seq: 1,
            strokeId: 's_1',
            blockId: 'space:box1',
            phase: 'start' as const,
            style: { color: '#000', width: 2, opacity: 1, pattern: 'solid' as const, profile: 'ball' as const },
            points: [0.1, 0.2, 0.5, 0],
        };
        const parsed = parseLiveSyncMessage(serializeLiveSyncMessage(msg));
        assert.ok(parsed);
        assert.equal(parsed.type, 'stroke:live');

        const huge = 'x'.repeat(MAX_LIVE_SYNC_MESSAGE_BYTES + 10);
        assert.equal(parseLiveSyncMessage(huge), null);
    });

    it('converges concurrent strokes and deletes deterministically via Lamport clocks', () => {
        const docA = makeDoc();
        const docB = makeDoc();
        const engA = new LiveSyncEngine('dev_a', 'n_1');
        const engB = new LiveSyncEngine('dev_b', 'n_1');

        const s1 = makeStroke('s_1', '#1F4FD8');
        const s2 = makeStroke('s_2', '#E53935');

        const op1 = engA.createUpsertOp(s1, null, true);
        docA.elements.push(s1);
        const op2 = engB.createUpsertOp(s2, null, true);
        docB.elements.push(s2);

        engA.applyRemoteOp(op2, docA);
        engB.applyRemoteOp(op1, docB);

        assert.equal(docA.elements.length, 2);
        assert.equal(docB.elements.length, 2);
        assert.deepEqual(
            docA.elements.map((e) => e.id).sort(),
            docB.elements.map((e) => e.id).sort(),
        );
    });

    it('tracks in-flight remote strokes in RemoteInkOverlay and clears on end/peer leave', () => {
        const overlay = new RemoteInkOverlay();
        const style = makeStroke('s1').style;
        assert.equal(overlay.ingest({
            v: 1,
            type: 'stroke:live',
            noteId: 'n_1',
            deviceId: 'dev_tab',
            seq: 1,
            strokeId: 's_live',
            blockId: 'space:box1',
            phase: 'start',
            style,
            points: [0.1, 0.1, 0.5, 0, 0.2, 0.2, 0.5, 16],
        }), true);
        assert.equal(overlay.size, 1);
        assert.equal(overlay.clearPeer('dev_tab'), true);
        assert.equal(overlay.size, 0);
    });
});

describe('ApoloCanvas · LiveSyncSession over Extension API', () => {
    it('syncs ink strokes, live overlay, and Single-Writer persistence between PC and Tablet', () => {
        const bus = createInMemoryBus();
        const pcNode = bus.register('dev_pc', 'PC Windows', true);
        const tabNode = bus.register('dev_tab', 'Galaxy Tab', false);

        const pcDoc = makeDoc();
        const tabDoc = makeDoc();
        let pcPersisted = 0;
        let tabPersisted = 0;
        let tabRepaints = 0;

        const pcSession = new LiveSyncSession({
            noteId: 'note_1',
            notePath: 'Notas/Clase.md',
            context: pcNode.ctx,
            bridge: {
                getDocument: () => pcDoc,
                applyRemoteMutations: (_results, shouldPersist) => {
                    if (shouldPersist) pcPersisted += 1;
                },
                requestLiveRepaint: () => {},
                getFocusedBoxId: () => null,
            },
        });
        pcNode.session = pcSession;

        const tabSession = new LiveSyncSession({
            noteId: 'note_1',
            notePath: 'Notas/Clase.md',
            context: tabNode.ctx,
            bridge: {
                getDocument: () => tabDoc,
                applyRemoteMutations: (_results, shouldPersist) => {
                    if (shouldPersist) tabPersisted += 1;
                },
                requestLiveRepaint: () => { tabRepaints += 1; },
                getFocusedBoxId: () => null,
            },
        });
        tabNode.session = tabSession;

        assert.equal(pcSession.isWriter, true);
        assert.equal(pcSession.shouldSuppressVaultWrites, false);
        assert.equal(tabSession.isWriter, false);
        assert.equal(tabSession.shouldSuppressVaultWrites, true);

        // Live stroke streaming from PC -> Tablet overlay
        const stroke = makeStroke('s_100', '#10B981');
        pcSession.emitLocalStrokeLive('start', stroke.id, stroke.blockId, undefined, stroke.style, stroke.points);
        assert.equal(tabSession.overlay.size, 1);
        assert.ok(tabRepaints >= 1);

        // Committed stroke from Tablet -> PC (PC persists as Writer; Tablet does NOT persist)
        tabDoc.elements.push(stroke);
        tabSession.emitLocalElementUpsert(stroke);

        assert.equal(pcDoc.elements.length, 1);
        assert.equal(pcDoc.elements[0].id, 's_100');
        assert.equal(pcPersisted, 1);
        assert.equal(tabPersisted, 0);

        // Writer ack propagation
        pcSession.notifyWriterPersisted();
        assert.equal(tabSession.lastAckedRevision, 1);

        pcSession.stop();
        tabSession.stop();
    });
});
