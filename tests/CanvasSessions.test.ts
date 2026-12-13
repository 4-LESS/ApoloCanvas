import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToolController } from '../src/engine/tools/ToolController.ts';
import { DrawingSession } from '../src/engine/input/DrawingSession.ts';
import { DocumentSession } from '../src/engine/document/DocumentSession.ts';
import { InputController } from '../src/engine/input/InputController.ts';

test('tool changes and snap settings survive a round trip without a DOM', () => {
    const modes: boolean[] = [];
    const options = { enabled: true, shapeRecognition: false };
    const tools = new ToolController({
        options, docSession: new DocumentSession(),
        focus: { view: null }, drawing: { hoverSnapPort: null },
        renderer: { renderDirty: false }, schedulePaint() {},
        ui: { setHighlighterMode(enabled: boolean) { modes.push(enabled); } },
    } as ConstructorParameters<typeof ToolController>[0]);
    tools.initialize(options as Parameters<typeof tools.initialize>[0]);
    tools.setTool('highlighter');
    tools.setSnapGrid(true);
    const saved = tools.getToolState();
    tools.setTool('pen');
    tools.setSnapGrid(false);
    tools.applyWorkspaceToolState(saved, false);
    assert.equal(tools.getTool(), 'highlighter');
    assert.equal(tools.snapGrid, true);
    assert.equal(modes.at(-1), true);
});

test('cancelling a drag drops samples and guides without committing a stroke', () => {
    const docSession = new DocumentSession();
    const shapes = { activeAlignmentGuides: [{ x: 30 }], handleDrag: null };
    let paints = 0;
    const drawing = new DrawingSession({
        docSession, shapes, gestureInput: new InputController(),
        schedulePaint() { paints++; },
    } as unknown as ConstructorParameters<typeof DrawingSession>[0]);
    drawing.beginHandleDrag(30, 40, { x: 30, y: 40, time: 10, pressure: 0.4 });
    drawing.points.push(30, 40, 0.4, 10);
    drawing.cancel();
    assert.equal(drawing.activeStart, null);
    assert.equal(drawing.points.size, 0);
    assert.equal(shapes.activeAlignmentGuides.length, 0);
    assert.equal(paints, 1);
    assert.equal(docSession.canUndo(), false);
    assert.equal(docSession.document.elements.length, 0);
});
