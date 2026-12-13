import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FocusSession } from '../src/engine/focus/FocusSession.ts';

describe('FocusSession (Phase 3.2)', () => {
    it('reuses frozen background only when revision, geometry, scroll, zoom, and theme match', () => {
        const session = new FocusSession();
        let removed = false;
        session.noteInkPreview = { remove: () => { removed = true; } } as unknown as HTMLElement;
        const base = {
            updatedAt: 1000,
            zoom: 1.5,
            scrollTop: 200,
            scrollLeft: 0,
            width: 1200,
            height: 800,
            dark: true,
        };
        session.backgroundState = { ...base };
        assert.equal(session.canReuseBackground({ ...base }), true);
        assert.equal(session.canReuseBackground({ ...base, updatedAt: 1001 }), false);
        assert.equal(session.canReuseBackground({ ...base, zoom: 2.0 }), false);
        assert.equal(session.canReuseBackground({ ...base, dark: false }), false);

        session.destroy();
        assert.equal(removed, true);
        assert.equal(session.noteInkPreview, null);
        assert.equal(session.isActive, false);
    });
});
