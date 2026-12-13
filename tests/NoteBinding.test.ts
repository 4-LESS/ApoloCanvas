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
    const reads: ReturnType<typeof Promise.withResolvers<boolean>>[] = [];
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
        registerExtension: () => () => {},
        getContext: () => ({
            deviceId: 'dev_test',
            deviceName: 'Test PC',
            state: 'connected' as const,
            isConnected: true,
            isHostingHub: true,
            isWriter: true,
            shouldSuppressVaultWrites: false,
            currentNoteId: null,
            currentNotePath: '',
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
            vault: {
                adapter: {
                    exists() {
                        const read = Promise.withResolvers<boolean>();
                        reads.push(read);
                        return read.promise;
                    },
                },
            },
        }) as any,
    });
    coordinator.start();
    function bind(note: string) {
        path = note;
        return coordinator.bindActiveNoteToLiveSync({ editor: {} } as any, { path } as any);
    }
    return { coordinator, attachedNotes, reads, bind, attached: () => attached };
}

test('late A and B lookups cannot replace a reopened A', async () => {
    const f = fixture();
    const requests = [f.bind('A.md'), f.bind('B.md'), f.bind('A.md')];
    f.reads[2].resolve(false);
    await requests[2];
    f.reads[0].resolve(false);
    f.reads[1].resolve(false);
    await Promise.all(requests);
    assert.deepEqual(f.attachedNotes, ['A.md']);
    assert.ok(f.attached());
    f.coordinator.destroy();
    assert.equal(f.attached(), null);
});

test('destroy during room lookup prevents a late attach', async () => {
    const f = fixture();
    const pending = f.bind('A.md');
    f.coordinator.destroy();
    f.reads[0].resolve(false);
    await pending;
    assert.deepEqual(f.attachedNotes, []);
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
