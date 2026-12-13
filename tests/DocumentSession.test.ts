import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { PageDocument, StrokeElement } from '../src/core/types.ts';
import { DocumentSession } from '../src/engine/document/DocumentSession.ts';

function makeDoc(): PageDocument {
    const s1: StrokeElement = {
        id: 's1', type: 'stroke', timestamp: 1, zIndex: 1, blockId: 'global',
        points: [0, 0, 0.5, 0], style: { color: '#000', width: 2, opacity: 1, pattern: 'solid' },
        bounds: { minX: 0, maxX: 1, minY: 0, maxY: 1 },
    };
    const s2: StrokeElement = {
        ...s1, id: 's2', blockId: 'space:box1',
    };
    return {
        schemaVersion: 1, version: 1, id: 'n1', notePath: 'n1.md',
        elements: [s1, s2], createdAt: 1, updatedAt: 1,
    };
}

describe('DocumentSession (Phase 3.5)', () => {
    it('filters surface elements by focusedBoxId without mutating the full document', () => {
        const doc = makeDoc();
        const session = new DocumentSession(doc);
        assert.equal(session.getSurfaceElements(null).length, 2);
        assert.deepEqual(session.getSurfaceElements('box1').map(e => e.id), ['s2']);
        assert.equal(session.document.elements.length, 2);

        session.replaceDocument({ ...doc, elements: [] });
        assert.equal(session.document.elements.length, 0);
        assert.equal(session.selection.length, 0);
    });
});
