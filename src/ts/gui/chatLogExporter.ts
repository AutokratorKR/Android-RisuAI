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

interface RenderedLogBundle {
    fullHtml: string;
    clipboardHtml: string;
    plainTextFallback: string;
    bodyStyles: string;
    messageNodesHtml: string[];
    bgColor: string;
    textColor: string;
    cardBg: string;
    borderColor: string;
    headerHtml: string;
}

/**
 * Splits CSS declarations or selector lists without splitting inside quotes ("...", '...')
 * or parentheses/brackets — critical so `url('data:image/png;base64,...')` is NEVER broken at `;base64,`!
 */
function splitCssRespectingDelims(input: string, delimiter: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let start = 0;
    let quote: string | null = null;
    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (quote) {
            if (ch === '\\') {
                i++;
            } else if (ch === quote) {
                quote = null;
            }
        } else if (ch === '"' || ch === "'") {
            quote = ch;
        } else if (ch === '(' || ch === '[') {
            depth++;
        } else if ((ch === ')' || ch === ']') && depth > 0) {
            depth--;
        } else if (ch === delimiter && depth === 0) {
            out.push(input.slice(start, i));
            start = i + 1;
        }
    }
    out.push(input.slice(start));
    return out;
}

interface ParsedCssRule {
    selector: string;
    decls: string;
}

/**
 * Balanced-brace CSS rule extractor that safely skips comments and @-rules
 * (@keyframes, @font-face, @media, @import, @charset) without mangling data: URIs.
 */
