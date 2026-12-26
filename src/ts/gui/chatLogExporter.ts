import { toCanvas } from 'html-to-image';
import type { character, groupChat } from '../storage/database.svelte';
import { getDistance, ParseMarkdown, resetAssetsCache, type CbsConditions } from '../parser/parser.svelte';
import { risuChatParser } from '../process/scripts';
import { downloadFile, readImage } from '../globalApi.svelte';
import { getInlayAsset } from '../process/files/inlays';
import { getModuleAssets } from '../process/modules';
import { getUserIcon, getUserName } from '../util';
import { getRisuNativePlugin, uint8ToBase64 } from '../capacitorBridge';

export interface LogExportMessageItem {
    index: number; // -1 for first message, 0..N-1 for chat messages
    role: 'user' | 'char';
    data: string;
    name?: string;
    time?: number;
}

export type MinimalLogThemeId = 'paper' | 'ink' | 'warm' | 'slate';
export type MinimalLogLayout = 'editorial' | 'card';
export type LogImageQuality = 'compact' | 'balanced' | 'high';
export type LogTextSourceMode = 'auto' | 'original' | 'gigatrans';
export type HtmlSplitMode = 'auto_60k' | 'auto_100k' | '1' | '5' | '10' | 'none';

export interface MinimalLogThemePalette {
    id: MinimalLogThemeId;
    label: string;
    bg: string;
    text: string;
    dialogue: string;
    thought: string;
    muted: string;
    rule: string;
    accent: string;
    userTint: string;
    quoteBorder: string;
}

export const MINIMAL_LOG_THEMES: Record<MinimalLogThemeId, MinimalLogThemePalette> = {
    paper: {
        id: 'paper',
        label: '페이퍼',
        bg: '#fafaf9',
        text: '#262626',
        dialogue: '#111',
        thought: '#737373',
        muted: '#8a8a8a',
        rule: '#e5e5e5',
        accent: '#404040',
        userTint: '#f2f1ee',
        quoteBorder: '#d4d4d4',
    },
    ink: {
        id: 'ink',
        label: '잉크 다크',
        bg: '#141416',
        text: '#d4d4d8',
        dialogue: '#fafafa',
        thought: '#8e8e96',
        muted: '#71717a',
        rule: '#27272a',
        accent: '#a1a1aa',
        userTint: '#1d1d21',
        quoteBorder: '#3f3f46',
    },
    warm: {
        id: 'warm',
        label: '아이보리',
        bg: '#f7f4ee',
        text: '#2e2a25',
        dialogue: '#171411',
        thought: '#7a7267',
        muted: '#8c8377',
        rule: '#e6dfd3',
        accent: '#5c5246',
        userTint: '#efeae0',
        quoteBorder: '#d5cbb9',
    },
    slate: {
        id: 'slate',
        label: '미스트',
        bg: '#f5f7fa',
        text: '#334155',
        dialogue: '#0f172a',
        thought: '#64748b',
        muted: '#94a3b8',
        rule: '#e2e8f0',
        accent: '#475569',
        userTint: '#ebf0f5',
        quoteBorder: '#cbd5e1',
    },
};

export interface LogExportOptions {
    char: character | groupChat;
    chatName: string;
    title?: string;
    subtitle?: string;
    messages: LogExportMessageItem[];
    theme?: MinimalLogThemeId;
    layout?: MinimalLogLayout;
    fontSizePx?: number;
    lineHeight?: number;
    includeHeader?: boolean;
    includeSpeakerNames?: boolean;
    includeAvatars?: boolean;
    includeImages?: boolean;
    imageQuality?: LogImageQuality;
    highlightDialogue?: boolean;
    highlightThoughts?: boolean;
    foldInDetails?: boolean;
    foldSummaryText?: string;
    textSourceMode?: LogTextSourceMode;
    applyRegexDisplay?: boolean;
    stripStatusBrackets?: boolean;
    stripHtmlForText?: boolean;
    imageWidthPx?: number;
    pixelRatio?: number;
    onProgress?: (percent: number, label: string) => void;
}

export interface SplitHtmlPart {
    partNumber: number;
    totalParts: number;
    messageCount: number;
    startTurnLabel: string;
    endTurnLabel: string;
    inlineHtml: string;
    clipboardHtml: string;
    fullHtml: string;
    plainTextFallback: string;
    charCount: number;
    sizeKb: number;
}

export interface CopyClipboardResult {
    ok: boolean;
    reason?: string;
}

export interface HtmlPreviewResult {
    fullHtml: string;
    inlineHtml: string;
    clipboardHtml: string;
    charCount: number;
    sizeKb: number;
    rawTextChars: number;
    imageCount: number;
}

const FONT_STACK = `-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo','Malgun Gothic',sans-serif`;

const IMAGE_QUALITY_PRESETS: Record<LogImageQuality, { maxWidth: number; quality: number; label: string }> = {
    compact: { maxWidth: 360, quality: 0.58, label: '초경량 (360px)' },
    balanced: { maxWidth: 480, quality: 0.72, label: '균형 (480px)' },
    high: { maxWidth: 720, quality: 0.84, label: '고화질 (720px)' },
};

// ---------------------------------------------------------------------------
// Text & Block Sanitization / Filtering
// ---------------------------------------------------------------------------

/**
 * Strips non-narrative metadata blocks ([LBDATA START]...[LBDATA END], CoT thoughts, HTML comments).
 */
export function stripExcludedLogBlocks(text: string): string {
    if (!text) return '';
    return text
        .replace(/(?:^|\r?\n)[ \t]*---[ \t]*\r?\n[ \t]*\[LBDATA START\][\s\S]*?\[LBDATA END\][ \t]*\r?\n[ \t]*---[ \t]*(?=\r?\n|$)/gi, '\n')
        .replace(/\[LBDATA START\][\s\S]*?\[LBDATA END\]/gi, '')
        .replace(/<(?:Thoughts?|think|Inner\s+Thought)>[\s\S]*?<\/(?:Thoughts?|think|Inner\s+Thought)>/gi, '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function selectTextSource(raw: string, mode: LogTextSourceMode): string {
    if (!raw) return '';
    const hasGiga = /<GigaTrans>[\s\S]*?<\/GigaTrans>/i.test(raw);
    if (mode === 'original') {
        return raw.replace(/<GigaTrans>[\s\S]*?<\/GigaTrans>/gi, '');
    }
    if (hasGiga && (mode === 'auto' || mode === 'gigatrans')) {
        const blocks: string[] = [];
        raw.replace(/<GigaTrans>([\s\S]*?)<\/GigaTrans>/gi, (_m, inner: string) => {
            const cleaned = inner.trim();
            if (cleaned) blocks.push(cleaned);
            return '';
        });
        if (blocks.length > 0) {
            return blocks.join('\n\n');
        }
    }
    return raw.replace(/<\/?GigaTrans>/gi, '');
}

function stripRpgStatusArtifacts(text: string): string {
    if (!text) return '';
    return text
        .replace(/\[(?:Status|Quest\s+Status|Skill\s+Check|Dice\s+Roll\s+Result|Defeated|Restored|EXP|Quest)\|[^\]]*\]/gi, '')
        .replace(/\[(?:Affinity|Theme):[^\]]*\]/gi, '')
        .replace(/⟦RB\|[^⟧]*⟧/g, '')
        .replace(/★■|🦶|<Rested>|<\/?Quest\s+board>/gi, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function escapeHtml(s: string): string {
    return s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function decodeHtmlEntities(s: string): string {
    if (!s || !s.includes('&')) return s;
    return s
        .replace(/&nbsp;/gi, ' ')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&amp;/gi, '&')
        .replace(/&#(\d+);/g, (_m, code) => {
            const n = parseInt(code, 10);
            return Number.isFinite(n) && n > 0 ? String.fromCodePoint(n) : '';
        })
        .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
            const n = parseInt(hex, 16);
            return Number.isFinite(n) && n > 0 ? String.fromCodePoint(n) : '';
        });
}

