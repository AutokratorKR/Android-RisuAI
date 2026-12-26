import { toCanvas } from 'html-to-image';
import { DBState } from '../stores.svelte';
import type { character, customscript, groupChat } from '../storage/database.svelte';
import { getDistance, resetAssetsCache, type CbsConditions } from '../parser/parser.svelte';
import { risuChatParser } from '../process/scripts';
import { runLuaEditTrigger } from '../process/scriptings';
import { runTrigger } from '../process/triggers';
import { getCurrentChat } from '../storage/database.svelte';
import { downloadFile, getFileSrc, readImage } from '../globalApi.svelte';
import { getInlayAsset } from '../process/files/inlays';
import { getModuleAssets, getModuleRegexScripts, getModuleTriggers } from '../process/modules';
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
        bg: '#f7f7f5',
        cardBg: '#fcfcfb',
        userBg: '#efeee9',
        text: '#2d3138',
        dialogue: '#16243a',
        thought: '#647082',
        muted: '#697485',
        rule: '#e1dfd9',
        accent: '#354b6e',
        quoteBorder: '#c9c6bd',
    },
    ink: {
        id: 'ink',
        label: '잉크 다크',
        bg: '#16181d',
        cardBg: '#1d2027',
        userBg: '#242833',
        text: '#d7dce5',
        dialogue: '#f2f5fa',
        thought: '#98a3b6',
        muted: '#8b96aa',
        rule: '#2f3440',
        accent: '#9ec5fe',
        quoteBorder: '#475063',
    },
    warm: {
        id: 'warm',
        label: '아이보리',
        bg: '#f5f1e8',
        cardBg: '#faf7f0',
        userBg: '#ede6d8',
        text: '#3b332b',
        dialogue: '#231b14',
        thought: '#7b6f62',
        muted: '#7f7365',
        rule: '#e2dacb',
        accent: '#634d39',
        quoteBorder: '#cfc4b0',
    },
    slate: {
        id: 'slate',
        label: '미스트',
        bg: '#eef2f7',
        cardBg: '#f9fbfd',
        userBg: '#e4ebf3',
        text: '#2c3b4f',
        dialogue: '#142338',
        thought: '#5e7087',
        muted: '#66788e',
        rule: '#d8e1ec',
        accent: '#33527a',
        quoteBorder: '#bdc9d9',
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
    includeBotHeader?: boolean;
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

export interface CopyClipboardResult {
    ok: boolean;
    reason?: string;
}

export interface HtmlPreviewResult {
    fullHtml: string;
    inlineHtml: string;
    plainText: string;
    charCount: number;
    sizeKb: number;
    rawTextChars: number;
    imageCount: number;
}

const FONT_STACK = `-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo','Malgun Gothic',sans-serif`;

const IMAGE_QUALITY_PRESETS: Record<LogImageQuality, { maxWidth: number; quality: number }> = {
    compact: { maxWidth: 640, quality: 0.78 },
    balanced: { maxWidth: 900, quality: 0.86 },
    high: { maxWidth: 1280, quality: 0.92 },
};

/**
 * Locks text color against Arca Live / mobile WebView dark-mode forced white-text inversion.
 * `color:transparent` bypasses dark-mode text inverters while 0-blur `text-shadow:0 0 0 <hex>`
 * paints the exact crisp glyph color on both light and dark modes.
 */
function lockedTextColorCss(hex: string): string {
    return `color:transparent;text-shadow:0 0 0 ${hex}`;
}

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
        const outsideText = raw.replace(/<GigaTrans>([\s\S]*?)<\/GigaTrans>/gi, (_m, inner: string) => {
            const cleaned = inner.trim();
            if (cleaned) blocks.push(cleaned);
            return '\n';
        });
        if (blocks.length > 0) {
            const innerCombined = blocks.join('\n\n');
            // Preserve standalone asset/image tags placed outside <GigaTrans> if not already inside it
            const outerAssets: string[] = [];
            const assetTagRe = /<img\b[^>]*>|\{\{(?:img|image|asset|emotion|bg|raw|path|source|inlay|inlayed|inlayeddata)::[^}]+\}\}|!\[[^\]]*\]\([^)]+\)|<(?:img|image|pic)\s*(?:=|::?)\s*["']?[^"'>\n]+["']?\s*\/?>/gi;
            let m: RegExpExecArray | null;
            while ((m = assetTagRe.exec(outsideText)) !== null) {
                if (!innerCombined.includes(m[0])) {
                    outerAssets.push(m[0]);
                }
            }
            return outerAssets.length > 0
                ? `${outerAssets.join('\n')}\n\n${innerCombined}`
                : innerCombined;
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
// Comprehensive Asset Index & Resolution (Direct + Regex + Emotion + Inlay)
// ---------------------------------------------------------------------------

interface ParsedDisplayRegex {
    script: customscript;
    order: number;
    actions: string[];
    cleanFlags: string;
}

interface AssetLookupIndex {
    exact: Map<string, string>;
    noExt: Map<string, string>;
    normalized: Map<string, string>;
    entries: { lower: string; noExt: string; path: string }[];
    displayRegexes: ParsedDisplayRegex[];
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

    // Collect editdisplay regexes in exact RisuAI <order N> descending order so
    // display-only asset swaps, chained rules, styling, compositing, move_top/bottom,
    // and hiding all work identically to RisuAI — while skipping massive RPG HUD/panel overlays.
    const allScripts: customscript[] = [
        ...(DBState.db?.presetRegex ?? []),
        ...(char && char.type !== 'group' ? (char.customscript ?? []) : []),
        ...getModuleRegexScripts(),
    ];
    const displayRegexes: ParsedDisplayRegex[] = [];
    let orderChanged = false;

    for (const rawScript of allScripts) {
        if (!rawScript || rawScript.type !== 'editdisplay' || !rawScript.in) continue;
        const out = rawScript.out ?? '';
        if (out.length > 25000) continue; // skip giant 100KB+ UI panels / preset menus
        const lowerOut = out.toLowerCase();
        const isChromeUi =
            lowerOut.includes('status-tablet') ||
            lowerOut.includes('status-window') ||
            lowerOut.includes('status-hud') ||
            lowerOut.includes('ps-root') ||
            lowerOut.includes('panel-page') ||
            lowerOut.includes('skill-check') ||
            lowerOut.includes('dice-board') ||
            lowerOut.includes('quest-details') ||
            lowerOut.includes('custom-choice-button') ||
            lowerOut.includes('status-bar') ||
            lowerOut.includes('stat-panel');
        if (isChromeUi) continue;

        let order = 0;
        const actions: string[] = [];
        let rawFlag = rawScript.ableFlag ? (rawScript.flag || 'g') : 'g';
        if (rawScript.ableFlag && rawFlag.includes('<')) {
            rawFlag = rawFlag.replace(/<(.+?)>/g, (_m, inner: string) => {
                for (const item of inner.split(',').map((v) => v.trim()).filter(Boolean)) {
                    if (item.startsWith('order ')) {
                        order = parseInt(item.substring(6), 10) || 0;
                        orderChanged = true;
                    } else {
                        actions.push(item);
                    }
                }
                return '';
            });
        }
        const outNorm = out.replaceAll('$n', '\n');
        if (
            outNorm.startsWith('@@move_top') ||
            outNorm.startsWith('@@move_bottom') ||
            actions.includes('move_top') ||
            actions.includes('move_bottom')
        ) {
            rawFlag = rawFlag.replace('g', '');
        }
        let cleanFlags = rawFlag
            .trim()
            .replace(/[^dgimsuvy]/g, '')
            .split('')
            .filter((v, i, a) => a.indexOf(v) === i)
            .join('');
        if (!cleanFlags) cleanFlags = 'u';

        displayRegexes.push({
            script: rawScript,
            order,
            actions,
            cleanFlags,
        });
    }

    if (orderChanged) {
        displayRegexes.sort((a, b) => b.order - a.order);
    }

