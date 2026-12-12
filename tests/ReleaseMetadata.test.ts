import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function metadata(file: string) {
    return JSON.parse(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
}

test('Obsidian and npm agree on plugin identity and version', () => {
    const manifest = metadata('manifest.json');
    const lock = metadata('package-lock.json');
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
    for (const pkg of [metadata('package.json'), lock, lock.packages['']]) {
        assert.equal(pkg.name, manifest.id);
        assert.equal(pkg.version, manifest.version);
    }
});
