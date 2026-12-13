import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Text } from '@codemirror/state';
import type { App, TFile } from 'obsidian';
import { createTestController, setupMockDom } from './helpers/mockDom.ts';
import { createMockVault, makeStroke } from './helpers/mockVault.ts';
import { PersistenceQueue, parseBoxSvg } from '../src/io/PersistenceQueue.ts';
import { getOrCreateStrokeSprite } from '../src/engine/PatternedStrokeRenderer.ts';

const formats = [
    ['HTML', '<div data-apolo-space="c_a" data-h="240"></div>'],
    ['single-quoted HTML', "<div data-apolo-space='c_a' data-h='240'></div>"],
    ['fenced', '```apolo-space\nid: c_a\nheight: 240\n```'],
];

for (const [format, block] of formats) {
    test('five paragraphs above the ' + format + ' diagram preserve anchors through edit, reading and cold reload', async () => {
        const { teardown } = setupMockDom();
        const path = 'Notas/Clase.md';
        const title = 'Esquema de referencia';
        let text = Text.of((title + '\n\n' + block + '\n').split('\n'));
        const { vault, files } = createMockVault({ [path]: text.toString() });
        const app = { vault } as unknown as App;
        const queue = new PersistenceQueue(app);
        const file = { path } as TFile;
        const doc = await queue.loadNoteInk(file);
        const free = { ...makeStroke('free'), anchorText: title };
        const ink = makeStroke('box', 'space:c_a');
        doc.elements = [free, ink];
        doc.boxes = { c_a: { height: 240 } };
        const { controller, internals: c, scroller, mockDocument, contentEl } =
            createTestController(undefined, { docModel: doc, notePath: path });
        try {
            c.persistence = queue;
            c.editor = {
                lineCount: () => text.lines,
                getLine: (l: number) => text.line(l + 1).text,
                cm: {
                    state: { get doc() { return text; } },
                    coordsAtPos: (pos: number) => ({ top: screenY(text.lineAt(pos).number - 1) }),
                    get scaleY() { return zoom; },
                    lineBlockAt: (pos: number) => ({ top: (text.lineAt(pos).number - 1) * 24 * zoom }),
                    lineBlockAtHeight: () => ({ top: 0, from: 0 }),
                },
            };
            const zoom = 2;
            c.zoom = zoom;
            scroller.scrollTop = 40;
            const screenY = (n: number) => (100 + n * 24) * zoom - scroller.scrollTop;
            contentEl.getBoundingClientRect = () => ({ top: screenY(0), left: 0, width: 800 * zoom });
            const box = mockDocument.createElement('div');
            box.className = 'apolo-space-block';
            box.dataset.apoloSpaceId = 'c_a';
            box.dataset.apoloHeight = '240';
            box.style.height = '240px';
            let offset = 0;
            box.getBoundingClientRect = () => ({ top: screenY(offset + 2), left: 0, width: 800 * zoom, height: 240 * zoom });
            scroller.appendChild(box);
            c.editorAdapter.blockPositionCache.clear();
            const oldFree = c.getElementDocBounds(free);
            const oldBox = c.getElementDocBounds(ink);
            const paragraphs = Array.from({length: 5}, (_, i) => 'Párrafo ' + i + '\n\n').join('');
            offset = 10;
            text = Text.of((paragraphs + text.toString()).split('\n'));
            files.set(path, text.toString());
            controller.onEditorChange();
            c.editorAdapter.getBlockTop('space:c_a', undefined, c.getEditorHost());
            await controller.flush();
            assert.equal(free.blockId, 'line:10');
            assert.equal(ink.blockId, 'space:c_a');
            assert.equal(c.getElementDocBounds(free).minY - oldFree.minY, 240);
            assert.equal(c.getElementDocBounds(ink).minY - oldBox.minY, 240);
            const cold = await new PersistenceQueue(app).loadNoteInk(file);
            assert.deepEqual(cold.elements.map(el => el.blockId), ['line:10', 'space:c_a']);
            assert.deepEqual(cold.elements[1].points, ink.points);
            const svgPath = String(files.get(path)).match(/!\[\[([^\]]+\.svg)\]\]/)?.[1];
            assert.ok(svgPath);
            const svg = String(files.get(svgPath));
            assert.match(svg, /<path\b/);
            assert.doesNotMatch(svg, /NaN|Infinity|<script\b/);
            assert.deepEqual(parseBoxSvg(svg)?.elements[0].points, ink.points);

            c.options.readonly = true;
            const heading = mockDocument.createElement('p');
            heading.dataset.apoloLineStart = heading.dataset.apoloLineEnd = '10';
            heading.setAttribute('data-apolo-line-start', '10');
            heading.setAttribute('data-apolo-line-end', '10');
            heading.textContent = title;
            heading.getBoundingClientRect = () => ({ top: screenY(10), height: 24 * zoom, left: 0, width: 800 * zoom });
            scroller.appendChild(heading);
            c.editorAdapter.blockPositionCache.clear();
            assert.equal(c.getElementDocBounds(cold.elements[0]).minY, oldFree.minY + 240);
            assert.equal(c.getElementDocBounds(cold.elements[1]).minY, oldBox.minY + 240);
        } finally {
            controller.destroy();
            await queue.close();
            teardown();
        }
    });
}