    return { exact, noExt, normalized, entries, displayRegexes };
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
    if (!stripped || stripped === 'none' || stripped === 'null' || stripped === 'empty') return null;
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

function toUint8Array(raw: unknown): Uint8Array | null {
    if (!raw) return null;
    if (raw instanceof Uint8Array) return raw;
    if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
    if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    return null;
}

async function readImageBytesSafe(path: string): Promise<Uint8Array | null> {
    try {
        const raw = await readImage(path);
        const bytes = toUint8Array(raw);
        if (bytes && bytes.byteLength > 0 && isLikelyImagePayload(bytes)) {
            return bytes;
        }
    } catch {}
    // Fallback via getFileSrc (handles Capacitor asset URL / Hub / SW paths)
    try {
        if (typeof getFileSrc === 'function') {
            const url = await getFileSrc(path);
            if (url) {
                if (url.startsWith('data:image/')) {
                    const base64Idx = url.indexOf('base64,');
                    if (base64Idx >= 0 && typeof atob === 'function') {
                        const bin = atob(url.slice(base64Idx + 7));
                        const arr = new Uint8Array(bin.length);
                        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
                        if (arr.byteLength > 0 && isLikelyImagePayload(arr)) return arr;
                    }
                } else {
                    const resp = await fetch(url);
                    if (resp.ok) {
                        const ct = resp.headers.get('content-type')?.split(';')[0]?.trim();
                        const buf = new Uint8Array(await resp.arrayBuffer());
                        if (isLikelyImagePayload(buf, ct)) return buf;
                    }
                }
            }
        }
    } catch {}
    return null;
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
                const imgBytes = await readImageBytesSafe(c);
                if (imgBytes) {
                    const du = bytesToDataUrl(imgBytes, undefined, c);
                    cache.set(trimmed, du);
                    return du;
                }
            }
        }
    }

    // 3. Direct storage path (assets/...)
    if (trimmed.startsWith('assets/') || trimmed.startsWith('assets\\')) {
        const imgBytes = await readImageBytesSafe(trimmed);
        if (imgBytes) {
            const du = bytesToDataUrl(imgBytes, undefined, trimmed);
            cache.set(trimmed, du);
            return du;
        }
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
                const imgBytes = await readImageBytesSafe(matchedPath);
                if (imgBytes) {
                    const du = bytesToDataUrl(imgBytes, undefined, matchedPath);
                    cache.set(trimmed, du);
                    return du;
                }
            }
        }
        const directBytes = await readImageBytesSafe(trimmed);
        if (directBytes) {
            const du = bytesToDataUrl(directBytes, undefined, trimmed);
            cache.set(trimmed, du);
            return du;
        }
        if (!trimmed.startsWith('assets/')) {
            const prefixedBytes = await readImageBytesSafe(`assets/${trimmed}`);
            if (prefixedBytes) {
                const du = bytesToDataUrl(prefixedBytes, undefined, `assets/${trimmed}`);
                cache.set(trimmed, du);
                return du;
            }
        }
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

type SceneFxKind = 'night' | 'dark' | 'firelight' | 'rain' | 'snow' | 'fog';

interface AssetDisplayStyle {
    hidden: boolean;
    bgRef: string | null;
    bgPosition?: string;
    filter?: string;
    flipX?: boolean;
    flipY?: boolean;
    rotateDeg?: number;
    opacity?: number;
    objectFit?: 'cover' | 'contain' | 'fill';
    objectPosition?: string;
    aspectRatio?: number;
    borderRadius?: string;
    maxWidthCss?: string;
    isAbsoluteOverlay?: boolean;
    sceneFx?: SceneFxKind | null;
}

interface ImageLayerSpec {
    candidates: string[];
    style: AssetDisplayStyle;
}

interface ImageSlotSpec {
    fgLayers: ImageLayerSpec[];
    bgCandidates: string[];
    containerStyle: AssetDisplayStyle;
    alt?: string;
}

const TRACKED_ASSET_CSS_PROPS = new Set([
    'display',
    'visibility',
    'opacity',
    'filter',
    'transform',
    'background',
    'background-image',
    'background-position',
    'background-size',
    'object-fit',
    'object-position',
    'aspect-ratio',
    'border-radius',
    'width',
    'max-width',
    'height',
    'max-height',
    'position',
]);

function unwrapAssetMacro(raw: string): string {
    const trimmed = (raw || '').trim().replace(/^["']|["']$/g, '');
    const macro = trimmed.match(/^\{\{(?:raw|path|source|img|image|asset|emotion|bg)::([^}]+?)\}\}$/i);
    return (macro ? macro[1] : trimmed).trim();
}

function extractUrlFromCssValue(cssVal: string): string | null {
    if (!cssVal) return null;
    const match = cssVal.match(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s]+))\s*\)/i);
    if (!match) return null;
    const raw = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (!raw || raw.startsWith('data:image/svg+xml')) return null;
    const unwrapped = unwrapAssetMacro(raw);
    if (!unwrapped || unwrapped.includes('{{') || isUiChromeAssetName(unwrapped)) return null;
    return unwrapped;
}

function parseCssDeclarations(cssText: string): Record<string, string> {
    const out: Record<string, string> = {};
    if (!cssText) return out;
    // Split on ';' outside parentheses/quotes
    let depth = 0;
    let quote: string | null = null;
    let start = 0;
    const parts: string[] = [];
    for (let i = 0; i < cssText.length; i++) {
        const ch = cssText[i];
        if (quote) {
            if (ch === quote && cssText[i - 1] !== '\\') quote = null;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
        } else if (ch === '(') {
            depth++;
        } else if (ch === ')' && depth > 0) {
            depth--;
        } else if (ch === ';' && depth === 0) {
            parts.push(cssText.slice(start, i));
            start = i + 1;
        }
    }
    if (start < cssText.length) parts.push(cssText.slice(start));

    for (const decl of parts) {
        const colon = decl.indexOf(':');
        if (colon <= 0) continue;
        const prop = decl.slice(0, colon).trim().toLowerCase();
        if (!TRACKED_ASSET_CSS_PROPS.has(prop)) continue;
        const val = decl.slice(colon + 1).replace(/!important/gi, '').trim();
        if (val) out[prop] = val;
    }
    return out;
}

function collectCssClassRules(html: string, backgroundHTML?: string): Map<string, Record<string, string>> {
    const map = new Map<string, Record<string, string>>();
    const ingestCss = (cssRaw: string) => {
        if (!cssRaw) return;
        // Strip comments & @keyframes blocks so static class rules stay clean
        const cleaned = cssRaw
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/@(?:-webkit-)?keyframes\b[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/gi, '');

        const ruleRe = /([^{}@;]+)\{([^{}]+)\}/g;
        let m: RegExpExecArray | null;
        while ((m = ruleRe.exec(cleaned)) !== null) {
            const selectorList = m[1];
            const decls = parseCssDeclarations(m[2]);
            if (Object.keys(decls).length === 0) continue;
            for (const sel of selectorList.split(',')) {
                const s = sel.trim();
                // Match simple single-class selectors (optionally prefixed with tag like img.foo or div.foo)
                const clsMatch = s.match(/^(?:[a-z0-9_-]+)?\.([A-Za-z0-9_-]+)$/);
                if (!clsMatch) continue;
                const clsName = clsMatch[1];
                const prev = map.get(clsName) ?? {};
                map.set(clsName, { ...prev, ...decls });
            }
        }
    };

    if (backgroundHTML && backgroundHTML.length < 150000) {
        backgroundHTML.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, css: string) => {
            ingestCss(css);
            return '';
        });
    }
    html.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, css: string) => {
        ingestCss(css);
        return '';
    });
    return map;
}

function detectSceneFxFromText(raw: string): SceneFxKind | null {
    if (!raw) return null;
    if (/\b(?:fx-Candlelight|nsfw-Firelight|fx-Firelight)\b/i.test(raw)) return 'firelight';
    if (/\b(?:fx-Night|nsfw-Night)\b/i.test(raw)) return 'night';
    if (/\b(?:fx-Dark)\b/i.test(raw)) return 'dark';
    if (/\b(?:weather-Rain|weather-HeavyRain|weather-Drizzle)\b/i.test(raw)) return 'rain';
    if (/\b(?:weather-Snow|weather-Blizzard)\b/i.test(raw)) return 'snow';
    if (/\b(?:weather-Fog)\b/i.test(raw)) return 'fog';
    return null;
}

function sanitizeCanvasFilter(rawFilter: string): string | undefined {
    if (!rawFilter || rawFilter === 'none') return undefined;
    const allowedRe = /(?:grayscale|sepia|brightness|contrast|saturate|hue-rotate|invert|blur)\([^)]*\)/gi;
    const parts = rawFilter.match(allowedRe);
    if (!parts || parts.length === 0) return undefined;
    return parts.join(' ');
}

function parseNumericPx(val?: string): number | null {
    if (!val) return null;
    const m = val.trim().match(/^(\d+(?:\.\d+)?)px$/i);
    if (!m) return null;
    const n = parseFloat(m[1]);
    return Number.isFinite(n) && n > 0 ? n : null;
}

function parseAspectRatioVal(val?: string): number | null {
    if (!val) return null;
    const frac = val.trim().match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
    if (frac) {
        const w = parseFloat(frac[1]);
        const h = parseFloat(frac[2]);
        if (w > 0 && h > 0) return w / h;
    }
    const single = val.trim().match(/^(\d+(?:\.\d+)?)$/);
    if (single) {
        const n = parseFloat(single[1]);
        if (n > 0.2 && n < 5) return n;
    }
    return null;
}

function parsePositionPair(pos?: string): [number, number] {
    if (!pos) return [0.5, 0.5];
    const tokens = pos.trim().toLowerCase().split(/\s+/);
    const toCoord = (tok: string | undefined, fallback: number): number => {
        if (!tok) return fallback;
        if (tok === 'left' || tok === 'top') return 0;
        if (tok === 'right' || tok === 'bottom') return 1;
        if (tok === 'center') return 0.5;
        if (tok.endsWith('%')) {
            const p = parseFloat(tok);
            if (Number.isFinite(p)) return Math.max(0, Math.min(1, p / 100));
        }
        return fallback;
    };
    const x = toCoord(tokens[0], 0.5);
    const y = toCoord(tokens[1], tokens[0] === 'top' ? 0 : tokens[0] === 'bottom' ? 1 : 0.5);
    return [x, y];
}

