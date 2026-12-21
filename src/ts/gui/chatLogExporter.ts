import { get } from 'svelte/store';
import { toCanvas } from 'html-to-image';
import { DBState, moduleBackgroundEmbedding } from '../stores.svelte';
import type { character, groupChat, Message } from '../storage/database.svelte';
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

export interface LogExportOptions {
    char: character | groupChat;
    chatName: string;
    messages: LogExportMessageItem[];
    includeSpeakerNames: boolean;
    includeAvatars: boolean;
    includeCustomCss: boolean;
    stripHtmlForText: boolean;
    imageWidthPx: number;
    pixelRatio: number;
    onProgress?: (percent: number, label: string) => void;
}

function detectMimeFromBytesStrict(bytes: Uint8Array): string | null {
    if (bytes.length >= 12) {
        if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
        if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
        if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
        if (
            bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
            bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
        ) {
            return 'image/webp';
        }
        if (
            bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70 &&
            (
                (bytes[8] === 0x61 && bytes[9] === 0x76 && bytes[10] === 0x69) || // avif / avis
                (bytes[8] === 0x6d && bytes[9] === 0x69 && bytes[10] === 0x66)    // mif1
            )
        ) {
            return 'image/avif';
        }
    } else if (bytes.length >= 4) {
        if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
        if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
        if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
    }
    const headText = new TextDecoder().decode(bytes.subarray(0, Math.min(256, bytes.length))).trimStart();
    if (/^<(?:!doctype\s+html|html\b)/i.test(headText)) {
        return null;
    }
    if (headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) {
        return 'image/svg+xml';
    }
    return null;
}

function detectMimeFromBytes(bytes: Uint8Array, fallbackName = ''): string {
    const strict = detectMimeFromBytesStrict(bytes);
    if (strict) return strict;
    const lower = fallbackName.toLowerCase();
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.gif')) return 'image/gif';
    if (lower.endsWith('.avif')) return 'image/avif';
    if (lower.endsWith('.svg')) return 'image/svg+xml';
    return 'image/png';
}

function isLikelyImagePayload(bytes: Uint8Array, contentType?: string): boolean {
    if (!bytes || bytes.byteLength === 0) return false;
    const ct = (contentType || '').toLowerCase().trim();
    if (ct.startsWith('text/html') || ct.startsWith('application/javascript') || ct.startsWith('text/javascript') || ct.startsWith('application/json')) {
        return false;
    }
    const strict = detectMimeFromBytesStrict(bytes);
    if (strict) return true;
    // Reject HTML documents even if server returned wrong content-type
    const head = new TextDecoder().decode(bytes.subarray(0, Math.min(128, bytes.length))).trimStart();
    if (/^<(?:!doctype\s+html|html\b)/i.test(head)) return false;
    return ct.startsWith('image/');
}