function sanitizeFileName(name: string): string {
    const cleaned = (name || 'risu_log')
        .replace(/[\\/:*?"<>|]/g, '_')
        .replace(/\s+/g, '_')
        .slice(0, 64);
    return cleaned || 'risu_log';
}

// ---------------------------------------------------------------------------
// Asset Image Detection, Resolution & Compression
// ---------------------------------------------------------------------------

function detectMimeFromBytesStrict(bytes: Uint8Array): string | null {
    if (bytes.length >= 12) {
        if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
        if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
        if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
        if (
            bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
            bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
        ) return 'image/webp';
        if (
            bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70 &&
            (
                (bytes[8] === 0x61 && bytes[9] === 0x76 && bytes[10] === 0x69) ||
                (bytes[8] === 0x6d && bytes[9] === 0x69 && bytes[10] === 0x66)
            )
        ) return 'image/avif';
    } else if (bytes.length >= 4) {
        if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
        if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
        if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
    }
    const head = new TextDecoder().decode(bytes.subarray(0, Math.min(256, bytes.length))).trimStart();
    if (/^<(?:!doctype\s+html|html\b)/i.test(head)) return null;
    if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml';
    return null;
}

function isLikelyImagePayload(bytes: Uint8Array, contentType?: string): boolean {
    if (!bytes || bytes.byteLength === 0) return false;
    const ct = (contentType || '').toLowerCase().trim();
    if (ct.startsWith('text/html') || ct.startsWith('application/javascript') || ct.startsWith('application/json')) {
        return false;
    }
    if (detectMimeFromBytesStrict(bytes)) return true;
    const head = new TextDecoder().decode(bytes.subarray(0, Math.min(128, bytes.length))).trimStart();
    if (/^<(?:!doctype\s+html|html\b)/i.test(head)) return false;
    return ct.startsWith('image/');
}

function bytesToDataUrl(bytes: Uint8Array, mimeHint?: string, nameHint?: string): string {
    const strict = detectMimeFromBytesStrict(bytes);
    let mime = strict;
    if (!mime) {
        if (mimeHint && mimeHint.startsWith('image/')) {
            mime = mimeHint;
        } else {
            const lower = (nameHint || '').toLowerCase();
            if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) mime = 'image/jpeg';
            else if (lower.endsWith('.webp')) mime = 'image/webp';
            else if (lower.endsWith('.gif')) mime = 'image/gif';
            else if (lower.endsWith('.avif')) mime = 'image/avif';
            else if (lower.endsWith('.svg')) mime = 'image/svg+xml';
            else mime = 'image/png';
        }
    }
    return `data:${mime};base64,${uint8ToBase64(bytes)}`;
}

function decodeHexToUtf8(hex: string): string | null {
    if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
    try {
        const bytes = new Uint8Array(hex.length / 2);
        for (let i = 0; i < bytes.length; i++) {
            bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
        }
        return new TextDecoder().decode(bytes);
    } catch {
        return null;
    }
}

function decodeURIComponentSafe(s: string): string {
    try {
        return decodeURIComponent(s);
    } catch {
        return s;
    }
}

function lookupCharacterAssetPath(rawName: string, char?: character | groupChat): string | null {
    if (!rawName || rawName.length > 240 || rawName.includes('://') || rawName.startsWith('data:')) {
        return null;
    }
    const cleaned = decodeURIComponentSafe(rawName).trim().toLowerCase();
    if (!cleaned) return null;
    const cleanedNoExt = cleaned.replace(/\.[a-z0-9]{2,5}$/, '');

    const pool: [string, string][] = [];
    for (const a of getModuleAssets()) {
        if (a && a[0] && a[1]) pool.push([a[0], a[1]]);
    }
    if (char && char.type !== 'group') {
        for (const a of char.additionalAssets ?? []) {
            if (a && a[0] && a[1]) pool.push([a[0], a[1]]);
        }
        for (const a of char.emotionImages ?? []) {
            if (a && a[0] && a[1]) pool.push([a[0], a[1]]);
        }
    }
    if (pool.length === 0) return null;

    // 1. Exact match (with or without extension)
    for (const [name, path] of pool) {
        const lower = name.toLowerCase();
        if (lower === cleaned || lower.replace(/\.[a-z0-9]{2,5}$/, '') === cleanedNoExt) {
            return path;
        }
    }
    // 2. Fuzzy prefix match
    if (cleaned.length >= 3) {
        const dotIdx = cleaned.lastIndexOf('.');
        const prefix = dotIdx > 0 ? cleaned.substring(0, dotIdx) : '';
        let bestDist = 1000;
        let bestPath: string | null = null;
        for (const [name, path] of pool) {
            const lower = name.toLowerCase();
            if (prefix && !lower.startsWith(prefix)) continue;
            const d = getDistance(cleaned, lower);
            if (d < bestDist) {
                bestDist = d;
                bestPath = path;
            }
        }
        if (bestPath && bestDist <= Math.max(3, Math.floor(cleaned.length * 0.35))) {
            return bestPath;
        }
    }
    return null;
}

async function resolveUrlToDataUrl(
    rawUrl: string,
    char: character | groupChat | undefined,
    cache: Map<string, string>
): Promise<string | null> {
    if (!rawUrl) return null;
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('data:image/')) return trimmed;

    const cacheKey = char ? `${char.chaId ?? ''}::${trimmed}` : trimmed;
    if (cache.has(cacheKey)) return cache.get(cacheKey)!;
    if (cache.has(trimmed)) return cache.get(trimmed)!;

    // 1. Inlay ID directly (from {{inlay::id}})
    if (trimmed.startsWith('inlay://')) {
        try {
            const inlayId = trimmed.slice('inlay://'.length);
            const inlay = await getInlayAsset(inlayId);
            if (inlay?.data) {
                const du = inlay.data.startsWith('data:')
                    ? inlay.data
                    : `data:${inlay.type === 'image' ? 'image/png' : 'application/octet-stream'};base64,${inlay.data}`;
                cache.set(cacheKey, du);
                return du;
            }
        } catch {}
        return null;
    }

    // 2. /api/asset/<hex> or /sw/img/<hex>
    const apiAssetMatch = trimmed.match(/\/(?:api\/asset|sw\/img)\/([0-9a-fA-F]+)(?:[?#].*)?$/);
    if (apiAssetMatch) {
        const decodedPath = decodeHexToUtf8(apiAssetMatch[1]);
        if (decodedPath && decodedPath.startsWith('inlay/')) {
            try {
                const inlay = await getInlayAsset(decodedPath.slice('inlay/'.length));
                if (inlay?.data) {
                    const du = inlay.data.startsWith('data:')
                        ? inlay.data
                        : `data:${inlay.type === 'image' ? 'image/png' : 'application/octet-stream'};base64,${inlay.data}`;
                    cache.set(trimmed, du);
                    return du;
                }
            } catch {}
        }
        try {
            const resp = await fetch(trimmed);
            if (resp.ok) {
                const ct = resp.headers.get('content-type')?.split(';')[0]?.trim();
                const buf = new Uint8Array(await resp.arrayBuffer());
                if (isLikelyImagePayload(buf, ct)) {
                    const du = bytesToDataUrl(buf, ct, decodedPath || trimmed);
                    cache.set(trimmed, du);
                    return du;
                }
            }
        } catch {}
        if (decodedPath && !decodedPath.startsWith('inlay/')) {
            const candidates = decodedPath.startsWith('assets/') || decodedPath.startsWith('assets\\')
                ? [decodedPath]
                : [decodedPath, `assets/${decodedPath}`];
            for (const c of candidates) {
                try {
                    const imgBytes = await readImage(c);
                    if (imgBytes && imgBytes.byteLength > 0 && isLikelyImagePayload(imgBytes)) {
                        const du = bytesToDataUrl(imgBytes, undefined, c);
                        cache.set(trimmed, du);
                        return du;
                    }
                } catch {}
            }
        }
    }

    // 3. Direct asset path (assets/...)
    if (trimmed.startsWith('assets/') || trimmed.startsWith('assets\\')) {
        try {
            const imgBytes = await readImage(trimmed);
            if (imgBytes && imgBytes.byteLength > 0 && isLikelyImagePayload(imgBytes)) {
                const du = bytesToDataUrl(imgBytes, undefined, trimmed);
                cache.set(trimmed, du);
                return du;
            }
        } catch {}
    }

    // 4. Composite pipe syntax (e.g. "Renee_Nun_smoking|Monastery_Office_1|None") or bare asset name
    if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://') && !trimmed.startsWith('blob:') && !trimmed.startsWith('/')) {
        const pipeCandidates = trimmed.includes('|')
            ? trimmed.split('|').map((s) => s.trim()).filter((s) => s && s.toLowerCase() !== 'none')
            : [trimmed];

        for (const cand of pipeCandidates) {
            const matchedPath = lookupCharacterAssetPath(cand, char);
            if (matchedPath) {
                try {
                    const imgBytes = await readImage(matchedPath);
                    if (imgBytes && imgBytes.byteLength > 0 && isLikelyImagePayload(imgBytes)) {
                        const du = bytesToDataUrl(imgBytes, undefined, matchedPath);
                        cache.set(cacheKey, du);
                        return du;
                    }
                } catch {}
            }
        }
        try {
            const imgBytes = await readImage(trimmed);
            if (imgBytes && imgBytes.byteLength > 0 && isLikelyImagePayload(imgBytes)) {
                const du = bytesToDataUrl(imgBytes, undefined, trimmed);
                cache.set(cacheKey, du);
                return du;
            }
        } catch {}
    }

    // 5. External http(s) / blob URL
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('blob:')) {
        try {
            const resp = await fetch(trimmed);
            if (resp.ok) {
                const ct = resp.headers.get('content-type')?.split(';')[0]?.trim();
                const buf = new Uint8Array(await resp.arrayBuffer());
                if (isLikelyImagePayload(buf, ct)) {
                    const du = bytesToDataUrl(buf, ct, trimmed);
                    cache.set(trimmed, du);
                    return du;
                }
            }
        } catch {}
    }

    return null;
}

/**
 * Compresses any image data URL to a compact JPEG (or tiny square JPEG for avatars) via <canvas>.
 * Guarantees universal compatibility (no WebP/AVIF issues in rich editors) and minimal character count.
 */
async function compressImageDataUrl(
    dataUrl: string,
    opts: { maxWidth: number; quality: number; squareSize?: number; bgFill?: string },
    compressedCache: Map<string, string>
): Promise<string> {
    if (!dataUrl || typeof document === 'undefined') return dataUrl;
    const key = `${opts.squareSize ?? opts.maxWidth}:${opts.quality}:${opts.bgFill ?? '#fff'}:${dataUrl.length}:${dataUrl.slice(0, 64)}:${dataUrl.slice(-24)}`;
    const hit = compressedCache.get(key);
    if (hit) return hit;

    try {
        const img = await new Promise<HTMLImageElement | null>((resolve) => {
            const el = new Image();
            const timer = setTimeout(() => resolve(null), 4000);
            el.onload = () => {
                clearTimeout(timer);
                resolve(el);
            };
            el.onerror = () => {
                clearTimeout(timer);
                resolve(null);
            };
            el.src = dataUrl;
        });
        if (!img || img.naturalWidth <= 0 || img.naturalHeight <= 0) return dataUrl;

        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) return dataUrl;

        if (opts.squareSize) {
            const s = opts.squareSize;
            canvas.width = s;
            canvas.height = s;
            ctx.fillStyle = opts.bgFill || '#ffffff';
            ctx.fillRect(0, 0, s, s);
            const side = Math.min(img.naturalWidth, img.naturalHeight);
            const sx = Math.floor((img.naturalWidth - side) / 2);
            const sy = Math.floor((img.naturalHeight - side) * 0.25); // slightly upper-center for portraits
            ctx.drawImage(img, sx, sy, side, side, 0, 0, s, s);
        } else {
            const scale = img.naturalWidth > opts.maxWidth ? opts.maxWidth / img.naturalWidth : 1;
            const w = Math.max(1, Math.round(img.naturalWidth * scale));
            const h = Math.max(1, Math.round(img.naturalHeight * scale));
            canvas.width = w;
            canvas.height = h;
            ctx.fillStyle = opts.bgFill || '#ffffff';
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
        }

        const jpeg = canvas.toDataURL('image/jpeg', opts.quality);
        const result = jpeg && jpeg.startsWith('data:image/jpeg') && (jpeg.length < dataUrl.length || !dataUrl.startsWith('data:image/jpeg'))
            ? jpeg
            : dataUrl;
        compressedCache.set(key, result);
        return result;
    } catch {
        return dataUrl;
    }
}