function parseDisplayStyleFromAttrs(
    attrs: string,
    classRules: Map<string, Record<string, string>>
): AssetDisplayStyle {
    const merged: Record<string, string> = {};
    const classMatch = attrs.match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const classStr = classMatch ? (classMatch[1] ?? classMatch[2] ?? '') : '';
    if (classStr) {
        for (const cls of classStr.split(/\s+/).filter(Boolean)) {
            const rule = classRules.get(cls);
            if (rule) Object.assign(merged, rule);
        }
    }

    const styleMatch = attrs.match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const inlineCss = styleMatch ? (styleMatch[1] ?? styleMatch[2] ?? '') : '';
    if (inlineCss) {
        Object.assign(merged, parseCssDeclarations(inlineCss));
    }

    const hasHiddenAttr = /(?:^|\s)hidden(?:\s|=|$)/i.test(attrs);
    const opacityNum = merged.opacity !== undefined ? parseFloat(merged.opacity) : undefined;
    const hidden =
        hasHiddenAttr ||
        merged.display?.toLowerCase() === 'none' ||
        merged.visibility?.toLowerCase() === 'hidden' ||
        (opacityNum !== undefined && Number.isFinite(opacityNum) && opacityNum <= 0.01);

    const bgRef =
        extractUrlFromCssValue(merged['background-image'] ?? '') ||
        extractUrlFromCssValue(merged.background ?? '');

    const filter = sanitizeCanvasFilter(merged.filter ?? '');

    let flipX = false;
    let flipY = false;
    let rotateDeg: number | undefined;
    const tf = merged.transform ?? '';
    if (tf) {
        if (/scaleX\(\s*-\s*1\s*\)/i.test(tf) || /scale\(\s*-\s*1(?:\s*,\s*1)?\s*\)/i.test(tf)) flipX = true;
        if (/scaleY\(\s*-\s*1\s*\)/i.test(tf) || /scale\(\s*1\s*,\s*-\s*1\s*\)/i.test(tf)) flipY = true;
        if (/scale\(\s*-\s*1\s*,\s*-\s*1\s*\)/i.test(tf)) { flipX = true; flipY = true; }
        const rot = tf.match(/rotate\(\s*(-?\d+(?:\.\d+)?)deg\s*\)/i);
        if (rot) {
            const deg = parseFloat(rot[1]);
            if (Number.isFinite(deg) && Math.abs(deg) > 0.1) rotateDeg = deg;
        }
    }

    const wPx = parseNumericPx(merged.width) ?? parseNumericPx(merged['max-width']);
    const hPx = parseNumericPx(merged.height) ?? parseNumericPx(merged['max-height']);
    let aspectRatio = parseAspectRatioVal(merged['aspect-ratio']) ?? undefined;
    if (!aspectRatio && wPx && hPx && wPx >= 48 && hPx >= 48) {
        const ratio = wPx / hPx;
        if (ratio >= 0.3 && ratio <= 3.5) aspectRatio = ratio;
    }

    const fitRaw = (merged['object-fit'] || '').toLowerCase();
    const objectFit = fitRaw === 'cover' || fitRaw === 'contain' || fitRaw === 'fill' ? fitRaw : undefined;
    const objectPosition = merged['object-position'] || merged['background-position'];

    let borderRadius: string | undefined;
    if (merged['border-radius']) {
        const br = merged['border-radius'].trim();
        if (/^[0-9.%px\s]+$/.test(br) && br.length <= 24) borderRadius = br;
    }

    let maxWidthCss: string | undefined;
    const rawW = (merged['max-width'] || merged.width || '').trim();
    if (/^\d+(?:\.\d+)?(?:px|%)$/.test(rawW)) {
        const num = parseFloat(rawW);
        if (rawW.endsWith('%') && num >= 20 && num < 100) maxWidthCss = rawW;
        else if (rawW.endsWith('px') && num >= 64 && num <= 640) maxWidthCss = rawW;
    }

    return {
        hidden,
        bgRef,
        bgPosition: merged['background-position'],
        filter,
        flipX: flipX || undefined,
        flipY: flipY || undefined,
        rotateDeg,
        opacity: opacityNum !== undefined && Number.isFinite(opacityNum) && opacityNum > 0.01 && opacityNum < 0.99 ? opacityNum : undefined,
        objectFit,
        objectPosition,
        aspectRatio,
        borderRadius,
        maxWidthCss,
        isAbsoluteOverlay: merged.position?.toLowerCase() === 'absolute' || undefined,
        sceneFx: detectSceneFxFromText(classStr),
    };
}

function hasVisualDisplayOverride(style: AssetDisplayStyle): boolean {
    return Boolean(
        style.bgRef ||
        style.filter ||
        style.flipX ||
        style.flipY ||
        style.rotateDeg ||
        style.opacity !== undefined ||
        style.aspectRatio !== undefined ||
        style.borderRadius ||
        style.maxWidthCss ||
        style.sceneFx
    );
}

function mergeDisplayStyles(outer: AssetDisplayStyle, inner: AssetDisplayStyle): AssetDisplayStyle {
    const filters = [outer.filter, inner.filter].filter(Boolean).join(' ') || undefined;
    const opacity =
        outer.opacity !== undefined && inner.opacity !== undefined
            ? outer.opacity * inner.opacity
            : (inner.opacity ?? outer.opacity);
    return {
        hidden: outer.hidden || inner.hidden,
        bgRef: outer.bgRef || inner.bgRef,
        bgPosition: inner.bgPosition || outer.bgPosition,
        filter: filters,
        flipX: (Boolean(outer.flipX) !== Boolean(inner.flipX)) || undefined,
        flipY: (Boolean(outer.flipY) !== Boolean(inner.flipY)) || undefined,
        rotateDeg: ((outer.rotateDeg ?? 0) + (inner.rotateDeg ?? 0)) || undefined,
        opacity,
        objectFit: inner.objectFit || outer.objectFit,
        objectPosition: inner.objectPosition || outer.objectPosition,
        aspectRatio: inner.aspectRatio ?? outer.aspectRatio,
        borderRadius: inner.borderRadius || outer.borderRadius,
        maxWidthCss: inner.maxWidthCss || outer.maxWidthCss,
        isAbsoluteOverlay: inner.isAbsoluteOverlay,
        sceneFx: inner.sceneFx || outer.sceneFx || null,
    };
}

/**
 * Finds the index immediately AFTER the matching closing tag for an opening tag whose `>` is at `openEndIdx`.
 */
function findBalancedCloseEnd(html: string, tagName: string, openEndIdx: number): number {
    const re = new RegExp(`<(\\/)?${tagName}\\b[^>]*>`, 'gi');
    re.lastIndex = openEndIdx;
    let depth = 1;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
        const isClose = Boolean(m[1]);
        const isSelfClosing = !isClose && m[0].endsWith('/>');
        if (isSelfClosing) continue;
        depth += isClose ? -1 : 1;
        if (depth === 0) return re.lastIndex;
    }
    return -1;
}

/**
 * Strips any hidden elements (display:none, visibility:hidden, opacity:0, hidden attribute)
 * set via inline styles or class rules from editdisplay regex/Lua scripts.
 */
function stripHiddenHtmlElements(html: string, classRules: Map<string, Record<string, string>>): string {
    let out = html;
    // 1. Strip hidden void <img> tags first
    out = out.replace(/<img\b([^>]*)>/gi, (full, attrs: string) => {
        const style = parseDisplayStyleFromAttrs(attrs, classRules);
        return style.hidden ? '' : full;
    });

    // 2. Strip hidden container blocks (div, figure, section, span, p)
    const openRe = /<(div|figure|section|span|p)\b([^>]*)>/gi;
    let cursor = 0;
    let result = '';
    while (cursor < out.length) {
        openRe.lastIndex = cursor;
        const m = openRe.exec(out);
        if (!m) {
            result += out.slice(cursor);
            break;
        }
        const tag = m[1].toLowerCase();
        const attrs = m[2] || '';
        const style = parseDisplayStyleFromAttrs(attrs, classRules);
        if (!style.hidden) {
            result += out.slice(cursor, m.index + m[0].length);
            cursor = m.index + m[0].length;
            continue;
        }
        const closeEnd = findBalancedCloseEnd(out, tag, m.index + m[0].length);
        if (closeEnd > 0) {
            result += out.slice(cursor, m.index);
            cursor = closeEnd;
        } else {
            result += out.slice(cursor, m.index);
            cursor = m.index + m[0].length;
        }
    }
    return result;
}

