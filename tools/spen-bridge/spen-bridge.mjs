#!/usr/bin/env node
/**
 * Apolo Canvas — Self-Healing Headless S-Pen Barrel Bridge
 *
 * Zero-dependency RFC 6455 WebSocket server on 127.0.0.1:8765.
 * Dynamically discovers the Wacom S-Pen /dev/input/eventX device advertising
 * BTN_STYLUS via Shizuku (~/rish) or root (su), and broadcasts BTN_STYLUS
 * DOWN/UP transitions without EV_ABS/EV_SYN coordinate spam.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';

const HOST = '127.0.0.1';
const PORT = Number(process.env.SPEN_BRIDGE_PORT || 8765);
const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const HOME_DIR = process.env.HOME || '/data/data/com.termux/files/home';
const RISH_PATH = process.env.SPEN_RISH_PATH || path.join(HOME_DIR, 'rish');

const RETRY_FAST_MS = 3000;
const RETRY_SLOW_MS = 5000;
const SLOW_RETRY_THRESHOLD = 3;

/** @type {Set<import('node:net').Socket>} */
const clients = new Set();

let currentStatus = {
    type: 'status',
    ready: false,
    reason: 'waiting_for_shizuku',
};
let lastPressed = false;
let consecutiveFailures = 0;
let activeReader = null;
let stopped = false;

/**
 * Encode a UTF-8 string as an RFC 6455 WebSocket text frame.
 * @param {string} text
 * @returns {Buffer}
 */
function encodeTextFrame(text) {
    const payload = Buffer.from(text, 'utf8');
    const len = payload.length;
    if (len < 126) {
        const frame = Buffer.allocUnsafe(2 + len);
        frame[0] = 0x81;
        frame[1] = len;
        payload.copy(frame, 2);
        return frame;
    }
    if (len < 65536) {
        const frame = Buffer.allocUnsafe(4 + len);
        frame[0] = 0x81;
        frame[1] = 126;
        frame.writeUInt16BE(len, 2);
        payload.copy(frame, 4);
        return frame;
    }
    const frame = Buffer.allocUnsafe(10 + len);
    frame[0] = 0x81;
    frame[1] = 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
    payload.copy(frame, 10);
    return frame;
}

/**
 * Encode a control frame (pong or close).
 * @param {number} opcode
 * @param {Buffer} payload
 * @returns {Buffer}
 */
function encodeControlFrame(opcode, payload = Buffer.alloc(0)) {
    const len = Math.min(payload.length, 125);
    const frame = Buffer.allocUnsafe(2 + len);
    frame[0] = 0x80 | (opcode & 0x0f);
    frame[1] = len;
    if (len > 0) {
        payload.copy(frame, 2, 0, len);
    }
    return frame;
}

/**
 * Broadcast a JSON-serializable message to all connected WebSocket clients.
 * @param {object} msg
 */
function broadcast(msg) {
    const frame = encodeTextFrame(JSON.stringify(msg));
    for (const socket of clients) {
        if (socket.destroyed || !socket.writable) {
            clients.delete(socket);
            continue;
        }
        try {
            socket.write(frame);
        } catch {
            clients.delete(socket);
            socket.destroy();
        }
    }
}

/**
 * Update status and broadcast if changed.
 * @param {object} nextStatus
 */
function setStatus(nextStatus) {
    const changed =
        currentStatus.ready !== nextStatus.ready ||
        currentStatus.device !== nextStatus.device ||
        currentStatus.reason !== nextStatus.reason;
    currentStatus = nextStatus;
    if (changed) {
        broadcast(currentStatus);
    }
}

/**
 * Handle minimal incoming WebSocket frames (ping/close) so clients stay healthy.
 * @param {import('node:net').Socket} socket
 */
