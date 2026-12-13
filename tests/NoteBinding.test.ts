import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

// Only replace the Obsidian runtime. Exercise the real coordinator, session and engine.
const hooks = registerHooks({
    resolve(name, context, next) {
        if (name !== 'obsidian') return next(name, context);
        return { shortCircuit: true, url: 'data:text/javascript,export class MarkdownView{} export class Notice{}' };
    },
});
const { LiveSyncCoordinator } = await import('../src/sync/LiveSyncCoordinator.ts');
const { FavoriteOperations } = await import('../src/plugin/FavoriteOperations.ts');
hooks.deregister();

function fixture() {
    const attachedNotes: string[] = [];
    let room = '';
    let ext: any;
    let path = 'A.md';
    let attached: any = null;
    const controller = {
        createLiveSyncBridge: () => ({
            getDocument: () => ({ elements: [], boxes: {} }),
            requestLiveRepaint() {},
            applyRemoteMutations() {},
            getFocusedBoxId: () => null,
        }),
        attachLiveSync(value: any) {
            attached = value;
            if (value) attachedNotes.push(value.notePath);
        },
    };
    const mockApi = {
        version: 1 as const,
        registerExtension: (e: any) => { ext = e; return () => {}; },
        getContext: () => ({
            deviceId: 'dev_test',
            deviceName: 'Test PC',
            state: 'connected' as const,
            isConnected: true,
            isHostingHub: true,
            isWriter: true,
            shouldSuppressVaultWrites: false,
            currentNoteId: room || null,
            currentNotePath: room,
            peers: [],
            writerDeviceId: 'dev_test',
            rttMs: 4,
            send() {},
            claimWriter() {},
        }),
        triggerRediscover: async () => {},
    };
    const coordinator = new LiveSyncCoordinator({
        controller: () => controller as any,
        mountedFilePath: () => path,
        mountedMode: () => 'source',
        app: () => ({
            workspace: {
                on() { return {}; },
                offref() {},
            },
            plugins: {
                plugins: {
                    'apolo-live-sync': { api: mockApi },
                },
            },
        }) as any,
    });
    coordinator.start();
    function bind(note: string) {
        path = note;
        return coordinator.bindActiveNoteToLiveSync({ editor: {} } as any, { path } as any);
    }
    return { coordinator, attachedNotes, bind, confirm(note: string) { room = note; ext.onRoomState(note, note, mockApi.getContext()); }, attached: () => attached };
}

test('A to B to A stays local until a matching confirmed room exists', async () => {
    const f = fixture();
    f.confirm('A.md');
    await f.bind('B.md');
    assert.equal(f.attached(), null);
    f.confirm('A.md');
    assert.equal(f.attached(), null);
    f.confirm('B.md');
    await f.bind('A.md');
    assert.equal(f.attached(), null);
    f.confirm('A.md');
    assert.deepEqual(f.attachedNotes, ['A.md', 'B.md', 'A.md']);
    f.coordinator.destroy();
});

test('destroy prevents a late room callback from attaching', async () => {
    const f = fixture();
    await f.bind('A.md');
    f.coordinator.destroy();
    f.confirm('A.md');
    assert.equal(f.attached(), null);
});

test('profile creation persists once with and without an active tool controller', async () => {
    const { cloneWorkspaceToolState, DEFAULT_WORKSPACE_TOOL_STATE } = await import('../src/core/types.ts');
    const state = cloneWorkspaceToolState(DEFAULT_WORKSPACE_TOOL_STATE);
    const before = state.strokeFavoriteProfiles.length;
    let saves = 0;
    let active = false;
    const operations = new FavoriteOperations({
        tools: () => active ? { createStrokeProfile() { saves++; } } as any : undefined,
        state: () => state,
        saveSettings: async () => { saves++; },
        debouncedSaveSettings: () => { saves++; },
    });
    await operations.createStrokeProfile('Test');
    assert.equal(state.strokeFavoriteProfiles.length, before + 1);
    assert.equal(saves, 1);
    active = true;
    await operations.createStrokeProfile('Active');
    assert.equal(saves, 2);
});

test('Canvas runs locally without Sync and returns to local saves on hot unload', async () => {
    const events = new Map<string, Function>();
    let attached: any = null;
    let released = 0;
    const owner = {
        attachLiveSync(v: any) { attached = v; },
        createLiveSyncBridge: () => ({getDocument: () => ({elements: []}), requestLiveRepaint() {}}),
    };
    const app = { workspace: {
        on(k: string, fn: Function) { events.set(k, fn); return k; },
        offref(k: string) { events.delete(k); },
    }};
    const bridge = new LiveSyncCoordinator({
        app: () => app as any, controller: () => owner as any,
        mountedMode: () => 'source', mountedFilePath: () => 'A.md',
    });
    bridge.start();
    const bind = () => bridge.bindActiveNoteToLiveSync({} as any, {path:'A.md'} as any);
    await bind();
    assert.equal(bridge.isExtensionAttached, false);
    events.get('apolo-live-sync:ready')!({version: 1, registerExtension: () => () => released++,
        getContext: () => ({currentNoteId:'a', currentNotePath:'A.md', isConnected:true,
            deviceId:'pc', shouldSuppressVaultWrites:true, send() {}})});
    await bind();
    assert.equal(attached.shouldSuppressVaultWrites, true);
    events.get('apolo-live-sync:unload')!();
    assert.equal(attached, null);
    assert.equal(released, 1);
    bridge.destroy();
    assert.equal(events.size, 0);
});
