import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { SpenBridgeClient, type WebSocketLike } from '../src/engine/SpenBridgeClient.ts';
import { CanvasController } from '../src/engine/CanvasController.ts';
import { EngineEventBus } from '../src/core/events.ts';
import { DEFAULT_WORKSPACE_TOOL_STATE, cloneWorkspaceToolState } from '../src/core/types.ts';
import { setupMockDom, type MockEnvironment } from './helpers/mockDom.ts';

class MockWebSocket implements WebSocketLike {
    readyState = 0; // CONNECTING
    onopen: ((ev: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    onclose: ((ev: unknown) => void) | null = null;
    closed = false;

    simulateOpen(): void {
        this.readyState = 1; // OPEN
        this.onopen?.({});
    }

    simulateMessage(payload: unknown): void {
        this.onmessage?.({ data: JSON.stringify(payload) });
    }

    simulateClose(): void {
        this.readyState = 3; // CLOSED
        this.onclose?.({});
    }

    close(): void {
        this.closed = true;
        this.readyState = 3;
    }
}

describe('SpenBridgeClient & CanvasController Barrel Integration', () => {
    let mockEnv: MockEnvironment;
    let cleanup: () => void;

    beforeEach(() => {
        const { env, teardown } = setupMockDom();
        mockEnv = env;
        cleanup = teardown;
    });

    afterEach(() => {
        cleanup?.();
    });

    function setupController(spenBridge: SpenBridgeClient | null) {
        const scroller = mockEnv.mockDocument.createElement('div');
        const docModel = { id: 'test-page', elements: [], blocks: {}, version: 2 } as any;
        const mockFile = { path: 'test.md', basename: 'test' } as any;
        const mockPersistence = {
            flush: async () => {},
            enqueue: () => {},
            loadDocumentForNote: async () => docModel,
        } as any;

        const toolState = cloneWorkspaceToolState(DEFAULT_WORKSPACE_TOOL_STATE);
        const eventBus = new EngineEventBus();

        const controller = new CanvasController(
            scroller as any,
            undefined,
            docModel,
            mockFile,
            'test.md',
            mockPersistence,
            {
                toolState,
                eventBus,
                spenBridge,
                spenBridgeAction: 'hold-erase',
            } as any,
        );

        const canvas = (controller as any).canvas;
        return { controller, canvas, toolState };
    }

    test('hold-erase switches to eraser on BTN_STYLUS DOWN and restores previous tool on UP', () => {
        let activeSocket: MockWebSocket | null = null;
        const bridge = new SpenBridgeClient({
            enabled: true,
            url: 'ws://127.0.0.1:8765',
            webSocketFactory: () => {
                activeSocket = new MockWebSocket();
                return activeSocket;
            },
        });

        const { controller } = setupController(bridge);
        controller.setTool('highlighter');
        assert.strictEqual((controller as any).tool, 'highlighter');

        assert.ok(activeSocket, 'WebSocket should be created');
        activeSocket!.simulateOpen();
        activeSocket!.simulateMessage({ type: 'status', ready: true, device: '/dev/input/event10' });
        assert.strictEqual(bridge.isHardwareReady, true);
        assert.strictEqual(bridge.state, 'connected');
        assert.strictEqual(bridge.device, '/dev/input/event10');

        // BTN_STYLUS DOWN -> switches to eraser
        activeSocket!.simulateMessage({ type: 'barrel', pressed: true, ts: 1000 });
        assert.strictEqual((controller as any).tool, 'eraser');

        // BTN_STYLUS UP -> restores highlighter
        activeSocket!.simulateMessage({ type: 'barrel', pressed: false, ts: 1200 });
        assert.strictEqual((controller as any).tool, 'highlighter');

        controller.destroy();
        bridge.destroy();
    });

    test('safety reset restores previous tool if bridge drops or ready flips false mid-hold', () => {
        let activeSocket: MockWebSocket | null = null;
        const bridge = new SpenBridgeClient({
            enabled: true,
            url: 'ws://127.0.0.1:8765',
            webSocketFactory: () => {
                activeSocket = new MockWebSocket();
                return activeSocket;
            },
        });

        const { controller } = setupController(bridge);
        controller.setTool('pen');

        activeSocket!.simulateOpen();
        activeSocket!.simulateMessage({ type: 'status', ready: true, device: '/dev/input/event10' });

        // Press barrel -> eraser
        activeSocket!.simulateMessage({ type: 'barrel', pressed: true, ts: 2000 });
        assert.strictEqual((controller as any).tool, 'eraser');

        // Bridge loses Shizuku mid-hold -> must immediately emit pressed=false and restore pen
        activeSocket!.simulateMessage({ type: 'status', ready: false, reason: 'waiting_for_shizuku' });
        assert.strictEqual(bridge.isHardwareReady, false);
        assert.strictEqual(bridge.isPressed, false);
        assert.strictEqual((controller as any).tool, 'pen');

        // Recover, press again, then drop socket completely
        activeSocket!.simulateMessage({ type: 'status', ready: true, device: '/dev/input/event10' });
        activeSocket!.simulateMessage({ type: 'barrel', pressed: true, ts: 3000 });
        assert.strictEqual((controller as any).tool, 'eraser');

        activeSocket!.simulateClose();
        assert.strictEqual(bridge.isHardwareReady, false);
        assert.strictEqual(bridge.isPressed, false);
        assert.strictEqual((controller as any).tool, 'pen');

        controller.destroy();
        bridge.destroy();
    });

    test('falls back to contextmenu when isHardwareReady is false and suppresses it when true', () => {
        let activeSocket: MockWebSocket | null = null;
        const bridge = new SpenBridgeClient({
            enabled: true,
            url: 'ws://127.0.0.1:8765',
            webSocketFactory: () => {
                activeSocket = new MockWebSocket();
                return activeSocket;
            },
        });

        const { controller } = setupController(bridge);
        const onContextMenu = (controller as any).onCanvasContextMenu as (ev: any) => void;

        const makePenContextEvent = () => {
            let prevented = false;
            let stopped = false;
            return {
                type: 'contextmenu',
                pointerType: 'pen',
                button: 2,
                buttons: 2,
                clientX: 100,
                clientY: 100,
                preventDefault: () => { prevented = true; },
                stopPropagation: () => { stopped = true; },
                stopImmediatePropagation: () => {},
                get prevented() { return prevented; },
                get stopped() { return stopped; },
            };
        };

        // 1. Bridge not ready -> fallback to legacy contextmenu handler
        assert.strictEqual(bridge.isHardwareReady, false);
        const fallbackEv = makePenContextEvent();
        onContextMenu(fallbackEv);
        assert.strictEqual(fallbackEv.prevented, true);
        assert.strictEqual(fallbackEv.stopped, true);
        assert.strictEqual((controller as any).penBarrelPressed, true, 'Legacy handler should latch penBarrelPressed when bridge is offline');

        // Reset penBarrelPressed
        (controller as any).penBarrelPressed = false;

        // 2. Bridge ready -> contextmenu barrel trigger is suppressed
        activeSocket!.simulateOpen();
        activeSocket!.simulateMessage({ type: 'status', ready: true, device: '/dev/input/event10' });
        assert.strictEqual(bridge.isHardwareReady, true);

        const suppressedEv = makePenContextEvent();
        onContextMenu(suppressedEv);
        assert.strictEqual(suppressedEv.prevented, true);
        assert.strictEqual(suppressedEv.stopped, true);
        assert.strictEqual((controller as any).penBarrelPressed, false, 'Legacy handler must be suppressed when bridge is ready');

        controller.destroy();
        bridge.destroy();
    });
});
