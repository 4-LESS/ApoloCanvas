import type { BoxAccentColor, BoxBgTheme, BoxGridStyle } from '../../core/types.ts';
import { sanitizeBoxId } from '../../io/ApnotePaths.ts';

export interface ParsedApoloSpace {
    height: number;
    id: string;
    gridDensity?: number;
    gridStyle?: BoxGridStyle;
    bgTheme?: BoxBgTheme;
    accentColor?: BoxAccentColor;
}

export function htmlEscapeAttribute(s: string): string {
    return s
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

export function htmlUnescapeAttribute(s: string): string {
    return s
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

export function safeQuotedIdForCodeblock(id: string): string {
    // 1. Strip backticks to guarantee markdown code fence integrity (```)
    const sanitized = id.replace(/`/g, '').trim();
    // 2. Safely quote and escape double quotes and backslashes using JSON.stringify
    return JSON.stringify(sanitized);
}

export function normalizeBoxId(id: string): string {
    if (!id) return '';
    let clean = id.trim();
    if ((clean.startsWith('"') && clean.endsWith('"')) || (clean.startsWith("'") && clean.endsWith("'"))) {
        clean = clean.slice(1, -1).trim();
    }
    clean = htmlUnescapeAttribute(clean);
    if ((clean.startsWith('"') && clean.endsWith('"')) || (clean.startsWith("'") && clean.endsWith("'"))) {
        clean = clean.slice(1, -1).trim();
    }
    return clean;
}

export function escapeRegExp(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
}

export function parseApoloSpaceHtml(html: string): ParsedApoloSpace | null {
    const idMatch = html.match(/data-apolo-space(?:-id)?=(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
    if (!idMatch) return null;
    const rawId = idMatch[1] ?? idMatch[2] ?? idMatch[3] ?? '';
    const id = normalizeBoxId(rawId);
    if (!id) return null;
    const dataHMatch = html.match(/data-h=["'](\d+)["']/i);
    const styleHMatch = html.match(/height:\s*(\d+)px/i);
    let height = 240;
    if (dataHMatch) {
        height = parseInt(dataHMatch[1], 10);
    } else if (styleHMatch) {
        height = parseInt(styleHMatch[1], 10);
    }
    const densityMatch = html.match(/data-apolo-grid-density=["'](\d+)["']/i);
    const gridDensity = densityMatch ? parseInt(densityMatch[1], 10) : undefined;
    const styleMatch = html.match(/data-apolo-grid-style=["']([^"']+)["']/i);
    const gridStyle = styleMatch ? (styleMatch[1] as BoxGridStyle) : undefined;
    const bgMatch = html.match(/data-apolo-bg-theme=["']([^"']+)["']/i);
    const bgTheme = bgMatch ? (bgMatch[1] as BoxBgTheme) : undefined;
    const accentMatch = html.match(/data-apolo-accent=["']([^"']+)["']/i);
    const accentColor = accentMatch ? (accentMatch[1] as BoxAccentColor) : undefined;

    return {
        height: Math.max(20, Math.min(3000, height)),
        id,
        gridDensity,
        gridStyle,
        bgTheme,
        accentColor,
    };
}

export function parseApoloSpaceBlock(text: string): ParsedApoloSpace {
    const heightMatch = text.match(/height:\s*(\d+)/i);
    const height = heightMatch ? Math.max(20, Math.min(3000, parseInt(heightMatch[1], 10))) : 200;
    const idMatch = text.match(/(?:^|\r?\n)\s*id:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s\r\n#"']+))/i);
    let rawId = '';
    if (idMatch) {
        if (idMatch[1] !== undefined) {
            try {
                rawId = JSON.parse(`"${idMatch[1]}"`);
            } catch {
                rawId = idMatch[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
            }
        } else if (idMatch[2] !== undefined) {
            rawId = idMatch[2].replace(/\\'/g, "'").replace(/\\\\/g, '\\');
        } else if (idMatch[3] !== undefined) {
            rawId = idMatch[3];
        }
    }
    const id = normalizeBoxId(rawId);

    const densityMatch = text.match(/gridDensity:\s*(\d+)/i);
    const gridDensity = densityMatch ? parseInt(densityMatch[1], 10) : undefined;
    const styleMatch = text.match(/gridStyle:\s*["']?([^\s\r\n"']+)["']?/i);
    const gridStyle = styleMatch ? (styleMatch[1] as BoxGridStyle) : undefined;
    const bgMatch = text.match(/bgTheme:\s*["']?([^\s\r\n"']+)["']?/i);
    const bgTheme = bgMatch ? (bgMatch[1] as BoxBgTheme) : undefined;
    const accentMatch = text.match(/accentColor:\s*["']?([^\s\r\n"']+)["']?/i);
    const accentColor = accentMatch ? (accentMatch[1] as BoxAccentColor) : undefined;

    return { height, id, gridDensity, gridStyle, bgTheme, accentColor };
}

export interface SpaceMutation {
    id: string;
    height?: number;
    isNew?: boolean;
    remove?: boolean;
    targetLine?: number;
    type?: 'insert' | 'update' | 'delete';
}

/**
 * Returns the 0-based line index of the first `apolo-space` block (HTML div or fenced codeblock)
 * matching `boxId`, or `-1` if not present. Ignores unrelated fenced codeblocks.
 */
export function findApoloSpaceBlockLineInMarkdown(content: string, boxId: string): number {
    return scanApoloSpaceLines(content).get(normalizeBoxId(boxId)) ?? -1;
}

/** Resolve all live boxes once per editor change, independent of the spelling of their marker. */
export function scanApoloSpaceLines(content: string): Map<string, number> {
    const positions = new Map<string, number>();
    const lines = content.split(/\r?\n/);
    let inOtherCodeBlock = false;
    let otherFence = '';

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        if (inOtherCodeBlock) {
            if (new RegExp(`^\\s*${escapeRegExp(otherFence)}\\s*$`).test(line)) {
                inOtherCodeBlock = false;
                otherFence = '';
            }
            continue;
        }

        if (/^\s*```apolo-space\b/i.test(line)) {
            const body: string[] = [];
            let j = i + 1;
            while (j < lines.length && !/^\s*```\s*$/.test(lines[j])) {
                body.push(lines[j]);
                j++;
            }
            const parsed = parseApoloSpaceBlock(body.join('\n'));
            if (parsed.id && !positions.has(parsed.id)) positions.set(parsed.id, i);
            i = j;
            continue;
        }

        const otherFenceMatch = line.match(/^\s*(```|~~~)/);
        if (otherFenceMatch) {
            inOtherCodeBlock = true;
            otherFence = otherFenceMatch[1];
            continue;
        }

        if (/data-apolo-space/i.test(line)) {
            for (const match of line.matchAll(/data-apolo-space(?:-id)?=(?:"[^"]+"|'[^']+'|[^\s>]+)/gi)) {
                const parsed = parseApoloSpaceHtml(match[0]);
                if (parsed?.id && !positions.has(parsed.id)) positions.set(parsed.id, i);
            }
        }
    }
    return positions;
}

export function applySpaceMutationToMarkdown(content: string, mutation: SpaceMutation): string {
    const isRemove = !!mutation.remove || mutation.type === 'delete';
    const isNew = !!mutation.isNew || mutation.type === 'insert';
    const height = Math.max(20, Math.min(3000, mutation.height ?? 240));
    const normalizedId = normalizeBoxId(mutation.id);
    if (!normalizedId) return content;
    const escapedId = htmlEscapeAttribute(normalizedId);
    const sanitizedCodeId = normalizedId.replace(/`/g, '').trim();
    const safeId = escapeRegExp(normalizedId);
    const safeEscapedId = escapeRegExp(escapedId);
    const safeSanitizedCodeId = escapeRegExp(sanitizedCodeId);
    const safeJsonId = escapeRegExp(JSON.stringify(normalizedId).slice(1, -1));
    const safeSanitizedJsonId = escapeRegExp(JSON.stringify(sanitizedCodeId).slice(1, -1));

    const htmlIdPattern = safeEscapedId === safeId ? safeId : `(?:${safeEscapedId}|${safeId})`;

    const codeIdVariants = [safeId];
    for (const variant of [safeEscapedId, safeSanitizedCodeId, safeJsonId, safeSanitizedJsonId]) {
        if (variant && !codeIdVariants.includes(variant)) {
            codeIdVariants.push(variant);
        }
    }
    const codeIdPattern = codeIdVariants.map(v => `"${v}"|'${v}'|${v}`).join('|');

    if (isRemove) {
        // Remove <div ... data-apolo-space="id" ...></div>
        const divRegex = new RegExp(`[\\r\\n]*<div\\s+[^>]*data-apolo-space(?:-id)?=["']${htmlIdPattern}["'][^>]*><\\/div>`, 'gi');
        let res = content.replace(divRegex, '');
        // Also remove codeblock if present (supporting quoted, escaped, or unquoted ID)
        const codeBlockRegex = new RegExp(`[\\r\\n]*\`\`\`apolo-space[\\s\\S]*?id:\\s*(?:${codeIdPattern})[\\s\\S]*?\`\`\``, 'gi');
        res = res.replace(codeBlockRegex, '');
        // Also remove adjacent fallback SVG embed ![[.<BaseName>.<boxId>.svg]]
        const safeBoxId = sanitizeBoxId(normalizedId);
        const embedIdVariants = safeBoxId === normalizedId
            ? [safeId]
            : [escapeRegExp(safeBoxId), safeId];
        const embedRegex = new RegExp(
            `[\\r\\n]*!\\[\\[\\.?[^\\]\\r\\n]+\\.(?:${embedIdVariants.join('|')})\\.svg(?:\\|[^\\]]*)?\\]\\]`,
            'gi',
        );
        res = res.replace(embedRegex, '');
        return res;
    }

    if (!isNew) {
        // Update existing block
        // 1. Try HTML div with data-h
        const dataHRegex = new RegExp(`(<div\\s+[^>]*data-apolo-space(?:-id)?=["']${htmlIdPattern}["'][^>]*data-h=["'])\\d+(["'][^>]*><\\/div>)`, 'i');
        if (dataHRegex.test(content)) {
            return content.replace(dataHRegex, (_m, p1, p2) => `${p1}${height}${p2}`);
        }
        // 2. Try HTML div with style height
        const divRegex = new RegExp(`(<div\\s+[^>]*data-apolo-space(?:-id)?=["']${htmlIdPattern}["'][^>]*style=["'][^"']*height:\\s*)\\d+px([^"']*["'][^>]*><\\/div>)`, 'i');
        if (divRegex.test(content)) {
            return content.replace(divRegex, (_m, p1, p2) => `${p1}${height}px${p2}`);
        }
        const generalDiv = new RegExp(`<div\\s+[^>]*data-apolo-space(?:-id)?=["']${htmlIdPattern}["'][^>]*><\\/div>`, 'i');
        if (generalDiv.test(content)) {
            return content.replace(generalDiv, () => `<div data-apolo-space="${escapedId}" data-h="${height}"></div>`);
        }
        // 3. Try codeblock (matching unquoted or quoted id)
        const codeBlockRegex = new RegExp(`\`\`\`apolo-space([\\s\\S]*?id:\\s*(?:${codeIdPattern})[\\s\\S]*?)\`\`\``, 'i');
        if (codeBlockRegex.test(content)) {
            return content.replace(codeBlockRegex, () => `\`\`\`apolo-space\nheight: ${height}\nid: ${safeQuotedIdForCodeblock(normalizedId)}\n\`\`\``);
        }
        return content;
    } else {
        // Guardrail: never insert a duplicate div if a block with the same ID already exists
        if (findApoloSpaceBlockLineInMarkdown(content, normalizedId) !== -1) {
            return content;
        }
        // Insert new block as <div class="apolo-space" data-apolo-space="..." style="height:...px;"></div>
        const divTag = `<div class="apolo-space" data-apolo-space="${escapedId}" style="height:${height}px;"></div>`;
        const lines = content.split('\n');
        const targetLine = Math.max(0, Math.min(lines.length, (mutation.targetLine ?? lines.length) + 1));
        if (targetLine < lines.length && lines[targetLine].trim() === '') {
            lines[targetLine] = divTag;
        } else {
            lines.splice(targetLine, 0, divTag);
        }
        return lines.join('\n');
    }
}
