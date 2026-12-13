#!/usr/bin/env node
/**
 * Apolo Canvas · Live Sync Hub (Tailscale WebSocket Relay)
 *
 * Standalone zero-dependency Node 24 server for simultaneous multi-device editing.
 * Listens on the local Tailscale IPv4 address (100.64.0.0/10) by default, or 127.0.0.1
 * if no Tailscale interface is detected.
 *
 * Usage:
 *   node scripts/live-sync-hub.mjs [--host 100.64.209.127] [--port 8787] [--token <secret>]
 *
 * For HTTPS/WSS (recommended on Android 17 WebView):
 *   node scripts/live-sync-hub.mjs --host 127.0.0.1 --port 8787 --token <secret>
 *   tailscale serve --bg 8787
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
            // Tailscale uses CGNAT 100.64.0.0/10 (100.64.0.0 – 100.127.255.255)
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
                // RFC 6455: client frames MUST be masked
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
                // Ping -> Pong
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
    const port = options.port ?? 8787;
    const token = options.token ?? crypto.randomBytes(12).toString('hex');
    const quiet = Boolean(options.quiet);

    /** @type {Map<string, Map<string, { deviceId: string, deviceName: string, noteId: string, joinedAt: number, send: (s: string) => void, close: (c?: number, r?: string) => void }>>} */
    const rooms = new Map();
    const allConnections = new Set();

    const getPeersList = (room) =>
        Array.from(room.values()).map(c => ({
            deviceId: c.deviceId,
            deviceName: c.deviceName,
            joinedAt: c.joinedAt,
        }));

    const broadcastRoom = (room, payload, excludeDeviceId = null) => {
        for (const member of room.values()) {
            if (excludeDeviceId && member.deviceId === excludeDeviceId) continue;
            member.send(payload);
        }
    };

    const server = http.createServer((req, res) => {
        if (req.url === '/health') {
            let clients = 0;
            for (const room of rooms.values()) clients += room.size;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, protocolVersion: PROTOCOL_VERSION, rooms: rooms.size, clients }));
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
            const room = rooms.get(authedClient.noteId);
            if (room && room.get(authedClient.deviceId) === authedClient) {
                room.delete(authedClient.deviceId);
                const peers = getPeersList(room);
                broadcastRoom(room, JSON.stringify({
                    v: PROTOCOL_VERSION,
                    type: 'peer:leave',
                    noteId: authedClient.noteId,
                    peer: {
                        deviceId: authedClient.deviceId,
                        deviceName: authedClient.deviceName,
                        joinedAt: authedClient.joinedAt,
                    },
                    peers,
                }));
                if (room.size === 0) rooms.delete(authedClient.noteId);
                if (!quiet) {
                    console.log(`[hub] - ${authedClient.deviceName} (${authedClient.deviceId}) left ${authedClient.noteId} (${room.size} online)`);
                }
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
                    || typeof msg.noteId !== 'string' || !msg.noteId
                ) {
                    ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type: 'auth:err', reason: 'missing identity' }));
                    ws.close(4002, 'missing identity');
                    return;
                }
                if (authTimer) {
                    clearTimeout(authTimer);
                    authTimer = null;
                }

                let room = rooms.get(msg.noteId);
                if (!room) {
                    room = new Map();
                    rooms.set(msg.noteId, room);
                }

                const existing = room.get(msg.deviceId);
                if (existing) {
                    existing.close(4009, 'replaced by newer connection');
                    room.delete(msg.deviceId);
                }

                authedClient = {
                    deviceId: msg.deviceId,
                    deviceName: msg.deviceName,
                    noteId: msg.noteId,
                    joinedAt: Date.now(),
                    send: ws.send,
                    close: ws.close,
                };
                room.set(authedClient.deviceId, authedClient);

                const peers = getPeersList(room);
                ws.send(JSON.stringify({
                    v: PROTOCOL_VERSION,
                    type: 'auth:ok',
                    sessionId: crypto.randomUUID(),
                    noteId: authedClient.noteId,
                    peers,
                    serverTime: Date.now(),
                }));
                broadcastRoom(room, JSON.stringify({
                    v: PROTOCOL_VERSION,
                    type: 'peer:join',
                    noteId: authedClient.noteId,
                    peer: {
                        deviceId: authedClient.deviceId,
                        deviceName: authedClient.deviceName,
                        joinedAt: authedClient.joinedAt,
                    },
                    peers,
                }), authedClient.deviceId);

                if (!quiet) {
                    console.log(`[hub] + ${authedClient.deviceName} (${authedClient.deviceId}) joined ${authedClient.noteId} (${room.size} online)`);
                }
                return;
            }

            // Authenticated relay messages
            if (msg.type === 'stroke:live' || msg.type === 'op:batch' || msg.type === 'sync:hello') {
                if (msg.noteId !== authedClient.noteId || msg.deviceId !== authedClient.deviceId) {
                    return;
                }
                const room = rooms.get(authedClient.noteId);
                if (!room) return;
                if (typeof msg.targetDeviceId === 'string' && msg.targetDeviceId) {
                    const target = room.get(msg.targetDeviceId);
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
    }
    return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const cli = parseCliArgs(process.argv.slice(2));
    const hub = createLiveSyncHub({
        host: cli.host ?? process.env.APOLO_SYNC_HOST,
        port: cli.port ?? (process.env.APOLO_SYNC_PORT ? Number(process.env.APOLO_SYNC_PORT) : 8787),
        token: cli.token ?? process.env.APOLO_SYNC_TOKEN,
    });
    hub.start().then(({ host, port, token, url }) => {
        console.log('======================================================');
        console.log(' Apolo Canvas · Live Sync Hub (Tailscale WebSocket)');
        console.log('======================================================');
        console.log(` URL directa : ${url}`);
        console.log(` Health      : http://${host}:${port}/health`);
        console.log(` Token       : ${token}`);
        console.log('------------------------------------------------------');
        console.log(' Si Android bloquea ws:// (cleartext), ejecuta en otra terminal:');
        console.log(`   tailscale serve --bg ${port}`);
        console.log(' y usa wss://<tu-equipo>.<tu-tailnet>.ts.net en Obsidian.');
        console.log('======================================================');
    }).catch((err) => {
        console.error('[hub] Error al iniciar:', err);
        process.exitCode = 1;
    });

    process.on('SIGINT', () => {
        void hub.stop().then(() => process.exit(0));
    });
}
