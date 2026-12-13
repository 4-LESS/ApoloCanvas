import type { BoxMetadata, CanvasElement, StrokeStyle } from '../core/types.ts';

export const LIVE_SYNC_PROTOCOL_VERSION = 1;
export const MAX_LIVE_SYNC_MESSAGE_BYTES = 512 * 1024;
export const MAX_LIVE_STROKE_POINTS_CHUNK = 512; // 128 points * 4 floats
export const REMOTE_LIVE_STROKE_TTL_MS = 12_000;
export const REMOTE_LIVE_STROKE_END_GRACE_MS = 850;

export type SyncRoleHint = 'writer' | 'collaborator';

export interface LogicalClock {
    lamport: number;
    deviceId: string;
}

export function compareClock(a: LogicalClock, b: LogicalClock): number {
    if (a.lamport !== b.lamport) return a.lamport - b.lamport;
    if (a.deviceId === b.deviceId) return 0;
    return a.deviceId < b.deviceId ? -1 : 1;
}

export interface PeerInfo {
    deviceId: string;
    deviceName: string;
    joinedAt: number;
    roleHint?: SyncRoleHint;
}

export type LiveSyncOp =
    | {
        kind: 'el:upsert';
        opId: string;
        clock: LogicalClock;
        element: CanvasElement;
    }
    | {
        kind: 'el:delete';
        opId: string;
        clock: LogicalClock;
        elementId: string;
    }
    | {
        kind: 'box:meta';
        opId: string;
        clock: LogicalClock;
        boxId: string;
        meta: BoxMetadata;
    };

export interface AuthMessage {
    v: 1;
    type: 'auth';
    token: string;
    deviceId: string;
    deviceName: string;
    roleHint?: SyncRoleHint;
    /** Optional for global persistent connections (join rooms later via room:join). */
    noteId?: string;
    notePath?: string;
}

export interface AuthOkMessage {
    v: 1;
    type: 'auth:ok';
    sessionId: string;
    deviceId: string;
    noteId?: string;
    peers: PeerInfo[];
    writerDeviceId?: string | null;
    mdSeedDeviceId?: string | null;
    serverTime: number;
}

export interface AuthErrMessage {
    v: 1;
    type: 'auth:err';
    reason: string;
}

export interface RoomJoinMessage {
    v: 1;
    type: 'room:join';
    noteId: string;
    notePath: string;
    roleHint?: SyncRoleHint;
}

export interface RoomLeaveMessage {
    v: 1;
    type: 'room:leave';
    noteId: string;
}

export interface RoomStateMessage {
    v: 1;
    type: 'room:state';
    noteId: string;
    peers: PeerInfo[];
    writerDeviceId: string | null;
    mdSeedDeviceId?: string | null;
}

export interface RoomClaimWriterMessage {
    v: 1;
    type: 'room:claim-writer';
    noteId: string;
}

export interface PeerEventMessage {
    v: 1;
    type: 'peer:join' | 'peer:leave';
    noteId: string;
    peer: PeerInfo;
    peers: PeerInfo[];
    writerDeviceId?: string | null;
    mdSeedDeviceId?: string | null;
}

export interface PingPongMessage {
    v: 1;
    type: 'ping' | 'pong';
    id: number;
    sentAt: number;
    serverTime?: number;
}

export interface StrokeLiveMessage {
    v: 1;
    type: 'stroke:live';
    noteId: string;
    deviceId: string;
    seq: number;
    strokeId: string;
    blockId: string;
    anchorText?: string;
    phase: 'start' | 'move' | 'end' | 'cancel';
    style: StrokeStyle;
    /** Flattened normalized coordinates [u, v, pressure, time, ...] */
    points: number[];
}

export interface OpBatchMessage {
    v: 1;
    type: 'op:batch';
    noteId: string;
    deviceId: string;
    seq: number;
    targetDeviceId?: string;
    ops: LiveSyncOp[];
}

export interface SyncHelloMessage {
    v: 1;
    type: 'sync:hello';
    noteId: string;
    deviceId: string;
    targetDeviceId?: string;
    elementClocks: Record<string, LogicalClock>;
    tombstones: Record<string, LogicalClock>;
    boxClocks: Record<string, LogicalClock>;
}

export interface SyncAckedMessage {
    v: 1;
    type: 'sync:acked';
    noteId: string;
    deviceId: string;
    rev: number;
    savedAt: number;
}

export interface MdSyncMessage {
    v: 1;
    type: 'md:sync';
    noteId: string;
    deviceId: string;
    targetDeviceId?: string;
    phase: 'request' | 'state';
    /** Base64-encoded Yjs state vector (request) or Yjs update (state). */
    payloadB64: string;
    baseHash?: string;
}

