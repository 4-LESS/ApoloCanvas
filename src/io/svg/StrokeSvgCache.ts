import type { Point, StrokeElement } from '../../core/types.ts';
import { getPenPlugin, type PenSvgOutput } from '../../engine/pens/index.ts';
import { escapeXml, type CachedStrokeSvg } from './SvgTypes.ts';

/** Computes a fast, allocation-free 32-bit FNV-1a fingerprint over stroke point coordinates and pressures. */
export function computePointsFingerprint(data: readonly number[]): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < data.length; i++) {
        // Quantize float coordinates/pressure to 1e-5 so identical points hash identically while any geometry change invalidates.
        const q = Math.round(data[i] * 100000) | 0;
        h ^= q & 0xff;
        h = Math.imul(h, 0x01000193);
        h ^= (q >>> 8) & 0xff;
        h = Math.imul(h, 0x01000193);
        h ^= (q >>> 16) & 0xff;
        h = Math.imul(h, 0x01000193);
        h ^= (q >>> 24) & 0xff;
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

/**
 * Instantiable stroke SVG cache that can be scoped per operation, per document,
 * or shared safely across renders without cross-note ID collisions.
 */
export class StrokeSvgCache {
    private weakCache = new WeakMap<StrokeElement, CachedStrokeSvg>();
    private readonly idCache = new Map<string, CachedStrokeSvg>();
    private readonly maxIdEntries: number;

    constructor(maxIdEntries = 2000) {
        this.maxIdEntries = maxIdEntries;
    }

    getOrRenderSolidStrokeSvg(
        el: StrokeElement,
        contentWidth: number,
        anchorOffsetY = 0,
    ): PenSvgOutput {
        const data = el.points;
        if (data.length < 4) return { defs: {}, body: '' };

        const profile = el.style.profile ?? 'ball';
        const color = escapeXml(el.style.color || '#1e1e1e');
        const width = el.style.width || 3;
        const opacity = el.style.opacity !== undefined ? el.style.opacity : 1;
        const pointsFingerprint = computePointsFingerprint(data);

        const matchesCache = (hit: CachedStrokeSvg | undefined): hit is CachedStrokeSvg =>
            Boolean(
                hit &&
                hit.profile === profile &&
                hit.color === color &&
                hit.width === width &&
                hit.opacity === opacity &&
                Math.abs(hit.contentWidth - contentWidth) < 1e-3 &&
                Math.abs(hit.anchorOffsetY - anchorOffsetY) < 1e-3 &&
                hit.pointLength === data.length &&
                hit.pointsFingerprint === pointsFingerprint,
            );

        const weakHit = this.weakCache.get(el);
        if (matchesCache(weakHit)) {
            return weakHit.out;
        }

        if (el.id) {
            const idHit = this.idCache.get(el.id);
            if (matchesCache(idHit)) {
                this.weakCache.set(el, idHit);
                return idHit.out;
            }
        }

        const pixelPoints: Point[] = [];
        for (let i = 0; i < data.length; i += 4) {
            pixelPoints.push({
                x: data[i] * contentWidth,
                y: data[i + 1] * contentWidth + anchorOffsetY,
                pressure: data[i + 2],
                time: data[i + 3],
            });
        }

        const out = getPenPlugin(profile).renderSvg(pixelPoints, {
            ...el.style,
            color,
            width,
            opacity,
        });

        const entry: CachedStrokeSvg = {
            profile,
            color,
            width,
            opacity,
            contentWidth,
            anchorOffsetY,
            pointLength: data.length,
            pointsFingerprint,
            out,
        };

        this.weakCache.set(el, entry);
        if (el.id) {
            if (this.idCache.size > this.maxIdEntries) {
                this.idCache.clear();
            }
            this.idCache.set(el.id, entry);
        }
        return out;
    }

    clear(): void {
        this.weakCache = new WeakMap<StrokeElement, CachedStrokeSvg>();
        this.idCache.clear();
    }

    get size(): number {
        return this.idCache.size;
    }
}

export const defaultStrokeSvgCache = new StrokeSvgCache();