function extractTopLevelCssRules(cssText: string): ParsedCssRule[] {
    const rules: ParsedCssRule[] = [];
    const len = cssText.length;
    let i = 0;

    const skipWhitespaceAndComments = () => {
        while (i < len) {
            if (/\s/.test(cssText[i])) {
                i++;
            } else if (cssText[i] === '/' && cssText[i + 1] === '*') {
                const end = cssText.indexOf('*/', i + 2);
                i = end < 0 ? len : end + 2;
            } else {
                break;
            }
        }
    };

    const readBalancedBlock = (): string => {
        // Assumes cssText[i] === '{'
        const bodyStart = i + 1;
        let depth = 1;
        let quote: string | null = null;
        i++;
        while (i < len && depth > 0) {
            const ch = cssText[i];
            if (quote) {
                if (ch === '\\') {
                    i += 2;
                    continue;
                }
                if (ch === quote) quote = null;
            } else if (ch === '"' || ch === "'") {
                quote = ch;
            } else if (ch === '/' && cssText[i + 1] === '*') {
                const end = cssText.indexOf('*/', i + 2);
                i = end < 0 ? len : end + 2;
                continue;
            } else if (ch === '{') {
                depth++;
            } else if (ch === '}') {
                depth--;
            }
            i++;
        }
        return cssText.slice(bodyStart, Math.max(bodyStart, i - 1));
    };

    while (i < len) {
        skipWhitespaceAndComments();
        if (i >= len) break;

        if (cssText[i] === '@') {
            const headStart = i;
            let quote: string | null = null;
            while (i < len && cssText[i] !== '{' && cssText[i] !== ';') {
                const ch = cssText[i];
                if (quote) {
                    if (ch === '\\') i++;
                    else if (ch === quote) quote = null;
                } else if (ch === '"' || ch === "'") {
                    quote = ch;
                }
                i++;
            }
            const prelude = cssText.slice(headStart, i).trim().toLowerCase();
            if (i < len && cssText[i] === ';') {
                i++;
            } else if (i < len && cssText[i] === '{') {
                const inner = readBalancedBlock();
                // Unwrap @layer / @supports / generic screen @media; skip print/keyframes/font-face/responsive overrides
                if (prelude.startsWith('@layer') || prelude.startsWith('@supports')) {
                    rules.push(...extractTopLevelCssRules(inner));
                }
            }
            continue;
        }

        const selStart = i;
        let quote: string | null = null;
        while (i < len && cssText[i] !== '{') {
            const ch = cssText[i];
            if (quote) {
                if (ch === '\\') i++;
                else if (ch === quote) quote = null;
            } else if (ch === '"' || ch === "'") {
                quote = ch;
            } else if (ch === '/' && cssText[i + 1] === '*') {
                const end = cssText.indexOf('*/', i + 2);
                i = end < 0 ? len : end + 2;
                continue;
            }
            i++;
        }
        if (i >= len) break;
        const selector = cssText.slice(selStart, i).replace(/\/\*[\s\S]*?\*\//g, '').trim();
        const decls = readBalancedBlock();
        if (selector && decls.trim()) {
            rules.push({ selector, decls });
        }
    }

    return rules;
}

/**
 * Applies CSS rules from <style> blocks directly as inline style="..." attributes
 * so pasted HTML retains its visual design even in rich editors (ArcaLive, blogs, Samsung Notes, Word)
 * and HTML code modes that strip <style> tags and :root CSS variables.
 */
function applyStyleRulesInline(container: HTMLElement, cssText: string, baseCssVars: Record<string, string>) {
    if (!cssText || !cssText.trim()) return;
    const parsedRules = extractTopLevelCssRules(cssText);
    if (parsedRules.length === 0) return;

    // Pass 1: Collect custom --var definitions (from :root and rules) so var(--custom) resolves cleanly
    const cssVars: Record<string, string> = { ...baseCssVars };
    for (const rule of parsedRules) {
        for (const rawPart of splitCssRespectingDelims(rule.decls, ';')) {
            const part = rawPart.trim();
            if (!part) continue;
            const colon = part.indexOf(':');
            if (colon <= 0) continue;
            const prop = part.slice(0, colon).trim();
            if (!prop.startsWith('--')) continue;
            const val = part.slice(colon + 1).replace(/!important/gi, '').trim();
            if (val) cssVars[prop] = val;
        }
    }

    const resolveVars = (input: string): string => {
        let cur = input;
        for (let pass = 0; pass < 3 && cur.includes('var('); pass++) {
            const next = cur.replace(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]+))?\)/g, (_m, varName, fallback) => {
                return cssVars[varName] || (fallback ? fallback.trim() : '');
            });
            if (next === cur) break;
            cur = next;
        }
        return cur;
    };

    // Snapshot original element inline styles so explicit inline style="..." ALWAYS beats stylesheet rules
    const origInlineStyles = new Map<HTMLElement, [string, string][]>();
    for (const el of Array.from(container.querySelectorAll<HTMLElement>('[style]'))) {
        const raw = el.getAttribute('style') || '';
        const pairs: [string, string][] = [];
        for (const rawPart of splitCssRespectingDelims(raw, ';')) {
            const part = rawPart.trim();
            if (!part) continue;
            const colon = part.indexOf(':');
            if (colon <= 0) continue;
            const prop = part.slice(0, colon).trim();
            const val = resolveVars(part.slice(colon + 1).trim()).replace(/!important/gi, '').trim();
            if (prop && val && !prop.startsWith('--')) {
                pairs.push([prop, val]);
            }
        }
        if (pairs.length > 0) {
            origInlineStyles.set(el, pairs);
        }
    }

    const skipGlobalSelector = /^(?:\*|:root|html|body)$/i;

    // Pass 2: Apply stylesheet rules in cascade order (later rules override earlier stylesheet rules)
    for (const rule of parsedRules) {
        const declPairs: [string, string][] = [];
        for (const rawPart of splitCssRespectingDelims(rule.decls, ';')) {
            const part = rawPart.trim();
            if (!part) continue;
            const colon = part.indexOf(':');
            if (colon <= 0) continue;
            const prop = part.slice(0, colon).trim();
            if (!prop || prop.startsWith('--')) continue;
            const val = resolveVars(part.slice(colon + 1).trim()).replace(/!important/gi, '').trim();
            if (val) {
                declPairs.push([prop, val]);
            }
        }
        if (declPairs.length === 0) continue;

        for (const selRaw of splitCssRespectingDelims(rule.selector, ',')) {
            const sel = selRaw.trim();
            if (
                !sel ||
                skipGlobalSelector.test(sel) ||
                sel.includes('::') ||
                sel.includes(':hover') ||
                sel.includes(':active') ||
                sel.includes(':focus') ||
                sel.includes(':visited')
            ) {
                continue;
            }
            try {
                const matched = container.querySelectorAll<HTMLElement>(sel);
                for (const el of matched) {
                    for (const [prop, val] of declPairs) {
                        el.style.setProperty(prop, val);
                    }
                }
            } catch {
                // Ignore unsupported selectors
            }
        }
    }

    // Pass 3: Re-apply original inline style="..." attributes on top of stylesheet rules
    for (const [el, pairs] of origInlineStyles) {
        for (const [prop, val] of pairs) {
            el.style.setProperty(prop, val);
        }
    }
}

