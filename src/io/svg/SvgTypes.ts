import type {
    BoxAccentColor,
    BoxBgTheme,
    BoxGridStyle,
    CanvasElement,
} from '../../core/types.ts';
import type { PenSvgOutput } from '../../engine/pens/index.ts';

export interface BoxRecord {
    boxId: string;
    height: number;
    lastTop?: number;
    gridVisible?: boolean;
    gridStyle?: BoxGridStyle;
    gridDensity?: number;
    snapToGrid?: boolean;
    bgTheme?: BoxBgTheme;
    customBgColor?: string;
    accentColor?: BoxAccentColor;
    borderOutline?: boolean;
    updatedAt: number;
    elements: CanvasElement[];
}

export interface BoxSvgRenderMeta {
    height?: number;
    lastTop?: number;
    gridVisible?: boolean;
    gridStyle?: string;
    gridDensity?: number;
    snapToGrid?: boolean;
    bgTheme?: string;
    customBgColor?: string;
    accentColor?: BoxAccentColor;
    borderOutline?: boolean;
    /** When true, `'default'` background stays transparent so the host CSS box theme renders natively. */
    omitDefaultBg?: boolean;
    /** Explicit theme polarity override for standalone SVG export when no DOM theme class is present. */
    isDarkTheme?: boolean;
}

export interface CachedStrokeSvg {
    profile: string;
    color: string;
    width: number;
    opacity: number;
    contentWidth: number;
    anchorOffsetY: number;
    pointLength: number;
    pointsFingerprint: number;
    out: PenSvgOutput;
}

/** Feeds a string into a running 32-bit FNV-1a accumulator. */
export function fnv1aUpdate(hash: number, input: string): number {
    let h = hash;
    for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

export function escapeXml(value: string): string {
    return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character] ?? character);
}

export function unescapeXml(value: string): string {
    return value
        .replace(/&apos;|&#39;/g, "'")
        .replace(/&quot;|&#34;/g, '"')
        .replace(/&gt;/g, '>')
        .replace(/&lt;/g, '<')
        .replace(/&amp;/g, '&');
}
