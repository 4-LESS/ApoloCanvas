import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import esbuild from 'esbuild';

describe('Modular styles.css build (Phase 3.7)', () => {
    it('assembles src/styles/*.css deterministically and validates every module individually with esbuild', () => {
        const files = readdirSync('src/styles').filter(f => f.endsWith('.css')).sort();
        assert.ok(files.length >= 8);

        let assembled = '';
        for (const f of files) {
            const content = readFileSync(`src/styles/${f}`, 'utf8').replaceAll('\r\n', '\n');
            const open = (content.match(/\{/g) || []).length;
            const close = (content.match(/\}/g) || []).length;
            assert.equal(open, close, `Unbalanced braces in src/styles/${f}: ${open} vs ${close}`);
            const parsed = esbuild.transformSync(content, { loader: 'css', sourcefile: f });
            assert.equal(parsed.warnings.length, 0, `CSS warnings in src/styles/${f}`);
            assembled += content;
        }

        const shipped = readFileSync('styles.css', 'utf8').replaceAll('\r\n', '\n');
        assert.equal(assembled, shipped);
        const fullParsed = esbuild.transformSync(shipped, { loader: 'css', sourcefile: 'styles.css' });
        assert.equal(fullParsed.warnings.length, 0);

        const h1 = createHash('sha256').update(assembled).digest('hex');
        const h2 = createHash('sha256').update(shipped).digest('hex');
        assert.equal(h1, h2);
    });
});