test('the bitmap size cap keeps wet and dry ink aligned at the right edge on high-DPI screens', () => {
    const { teardown } = setupMockDom();
    const { controller, internals: c, scroller, canvas } = createTestController();
    try {
        Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
        scroller.clientWidth = 2800;
        scroller.clientHeight = 1200;
        scroller.scrollLeft = 200;
        scroller.scrollTop = 30;
        c.zoom = 2;
        c.camera.lastAppliedZoom = 2;
        c.resize();
        const calls: number[][] = [];
        c.context.setTransform = (...args: number[]) => { if (args[0] !== 1) calls.push(args); };
        c.renderer.renderDirty = true;
        c.renderer.paint(c.getRendererHost());
        assert.equal(canvas.width, 4096);
        assert.equal(calls.length, 3);
        for (const [mx, , , my, tx, ty] of calls) {
            const maxX = (scroller.scrollLeft + scroller.clientWidth) / c.zoom;
            const maxY = (scroller.scrollTop + scroller.clientHeight) / c.zoom;
            assert.ok(Math.abs(maxX * mx + tx - canvas.width) < 0.01);
            assert.ok(Math.abs(maxY * my + ty - canvas.height) < 0.01);
        }
    } finally { controller.destroy(); teardown(); }
});

test('fit-width Focus can project more than 4x and large strokes fall back to vectors', () => {
    const { teardown } = setupMockDom();
    try {
        const cache = new Map();
        const el = makeStroke('zoom');
        const geom = { originX: 0, originY: 0, scaleWidth: 200 };
        const sprite = getOrCreateStrokeSprite(el, cache, geom, 6.5, 2)!;
        assert.ok(sprite.width >= 2 * 6.5 * (0.3 * geom.scaleWidth + 28));
        assert.equal(getOrCreateStrokeSprite(el, cache, { ...geom, scaleWidth: 1800 }, 6.5, 2), null);
        assert.ok(!el.cacheCanvas, 'the renderer must not attach a live DOM reference to saved strokes');
    } finally { teardown(); }
});

test('a free stroke picks the same line during zoom, after measurement and after scrolling', () => {
    const { teardown } = setupMockDom();
    const { controller, internals: c, scroller, contentEl } = createTestController();
    try {
        const doc = Text.of(Array.from({ length: 40 }, (_, i) => i === 11 ? '' : 'Line ' + (i + 1)));
        const lineHeight = 24;
        const base = 100;
        const padding = 4;
        const y = (n: number) => base + padding + n * lineHeight;
        scroller.scrollTop = 180;
        contentEl.getBoundingClientRect = () => ({ top: base * c.zoom - scroller.scrollTop });
        for (const [zoom, scaleY] of [[1, 1], [2, 1], [2, 2], [2.5, 2.5], [4, 4], [1, 4], [1, 1]]) {
            c.zoom = zoom;
            const lineBlockAt = (pos: number) => {
                const line = doc.lineAt(pos);
                return { from: line.from, top: (line.number - 1) * lineHeight * scaleY, bottom: line.number * lineHeight * scaleY };
            };
            c.editor = {
                getLine: (line: number) => doc.line(line + 1).text,
                lineCount: () => doc.lines,
                cm: {
                    state: { doc }, scaleY, documentPadding: { top: padding * scaleY }, lineBlockAt,
                    lineBlockAtHeight: (h: number) => lineBlockAt(doc.line(Math.floor(h / (lineHeight * scaleY)) + 1).from),
                    coordsAtPos: () => null,
                },
            };
            c.editorAdapter.blockPositionCache.clear();
            for (const i of [10, 11]) {
                const anchor = c.anchorAt(80, y(i) + 2);
                assert.equal(anchor.blockId, 'line:10', 'zoom ' + zoom + ', measured ' + scaleY);
                assert.equal(anchor.y, y(10));
            }
            c.editorAdapter.blockPositionCache.clear();
            assert.equal(c.editorAdapter.getBlockTop('line:10', undefined, c.getEditorHost()), y(10));
        }
    } finally { controller.destroy(); teardown(); }
});

test('replacing a note from disk clears undo and selection from the previous revision', () => {
    const { teardown } = setupMockDom();
    const { controller, internals: c, docModel } = createTestController();
    try {
        const local = makeStroke('local');
        docModel.elements.push(local);
        c.docSession.recordHistory(c.getDocHost());
        c.docSession.selection = [local];
        c.editorAdapter.blockPositionCache.set('line:0', 300);
        assert.ok(controller.docSession.canUndo());
        controller.reloadDocument({ ...docModel, elements: [makeStroke('remote')] });
        assert.equal(controller.docSession.canUndo(), false);
        assert.equal(controller.docSession.canRedo(), false);
        assert.deepEqual(c.docSession.selection, []);
        assert.notEqual(c.editorAdapter.blockPositionCache.get('line:0'), 300);
        controller.undo();
        assert.equal(controller.getDocument().elements[0].id, 'remote');
    } finally { controller.destroy(); teardown(); }
});

test('switching before the reanchor timer fires uses the text of the edited note', async () => {
    const { teardown } = setupMockDom();
    const { controller, internals: c, docModel } = createTestController();
    try {
        const title = 'Esquema de referencia';
        docModel.elements = [{ ...makeStroke('free'), anchorText: title }];
        let text = Text.of(['Párrafo A', '', title]);
        c.editor = {
            cm: { state: { get doc() { return text; } }, coordsAtPos: () => ({ top: 24 }) },
            lineCount: () => text.lines,
            getLine: (i: number) => text.line(i + 1).text,
        };
        let saved = '';
        c.persistence.enqueue = (doc: typeof docModel) => { saved = doc.elements[0].blockId; };
        controller.onEditorChange();
        text = Text.of(['Nota B', '', 'Texto de B', '', title]);
        await controller.flush();
        assert.equal(saved, 'line:2');
    } finally { controller.destroy(); teardown(); }
});