function loadHtmlImage(src: string): Promise<HTMLImageElement | null> {
    if (!src || typeof Image === 'undefined') return Promise.resolve(null);
    return new Promise((resolve) => {
        const el = new Image();
        const timer = setTimeout(() => resolve(null), 4000);
        el.onload = () => { clearTimeout(timer); resolve(el); };
        el.onerror = () => { clearTimeout(timer); resolve(null); };
        el.src = src;
    });
}

function applySceneFxOverlay(ctx: CanvasRenderingContext2D, w: number, h: number, fx?: SceneFxKind | null): void {
    if (!fx) return;
    ctx.save();
    if (fx === 'night') {
        ctx.fillStyle = 'rgba(18, 28, 62, 0.28)';
        ctx.fillRect(0, 0, w, h);
    } else if (fx === 'dark') {
        ctx.fillStyle = 'rgba(8, 10, 16, 0.38)';
        ctx.fillRect(0, 0, w, h);
    } else if (fx === 'firelight') {
        const g = ctx.createRadialGradient(w * 0.5, h * 0.65, w * 0.1, w * 0.5, h * 0.5, w * 0.8);
        g.addColorStop(0, 'rgba(255, 168, 76, 0.18)');
        g.addColorStop(1, 'rgba(28, 14, 6, 0.32)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
    } else if (fx === 'rain') {
        ctx.fillStyle = 'rgba(30, 48, 72, 0.18)';
        ctx.fillRect(0, 0, w, h);
    } else if (fx === 'snow' || fx === 'fog') {
        ctx.fillStyle = 'rgba(235, 242, 250, 0.18)';
        ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();
}

function drawTransformedImage(
    ctx: CanvasRenderingContext2D,
    img: HTMLImageElement,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
    style: AssetDisplayStyle,
    sx = 0,
    sy = 0,
    sw = img.naturalWidth,
    sh = img.naturalHeight
): void {
    ctx.save();
    if (style.opacity !== undefined) ctx.globalAlpha = style.opacity;
    if (style.filter && 'filter' in ctx) {
        try {
            ctx.filter = style.filter;
        } catch {}
    }
    if (style.flipX || style.flipY || style.rotateDeg) {
        ctx.translate(dx + dw / 2, dy + dh / 2);
        if (style.rotateDeg) ctx.rotate((style.rotateDeg * Math.PI) / 180);
        ctx.scale(style.flipX ? -1 : 1, style.flipY ? -1 : 1);
        ctx.drawImage(img, sx, sy, sw, sh, -dw / 2, -dh / 2, dw, dh);
    } else {
        ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
    }
    ctx.restore();
}

function buildImgExtraCss(style: AssetDisplayStyle, isBakedOnCanvas: boolean): string {
    const parts: string[] = [];
    if (style.borderRadius) parts.push(`border-radius:${style.borderRadius}`);
    if (style.maxWidthCss) parts.push(`width:${style.maxWidthCss}`);
    if (!isBakedOnCanvas) {
        if (style.filter) parts.push(`filter:${style.filter}`);
        const tf: string[] = [];
        if (style.flipX && style.flipY) tf.push('scale(-1,-1)');
        else if (style.flipX) tf.push('scaleX(-1)');
        else if (style.flipY) tf.push('scaleY(-1)');
        if (style.rotateDeg) tf.push(`rotate(${style.rotateDeg}deg)`);
        if (tf.length > 0) parts.push(`transform:${tf.join(' ')}`);
        if (style.opacity !== undefined) parts.push(`opacity:${Number(style.opacity.toFixed(2))}`);
    }
    return parts.join(';');
}

/**
 * Composites background + foreground character sprite(s) + overlay layers + CSS display transforms
 * (filter, flip, crop/aspect-ratio, opacity, scene lighting) into ONE compact JPEG.
 */
async function renderAssetSlotToDataUrl(
    bgDataUrl: string | null,
    fgItems: { dataUrl: string; style: AssetDisplayStyle }[],
    containerStyle: AssetDisplayStyle,
    opts: { maxWidth: number; quality: number; bgFill?: string },
    compressedCache: Map<string, string>
): Promise<{ src: string; extraCss: string } | null> {
    // Prevent compositing the exact same image on top of itself (e.g. mask/aura duplicate)
    let effectiveBg = bgDataUrl;
    if (effectiveBg && fgItems.length > 0 && fgItems.some((f) => f.dataUrl === effectiveBg)) {
        effectiveBg = null;
    }

    if (!effectiveBg && fgItems.length === 0) return null;

    const mergedPrimaryStyle = fgItems.length === 1
        ? mergeDisplayStyles(containerStyle, fgItems[0].style)
        : containerStyle;

    // Headless / Node fallback (e.g. unit tests)
    if (typeof document === 'undefined') {
        const primary = fgItems[0]?.dataUrl || effectiveBg!;
        return {
            src: primary,
            extraCss: buildImgExtraCss(mergedPrimaryStyle, false),
        };
    }

    const styleSig = JSON.stringify([
        containerStyle.filter,
        containerStyle.flipX,
        containerStyle.flipY,
        containerStyle.rotateDeg,
        containerStyle.opacity,
        containerStyle.aspectRatio,
        containerStyle.objectFit,
        containerStyle.objectPosition,
        containerStyle.sceneFx,
        fgItems.map((f) => [f.dataUrl.length, f.dataUrl.slice(0, 32), f.style.filter, f.style.flipX, f.style.flipY, f.style.opacity]),
    ]);
    const cacheKey = `slot:${opts.maxWidth}:${opts.quality}:${effectiveBg?.length ?? 0}:${effectiveBg?.slice(0, 32) ?? ''}:${styleSig}`;
    const hit = compressedCache.get(cacheKey);
    if (hit) {
        return { src: hit, extraCss: buildImgExtraCss(mergedPrimaryStyle, true) };
    }

    try {
        const bgImg = effectiveBg ? await loadHtmlImage(effectiveBg) : null;
        const fgImgs: { img: HTMLImageElement; style: AssetDisplayStyle }[] = [];
        for (const item of fgItems) {
            const loaded = await loadHtmlImage(item.dataUrl);
            if (loaded && loaded.naturalWidth > 0 && loaded.naturalHeight > 0) {
                fgImgs.push({ img: loaded, style: mergeDisplayStyles(containerStyle, item.style) });
            }
        }

        if (!bgImg && fgImgs.length === 0) {
            const fallback = fgItems[0]?.dataUrl || effectiveBg!;
            return { src: fallback, extraCss: buildImgExtraCss(mergedPrimaryStyle, false) };
        }

        // Single standalone image with no bg/overlay and no special Canvas transforms -> fast compress path
        const single = !bgImg && fgImgs.length === 1 ? fgImgs[0] : (bgImg && fgImgs.length === 0 ? { img: bgImg, style: containerStyle } : null);
        if (single && !single.style.filter && !single.style.flipX && !single.style.flipY && !single.style.rotateDeg && single.style.opacity === undefined && !single.style.aspectRatio && !single.style.sceneFx) {
            const rawUrl = fgItems[0]?.dataUrl || effectiveBg!;
            const compressed = await compressImageDataUrl(rawUrl, opts, compressedCache);
            return { src: compressed, extraCss: buildImgExtraCss(single.style, true) };
        }

        // Determine output canvas dimensions
        let w: number;
        let h: number;
        if (bgImg && fgImgs.length > 0) {
            const baseW = Math.min(opts.maxWidth, Math.max(bgImg.naturalWidth, fgImgs[0].img.naturalWidth, 320));
            const aspect = containerStyle.aspectRatio
                ? 1 / containerStyle.aspectRatio
                : Math.max(0.55, Math.min(1.15, bgImg.naturalHeight / Math.max(1, bgImg.naturalWidth)));
            w = Math.max(1, Math.round(baseW));
            h = Math.max(1, Math.round(w * aspect));
        } else {
            const refImg = bgImg || fgImgs[0].img;
            const scale = refImg.naturalWidth > opts.maxWidth ? opts.maxWidth / refImg.naturalWidth : 1;
            w = Math.max(1, Math.round(refImg.naturalWidth * scale));
            if (mergedPrimaryStyle.aspectRatio) {
                h = Math.max(1, Math.round(w / mergedPrimaryStyle.aspectRatio));
            } else {
                h = Math.max(1, Math.round(refImg.naturalHeight * scale));
            }
        }

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
            const fallback = fgItems[0]?.dataUrl || effectiveBg!;
            return { src: fallback, extraCss: buildImgExtraCss(mergedPrimaryStyle, false) };
        }

        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.fillStyle = opts.bgFill || '#1a1a1a';
        ctx.fillRect(0, 0, w, h);

        if (bgImg) {
            const [px, py] = parsePositionPair(containerStyle.bgPosition || containerStyle.objectPosition);
            const bgScale = Math.max(w / bgImg.naturalWidth, h / bgImg.naturalHeight);
            const bw = bgImg.naturalWidth * bgScale;
            const bh = bgImg.naturalHeight * bgScale;
            drawTransformedImage(ctx, bgImg, (w - bw) * px, (h - bh) * py, bw, bh, containerStyle);
        }

        if (fgImgs.length === 1) {
            const { img, style } = fgImgs[0];
            if (bgImg) {
                // Character standing sprite over background: bottom-centered neatly
                const fgScale = Math.min((w * 0.92) / img.naturalWidth, (h * 0.96) / img.naturalHeight);
                const fw = img.naturalWidth * fgScale;
                const fh = img.naturalHeight * fgScale;
                drawTransformedImage(ctx, img, (w - fw) / 2, h - fh, fw, fh, style);
            } else if (style.aspectRatio && (style.objectFit === 'cover' || !style.objectFit)) {
                // Cropped aspect-ratio frame respecting object-position
                const [px, py] = parsePositionPair(style.objectPosition);
                const coverScale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
                const sw = w / coverScale;
                const sh = h / coverScale;
                const sx = Math.max(0, (img.naturalWidth - sw) * px);
                const sy = Math.max(0, (img.naturalHeight - sh) * py);
                drawTransformedImage(ctx, img, 0, 0, w, h, style, sx, sy, sw, sh);
            } else {
                drawTransformedImage(ctx, img, 0, 0, w, h, style);
            }
        } else if (fgImgs.length > 1) {
            const hasOverlay = fgImgs.some((f) => f.style.isAbsoluteOverlay);
            if (hasOverlay || !bgImg) {
                // Stacked overlay layers (e.g., base character + expression/accessory layer)
                for (const { img, style } of fgImgs) {
                    const s = Math.min(w / img.naturalWidth, h / img.naturalHeight);
                    const dw = img.naturalWidth * s;
                    const dh = img.naturalHeight * s;
                    drawTransformedImage(ctx, img, (w - dw) / 2, bgImg ? h - dh : (h - dh) / 2, dw, dh, style);
                }
            } else {
                // Multiple foreground characters side by side over a background
                const slotW = w / fgImgs.length;
                for (let idx = 0; idx < fgImgs.length; idx++) {
                    const { img, style } = fgImgs[idx];
                    const s = Math.min((slotW * 0.95) / img.naturalWidth, (h * 0.94) / img.naturalHeight);
                    const dw = img.naturalWidth * s;
                    const dh = img.naturalHeight * s;
                    const cx = slotW * idx + (slotW - dw) / 2;
                    drawTransformedImage(ctx, img, cx, h - dh, dw, dh, style);
                }
            }
        }

        applySceneFxOverlay(ctx, w, h, mergedPrimaryStyle.sceneFx);

        const jpeg = canvas.toDataURL('image/jpeg', opts.quality);
        const result = jpeg && jpeg.startsWith('data:image/jpeg') ? jpeg : (fgItems[0]?.dataUrl || effectiveBg!);
        compressedCache.set(cacheKey, result);
        return { src: result, extraCss: buildImgExtraCss(mergedPrimaryStyle, true) };
    } catch {
        const fallback = fgItems[0]?.dataUrl || effectiveBg!;
        return { src: fallback, extraCss: buildImgExtraCss(mergedPrimaryStyle, false) };
    }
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
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        if (opts.squareSize) {
            const s = opts.squareSize;
            canvas.width = s;
            canvas.height = s;
            ctx.fillStyle = opts.bgFill || '#ffffff';
            ctx.fillRect(0, 0, s, s);
            const side = Math.min(img.naturalWidth, img.naturalHeight);
            const sx = Math.floor((img.naturalWidth - side) / 2);
            const sy = Math.floor((img.naturalHeight - side) * 0.18);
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
    | { kind: 'img'; src: string; alt?: string; extraCss?: string };

export function formatMinimalInlineText(
    rawText: string,
    theme: MinimalLogThemePalette,
    opts: { highlightDialogue: boolean; highlightThoughts: boolean },
    baseColorHex?: string
): string {
    if (!rawText) return '';

    const baseColor = baseColorHex || theme.text;
    const wrapBase = (s: string) => `<span style="${lockedTextColorCss(baseColor)}">${escapeHtml(s)}</span>`;
    const parts: string[] = [];
    const tokenRe = /(\*\*[^*\n]+?\*\*|__[^_\n]+?__|“[^”\n]+?”|"[^"\n]+?"|「[^」\n]+?」|『[^』\n]+?』|‘[^’\n]+?’|(?<![A-Za-z0-9])'[^'\n]+?'(?![A-Za-z0-9])|\*[^*\n]+?\*)/g;

    let lastIdx = 0;
    let match: RegExpExecArray | null;
    while ((match = tokenRe.exec(rawText)) !== null) {
        if (match.index > lastIdx) {
            parts.push(wrapBase(rawText.slice(lastIdx, match.index)));
        }
        const tok = match[0];
        if ((tok.startsWith('**') && tok.endsWith('**')) || (tok.startsWith('__') && tok.endsWith('__'))) {
            parts.push(`<strong style="${lockedTextColorCss(theme.dialogue)};font-weight:700">${escapeHtml(tok.slice(2, -2))}</strong>`);
        } else if (tok.startsWith('“') || tok.startsWith('"') || tok.startsWith('「') || tok.startsWith('『')) {
            if (opts.highlightDialogue) {
                parts.push(`<strong style="${lockedTextColorCss(theme.dialogue)};font-weight:600">${escapeHtml(tok)}</strong>`);
            } else {
                parts.push(wrapBase(tok));
            }
        } else if (tok.startsWith('‘') || tok.startsWith("'")) {
            if (opts.highlightThoughts) {
                parts.push(`<em style="${lockedTextColorCss(theme.thought)};font-style:italic">${escapeHtml(tok)}</em>`);
            } else {
                parts.push(wrapBase(tok));
            }
        } else if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
            const inner = tok.slice(1, -1);
            if (opts.highlightThoughts) {
                parts.push(`<em style="${lockedTextColorCss(theme.thought)};font-style:italic">${escapeHtml(inner)}</em>`);
            } else {
                parts.push(`<em style="${lockedTextColorCss(baseColor)};font-style:italic">${escapeHtml(inner)}</em>`);
            }
        } else {
            parts.push(wrapBase(tok));
        }
        lastIdx = tokenRe.lastIndex;
    }

    if (lastIdx < rawText.length) {
        parts.push(wrapBase(rawText.slice(lastIdx)));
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

function hasNonLuaDisplayTrigger(char: character | groupChat): boolean {
    if (char && char.type !== 'group') {
        for (const t of char.triggerscript ?? []) {
            if (t?.type === 'display' && t?.effect?.[0]?.type !== 'triggerlua') return true;
        }
    }
    for (const t of getModuleTriggers()) {
        if (t?.type === 'display' && t?.effect?.[0]?.type !== 'triggerlua') return true;
    }
    return false;
}

function applyDisplayRegexPipeline(
    initialText: string,
    char: character | groupChat,
    msgIndex: number,
    cbsConditions: CbsConditions,
    displayRegexes: ParsedDisplayRegex[]
): string {
    let data = initialText;
    for (const item of displayRegexes) {
        const script = item.script;
        try {
            let pattern = script.in;
            if (item.actions.includes('cbs')) {
                pattern = risuChatParser(pattern, { chara: char, chatID: msgIndex, cbsConditions });
            }
            const reg = new RegExp(pattern, item.cleanFlags);
            if (!reg.test(data)) continue;
            reg.lastIndex = 0;

            let outScript = (script.out ?? '').replaceAll('$n', '\n').replace(/\{\{data\}\}/g, '$&');
            if (outScript.endsWith('>') && !item.actions.includes('no_end_nl')) {
                outScript += '\n';
            }

            const isMoveTop = outScript.startsWith('@@move_top') || item.actions.includes('move_top');
            const isMoveBottom = outScript.startsWith('@@move_bottom') || item.actions.includes('move_bottom');

            if (isMoveTop || isMoveBottom) {
                const isGlobal = item.cleanFlags.includes('g');
                const matches = isGlobal ? Array.from(data.matchAll(reg)) : [data.match(reg)];
                data = data.replace(reg, '');
                let moved = false;
                for (const matched of matches) {
                    if (!matched) continue;
                    moved = true;
                    const inData = matched[0];
                    const rendered = outScript
                        .replace(/^@@move_top\s*/, '')
                        .replace(/^@@move_bottom\s*/, '')
                        .replace(/(?<!\$)\$[0-9]+/g, (v) => {
                            const idx = parseInt(v.substring(1), 10);
                            return idx < matched.length ? (matched[idx] ?? '') : v;
                        })
                        .replace(/\$\&/g, inData);
                    data = isMoveTop ? `${rendered}\n${data}` : `${data}\n${rendered}`;
                }
                if (moved) {
                    data = risuChatParser(data, { chara: char, chatID: msgIndex, cbsConditions });
                }
            } else if (!outScript.startsWith('@@')) {
                const replaced = data.replace(reg, outScript);
                if (replaced !== data) {
                    data = risuChatParser(replaced, { chara: char, chatID: msgIndex, cbsConditions });
                }
            }
        } catch {}
    }
    return data;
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

    // 1. Run Lua editDisplay hooks so Lua-driven asset swaps, injections, CSS styling, or hiding are reflected
    try {
        const safeChar =
            options.char && options.char.type !== 'group' && !Array.isArray(options.char.triggerscript)
                ? { ...options.char, triggerscript: [] }
                : options.char;
        const luaOut = await runLuaEditTrigger(safeChar, 'editdisplay', text, { index: msg.index });
        if (typeof luaOut === 'string') {
            text = stripExcludedLogBlocks(luaOut);
        }
    } catch {}

    // 2. Run non-Lua V1/V2 display triggers if present (0ms early-exit when none exist)
    if (options.char && options.char.type !== 'group' && hasNonLuaDisplayTrigger(options.char)) {
        try {
            const chat = getCurrentChat();
            if (chat) {
                const trigOut = await runTrigger(options.char, 'display', {
                    chat,
                    displayMode: true,
                    displayData: text,
                });
                if (typeof trigOut?.displayData === 'string') {
                    text = stripExcludedLogBlocks(trigOut.displayData);
                }
            }
        } catch {}
    }

    // 3. Evaluate CBS ({{#if_pure ...}}, {{getvar::...}}, {{user}}, {{char}}, etc.)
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

    // 4. Run full ordered editdisplay regex pipeline BEFORE asset extraction so chained regexes,
    //    display-only asset swaps/hides/CSS transforms, and move_top/move_bottom all compose cleanly
    if (assetIndex.displayRegexes.length > 0) {
        text = applyDisplayRegexPipeline(text, options.char, msg.index, cbsConditions, assetIndex.displayRegexes);
        text = stripExcludedLogBlocks(text);
    }

    // 5. Collect CSS class rules emitted by <style> in display scripts (and character backgroundHTML)
    const bgHtml = options.char && options.char.type !== 'group' ? options.char.backgroundHTML : undefined;
    const classRules = collectCssClassRules(text, bgHtml);

    // Strip <style> and <script> before element scanning (now that class rules are collected)
    text = text.replace(/<(?:style|script)\b[^>]*>[\s\S]*?<\/(?:style|script)>/gi, '');

    // 6. Remove elements hidden by display scripts (display:none, visibility:hidden, opacity:0, hidden)
    text = stripHiddenHtmlElements(text, classRules);

    const imageSlots: ImageSlotSpec[] = [];
    const defaultStyle: AssetDisplayStyle = { hidden: false, bgRef: null };
    const reserveSlot = (
        fgLayers: ImageLayerSpec[],
        bgCandidates: string[] = [],
        containerStyle: AssetDisplayStyle = defaultStyle,
        alt?: string
    ): string => {
        if (!options.includeImages) return '';
        const cleanFg: ImageLayerSpec[] = [];
        for (const layer of fgLayers) {
            if (layer.style.hidden) continue;
            const cands = layer.candidates
                .map((c) => unwrapAssetMacro(c))
                .filter((c) => c && !c.includes('{{') && !isUiChromeAssetName(c));
            if (cands.length > 0) cleanFg.push({ candidates: cands, style: layer.style });
        }
        const cleanBg = bgCandidates
            .map((c) => unwrapAssetMacro(c))
            .filter((c) => c && !c.includes('{{') && !isUiChromeAssetName(c));
        if (cleanFg.length === 0 && cleanBg.length === 0) return '';
        const idx = imageSlots.length;
        imageSlots.push({ fgLayers: cleanFg, bgCandidates: cleanBg, containerStyle, alt });
        return `\n\n__RISU_IMG_SLOT_${idx}__\n\n`;
    };

    // 7. Balanced container scan for composite scenes (background-image + <img>, stacked absolute overlays,
    //    or styled wrapper <div>/<figure> with sceneFx/filter/transform/crop around asset <img>)
    if (options.includeImages) {
        const containerOpenRe = /<(div|figure|section)\b([^>]*)>/gi;
        let outText = '';
        let cursor = 0;
        while (cursor < text.length) {
            containerOpenRe.lastIndex = cursor;
            const m = containerOpenRe.exec(text);
            if (!m) {
                outText += text.slice(cursor);
                break;
            }
            const tag = m[1].toLowerCase();
            const attrs = m[2] || '';
            const openStart = m.index;
            const openEnd = openStart + m[0].length;
            const containerStyle = parseDisplayStyleFromAttrs(attrs, classRules);
            const closeEnd = findBalancedCloseEnd(text, tag, openEnd);

            if (closeEnd < 0) {
                outText += text.slice(cursor, openEnd);
                cursor = openEnd;
                continue;
            }

            const innerHtml = text.slice(openEnd, closeEnd - (`</${tag}>`).length);

            // Inspect direct/nested <img> tags inside this container
            const innerImgs: ImageLayerSpec[] = [];
            let firstAlt: string | undefined;
            innerHtml.replace(/<img\b([^>]*)>/gi, (_im, imgAttrs: string) => {
                const imgStyle = parseDisplayStyleFromAttrs(imgAttrs, classRules);
                if (imgStyle.hidden) return '';
                const srcM = imgAttrs.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
                const srcVal = srcM ? (srcM[1] ?? srcM[2] ?? '') : '';
                if (!srcVal) return '';
                const altM = imgAttrs.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
                if (!firstAlt && altM) firstAlt = (altM[1] ?? altM[2] ?? '').trim() || undefined;
                innerImgs.push({ candidates: [srcVal], style: imgStyle });
                return '';
            });

            const innerFx = detectSceneFxFromText(innerHtml);
            if (!containerStyle.sceneFx && innerFx) {
                containerStyle.sceneFx = innerFx;
            }

            // Check if this container represents an asset scene/styled asset box
            const hasBg = Boolean(containerStyle.bgRef);
            const hasStackedOverlay = innerImgs.length >= 2 && innerImgs.some((l) => l.style.isAbsoluteOverlay);
            const hasStyledSingleWrapper = innerImgs.length === 1 && hasVisualDisplayOverride(containerStyle);
            // Make sure we don't swallow a huge narrative wrapper div containing paragraphs of story text
            const strippedInnerText = innerHtml
                .replace(/<[^>]+>/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();
            const isNarrativeWrapper = strippedInnerText.length > 80;

            if (!isNarrativeWrapper && (hasBg || hasStackedOverlay || hasStyledSingleWrapper)) {
                const bgCands = containerStyle.bgRef ? [containerStyle.bgRef] : [];
                const slotMarker = reserveSlot(innerImgs, bgCands, containerStyle, firstAlt);
                outText += text.slice(cursor, openStart) + slotMarker;
                if (strippedInnerText) {
                    outText += `\n${strippedInnerText}\n`;
                }
                cursor = closeEnd;
                continue;
            }

            outText += text.slice(cursor, openEnd);
            cursor = openEnd;
        }
        text = outText;
    }

    // 8. Capture all remaining standalone <img> tags (with their display styles) and standard asset syntaxes
    text = text.replace(/<img\b([^>]*)>/gi, (_m, imgAttrs: string) => {
        const style = parseDisplayStyleFromAttrs(imgAttrs, classRules);
        if (style.hidden) return '';
        const srcM = imgAttrs.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
        const srcVal = srcM ? (srcM[1] ?? srcM[2] ?? '') : '';
        if (!srcVal) return '';
        const altM = imgAttrs.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
        const altVal = altM ? (altM[1] ?? altM[2] ?? '').trim() || undefined : undefined;
        return reserveSlot([{ candidates: [srcVal], style }], [], defaultStyle, altVal);
    });
    text = text.replace(/\{\{(?:img|image|asset|emotion|bg|raw|path|source)::([^}]+?)\}\}/gi, (_m, name: string) =>
        reserveSlot([{ candidates: [name], style: defaultStyle }])
    );
    text = text.replace(/\{\{(?:inlay|inlayed|inlayeddata)::([^}]+?)\}\}/gi, (_m, id: string) =>
        reserveSlot([{ candidates: [`inlay://${id.trim()}`], style: defaultStyle }])
    );
    text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt: string, url: string) =>
        reserveSlot([{ candidates: [url], style: defaultStyle }], [], defaultStyle, alt || undefined)
    );
    text = text.replace(/<(?:img|image|pic)\s*(?:=|::?)\s*["']?([^"'>\n]+?)["']?\s*\/?>/gi, (_m, name: string) =>
        reserveSlot([{ candidates: [name], style: defaultStyle }])
    );

    if (options.stripStatusBrackets) {
        text = stripRpgStatusArtifacts(text);
    }

    // 9. Clean remaining HTML tags while preserving line breaks
    text = text
        .replace(/<(?:details|summary|button|input|textarea|select)[^>]*>[\s\S]*?<\/(?:details|summary|button|input|textarea|select)>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|li|blockquote|h[1-6]|tr)>/gi, '\n\n')
        .replace(/<hr\s*\/?>/gi, '\n\n---\n\n')
        .replace(/<[^>]+>/g, '');

    text = decodeHtmlEntities(text).replace(/\r\n?/g, '\n');

    // 10. Resolve, composite (bg + fg layers + CSS display transforms), and JPEG-compress all slots
    const resolvedSlots: ({ src: string; extraCss: string } | null)[] = new Array(imageSlots.length).fill(null);
    if (options.includeImages && imageSlots.length > 0) {
        for (let i = 0; i < imageSlots.length; i++) {
            const slot = imageSlots[i];
            let bgDataUrl: string | null = null;
            for (const cand of slot.bgCandidates) {
                const raw = await resolveAssetCandidateToDataUrl(cand, assetIndex, urlCache);
                if (raw) { bgDataUrl = raw; break; }
            }

            const fgResolved: { dataUrl: string; style: AssetDisplayStyle }[] = [];
            for (const layer of slot.fgLayers) {
                for (const cand of layer.candidates) {
                    const raw = await resolveAssetCandidateToDataUrl(cand, assetIndex, urlCache);
                    if (raw) {
                        fgResolved.push({ dataUrl: raw, style: layer.style });
                        break;
                    }
                }
            }

            if (bgDataUrl || fgResolved.length > 0) {
                resolvedSlots[i] = await renderAssetSlotToDataUrl(
                    bgDataUrl,
                    fgResolved,
                    slot.containerStyle,
                    { maxWidth: imgPreset.maxWidth, quality: imgPreset.quality, bgFill: theme.cardBg },
                    compressedCache
                );
            }
        }
    }

    // 11. Build clean narrative blocks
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
                const resolved = resolvedSlots[slotIdx];
                if (resolved) {
                    blocks.push({
                        kind: 'img',
                        src: resolved.src,
                        alt: imageSlots[slotIdx]?.alt,
                        extraCss: resolved.extraCss || undefined,
                    });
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
        includeBotHeader: options.includeBotHeader ?? true,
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
            const baseImgCss = `max-width:100%;height:auto;border-radius:6px;display:block;margin:0 auto`;
            const imgCss = blk.extraCss ? `${baseImgCss};${blk.extraCss}` : baseImgCss;
            parts.push(
                `<div style="text-align:center;margin:${isLast ? '10px 0 0' : '10px 0 12px'}"><img src="${blk.src}"${blk.alt ? ` alt="${escapeHtml(blk.alt)}"` : ''} class="fr-fic fr-dib" style="${imgCss}"></div>`
            );
        } else if (blk.kind === 'hr') {
            parts.push(`<hr style="border:0;border-top:1px solid ${t.rule};margin:14px 0">`);
        } else if (blk.kind === 'quote') {
            const htmlText = blk.text
                .split('\n')
                .map((line) => formatMinimalInlineText(line, t, inlineOpts, t.thought))
                .join('<br>');
            parts.push(
                `<div style="border-left:2px solid ${t.quoteBorder};padding-left:10px;${lockedTextColorCss(t.thought)};line-height:${norm.lineHeight};margin:${isLast ? '0' : '0 0 11px'}">${htmlText}</div>`
            );
        } else {
            const htmlText = blk.text
                .split('\n')
                .map((line) => formatMinimalInlineText(line, t, inlineOpts, t.text))
                .join('<br>');
            // Lock text color via transparent + 0-blur text-shadow on both <p> and inner spans
            // so Arca Live dark mode never turns light-theme text white
            parts.push(`<p style="margin:${isLast ? '0' : '0 0 11px'};${lockedTextColorCss(t.text)};line-height:${norm.lineHeight}">${htmlText}</p>`);
        }
    }

    return parts.join('');
}

