import type { BoxMetadata, CanvasElement, StrokeStyle } from '../core/types.ts';

export const LIVE_SYNC_PROTOCOL_VERSION = 1;
export const MAX_LIVE_SYNC_MESSAGE_BYTES = 512 * 1024;
export const MAX_LIVE_STROKE_POINTS_CHUNK = 512; // 128 points * 4 floats
export const REMOTE_LIVE_STROKE_TTL_MS = 12_000;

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
    noteId: string;
    notePath: string;
}

export interface AuthOkMessage {
    v: 1;
    type: 'auth:ok';
    sessionId: string;
    noteId: string;
    peers: PeerInfo[];
    serverTime: number;
}

export interface AuthErrMessage {
    v: 1;
    type: 'auth:err';
    reason: string;
}

export interface PeerEventMessage {
    v: 1;
    type: 'peer:join' | 'peer:leave';
    noteId: string;
    peer: PeerInfo;
    peers: PeerInfo[];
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

export type LiveSyncMessage =
    | AuthMessage
    | AuthOkMessage
    | AuthErrMessage
    | PeerEventMessage
    | PingPongMessage
    | StrokeLiveMessage
    | OpBatchMessage
    | SyncHelloMessage;

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown, maxLen = 512): v is string {
    return typeof v === 'string' && v.length > 0 && v.length <= maxLen;
}

function isFiniteNumber(v: unknown): v is number {
    return typeof v === 'number' && Number.isFinite(v);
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
        && isFiniteNumber(v.joinedAt);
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
                && isNonEmptyString(raw.noteId, 128)
                && isNonEmptyString(raw.notePath, 512)
            ) {
                return raw as unknown as AuthMessage;
            }
            return null;

        case 'auth:ok':
            if (
                isNonEmptyString(raw.sessionId, 128)
                && isNonEmptyString(raw.noteId, 128)
                && Array.isArray(raw.peers)
                && raw.peers.every(isPeerInfo)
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

        case 'peer:join':
        case 'peer:leave':
            if (
                isNonEmptyString(raw.noteId, 128)
                && isPeerInfo(raw.peer)
                && Array.isArray(raw.peers)
                && raw.peers.every(isPeerInfo)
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
