import { toCanvas } from 'html-to-image';
import { DBState } from '../stores.svelte';
import type { character, customscript, groupChat } from '../storage/database.svelte';
import { getDistance, resetAssetsCache, type CbsConditions } from '../parser/parser.svelte';
import { risuChatParser } from '../process/scripts';
import { downloadFile, readImage } from '../globalApi.svelte';
import { getInlayAsset } from '../process/files/inlays';
import { getModuleAssets, getModuleRegexScripts } from '../process/modules';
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
export type TurnFoldMode = 'folded' | 'open' | 'flat';
export type LogImageQuality = 'compact' | 'balanced' | 'high';
export type LogTextSourceMode = 'auto' | 'original' | 'gigatrans';
export type HtmlSplitMode = 'auto_60k' | 'auto_100k' | '1' | '5' | '10' | 'none';

export interface MinimalLogThemePalette {
    id: MinimalLogThemeId;
    label: string;
    bg: string;
    cardBg: string;
    userBg: string;
    text: string;
    dialogue: string;
    thought: string;
    muted: string;
    rule: string;
    accent: string;
    quoteBorder: string;
}

export const MINIMAL_LOG_THEMES: Record<MinimalLogThemeId, MinimalLogThemePalette> = {
    paper: {
        id: 'paper',
        label: '페이퍼',
        bg: '#fafaf9',
        cardBg: '#fff',
        userBg: '#f4f3f0',
        text: '#262626',
        dialogue: '#111',
        thought: '#737373',
        muted: '#8a8a8a',
        rule: '#e6e5e2',
        accent: '#404040',
        quoteBorder: '#d4d4d4',
    },
    ink: {
        id: 'ink',
        label: '잉크 다크',
        bg: '#141416',
        cardBg: '#19191d',
        userBg: '#202026',
        text: '#d4d4d8',
        dialogue: '#fafafa',
        thought: '#8e8e96',
        muted: '#71717a',
        rule: '#2a2a30',
        accent: '#a1a1aa',
        quoteBorder: '#3f3f46',
    },
    warm: {
        id: 'warm',
        label: '아이보리',
        bg: '#f7f4ee',
        cardBg: '#fbf9f5',
        userBg: '#f0ebe1',
        text: '#2e2a25',
        dialogue: '#171411',
        thought: '#7a7267',
        muted: '#8c8377',
        rule: '#e6dfd3',
        accent: '#5c5246',
        quoteBorder: '#d5cbb9',
    },
    slate: {
        id: 'slate',
        label: '미스트',
        bg: '#f4f6f9',
        cardBg: '#fff',
        userBg: '#ebf0f6',
        text: '#334155',
        dialogue: '#0f172a',
        thought: '#64748b',
        muted: '#94a3b8',
        rule: '#e2e8f0',
        accent: '#475569',
        quoteBorder: '#cbd5e1',
    },
};

export interface LogExportOptions {
    char: character | groupChat;
    chatName?: string; // used ONLY for download file names, NEVER rendered inside log content
    messages: LogExportMessageItem[];
    theme?: MinimalLogThemeId;
    foldMode?: TurnFoldMode;
    fontSizePx?: number;
    lineHeight?: number;
    includeSpeakerNames?: boolean;
    includeTurnNumber?: boolean;
    includeAvatars?: boolean;
    includeImages?: boolean;
    imageQuality?: LogImageQuality;
    highlightDialogue?: boolean;
    highlightThoughts?: boolean;
    textSourceMode?: LogTextSourceMode;
    stripStatusBrackets?: boolean;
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
    charCount: number;
    sizeKb: number;
    rawTextChars: number;
    imageCount: number;
}

const FONT_STACK = `-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo','Malgun Gothic',sans-serif`;

const IMAGE_QUALITY_PRESETS: Record<LogImageQuality, { maxWidth: number; quality: number }> = {
    compact: { maxWidth: 360, quality: 0.58 },
    balanced: { maxWidth: 480, quality: 0.74 },
    high: { maxWidth: 720, quality: 0.85 },
};

// ---------------------------------------------------------------------------
// Text Filtering & HTML Helpers
// ---------------------------------------------------------------------------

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
        if (blocks.length > 0) return blocks.join('\n\n');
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
// Comprehensive Asset Index & Resolution (Direct + Regex + Emotion + Inlay)
// ---------------------------------------------------------------------------

interface AssetLookupIndex {
    exact: Map<string, string>;
    noExt: Map<string, string>;
    normalized: Map<string, string>;
    entries: { lower: string; noExt: string; path: string }[];
    imageRegexes: customscript[];
}