function renderTurnLabelHtml(msg: ExtractedMessage, norm: ReturnType<typeof normalizeOptions>): string {
    const t = norm.theme;
    const labelColor = msg.role === 'user' ? t.accent : t.muted;
    const avatarTag = norm.includeAvatars && msg.avatarDataUrl
        ? `<img src="${msg.avatarDataUrl}" width="18" height="18" class="fr-fic fr-dii" style="border-radius:50%;vertical-align:middle;margin-right:6px">`
        : '';
    const numStr = norm.includeTurnNumber ? String(msg.turnSeq).padStart(2, '0') : '';
    const spkStr = norm.includeSpeakerNames ? escapeHtml(msg.speaker) : '';
    const labelText = [numStr, spkStr].filter(Boolean).join(' · ') || `#${msg.turnSeq}`;
    return `${avatarTag}<span style="${lockedTextColorCss(labelColor)}">${labelText}</span>`;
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
    const labelColor = isUser ? t.accent : t.muted;
    const marginBottom = isLastInPart ? '0' : '10px';
    const boxBg = isUser ? t.userBg : t.cardBg;
    // Lock card background against Arca Live dark-mode auto-inversion using linear-gradient
    const bgLock = `background-color:${boxBg};background-image:linear-gradient(${boxBg},${boxBg})`;

    if (norm.foldMode === 'flat') {
        const header = (norm.includeSpeakerNames || norm.includeTurnNumber)
            ? `<div style="font-size:12px;font-weight:600;${lockedTextColorCss(labelColor)};margin:0 0 8px;letter-spacing:.02em">${label}</div>`
            : '';
        return `<div style="margin:0 0 ${marginBottom};padding:14px 16px;border:1px solid ${t.rule};border-radius:8px;${bgLock};${lockedTextColorCss(t.text)}">${header}${inner}</div>`;
    }

    const openAttr = norm.foldMode === 'open' ? ' open' : '';
    return `<details${openAttr} style="margin:0 0 ${marginBottom};border:1px solid ${t.rule};border-radius:8px;${bgLock};${lockedTextColorCss(t.text)}"><summary style="padding:10px 14px;font-size:13px;font-weight:600;${lockedTextColorCss(labelColor)};letter-spacing:.01em;${bgLock}">${label}</summary><div style="padding:12px 14px 14px;border-top:1px solid ${t.rule};${lockedTextColorCss(t.text)}">${inner}</div></details>`;
}