// ---------------------------------------------------------------------------
// Clean Narrative & Inline Formatting Tokenizer (Zero Quote/Attribute Bugs)
// ---------------------------------------------------------------------------

interface ExtractedMessage {
    index: number;
    role: 'user' | 'char';
    speaker: string;
    avatarDataUrl: string | null;
    blocks: NarrativeBlock[];
    plainText: string;
    imageCount: number;
}

type NarrativeBlock =
    | { kind: 'p'; text: string }
    | { kind: 'quote'; text: string }
    | { kind: 'hr' }
    | { kind: 'img'; src: string; alt?: string };

/**
 * Formats a single line of plain text into ultra-minimal inline HTML:
 * - Safely highlights dialogue ("...", “...”, 「...」) and thoughts ('...', ‘...’, *...*)
 * - Never corrupts English contractions/possessives (don't, it's, Teresa's)
 * - Never touches HTML attributes because formatting runs strictly on raw text before tag emission
 */
export function formatMinimalInlineText(
    rawText: string,
    theme: MinimalLogThemePalette,
    opts: { highlightDialogue: boolean; highlightThoughts: boolean }
): string {
    if (!rawText) return '';

    const parts: string[] = [];
    // Order matters: bold (**...**), double quotes (“...”, "...", 「...」), single-quote thoughts (‘...’, '...'), italic (*...*)
    // Note: ASCII single quote '...' requires non-alphanumeric boundaries so don't / it's / Teresa's never match.
    const tokenRe = /(\*\*[^*\n]+?\*\*|__[^_\n]+?__|“[^”\n]+?”|"[^"\n]+?"|「[^」\n]+?」|『[^』\n]+?』|‘[^’\n]+?’|(?<![A-Za-z0-9])'[^'\n]+?'(?![A-Za-z0-9])|\*[^*\n]+?\*)/g;

    let lastIdx = 0;
    let match: RegExpExecArray | null;
    while ((match = tokenRe.exec(rawText)) !== null) {
        if (match.index > lastIdx) {
            parts.push(escapeHtml(rawText.slice(lastIdx, match.index)));
        }
        const tok = match[0];
        if ((tok.startsWith('**') && tok.endsWith('**')) || (tok.startsWith('__') && tok.endsWith('__'))) {
            const inner = tok.slice(2, -2);
            parts.push(`<b>${escapeHtml(inner)}</b>`);
        } else if (
            tok.startsWith('“') || tok.startsWith('"') || tok.startsWith('「') || tok.startsWith('『')
        ) {
            if (opts.highlightDialogue) {
                parts.push(`<b style="color:${theme.dialogue};font-weight:600">${escapeHtml(tok)}</b>`);
            } else {
                parts.push(escapeHtml(tok));
            }
        } else if (tok.startsWith('‘') || tok.startsWith("'")) {
            if (opts.highlightThoughts) {
                parts.push(`<i style="color:${theme.thought}">${escapeHtml(tok)}</i>`);
            } else {
                parts.push(escapeHtml(tok));
            }
        } else if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
            const inner = tok.slice(1, -1);
            if (opts.highlightThoughts) {
                parts.push(`<i style="color:${theme.thought}">${escapeHtml(inner)}</i>`);
            } else {
                parts.push(`<i>${escapeHtml(inner)}</i>`);
            }
        } else {
            parts.push(escapeHtml(tok));
        }
        lastIdx = tokenRe.lastIndex;
    }

    if (lastIdx < rawText.length) {
        parts.push(escapeHtml(rawText.slice(lastIdx)));
    }
    return parts.join('');
}