function attachFrameReader(socket) {
    let buffer = Buffer.alloc(0);

    socket.on('data', (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 2) {
            const firstByte = buffer[0];
            const secondByte = buffer[1];
            const opcode = firstByte & 0x0f;
            const masked = (secondByte & 0x80) !== 0;
            let payloadLen = secondByte & 0x7f;
            let offset = 2;

            if (payloadLen === 126) {
                if (buffer.length < 4) return;
                payloadLen = buffer.readUInt16BE(2);
                offset = 4;
            } else if (payloadLen === 127) {
                if (buffer.length < 10) return;
                payloadLen = Number(buffer.readBigUInt64BE(2));
                offset = 10;
            }

            const maskLen = masked ? 4 : 0;
            if (buffer.length < offset + maskLen + payloadLen) return;

            let payload = buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
            if (masked) {
                const mask = buffer.subarray(offset, offset + 4);
                const unmasked = Buffer.allocUnsafe(payloadLen);
                for (let i = 0; i < payloadLen; i++) {
                    unmasked[i] = payload[i] ^ mask[i % 4];
                }
                payload = unmasked;
            }

            buffer = buffer.subarray(offset + maskLen + payloadLen);

            if (opcode === 0x8) {
                // Close
                try {
                    socket.write(encodeControlFrame(0x8));
                } catch {
                    // ignore
                }
                socket.end();
                clients.delete(socket);
                return;
            }
            if (opcode === 0x9) {
                // Ping -> Pong
                try {
                    socket.write(encodeControlFrame(0xA, payload));
                } catch {
                    clients.delete(socket);
                    socket.destroy();
                    return;
                }
            }
        }
    });
}

const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, status: currentStatus }));
});

server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (typeof key !== 'string' || !key) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
    }

    const accept = crypto
        .createHash('sha1')
        .update(key + WS_MAGIC)
        .digest('base64');

    socket.write(
        [
            'HTTP/1.1 101 Switching Protocols',
            'Upgrade: websocket',
            'Connection: Upgrade',
            `Sec-WebSocket-Accept: ${accept}`,
            '\r\n',
        ].join('\r\n'),
    );

    socket.setNoDelay(true);
    clients.add(socket);
    attachFrameReader(socket);

    // Emit current status immediately on connect
    try {
        socket.write(encodeTextFrame(JSON.stringify(currentStatus)));
        if (lastPressed) {
            socket.write(encodeTextFrame(JSON.stringify({ type: 'barrel', pressed: true, ts: Date.now() })));
        }
    } catch {
        clients.delete(socket);
        socket.destroy();
    }

    const cleanup = () => clients.delete(socket);
    socket.on('close', cleanup);
    socket.on('error', cleanup);
});

/**
 * Determine available privilege runner: `su -c` or `~/rish -c`.
 * @returns {{ cmd: string, makeArgs: (shellCmd: string) => string[] } | null}
 */
function resolvePrivilegeRunner() {
    for (const suPath of ['/system/bin/su', '/system/xbin/su', '/sbin/su']) {
        if (fs.existsSync(suPath)) {
            return { cmd: suPath, makeArgs: (c) => ['-c', c] };
        }
    }
    if (fs.existsSync(RISH_PATH)) {
        return { cmd: RISH_PATH, makeArgs: (c) => ['-c', c] };
    }
    return null;
}

/**
 * Parse `getevent -pl` output to find the `/dev/input/eventX` node advertising BTN_STYLUS.
 * @param {string} output
 * @returns {string | null}
 */
function findStylusDevice(output) {
    let currentDevice = null;
    for (const rawLine of output.split(/\r?\n/)) {
        const devMatch = rawLine.match(/add device \d+:\s+(\/dev\/input\/event\d+)/);
        if (devMatch) {
            currentDevice = devMatch[1];
            continue;
        }
        if (currentDevice && (rawLine.includes('BTN_STYLUS') || /\b014b\b/i.test(rawLine))) {
            return currentDevice;
        }
    }
    return null;
}

/**
 * Discover S-Pen input device using the privilege runner.
 * @param {{ cmd: string, makeArgs: (shellCmd: string) => string[] }} runner
 * @returns {Promise<string | null>}
 */
