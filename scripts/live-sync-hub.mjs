#!/usr/bin/env node
/**
 * Apolo Canvas · Live Sync Hub (Tailscale WebSocket Relay)
 *
 * Standalone zero-dependency Node 24 server for simultaneous multi-device editing
 * (ink + boxes + real-time Markdown CRDT + Single-Writer lease coordination).
 *
 * Supports persistent global device connections with instant room switching (`room:join` / `room:leave`).
 *
 * Usage:
 *   node scripts/live-sync-hub.mjs [--host 127.0.0.1] [--port 8789] [--token <secret>] [--public-url wss://...]
 */

import http from 'node:http';
import crypto from 'node:crypto';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const PROTOCOL_VERSION = 1;
const MAX_FRAME_BYTES = 512 * 1024;
const AUTH_TIMEOUT_MS = 10_000;

export function detectTailscaleIpv4() {
    const ifaces = os.networkInterfaces();
    for (const entries of Object.values(ifaces)) {
        if (!entries) continue;
        for (const info of entries) {
            if (info.family !== 'IPv4' || info.internal) continue;
            const parts = info.address.split('.').map(Number);
            // Tailscale CGNAT 100.64.0.0/10
            if (parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) {
                return info.address;
            }
        }
    }
    return null;
}

function timingSafeTokenEqual(expected, provided) {
    if (typeof expected !== 'string' || typeof provided !== 'string') return false;
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(provided, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

function encodeWsFrame(opcode, payloadBuf) {
    const len = payloadBuf.length;
    let header;
    if (len < 126) {
        header = Buffer.alloc(2);
        header[0] = 0x80 | opcode;
        header[1] = len;
    } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x80 | opcode;
        header[1] = 126;
        header.writeUInt16BE(len, 2);
    } else {
        header = Buffer.alloc(10);
        header[0] = 0x80 | opcode;
        header[1] = 127;
        header.writeBigUInt64BE(BigInt(len), 2);
    }
    return Buffer.concat([header, payloadBuf]);
}

function encodeTextFrame(text) {
    return encodeWsFrame(0x1, Buffer.from(text, 'utf8'));
}

function encodeCloseFrame(code = 1000, reason = '') {
    const reasonBuf = Buffer.from(reason, 'utf8').subarray(0, 120);
    const payload = Buffer.alloc(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    return encodeWsFrame(0x8, payload);
}

function createWsConnection(socket, onMessage, onClose) {
    let buffer = Buffer.alloc(0);
    let closed = false;
    let fragmentedOpcode = 0;
    let fragments = [];
    let fragmentedBytes = 0;

    const send = (text) => {
        if (closed || socket.destroyed) return;
        try {
            socket.write(encodeTextFrame(text));
        } catch {
            close(1011, 'write error');
        }
    };

    const close = (code = 1000, reason = '') => {
        if (closed) return;
        closed = true;
        try {
            if (!socket.destroyed) {
                socket.write(encodeCloseFrame(code, reason));
                socket.end();
            }
        } catch {
            socket.destroy();
        }
        onClose();
    };

    socket.on('data', (chunk) => {
        if (closed) return;
        buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);

        while (buffer.length >= 2) {
            const b0 = buffer[0];
            const b1 = buffer[1];
            const fin = (b0 & 0x80) !== 0;
            const opcode = b0 & 0x0f;
            const masked = (b1 & 0x80) !== 0;
            let payloadLen = b1 & 0x7f;
            let offset = 2;

            if (!masked) {
                close(1002, 'unmasked client frame');
                return;
            }

            if (payloadLen === 126) {
                if (buffer.length < 4) return;
                payloadLen = buffer.readUInt16BE(2);
                offset = 4;
            } else if (payloadLen === 127) {
                if (buffer.length < 10) return;
                const bigLen = buffer.readBigUInt64BE(2);
                if (bigLen > BigInt(MAX_FRAME_BYTES)) {
                    close(1009, 'frame too large');
                    return;
                }
                payloadLen = Number(bigLen);
                offset = 10;
            }

            if (payloadLen > MAX_FRAME_BYTES) {
                close(1009, 'frame too large');
                return;
            }

            const totalLen = offset + 4 + payloadLen;
            if (buffer.length < totalLen) return;

            const maskKey = buffer.subarray(offset, offset + 4);
            const payload = Buffer.allocUnsafe(payloadLen);
            for (let i = 0; i < payloadLen; i++) {
                payload[i] = buffer[offset + 4 + i] ^ maskKey[i & 3];
            }
            buffer = buffer.subarray(totalLen);

            if (opcode === 0x8) {
                close(1000, 'client closed');
                return;
            }
            if (opcode === 0x9) {
                if (!socket.destroyed) socket.write(encodeWsFrame(0xa, payload));
                continue;
            }
            if (opcode === 0xa) {
                continue;
            }

            if (opcode === 0x1 || opcode === 0x2) {
                if (fin) {
                    if (opcode === 0x1) onMessage(payload.toString('utf8'));
                } else {
                    fragmentedOpcode = opcode;
                    fragments = [payload];
                    fragmentedBytes = payload.length;
                }
            } else if (opcode === 0x0 && fragmentedOpcode !== 0) {
                fragmentedBytes += payload.length;
                if (fragmentedBytes > MAX_FRAME_BYTES) {
                    close(1009, 'message too large');
                    return;
                }
                fragments.push(payload);
                if (fin) {
                    const combined = Buffer.concat(fragments);
                    const op = fragmentedOpcode;
                    fragmentedOpcode = 0;
                    fragments = [];
                    fragmentedBytes = 0;
                    if (op === 0x1) onMessage(combined.toString('utf8'));
                }
            } else {
                close(1002, 'unsupported opcode');
                return;
            }
        }
    });

    socket.on('error', () => close(1011, 'socket error'));
    socket.on('close', () => {
        if (!closed) {
            closed = true;
            onClose();
        }
    });

    return { send, close };
}

export function createLiveSyncHub(options = {}) {
    const host = options.host ?? detectTailscaleIpv4() ?? '127.0.0.1';
    const port = options.port ?? 8789;
    const token = options.token ?? crypto.randomBytes(12).toString('hex');
    const quiet = Boolean(options.quiet);

    const rooms = new Map();
    const devices = new Map();
    const allConnections = new Set();

    const peerSummary = (c) => ({
        deviceId: c.deviceId,
        deviceName: c.deviceName,
        joinedAt: c.joinedAt,
        roleHint: c.roleHint,
    });

    const getPeersList = (room) => Array.from(room.members.values()).map(peerSummary);

    const broadcastRoom = (room, payload, excludeDeviceId = null) => {
        for (const member of room.members.values()) {
            if (excludeDeviceId && member.deviceId === excludeDeviceId) continue;
            member.send(payload);
        }
    };

    const electWriter = (room) => {
        if (room.writerDeviceId && room.members.has(room.writerDeviceId)) {
            return room.writerDeviceId;
        }
        let fallback = null;
        for (const member of room.members.values()) {
            if (member.roleHint === 'writer') {
                room.writerDeviceId = member.deviceId;
                return room.writerDeviceId;
            }
            if (!fallback) fallback = member.deviceId;
        }
        room.writerDeviceId = fallback;
        return room.writerDeviceId;
    };

    const leaveCurrentRoom = (client) => {
        if (!client.noteId) return;
        const noteId = client.noteId;
        client.noteId = null;
        const room = rooms.get(noteId);
        if (!room) return;
        if (room.members.get(client.deviceId) !== client) return;

        room.members.delete(client.deviceId);
        if (room.writerDeviceId === client.deviceId) {
            room.writerDeviceId = null;
            electWriter(room);
        }
        if (room.mdSeedDeviceId === client.deviceId) {
            const firstRemaining = room.members.keys().next().value ?? null;
            room.mdSeedDeviceId = firstRemaining;
        }
        const peers = getPeersList(room);
        broadcastRoom(room, JSON.stringify({
            v: PROTOCOL_VERSION,
            type: 'peer:leave',
            noteId,
            peer: peerSummary(client),
            peers,
            writerDeviceId: room.writerDeviceId,
            mdSeedDeviceId: room.mdSeedDeviceId,
        }));
        if (room.members.size === 0) {
            rooms.delete(noteId);
        } else {
            broadcastRoom(room, JSON.stringify({
                v: PROTOCOL_VERSION,
                type: 'room:state',
                noteId,
                peers,
                writerDeviceId: room.writerDeviceId,
                mdSeedDeviceId: room.mdSeedDeviceId,
            }));
        }
        if (!quiet) {
            console.log(`[hub] - ${client.deviceName} (${client.deviceId}) left ${noteId} (${room.members.size} online)`);
        }
    };

    const joinRoom = (client, noteId, roleHint) => {
        if (client.noteId === noteId) {
            const room = rooms.get(noteId);
            if (room) {
                client.send(JSON.stringify({
                    v: PROTOCOL_VERSION,
                    type: 'room:state',
                    noteId,
                    peers: getPeersList(room),
                    writerDeviceId: room.writerDeviceId,
                    mdSeedDeviceId: room.mdSeedDeviceId,
                }));
            }
            return;
        }
        leaveCurrentRoom(client);
        if (roleHint === 'writer' || roleHint === 'collaborator') {
            client.roleHint = roleHint;
        }
        let room = rooms.get(noteId);
        if (!room) {
            room = { members: new Map(), writerDeviceId: null, mdSeedDeviceId: null };
            rooms.set(noteId, room);
        }
        client.noteId = noteId;
        client.joinedAt = Date.now();
        room.members.set(client.deviceId, client);
        // The first device in the room is the immutable Y.Doc seed authority until it leaves,
        // preventing split Yjs histories when a Desktop writer joins after a mobile device.
        if (!room.mdSeedDeviceId || !room.members.has(room.mdSeedDeviceId)) {
            room.mdSeedDeviceId = client.deviceId;
        }

        if (room.writerDeviceId && room.writerDeviceId !== client.deviceId) {
            const curWriter = room.members.get(room.writerDeviceId);
            if (curWriter && curWriter.roleHint !== 'writer' && client.roleHint === 'writer') {
                room.writerDeviceId = client.deviceId;
            }
        }
        electWriter(room);

        const peers = getPeersList(room);
        client.send(JSON.stringify({
            v: PROTOCOL_VERSION,
            type: 'room:state',
            noteId,
            peers,
            writerDeviceId: room.writerDeviceId,
            mdSeedDeviceId: room.mdSeedDeviceId,
        }));
        broadcastRoom(room, JSON.stringify({
            v: PROTOCOL_VERSION,
            type: 'peer:join',
            noteId,
            peer: peerSummary(client),
            peers,
            writerDeviceId: room.writerDeviceId,
            mdSeedDeviceId: room.mdSeedDeviceId,
        }), client.deviceId);
        broadcastRoom(room, JSON.stringify({
            v: PROTOCOL_VERSION,
            type: 'room:state',
            noteId,
            peers,
            writerDeviceId: room.writerDeviceId,
            mdSeedDeviceId: room.mdSeedDeviceId,
        }), client.deviceId);

        if (!quiet) {
            console.log(`[hub] + ${client.deviceName} (${client.deviceId}) joined ${noteId} (${room.members.size} online, writer=${room.writerDeviceId})`);
        }
    };

    const server = http.createServer((req, res) => {
        if (req.url === '/health' || (typeof req.url === 'string' && req.url.endsWith('/health'))) {
            let roomClients = 0;
            for (const room of rooms.values()) roomClients += room.members.size;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                ok: true,
                protocolVersion: PROTOCOL_VERSION,
                devices: devices.size,
                rooms: rooms.size,
                clients: roomClients,
            }));
            return;
        }
        res.writeHead(426, { 'Content-Type': 'text/plain' });
        res.end('Apolo Canvas Live Sync Hub · Upgrade Required (WebSocket)');
    });

    server.on('upgrade', (req, socket) => {
        const key = req.headers['sec-websocket-key'];
        if (!key || typeof key !== 'string') {
            socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
            socket.destroy();
            return;
        }

        const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
        socket.write(
            'HTTP/1.1 101 Switching Protocols\r\n'
            + 'Upgrade: websocket\r\n'
            + 'Connection: Upgrade\r\n'
            + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
        );
        socket.setNoDelay(true);

        let authedClient = null;
        let authTimer = null;

        const handleClose = () => {
            if (authTimer) {
                clearTimeout(authTimer);
                authTimer = null;
            }
            allConnections.delete(ws);
            if (!authedClient) return;
            leaveCurrentRoom(authedClient);
            if (devices.get(authedClient.deviceId) === authedClient) {
                devices.delete(authedClient.deviceId);
            }
            authedClient = null;
        };

        const handleMessage = (rawText) => {
            if (rawText.length > MAX_FRAME_BYTES) {
                ws.close(1009, 'message too large');
                return;
            }
            let msg;
            try {
                msg = JSON.parse(rawText);
            } catch {
                ws.close(1003, 'invalid json');
                return;
            }
            if (!msg || typeof msg !== 'object' || msg.v !== PROTOCOL_VERSION || typeof msg.type !== 'string') {
                ws.close(1003, 'invalid protocol');
                return;
            }

            if (msg.type === 'ping' && typeof msg.id === 'number' && typeof msg.sentAt === 'number') {
                ws.send(JSON.stringify({
                    v: PROTOCOL_VERSION,
                    type: 'pong',
                    id: msg.id,
                    sentAt: msg.sentAt,
                    serverTime: Date.now(),
                }));
                return;
            }

            if (!authedClient) {
                if (msg.type !== 'auth') {
                    ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type: 'auth:err', reason: 'auth required' }));
                    ws.close(4001, 'auth required');
                    return;
                }
                if (!timingSafeTokenEqual(token, msg.token)) {
                    ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type: 'auth:err', reason: 'invalid token' }));
                    ws.close(4003, 'invalid token');
                    return;
                }
                if (
                    typeof msg.deviceId !== 'string' || !msg.deviceId
                    || typeof msg.deviceName !== 'string' || !msg.deviceName
                ) {
                    ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type: 'auth:err', reason: 'missing identity' }));
                    ws.close(4002, 'missing identity');
                    return;
                }
                if (authTimer) {
                    clearTimeout(authTimer);
                    authTimer = null;
                }

                const existingDev = devices.get(msg.deviceId);
                if (existingDev) {
                    leaveCurrentRoom(existingDev);
                    existingDev.close(4009, 'replaced by newer connection');
                    devices.delete(msg.deviceId);
                }

                authedClient = {
                    deviceId: msg.deviceId,
                    deviceName: msg.deviceName,
                    roleHint: msg.roleHint === 'writer' ? 'writer' : 'collaborator',
                    noteId: null,
                    joinedAt: Date.now(),
                    send: ws.send,
                    close: ws.close,
                };
                devices.set(authedClient.deviceId, authedClient);

                if (typeof msg.noteId === 'string' && msg.noteId) {
                    let room = rooms.get(msg.noteId);
                    if (!room) {
                        room = { members: new Map(), writerDeviceId: null, mdSeedDeviceId: null };
                        rooms.set(msg.noteId, room);
                    }
                    authedClient.noteId = msg.noteId;
                    room.members.set(authedClient.deviceId, authedClient);
                    if (!room.mdSeedDeviceId || !room.members.has(room.mdSeedDeviceId)) {
                        room.mdSeedDeviceId = authedClient.deviceId;
                    }
                    electWriter(room);
                    const peers = getPeersList(room);
                    ws.send(JSON.stringify({
                        v: PROTOCOL_VERSION,
                        type: 'auth:ok',
                        sessionId: crypto.randomUUID(),
                        deviceId: authedClient.deviceId,
                        noteId: authedClient.noteId,
                        peers,
                        writerDeviceId: room.writerDeviceId,
                        mdSeedDeviceId: room.mdSeedDeviceId,
                        serverTime: Date.now(),
                    }));
                    broadcastRoom(room, JSON.stringify({
                        v: PROTOCOL_VERSION,
                        type: 'peer:join',
                        noteId: authedClient.noteId,
                        peer: peerSummary(authedClient),
                        peers,
                        writerDeviceId: room.writerDeviceId,
                        mdSeedDeviceId: room.mdSeedDeviceId,
                    }), authedClient.deviceId);
                } else {
                    ws.send(JSON.stringify({
                        v: PROTOCOL_VERSION,
                        type: 'auth:ok',
                        sessionId: crypto.randomUUID(),
                        deviceId: authedClient.deviceId,
                        peers: [],
                        writerDeviceId: null,
                        serverTime: Date.now(),
                    }));
                    if (!quiet) {
                        console.log(`[hub] * ${authedClient.deviceName} (${authedClient.deviceId}) connected (global, ${devices.size} devices)`);
                    }
                }
                return;
            }

            if (msg.type === 'room:join' && typeof msg.noteId === 'string' && msg.noteId) {
                joinRoom(authedClient, msg.noteId, msg.roleHint);
                return;
            }
            if (msg.type === 'room:leave') {
                leaveCurrentRoom(authedClient);
                return;
            }
            if (msg.type === 'room:claim-writer' && typeof msg.noteId === 'string' && msg.noteId === authedClient.noteId) {
                const room = rooms.get(authedClient.noteId);
                if (room) {
                    room.writerDeviceId = authedClient.deviceId;
                    broadcastRoom(room, JSON.stringify({
                        v: PROTOCOL_VERSION,
                        type: 'room:state',
                        noteId: authedClient.noteId,
                        peers: getPeersList(room),
                        writerDeviceId: room.writerDeviceId,
                        mdSeedDeviceId: room.mdSeedDeviceId,
                    }));
                }
                return;
            }

            if (
                msg.type === 'stroke:live'
                || msg.type === 'op:batch'
                || msg.type === 'sync:hello'
                || msg.type === 'sync:acked'
                || msg.type === 'md:sync'
                || msg.type === 'md:update'
            ) {
                if (!authedClient.noteId || msg.noteId !== authedClient.noteId || msg.deviceId !== authedClient.deviceId) {
                    return;
                }
                const room = rooms.get(authedClient.noteId);
                if (!room) return;
                if (typeof msg.targetDeviceId === 'string' && msg.targetDeviceId) {
                    const target = room.members.get(msg.targetDeviceId);
                    if (target && target.deviceId !== authedClient.deviceId) {
                        target.send(rawText);
                    }
                    return;
                }
                broadcastRoom(room, rawText, authedClient.deviceId);
            }
        };

        const ws = createWsConnection(socket, handleMessage, handleClose);
        allConnections.add(ws);
        authTimer = setTimeout(() => {
            if (!authedClient) {
                ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type: 'auth:err', reason: 'auth timeout' }));
                ws.close(4008, 'auth timeout');
            }
        }, AUTH_TIMEOUT_MS);
    });

    return {
        host,
        token,
        server,
        rooms,
        devices,
        start() {
            return new Promise((resolve, reject) => {
                server.once('error', reject);
                server.listen(port, host, () => {
                    server.off('error', reject);
                    const addr = server.address();
                    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
                    resolve({ host, port: actualPort, token, url: `ws://${host}:${actualPort}` });
                });
            });
        },
        stop() {
            for (const ws of Array.from(allConnections)) {
                ws.close(1001, 'hub shutting down');
            }
            rooms.clear();
            devices.clear();
            return new Promise((resolve) => server.close(() => resolve()));
        },
    };
}

function parseCliArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--host' && argv[i + 1]) out.host = argv[++i];
        else if (arg === '--port' && argv[i + 1]) out.port = Number(argv[++i]);
        else if (arg === '--token' && argv[i + 1]) out.token = argv[++i];
        else if (arg === '--public-url' && argv[i + 1]) out.publicUrl = argv[++i];
    }
    return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const cli = parseCliArgs(process.argv.slice(2));
    const hub = createLiveSyncHub({
        host: cli.host ?? process.env.APOLO_SYNC_HOST,
        port: cli.port ?? (process.env.APOLO_SYNC_PORT ? Number(process.env.APOLO_SYNC_PORT) : 8789),
        token: cli.token ?? process.env.APOLO_SYNC_TOKEN,
    });
    hub.start().then(({ host, port, token, url }) => {
        const publicUrl = cli.publicUrl ?? process.env.APOLO_SYNC_PUBLIC_URL ?? url;
        const pairUri = `obsidian://apolo-live-sync?hub=${encodeURIComponent(publicUrl)}&token=${encodeURIComponent(token)}`;
        console.log('======================================================');
        console.log(' Apolo Canvas · Live Sync Hub (Global Tailscale Relay)');
        console.log('======================================================');
        console.log(` Listen      : ${url}`);
        console.log(` Public URL  : ${publicUrl}`);
        console.log(` Health      : http://${host}:${port}/health`);
        console.log(` Token       : ${token}`);
        console.log(` Pair Link   : ${pairUri}`);
        console.log('======================================================');
    }).catch((err) => {
        console.error('[hub] Error al iniciar:', err);
        process.exitCode = 1;
    });

    process.on('SIGINT', () => {
        void hub.stop().then(() => process.exit(0));
    });
}
