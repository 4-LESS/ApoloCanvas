import type { Vault } from 'obsidian';
import type { BoxMetadata, StrokeElement } from '../core/types.ts';
import { formatCanvasDivTag } from '../editor/CanvasInsertion.ts';
import { generateNoteId } from '../io/ApnotePaths.ts';
import type { PersistenceQueue } from '../io/PersistenceQueue.ts';

export const SCENES = [
    { name: '01 Caja corta', pages: 1, perPage: 24, height: 320 },
    { name: '02 Clase mixta', pages: 3, perPage: 120, height: 780 },
    { name: '03 Estrés', pages: 10, perPage: 800, height: 1200 },
] as const;

// Fixed geometry, independent of device size, clock and vault contents.
function stroke(blockId: string, index: number, row: number, column: number, columns: number): StrokeElement {
    const points: number[] = [];
    let minY = Infinity, maxY = -Infinity;
    const start = .045 + column * .9 / columns;
    for (let i = 0; i < 9; i++) {
        const x = start + i * .09 / columns;
        const y = .026 + row * .029 + .008 * Math.sin(i * .85 + index * 1.9);
        points.push(x, y, .4 + i * .04, i * 5);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
    }
    return {
        id: blockId + '-' + index, timestamp: index + 1, zIndex: index, type: 'stroke', blockId, points,
        bounds: { minX: start, minY, maxX: points[points.length - 4], maxY },
        style: { profile: 'fountain', pattern: 'solid', width: 2, opacity: 1,
            color: ['#397cf6', '#e45852', '#139f85'][row % 3] },
    };
}

export function buildScene(scene: typeof SCENES[number], seed: string) {
    const lines = ['# ' + scene.name, ''];
    const elements: StrokeElement[] = [];
    const boxes: Record<string, BoxMetadata> = {};
    const columns = scene.perPage === 800 ? 32 : 12;
    const mixed = scene.name === SCENES[1].name;
    for (let page = 1; page <= scene.pages; page++) {
        const id = 'c_' + seed + '_' + page;
        lines.push('## Página ' + page, '');
        if (mixed) {
            const title = 'Ejercicio ' + page + ' · Escribe una explicación y completa el esquema.';
            const line = lines.length;
            lines.push(title, '', 'Seguimiento de la clase. Añade aquí tus observaciones.', '');
            for (let i = 0; i < 12; i++) {
                const free = stroke('line:' + line, elements.length, 0, i, 12);
                free.anchorText = title;
                elements.push(free);
            }
        }
        boxes[id] = { height: scene.height, gridStyle: 'dots', gridVisible: true, gridDensity: 32 };
        lines.push(formatCanvasDivTag(id, scene.height), '', '');
        for (let i = 0; i < scene.perPage; i++) {
            elements.push(stroke('space:' + id, elements.length, Math.floor(i / columns), i % columns, columns));
        }
    }
    return { markdown: lines.join('\n'), boxes, elements };
}

export async function createTabletScenes(vault: Vault, queue: PersistenceQueue,
    progress: (name: string) => void): Promise<string> {
    const base = 'Apolo Canvas - Pruebas';
    let folder = base;
    for (let i = 2; await vault.adapter.exists(folder); i++) folder = base + ' ' + i;
    await vault.createFolder(folder);
    for (const scene of SCENES) {
        progress(scene.name);
        await new Promise(resolve => setTimeout(resolve, 30));
        const { markdown, boxes, elements } = buildScene(scene, generateNoteId());
        const file = await vault.create(folder + '/' + scene.name + '.md', markdown);
        const doc = await queue.loadNoteInk(file);
        doc.boxes = boxes;
        doc.elements = elements;
        queue.enqueue(doc, file, file.path);
        await queue.flush(file.path);
    }
    return folder;
}