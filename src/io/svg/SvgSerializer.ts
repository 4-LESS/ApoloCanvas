import type { CanvasElement, PageDocument, StrokeElement } from '../../core/types.ts';
import type { PenSvgOutput } from '../../engine/pens/index.ts';
import {
    getShapePlugin,
    shapeElementStyle,
    shapeElementToGeometry,
} from '../../engine/shapes/index.ts';
import { sanitizeBoxId } from '../ApnoteBundle.ts';
import { defaultStrokeSvgCache, type StrokeSvgCache } from './StrokeSvgCache.ts';
import { escapeXml, fnv1aUpdate, type BoxSvgRenderMeta } from './SvgTypes.ts';

export function stripTransientElementProps(elements: readonly CanvasElement[]): CanvasElement[] {
    return elements.map((el) => {
        if (el.type === 'stroke' && 'cacheCanvas' in el && el.cacheCanvas !== undefined) {
            const { cacheCanvas: _dropped, ...rest } = el;
            return rest as StrokeElement;
        }
        return el;
    });
}

function isHighlighterStroke(el: StrokeElement): boolean {
    if (el.style.isHighlighter) return true;
    if (el.style.profile === 'hlr' || el.style.profile === 'hlf') return true;
    return false;
}

function renderElementWithDefs(
    element: CanvasElement,
    scale = 800,
    anchorOffsetY = 0,
    strokeCache: StrokeSvgCache = defaultStrokeSvgCache,
): PenSvgOutput {
    const strokeWidth = element.style.width;
    const pattern = element.style.pattern;
    const lineCap = pattern === 'dashed' ? 'butt' : pattern === 'dotted' ? 'round' : element.style.lineCap ?? 'round';
    const dashArray = pattern === 'dashed'
        ? `${Math.max(6, strokeWidth * 3)} ${Math.max(4, strokeWidth * 2)}`
        : pattern === 'dotted'
            ? `0.5 ${Math.round(Math.max(4, strokeWidth * 2.2) * 10) / 10}`
            : '';
    const dash = dashArray ? ` stroke-dasharray="${dashArray}"` : '';
    const style = `stroke="${escapeXml(element.style.color)}" opacity="${element.style.opacity}" stroke-linecap="${lineCap}" stroke-linejoin="round"${dash}`;

    if (element.type === 'stroke') {
        const points = element.points;
        if (points.length < 4) return { defs: {}, body: '' };

        if (pattern === 'solid' && !isHighlighterStroke(element)) {
            return strokeCache.getOrRenderSolidStrokeSvg(element, scale, anchorOffsetY);
        }

        if (points.length === 4) {
            return {
                defs: {},
                body: `<circle cx="${points[0] * scale}" cy="${points[1] * scale + anchorOffsetY}" r="${element.style.width / 2}" fill="${escapeXml(element.style.color)}" opacity="${element.style.opacity}"/>`,
            };
        }

        let path = `M ${points[0] * scale} ${points[1] * scale + anchorOffsetY}`;
        for (let i = 4; i < points.length; i += 4) {
            path += ` L ${points[i] * scale} ${points[i + 1] * scale + anchorOffsetY}`;
        }
        return {
            defs: {},
            body: `<path d="${path}" ${style} stroke-width="${element.style.width}"/>`,
        };
    }

    const plugin = getShapePlugin(element.shapeType);
    const geom = shapeElementToGeometry(element, 0, anchorOffsetY, scale);
    const rotDeg = geom.rotation ? (geom.rotation * 180 / Math.PI) : 0;
    const svgOut = plugin.renderSvg(geom, {
        ...shapeElementStyle(element),
        ...(rotDeg !== 0 ? { shapeRotationDeg: rotDeg } as any : {}),
    });
    if (geom.rotation) {
        const norm = plugin.normalizeGeometry(geom);
        const cx = (norm.x0 + norm.x1) / 2;
        const cy = (norm.y0 + norm.y1) / 2;
        const deg = (geom.rotation * 180 / Math.PI).toFixed(2);
        return {
            defs: svgOut.defs,
            body: `<g transform="rotate(${deg} ${cx.toFixed(1)} ${cy.toFixed(1)})">\n  ${svgOut.body}\n</g>`,
        };
    }
    return svgOut;
}