export interface MdUpdateMessage {
    v: 1;
    type: 'md:update';
    noteId: string;
    deviceId: string;
    seq: number;
    targetDeviceId?: string;
    /** Base64-encoded Yjs incremental update. */
    updateB64: string;
}

export type LiveSyncMessage =
    | AuthMessage
    | AuthOkMessage
    | AuthErrMessage
    | RoomJoinMessage
    | RoomLeaveMessage
    | RoomStateMessage
    | RoomClaimWriterMessage
    | PeerEventMessage
    | PingPongMessage
    | StrokeLiveMessage
    | OpBatchMessage
    | SyncHelloMessage
    | SyncAckedMessage
    | MdSyncMessage
    | MdUpdateMessage;

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown, maxLen = 512): v is string {
    return typeof v === 'string' && v.length > 0 && v.length <= maxLen;
}

function isFiniteNumber(v: unknown): v is number {
    return typeof v === 'number' && Number.isFinite(v);
}

function isRoleHint(v: unknown): v is SyncRoleHint {
    return v === 'writer' || v === 'collaborator';
}

function isClock(v: unknown): v is LogicalClock {
    return isRecord(v)
        && isFiniteNumber(v.lamport)
        && v.lamport >= 0
        && typeof v.deviceId === 'string'
        && v.deviceId.length <= 128;
}

function isClockRecord(v: unknown): v is Record<string, LogicalClock> {
    if (!isRecord(v)) return false;
    for (const val of Object.values(v)) {
        if (!isClock(val)) return false;
    }
    return true;
}

function isPeerInfo(v: unknown): v is PeerInfo {
    return isRecord(v)
        && isNonEmptyString(v.deviceId, 128)
        && isNonEmptyString(v.deviceName, 128)
        && isFiniteNumber(v.joinedAt)
        && (v.roleHint === undefined || isRoleHint(v.roleHint));
}

function isValidOp(v: unknown): v is LiveSyncOp {
    if (!isRecord(v)) return false;
    if (!isNonEmptyString(v.opId, 128) || !isClock(v.clock)) return false;
    if (v.kind === 'el:upsert') {
        return isRecord(v.element)
            && isNonEmptyString(v.element.id, 128)
            && (v.element.type === 'stroke' || v.element.type === 'shape')
            && isNonEmptyString(v.element.blockId, 256);
    }
    if (v.kind === 'el:delete') {
        return isNonEmptyString(v.elementId, 128);
    }
    if (v.kind === 'box:meta') {
        return isNonEmptyString(v.boxId, 128)
            && isRecord(v.meta)
            && isFiniteNumber(v.meta.height)
            && v.meta.height >= 40
            && v.meta.height <= 6000;
    }
    return false;
}

