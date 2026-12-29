import { getRisuNativePlugin } from '../capacitorBridge';

export interface CopyClipboardResult {
    ok: boolean;
    reason?: string;
}

/**
 * Unified cross-platform plain-text clipboard helper.
 * Uses Android native ClipboardManager on Capacitor, with Web Clipboard API
 * and execCommand('copy') fallbacks on desktop/browser.
 */
export async function copyTextToClipboard(
    text: string,
    label = 'RisuAI'
): Promise<CopyClipboardResult> {
    const plugin = getRisuNativePlugin();
    if (plugin) {
        try {
            const res = await plugin.copyTextToClipboard({ text, label });
            return { ok: !!res?.ok, reason: res?.reason };
        } catch (err) {
            console.error('[clipboard] native copyTextToClipboard failed:', err);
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
        ta.style.opacity = '0';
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