function buildInlineStyledClipboardHtml(params: {
    charName: string;
    chatName: string;
    messageCount: number;
    messageNodesHtml: string[];
    extraCss: string;
    bgColor: string;
    cardBg: string;
    textColor: string;
    textColor2: string;
    borderColor: string;
    fontColorStandard: string;
    fontColorBold: string;
    fontColorItalic: string;
    fontColorItalicBold: string;
    fontColorQuote1: string;
    fontColorQuote2: string;
    cssVars: Record<string, string>;
}): { html: string; plainText: string } {
    const parser = new DOMParser();
    const doc = parser.parseFromString(
        `<!DOCTYPE html><html><body><div class="rlog-root"><div class="rlog-wrap">${params.messageNodesHtml.join('\n')}</div></div></body></html>`,
        'text/html'
    );

    const root = doc.body.firstElementChild as HTMLElement;
    const wrap = root.firstElementChild as HTMLElement;

    // Collect any per-message <style> blocks so we can inline them and remove raw <style> tags
    let collectedCss = params.extraCss || '';
    for (const styleEl of Array.from(doc.querySelectorAll('style'))) {
        if (styleEl.textContent) {
            collectedCss += '\n' + styleEl.textContent;
        }
        styleEl.remove();
    }

    // Inline base container & header styles directly
    root.setAttribute(
        'style',
        `background-color:${params.bgColor};color:${params.textColor};font-family:-apple-system,BlinkMacSystemFont,"Pretendard","Noto Sans KR","Segoe UI",Roboto,sans-serif;line-height:1.7;padding:18px 14px;border-radius:12px;word-break:break-word;`
    );
    wrap.setAttribute('style', 'max-width:780px;margin:0 auto;');

    // Prepend clean inline-styled header
    const headerDiv = doc.createElement('div');
    headerDiv.setAttribute(
        'style',
        `padding:14px 16px;margin-bottom:14px;border-radius:10px;background-color:${params.cardBg};border:1px solid ${params.borderColor};`
    );
    headerDiv.innerHTML =
        `<div style="font-size:18px;font-weight:700;color:${params.textColor};">${escapeHtml(params.charName)} — ${escapeHtml(params.chatName || 'Chat Log')}</div>` +
        `<div style="margin-top:4px;font-size:12px;color:${params.textColor2};">${params.messageCount} messages · Android RisuAI</div>`;
    wrap.insertBefore(headerDiv, wrap.firstChild);

    // Inline message cards, heads, avatars, speakers, badges
    for (const msgEl of Array.from(wrap.querySelectorAll<HTMLElement>('.rlog-msg'))) {
        const isUser = msgEl.classList.contains('rlog-user');
        const accent = isUser ? '#60a5fa' : '#34d399';
        msgEl.setAttribute(
            'style',
            `background-color:${params.cardBg};border:1px solid ${params.borderColor};border-left:3px solid ${accent};border-radius:10px;padding:14px 16px;margin-bottom:12px;`
        );
    }
    for (const headEl of Array.from(wrap.querySelectorAll<HTMLElement>('.rlog-msg-head'))) {
        headEl.setAttribute(
            'style',
            'display:flex;align-items:center;gap:10px;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid rgba(255,255,255,0.1);'
        );
    }
    for (const av of Array.from(wrap.querySelectorAll<HTMLElement>('.rlog-avatar'))) {
        av.setAttribute(
            'style',
            'width:36px;height:36px;border-radius:50%;object-fit:cover;flex-shrink:0;border:1px solid rgba(255,255,255,0.18);display:inline-block;'
        );
    }
    for (const sp of Array.from(wrap.querySelectorAll<HTMLElement>('.rlog-speaker'))) {
        sp.setAttribute('style', `font-weight:700;font-size:15px;color:${params.textColor};margin-right:6px;`);
    }
    for (const bd of Array.from(wrap.querySelectorAll<HTMLElement>('.rlog-badge'))) {
        bd.setAttribute(
            'style',
            `font-size:11px;padding:2px 7px;border-radius:999px;background-color:rgba(255,255,255,0.08);color:${params.textColor2};`
        );
    }

    // Apply custom/character/module CSS rules onto matching elements BEFORE default typography fallbacks
    if (collectedCss.trim()) {
        applyStyleRulesInline(wrap, collectedCss, params.cssVars);
    }

    // Inline typography & replace <mark risu-mark="quote1/quote2"> with clean <span> (avoids default yellow <mark> on paste!)
    for (const contentEl of Array.from(wrap.querySelectorAll<HTMLElement>('.rlog-content'))) {
        if (!contentEl.style.color) contentEl.style.color = params.fontColorStandard;
        if (!contentEl.style.fontSize) contentEl.style.fontSize = '15px';
        if (!contentEl.style.lineHeight) contentEl.style.lineHeight = '1.7';

        for (const mk of Array.from(contentEl.querySelectorAll<HTMLElement>('mark'))) {
            const markAttr = mk.getAttribute('risu-mark');
            const customColor = mk.style.color;
            const customStyle = mk.getAttribute('style') || '';
            if (markAttr === 'quote1' || markAttr === 'quote2') {
                const span = doc.createElement('span');
                span.innerHTML = mk.innerHTML;
                const qColor = customColor || (markAttr === 'quote1' ? params.fontColorQuote1 : params.fontColorQuote2);
                span.setAttribute('style', `${customStyle ? customStyle + ';' : ''}background:transparent;color:${qColor};`);
                mk.replaceWith(span);
            } else if (markAttr === 'blockquote1' || markAttr === 'blockquote2') {
                const div = doc.createElement('div');
                div.innerHTML = mk.innerHTML;
                const qColor = customColor || (markAttr === 'blockquote1' ? params.fontColorQuote1 : params.fontColorQuote2);
                div.setAttribute(
                    'style',
                    `display:block;border-left:4px solid ${qColor};background:rgba(255,255,255,0.05);padding:8px 14px;margin:8px 0;color:${qColor};border-radius:4px;${customStyle}`
                );
                mk.replaceWith(div);
            } else {
                const span = doc.createElement('span');
                span.innerHTML = mk.innerHTML;
                span.setAttribute('style', `${customStyle ? customStyle + ';' : ''}background:transparent;color:${customColor || 'inherit'};`);
                mk.replaceWith(span);
            }
        }

        for (const p of Array.from(contentEl.querySelectorAll<HTMLElement>('p'))) {
            if (!p.style.margin) p.style.margin = '0 0 10px 0';
            if (!p.style.color) p.style.color = params.fontColorStandard;
        }
        for (const strong of Array.from(contentEl.querySelectorAll<HTMLElement>('strong'))) {
            if (!strong.style.fontWeight) strong.style.fontWeight = '700';
            if (!strong.style.color) strong.style.color = params.fontColorBold;
        }
        for (const em of Array.from(contentEl.querySelectorAll<HTMLElement>('em'))) {
            if (!em.style.fontStyle) em.style.fontStyle = 'italic';
            if (!em.style.color) em.style.color = params.fontColorItalic;
        }
        for (const ems of Array.from(contentEl.querySelectorAll<HTMLElement>('strong em, em strong, x-em'))) {
            ems.style.fontWeight = '700';
            ems.style.fontStyle = 'italic';
            if (!ems.style.color) ems.style.color = params.fontColorItalicBold;
        }
        for (const bq of Array.from(contentEl.querySelectorAll<HTMLElement>('blockquote'))) {
            if (!bq.style.borderLeft) bq.style.borderLeft = '3px solid rgba(148,163,184,0.5)';
            if (!bq.style.padding) bq.style.padding = '6px 12px';
            if (!bq.style.margin) bq.style.margin = '8px 0';
            if (!bq.style.color) bq.style.color = params.textColor2;
        }
        for (const pre of Array.from(contentEl.querySelectorAll<HTMLElement>('pre'))) {
            if (!pre.style.backgroundColor) pre.style.backgroundColor = 'rgba(0,0,0,0.35)';
            if (!pre.style.padding) pre.style.padding = '10px 12px';
            if (!pre.style.borderRadius) pre.style.borderRadius = '8px';
            if (!pre.style.whiteSpace) pre.style.whiteSpace = 'pre-wrap';
        }
        for (const hr of Array.from(contentEl.querySelectorAll<HTMLElement>('hr'))) {
            if (!hr.getAttribute('style')) {
                hr.setAttribute('style', `border:none;border-top:1px solid ${params.borderColor};margin:12px 0;`);
            }
        }
        for (const img of Array.from(contentEl.querySelectorAll<HTMLImageElement>('img'))) {
            if (!img.style.maxWidth) img.style.maxWidth = '100%';
            if (!img.style.height && !img.getAttribute('height')) img.style.height = 'auto';
            // Only apply block-card styling to regular standalone images, not custom-styled status-window icons
            const hasCustomLayout =
                Boolean(img.style.width) ||
                Boolean(img.getAttribute('width')) ||
                Boolean(img.style.display) ||
                (img.className && img.className.includes('x-risu-'));
            if (!hasCustomLayout) {
                if (!img.style.borderRadius) img.style.borderRadius = '8px';
                img.style.display = 'block';
                if (!img.style.margin) img.style.margin = '8px auto';
            }
        }
    }

    return {
        html: root.outerHTML,
        plainText: htmlToPlainText(root.outerHTML),
    };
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

    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        const pct = 10 + Math.round(((i + 1) / Math.max(1, messages.length)) * 75);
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
        const badge = msg.index === -1 ? 'First' : `#${msg.index + 1}`;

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

        messageNodesHtml.push(
            `<article class="rlog-msg risu-chat ${isUser ? 'rlog-user' : 'rlog-char'}">
                ${headerPart}
                <div class="rlog-content chattext prose prose-invert">${inlinedBody}</div>
            </article>`
        );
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

    const cssVars: Record<string, string> = {
        '--FontColorStandard': fontColorStandard,
        '--FontColorBold': fontColorBold,
        '--FontColorItalic': fontColorItalic,
        '--FontColorItalicBold': fontColorItalicBold,
        '--FontColorQuote1': fontColorQuote1,
        '--FontColorQuote2': fontColorQuote2,
        '--risu-theme-bgcolor': bgColor,
        '--risu-theme-darkbg': cardBg,
        '--risu-theme-textcolor': textColor,
        '--risu-theme-textcolor2': textColor2,
        '--risu-theme-darkborderc': borderColor,
        '--risu-theme-borderc': cs?.borderc || borderColor,
        '--risu-theme-selected': cs?.selected || '#3b82f6',
    };

    const { html: clipboardHtml, plainText: plainTextFallback } = buildInlineStyledClipboardHtml({
        charName,
        chatName,
        messageCount: messages.length,
        messageNodesHtml,
        extraCss,
        bgColor,
        cardBg,
        textColor,
        textColor2,
        borderColor,
        fontColorStandard,
        fontColorBold,
        fontColorItalic,
        fontColorItalicBold,
        fontColorQuote1,
        fontColorQuote2,
        cssVars,
    });

    return {
        fullHtml,
        clipboardHtml,
        plainTextFallback,
        bodyStyles,
        messageNodesHtml,
        bgColor,
        textColor,
        cardBg,
        borderColor,
        headerHtml,
    };
}