function renderBotHeaderHtml(
    norm: ReturnType<typeof normalizeOptions>,
    botMainImageDataUrl: string | null
): string {
    if (!norm.includeBotHeader) return '';
    const botName = (norm.char?.name || '').trim();
    if (!botName && !botMainImageDataUrl) return '';
    const t = norm.theme;

    const imgCell = botMainImageDataUrl
        ? `<div style="display:table-cell;width:72px;vertical-align:middle"><img src="${botMainImageDataUrl}" width="72" height="72" alt="${escapeHtml(botName)}" class="fr-fic fr-dii" style="display:block;width:72px;height:72px;border-radius:12px;border:1px solid ${t.rule}"></div>`
        : '';
    const namePad = botMainImageDataUrl ? 'padding-left:14px' : '';
    return `<div style="display:table;width:100%;margin:0 0 14px;padding:0 0 14px;border-bottom:1px solid ${t.rule}">${imgCell}<div style="display:table-cell;vertical-align:middle;${namePad}"><div style="font-size:19px;font-weight:700;letter-spacing:-.02em;line-height:1.3"><span style="${lockedTextColorCss(t.dialogue)}">${escapeHtml(botName)}</span></div></div></div>`;
}

function wrapMinimalContainer(
    bodyHtml: string,
    norm: ReturnType<typeof normalizeOptions>
): { inlineHtml: string; fullHtml: string } {
    const t = norm.theme;
    // Use only Arca Live sanitizer-allowed properties + dark-mode bg & text-color lock
    const rootStyle = `max-width:680px;margin:0 auto;padding:16px 14px;background-color:${t.bg};background-image:linear-gradient(${t.bg},${t.bg});${lockedTextColorCss(t.text)};font-size:${norm.fontSizePx}px;line-height:${norm.lineHeight};font-family:${FONT_STACK}`;
    const inlineHtml = minifyInlineHtml(`<div style="${rootStyle}">${bodyHtml}</div>`);
    const fullHtml = `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:14px 10px;background-color:${t.bg};color:${t.text}">${inlineHtml}</body></html>`;
    return { inlineHtml, fullHtml };
}