function bytesToDataUrl(bytes: Uint8Array, mimeHint?: string, nameHint?: string): string {
    const strict = detectMimeFromBytesStrict(bytes);
    const mime = strict || (mimeHint && mimeHint.startsWith('image/') ? mimeHint : detectMimeFromBytes(bytes, nameHint));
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

    // 1. Exact name match (with or without extension)
    for (const [name, path] of pool) {
        const lower = name.toLowerCase();
        if (lower === cleaned || lower.replace(/\.[a-z0-9]{2,5}$/, '') === cleanedNoExt) {
            return path;
        }
    }
    // 2. Fuzzy prefix match (mirrors ChatBody.svelte checkImg for newImageHandlingBeta)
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

function decodeURIComponentSafe(s: string): string {
    try {
        return decodeURIComponent(s);
    } catch {
        return s;
    }
}

function sanitizeFileName(name: string): string {
    const cleaned = (name || 'risu_log')
        .replace(/[\\/:*?"<>|]/g, '_')
        .replace(/\s+/g, '_')
        .slice(0, 64);
    return cleaned || 'risu_log';
}

async function resolveUrlToDataUrl(
    rawUrl: string,
    char: character | groupChat | undefined,
    cache: Map<string, string>
): Promise<string | null> {
    if (!rawUrl) return null;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.startsWith('data:')) return trimmed;
    const cacheKey = char ? `${char.chaId ?? ''}::${trimmed}` : trimmed;
    if (cache.has(cacheKey)) return cache.get(cacheKey)!;
    if (cache.has(trimmed)) return cache.get(trimmed)!;

    // 1. Check /api/asset/<hex> or /sw/img/<hex> (relative or same-origin absolute URLs)
    const apiAssetMatch = trimmed.match(/\/(?:api\/asset|sw\/img)\/([0-9a-fA-F]+)(?:[?#].*)?$/);
    if (apiAssetMatch) {
        const decodedPath = decodeHexToUtf8(apiAssetMatch[1]);

        // Inlays live in inlay storage, not risu_assets — load directly first to avoid SPA index.html fallback
        if (decodedPath && decodedPath.startsWith('inlay/')) {
            try {
                const inlayId = decodedPath.slice('inlay/'.length);
                const inlay = await getInlayAsset(inlayId);
                if (inlay?.data) {
                    const du = inlay.data.startsWith('data:')
                        ? inlay.data
                        : `data:${inlay.type === 'image' ? 'image/png' : 'application/octet-stream'};base64,${inlay.data}`;
                    cache.set(trimmed, du);
                    return du;
                }
            } catch {}
        }

        // Fast native cache hit on Android (STRICTLY verify payload is an image, NOT Capacitor SPA index.html!)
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

        // Fallback: read directly from RisuAI SQLite/forage storage
        if (decodedPath && !decodedPath.startsWith('inlay/')) {
            const candidates = decodedPath.startsWith('assets/') || decodedPath.startsWith('assets\\')
                ? [decodedPath]
                : [decodedPath, `assets/${decodedPath}`];
            for (const candidate of candidates) {
                try {
                    const imgBytes = await readImage(candidate);
                    if (imgBytes && imgBytes.byteLength > 0 && isLikelyImagePayload(imgBytes)) {
                        const du = bytesToDataUrl(imgBytes, undefined, candidate);
                        cache.set(trimmed, du);
                        return du;
                    }
                } catch {}
            }
        }
    }

    // 2. Direct asset path stored in DB (e.g., "assets/xxx.png")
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

    // 2b. Bare / prebuilt asset name (e.g. <img src="smile.png"> or <img src="happy"> used by newImageHandlingBeta)
    if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://') && !trimmed.startsWith('blob:') && !trimmed.startsWith('/')) {
        const matchedPath = lookupCharacterAssetPath(trimmed, char);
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
        // Also try reading as a direct storage key (e.g. avatar/icon key without "assets/" prefix)
        try {
            const imgBytes = await readImage(trimmed);
            if (imgBytes && imgBytes.byteLength > 0 && isLikelyImagePayload(imgBytes)) {
                const du = bytesToDataUrl(imgBytes, undefined, trimmed);
                cache.set(cacheKey, du);
                return du;
            }
        } catch {}
    }

    // 3. blob: or http(s): or relative local resource (strictly validate it's an image, never SPA index.html)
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

    // 4. Android nativeFetch fallback for remote http(s) URLs blocked by WebView CORS
    if (/^https?:\/\//i.test(trimmed)) {
        const plugin = getRisuNativePlugin();
        if (plugin) {
            try {
                const res = await plugin.nativeFetch({
                    url: trimmed,
                    method: 'GET',
                    headers: {},
                    timeoutMs: 15000,
                });
                if (res.ok && res.bodyBase64) {
                    const ct = (res.headers?.['content-type'] || '').split(';')[0].trim();
                    const binStr = atob(res.bodyBase64);
                    const headLen = Math.min(128, binStr.length);
                    const headBytes = new Uint8Array(headLen);
                    for (let i = 0; i < headLen; i++) headBytes[i] = binStr.charCodeAt(i);
                    if (isLikelyImagePayload(headBytes, ct)) {
                        const mime = detectMimeFromBytesStrict(headBytes) || (ct.startsWith('image/') ? ct : detectMimeFromBytes(headBytes, trimmed));
                        const du = `data:${mime};base64,${res.bodyBase64}`;
                        cache.set(trimmed, du);
                        return du;
                    }
                }
            } catch {}
        }
    }

    return null;
}

async function inlineCssUrls(
    cssText: string,
    char: character | groupChat | undefined,
    cache: Map<string, string>
): Promise<string> {
    if (!cssText || !cssText.includes('url(')) return cssText;
    const urlRegex = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
    const matches: { full: string; quote: string; url: string }[] = [];
    let m: RegExpExecArray | null;
    while ((m = urlRegex.exec(cssText)) !== null) {
        const raw = m[2].trim();
        if (raw && !raw.startsWith('data:') && !raw.startsWith('#')) {
            matches.push({ full: m[0], quote: m[1] || "'", url: raw });
        }
    }
    if (matches.length === 0) return cssText;

    const uniqueUrls = Array.from(new Set(matches.map((x) => x.url)));
    const resolvedMap = new Map<string, string>();
    await Promise.all(
        uniqueUrls.map(async (u) => {
            const du = await resolveUrlToDataUrl(u, char, cache);
            if (du) resolvedMap.set(u, du);
        })
    );

    return cssText.replace(urlRegex, (full, _quote, raw) => {
        const key = String(raw).trim();
        const du = resolvedMap.get(key);
        if (!du) return full;
        // Single quotes prevent &quot; HTML-entity escaping inside style="..." attributes
        return `url('${du}')`;
    });
}

async function inlineImagesInHtmlFragment(
    html: string,
    char: character | groupChat | undefined,
    cache: Map<string, string>
): Promise<string> {
    if (!html) return '';
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<!DOCTYPE html><html><head></head><body>${html}</body></html>`, 'text/html');

    // Preserve any <style> tags moved to head by DOMParser
    const styles = Array.from(doc.querySelectorAll('style'));
    for (const styleEl of styles) {
        if (styleEl.textContent) {
            styleEl.textContent = await inlineCssUrls(styleEl.textContent, char, cache);
        }
    }

    // Inline <img src>, <source src>, <video poster>
    const imgs = Array.from(doc.querySelectorAll('img'));
    await Promise.all(
        imgs.map(async (img) => {
            const src = img.getAttribute('src') || img.getAttribute('data-src');
            if (src && !src.startsWith('data:')) {
                const du = await resolveUrlToDataUrl(src, char, cache);
                if (du) {
                    img.setAttribute('src', du);
                }
            }
            const alt = img.getAttribute('alt') || '';
            if (!alt || alt.startsWith('/api/asset/') || alt.startsWith('assets/') || alt.startsWith('/sw/')) {
                img.setAttribute('alt', 'RisuAI asset');
            }
            img.removeAttribute('loading');
            img.setAttribute('decoding', 'sync');
        })
    );

    const posters = Array.from(doc.querySelectorAll('video[poster]'));
    await Promise.all(
        posters.map(async (vid) => {
            const poster = vid.getAttribute('poster');
            if (poster && !poster.startsWith('data:')) {
                const du = await resolveUrlToDataUrl(poster, char, cache);
                if (du) vid.setAttribute('poster', du);
            }
        })
    );

    // Inline style="...url(...)..." on any element
    const styledEls = Array.from(doc.querySelectorAll<HTMLElement>('[style]'));
    await Promise.all(
        styledEls.map(async (el) => {
            const st = el.getAttribute('style');
            if (st && st.includes('url(')) {
                el.setAttribute('style', await inlineCssUrls(st, char, cache));
            }
        })
    );

    const headStyles = Array.from(doc.head.querySelectorAll('style'))
        .map((s) => s.outerHTML)
        .join('\n');
    return (headStyles ? headStyles + '\n' : '') + doc.body.innerHTML;
}

function escapeHtml(str: string): string {
    return (str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function htmlToPlainText(html: string): string {
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<div>${html}</div>`, 'text/html');
    doc.querySelectorAll('style, script, risu-style').forEach((el) => el.remove());
    doc.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
    doc.querySelectorAll('p, div, li, h1, h2, h3, h4, h5, h6, blockquote, tr').forEach((el) => {
        el.append('\n');
    });
    return (doc.body.textContent || '')
        .replace(/\r\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

export function stripExcludedLogBlocks(text: string): string {
    if (!text) return '';
    // Strip --- / *** / ___ wrapped [LBDATA START] ... [LBDATA END] blocks cleanly
    let cleaned = text.replace(
        /(?:^|\r?\n)[ \t]*(?:---+|\*\*\*+|___+)[ \t]*\r?\n[ \t]*\[LBDATA[ \t]+START\][\s\S]*?\[LBDATA[ \t]+END\][ \t]*(?:\r?\n[ \t]*(?:---+|\*\*\*+|___+)[ \t]*)?(?=\r?\n|$)/gi,
        '\n'
    );
    cleaned = cleaned.replace(
        /(?:^|\r?\n)[ \t]*\[LBDATA[ \t]+START\][\s\S]*?\[LBDATA[ \t]+END\][ \t]*(?:\r?\n[ \t]*(?:---+|\*\*\*+|___+)[ \t]*)?(?=\r?\n|$)/gi,
        '\n'
    );
    cleaned = cleaned.replace(/\[LBDATA[ \t]+START\][\s\S]*?\[LBDATA[ \t]+END\]/gi, '');
    return cleaned.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export async function buildPlainTextLog(options: LogExportOptions): Promise<string> {
    const { char, messages, includeSpeakerNames, stripHtmlForText, onProgress } = options;
    const userName = getUserName();
    const charName = char.name || 'Character';
    const blocks: string[] = [];

    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        onProgress?.(Math.round(((i + 1) / Math.max(1, messages.length)) * 100), `텍스트 정리 중 (${i + 1}/${messages.length})...`);
        const speaker = msg.role === 'user' ? userName : (msg.name || charName);
        let body = stripExcludedLogBlocks(msg.data ?? '');
        if (!body) continue;

        if (stripHtmlForText) {
            const cbsConditions: CbsConditions = {
                firstmsg: msg.index === -1,
                chatRole: msg.role,
            };
            const parsed = stripExcludedLogBlocks(
                risuChatParser(body, {
                    chara: char,
                    chatID: msg.index,
                    rmVar: true,
                    visualize: true,
                    cbsConditions,
                })
            );
            const rendered = await ParseMarkdown(parsed, char, 'normal', msg.index, cbsConditions);
            body = stripExcludedLogBlocks(htmlToPlainText(rendered));
            if (!body) continue;
        }

        if (includeSpeakerNames) {
            const tag = msg.index === -1 ? '[첫 메시지]' : `[#${msg.index + 1}]`;
            blocks.push(`${tag} ${speaker}\n${body}`);
        } else {
            blocks.push(body);
        }
    }

    return blocks.join('\n\n────────────────────────\n\n');
}

export type HtmlSplitMode = 'auto' | '1' | '2' | '3' | '5' | 'none';

export interface SplitHtmlPart {
    partNumber: number;
    totalParts: number;
    turnLabel: string;
    messageCount: number;
    imageCount: number;
    clipboardHtml: string;
    plainTextFallback: string;
    fullHtml: string;
    sizeChars: number;
    sizeKb: number;
    compacted: boolean;
}

interface RenderedMessageRecord {
    index: number;
    badge: string;
    fullNodeHtml: string;
}

interface RenderedLogBundle {
    fullHtml: string;
    clipboardHtml: string;
    plainTextFallback: string;
    inlinedHeaderHtml: string;
    inlinedMessageNodes: string[];
    renderedMessages: RenderedMessageRecord[];
    bodyStyles: string;
    messageNodesHtml: string[];
    bgColor: string;
    textColor: string;
    cardBg: string;
    borderColor: string;
    headerHtml: string;
    rootWrapperStyle: string;
    wrapWrapperStyle: string;
}

const DROP_SERIALIZE_TAGS = new Set([
    'SCRIPT', 'NOSCRIPT', 'STYLE', 'LINK', 'META', 'TITLE', 'TEMPLATE',
    'OBJECT', 'EMBED', 'AUDIO', 'FORM', 'INPUT', 'SELECT', 'TEXTAREA',
    'OPTION', 'OPTGROUP',
]);

const BLOCK_NORMALIZE_TAGS = new Set([
    'ARTICLE', 'SECTION', 'HEADER', 'FOOTER', 'ASIDE', 'MAIN', 'NAV',
    'FIGURE', 'FIGCAPTION', 'FIELDSET', 'LEGEND', 'DL', 'DT', 'DD', 'ADDRESS', 'CENTER',
]);

const SAFE_KEEP_TAGS = new Set([
    'DIV', 'SPAN', 'P', 'BR', 'HR', 'STRONG', 'EM', 'U', 'S', 'DEL', 'INS',
    'SUB', 'SUP', 'PRE', 'BLOCKQUOTE', 'DETAILS', 'SUMMARY', 'UL', 'OL', 'LI',
    'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'A', 'IMG', 'RUBY', 'RT', 'RP',
]);

function cleanCssVal(val: string): string {
    return (val || '').replace(/"/g, "'").replace(/\s+/g, ' ').trim();
}

function serializeStyleMap(map: Map<string, string>): string {
    const parts: string[] = [];
    for (const [k, rawV] of map.entries()) {
        const v = cleanCssVal(rawV);
        if (!k || !v) continue;
        parts.push(`${k}:${v}`);
    }
    return parts.join(';');
}

function extractFirstDataImageUrl(cssVal: string): string | null {
    if (!cssVal || !cssVal.includes('data:image/')) return null;
    const m = cssVal.match(/url\(\s*['"]?(data:image\/[^'")\s]+)['"]?\s*\)/i);
    return m ? m[1] : null;
}

function unquoteCssContent(raw: string): string | null {
    if (!raw || raw === 'none' || raw === 'normal' || raw === '""' || raw === "''") return null;
    const strRegex = /'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g;
    let out = '';
    let matched = false;
    let m: RegExpExecArray | null;
    while ((m = strRegex.exec(raw)) !== null) {
        out += m[1] ?? m[2] ?? '';
        matched = true;
    }
    if (!matched) return null;
    out = out
        .replace(/\\([0-9a-f]{1,6})\s?/gi, (_f, hex) => {
            const cp = parseInt(hex, 16);
            return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
        })
        .replace(/\\(.)/g, '$1');
    return out.length > 0 ? out : null;
}

function isTransparentColor(c: string): boolean {
    if (!c) return true;
    const t = c.replace(/\s+/g, '').toLowerCase();
    return t === 'transparent' || t === 'rgba(0,0,0,0)' || t === 'rgb(0,0,0,0)';
}

function isZeroBox(v: string): boolean {
    if (!v) return true;
    return /^(?:0(?:px|em|rem|%)?\s*)+$/.test(v.trim());
}

function parsePx(v: string): number {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : 0;
}

function normalizeColorHexOrRgb(val: string): string {
    return cleanCssVal(val);
}

/**
 * Walks all active CSS rules in the live sandbox iframe (respecting @media and @supports)
 * so we know which elements had explicitly authored width/height/border/display rules
 * versus Chromium's auto-computed defaults.
 */
function buildAuthoredPropertyMap(doc: Document, win: Window): WeakMap<Element, Set<string>> {
    const map = new WeakMap<Element, Set<string>>();
    const record = (el: Element, styleDecl: CSSStyleDeclaration) => {
        let set = map.get(el);
        if (!set) {
            set = new Set<string>();
            map.set(el, set);
        }
        for (let i = 0; i < styleDecl.length; i++) {
            set.add(styleDecl[i]);
        }
    };

    const walkRules = (rules: CSSRuleList | null | undefined) => {
        if (!rules) return;
        for (let i = 0; i < rules.length; i++) {
            const rule = rules[i];
            if (rule.type === CSSRule.STYLE_RULE) {
                const sr = rule as CSSStyleRule;
                const sel = sr.selectorText;
                if (!sel || sel.includes('::') || sel.includes(':hover') || sel.includes(':focus') || sel.includes(':active')) {
                    continue;
                }
                try {
                    const matched = doc.querySelectorAll(sel);
                    for (let j = 0; j < matched.length; j++) {
                        record(matched[j], sr.style);
                    }
                } catch {}
            } else if (rule.type === CSSRule.MEDIA_RULE) {
                const mr = rule as CSSMediaRule;
                try {
                    if (!mr.conditionText || win.matchMedia(mr.conditionText).matches) {
                        walkRules(mr.cssRules);
                    }
                } catch {
                    walkRules(mr.cssRules);
                }
            } else if (rule.type === CSSRule.SUPPORTS_RULE) {
                const supr = rule as CSSSupportsRule;
                try {
                    if (!supr.conditionText || CSS.supports(supr.conditionText)) {
                        walkRules(supr.cssRules);
                    }
                } catch {}
            } else if ('cssRules' in rule) {
                try {
                    walkRules((rule as CSSGroupingRule).cssRules);
                } catch {}
            }
        }
    };

    for (let i = 0; i < doc.styleSheets.length; i++) {
        try {
            walkRules(doc.styleSheets[i].cssRules);
        } catch {}
    }

    for (const el of Array.from(doc.querySelectorAll('[style]'))) {
        record(el, (el as HTMLElement).style);
    }

    return map;
}

async function svgElementToDataUrl(svg: SVGSVGElement, w: number, h: number): Promise<string | null> {
    try {
        const clone = svg.cloneNode(true) as SVGSVGElement;
        if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        const rw = Math.max(12, Math.min(800, Math.round(w)));
        const rh = Math.max(12, Math.min(800, Math.round(h)));
        clone.setAttribute('width', String(rw));
        clone.setAttribute('height', String(rh));
        const xml = new XMLSerializer().serializeToString(clone);
        const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
        return await new Promise<string | null>((resolve) => {
            const img = new Image();
            const timer = setTimeout(() => resolve(null), 1500);
            img.onload = () => {
                clearTimeout(timer);
                try {
                    const canvas = document.createElement('canvas');
                    canvas.width = rw * 2;
                    canvas.height = rh * 2;
                    const ctx = canvas.getContext('2d');
                    if (!ctx) return resolve(null);
                    ctx.scale(2, 2);
                    ctx.drawImage(img, 0, 0, rw, rh);
                    resolve(canvas.toDataURL('image/png'));
                } catch {
                    resolve(null);
                }
            };
            img.onerror = () => {
                clearTimeout(timer);
                resolve(null);
            };
            img.src = svgUrl;
        });
    } catch {
        return null;
    }
}

function isHiddenElement(el: Element, cs: CSSStyleDeclaration): boolean {
    if (DROP_SERIALIZE_TAGS.has(el.tagName)) return true;
    if (el.tagName === 'DIALOG' && !el.hasAttribute('open')) return true;
    if (el.hasAttribute('popover') || el.hasAttribute('risu-ctrl')) return true;
    if (el.classList.contains('x-risu-GH_VEX_Head_C1')) return true;
    // Closed <details> children may report display:none in browser, so preserve them if parent <details> is kept
    const insideClosedDetails = Boolean(el.closest('details:not([open])')) && el.tagName !== 'SUMMARY';
    if (!insideClosedDetails && cs.display === 'none') return true;
    if (!insideClosedDetails && cs.visibility === 'hidden' && !el.querySelector('*')) return true;
    return false;
}

function hasAnyVisibleContent(el: Element, win: Window): boolean {
    for (const node of Array.from(el.childNodes)) {
        if (node.nodeType === Node.TEXT_NODE) {
            if ((node.textContent || '').trim().length > 0) return true;
        } else if (node.nodeType === Node.ELEMENT_NODE) {
            const child = node as Element;
            const cs = win.getComputedStyle(child);
            if (isHiddenElement(child, cs)) continue;
            if (child.tagName === 'IMG' || child.tagName === 'SVG' || child.tagName === 'HR' || child.tagName === 'BR') {
                return true;
            }
            if (extractFirstDataImageUrl(cs.backgroundImage)) return true;
            if (hasAnyVisibleContent(child, win)) return true;
        }
    }
    return false;
}

function isLayeredImageStack(el: Element, cs: CSSStyleDeclaration, win: Window): boolean {
    if (cs.position !== 'relative') return false;
    if ((el.textContent || '').trim().length > 0) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 24 || rect.height < 24 || rect.width > 1200 || rect.height > 1600) return false;
    let imageLayerCount = 0;
    let hasAbsoluteImage = false;
    for (const desc of Array.from(el.querySelectorAll('*'))) {
        const dcs = win.getComputedStyle(desc);
        if (isHiddenElement(desc, dcs)) continue;
        const isImg = desc.tagName === 'IMG' || Boolean(extractFirstDataImageUrl(dcs.backgroundImage));
        if (isImg) {
            imageLayerCount++;
            if (dcs.position === 'absolute') hasAbsoluteImage = true;
        }
    }
    return imageLayerCount >= 2 && hasAbsoluteImage;
}

function buildVisualStyleMap(
    el: HTMLElement,
    cs: CSSStyleDeclaration,
    parentCs: CSSStyleDeclaration | null,
    authored: Set<string> | undefined,
    widthPx: number,
    outTag: string
): Map<string, string> {
    const map = new Map<string, string>();
    const hasAuth = (prop: string) => Boolean(authored?.has(prop));

    // Background color & background image (gradients / non-empty overlays)
    if (!isTransparentColor(cs.backgroundColor)) {
        map.set('background-color', normalizeColorHexOrRgb(cs.backgroundColor));
    }
    if (cs.backgroundImage && cs.backgroundImage !== 'none') {
        map.set('background-image', cleanCssVal(cs.backgroundImage));
        if (cs.backgroundSize && cs.backgroundSize !== 'auto') {
            map.set('background-size', cleanCssVal(cs.backgroundSize));
        }
        if (cs.backgroundPosition && cs.backgroundPosition !== '0% 0%') {
            map.set('background-position', cleanCssVal(cs.backgroundPosition));
        }
        if (cs.backgroundRepeat && cs.backgroundRepeat !== 'repeat') {
            map.set('background-repeat', cleanCssVal(cs.backgroundRepeat));
        }
    }

    // Text color (emit when different from parent or on root/links/headings/quotes)
    if (
        cs.color &&
        (!parentCs || cs.color !== parentCs.color || outTag === 'a' || el.tagName === 'MARK' || el.classList.contains('rlog-content'))
    ) {
        map.set('color', normalizeColorHexOrRgb(cs.color));
    }

    // Typography
    if (cs.fontSize && (!parentCs || cs.fontSize !== parentCs.fontSize)) {
        map.set('font-size', cs.fontSize);
    }
    const fw = parseInt(cs.fontWeight, 10);
    const parentFw = parentCs ? parseInt(parentCs.fontWeight, 10) : 400;
    if (!Number.isNaN(fw) && fw !== parentFw) {
        const isDefaultBoldTag = outTag === 'strong' || outTag === 'th' || /^h[1-6]$/.test(outTag);
        if (!(isDefaultBoldTag && fw >= 700)) {
            map.set('font-weight', String(fw));
        }
    }
    if (cs.fontStyle === 'italic' && outTag !== 'em' && (!parentCs || parentCs.fontStyle !== 'italic')) {
        map.set('font-style', 'italic');
    } else if (cs.fontStyle === 'normal' && parentCs?.fontStyle === 'italic') {
        map.set('font-style', 'normal');
    }
    if (cs.textDecorationLine && cs.textDecorationLine !== 'none' && outTag !== 'u' && outTag !== 's' && outTag !== 'del' && outTag !== 'ins') {
        map.set('text-decoration', cs.textDecorationLine);
    }
    if (cs.textAlign && cs.textAlign !== 'start' && (!parentCs || cs.textAlign !== parentCs.textAlign)) {
        if (!(cs.textAlign === 'left' && (!parentCs || parentCs.textAlign === 'start' || parentCs.textAlign === 'left'))) {
            map.set('text-align', cs.textAlign);
        }
    }
    if (cs.letterSpacing && cs.letterSpacing !== 'normal' && (!parentCs || cs.letterSpacing !== parentCs.letterSpacing)) {
        map.set('letter-spacing', cs.letterSpacing);
    }
    if (cs.lineHeight && cs.lineHeight !== 'normal' && (!parentCs || cs.lineHeight !== parentCs.lineHeight)) {
        map.set('line-height', cs.lineHeight);
    }
    if (cs.whiteSpace && (cs.whiteSpace === 'pre-wrap' || cs.whiteSpace === 'pre' || cs.whiteSpace === 'nowrap')) {
        map.set('white-space', cs.whiteSpace);
    }
    if (
        (hasAuth('font-family') || outTag === 'pre' || el.tagName === 'CODE') &&
        cs.fontFamily &&
        (!parentCs || cs.fontFamily !== parentCs.fontFamily)
    ) {
        map.set('font-family', cleanCssVal(cs.fontFamily));
    }

    // Borders
    const sides = ['Top', 'Right', 'Bottom', 'Left'] as const;
    const borderVals = sides.map((s) => {
        const w = cs[`border${s}Width` as keyof CSSStyleDeclaration] as string;
        const st = cs[`border${s}Style` as keyof CSSStyleDeclaration] as string;
        const col = cs[`border${s}Color` as keyof CSSStyleDeclaration] as string;
        if (!w || w === '0px' || !st || st === 'none' || isTransparentColor(col)) return '';
        return `${w} ${st} ${normalizeColorHexOrRgb(col)}`;
    });
    if (borderVals[0] && borderVals.every((v) => v === borderVals[0])) {
        map.set('border', borderVals[0]);
    } else {
        sides.forEach((s, idx) => {
            if (borderVals[idx]) map.set(`border-${s.toLowerCase()}`, borderVals[idx]);
        });
    }
    if (cs.borderRadius && !isZeroBox(cs.borderRadius)) {
        map.set('border-radius', cs.borderRadius);
    }
    if (cs.boxShadow && cs.boxShadow !== 'none') {
        map.set('box-shadow', cleanCssVal(cs.boxShadow));
    }
    if (cs.textShadow && cs.textShadow !== 'none') {
        map.set('text-shadow', cleanCssVal(cs.textShadow));
    }
    if (cs.opacity && cs.opacity !== '1') {
        map.set('opacity', cs.opacity);
    }

    // Spacing (padding & margin)
    if (cs.padding && !isZeroBox(cs.padding)) {
        map.set('padding', cs.padding);
    }
    if (cs.margin && !isZeroBox(cs.margin)) {
        // Avoid browser auto-computed huge side margins for margin: 0 auto
        const ml = el.style.marginLeft;
        const mr = el.style.marginRight;
        if (ml === 'auto' && mr === 'auto') {
            map.set('margin', `${cs.marginTop} auto ${cs.marginBottom} auto`);
        } else {
            map.set('margin', cs.margin);
        }
    }

    // Explicit authored dimensions (never lock normal flow <p>/<div> to fixed iframe width!)
    if (outTag === 'img') {
        const isAvatar = el.classList.contains('rlog-avatar');
        map.set('max-width', '100%');
        if (isAvatar) {
            map.set('width', '36px');
            map.set('height', '36px');
            map.set('object-fit', 'cover');
            map.set('display', 'inline-block');
        } else {
            if (hasAuth('width')) {
                const rw = parsePx(cs.width);
                if (rw > 0 && rw < widthPx * 0.92) map.set('width', `${Math.round(rw)}px`);
            }
            if (hasAuth('height') && cs.objectFit && cs.objectFit !== 'fill') {
                const rh = parsePx(cs.height);
                if (rh > 0) map.set('height', `${Math.round(rh)}px`);
                map.set('object-fit', cs.objectFit);
            } else {
                map.set('height', 'auto');
            }
            if (cs.display === 'block') map.set('display', 'block');
        }
    } else {
        if (hasAuth('max-width') && cs.maxWidth && cs.maxWidth !== 'none') {
            map.set('max-width', cs.maxWidth);
        }
        if (hasAuth('width') && cs.width && cs.width !== 'auto') {
            const rw = parsePx(cs.width);
            const parentW = el.parentElement ? el.parentElement.getBoundingClientRect().width : widthPx;
            if (rw > 0 && parentW > 0 && Math.abs(rw - parentW) <= 3) {
                map.set('width', '100%');
            } else if (rw > 0 && rw < widthPx * 0.92) {
                map.set('width', `${Math.round(rw)}px`);
                map.set('max-width', '100%');
            }
        }
        if (hasAuth('height') && cs.height && cs.height !== 'auto') {
            const rh = parsePx(cs.height);
            if (rh > 0 && rh <= 600) {
                map.set('height', `${Math.round(rh)}px`);
            }
        }
        if (hasAuth('min-height') && cs.minHeight && !isZeroBox(cs.minHeight)) {
            map.set('min-height', cs.minHeight);
        }
    }

    // Display nuances (only when meaningful for rich editors)
    if (outTag === 'span' && (cs.display === 'inline-block' || cs.display === 'block')) {
        map.set('display', cs.display);
    } else if (outTag === 'div' && cs.display === 'inline-block') {
        map.set('display', 'inline-block');
    } else if (outTag === 'table') {
        map.set('border-collapse', cs.borderCollapse || 'collapse');
        if (!map.has('width')) map.set('width', '100%');
    }
    if (cs.verticalAlign && cs.verticalAlign !== 'baseline' && (outTag === 'td' || outTag === 'th' || outTag === 'img' || map.get('display') === 'inline-block')) {
        map.set('vertical-align', cs.verticalAlign);
    }
    if (cs.overflow === 'hidden' && map.has('border-radius')) {
        map.set('overflow', 'hidden');
    }
    if (outTag === 'hr') {
        map.set('border', 'none');
        if (!map.has('border-top')) {
            map.set('border-top', borderVals[0] || '1px solid rgba(148,163,184,0.35)');
        }
    }

    return map;
}

/**
 * Renders fullHtml inside a real hidden Chromium <iframe> so ALL CSS (@media, specificity,
 * !important, :root & scoped CSS vars, backgroundHTML, moduleBackgroundEmbedding, ::before/::after,
 * display:none) is computed by the real browser engine, then serializes clean ArcaLive/Froala/
 * Naver/Samsung Notes-safe inline HTML for each message node.
 */
async function buildLiveInlinedNodes(params: {
    fullHtml: string;
    widthPx: number;
    bgColor: string;
    cardBg: string;
    textColor: string;
}): Promise<{
    inlinedHeaderHtml: string;
    inlinedMessageNodes: string[];
    rootWrapperStyle: string;
    wrapWrapperStyle: string;
}> {
    const iframe = document.createElement('iframe');
    iframe.style.cssText = `position:fixed;left:-99999px;top:0;width:${params.widthPx}px;height:1400px;border:0;visibility:hidden;pointer-events:none;z-index:-1;`;
    document.body.appendChild(iframe);

    try {
        const doc = iframe.contentDocument;
        const win = iframe.contentWindow;
        if (!doc || !win) {
            throw new Error('Sandbox iframe unavailable');
        }

        // Strip any stray <script> tags before writing to sandbox document
        const safeDocHtml = params.fullHtml.replace(/<script\b[\s\S]*?<\/script>/gi, '');
        doc.open();
        doc.write(safeDocHtml);
        doc.close();

        await waitForImagesLoaded(doc.body);
        await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

        const authoredMap = buildAuthoredPropertyMap(doc, win);

        const buildPseudoHtml = (el: Element, pseudo: '::before' | '::after'): string => {
            const pcs = win.getComputedStyle(el, pseudo);
            if (!pcs || pcs.display === 'none' || pcs.visibility === 'hidden') return '';
            const bgData = extractFirstDataImageUrl(pcs.backgroundImage);
            if (bgData) {
                const pw = parsePx(pcs.width);
                const ph = parsePx(pcs.height);
                const st = new Map<string, string>();
                st.set('display', pcs.display === 'block' ? 'block' : 'inline-block');
                st.set('max-width', '100%');
                if (pw > 0 && pw < params.widthPx) st.set('width', `${Math.round(pw)}px`);
                if (ph > 0 && ph < 600) st.set('height', `${Math.round(ph)}px`);
                else st.set('height', 'auto');
                st.set('vertical-align', 'middle');
                if (pcs.borderRadius && !isZeroBox(pcs.borderRadius)) st.set('border-radius', pcs.borderRadius);
                if (pcs.margin && !isZeroBox(pcs.margin)) st.set('margin', pcs.margin);
                return `<img src="${bgData}" alt="RisuAI asset" style="${serializeStyleMap(st)}" />`;
            }
            const text = unquoteCssContent(pcs.content);
            if (!text) return '';
            const st = new Map<string, string>();
            if (pcs.color) st.set('color', normalizeColorHexOrRgb(pcs.color));
            if (!isTransparentColor(pcs.backgroundColor)) st.set('background-color', normalizeColorHexOrRgb(pcs.backgroundColor));
            if (pcs.fontSize) st.set('font-size', pcs.fontSize);
            if (pcs.fontWeight && pcs.fontWeight !== '400') st.set('font-weight', pcs.fontWeight);
            if (pcs.fontStyle === 'italic') st.set('font-style', 'italic');
            if (pcs.padding && !isZeroBox(pcs.padding)) st.set('padding', pcs.padding);
            if (pcs.margin && !isZeroBox(pcs.margin)) st.set('margin', pcs.margin);
            if (pcs.borderRadius && !isZeroBox(pcs.borderRadius)) st.set('border-radius', pcs.borderRadius);
            const tag = pcs.display === 'block' ? 'div' : 'span';
            const styleStr = serializeStyleMap(st);
            return `<${tag}${styleStr ? ` style="${styleStr}"` : ''}>${escapeHtml(text)}</${tag}>`;
        };

        const serializeNode = async (
            node: Node,
            parentCs: CSSStyleDeclaration | null,
            extraStyle?: Map<string, string>
        ): Promise<string> => {
            if (node.nodeType === Node.TEXT_NODE) {
                return escapeHtml(node.textContent || '');
            }
            if (node.nodeType !== Node.ELEMENT_NODE) {
                return '';
            }

            const el = node as HTMLElement;
            const cs = win.getComputedStyle(el);
            if (isHiddenElement(el, cs)) {
                return '';
            }

            // Unwrap <button> if it wraps an image; otherwise remove interactive UI trigger buttons
            if (el.tagName === 'BUTTON') {
                const hasImg = Boolean(el.querySelector('img')) || Boolean(extractFirstDataImageUrl(cs.backgroundImage));
                if (!hasImg) return '';
                let inner = '';
                for (const ch of Array.from(el.childNodes)) {
                    inner += await serializeNode(ch, parentCs);
                }
                return inner;
            }

            // Convert visible <svg> to PNG <img> so rich editors never strip or expose SVG code
            if (el.tagName.toUpperCase() === 'SVG') {
                const rect = el.getBoundingClientRect();
                if (rect.width < 10 || rect.height < 10) return '';
                const dataUrl = await svgElementToDataUrl(el as unknown as SVGSVGElement, rect.width, rect.height);
                if (!dataUrl) return '';
                return `<img src="${dataUrl}" alt="icon" style="width:${Math.round(rect.width)}px;height:${Math.round(rect.height)}px;max-width:100%;display:inline-block;vertical-align:middle;" />`;
            }

            // Rasterize layered position:absolute image stacks (standing sprite + expression overlay) into one crisp <img>
            if (isLayeredImageStack(el, cs, win)) {
                try {
                    const rect = el.getBoundingClientRect();
                    const canvas = await toCanvas(el, {
                        width: Math.ceil(rect.width),
                        height: Math.ceil(rect.height),
                        pixelRatio: 1.5,
                        cacheBust: false,
                        skipFonts: true,
                    });
                    const du = canvas.toDataURL('image/png');
                    if (du.startsWith('data:image/png')) {
                        const st = new Map<string, string>();
                        st.set('max-width', '100%');
                        if (rect.width < params.widthPx * 0.92) st.set('width', `${Math.round(rect.width)}px`);
                        st.set('height', 'auto');
                        st.set('display', 'block');
                        if (cs.borderRadius && !isZeroBox(cs.borderRadius)) st.set('border-radius', cs.borderRadius);
                        if (cs.margin && !isZeroBox(cs.margin)) st.set('margin', cs.margin);
                        if (extraStyle) for (const [k, v] of extraStyle) st.set(k, v);
                        return `<img src="${du}" alt="RisuAI asset" style="${serializeStyleMap(st)}" />`;
                    }
                } catch {}
            }

            // CRITICAL: Convert empty elements with CSS background-image: url(data:image/...) into REAL <img>!
            // Rich editors (ArcaLive/Froala, Naver, Tistory, Samsung Notes) strip background-image & collapse empty divs!
            const bgDataUrl = extractFirstDataImageUrl(cs.backgroundImage);
            if (bgDataUrl && el.tagName !== 'IMG' && !hasAnyVisibleContent(el, win)) {
                const rect = el.getBoundingClientRect();
                const st = new Map<string, string>();
                st.set('max-width', '100%');
                const isCover = cs.backgroundSize.includes('cover');
                if (rect.width > 0 && rect.width < params.widthPx * 0.95) {
                    st.set('width', `${Math.round(rect.width)}px`);
                }
                if (rect.height > 0 && isCover && rect.width > 0 && (rect.height <= 180 || rect.width / rect.height > 1.9)) {
                    st.set('height', `${Math.round(rect.height)}px`);
                    st.set('object-fit', 'cover');
                } else {
                    st.set('height', 'auto');
                }
                st.set('display', cs.display.startsWith('inline') ? 'inline-block' : 'block');
                if (cs.borderRadius && !isZeroBox(cs.borderRadius)) st.set('border-radius', cs.borderRadius);
                const bw = cs.borderTopWidth;
                if (bw && bw !== '0px' && cs.borderTopStyle !== 'none' && !isTransparentColor(cs.borderTopColor)) {
                    st.set('border', `${bw} ${cs.borderTopStyle} ${normalizeColorHexOrRgb(cs.borderTopColor)}`);
                }
                if (cs.boxShadow && cs.boxShadow !== 'none') st.set('box-shadow', cleanCssVal(cs.boxShadow));
                if (cs.margin && !isZeroBox(cs.margin)) st.set('margin', cs.margin);
                if (extraStyle) for (const [k, v] of extraStyle) st.set(k, v);
                return `<img src="${bgDataUrl}" alt="RisuAI asset" style="${serializeStyleMap(st)}" />`;
            }

            // Convert relative+absolute progress bars (common in RPG status windows) into gradient-filled divs
            if (cs.position === 'relative') {
                const rect = el.getBoundingClientRect();
                if (rect.width >= 40 && rect.height >= 4 && rect.height <= 42) {
                    const visKids = Array.from(el.children).filter((k) => !isHiddenElement(k, win.getComputedStyle(k)));
                    const fillKid = visKids.find((k) => {
                        const kcs = win.getComputedStyle(k);
                        return kcs.position === 'absolute' && !(k.textContent || '').trim() && !isTransparentColor(kcs.backgroundColor);
                    });
                    if (fillKid && visKids.length <= 3) {
                        const fillCs = win.getComputedStyle(fillKid);
                        const fillRect = fillKid.getBoundingClientRect();
                        const pct = Math.max(0, Math.min(100, (fillRect.width / Math.max(1, rect.width)) * 100)).toFixed(1);
                        const st = buildVisualStyleMap(el, cs, parentCs, authoredMap.get(el), params.widthPx, 'div');
                        const barBg = !isTransparentColor(cs.backgroundColor) ? normalizeColorHexOrRgb(cs.backgroundColor) : 'rgba(255,255,255,0.1)';
                        const fillCol = normalizeColorHexOrRgb(fillCs.backgroundColor);
                        st.set('background-image', `linear-gradient(to right, ${fillCol} ${pct}%, ${barBg} ${pct}%)`);
                        st.set('height', `${Math.round(rect.height)}px`);
                        st.set('line-height', `${Math.round(rect.height)}px`);
                        st.set('text-align', 'center');
                        if (extraStyle) for (const [k, v] of extraStyle) st.set(k, v);
                        const labelText = visKids
                            .filter((k) => k !== fillKid)
                            .map((k) => (k.textContent || '').trim())
                            .filter(Boolean)
                            .join(' ');
                        const styleStr = serializeStyleMap(st);
                        return `<div style="${styleStr}">${escapeHtml(labelText) || '&nbsp;'}</div>`;
                    }
                }
            }

            // Normalize tag names for 100% rich-editor compatibility (ArcaLive/Froala, Naver, Tistory, Notes)
            let outTag = el.tagName.toLowerCase();
            if (el.tagName === 'MARK') {
                const mk = el.getAttribute('risu-mark');
                outTag = (mk === 'blockquote1' || mk === 'blockquote2') ? 'div' : 'span';
            } else if (el.tagName === 'CODE' && el.parentElement?.tagName !== 'PRE') {
                outTag = 'span';
            } else if (el.tagName === 'B') {
                outTag = 'strong';
            } else if (el.tagName === 'I') {
                outTag = 'em';
            } else if (el.tagName === 'STRIKE') {
                outTag = 's';
            } else if (BLOCK_NORMALIZE_TAGS.has(el.tagName)) {
                outTag = 'div';
            } else if (!SAFE_KEEP_TAGS.has(el.tagName)) {
                outTag = (cs.display === 'block' || cs.display === 'flex' || cs.display === 'grid') ? 'div' : 'span';
            }

            // Self-closing void tags
            if (outTag === 'br') return '<br />';
            if (outTag === 'hr') {
                const st = buildVisualStyleMap(el, cs, parentCs, authoredMap.get(el), params.widthPx, 'hr');
                if (extraStyle) for (const [k, v] of extraStyle) st.set(k, v);
                return `<hr style="${serializeStyleMap(st)}" />`;
            }
            if (outTag === 'img') {
                const src = el.getAttribute('src') || '';
                if (!src) return '';
                const alt = escapeHtml(el.getAttribute('alt') || 'RisuAI asset');
                const st = buildVisualStyleMap(el, cs, parentCs, authoredMap.get(el), params.widthPx, 'img');
                if (extraStyle) for (const [k, v] of extraStyle) st.set(k, v);
                return `<img src="${escapeHtml(src)}" alt="${alt}" style="${serializeStyleMap(st)}" />`;
            }

            const st = buildVisualStyleMap(el, cs, parentCs, authoredMap.get(el), params.widthPx, outTag);
            if (el.tagName === 'MARK') {
                const mk = el.getAttribute('risu-mark');
                if (mk === 'quote1' || mk === 'quote2') {
                    st.set('background-color', 'transparent');
                }
            }
            if (extraStyle) {
                for (const [k, v] of extraStyle) {
                    if (!st.has(k)) st.set(k, v);
                }
            }

            const beforeHtml = buildPseudoHtml(el, '::before');
            const afterHtml = buildPseudoHtml(el, '::after');

            // Convert CSS Grid (multi-column status windows) into universal HTML <table>
            const visElChildren = Array.from(el.children).filter((k) => !isHiddenElement(k, win.getComputedStyle(k)));
            const rowGap = parsePx(cs.rowGap) > 0 ? cs.rowGap : '';
            const colGap = parsePx(cs.columnGap) > 0 ? cs.columnGap : '';

            if ((cs.display === 'grid' || cs.display === 'inline-grid') && visElChildren.length >= 2) {
                const colTracks = (cs.gridTemplateColumns || '').trim().split(/\s+/).filter(Boolean);
                const colCount = colTracks.length;
                if (colCount >= 2 && colCount <= 8) {
                    const rowsHtml: string[] = [];
                    for (let r = 0; r < visElChildren.length; r += colCount) {
                        const cells: string[] = [];
                        for (let c = 0; c < colCount; c++) {
                            const kid = visElChildren[r + c];
                            if (kid) {
                                const kidHtml = await serializeNode(kid, cs);
                                cells.push(`<td style="vertical-align:top;padding:0;">${kidHtml}</td>`);
                            } else {
                                cells.push('<td style="padding:0;"></td>');
                            }
                        }
                        rowsHtml.push(`<tr>${cells.join('')}</tr>`);
                    }
                    const spacing = `${colGap || '6px'} ${rowGap || '6px'}`;
                    const styleStr = serializeStyleMap(st);
                    return `<div${styleStr ? ` style="${styleStr}"` : ''}>${beforeHtml}<table style="width:100%;border-collapse:separate;border-spacing:${spacing};table-layout:fixed;"><tbody>${rowsHtml.join('')}</tbody></table>${afterHtml}</div>`;
                }
            }

            // Convert Flex rows/columns into universal table / block / inline-block layouts
            const hasDirectNonEmptyText = Array.from(el.childNodes).some(
                (n) => n.nodeType === Node.TEXT_NODE && (n.textContent || '').trim().length > 0
            );
            if ((cs.display === 'flex' || cs.display === 'inline-flex') && visElChildren.length >= 2 && !hasDirectNonEmptyText) {
                const isColumn = cs.flexDirection.startsWith('column');
                if (isColumn) {
                    let inner = beforeHtml;
                    for (let idx = 0; idx < visElChildren.length; idx++) {
                        const kidExtra = rowGap && idx < visElChildren.length - 1
                            ? new Map<string, string>([['margin-bottom', rowGap]])
                            : undefined;
                        inner += await serializeNode(visElChildren[idx], cs, kidExtra);
                    }
                    inner += afterHtml;
                    const styleStr = serializeStyleMap(st);
                    return `<div${styleStr ? ` style="${styleStr}"` : ''}>${inner}</div>`;
                } else if (cs.flexWrap !== 'wrap') {
                    const vAlign = cs.alignItems === 'center' ? 'middle' : cs.alignItems === 'flex-end' ? 'bottom' : 'top';
                    const isSpaceBetween = cs.justifyContent === 'space-between';
                    const isRight = cs.justifyContent === 'flex-end';
                    const cells: string[] = [];
                    for (let idx = 0; idx < visElChildren.length; idx++) {
                        const kid = visElChildren[idx];
                        const kRect = kid.getBoundingClientRect();
                        const kidHtml = await serializeNode(kid, cs);
                        const tdSt = new Map<string, string>();
                        tdSt.set('vertical-align', vAlign);
                        tdSt.set('padding', '0');
                        if (colGap && idx < visElChildren.length - 1) {
                            tdSt.set('padding-right', colGap);
                        }
                        if (kid.tagName === 'IMG' || (kRect.width > 0 && kRect.width <= 64 && idx === 0 && visElChildren.length === 2)) {
                            tdSt.set('width', `${Math.max(1, Math.round(kRect.width))}px`);
                            tdSt.set('white-space', 'nowrap');
                        }
                        if (isSpaceBetween && idx === visElChildren.length - 1) {
                            tdSt.set('text-align', 'right');
                        } else if (isRight) {
                            tdSt.set('text-align', 'right');
                        }
                        cells.push(`<td style="${serializeStyleMap(tdSt)}">${kidHtml}</td>`);
                    }
                    const styleStr = serializeStyleMap(st);
                    return `<div${styleStr ? ` style="${styleStr}"` : ''}>${beforeHtml}<table style="width:100%;border-collapse:collapse;"><tbody><tr>${cells.join('')}</tr></tbody></table>${afterHtml}</div>`;
                } else {
                    // flex-wrap: wrap (badges / chips) -> inline-block children
                    let inner = beforeHtml;
                    for (let idx = 0; idx < visElChildren.length; idx++) {
                        const kidExtra = new Map<string, string>([
                            ['display', 'inline-block'],
                            ['vertical-align', 'middle'],
                        ]);
                        if (colGap) kidExtra.set('margin-right', colGap);
                        if (rowGap) kidExtra.set('margin-bottom', rowGap);
                        inner += await serializeNode(visElChildren[idx], cs, kidExtra);
                    }
                    inner += afterHtml;
                    const styleStr = serializeStyleMap(st);
                    return `<div${styleStr ? ` style="${styleStr}"` : ''}>${inner}</div>`;
                }
            }

            // Standard element serialization
            let childrenHtml = '';
            for (const ch of Array.from(el.childNodes)) {
                childrenHtml += await serializeNode(ch, cs);
            }

            const attrs: string[] = [];
            const styleStr = serializeStyleMap(st);
            if (styleStr) attrs.push(`style="${styleStr}"`);
            if (outTag === 'a') {
                const href = el.getAttribute('href') || '';
                if (/^https?:\/\//i.test(href)) {
                    attrs.push(`href="${escapeHtml(href)}"`);
                    attrs.push('target="_blank"');
                    attrs.push('rel="noopener noreferrer"');
                }
            } else if (outTag === 'td' || outTag === 'th') {
                const colSpan = el.getAttribute('colspan');
                const rowSpan = el.getAttribute('rowspan');
                if (colSpan) attrs.push(`colspan="${escapeHtml(colSpan)}"`);
                if (rowSpan) attrs.push(`rowspan="${escapeHtml(rowSpan)}"`);
            } else if (outTag === 'details' && el.hasAttribute('open')) {
                attrs.push('open');
            }

            const attrPart = attrs.length > 0 ? ' ' + attrs.join(' ') : '';
            return `<${outTag}${attrPart}>${beforeHtml}${childrenHtml}${afterHtml}</${outTag}>`;
        };

        const rootEl = doc.querySelector('.rlog-root') as HTMLElement | null;
        const rootCs = rootEl ? win.getComputedStyle(rootEl) : win.getComputedStyle(doc.body);

        const headerEl = doc.querySelector('.rlog-header') as HTMLElement | null;
        const inlinedHeaderHtml = headerEl ? await serializeNode(headerEl, rootCs) : '';

        const msgEls = Array.from(doc.querySelectorAll<HTMLElement>('.rlog-msg'));
        const inlinedMessageNodes: string[] = [];
        for (const msgEl of msgEls) {
            inlinedMessageNodes.push(await serializeNode(msgEl, rootCs));
        }

        const rootWrapperStyle = `background-color:${params.bgColor};color:${params.textColor};font-family:-apple-system,BlinkMacSystemFont,'Pretendard','Noto Sans KR','Segoe UI',Roboto,sans-serif;line-height:1.7;padding:18px 14px;border-radius:12px;word-break:break-word;`;
        const wrapWrapperStyle = 'max-width:780px;margin:0 auto;';

        return {
            inlinedHeaderHtml,
            inlinedMessageNodes,
            rootWrapperStyle,
            wrapWrapperStyle,
        };
    } finally {
        document.body.removeChild(iframe);
    }
}

async function buildRenderedLogBundle(options: LogExportOptions): Promise<RenderedLogBundle> {
    const { char, chatName, messages, includeSpeakerNames, includeAvatars, includeCustomCss, onProgress } = options;
    const db = DBState.db;
    const cs = db.colorScheme;
    const rootStyle = typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : null;
    const readCssVar = (name: string, fallback: string) => {
        const v = rootStyle?.getPropertyValue(name)?.trim();
        return v || fallback;
    };
    const bgColor = cs?.bgcolor || '#1a1b1e';
    const cardBg = cs?.darkbg || '#23262d';
    const textColor = cs?.textcolor || '#e8ecf2';
    const textColor2 = cs?.textcolor2 || '#9ca3af';
    const borderColor = cs?.darkborderc || '#343844';
    const fontColorStandard = readCssVar('--FontColorStandard', textColor);
    const fontColorBold = readCssVar('--FontColorBold', textColor);
    const fontColorItalic = readCssVar('--FontColorItalic', '#8c8d93');
    const fontColorItalicBold = readCssVar('--FontColorItalicBold', '#8c8d93');
    const fontColorQuote1 = readCssVar('--FontColorQuote1', '#8c8d93');
    const fontColorQuote2 = readCssVar('--FontColorQuote2', '#8c8d93');
    const userName = getUserName();
    const charName = char.name || 'Character';

    onProgress?.(5, '프로필 및 스타일 준비 중...');

    // Per-export cache prevents stale assets after replacement and avoids unbounded RAM retention
    const exportDataUrlCache = new Map<string, string>();

    // Ensure parser.svelte.ts asset cache is synchronized with this character & active modules
    if (char.type === 'character') {
        resetAssetsCache(char.additionalAssets ?? [], char.emotionImages ?? [], getModuleAssets());
    }

    let charAvatarDataUrl = '';
    let userAvatarDataUrl = '';
    if (includeAvatars) {
        if (char.image) {
            charAvatarDataUrl = (await resolveUrlToDataUrl(char.image, char, exportDataUrlCache)) || '';
        }
        const uIcon = getUserIcon();
        if (uIcon) {
            userAvatarDataUrl = (await resolveUrlToDataUrl(uIcon, char, exportDataUrlCache)) || '';
        }
    }

    let extraCss = '';
    if (includeCustomCss) {
        const rawCustomCss = db.customCSS || '';
        if (rawCustomCss.trim()) {
            extraCss += '\n/* RisuAI Custom CSS */\n' + (await inlineCssUrls(rawCustomCss, char, exportDataUrlCache));
        }
        // Mirror BackgroundDom.svelte: include BOTH char.backgroundHTML AND active moduleBackgroundEmbedding!
        const charBgHtml = char.type !== 'group' ? (char.backgroundHTML || '') : '';
        const modBgHtml = get(moduleBackgroundEmbedding) || '';
        const combinedBgHtml = (charBgHtml + '\n' + modBgHtml).trim();
        if (combinedBgHtml) {
            const parsedBg = await ParseMarkdown(
                risuChatParser(combinedBgHtml, {
                    chara: char,
                    chatID: -1,
                    rmVar: true,
                    visualize: true,
                }),
                char,
                'back',
                -1
            );
            const inlinedBg = await inlineImagesInHtmlFragment(parsedBg, char, exportDataUrlCache);
            const styleMatch = inlinedBg.match(/<style[\s\S]*?<\/style>/gi);
            if (styleMatch) {
                extraCss += '\n/* Character & Module Background Embedding Styles */\n' + styleMatch.map((s) => s.replace(/^<style[^>]*>|<\/style>$/gi, '')).join('\n');
            }
        }
    }

    const messageNodesHtml: string[] = [];
    const renderedMessages: RenderedMessageRecord[] = [];

    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        const pct = 10 + Math.round(((i + 1) / Math.max(1, messages.length)) * 70);
        onProgress?.(pct, `메시지 렌더링 & 에셋 임베딩 (${i + 1}/${messages.length})...`);

        const rawCleaned = stripExcludedLogBlocks(msg.data ?? '');
        if (!rawCleaned) continue;

        const cbsConditions: CbsConditions = {
            firstmsg: msg.index === -1,
            chatRole: msg.role,
        };
        const parsedCbs = stripExcludedLogBlocks(
            risuChatParser(rawCleaned, {
                chara: char,
                chatID: msg.index,
                rmVar: true,
                visualize: true,
                cbsConditions,
            })
        );
        if (!parsedCbs) continue;
        // CRITICAL: Use mode='normal' (NOT 'notrim') so trimMarkdown decodes <risu-style> back into real <style> blocks!
        const renderedMd = await ParseMarkdown(parsedCbs, char, 'normal', msg.index, cbsConditions);
        const inlinedBody = await inlineImagesInHtmlFragment(renderedMd, char, exportDataUrlCache);

        const isUser = msg.role === 'user';
        const speaker = isUser ? userName : (msg.name || charName);
        const avatar = isUser ? userAvatarDataUrl : charAvatarDataUrl;
        const badge = msg.index === -1 ? '첫 메시지' : `#${msg.index + 1}`;

        const avatarHtml =
            includeAvatars && avatar
                ? `<img class="rlog-avatar" src="${avatar}" alt="${escapeHtml(speaker)}" />`
                : '';

        const headerPart = includeSpeakerNames
            ? `<div class="rlog-msg-head">
                    ${avatarHtml}
                    <div class="rlog-speaker-wrap">
                        <span class="rlog-speaker">${escapeHtml(speaker)}</span>
                        <span class="rlog-badge">${badge}</span>
                    </div>
               </div>`
            : '';

        const fullNodeHtml = `<article class="rlog-msg risu-chat ${isUser ? 'rlog-user' : 'rlog-char'}">
                ${headerPart}
                <div class="rlog-content chattext prose prose-invert">${inlinedBody}</div>
            </article>`;
        messageNodesHtml.push(fullNodeHtml);
        renderedMessages.push({
            index: msg.index,
            badge,
            fullNodeHtml,
        });
    }

    const headerHtml = `<header class="rlog-header">
        <div class="rlog-title">${escapeHtml(charName)} — ${escapeHtml(chatName || 'Chat Log')}</div>
        <div class="rlog-meta">${messages.length} messages · Exported from Android RisuAI</div>
    </header>`;

    const bodyStyles = `
        :root {
            --FontColorStandard: ${fontColorStandard};
            --FontColorBold: ${fontColorBold};
            --FontColorItalic: ${fontColorItalic};
            --FontColorItalicBold: ${fontColorItalicBold};
            --FontColorQuote1: ${fontColorQuote1};
            --FontColorQuote2: ${fontColorQuote2};
            --risu-theme-bgcolor: ${bgColor};
            --risu-theme-darkbg: ${cardBg};
            --risu-theme-textcolor: ${textColor};
            --risu-theme-textcolor2: ${textColor2};
            --risu-theme-darkborderc: ${borderColor};
            --risu-theme-borderc: ${cs?.borderc || borderColor};
            --risu-theme-selected: ${cs?.selected || '#3b82f6'};
        }
        * { box-sizing: border-box; }
        body, .rlog-root {
            margin: 0;
            padding: 0;
            background: ${bgColor};
            color: ${textColor};
            font-family: -apple-system, BlinkMacSystemFont, "Pretendard", "Apple SD Gothic Neo", "Noto Sans KR", "Segoe UI", Roboto, sans-serif;
            line-height: 1.7;
            word-break: break-word;
            overflow-wrap: anywhere;
        }
        .rlog-wrap {
            max-width: 820px;
            margin: 0 auto;
            padding: 24px 18px 40px;
        }
        .rlog-header {
            padding: 16px 18px;
            margin-bottom: 18px;
            border-radius: 12px;
            background: ${cardBg};
            border: 1px solid ${borderColor};
        }
        .rlog-title {
            font-size: 1.25rem;
            font-weight: 700;
            color: ${textColor};
        }
        .rlog-meta {
            margin-top: 4px;
            font-size: 0.82rem;
            color: ${textColor2};
        }
        .rlog-msg {
            background: ${cardBg};
            border: 1px solid ${borderColor};
            border-radius: 12px;
            padding: 16px 18px;
            margin-bottom: 14px;
        }
        .rlog-msg.rlog-user {
            border-left: 3px solid #60a5fa;
        }
        .rlog-msg.rlog-char {
            border-left: 3px solid #34d399;
        }
        .rlog-msg-head {
            display: flex;
            align-items: center;
            gap: 10px;
            margin-bottom: 10px;
            padding-bottom: 8px;
            border-bottom: 1px solid rgba(255,255,255,0.08);
        }
        .rlog-avatar {
            width: 38px;
            height: 38px;
            border-radius: 50%;
            object-fit: cover;
            flex-shrink: 0;
            border: 1px solid rgba(255,255,255,0.16);
        }
        .rlog-speaker-wrap {
            display: flex;
            align-items: center;
            gap: 8px;
            flex-wrap: wrap;
        }
        .rlog-speaker {
            font-weight: 700;
            font-size: 0.96rem;
            color: ${textColor};
        }
        .rlog-badge {
            font-size: 0.72rem;
            padding: 1px 7px;
            border-radius: 999px;
            background: rgba(255,255,255,0.08);
            color: ${textColor2};
        }
        .rlog-content {
            font-size: 0.96rem;
            color: ${textColor};
        }
        .rlog-content p { margin: 0 0 0.75em; }
        .rlog-content p:last-child { margin-bottom: 0; }
        .rlog-content img {
            max-width: 100%;
            height: auto;
            border-radius: 8px;
            display: inline-block;
            margin: 6px 0;
        }
        .rlog-content blockquote {
            margin: 8px 0;
            padding: 6px 12px;
            border-left: 3px solid rgba(148,163,184,0.45);
            color: ${textColor2};
            background: rgba(255,255,255,0.03);
            border-radius: 4px;
        }
        .rlog-content pre {
            background: rgba(0,0,0,0.35);
            padding: 10px 12px;
            border-radius: 8px;
            overflow-x: auto;
            font-size: 0.86rem;
        }
        .rlog-content code {
            font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        }
        .rlog-content hr {
            border: none;
            border-top: 1px solid ${borderColor};
            margin: 12px 0;
        }
        .rlog-content,
        .chattext {
            color: var(--FontColorStandard);
        }
        .rlog-content em,
        .chattext em {
            color: var(--FontColorItalic);
        }
        .rlog-content strong,
        .chattext strong {
            color: var(--FontColorBold);
        }
        .rlog-content strong em,
        .rlog-content em strong,
        .rlog-content x-em,
        .chattext strong em,
        .chattext em strong,
        .chattext x-em {
            color: var(--FontColorItalicBold);
            font-style: italic;
            font-weight: bold;
        }
        .rlog-content mark,
        .chattext mark {
            background-color: transparent !important;
            color: inherit;
        }
        .rlog-content mark[risu-mark="quote1"],
        .chattext mark[risu-mark="quote1"] {
            background-color: transparent !important;
            color: var(--FontColorQuote1);
        }
        .rlog-content mark[risu-mark="quote2"],
        .chattext mark[risu-mark="quote2"] {
            background-color: transparent !important;
            color: var(--FontColorQuote2);
        }
        .rlog-content mark[risu-mark="blockquote1"],
        .chattext mark[risu-mark="blockquote1"] {
            display: block;
            border-left: 4px solid var(--FontColorQuote1);
            background-color: color-mix(in srgb, transparent 90%, var(--FontColorQuote1) 10%) !important;
            padding: 0.5rem 1rem;
            color: var(--FontColorQuote1);
            border-radius: 4px;
        }
        .rlog-content mark[risu-mark="blockquote2"],
        .chattext mark[risu-mark="blockquote2"] {
            display: block;
            border-left: 4px solid var(--FontColorQuote2);
            background-color: color-mix(in srgb, transparent 90%, var(--FontColorQuote2) 10%) !important;
            padding: 0.5rem 1rem;
            color: var(--FontColorQuote2);
            border-radius: 4px;
        }
        ${extraCss}
    `;

    const fullHtml = `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(charName)} - ${escapeHtml(chatName || 'Chat Log')}</title>
<style>${bodyStyles}</style>
</head>
<body>
<div class="rlog-root">
<div class="rlog-wrap">
${headerHtml}
${messageNodesHtml.join('\n')}
</div>
</div>
</body>
</html>`;

    onProgress?.(84, '실제 브라우저 스타일 및 에셋 인라인 변환 중...');
    const liveWidthPx = Math.max(420, Math.min(960, options.imageWidthPx || 720));
    const live = await buildLiveInlinedNodes({
        fullHtml,
        widthPx: liveWidthPx,
        bgColor,
        cardBg,
        textColor,
    });

    const clipboardHtml = `<div style="${live.rootWrapperStyle}"><div style="${live.wrapWrapperStyle}">${live.inlinedHeaderHtml}${live.inlinedMessageNodes.join('\n')}</div></div>`;
    const plainTextFallback = htmlToPlainText(clipboardHtml);

    return {
        fullHtml,
        clipboardHtml,
        plainTextFallback,
        inlinedHeaderHtml: live.inlinedHeaderHtml,
        inlinedMessageNodes: live.inlinedMessageNodes,
        renderedMessages,
        bodyStyles,
        messageNodesHtml,
        bgColor,
        textColor,
        cardBg,
        borderColor,
        headerHtml,
        rootWrapperStyle: live.rootWrapperStyle,
        wrapWrapperStyle: live.wrapWrapperStyle,
    };
}

export interface CopyClipboardResult {
    ok: boolean;
    reason?: string;
}

const ANDROID_SAFE_CLIPBOARD_CHARS = 350_000;
const ANDROID_AUTO_SPLIT_TARGET_CHARS = 260_000;

async function reencodeDataUrlImage(
    dataUrl: string,
    maxDim: number,
    quality: number,
    bgFill = '#1e2028',
    forceConvert = false,
    preferPngForSmall = false
): Promise<string> {
    if (!dataUrl.startsWith('data:image/') || dataUrl.startsWith('data:image/svg') || dataUrl.startsWith('data:image/gif')) {
        return dataUrl;
    }
    return new Promise((resolve) => {
        const img = new Image();
        const timer = setTimeout(() => resolve(dataUrl), 2500);
        img.onload = () => {
            clearTimeout(timer);
            try {
                let w = img.naturalWidth || img.width;
                let h = img.naturalHeight || img.height;
                if (!w || !h) {
                    resolve(dataUrl);
                    return;
                }
                const origSmall = w <= 128 && h <= 128;
                if (w > maxDim || h > maxDim) {
                    const scale = Math.min(maxDim / w, maxDim / h);
                    w = Math.max(1, Math.round(w * scale));
                    h = Math.max(1, Math.round(h * scale));
                }
                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                    resolve(dataUrl);
                    return;
                }
                if (preferPngForSmall && origSmall) {
                    ctx.drawImage(img, 0, 0, w, h);
                    const png = canvas.toDataURL('image/png');
                    if (png.startsWith('data:image/png')) {
                        resolve(png);
                        return;
                    }
                }
                ctx.fillStyle = bgFill;
                ctx.fillRect(0, 0, w, h);
                ctx.drawImage(img, 0, 0, w, h);
                // Prefer JPEG for maximum paste compatibility across Android rich editors (ArcaLive, Samsung Notes, Word, blogs)
                const jpeg = canvas.toDataURL('image/jpeg', quality);
                const valid = jpeg.startsWith('data:image/jpeg');
                const best = valid && (forceConvert || jpeg.length < dataUrl.length) ? jpeg : dataUrl;
                resolve(best);
            } catch {
                resolve(dataUrl);
            }
        };
        img.onerror = () => {
            clearTimeout(timer);
            resolve(dataUrl);
        };
        img.src = dataUrl;
    });
}

/**
 * Converts webp & avif data URLs to universally supported JPEG (or PNG for tiny icons)
 * because many Android/web rich editors (Froala/ArcaLive, Naver, Samsung Notes) drop webp/avif on paste!
 */
async function normalizeUnsupportedClipboardImages(
    html: string,
    bgFill: string,
    sharedCache?: Map<string, string>
): Promise<string> {
    const regex = /data:image\/(?:webp|avif);base64,[A-Za-z0-9+/=]+/g;
    const unique = Array.from(new Set(html.match(regex) ?? []));
    if (unique.length === 0) return html;
    const replacements = new Map<string, string>();
    for (const url of unique) {
        const cached = sharedCache?.get(url);
        if (cached) {
            replacements.set(url, cached);
            continue;
        }
        const converted = await reencodeDataUrlImage(url, 1200, 0.86, bgFill, true, true);
        if (converted !== url) {
            replacements.set(url, converted);
            sharedCache?.set(url, converted);
        }
    }
    return replacements.size > 0 ? html.replace(regex, (m) => replacements.get(m) ?? m) : html;
}

async function compactHtmlImagesForClipboard(html: string, maxChars: number, bgFill = '#1e2028'): Promise<string> {
    if (html.length <= maxChars) return html;
    const dataUrlRegex = /data:image\/(?:png|jpeg|jpg|webp|avif);base64,[A-Za-z0-9+/=]+/g;
    const uniqueUrls = Array.from(new Set(html.match(dataUrlRegex) ?? []));
    if (uniqueUrls.length === 0) return html;

    const passes: [number, number][] = [
        [800, 0.78],
        [560, 0.65],
        [400, 0.50],
        [300, 0.38],
    ];
    let current = html;
    for (const [maxDim, quality] of passes) {
        if (current.length <= maxChars) break;
        const currentUnique = Array.from(new Set(current.match(dataUrlRegex) ?? []));
        const replacements = new Map<string, string>();
        for (const url of currentUnique) {
            if (url.length < 10_000) continue;
            const smaller = await reencodeDataUrlImage(url, maxDim, quality, bgFill, false);
            if (smaller.length < url.length) {
                replacements.set(url, smaller);
            }
        }
        if (replacements.size > 0) {
            current = current.replace(dataUrlRegex, (m) => replacements.get(m) ?? m);
        }
    }
    return current;
}

export async function copyTextToClipboard(text: string, label = 'RisuAI Log'): Promise<CopyClipboardResult> {
    // On Android Capacitor, ALWAYS use native ClipboardManager directly:
    // - Never fails due to expired WebView user-activation after async rendering
    // - Catches Android Binder TransactionTooLargeException and verifies clip read-back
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
        if (navigator.clipboard && navigator.clipboard.writeText) {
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
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return { ok };
    } catch {
        return { ok: false, reason: 'failed' };
    }
}

export async function exportLogAsText(options: LogExportOptions, mode: 'copy' | 'save'): Promise<void> {
    const text = await buildPlainTextLog(options);
    if (mode === 'copy') {
        const res = await copyTextToClipboard(text, `${options.chatName || 'RisuAI'} TXT`);
        if (!res.ok) {
            if (res.reason === 'too_large' || res.reason === 'truncated') {
                throw new Error('텍스트 용량이 안드로이드 클립보드 한도(~500KB)를 초과했습니다. 메시지 범위를 줄이거나 [TXT 저장]을 이용해 주세요.');
            }
            throw new Error('클립보드 복사에 실패했습니다.');
        }
    } else {
        const fileName = `${sanitizeFileName(options.chatName)}_log.txt`;
        await downloadFile(fileName, new TextEncoder().encode(text));
    }
}

export async function buildHtmlLogPreview(
    options: LogExportOptions,
    previewKind: 'inline' | 'file' = 'inline'
): Promise<string> {
    const bundle = await buildRenderedLogBundle(options);
    if (previewKind === 'file') {
        return bundle.fullHtml;
    }
    const normalized = await normalizeUnsupportedClipboardImages(bundle.clipboardHtml, bundle.cardBg);
    return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>html,body{margin:0;padding:0;background:${bundle.bgColor};}</style>
</head>
<body>${normalized}</body>
</html>`;
}

function countEmbeddedImages(html: string): number {
    const imgTags = (html.match(/<img\b/gi) ?? []).length;
    const bgUrls = (html.match(/url\(\s*['"]?data:image\//gi) ?? []).length;
    return imgTags + bgUrls;
}

/**
 * Builds ready-to-copy & ready-to-save HTML parts split by safe Android clipboard size (~260KB)
 * or fixed turn counts so full-resolution asset images and exact styles never get truncated or crushed.
 */
export async function buildSplitHtmlParts(
    options: LogExportOptions,
    splitMode: HtmlSplitMode = 'auto'
): Promise<SplitHtmlPart[]> {
    const bundle = await buildRenderedLogBundle(options);
    const totalMsgs = bundle.inlinedMessageNodes.length;
    if (totalMsgs === 0) return [];

    options.onProgress?.(88, '이미지 포맷 변환 및 파트 분할 중...');
    const normCache = new Map<string, string>();
    const normHeader = await normalizeUnsupportedClipboardImages(bundle.inlinedHeaderHtml, bundle.cardBg, normCache);
    const normNodes: string[] = [];
    for (let i = 0; i < totalMsgs; i++) {
        normNodes.push(await normalizeUnsupportedClipboardImages(bundle.inlinedMessageNodes[i], bundle.cardBg, normCache));
    }

    const wrapOpen = `<div style="${bundle.rootWrapperStyle}"><div style="${bundle.wrapWrapperStyle}">`;
    const wrapClose = `</div></div>`;
    const overhead = wrapOpen.length + wrapClose.length;
    const isNative = !!getRisuNativePlugin();
    const autoTarget = isNative ? ANDROID_AUTO_SPLIT_TARGET_CHARS : 800_000;
    const hardSubSplit = isNative ? 340_000 : 1_500_000;

    const fixedTurns =
        splitMode === '1' ? 1 :
        splitMode === '2' ? 2 :
        splitMode === '3' ? 3 :
        splitMode === '5' ? 5 :
        0;

    // Group indices into parts
    const groups: number[][] = [];
    if (splitMode === 'none') {
        groups.push(Array.from({ length: totalMsgs }, (_, i) => i));
    } else if (fixedTurns > 0) {
        let cur: number[] = [];
        let curSize = overhead + normHeader.length;
        for (let i = 0; i < totalMsgs; i++) {
            const nodeLen = normNodes[i].length;
            const hitTurnLimit = cur.length >= fixedTurns;
            const hitSizeLimit = cur.length > 0 && curSize + nodeLen > hardSubSplit;
            if (hitTurnLimit || hitSizeLimit) {
                groups.push(cur);
                cur = [];
                curSize = overhead;
            }
            cur.push(i);
            curSize += nodeLen;
        }
        if (cur.length > 0) groups.push(cur);
    } else {
        // 'auto': pack up to ~260KB per part without losing image quality
        let cur: number[] = [];
        let curSize = overhead + normHeader.length;
        for (let i = 0; i < totalMsgs; i++) {
            const nodeLen = normNodes[i].length;
            if (cur.length > 0 && curSize + nodeLen > autoTarget) {
                groups.push(cur);
                cur = [];
                curSize = overhead;
            }
            cur.push(i);
            curSize += nodeLen;
        }
        if (cur.length > 0) groups.push(cur);
    }

    const charName = options.char.name || 'Character';
    const chatName = options.chatName || 'Chat Log';
    const totalParts = groups.length;
    const parts: SplitHtmlPart[] = [];

    for (let gIdx = 0; gIdx < totalParts; gIdx++) {
        const idxs = groups[gIdx];
        const firstRec = bundle.renderedMessages[idxs[0]];
        const lastRec = bundle.renderedMessages[idxs[idxs.length - 1]];
        const turnLabel = idxs.length === 1
            ? (firstRec?.badge || `#${idxs[0] + 1}`)
            : `${firstRec?.badge || `#${idxs[0] + 1}`} ~ ${lastRec?.badge || `#${idxs[idxs.length - 1] + 1}`}`;

        // Only Part 1 carries the title header so pasting Part 1 -> Part 2 -> Part 3 flows as ONE seamless log!
        const headerInPart = gIdx === 0 ? normHeader : '';
        let clipboardHtml = `${wrapOpen}${headerInPart}${idxs.map((i) => normNodes[i]).join('\n')}${wrapClose}`;
        let compacted = false;

        if (isNative && clipboardHtml.length > ANDROID_SAFE_CLIPBOARD_CHARS) {
            options.onProgress?.(93, `파트 ${gIdx + 1}/${totalParts} 클립보드 용량 최적화 중...`);
            const optimized = await compactHtmlImagesForClipboard(clipboardHtml, ANDROID_SAFE_CLIPBOARD_CHARS, bundle.cardBg);
            if (optimized.length < clipboardHtml.length) {
                clipboardHtml = optimized;
                compacted = true;
            }
        }

        const fullHeaderInPart = gIdx === 0 ? bundle.headerHtml : '';
        const partFullHtml = `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(charName)} - ${escapeHtml(chatName)}${totalParts > 1 ? ` (Part ${gIdx + 1}/${totalParts})` : ''}</title>
<style>${bundle.bodyStyles}</style>
</head>
<body>
<div class="rlog-root">
<div class="rlog-wrap">
${fullHeaderInPart}
${idxs.map((i) => bundle.messageNodesHtml[i]).join('\n')}
</div>
</div>
</body>
</html>`;

        parts.push({
            partNumber: gIdx + 1,
            totalParts,
            turnLabel,
            messageCount: idxs.length,
            imageCount: countEmbeddedImages(clipboardHtml),
            clipboardHtml,
            plainTextFallback: htmlToPlainText(clipboardHtml),
            fullHtml: partFullHtml,
            sizeChars: clipboardHtml.length,
            sizeKb: Math.max(1, Math.round((clipboardHtml.length * 2) / 1024)),
            compacted,
        });
    }

    return parts;
}

export async function copySplitHtmlPart(
    part: SplitHtmlPart,
    mode: 'copy' | 'copy_code',
    chatName: string
): Promise<void> {
    const label = `${chatName || 'RisuAI'} HTML${part.totalParts > 1 ? ` (${part.partNumber}/${part.totalParts})` : ''}`;
    const res = mode === 'copy'
        ? await copyHtmlToClipboard(part.clipboardHtml, part.plainTextFallback, label)
        : await copyTextToClipboard(part.clipboardHtml, label);
    if (!res.ok) {
        if (res.reason === 'too_large' || res.reason === 'truncated') {
            throw new Error(
                `파트 ${part.partNumber} 용량(약 ${part.sizeKb.toLocaleString()}KB)이 안드로이드 클립보드 한도를 초과했습니다.\n[1턴씩 분할]을 선택하거나 [파일 저장]을 이용해 주세요.`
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

    // Fallback: DOM copy event setting both text/html and text/plain (same pattern as Clean Log)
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

export async function exportLogAsHtml(
    options: LogExportOptions,
    mode: 'copy' | 'copy_code' | 'save',
    splitMode: HtmlSplitMode = 'auto'
): Promise<{ compacted?: boolean; parts?: SplitHtmlPart[] }> {
    if (mode === 'save') {
        const bundle = await buildRenderedLogBundle(options);
        options.onProgress?.(98, 'HTML 파일 저장 중...');
        const fileName = `${sanitizeFileName(options.chatName)}_log.html`;
        await downloadFile(fileName, new TextEncoder().encode(bundle.fullHtml));
        return { compacted: false };
    }

    const parts = await buildSplitHtmlParts(options, splitMode);
    if (parts.length === 0) {
        throw new Error('추출할 메시지 내용이 없습니다.');
    }

    options.onProgress?.(
        98,
        parts.length > 1
            ? `파트 1/${parts.length} 복사 중...`
            : mode === 'copy'
                ? 'HTML 서식(리치) 복사 중...'
                : 'HTML 코드 복사 중...'
    );
    await copySplitHtmlPart(parts[0], mode, options.chatName);
    return {
        compacted: parts[0].compacted,
        parts,
    };
}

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
        canvas.toBlob(
            async (blob) => {
                if (!blob) {
                    reject(new Error('PNG 인코딩에 실패했습니다.'));
                    return;
                }
                const buf = new Uint8Array(await blob.arrayBuffer());
                resolve(buf);
            },
            'image/png'
        );
    });
}

export async function exportLogAsPng(
    options: LogExportOptions,
    mode: 'copy' | 'save'
): Promise<{ partCount: number }> {
    const bundle = await buildRenderedLogBundle(options);
    const widthPx = Math.max(420, Math.min(1200, options.imageWidthPx || 720));
    const pixelRatio = Math.max(1, Math.min(2, options.pixelRatio || 1.5));

    // Create off-screen render sandbox attached to DOM so computed styles & images paint accurately
    const host = document.createElement('div');
    host.style.position = 'fixed';
    host.style.left = '-99999px';
    host.style.top = '0';
    host.style.width = `${widthPx}px`;
    host.style.pointerEvents = 'none';
    host.style.zIndex = '-1';
    host.style.background = bundle.bgColor;

    const styleEl = document.createElement('style');
    styleEl.textContent = bundle.bodyStyles;
    host.appendChild(styleEl);

    const wrap = document.createElement('div');
    wrap.className = 'rlog-root';
    wrap.style.width = `${widthPx}px`;
    wrap.style.padding = '20px 18px 26px';
    wrap.style.background = bundle.bgColor;
    host.appendChild(wrap);
    document.body.appendChild(host);

    // Safe max output pixel height per PNG so Android Skia GPU never blanks out
    const MAX_CANVAS_HEIGHT_PX = 9500;
    const maxCssHeightPerSlice = Math.floor(MAX_CANVAS_HEIGHT_PX / pixelRatio);

    try {
        // Measure each item block and group into height-safe slices
        const slicesHtml: string[] = [];
        let currentItems: string[] = [bundle.headerHtml];
        wrap.innerHTML = bundle.headerHtml;
        await waitForImagesLoaded(wrap);
        let currentHeight = wrap.scrollHeight;

        for (let i = 0; i < bundle.messageNodesHtml.length; i++) {
            const nodeHtml = bundle.messageNodesHtml[i];
            const probe = document.createElement('div');
            probe.innerHTML = nodeHtml;
            wrap.appendChild(probe);
            await waitForImagesLoaded(probe);
            const h = probe.offsetHeight + 14;
            wrap.removeChild(probe);

            if (currentItems.length > 0 && currentHeight + h > maxCssHeightPerSlice && mode === 'save') {
                slicesHtml.push(currentItems.join('\n'));
                currentItems = [nodeHtml];
                currentHeight = h + 46;
            } else {
                currentItems.push(nodeHtml);
                currentHeight += h;
            }
        }
        if (currentItems.length > 0) {
            slicesHtml.push(currentItems.join('\n'));
        }

        // For copy mode, clamp pixelRatio dynamically if very tall so single clipboard image succeeds
        let effectiveRatio = pixelRatio;
        if (mode === 'copy' && currentHeight * effectiveRatio > 11000) {
            effectiveRatio = Math.max(0.75, Math.min(effectiveRatio, 10000 / Math.max(1, currentHeight)));
        }

        const baseName = sanitizeFileName(options.chatName);
        const totalSlices = slicesHtml.length;

        for (let sIdx = 0; sIdx < totalSlices; sIdx++) {
            const pct = 85 + Math.round(((sIdx + 1) / totalSlices) * 14);
            options.onProgress?.(
                pct,
                totalSlices > 1
                    ? `PNG 렌더링 중 (${sIdx + 1}/${totalSlices})...`
                    : 'PNG 이미지 렌더링 중...'
            );

            wrap.innerHTML = slicesHtml[sIdx];
            await waitForImagesLoaded(wrap);
            // Allow one paint frame so all images settle
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

            const canvas = await toCanvas(wrap, {
                width: widthPx,
                height: wrap.scrollHeight,
                pixelRatio: effectiveRatio,
                backgroundColor: bundle.bgColor,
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
                    if (!res?.ok) {
                        throw new Error('안드로이드 클립보드 이미지 복사에 실패했습니다.');
                    }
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