/**
 * Minifies inline HTML to aggressively save characters for board character limits.
 */
export function minifyInlineHtml(html: string): string {
    return html
        // Remove whitespace between tags
        .replace(/>\s+</g, '><')
        // Shorten style attributes: trim spaces around : and ;, strip trailing ;, shorten 6-digit hex #aabbcc -> #abc
        .replace(/style="([^"]*)"/g, (_m, css: string) => {
            const compact = css
                .replace(/\s*:\s*/g, ':')
                .replace(/\s*;\s*/g, ';')
                .replace(/;+$/g, '')
                .replace(/#([0-9a-fA-F])\1([0-9a-fA-F])\2([0-9a-fA-F])\3\b/g, '#$1$2$3')
                .replace(/\b0px\b/g, '0')
                .trim();
            return compact ? `style="${compact}"` : '';
        })
        // Remove empty tags
        .replace(/<(?:p|div|span)(?:\s+style="[^"]*")?><\/(?:p|div|span)>/g, '')
        .trim();
}

/**
 * Extracts clean narrative blocks + embedded images from a single RisuAI chat message.
 */
async function extractMessageContent(
    msg: LogExportMessageItem,
    options: Required<Pick<LogExportOptions, 'char' | 'includeImages' | 'imageQuality' | 'textSourceMode' | 'applyRegexDisplay' | 'stripStatusBrackets'>>,
    theme: MinimalLogThemePalette,
    urlCache: Map<string, string>,
    compressedCache: Map<string, string>
): Promise<{ blocks: NarrativeBlock[]; plainText: string; imageCount: number }> {
    const imgPreset = IMAGE_QUALITY_PRESETS[options.imageQuality];
    let text = selectTextSource(msg.data ?? '', options.textSourceMode);
    text = stripExcludedLogBlocks(text);
    if (options.stripStatusBrackets) {
        text = stripRpgStatusArtifacts(text);
    }

    const imageSlots: { rawSrc: string; alt?: string }[] = [];
    const reserveSlot = (rawSrc: string, alt?: string): string => {
        if (!options.includeImages || !rawSrc) return '';
        const idx = imageSlots.length;
        imageSlots.push({ rawSrc: rawSrc.trim(), alt });
        return `\n\n__RISU_IMG_SLOT_${idx}__\n\n`;
    };

    if (options.applyRegexDisplay) {
        // Optional full display render path (for bots whose text only appears via editdisplay regex)
        try {
            const cbsConditions: CbsConditions = {
                firstmsg: msg.index === -1,
                chatRole: msg.role,
            };
            const html = await ParseMarkdown(text, options.char, 'normal', msg.index, cbsConditions);
            if (typeof DOMParser !== 'undefined') {
                const doc = new DOMParser().parseFromString(html, 'text/html');
                // Strip non-content UI chrome (styles, scripts, controls, panels, status bars)
                doc.querySelectorAll('style,script,input,button,form,select,textarea,[risu-btn],[risu-form],[risu-ctrl],dialog:not([open])').forEach((el) => el.remove());
                doc.querySelectorAll('img').forEach((img) => {
                    const src = img.getAttribute('src') || '';
                    const w = parseInt(img.getAttribute('width') || '0', 10);
                    const cls = (img.getAttribute('class') || '').toLowerCase();
                    if (!src || (w > 0 && w < 48) || cls.includes('ico') || cls.includes('icon') || cls.includes('status-')) {
                        img.remove();
                        return;
                    }
                    const slot = reserveSlot(src, img.getAttribute('alt') || undefined);
                    img.replaceWith(doc.createTextNode(slot));
                });
                doc.querySelectorAll('br').forEach((br) => br.replaceWith(doc.createTextNode('\n')));
                doc.querySelectorAll('p,div,li,blockquote,h1,h2,h3,h4').forEach((el) => {
                    el.insertAdjacentText('afterend', '\n');
                });
                text = doc.body.textContent || '';
            }
        } catch {
            // Fall through to clean direct extraction
        }
    } else {
        // 1. Capture explicit RisuAI asset/inlay macros BEFORE CBS evaluation
        text = text.replace(/\{\{(?:img|image|asset|raw)::([^}]+?)\}\}/gi, (_m, name: string) => reserveSlot(name));
        text = text.replace(/\{\{(?:inlay|inlayed|inlayeddata)::([^}]+?)\}\}/gi, (_m, id: string) => reserveSlot(`inlay://${id.trim()}`));
        // 2. Capture Markdown images ![alt](url)
        text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt: string, url: string) => reserveSlot(url, alt || undefined));
        // 3. Capture HTML <img src="..."> tags (including RPG pipe syntax like <img src="Char|Bg|Fx">)
        text = text.replace(/<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi, (_m, src: string) => reserveSlot(src));

        // 4. Evaluate lightweight CBS ({{user}}, {{char}}, {{#if ...}}, variables)
        try {
            const cbsConditions: CbsConditions = {
                firstmsg: msg.index === -1,
                chatRole: msg.role,
            };
            text = risuChatParser(text, {
                chara: options.char,
                chatID: msg.index,
                cbsConditions,
            });
        } catch {}

        // 5. Re-capture any images introduced by CBS conditionals ({{#if ...}}<img ...>{{/if}})
        text = text.replace(/\{\{(?:img|image|asset|raw)::([^}]+?)\}\}/gi, (_m, name: string) => reserveSlot(name));
        text = text.replace(/\{\{(?:inlay|inlayed|inlayeddata)::([^}]+?)\}\}/gi, (_m, id: string) => reserveSlot(`inlay://${id.trim()}`));
        text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt: string, url: string) => reserveSlot(url, alt || undefined));
        text = text.replace(/<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi, (_m, src: string) => reserveSlot(src));

        if (options.stripStatusBrackets) {
            text = stripRpgStatusArtifacts(text);
        }

        // 6. Strip remaining HTML tags cleanly while preserving line breaks
        text = text
            .replace(/<(?:style|script|details|summary|button|input|textarea|select)[^>]*>[\s\S]*?<\/(?:style|script|details|summary|button|input|textarea|select)>/gi, '')
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<\/(?:p|div|li|blockquote|h[1-6]|tr)>/gi, '\n\n')
            .replace(/<hr\s*\/?>/gi, '\n\n---\n\n')
            .replace(/<[^>]+>/g, '');
    }

    text = decodeHtmlEntities(text).replace(/\r\n?/g, '\n');

    // Resolve and compress all image slots
    const resolvedSlotSrcs: (string | null)[] = new Array(imageSlots.length).fill(null);
    if (options.includeImages && imageSlots.length > 0) {
        for (let i = 0; i < imageSlots.length; i++) {
            const raw = await resolveUrlToDataUrl(imageSlots[i].rawSrc, options.char, urlCache);
            if (raw) {
                resolvedSlotSrcs[i] = await compressImageDataUrl(
                    raw,
                    { maxWidth: imgPreset.maxWidth, quality: imgPreset.quality, bgFill: theme.bg },
                    compressedCache
                );
            }
        }
    }

    // Parse clean paragraphs, blockquotes, horizontal rules, and image slots
    const blocks: NarrativeBlock[] = [];
    const plainLines: string[] = [];
    let imageCount = 0;

    // Split on double newlines into paragraphs; keep single newlines inside a paragraph as soft breaks
    const chunks = text.split(/\n{2,}/);
    for (const rawChunk of chunks) {
        const trimmedChunk = rawChunk.trim();
        if (!trimmedChunk) continue;

        // Check if chunk contains image slots interleaved with text
        const subParts = trimmedChunk.split(/(__RISU_IMG_SLOT_\d+__)/g);
        for (const sub of subParts) {
            const s = sub.trim();
            if (!s) continue;

            const slotMatch = s.match(/^__RISU_IMG_SLOT_(\d+)__$/);
            if (slotMatch) {
                const slotIdx = parseInt(slotMatch[1], 10);
                const src = resolvedSlotSrcs[slotIdx];
                if (src) {
                    blocks.push({ kind: 'img', src, alt: imageSlots[slotIdx]?.alt });
                    imageCount++;
                }
                continue;
            }

            if (/^(?:---+|\*\*\*+|___+)$/.test(s)) {
                blocks.push({ kind: 'hr' });
                plainLines.push('---');
                continue;
            }

            // Strip markdown heading prefixes cleanly (# Title -> Title)
            const lines = s.split('\n').map((l) => l.trim()).filter(Boolean);
            if (lines.length === 0) continue;

            if (lines.every((l) => l.startsWith('>'))) {
                const quoteText = lines.map((l) => l.replace(/^>\s?/, '')).join('\n').trim();
                if (quoteText) {
                    blocks.push({ kind: 'quote', text: quoteText });
                    plainLines.push(`> ${quoteText}`);
                }
                continue;
            }

            const cleanedLines = lines.map((l) => l.replace(/^#{1,6}\s+/, ''));
            const paraText = cleanedLines.join('\n');
            blocks.push({ kind: 'p', text: paraText });
            plainLines.push(paraText);
        }
    }

    return {
        blocks,
        plainText: plainLines.join('\n\n').trim(),
        imageCount,
    };
}

// ---------------------------------------------------------------------------
// Minimalist HTML Renderer (Zero Redundant Styles, Board-Safe Inline CSS)
// ---------------------------------------------------------------------------

function normalizeOptions(options: LogExportOptions) {
    return {
        char: options.char,
        chatName: options.chatName || 'Chat',
        title: (options.title ?? options.chatName ?? (options.char?.name || 'Chat Log')).trim() || 'Chat Log',
        subtitle: (options.subtitle ?? '').trim(),
        messages: options.messages,
        theme: MINIMAL_LOG_THEMES[options.theme ?? 'paper'] ?? MINIMAL_LOG_THEMES.paper,
        layout: options.layout ?? 'editorial',
        fontSizePx: Math.max(12, Math.min(20, Math.round(options.fontSizePx ?? 15))),
        lineHeight: Math.max(1.4, Math.min(2.3, Number(options.lineHeight ?? 1.85))),
        includeHeader: options.includeHeader ?? true,
        includeSpeakerNames: options.includeSpeakerNames ?? true,
        includeAvatars: options.includeAvatars ?? false,
        includeImages: options.includeImages ?? true,
        imageQuality: options.imageQuality ?? 'balanced',
        highlightDialogue: options.highlightDialogue ?? true,
        highlightThoughts: options.highlightThoughts ?? true,
        foldInDetails: options.foldInDetails ?? false,
        foldSummaryText: (options.foldSummaryText ?? '').trim(),
        textSourceMode: options.textSourceMode ?? 'auto',
        applyRegexDisplay: options.applyRegexDisplay ?? false,
        stripStatusBrackets: options.stripStatusBrackets ?? true,
        stripHtmlForText: options.stripHtmlForText ?? false,
        imageWidthPx: Math.max(420, Math.min(1200, options.imageWidthPx ?? 720)),
        pixelRatio: Math.max(1, Math.min(2, options.pixelRatio ?? 1.5)),
        onProgress: options.onProgress,
    };
}

function renderMessageHtml(
    msg: ExtractedMessage,
    norm: ReturnType<typeof normalizeOptions>,
    isFirstInPart: boolean
): string {
    const t = norm.theme;
    const isUser = msg.role === 'user';
    const inlineOpts = {
        highlightDialogue: norm.highlightDialogue,
        highlightThoughts: norm.highlightThoughts,
    };

    const bodyParts: string[] = [];

    if (norm.includeSpeakerNames) {
        const avatarTag = norm.includeAvatars && msg.avatarDataUrl
            ? `<img src="${msg.avatarDataUrl}" width="20" height="20" style="border-radius:50%;vertical-align:middle;margin-right:6px;object-fit:cover">`
            : '';
        bodyParts.push(
            `<div style="font-size:12px;font-weight:600;color:${isUser ? t.accent : t.muted};margin:0 0 6px;letter-spacing:.02em">${avatarTag}${escapeHtml(msg.speaker)}</div>`
        );
    }

    for (let i = 0; i < msg.blocks.length; i++) {
        const blk = msg.blocks[i];
        const isLast = i === msg.blocks.length - 1;
        if (blk.kind === 'img') {
            bodyParts.push(
                `<img src="${blk.src}"${blk.alt ? ` alt="${escapeHtml(blk.alt)}"` : ''} style="max-width:100%;height:auto;border-radius:6px;display:block;margin:${isLast ? '10px auto 0' : '10px auto 12px'}">`
            );
        } else if (blk.kind === 'hr') {
            bodyParts.push(`<hr style="border:0;border-top:1px solid ${t.rule};margin:14px 0">`);
        } else if (blk.kind === 'quote') {
            const htmlText = blk.text
                .split('\n')
                .map((line) => formatMinimalInlineText(line, t, inlineOpts))
                .join('<br>');
            bodyParts.push(
                `<div style="border-left:2px solid ${t.quoteBorder};padding-left:10px;color:${t.thought};margin:${isLast ? '0' : '0 0 11px'}">${htmlText}</div>`
            );
        } else {
            const htmlText = blk.text
                .split('\n')
                .map((line) => formatMinimalInlineText(line, t, inlineOpts))
                .join('<br>');
            bodyParts.push(
                `<p style="margin:${isLast ? '0' : '0 0 11px'}">${htmlText}</p>`
            );
        }
    }

    const inner = bodyParts.join('');
    if (!inner) return '';

    if (isUser) {
        if (norm.layout === 'card') {
            return `<div style="background:${t.userTint};padding:12px 14px;border-radius:8px;margin:${isFirstInPart ? '0 0 16px' : '16px 0'}">${inner}</div>`;
        }
        return `<div style="border-left:2px solid ${t.quoteBorder};padding-left:12px;margin:${isFirstInPart ? '0 0 16px' : '16px 0'}">${inner}</div>`;
    }

    const divider = !isFirstInPart
        ? `<hr style="border:0;border-top:1px solid ${t.rule};margin:18px 0">`
        : '';
    return `${divider}<div>${inner}</div>`;
}

function renderHeaderHtml(
    norm: ReturnType<typeof normalizeOptions>,
    partInfo?: { partNumber: number; totalParts: number; count: number }
): string {
    if (!norm.includeHeader) return '';
    const t = norm.theme;
    const partSuffix = partInfo && partInfo.totalParts > 1 ? ` (${partInfo.partNumber}/${partInfo.totalParts})` : '';
    const metaParts: string[] = [];
    if (norm.subtitle) metaParts.push(norm.subtitle);
    else if (norm.char?.name && norm.char.name !== norm.title) metaParts.push(norm.char.name);
    if (partInfo) metaParts.push(`${partInfo.count}턴`);
    const metaLine = metaParts.length > 0
        ? `<div style="font-size:12px;color:${t.muted};margin-top:4px">${escapeHtml(metaParts.join(' · '))}</div>`
        : '';
    return `<div style="padding-bottom:14px;margin-bottom:20px;border-bottom:1px solid ${t.rule}"><div style="font-size:19px;font-weight:700;color:${t.dialogue};letter-spacing:-.02em;line-height:1.35">${escapeHtml(norm.title + partSuffix)}</div>${metaLine}</div>`;
}

function wrapMinimalContainer(
    innerHtml: string,
    norm: ReturnType<typeof normalizeOptions>,
    partInfo?: { partNumber: number; totalParts: number; startTurnLabel: string; endTurnLabel: string }
): { inlineHtml: string; clipboardHtml: string; fullHtml: string } {
    const t = norm.theme;
    const rootStyle = `max-width:680px;margin:0 auto;padding:22px 18px;background:${t.bg};color:${t.text};font:${norm.fontSizePx}px/${norm.lineHeight} ${FONT_STACK};word-break:keep-all;box-sizing:border-box`;
    const core = minifyInlineHtml(`<div style="${rootStyle}">${innerHtml}</div>`);

    let inlineHtml = core;
    if (norm.foldInDetails) {
        const defaultLabel = partInfo && partInfo.totalParts > 1
            ? `${norm.title} (${partInfo.partNumber}/${partInfo.totalParts} · ${partInfo.startTurnLabel}~${partInfo.endTurnLabel})`
            : `${norm.title} 보기`;
        const summaryLabel = norm.foldSummaryText || defaultLabel;
        inlineHtml = minifyInlineHtml(
            `<details style="max-width:680px;margin:0 auto;border:1px solid ${t.rule};border-radius:8px;background:${t.bg};color:${t.text}"><summary style="cursor:pointer;padding:12px 16px;font:600 13px/1.4 ${FONT_STACK};color:${t.dialogue}">${escapeHtml(summaryLabel)}</summary>${core}</details>`
        );
    }

    // For rich clipboard paste, flatten <details> so editors that strip <details> still paste the full content cleanly
    const clipboardHtml = core;

    const fullHtml = `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(norm.title)}</title></head><body style="margin:0;padding:16px 10px;background:${t.bg}">${inlineHtml}</body></html>`;

    return { inlineHtml, clipboardHtml, fullHtml };
}

async function prepareExtractedMessages(options: LogExportOptions): Promise<{
    norm: ReturnType<typeof normalizeOptions>;
    extracted: ExtractedMessage[];
    totalImages: number;
    rawTextChars: number;
}> {
    const norm = normalizeOptions(options);
    if (norm.char && norm.char.type === 'character') {
        resetAssetsCache(norm.char.additionalAssets ?? [], norm.char.emotionImages, getModuleAssets());
    }

    const urlCache = new Map<string, string>();
    const compressedCache = new Map<string, string>();
    const userName = getUserName() || 'User';
    const charName = norm.char?.name || 'Character';

    let charAvatarDataUrl: string | null = null;
    let userAvatarDataUrl: string | null = null;

    if (norm.includeAvatars) {
        if (norm.char?.image) {
            const raw = await resolveUrlToDataUrl(norm.char.image, norm.char, urlCache);
            if (raw) {
                charAvatarDataUrl = await compressImageDataUrl(raw, { maxWidth: 56, quality: 0.68, squareSize: 56, bgFill: norm.theme.bg }, compressedCache);
            }
        }
        const userIcon = getUserIcon();
        if (userIcon) {
            const raw = await resolveUrlToDataUrl(userIcon, norm.char, urlCache);
            if (raw) {
                userAvatarDataUrl = await compressImageDataUrl(raw, { maxWidth: 56, quality: 0.68, squareSize: 56, bgFill: norm.theme.bg }, compressedCache);
            }
        }
    }

    const extracted: ExtractedMessage[] = [];
    let totalImages = 0;
    let rawTextChars = 0;
    const total = Math.max(1, norm.messages.length);

    for (let i = 0; i < norm.messages.length; i++) {
        const msg = norm.messages[i];
        norm.onProgress?.(
            Math.round(((i + 1) / total) * 75),
            `메시지 정리 중 (${i + 1}/${norm.messages.length})...`
        );

        const content = await extractMessageContent(
            msg,
            {
                char: norm.char,
                includeImages: norm.includeImages,
                imageQuality: norm.imageQuality,
                textSourceMode: norm.textSourceMode,
                applyRegexDisplay: norm.applyRegexDisplay,
                stripStatusBrackets: norm.stripStatusBrackets,
            },
            norm.theme,
            urlCache,
            compressedCache
        );

        if (content.blocks.length === 0) continue;

        const speaker = msg.role === 'user' ? userName : (msg.name || charName);
        totalImages += content.imageCount;
        rawTextChars += content.plainText.length;

        extracted.push({
            index: msg.index,
            role: msg.role,
            speaker,
            avatarDataUrl: msg.role === 'user' ? userAvatarDataUrl : charAvatarDataUrl,
            blocks: content.blocks,
            plainText: content.plainText,
            imageCount: content.imageCount,
        });
    }

    return { norm, extracted, totalImages, rawTextChars };
}

function getTurnLabel(msg: ExtractedMessage): string {
    return msg.index === -1 ? '첫 메시지' : `#${msg.index + 1}`;
}

function utf8SizeKb(s: string): number {
    return Math.max(1, Math.round((new TextEncoder().encode(s).byteLength / 1024) * 10) / 10);
}

// ---------------------------------------------------------------------------
// Public API — Plain Text, HTML Preview, Split Parts, Copy, Save, PNG
// ---------------------------------------------------------------------------

export async function buildPlainTextLog(options: LogExportOptions): Promise<string> {
    const { norm, extracted } = await prepareExtractedMessages({
        ...options,
        includeImages: false,
        includeAvatars: false,
    });

    const lines: string[] = [];
    if (norm.includeHeader) {
        lines.push(norm.title);
        if (norm.subtitle) lines.push(norm.subtitle);
        lines.push('─'.repeat(24));
        lines.push('');
    }

    for (let i = 0; i < extracted.length; i++) {
        const m = extracted[i];
        if (norm.includeSpeakerNames) {
            lines.push(`[${m.speaker}]`);
        }
        lines.push(m.plainText);
        if (i < extracted.length - 1) {
            lines.push('');
        }
    }

    return lines.join('\n').trim();
}

export async function buildHtmlLogPreview(options: LogExportOptions): Promise<HtmlPreviewResult> {
    const { norm, extracted, totalImages, rawTextChars } = await prepareExtractedMessages(options);
    const header = renderHeaderHtml(norm, { partNumber: 1, totalParts: 1, count: extracted.length });
    const body = extracted.map((m, idx) => renderMessageHtml(m, norm, idx === 0)).join('');
    const wrapped = wrapMinimalContainer(header + body, norm);

    return {
        fullHtml: wrapped.fullHtml,
        inlineHtml: wrapped.inlineHtml,
        clipboardHtml: wrapped.clipboardHtml,
        charCount: wrapped.inlineHtml.length,
        sizeKb: utf8SizeKb(wrapped.inlineHtml),
        rawTextChars,
        imageCount: totalImages,
    };
}

export async function buildSplitHtmlParts(
    options: LogExportOptions,
    splitMode: HtmlSplitMode = 'auto_60k'
): Promise<SplitHtmlPart[]> {
    const { norm, extracted } = await prepareExtractedMessages(options);
    if (extracted.length === 0) return [];

    // Pre-render each message once so we know its exact character count
    const renderedMsgs = extracted.map((m, idx) => ({
        msg: m,
        htmlFirst: renderMessageHtml(m, norm, true),
        htmlNext: renderMessageHtml(m, norm, false),
        plain: norm.includeSpeakerNames ? `[${m.speaker}]\n${m.plainText}` : m.plainText,
        origIdx: idx,
    }));

    const groups: (typeof renderedMsgs)[] = [];

    if (splitMode === 'none') {
        groups.push(renderedMsgs);
    } else if (splitMode === '1' || splitMode === '5' || splitMode === '10') {
        const perPart = parseInt(splitMode, 10);
        for (let i = 0; i < renderedMsgs.length; i += perPart) {
            groups.push(renderedMsgs.slice(i, i + perPart));
        }
    } else {
        // Character-limit-aware auto split (58,000 chars for 60K boards, 95,000 chars for 100K boards)
        const charLimit = splitMode === 'auto_100k' ? 95000 : 58000;
        const shellReserve = 600;
        let current: typeof renderedMsgs = [];
        let currentChars = shellReserve;

        for (const item of renderedMsgs) {
            const addedChars = current.length === 0 ? item.htmlFirst.length : item.htmlNext.length;
            if (current.length > 0 && currentChars + addedChars > charLimit) {
                groups.push(current);
                current = [item];
                currentChars = shellReserve + item.htmlFirst.length;
            } else {
                current.push(item);
                currentChars += addedChars;
            }
        }
        if (current.length > 0) groups.push(current);
    }

    const totalParts = groups.length;
    const parts: SplitHtmlPart[] = [];

    for (let gIdx = 0; gIdx < totalParts; gIdx++) {
        const grp = groups[gIdx];
        const partNumber = gIdx + 1;
        const startTurnLabel = getTurnLabel(grp[0].msg);
        const endTurnLabel = getTurnLabel(grp[grp.length - 1].msg);

        const header = renderHeaderHtml(norm, { partNumber, totalParts, count: grp.length });
        const body = grp.map((item, i) => (i === 0 ? item.htmlFirst : item.htmlNext)).join('');
        const wrapped = wrapMinimalContainer(header + body, norm, {
            partNumber,
            totalParts,
            startTurnLabel,
            endTurnLabel,
        });

        parts.push({
            partNumber,
            totalParts,
            messageCount: grp.length,
            startTurnLabel,
            endTurnLabel,
            inlineHtml: wrapped.inlineHtml,
            clipboardHtml: wrapped.clipboardHtml,
            fullHtml: wrapped.fullHtml,
            plainTextFallback: grp.map((it) => it.plain).join('\n\n'),
            charCount: wrapped.inlineHtml.length,
            sizeKb: utf8SizeKb(wrapped.inlineHtml),
        });
    }

    norm.onProgress?.(95, `HTML 최적화 완료 (${totalParts}개 파트)`);
    return parts;
}

export async function copyTextToClipboard(text: string, label = 'RisuAI Log'): Promise<CopyClipboardResult> {
    const plugin = getRisuNativePlugin();
    if (plugin) {
        try {
            const res = await plugin.copyTextToClipboard({ text, label });
            return { ok: !!res?.ok, reason: res?.reason };
        } catch (err) {
            console.error('[chatLogExporter] native copyTextToClipboard failed:', err);
            return { ok: false, reason: 'failed' };
        }
    }

    try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(text);
            return { ok: true };
        }
    } catch {}

    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.left = '-99999px';
        ta.style.top = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        let ok = false;
        try {
            ok = document.execCommand('copy');
        } finally {
            document.body.removeChild(ta);
        }
        return { ok };
    } catch {
        return { ok: false, reason: 'failed' };
    }
}