async function prepareExtractedMessages(options: LogExportOptions): Promise<{
    norm: ReturnType<typeof normalizeOptions>;
    extracted: ExtractedMessage[];
    botMainImageDataUrl: string | null;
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

    let botMainImageDataUrl: string | null = null;
    let charAvatarDataUrl: string | null = null;
    let userAvatarDataUrl: string | null = null;

    if (norm.includeBotHeader && norm.char?.image) {
        const raw = await resolveAssetCandidateToDataUrl(norm.char.image, assetIndex, urlCache);
        if (raw) {
            botMainImageDataUrl = await compressImageDataUrl(
                raw,
                { maxWidth: 256, quality: 0.9, squareSize: 256, bgFill: norm.theme.bg },
                compressedCache
            );
        }
    }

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

    return { norm, extracted, botMainImageDataUrl, totalImages, rawTextChars };
}

function utf8SizeKb(s: string): number {
    return Math.max(1, Math.round((new TextEncoder().encode(s).byteLength / 1024) * 10) / 10);
}

// ---------------------------------------------------------------------------
// Public API — Plain Text, Single Unsplit HTML, Unified HTML Copy, Single PNG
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
    const { norm, extracted, botMainImageDataUrl, totalImages, rawTextChars } = await prepareExtractedMessages(options);
    const botHeader = renderBotHeaderHtml(norm, botMainImageDataUrl);
    const body = botHeader + extracted.map((m, idx) => renderMessageHtml(m, norm, idx === extracted.length - 1)).join('');
    const wrapped = wrapMinimalContainer(body, norm);
    const plainText = extracted
        .map((m) => `[${String(m.turnSeq).padStart(2, '0')} · ${m.speaker}]\n${m.plainText}`)
        .join('\n\n')
        .trim();

    return {
        fullHtml: wrapped.fullHtml,
        inlineHtml: wrapped.inlineHtml,
        plainText,
        charCount: wrapped.inlineHtml.length,
        sizeKb: utf8SizeKb(wrapped.inlineHtml),
        rawTextChars,
        imageCount: totalImages,
    };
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
 * Gently re-encodes ONLY large (> 24KB) embedded data:image URIs directly from the original
 * high-resolution URIs (avoiding multi-generation JPEG degradation and protecting the bot header thumbnail)
 * ONLY when Android Binder physically rejects the full-quality copy.
 */
