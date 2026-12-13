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
    const joined: string[] = [];
    const reads: ReturnType<typeof Promise.withResolvers<boolean>>[] = [];
    let path = 'A.md';
    let attached: unknown;
    const controller = {
        createLiveSyncBridge: () => ({
            getDocument: () => ({ elements: [], boxes: {} }),
            requestLiveRepaint() {},
        }),
        attachLiveSync(value: unknown) { attached = value; },
    };
    const coordinator = new LiveSyncCoordinator({
        controller: () => controller as any,
        mountedFilePath: () => path,
        mountedMode: () => 'source',
        addStatusBarItem: () => ({ addClass() {}, setText() {} }) as any,
        app: () => ({ vault: { adapter: { exists() {
            const read = Promise.withResolvers<boolean>();
            reads.push(read);
            return read.promise;
        } } } }) as any,
    });
    coordinator.liveSyncClient = {
        connectionState: 'connected', setCallbacks() {}, leaveRoom() {}, disconnect() {},
        joinRoom(_id: string, note: string) { joined.push(note); },
    } as any;
    function bind(note: string) {
        path = note;
        return coordinator.bindActiveNoteToLiveSync({ editor: {} } as any, { path } as any);
    }
    return { coordinator, joined, reads, bind, attached: () => attached };
}

test('late A and B lookups cannot replace a reopened A', async () => {
    const f = fixture();
    const requests = [f.bind('A.md'), f.bind('B.md'), f.bind('A.md')];
    f.reads[2].resolve(false);
    await requests[2];
    f.reads[0].resolve(false);
    f.reads[1].resolve(false);
    await Promise.all(requests);
    assert.deepEqual(f.joined, ['A.md']);
    assert.ok(f.attached());
    f.coordinator.disconnectGlobalLiveSync(true);
    assert.equal(f.attached(), null);
});

test('disconnect during room lookup prevents a late join', async () => {
    const f = fixture();
    const pending = f.bind('A.md');
    f.coordinator.disconnectGlobalLiveSync(true);
    f.reads[0].resolve(false);
    await pending;
    assert.deepEqual(f.joined, []);
});

test('a failed room join detaches the document and permits retry', async t => {
    const f = fixture();
    const client = f.coordinator.liveSyncClient!;
    const join = client.joinRoom;
    const log = t.mock.method(console, 'error', () => {});
    client.joinRoom = () => { throw Error('offline'); };
    const first = f.bind('A.md');
    f.reads[0].resolve(false);
    await first;
    assert.equal(log.mock.callCount(), 1);
    assert.equal(f.attached(), null);
    client.joinRoom = join;
    const retry = f.bind('A.md');
    f.reads[1].resolve(false);
    await retry;
    assert.deepEqual(f.joined, ['A.md']);
    f.coordinator.disconnectGlobalLiveSync(true);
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