export async function copyHtmlToClipboard(
    html: string,
    plainText: string,
    label = 'RisuAI HTML Log'
): Promise<CopyClipboardResult> {
    const plugin = getRisuNativePlugin();
    if (plugin) {
        try {
            const res = await plugin.copyHtmlToClipboard({ html, plainText, label });
            return { ok: !!res?.ok, reason: res?.reason };
        } catch (err) {
            console.error('[chatLogExporter] native copyHtmlToClipboard failed:', err);
            return { ok: false, reason: 'failed' };
        }
    }

    try {
        if (navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof ClipboardItem !== 'undefined') {
            await navigator.clipboard.write([
                new ClipboardItem({
                    'text/html': new Blob([html], { type: 'text/html' }),
                    'text/plain': new Blob([plainText || html], { type: 'text/plain' }),
                }),
            ]);
            return { ok: true };
        }
    } catch {}

    try {
        const handler = (e: ClipboardEvent) => {
            if (!e.clipboardData) return;
            e.clipboardData.setData('text/html', html);
            e.clipboardData.setData('text/plain', plainText || html);
            e.preventDefault();
        };
        const ta = document.createElement('textarea');
        ta.value = ' ';
        ta.style.position = 'fixed';
        ta.style.left = '-99999px';
        ta.style.top = '0';
        document.body.appendChild(ta);
        ta.select();
        document.addEventListener('copy', handler);
        let ok = false;
        try {
            ok = document.execCommand('copy');
        } finally {
            document.removeEventListener('copy', handler);
            document.body.removeChild(ta);
        }
        return { ok };
    } catch {
        return { ok: false, reason: 'failed' };
    }
}

