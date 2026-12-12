import { createHash } from 'node:crypto';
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

test('the shipped bundle and styles match the manifest build', () => {
    const { build, milestone } = metadata('manifest.json');
    assert.match(milestone, /^\d+\.\d+\.\d+$/);
    assert.match(build, /^[a-f0-9]{12}$/);
    const source = (name: string) => readFileSync(new URL('../' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
    const code = source('main.js');
    assert.ok(code.includes(build));
    const hash = createHash('sha256').update(code.replaceAll(build, '__APOLO_DIGEST__')).update(source('styles.css'));
    assert.equal(hash.digest('hex').slice(0, 12), build);
});