function collectDefsAndRenderElements(
    elements: readonly CanvasElement[],
    scale: number,
    strokeCache: StrokeSvgCache = defaultStrokeSvgCache,
): { defsMarkup: string; contentMarkup: string } {
    const defsMap = new Map<string, string>();
    const bodies: string[] = [];

    for (const el of elements) {
        const { defs, body } = renderElementWithDefs(el, scale, 0, strokeCache);
        if (defs) {
            if (typeof defs === 'string') {
                if (!defsMap.has(defs)) defsMap.set(defs, defs);
            } else {
                for (const [k, v] of Object.entries(defs)) {
                    if (v && !defsMap.has(k)) {
                        defsMap.set(k, v);
                    }
                }
            }
        }
        if (body) {
            bodies.push(body);
        }
    }

    return {
        defsMarkup: Array.from(defsMap.values()).join(''),
        contentMarkup: bodies.join('\n'),
    };
}

export function renderBoxSvg(
    boxId: string,
    elements: readonly CanvasElement[],
    width = 800,
    height = 280,
    meta?: BoxSvgRenderMeta,
    strokeCache: StrokeSvgCache = defaultStrokeSvgCache,
): string {
    const scale = width;
    let gridDef = '';
    const gridStyle = meta?.gridStyle ?? 'dots';
    const density = meta?.gridDensity ?? 32;
    const step = Math.round((width / density) * 100) / 100;
    const safeBoxId = sanitizeBoxId(boxId);

    const bgTheme = meta?.bgTheme ?? 'default';
    const customBg = meta?.customBgColor;
    const isDark = meta?.isDarkTheme ?? true;
    let bgFill = 'transparent';
    if (customBg) {
        bgFill = customBg;
    } else if (bgTheme === 'pitch-black') {
        bgFill = '#000000';
    } else if (bgTheme === 'graphite') {
        bgFill = '#27272a';
    } else if (bgTheme === 'default' && !meta?.omitDefaultBg) {
        bgFill = isDark ? '#1f1f21' : '#f4f5f8';
    }
    const bgRect = bgFill !== 'transparent' ? `<rect width="100%" height="100%" fill="${escapeXml(bgFill)}"/>` : '';

    if (gridStyle === 'dots') {
        gridDef = `<pattern id="apolo-grid-${safeBoxId}" width="${step}" height="${step}" patternUnits="userSpaceOnUse"><circle cx="${step / 2}" cy="${step / 2}" r="1.5" fill="rgba(128,128,128,0.3)"/></pattern><rect width="100%" height="100%" fill="url(#apolo-grid-${safeBoxId})"/>`;
    } else if (gridStyle === 'grid') {
        gridDef = `<pattern id="apolo-grid-${safeBoxId}" width="${step}" height="${step}" patternUnits="userSpaceOnUse"><path d="M ${step} 0 L 0 0 0 ${step}" fill="none" stroke="rgba(128,128,128,0.2)" stroke-width="1"/></pattern><rect width="100%" height="100%" fill="url(#apolo-grid-${safeBoxId})"/>`;
    } else if (gridStyle === 'ruled') {
        gridDef = `<pattern id="apolo-grid-${safeBoxId}" width="100%" height="${step}" patternUnits="userSpaceOnUse"><line x1="0" y1="${step}" x2="100%" y2="${step}" stroke="rgba(128,128,128,0.2)" stroke-width="1"/></pattern><rect width="100%" height="100%" fill="url(#apolo-grid-${safeBoxId})"/>`;
    }

    const { defsMarkup, contentMarkup } = collectDefsAndRenderElements(elements, scale, strokeCache);
    const defsTag = defsMarkup ? `<defs>${defsMarkup}</defs>` : '<defs/>';

    let recordAttr = '';
    if (!meta?.omitDefaultBg) {
        const recordPayload = {
            boxId,
            height,
            ...(meta?.lastTop !== undefined ? { lastTop: meta.lastTop } : {}),
            gridVisible: meta?.gridVisible ?? true,
            gridStyle,
            gridDensity: density,
            snapToGrid: meta?.snapToGrid ?? false,
            bgTheme,
            ...(customBg ? { customBgColor: customBg } : {}),
            accentColor: meta?.accentColor ?? 'purple',
            borderOutline: meta?.borderOutline ?? false,
            elements: stripTransientElementProps(elements),
        };
        recordAttr = ` data-apolo-box-record="${escapeXml(JSON.stringify(recordPayload))}"`;
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"${recordAttr}>${defsTag}${bgRect}${gridDef}<g fill="none" stroke-linecap="round" stroke-linejoin="round">${contentMarkup}</g></svg>`;
}

/**
 * Computes a deterministic cache key covering container geometry, box styling, theme polarity,
 * and every element's style, geometry, and stroke/shape payload.
 */
export function computeBoxPreviewSvgHash(
    boxId: string,
    elements: readonly CanvasElement[],
    width: number,
    height: number,
    meta?: BoxSvgRenderMeta,
): string {
    const gridStyle = meta?.gridStyle ?? 'dots';
    const density = meta?.gridDensity ?? 32;
    const bgTheme = meta?.bgTheme ?? 'default';
    const customBg = meta?.customBgColor;
    const isDark = meta?.isDarkTheme ?? true;

    let hash = 0x811c9dc5;
    hash = fnv1aUpdate(
        hash,
        `${boxId}|${width}x${height}|${gridStyle}|${density}|${bgTheme}|${customBg ?? ''}|${meta?.omitDefaultBg ? 1 : 0}|${isDark ? 'd' : 'l'}|${elements.length}`,
    );

    for (const el of elements) {
        const s = el.style;
        hash = fnv1aUpdate(
            hash,
            `|${el.id}:${el.type}:${el.zIndex}:${s.color}:${s.width}:${s.opacity}:${s.pattern}:${s.profile ?? ''}:${s.isHighlighter ? 1 : 0}`,
        );
        hash = fnv1aUpdate(hash, `:${el.bounds.minX},${el.bounds.minY},${el.bounds.maxX},${el.bounds.maxY}`);
        if (el.type === 'stroke') {
            const pts = el.points;
            const len = pts.length;
            const mid = Math.floor(len / 4) * 4;
            hash = fnv1aUpdate(
                hash,
                `:${len}:${pts[0] ?? ''},${pts[1] ?? ''},${pts[mid] ?? ''},${pts[mid + 1] ?? ''},${pts[len - 4] ?? ''},${pts[len - 3] ?? ''}`,
            );
        } else {
            hash = fnv1aUpdate(
                hash,
                `:${el.shapeType}:${el.startX},${el.startY},${el.endX},${el.endY}:${el.rotation ?? 0}:${el.cornerRadius ?? 0}:${el.regularize ? 1 : 0}:${el.fillEnabled ? 1 : 0}:${el.fillColor ?? ''}:${el.fillOpacity ?? ''}:${el.fillPattern ?? ''}:${el.fillDensity ?? ''}:${JSON.stringify(el.shapeParams ?? null)}:${JSON.stringify(el.controlPoint ?? null)}:${JSON.stringify(el.vertices ?? null)}:${el.startBinding?.elementId ?? ''}:${el.endBinding?.elementId ?? ''}:${el.pathNodes?.length ?? 0}`,
            );
            if (el.pathNodes && el.pathNodes.length > 0) {
                for (const n of el.pathNodes) {
                    hash = fnv1aUpdate(hash, `;${n.x},${n.y},${n.handleIn?.x ?? ''},${n.handleIn?.y ?? ''},${n.handleOut?.x ?? ''},${n.handleOut?.y ?? ''}`);
                }
            }
        }
    }

    return `${elements.length}:${width}:${height}:${hash.toString(16).padStart(8, '0')}`;
}

export function renderSvg(
    document: PageDocument,
    strokeCache: StrokeSvgCache = defaultStrokeSvgCache,
): string {
    const scale = 800;
    let minX = 0; let minY = 0; let maxX = 800; let maxY = 600;
    if (document.elements.length) {
        minX = document.elements[0].bounds.minX * scale; minY = document.elements[0].bounds.minY * scale;
        maxX = document.elements[0].bounds.maxX * scale; maxY = document.elements[0].bounds.maxY * scale;
        for (const element of document.elements) {
            minX = Math.min(minX, element.bounds.minX * scale); minY = Math.min(minY, element.bounds.minY * scale);
            maxX = Math.max(maxX, element.bounds.maxX * scale); maxY = Math.max(maxY, element.bounds.maxY * scale);
        }
    }
    const padding = 16;
    const { defsMarkup, contentMarkup } = collectDefsAndRenderElements(document.elements, scale, strokeCache);
    const defsTag = defsMarkup ? `<defs>${defsMarkup}</defs>` : '';
    const width = Math.max(1, maxX - minX + padding * 2);
    const height = Math.max(1, maxY - minY + padding * 2);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX - padding} ${minY - padding} ${width} ${height}" width="${width}" height="${height}">${defsTag}<g fill="none" stroke-linecap="round" stroke-linejoin="round">${contentMarkup}</g></svg>`;
}

export function renderElement(
    element: CanvasElement,
    scale = 800,
    strokeCache: StrokeSvgCache = defaultStrokeSvgCache,
): string {
    return renderElementWithDefs(element, scale, 0, strokeCache).body;
}