export interface CopyClipboardResult {
    ok: boolean;
    reason?: string;
}

const ANDROID_SAFE_CLIPBOARD_CHARS = 360_000;

async function reencodeDataUrlImage(
    dataUrl: string,
    maxDim: number,
    quality: number,
    bgFill = '#1e2028',
    forceConvert = false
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

async function normalizeUnsupportedClipboardImages(html: string, bgFill: string): Promise<string> {
    const avifRegex = /data:image\/avif;base64,[A-Za-z0-9+/=]+/g;
    const uniqueAvifs = Array.from(new Set(html.match(avifRegex) ?? []));
    if (uniqueAvifs.length === 0) return html;
    const replacements = new Map<string, string>();
    for (const url of uniqueAvifs) {
        const converted = await reencodeDataUrlImage(url, 1024, 0.85, bgFill, true);
        if (converted !== url) replacements.set(url, converted);
    }
    return replacements.size > 0 ? html.replace(avifRegex, (m) => replacements.get(m) ?? m) : html;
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

export async function buildHtmlLogPreview(options: LogExportOptions): Promise<string> {
    const bundle = await buildRenderedLogBundle(options);
    return bundle.fullHtml;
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
    mode: 'copy' | 'copy_code' | 'save'
): Promise<{ compacted?: boolean }> {
    const bundle = await buildRenderedLogBundle(options);
    if (mode === 'copy' || mode === 'copy_code') {
        let htmlToCopy = await normalizeUnsupportedClipboardImages(bundle.clipboardHtml, bundle.cardBg);
        let compacted = false;
        const isNative = !!getRisuNativePlugin();

        if (isNative && htmlToCopy.length > ANDROID_SAFE_CLIPBOARD_CHARS) {
            options.onProgress?.(94, '클립보드 용량에 맞게 이미지 최적화 중...');
            const optimized = await compactHtmlImagesForClipboard(htmlToCopy, ANDROID_SAFE_CLIPBOARD_CHARS, bundle.cardBg);
            if (optimized.length < htmlToCopy.length) {
                htmlToCopy = optimized;
                compacted = true;
            }
        }

        options.onProgress?.(98, mode === 'copy' ? 'HTML 서식(리치) 복사 중...' : 'HTML 코드 복사 중...');
        const res = mode === 'copy'
            ? await copyHtmlToClipboard(
                htmlToCopy,
                bundle.plainTextFallback,
                `${options.chatName || 'RisuAI'} HTML`
            )
            : await copyTextToClipboard(
                htmlToCopy,
                `${options.chatName || 'RisuAI'} HTML Code`
            );
        if (!res.ok) {
            if (res.reason === 'too_large' || res.reason === 'truncated') {
                const kb = Math.round((htmlToCopy.length * 2) / 1024);
                throw new Error(
                    `HTML 용량(약 ${kb.toLocaleString()}KB)이 안드로이드 클립보드 시스템 한도를 초과해 복사할 수 없습니다.\n메시지 개수를 줄이거나 [HTML 저장] 버튼을 이용해 주세요.`
                );
            }
            throw new Error('HTML 클립보드 복사에 실패했습니다.');
        }
        return { compacted };
    } else {
        options.onProgress?.(98, 'HTML 파일 저장 중...');
        const fileName = `${sanitizeFileName(options.chatName)}_log.html`;
        await downloadFile(fileName, new TextEncoder().encode(bundle.fullHtml));
        return { compacted: false };
    }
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