function discoverStylusDevice(runner) {
    return new Promise((resolve) => {
        execFile(
            runner.cmd,
            runner.makeArgs('getevent -pl'),
            { timeout: 5000, maxBuffer: 1024 * 1024 },
            (err, stdout) => {
                if (err || !stdout) {
                    resolve(null);
                    return;
                }
                resolve(findStylusDevice(stdout));
            },
        );
    });
}

/**
 * Emit barrel transition if state changed.
 * @param {boolean} pressed
 */
function emitBarrel(pressed) {
    if (pressed === lastPressed) return;
    lastPressed = pressed;
    broadcast({ type: 'barrel', pressed, ts: Date.now() });
}

/**
 * Parse a single `getevent -lt` line for BTN_STYLUS DOWN/UP.
 * Ignores EV_ABS / EV_SYN coordinate spam.
 * @param {string} line
 */
function handleGeteventLine(line) {
    if (!line.includes('BTN_STYLUS') && !line.includes('014b')) return;
    if (/\bDOWN\b/.test(line) || /\b00000001\b/.test(line)) {
        emitBarrel(true);
    } else if (/\bUP\b/.test(line) || /\b00000000\b/.test(line)) {
        emitBarrel(false);
    }
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readerLoop() {
    while (!stopped) {
        const runner = resolvePrivilegeRunner();
        if (!runner) {
            consecutiveFailures++;
            setStatus({ type: 'status', ready: false, reason: 'waiting_for_shizuku' });
            await sleep(consecutiveFailures >= SLOW_RETRY_THRESHOLD ? RETRY_SLOW_MS : RETRY_FAST_MS);
            continue;
        }

        const devicePath = await discoverStylusDevice(runner);
        if (!devicePath) {
            consecutiveFailures++;
            setStatus({ type: 'status', ready: false, reason: 'waiting_for_shizuku' });
            await sleep(consecutiveFailures >= SLOW_RETRY_THRESHOLD ? RETRY_SLOW_MS : RETRY_FAST_MS);
            continue;
        }

        // Attach getevent -lt <devicePath>
        await new Promise((resolve) => {
            const child = spawn(runner.cmd, runner.makeArgs(`getevent -lt ${devicePath}`), {
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            activeReader = child;
            let remainder = '';
            let markedReady = false;

            const readyTimer = setTimeout(() => {
                if (!stopped && activeReader === child) {
                    markedReady = true;
                    consecutiveFailures = 0;
                    setStatus({ type: 'status', ready: true, device: devicePath });
                }
            }, 250);

            child.stdout.on('data', (chunk) => {
                if (!markedReady) {
                    markedReady = true;
                    consecutiveFailures = 0;
                    setStatus({ type: 'status', ready: true, device: devicePath });
                }
                const text = remainder + chunk.toString('utf8');
                const lines = text.split(/\r?\n/);
                remainder = lines.pop() || '';
                for (const line of lines) {
                    handleGeteventLine(line);
                }
            });

            child.on('error', () => {
                clearTimeout(readyTimer);
            });

            child.on('exit', () => {
                clearTimeout(readyTimer);
                activeReader = null;
                if (lastPressed) {
                    emitBarrel(false);
                }
                if (!markedReady) {
                    consecutiveFailures++;
                }
                setStatus({ type: 'status', ready: false, reason: 'waiting_for_shizuku' });
                resolve();
            });
        });

        if (!stopped) {
            await sleep(consecutiveFailures >= SLOW_RETRY_THRESHOLD ? RETRY_SLOW_MS : RETRY_FAST_MS);
        }
    }
}

function shutdown() {
    stopped = true;
    if (lastPressed) {
        emitBarrel(false);
    }
    if (activeReader) {
        try {
            activeReader.kill('SIGTERM');
        } catch {
            // ignore
        }
    }
    for (const socket of clients) {
        try {
            socket.end();
        } catch {
            // ignore
        }
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, HOST, () => {
    console.log(`[spen-bridge] listening on ws://${HOST}:${PORT}`);
    void readerLoop();
});