export async function copySplitHtmlPart(
    part: SplitHtmlPart,
    mode: 'copy' | 'copy_code',
    chatName: string
): Promise<void> {
    const label = `${chatName || 'RisuAI'} Log${part.totalParts > 1 ? ` (${part.partNumber}/${part.totalParts})` : ''}`;
    const res = mode === 'copy'
        ? await copyHtmlToClipboard(part.clipboardHtml, part.plainTextFallback, label)
        : await copyTextToClipboard(part.inlineHtml, label);

    if (!res.ok) {
        if (res.reason === 'too_large' || res.reason === 'truncated') {
            throw new Error(
                `파트 ${part.partNumber} 용량(${part.charCount.toLocaleString()}자 / ${part.sizeKb}KB)이 클립보드 한도를 초과했습니다. 분할 크기를 줄이거나 이미지 화질을 [초경량]으로 낮춰 주세요.`
            );
        }
        throw new Error(`파트 ${part.partNumber} 클립보드 복사에 실패했습니다.`);
    }
}

export async function saveSplitHtmlPart(part: SplitHtmlPart, chatName: string): Promise<void> {
    const base = sanitizeFileName(chatName);
    const suffix = part.totalParts > 1 ? `_part${part.partNumber}` : '';
    await downloadFile(`${base}_log${suffix}.html`, new TextEncoder().encode(part.fullHtml));
}