async function recompressHtmlImagesFromOriginal(
    originalHtml: string,
    step: { maxWidth: number; quality: number },
    bgFill: string
): Promise<string> {
    if (!originalHtml || typeof document === 'undefined') return originalHtml;
    const uris = Array.from(new Set(originalHtml.match(/data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/g) || []))
        .filter((u) => u.length > 24000);
    if (uris.length === 0) return originalHtml;

    const stepCache = new Map<string, string>();
    let next = originalHtml;
    for (const uri of uris) {
        const smaller = await compressImageDataUrl(
            uri,
            { maxWidth: step.maxWidth, quality: step.quality, bgFill },
            stepCache
        );
        if (smaller && smaller.length < uri.length) {
            next = next.split(uri).join(smaller);
        }
    }
    return next;
}

/**
 * Ensures <details> elements containing images are expanded (`<details open`) during clipboard paste
 * so Arca Live's Froala Editor detects and auto-uploads every embedded data:image to ac.namu.la.
 */
export function prepareHtmlForRichEditorPaste(html: string): string {
    if (!html) return '';
    return html.replace(/<details(?![^>]*\bopen\b)([^>]*)>([\s\S]*?)<\/details>/gi, (full, attrs: string, inner: string) => {
        if (/<img\b/i.test(inner)) {
            return `<details open${attrs}>${inner}</details>`;
        }
        return full;
    });
}

/**
 * Copies rich HTML (`text/html`) paired with compact plain text (`text/plain`).
 * Using real plain text (NEVER duplicating the entire HTML into text/plain) preserves
 * Android Binder's full capacity for `text/html` so Arca Live Froala auto-uploads all images.
 */
export async function copyHtmlToClipboard(
    html: string,
    plainText = '',
    label = 'RisuAI HTML Log'
): Promise<CopyClipboardResult> {
    const compactPlain = (plainText || 'RisuAI Log').slice(0, 2000);
    const plugin = getRisuNativePlugin();
    if (plugin) {
        try {
            const res = await plugin.copyHtmlToClipboard({ html, plainText: compactPlain, label });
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
                    'text/plain': new Blob([compactPlain], { type: 'text/plain' }),
                }),
            ]);
            return { ok: true };
        }
    } catch {}

    try {
        const handler = (e: ClipboardEvent) => {
            if (!e.clipboardData) return;
            e.clipboardData.setData('text/html', html);
            e.clipboardData.setData('text/plain', compactPlain);
            e.preventDefault();
        };
        const div = document.createElement('div');
        div.textContent = 'RisuAI Log';
        div.setAttribute('contenteditable', 'true');
        div.style.position = 'fixed';
        div.style.left = '-99999px';
        div.style.top = '0';
        document.body.appendChild(div);
        div.focus();
        const range = document.createRange();
        range.selectNodeContents(div);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        document.addEventListener('copy', handler, true);
        let ok = false;
        try {
            ok = document.execCommand('copy');
        } finally {
            document.removeEventListener('copy', handler, true);
            sel?.removeAllRanges();
            document.body.removeChild(div);
        }
        return { ok };
    } catch {
        return { ok: false, reason: 'failed' };
    }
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
    mode: 'copy' | 'save'
): Promise<{ charCount: number; sizeKb: number; imageCount: number }> {
    const base = sanitizeFileName(options.char?.name || options.chatName || 'risu_log');
    const preview = await buildHtmlLogPreview(options);
    if (!preview.inlineHtml) throw new Error('추출할 메시지 내용이 없습니다.');

    if (mode === 'save') {
        options.onProgress?.(98, 'HTML 파일 저장 중...');
        await downloadFile(`${base}_log.html`, new TextEncoder().encode(preview.fullHtml));
        return { charCount: preview.charCount, sizeKb: preview.sizeKb, imageCount: preview.imageCount };
    }

    const theme = MINIMAL_LOG_THEMES[options.theme ?? 'paper'] ?? MINIMAL_LOG_THEMES.paper;
    const originalPasteHtml = prepareHtmlForRichEditorPaste(preview.inlineHtml);
    let htmlForClipboard = originalPasteHtml;

    // 1. Always attempt 100% FULL user-selected image quality FIRST (zero premature downscaling!)
    options.onProgress?.(94, '고화질 HTML 복사 중...');
    let res = await copyHtmlToClipboard(htmlForClipboard, preview.plainText, `${base} Log`);

    // 2. ONLY if Android OS Binder physically rejects the full-res payload, gently step down
    //    directly from the original high-res images (never multi-generation JPEG, never blurry 180px)
    if (!res.ok && (res.reason === 'too_large' || res.reason === 'truncated')) {
        const gentleSteps = [
            { maxWidth: 800, quality: 0.78 },
            { maxWidth: 720, quality: 0.74 },
            { maxWidth: 640, quality: 0.70 },
            { maxWidth: 560, quality: 0.65 },
            { maxWidth: 480, quality: 0.60 },
            { maxWidth: 420, quality: 0.56 },
        ];
        for (let i = 0; i < gentleSteps.length; i++) {
            const step = gentleSteps[i];
            options.onProgress?.(95 + Math.min(3, i), `안드로이드 클립보드 한도 내 화질 자동 조정 (${step.maxWidth}px)...`);
            const candidate = await recompressHtmlImagesFromOriginal(originalPasteHtml, step, theme.cardBg);
            if (candidate.length >= htmlForClipboard.length) continue;
            htmlForClipboard = candidate;
            res = await copyHtmlToClipboard(htmlForClipboard, preview.plainText, `${base} Log`);
            if (res.ok || (res.reason !== 'too_large' && res.reason !== 'truncated')) {
                break;
            }
        }
    }

    if (!res.ok) {
        if (res.reason === 'too_large' || res.reason === 'truncated') {
            throw new Error(
                `로그 용량(${htmlForClipboard.length.toLocaleString()}자 / ${utf8SizeKb(htmlForClipboard)}KB)이 안드로이드 클립보드 1MB 물리 한도를 초과했습니다. 메시지 수를 줄이거나 원본 고화질 [HTML 저장]을 이용해 주세요.`
            );
        }
        throw new Error('HTML 클립보드 복사에 실패했습니다.');
    }
    return {
        charCount: htmlForClipboard.length,
        sizeKb: utf8SizeKb(htmlForClipboard),
        imageCount: preview.imageCount,
    };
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
    const { norm, extracted, botMainImageDataUrl } = await prepareExtractedMessages({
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

    try {
        const botHeaderHtml = renderBotHeaderHtml(norm, botMainImageDataUrl);
        const bodyHtml = botHeaderHtml + extracted.map((m, idx) => renderMessageHtml(m, norm, idx === extracted.length - 1)).join('');
        wrap.innerHTML = bodyHtml;
        await waitForImagesLoaded(wrap);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        const totalHeight = Math.max(1, wrap.scrollHeight);
        // Never split into parts; only clamp pixelRatio if taller than WebView GPU max canvas height
        let effectiveRatio = pixelRatio;
        const maxPixels = mode === 'copy' ? 11000 : 15000;
        if (totalHeight * effectiveRatio > maxPixels) {
            effectiveRatio = Math.max(0.5, Math.min(effectiveRatio, maxPixels / totalHeight));
        }

        const baseName = sanitizeFileName(norm.char?.name || norm.chatName || 'risu_log');
        norm.onProgress?.(88, 'PNG 이미지 렌더링 중...');

        const canvas = await toCanvas(wrap, {
            width: widthPx,
            height: totalHeight,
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
        } else {
            await downloadFile(`${baseName}_log.png`, pngBytes);
        }

        return { partCount: 1 };
    } finally {
        document.body.removeChild(host);
    }
}