function normalizeAssetKey(s: string): string {
    return s.toLowerCase().replace(/\.[a-z0-9]{2,5}$/, '').replace(/[\s\-_]+/g, '');
}

function isUiChromeAssetName(name: string): boolean {
    const l = name.toLowerCase();
    return (
        l.startsWith('asset_status_') ||
        l.startsWith('asset_header_') ||
        l.startsWith('asset_season_') ||
        l.startsWith('asset_icon_') ||
        l.startsWith('ui_')
    );
}

function buildAssetLookupIndex(char?: character | groupChat): AssetLookupIndex {
    const exact = new Map<string, string>();
    const noExt = new Map<string, string>();
    const normalized = new Map<string, string>();
    const entries: { lower: string; noExt: string; path: string }[] = [];

    const addEntry = (rawName: string, path: string) => {
        if (!rawName || !path) return;
        const lower = rawName.trim().toLowerCase();
        if (!lower) return;
        const stripped = lower.replace(/\.[a-z0-9]{2,5}$/, '');
        const norm = normalizeAssetKey(lower);
        if (!exact.has(lower)) exact.set(lower, path);
        if (stripped && !noExt.has(stripped)) noExt.set(stripped, path);
        if (norm && !normalized.has(norm)) normalized.set(norm, path);
        entries.push({ lower, noExt: stripped, path });
    };

    if (char && char.type !== 'group') {
        for (const a of char.additionalAssets ?? []) {
            if (a && a[0] && a[1]) addEntry(a[0], a[1]);
        }
        for (const a of char.emotionImages ?? []) {
            if (a && a[0] && a[1]) addEntry(a[0], a[1]);
        }
    }
    for (const a of getModuleAssets()) {
        if (a && a[0] && a[1]) addEntry(a[0], a[1]);
    }

    // Collect editdisplay regexes that convert custom tags into image/asset output
    // while strictly skipping giant UI panels / status bars / preset overlays.
    const allScripts: customscript[] = [
        ...(DBState.db?.presetRegex ?? []),
        ...(char && char.type !== 'group' ? (char.customscript ?? []) : []),
        ...getModuleRegexScripts(),
    ];
    const imageRegexes = allScripts.filter((s) => {
        if (!s || s.type !== 'editdisplay' || !s.in || !s.out) return false;
        if (s.out.length > 15000) return false; // skip giant UI panels / preset screens
        const lowerOut = s.out.toLowerCase();
        if (
            lowerOut.includes('status-tablet') ||
            lowerOut.includes('ps-root') ||
            lowerOut.includes('panel-page') ||
            lowerOut.includes('skill-check') ||
            lowerOut.includes('dice-board')
        ) {
            return false;
        }
        return /\{\{(?:img|image|asset|raw|emotion|bg)::|<img\b|background-image\s*:/i.test(s.out);
    });

    return { exact, noExt, normalized, entries, imageRegexes };
}

function lookupInIndex(rawName: string, index: AssetLookupIndex): string | null {
    if (!rawName || rawName.length > 240 || rawName.includes('://') || rawName.startsWith('data:')) {
        return null;
    }
    const cleaned = decodeURIComponentSafe(rawName).trim().toLowerCase();
    if (!cleaned || cleaned === 'none' || cleaned === 'null') return null;

    const exactHit = index.exact.get(cleaned);
    if (exactHit) return exactHit;

    const stripped = cleaned.replace(/\.[a-z0-9]{2,5}$/, '');
    const noExtHit = index.noExt.get(stripped);
    if (noExtHit) return noExtHit;

    const normHit = index.normalized.get(normalizeAssetKey(cleaned));
    if (normHit) return normHit;

    // Prefix match (e.g. "Renee_Nun_smoking" -> "renee_nun_smoking_1.webp")
    for (const e of index.entries) {
        if (e.noExt.startsWith(stripped + '_') || e.noExt.startsWith(stripped + '-')) {
            return e.path;
        }
    }

    // Fuzzy edit distance match
    if (stripped.length >= 3) {
        const prefix = stripped.split(/[_\-\s]/)[0] || stripped.slice(0, 3);
        let bestDist = 1000;
        let bestPath: string | null = null;
        for (const e of index.entries) {
            if (prefix.length >= 3 && !e.noExt.startsWith(prefix)) continue;
            const d = getDistance(stripped, e.noExt);
            if (d < bestDist) {
                bestDist = d;
                bestPath = e.path;
            }
        }
        if (bestPath && bestDist <= Math.max(2, Math.floor(stripped.length * 0.3))) {
            return bestPath;
        }
    }

    return null;
}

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

async function resolveAssetCandidateToDataUrl(
    rawUrl: string,
    index: AssetLookupIndex,
    cache: Map<string, string>
): Promise<string | null> {
    if (!rawUrl) return null;
    const trimmed = rawUrl.trim().replace(/^["']|["']$/g, '');
    if (!trimmed) return null;
    if (trimmed.startsWith('data:image/')) return trimmed;
    if (cache.has(trimmed)) return cache.get(trimmed)!;

    // 1. Inlay ID
    if (trimmed.startsWith('inlay://')) {
        try {
            const inlay = await getInlayAsset(trimmed.slice('inlay://'.length));
            if (inlay?.data) {
                const du = inlay.data.startsWith('data:')
                    ? inlay.data
                    : `data:${inlay.type === 'image' ? 'image/png' : 'application/octet-stream'};base64,${inlay.data}`;
                cache.set(trimmed, du);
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

    // 3. Direct storage path (assets/...)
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

    // 4. Bare asset name or pipe-delimited composite tag (e.g. "Renee_Nun_smoking|Monastery_Office_1|None")
    if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://') && !trimmed.startsWith('blob:') && !trimmed.startsWith('/')) {
        const candidates = trimmed.includes('|')
            ? trimmed.split('|').map((s) => s.trim()).filter((s) => s && s.toLowerCase() !== 'none')
            : [trimmed];

        for (const cand of candidates) {
            if (isUiChromeAssetName(cand)) continue;
            const matchedPath = lookupInIndex(cand, index);
            if (matchedPath) {
                try {
                    const imgBytes = await readImage(matchedPath);
                    if (imgBytes && imgBytes.byteLength > 0 && isLikelyImagePayload(imgBytes)) {
                        const du = bytesToDataUrl(imgBytes, undefined, matchedPath);
                        cache.set(trimmed, du);
                        return du;
                    }
                } catch {}
            }
        }
        try {
            const imgBytes = await readImage(trimmed);
            if (imgBytes && imgBytes.byteLength > 0 && isLikelyImagePayload(imgBytes)) {
                const du = bytesToDataUrl(imgBytes, undefined, trimmed);
                cache.set(trimmed, du);
                return du;
            }
        } catch {}
    }

    // 5. External http(s) or blob URL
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
 * Extracts image asset names produced by a custom image-display regex match (e.g. [IMG:smile],
 * <img src="Char|Bg|Fx">, <scene:forest>, etc.) without importing bloated status/panel HTML.
 */
function extractImageNamesFromRegexReplacement(replacementHtml: string): string[] {
    const found: string[] = [];
    const seen = new Set<string>();
    const pushName = (raw: string) => {
        const cleaned = raw.trim().replace(/^["']|["']$/g, '');
        if (!cleaned || cleaned.includes('{{') || isUiChromeAssetName(cleaned)) return;
        if (!seen.has(cleaned)) {
            seen.add(cleaned);
            found.push(cleaned);
        }
    };

    // Prioritize foreground <img> assets before CSS background-image
    replacementHtml.replace(/<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi, (_m, src: string) => {
        const macro = src.match(/^\{\{(?:raw|img|image|asset|emotion|bg)::([^}]+?)\}\}$/i);
        pushName(macro ? macro[1] : src);
        return '';
    });
    replacementHtml.replace(/\{\{(?:img|image|asset|emotion|raw)::([^}]+?)\}\}/gi, (_m, name: string) => {
        pushName(name);
        return '';
    });
    if (found.length === 0) {
        replacementHtml.replace(/background-image\s*:\s*url\(([^)]+)\)/gi, (_m, urlVal: string) => {
            const inner = urlVal.trim().replace(/^["']|["']$/g, '');
            const macro = inner.match(/^\{\{(?:raw|img|image|asset|bg)::([^}]+?)\}\}$/i);
            pushName(macro ? macro[1] : inner);
            return '';
        });
    }
    return found;
}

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
            el.onload = () => { clearTimeout(timer); resolve(el); };
            el.onerror = () => { clearTimeout(timer); resolve(null); };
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
            const sy = Math.floor((img.naturalHeight - side) * 0.25);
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
// Clean Narrative & Inline Formatting Tokenizer
// ---------------------------------------------------------------------------

interface ExtractedMessage {
    index: number;
    turnSeq: number;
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

export function formatMinimalInlineText(
    rawText: string,
    theme: MinimalLogThemePalette,
    opts: { highlightDialogue: boolean; highlightThoughts: boolean }
): string {
    if (!rawText) return '';

    const parts: string[] = [];
    const tokenRe = /(\*\*[^*\n]+?\*\*|__[^_\n]+?__|“[^”\n]+?”|"[^"\n]+?"|「[^」\n]+?」|『[^』\n]+?』|‘[^’\n]+?’|(?<![A-Za-z0-9])'[^'\n]+?'(?![A-Za-z0-9])|\*[^*\n]+?\*)/g;

    let lastIdx = 0;
    let match: RegExpExecArray | null;
    while ((match = tokenRe.exec(rawText)) !== null) {
        if (match.index > lastIdx) {
            parts.push(escapeHtml(rawText.slice(lastIdx, match.index)));
        }
        const tok = match[0];
        if ((tok.startsWith('**') && tok.endsWith('**')) || (tok.startsWith('__') && tok.endsWith('__'))) {
            parts.push(`<b>${escapeHtml(tok.slice(2, -2))}</b>`);
        } else if (tok.startsWith('“') || tok.startsWith('"') || tok.startsWith('「') || tok.startsWith('『')) {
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

export function minifyInlineHtml(html: string): string {
    return html
        .replace(/>\s+</g, '><')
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
        .replace(/<(?:p|div|span)(?:\s+style="[^"]*")?><\/(?:p|div|span)>/g, '')
        .trim();
}

async function extractMessageContent(
    msg: LogExportMessageItem,
    options: Required<Pick<LogExportOptions, 'char' | 'includeImages' | 'imageQuality' | 'textSourceMode' | 'stripStatusBrackets'>>,
    theme: MinimalLogThemePalette,
    assetIndex: AssetLookupIndex,
    urlCache: Map<string, string>,
    compressedCache: Map<string, string>
): Promise<{ blocks: NarrativeBlock[]; plainText: string; imageCount: number }> {
    const imgPreset = IMAGE_QUALITY_PRESETS[options.imageQuality];
    let text = selectTextSource(msg.data ?? '', options.textSourceMode);
    text = stripExcludedLogBlocks(text);

    // 1. Evaluate lightweight CBS FIRST so conditionals ({{#if_pure ...}}<img ...>{{/if}}) resolve accurately
    const cbsConditions: CbsConditions = {
        firstmsg: msg.index === -1,
        chatRole: msg.role,
    };
    try {
        text = risuChatParser(text, {
            chara: options.char,
            chatID: msg.index,
            cbsConditions,
        });
    } catch {}

    const imageSlots: { candidates: string[]; alt?: string }[] = [];
    const reserveSlot = (candidates: string[], alt?: string): string => {
        if (!options.includeImages || candidates.length === 0) return '';
        const cleaned = candidates.map((c) => c.trim()).filter((c) => c && !isUiChromeAssetName(c));
        if (cleaned.length === 0) return '';
        const idx = imageSlots.length;
        imageSlots.push({ candidates: cleaned, alt });
        return `\n\n__RISU_IMG_SLOT_${idx}__\n\n`;
    };

    // 2. Apply ONLY image-producing editdisplay regexes so custom bot image syntax (like [IMG:x],
    //    <scene:y>, <img src="Char|Bg|Fx">) resolves cleanly to real character/module asset names
    if (options.includeImages && assetIndex.imageRegexes.length > 0) {
        for (const script of assetIndex.imageRegexes) {
            try {
                let flags = script.ableFlag ? (script.flag || 'g') : 'g';
                flags = flags.replace(/<[^>]+>/g, '').replace(/[^dgimsuvy]/g, '');
                if (!flags.includes('g')) flags += 'g';
                const re = new RegExp(script.in, flags);
                if (!re.test(text)) continue;
                re.lastIndex = 0;
                const outTemplate = script.out.replaceAll('$n', '\n');
                text = text.replace(re, (...args) => {
                    const fullMatch = String(args[0] ?? '');
                    const replaced = fullMatch.replace(new RegExp(script.in, flags.replace('g', '')), outTemplate);
                    let evaluated = replaced;
                    try {
                        evaluated = risuChatParser(replaced, {
                            chara: options.char,
                            chatID: msg.index,
                            cbsConditions,
                        });
                    } catch {}
                    const imgNames = extractImageNamesFromRegexReplacement(evaluated);
                    if (imgNames.length > 0) {
                        return reserveSlot(imgNames);
                    }
                    return fullMatch;
                });
            } catch {}
        }
    }

    // 3. Capture all remaining standard image & asset syntaxes in place
    text = text.replace(/\{\{(?:img|image|asset|emotion|bg|raw)::([^}]+?)\}\}/gi, (_m, name: string) =>
        reserveSlot([name])
    );
    text = text.replace(/\{\{(?:inlay|inlayed|inlayeddata)::([^}]+?)\}\}/gi, (_m, id: string) =>
        reserveSlot([`inlay://${id.trim()}`])
    );
    text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt: string, url: string) =>
        reserveSlot([url], alt || undefined)
    );
    text = text.replace(/<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi, (_m, src: string) =>
        reserveSlot([src])
    );
    text = text.replace(/<(?:img|image|pic)\s*(?:=|::?)\s*["']?([^"'>\n]+?)["']?\s*\/?>/gi, (_m, name: string) =>
        reserveSlot([name])
    );

    if (options.stripStatusBrackets) {
        text = stripRpgStatusArtifacts(text);
    }

    // 4. Clean remaining HTML tags while preserving line breaks
    text = text
        .replace(/<(?:style|script|details|summary|button|input|textarea|select)[^>]*>[\s\S]*?<\/(?:style|script|details|summary|button|input|textarea|select)>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|li|blockquote|h[1-6]|tr)>/gi, '\n\n')
        .replace(/<hr\s*\/?>/gi, '\n\n---\n\n')
        .replace(/<[^>]+>/g, '');

    text = decodeHtmlEntities(text).replace(/\r\n?/g, '\n');

    // 5. Resolve and JPEG-compress all captured image slots
    const resolvedSlotSrcs: (string | null)[] = new Array(imageSlots.length).fill(null);
    if (options.includeImages && imageSlots.length > 0) {
        for (let i = 0; i < imageSlots.length; i++) {
            for (const cand of imageSlots[i].candidates) {
                const raw = await resolveAssetCandidateToDataUrl(cand, assetIndex, urlCache);
                if (raw) {
                    resolvedSlotSrcs[i] = await compressImageDataUrl(
                        raw,
                        { maxWidth: imgPreset.maxWidth, quality: imgPreset.quality, bgFill: theme.cardBg },
                        compressedCache
                    );
                    break;
                }
            }
        }
    }

    // 6. Build clean narrative blocks
    const blocks: NarrativeBlock[] = [];
    const plainLines: string[] = [];
    let imageCount = 0;

    const chunks = text.split(/\n{2,}/);
    for (const rawChunk of chunks) {
        const trimmedChunk = rawChunk.trim();
        if (!trimmedChunk) continue;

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

            const paraText = lines.map((l) => l.replace(/^#{1,6}\s+/, '')).join('\n');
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
// Minimalist Per-Turn Collapsible HTML Renderer (No Chat Name Banner!)
// ---------------------------------------------------------------------------

function normalizeOptions(options: LogExportOptions) {
    return {
        char: options.char,
        chatName: options.chatName || options.char?.name || 'risu_log',
        messages: options.messages,
        theme: MINIMAL_LOG_THEMES[options.theme ?? 'paper'] ?? MINIMAL_LOG_THEMES.paper,
        foldMode: options.foldMode ?? 'folded',
        fontSizePx: Math.max(12, Math.min(20, Math.round(options.fontSizePx ?? 15))),
        lineHeight: Math.max(1.4, Math.min(2.3, Number(options.lineHeight ?? 1.85))),
        includeSpeakerNames: options.includeSpeakerNames ?? true,
        includeTurnNumber: options.includeTurnNumber ?? true,
        includeAvatars: options.includeAvatars ?? false,
        includeImages: options.includeImages ?? true,
        imageQuality: options.imageQuality ?? 'balanced',
        highlightDialogue: options.highlightDialogue ?? true,
        highlightThoughts: options.highlightThoughts ?? true,
        textSourceMode: options.textSourceMode ?? 'auto',
        stripStatusBrackets: options.stripStatusBrackets ?? true,
        imageWidthPx: Math.max(420, Math.min(1200, options.imageWidthPx ?? 680)),
        pixelRatio: Math.max(1, Math.min(2, options.pixelRatio ?? 1.5)),
        onProgress: options.onProgress,
    };
}

function renderTurnInnerHtml(msg: ExtractedMessage, norm: ReturnType<typeof normalizeOptions>): string {
    const t = norm.theme;
    const inlineOpts = {
        highlightDialogue: norm.highlightDialogue,
        highlightThoughts: norm.highlightThoughts,
    };
    const parts: string[] = [];

    for (let i = 0; i < msg.blocks.length; i++) {
        const blk = msg.blocks[i];
        const isLast = i === msg.blocks.length - 1;
        if (blk.kind === 'img') {
            parts.push(
                `<img src="${blk.src}"${blk.alt ? ` alt="${escapeHtml(blk.alt)}"` : ''} style="max-width:100%;height:auto;border-radius:6px;display:block;margin:${isLast ? '10px auto 0' : '10px auto 12px'}">`
            );
        } else if (blk.kind === 'hr') {
            parts.push(`<hr style="border:0;border-top:1px solid ${t.rule};margin:14px 0">`);
        } else if (blk.kind === 'quote') {
            const htmlText = blk.text
                .split('\n')
                .map((line) => formatMinimalInlineText(line, t, inlineOpts))
                .join('<br>');
            parts.push(
                `<div style="border-left:2px solid ${t.quoteBorder};padding-left:10px;color:${t.thought};margin:${isLast ? '0' : '0 0 11px'}">${htmlText}</div>`
            );
        } else {
            const htmlText = blk.text
                .split('\n')
                .map((line) => formatMinimalInlineText(line, t, inlineOpts))
                .join('<br>');
            parts.push(`<p style="margin:${isLast ? '0' : '0 0 11px'}">${htmlText}</p>`);
        }
    }

    return parts.join('');
}

function renderTurnLabelHtml(msg: ExtractedMessage, norm: ReturnType<typeof normalizeOptions>): string {
    const avatarTag = norm.includeAvatars && msg.avatarDataUrl
        ? `<img src="${msg.avatarDataUrl}" width="18" height="18" style="border-radius:50%;vertical-align:middle;margin-right:6px;object-fit:cover">`
        : '';
    const numStr = norm.includeTurnNumber ? String(msg.turnSeq).padStart(2, '0') : '';
    const spkStr = norm.includeSpeakerNames ? escapeHtml(msg.speaker) : '';
    const labelText = [numStr, spkStr].filter(Boolean).join(' · ') || `#${msg.turnSeq}`;
    return `${avatarTag}${labelText}`;
}

function renderMessageHtml(
    msg: ExtractedMessage,
    norm: ReturnType<typeof normalizeOptions>,
    isLastInPart: boolean
): string {
    const t = norm.theme;
    const isUser = msg.role === 'user';
    const inner = renderTurnInnerHtml(msg, norm);
    if (!inner) return '';

    const label = renderTurnLabelHtml(msg, norm);
    const marginBottom = isLastInPart ? '0' : '10px';
    const boxBg = isUser ? t.userBg : t.cardBg;

    if (norm.foldMode === 'flat') {
        const header = (norm.includeSpeakerNames || norm.includeTurnNumber)
            ? `<div style="font-size:12px;font-weight:600;color:${isUser ? t.accent : t.muted};margin:0 0 8px;letter-spacing:.02em">${label}</div>`
            : '';
        return `<div style="margin:0 0 ${marginBottom};padding:14px 16px;border:1px solid ${t.rule};border-radius:8px;background:${boxBg}">${header}${inner}</div>`;
    }

    const openAttr = norm.foldMode === 'open' ? ' open' : '';
    return `<details${openAttr} style="margin:0 0 ${marginBottom};border:1px solid ${t.rule};border-radius:8px;background:${boxBg}"><summary style="cursor:pointer;padding:10px 14px;font-size:13px;font-weight:600;color:${isUser ? t.accent : t.muted};letter-spacing:.01em">${label}</summary><div style="padding:12px 14px 14px;border-top:1px solid ${t.rule}">${inner}</div></details>`;
}

function wrapMinimalContainer(
    bodyHtml: string,
    norm: ReturnType<typeof normalizeOptions>
): { inlineHtml: string; fullHtml: string } {
    const t = norm.theme;
    const rootStyle = `max-width:680px;margin:0 auto;padding:16px 14px;background:${t.bg};color:${t.text};font:${norm.fontSizePx}px/${norm.lineHeight} ${FONT_STACK};word-break:keep-all;box-sizing:border-box`;
    const inlineHtml = minifyInlineHtml(`<div style="${rootStyle}">${bodyHtml}</div>`);
    const fullHtml = `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:14px 10px;background:${t.bg}">${inlineHtml}</body></html>`;
    return { inlineHtml, fullHtml };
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

    const assetIndex = buildAssetLookupIndex(norm.char);
    const urlCache = new Map<string, string>();
    const compressedCache = new Map<string, string>();
    const userName = getUserName() || 'User';
    const charName = norm.char?.name || 'Character';

    let charAvatarDataUrl: string | null = null;
    let userAvatarDataUrl: string | null = null;

    if (norm.includeAvatars) {
        if (norm.char?.image) {
            const raw = await resolveAssetCandidateToDataUrl(norm.char.image, assetIndex, urlCache);
            if (raw) {
                charAvatarDataUrl = await compressImageDataUrl(raw, { maxWidth: 48, quality: 0.68, squareSize: 48, bgFill: norm.theme.cardBg }, compressedCache);
            }
        }
        const userIcon = getUserIcon();
        if (userIcon) {
            const raw = await resolveAssetCandidateToDataUrl(userIcon, assetIndex, urlCache);
            if (raw) {
                userAvatarDataUrl = await compressImageDataUrl(raw, { maxWidth: 48, quality: 0.68, squareSize: 48, bgFill: norm.theme.userBg }, compressedCache);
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
            `응답 정리 중 (${i + 1}/${norm.messages.length})...`
        );

        const content = await extractMessageContent(
            msg,
            {
                char: norm.char,
                includeImages: norm.includeImages,
                imageQuality: norm.imageQuality,
                textSourceMode: norm.textSourceMode,
                stripStatusBrackets: norm.stripStatusBrackets,
            },
            norm.theme,
            assetIndex,
            urlCache,
            compressedCache
        );

        if (content.blocks.length === 0) continue;

        const speaker = msg.role === 'user' ? userName : (msg.name || charName);
        totalImages += content.imageCount;
        rawTextChars += content.plainText.length;

        extracted.push({
            index: msg.index,
            turnSeq: extracted.length + 1,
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
// Public API — Plain Text, HTML Preview, Split Parts, Unified HTML Copy, PNG
// ---------------------------------------------------------------------------

export async function buildPlainTextLog(options: LogExportOptions): Promise<string> {
    const { norm, extracted } = await prepareExtractedMessages({
        ...options,
        includeImages: false,
        includeAvatars: false,
    });

    const lines: string[] = [];
    for (let i = 0; i < extracted.length; i++) {
        const m = extracted[i];
        if (norm.includeSpeakerNames || norm.includeTurnNumber) {
            const num = norm.includeTurnNumber ? String(m.turnSeq).padStart(2, '0') : '';
            const spk = norm.includeSpeakerNames ? m.speaker : '';
            const header = [num, spk].filter(Boolean).join(' · ');
            if (header) lines.push(`[${header}]`);
        }
        lines.push(m.plainText);
        if (i < extracted.length - 1) lines.push('');
    }
    return lines.join('\n').trim();
}

export async function buildHtmlLogPreview(options: LogExportOptions): Promise<HtmlPreviewResult> {
    const { norm, extracted, totalImages, rawTextChars } = await prepareExtractedMessages(options);
    const body = extracted.map((m, idx) => renderMessageHtml(m, norm, idx === extracted.length - 1)).join('');
    const wrapped = wrapMinimalContainer(body, norm);

    return {
        fullHtml: wrapped.fullHtml,
        inlineHtml: wrapped.inlineHtml,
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

    const renderedMsgs = extracted.map((m) => ({
        msg: m,
        htmlMid: renderMessageHtml(m, norm, false),
        htmlLast: renderMessageHtml(m, norm, true),
        plain: `[${String(m.turnSeq).padStart(2, '0')} · ${m.speaker}]\n${m.plainText}`,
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
        const charLimit = splitMode === 'auto_100k' ? 95000 : 58000;
        const shellReserve = 300;
        let current: typeof renderedMsgs = [];
        let currentChars = shellReserve;

        for (const item of renderedMsgs) {
            const addedChars = item.htmlMid.length;
            if (current.length > 0 && currentChars + addedChars > charLimit) {
                groups.push(current);
                current = [item];
                currentChars = shellReserve + addedChars;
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
        const body = grp.map((item, i) => (i === grp.length - 1 ? item.htmlLast : item.htmlMid)).join('');
        const wrapped = wrapMinimalContainer(body, norm);

        parts.push({
            partNumber,
            totalParts,
            messageCount: grp.length,
            startTurnLabel: getTurnLabel(grp[0].msg),
            endTurnLabel: getTurnLabel(grp[grp.length - 1].msg),
            inlineHtml: wrapped.inlineHtml,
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

/**
 * Unified HTML copy: puts rich HTML in `text/html` AND the clean inline HTML source in `text/plain`
 * so pasting into a rich editor pastes the formatted visual HTML (with <details> & images),
 * while pasting into a code/HTML-source editor pastes the exact minified HTML source cleanly.
 */
export async function copyHtmlToClipboard(
    html: string,
    label = 'RisuAI HTML Log'
): Promise<CopyClipboardResult> {
    const plugin = getRisuNativePlugin();
    if (plugin) {
        try {
            const res = await plugin.copyHtmlToClipboard({ html, plainText: html, label });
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
                    'text/plain': new Blob([html], { type: 'text/plain' }),
                }),
            ]);
            return { ok: true };
        }
    } catch {}

    try {
        const handler = (e: ClipboardEvent) => {
            if (!e.clipboardData) return;
            e.clipboardData.setData('text/html', html);
            e.clipboardData.setData('text/plain', html);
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

export async function copySplitHtmlPart(part: SplitHtmlPart, filePrefix = 'RisuAI'): Promise<void> {
    const label = `${filePrefix} Log${part.totalParts > 1 ? ` (${part.partNumber}/${part.totalParts})` : ''}`;
    const res = await copyHtmlToClipboard(part.inlineHtml, label);

    if (!res.ok) {
        if (res.reason === 'too_large' || res.reason === 'truncated') {
            throw new Error(
                `파트 ${part.partNumber} 용량(${part.charCount.toLocaleString()}자 / ${part.sizeKb}KB)이 클립보드 한도를 초과했습니다. 분할 크기를 줄이거나 이미지 화질을 [초경량]으로 낮춰 주세요.`
            );
        }
        throw new Error(`파트 ${part.partNumber} 클립보드 복사에 실패했습니다.`);
    }
}

export async function saveSplitHtmlPart(part: SplitHtmlPart, filePrefix = 'risu_log'): Promise<void> {
    const base = sanitizeFileName(filePrefix);
    const suffix = part.totalParts > 1 ? `_part${part.partNumber}` : '';
    await downloadFile(`${base}_log${suffix}.html`, new TextEncoder().encode(part.fullHtml));
}

export async function exportLogAsText(options: LogExportOptions, mode: 'copy' | 'save'): Promise<void> {
    const text = await buildPlainTextLog(options);
    if (!text) throw new Error('추출할 메시지 내용이 없습니다.');
    const base = sanitizeFileName(options.char?.name || options.chatName || 'risu_log');
    if (mode === 'copy') {
        const res = await copyTextToClipboard(text, `${base} Text Log`);
        if (!res.ok) throw new Error('텍스트 클립보드 복사에 실패했습니다.');
    } else {
        await downloadFile(`${base}_log.txt`, new TextEncoder().encode(text));
    }
}

export async function exportLogAsHtml(
    options: LogExportOptions,
    mode: 'copy' | 'save',
    splitMode: HtmlSplitMode = 'auto_60k'
): Promise<{ parts: SplitHtmlPart[] }> {
    const base = sanitizeFileName(options.char?.name || options.chatName || 'risu_log');
    if (mode === 'save') {
        const preview = await buildHtmlLogPreview(options);
        if (!preview.inlineHtml) throw new Error('추출할 메시지 내용이 없습니다.');
        options.onProgress?.(98, 'HTML 파일 저장 중...');
        await downloadFile(`${base}_log.html`, new TextEncoder().encode(preview.fullHtml));
        return { parts: [] };
    }

    const parts = await buildSplitHtmlParts(options, splitMode);
    if (parts.length === 0) throw new Error('추출할 메시지 내용이 없습니다.');
    options.onProgress?.(98, parts.length > 1 ? `파트 1/${parts.length} 복사 중...` : 'HTML 복사 중...');
    await copySplitHtmlPart(parts[0], base);
    return { parts };
}

// ---------------------------------------------------------------------------
// PNG Rendering (Automatically Renders Turns Expanded so Content is Visible)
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
                    const done = () => { clearTimeout(timer); resolve(); };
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
    // Render turns open in PNG so static image actually displays every response cleanly
    const { norm, extracted } = await prepareExtractedMessages({
        ...options,
        foldMode: options.foldMode === 'flat' ? 'flat' : 'open',
    });
    if (extracted.length === 0) throw new Error('추출할 메시지 내용이 없습니다.');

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
    wrap.style.padding = '18px 16px 22px';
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
        const slicesHtml: string[] = [];
        let currentItems: string[] = [];
        let currentHeight = 40;

        for (let i = 0; i < extracted.length; i++) {
            const nodeHtml = renderMessageHtml(extracted[i], norm, i === extracted.length - 1);
            const probe = document.createElement('div');
            probe.innerHTML = nodeHtml;
            wrap.appendChild(probe);
            await waitForImagesLoaded(probe);
            const h = probe.offsetHeight + 12;
            wrap.removeChild(probe);

            if (currentItems.length > 0 && currentHeight + h > maxCssHeightPerSlice && mode === 'save') {
                slicesHtml.push(currentItems.join(''));
                currentItems = [nodeHtml];
                currentHeight = h + 40;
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

        const baseName = sanitizeFileName(norm.char?.name || norm.chatName || 'risu_log');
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