export async function exportLogAsText(options: LogExportOptions, mode: 'copy' | 'save'): Promise<void> {
    const text = await buildPlainTextLog(options);
    if (!text) {
        throw new Error('추출할 메시지 내용이 없습니다.');
    }
    if (mode === 'copy') {
        const res = await copyTextToClipboard(text, `${options.chatName || 'RisuAI'} Text Log`);
        if (!res.ok) throw new Error('텍스트 클립보드 복사에 실패했습니다.');
    } else {
        await downloadFile(`${sanitizeFileName(options.chatName)}_log.txt`, new TextEncoder().encode(text));
    }
}

export async function exportLogAsHtml(
    options: LogExportOptions,
    mode: 'copy' | 'copy_code' | 'save',
    splitMode: HtmlSplitMode = 'auto_60k'
): Promise<{ parts: SplitHtmlPart[] }> {
    if (mode === 'save') {
        const preview = await buildHtmlLogPreview(options);
        if (!preview.inlineHtml) throw new Error('추출할 메시지 내용이 없습니다.');
        options.onProgress?.(98, 'HTML 파일 저장 중...');
        await downloadFile(`${sanitizeFileName(options.chatName)}_log.html`, new TextEncoder().encode(preview.fullHtml));
        return { parts: [] };
    }

    const parts = await buildSplitHtmlParts(options, splitMode);
    if (parts.length === 0) {
        throw new Error('추출할 메시지 내용이 없습니다.');
    }
    options.onProgress?.(98, parts.length > 1 ? `파트 1/${parts.length} 복사 중...` : '클립보드에 복사 중...');
    await copySplitHtmlPart(parts[0], mode, options.chatName);
    return { parts };
}