export function validateLiveSyncMessage(raw: unknown): LiveSyncMessage | null {
    if (!isRecord(raw) || raw.v !== LIVE_SYNC_PROTOCOL_VERSION || typeof raw.type !== 'string') {
        return null;
    }

    switch (raw.type) {
        case 'auth':
            if (
                typeof raw.token === 'string' && raw.token.length <= 256
                && isNonEmptyString(raw.deviceId, 128)
                && isNonEmptyString(raw.deviceName, 128)
                && (raw.roleHint === undefined || isRoleHint(raw.roleHint))
                && (raw.noteId === undefined || isNonEmptyString(raw.noteId, 128))
                && (raw.notePath === undefined || isNonEmptyString(raw.notePath, 512))
            ) {
                return raw as unknown as AuthMessage;
            }
            return null;

        case 'auth:ok':
            if (
                isNonEmptyString(raw.sessionId, 128)
                && (raw.deviceId === undefined || isNonEmptyString(raw.deviceId, 128))
                && (raw.noteId === undefined || isNonEmptyString(raw.noteId, 128))
                && Array.isArray(raw.peers)
                && raw.peers.every(isPeerInfo)
                && (raw.writerDeviceId === undefined || raw.writerDeviceId === null || isNonEmptyString(raw.writerDeviceId, 128))
                && isFiniteNumber(raw.serverTime)
            ) {
                return raw as unknown as AuthOkMessage;
            }
            return null;

        case 'auth:err':
            if (isNonEmptyString(raw.reason, 256)) {
                return raw as unknown as AuthErrMessage;
            }
            return null;

        case 'room:join':
            if (
                isNonEmptyString(raw.noteId, 128)
                && isNonEmptyString(raw.notePath, 512)
                && (raw.roleHint === undefined || isRoleHint(raw.roleHint))
            ) {
                return raw as unknown as RoomJoinMessage;
            }
            return null;

        case 'room:leave':
        case 'room:claim-writer':
            if (isNonEmptyString(raw.noteId, 128)) {
                return raw as unknown as RoomLeaveMessage | RoomClaimWriterMessage;
            }
            return null;

        case 'room:state':
            if (
                isNonEmptyString(raw.noteId, 128)
                && Array.isArray(raw.peers)
                && raw.peers.every(isPeerInfo)
                && (raw.writerDeviceId === null || isNonEmptyString(raw.writerDeviceId, 128))
            ) {
                return raw as unknown as RoomStateMessage;
            }
            return null;

        case 'peer:join':
        case 'peer:leave':
            if (
                isNonEmptyString(raw.noteId, 128)
                && isPeerInfo(raw.peer)
                && Array.isArray(raw.peers)
                && raw.peers.every(isPeerInfo)
                && (raw.writerDeviceId === undefined || raw.writerDeviceId === null || isNonEmptyString(raw.writerDeviceId, 128))
            ) {
                return raw as unknown as PeerEventMessage;
            }
            return null;

        case 'ping':
        case 'pong':
            if (
                isFiniteNumber(raw.id)
                && isFiniteNumber(raw.sentAt)
                && (raw.serverTime === undefined || isFiniteNumber(raw.serverTime))
            ) {
                return raw as unknown as PingPongMessage;
            }
            return null;

        case 'stroke:live':
            if (
                isNonEmptyString(raw.noteId, 128)
                && isNonEmptyString(raw.deviceId, 128)
                && isFiniteNumber(raw.seq)
                && isNonEmptyString(raw.strokeId, 128)
                && isNonEmptyString(raw.blockId, 256)
                && (raw.anchorText === undefined || typeof raw.anchorText === 'string')
                && (raw.phase === 'start' || raw.phase === 'move' || raw.phase === 'end' || raw.phase === 'cancel')
                && isRecord(raw.style)
                && Array.isArray(raw.points)
                && raw.points.length <= MAX_LIVE_STROKE_POINTS_CHUNK
                && raw.points.length % 4 === 0
                && raw.points.every(isFiniteNumber)
            ) {
                return raw as unknown as StrokeLiveMessage;
            }
            return null;

        case 'op:batch':
            if (
                isNonEmptyString(raw.noteId, 128)
                && isNonEmptyString(raw.deviceId, 128)
                && isFiniteNumber(raw.seq)
                && (raw.targetDeviceId === undefined || isNonEmptyString(raw.targetDeviceId, 128))
                && Array.isArray(raw.ops)
                && raw.ops.length <= 2000
                && raw.ops.every(isValidOp)
            ) {
                return raw as unknown as OpBatchMessage;
            }
            return null;

        case 'sync:hello':
            if (
                isNonEmptyString(raw.noteId, 128)
                && isNonEmptyString(raw.deviceId, 128)
                && (raw.targetDeviceId === undefined || isNonEmptyString(raw.targetDeviceId, 128))
                && isClockRecord(raw.elementClocks)
                && isClockRecord(raw.tombstones)
                && isClockRecord(raw.boxClocks)
            ) {
                return raw as unknown as SyncHelloMessage;
            }
            return null;

        case 'sync:acked':
            if (
                isNonEmptyString(raw.noteId, 128)
                && isNonEmptyString(raw.deviceId, 128)
                && isFiniteNumber(raw.rev)
                && isFiniteNumber(raw.savedAt)
            ) {
                return raw as unknown as SyncAckedMessage;
            }
            return null;

        case 'md:sync':
            if (
                isNonEmptyString(raw.noteId, 128)
                && isNonEmptyString(raw.deviceId, 128)
                && (raw.targetDeviceId === undefined || isNonEmptyString(raw.targetDeviceId, 128))
                && (raw.phase === 'request' || raw.phase === 'state')
                && typeof raw.payloadB64 === 'string'
                && raw.payloadB64.length <= MAX_LIVE_SYNC_MESSAGE_BYTES
                && (raw.baseHash === undefined || typeof raw.baseHash === 'string')
            ) {
                return raw as unknown as MdSyncMessage;
            }
            return null;

        case 'md:update':
            if (
                isNonEmptyString(raw.noteId, 128)
                && isNonEmptyString(raw.deviceId, 128)
                && isFiniteNumber(raw.seq)
                && (raw.targetDeviceId === undefined || isNonEmptyString(raw.targetDeviceId, 128))
                && isNonEmptyString(raw.updateB64, MAX_LIVE_SYNC_MESSAGE_BYTES)
            ) {
                return raw as unknown as MdUpdateMessage;
            }
            return null;

        default:
            return null;
    }
}

export function parseLiveSyncMessage(text: string): LiveSyncMessage | null {
    if (typeof text !== 'string' || text.length === 0 || text.length > MAX_LIVE_SYNC_MESSAGE_BYTES) {
        return null;
    }
    try {
        const parsed = JSON.parse(text);
        return validateLiveSyncMessage(parsed);
    } catch {
        return null;
    }
}

export function serializeLiveSyncMessage(msg: LiveSyncMessage): string {
    return JSON.stringify(msg);
}
