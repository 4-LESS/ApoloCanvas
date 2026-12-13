import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NoteBinding } from '../src/sync/NoteBinding.ts';

async function resolve(pending: NoteBinding, lookup: () => Promise<string>) {
    const request = pending.begin();
    const id = await lookup();
    return pending.isCurrent(request) ? id : undefined;
}

test('late A and B lookups cannot replace a reopened A', async () => {
    const pending = new NoteBinding();
    const a = Promise.withResolvers<string>();
    const b = Promise.withResolvers<string>();
    const first = resolve(pending, () => a.promise);
    const second = resolve(pending, () => b.promise);
    assert.equal(await resolve(pending, async () => 'A'), 'A');
    a.resolve('A');
    b.resolve('B');
    assert.deepEqual(await Promise.all([first, second]), [undefined, undefined]);
});

test('unload invalidates an outstanding room and a failed lookup permits retry', async () => {
    const pending = new NoteBinding();
    const lookup = resolve(pending, async () => 'room');
    pending.cancel();
    assert.equal(await lookup, undefined);
    await assert.rejects(resolve(pending, async () => { throw Error('offline'); }), /offline/);
    assert.equal(await resolve(pending, async () => 'retry'), 'retry');
});
