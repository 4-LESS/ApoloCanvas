import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

describe('Modular styles.css build (Phase 3.7)', () => {
    it('assembles src/styles/*.css deterministically into styles.css in cascade order', () => {
        const files = readdirSync('src/styles').filter(f => f.endsWith('.css')).sort();
        assert.ok(files.length >= 8);
        const assembled = files
            .map(f => readFileSync(`src/styles/${f}`, 'utf8').replaceAll('\r\n', '\n'))
            .join('');
        const shipped = readFileSync('styles.css', 'utf8').replaceAll('\r\n', '\n');
        assert.equal(assembled, shipped);
        const h1 = createHash('sha256').update(assembled).digest('hex');
        const h2 = createHash('sha256').update(shipped).digest('hex');
        assert.equal(h1, h2);
    });
});