// ---------------------------------------------------------------------------
// PNG Image Rendering (Uses Exact Same Minimalist HTML)
// ---------------------------------------------------------------------------

async function waitForImagesLoaded(container: HTMLElement): Promise<void> {
    const imgs = Array.from(container.querySelectorAll('img'));
    await Promise.all(
        imgs.map(
            (img) =>
                new Promise<void>((resolve) => {
                    if (img.complete && img.naturalWidth > 0) {
                        if (typeof img.decode === 'function') {
                            img.decode().catch(() => {}).finally(() => resolve());
                        } else {
                            resolve();
                        }
                        return;
                    }
                    const timer = setTimeout(() => resolve(), 4000);
                    const done = () => {
                        clearTimeout(timer);
                        resolve();
                    };
                    img.addEventListener('load', done, { once: true });
                    img.addEventListener('error', done, { once: true });
                })
        )
    );
}

function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
        canvas.toBlob(async (blob) => {
            if (!blob) {
                reject(new Error('PNG 인코딩에 실패했습니다.'));
                return;
            }
            resolve(new Uint8Array(await blob.arrayBuffer()));
        }, 'image/png');
    });
}

export async function exportLogAsPng(
    options: LogExportOptions,
    mode: 'copy' | 'save'
): Promise<{ partCount: number }> {
    const { norm, extracted } = await prepareExtractedMessages(options);
    if (extracted.length === 0) {
        throw new Error('추출할 메시지 내용이 없습니다.');
    }

    const widthPx = norm.imageWidthPx;
    const pixelRatio = norm.pixelRatio;
    const t = norm.theme;

    const host = document.createElement('div');
    host.style.position = 'fixed';
    host.style.left = '-99999px';
    host.style.top = '0';
    host.style.width = `${widthPx}px`;
    host.style.pointerEvents = 'none';
    host.style.zIndex = '-1';
    host.style.background = t.bg;

    const wrap = document.createElement('div');
    wrap.style.width = `${widthPx}px`;
    wrap.style.padding = '24px 22px 28px';
    wrap.style.background = t.bg;
    wrap.style.color = t.text;
    wrap.style.font = `${norm.fontSizePx}px/${norm.lineHeight} ${FONT_STACK}`;
    wrap.style.wordBreak = 'keep-all';
    wrap.style.boxSizing = 'border-box';
    host.appendChild(wrap);
    document.body.appendChild(host);

    const MAX_CANVAS_HEIGHT_PX = 9500;
    const maxCssHeightPerSlice = Math.floor(MAX_CANVAS_HEIGHT_PX / pixelRatio);

    try {
        const headerHtml = renderHeaderHtml(norm, { partNumber: 1, totalParts: 1, count: extracted.length });
        const slicesHtml: string[] = [];
        let currentItems: string[] = headerHtml ? [headerHtml] : [];
        wrap.innerHTML = headerHtml;
        await waitForImagesLoaded(wrap);
        let currentHeight = wrap.scrollHeight;

        for (let i = 0; i < extracted.length; i++) {
            const nodeHtml = renderMessageHtml(extracted[i], norm, currentItems.length === (headerHtml ? 1 : 0));
            const probe = document.createElement('div');
            probe.innerHTML = nodeHtml;
            wrap.appendChild(probe);
            await waitForImagesLoaded(probe);
            const h = probe.offsetHeight + 16;
            wrap.removeChild(probe);

            if (currentItems.length > 0 && currentHeight + h > maxCssHeightPerSlice && mode === 'save') {
                slicesHtml.push(currentItems.join(''));
                currentItems = [renderMessageHtml(extracted[i], norm, true)];
                currentHeight = h + 52;
            } else {
                currentItems.push(nodeHtml);
                currentHeight += h;
            }
        }
        if (currentItems.length > 0) slicesHtml.push(currentItems.join(''));

        let effectiveRatio = pixelRatio;
        if (mode === 'copy' && currentHeight * effectiveRatio > 11000) {
            effectiveRatio = Math.max(0.75, Math.min(effectiveRatio, 10000 / Math.max(1, currentHeight)));
        }

        const baseName = sanitizeFileName(norm.chatName);
        const totalSlices = slicesHtml.length;

        for (let sIdx = 0; sIdx < totalSlices; sIdx++) {
            const pct = 80 + Math.round(((sIdx + 1) / totalSlices) * 18);
            norm.onProgress?.(
                pct,
                totalSlices > 1 ? `PNG 렌더링 중 (${sIdx + 1}/${totalSlices})...` : 'PNG 이미지 렌더링 중...'
            );

            wrap.innerHTML = slicesHtml[sIdx];
            await waitForImagesLoaded(wrap);
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

            const canvas = await toCanvas(wrap, {
                width: widthPx,
                height: wrap.scrollHeight,
                pixelRatio: effectiveRatio,
                backgroundColor: t.bg,
                cacheBust: false,
                skipFonts: true,
            });
            const pngBytes = await canvasToPngBytes(canvas);

            if (mode === 'copy') {
                const plugin = getRisuNativePlugin();
                if (plugin) {
                    const res = await plugin.copyImageToClipboard({
                        dataBase64: uint8ToBase64(pngBytes),
                        fileName: `${baseName}_log.png`,
                    });
                    if (!res?.ok) throw new Error('안드로이드 클립보드 이미지 복사에 실패했습니다.');
                } else if (navigator.clipboard && typeof ClipboardItem !== 'undefined') {
                    const blob = new Blob([pngBytes as unknown as BlobPart], { type: 'image/png' });
                    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
                } else {
                    throw new Error('이 환경에서는 이미지 클립보드 복사를 지원하지 않습니다. PNG 저장을 이용해 주세요.');
                }
                return { partCount: 1 };
            } else {
                const suffix = totalSlices > 1 ? `_part${sIdx + 1}` : '';
                await downloadFile(`${baseName}_log${suffix}.png`, pngBytes);
            }
        }

        return { partCount: totalSlices };
    } finally {
        document.body.removeChild(host);
    }
}
