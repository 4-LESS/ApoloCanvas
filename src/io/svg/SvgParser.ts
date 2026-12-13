import type { CanvasElement } from '../../core/types.ts';
import { sanitizeLoadedShapeElement } from '../../engine/shapes/index.ts';
import { unescapeXml, type BoxRecord } from './SvgTypes.ts';

/** Parses embedded box metadata and parametric element payloads from a standalone `.<BaseName>.<boxId>.svg` file. */
export function parseBoxSvg(svgContent: string, fallbackBoxId?: string): BoxRecord | null {
    if (!svgContent) return null;
    const attrMatch = svgContent.match(/\bdata-apolo-box-record=(?:"([^"]*)"|'([^']*)')/i);
    if (!attrMatch) return null;

    const encoded = attrMatch[1] ?? attrMatch[2] ?? '';
    if (!encoded) return null;

    try {
        const jsonStr = unescapeXml(encoded);
        const parsed = JSON.parse(jsonStr) as Partial<BoxRecord>;
        if (!parsed || typeof parsed !== 'object') return null;

        if (!Array.isArray(parsed.elements)) return null;
        const rawElements = parsed.elements;
        const elements: CanvasElement[] = [];
        for (const el of rawElements) {
            if (!el || typeof el !== 'object') continue;
            if (el.type === 'shape') {
                sanitizeLoadedShapeElement(el);
            }
            elements.push(el);
        }

        const height = typeof parsed.height === 'number' && Number.isFinite(parsed.height) ? parsed.height : 280;
        return {
            boxId: typeof parsed.boxId === 'string' && parsed.boxId ? parsed.boxId : (fallbackBoxId ?? ''),
            height,
            lastTop: typeof parsed.lastTop === 'number' ? parsed.lastTop : undefined,
            gridVisible: typeof parsed.gridVisible === 'boolean' ? parsed.gridVisible : undefined,
            gridStyle: parsed.gridStyle,
            gridDensity: typeof parsed.gridDensity === 'number' ? parsed.gridDensity : undefined,
            snapToGrid: typeof parsed.snapToGrid === 'boolean' ? parsed.snapToGrid : undefined,
            bgTheme: parsed.bgTheme,
            customBgColor: typeof parsed.customBgColor === 'string' ? parsed.customBgColor : undefined,
            accentColor: parsed.accentColor,
            borderOutline: typeof parsed.borderOutline === 'boolean' ? parsed.borderOutline : undefined,
            updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
            elements,
        };
    } catch (err) {
        console.warn('[ApoloCanvas] Failed to parse embedded box record from SVG:', err);
        return null;
    }
}
