package org.androidrisuai.app;

/**
 * Restores full selected text for Android WebView ACTION_PROCESS_TEXT intents.
 *
 * Chromium WebView's AwActionModeCallback.processText() sanitizes selected text using
 * ActionModeCallbackHelper.MAX_SEARCH_QUERY_LENGTH (1000 chars + trailing ellipsis),
 * truncating long selections sent to Google Translate and other text-processing apps.
 */
final class ProcessTextHelper {

    static final int MAX_PROCESS_TEXT_LENGTH = 50_000;

    static final String INSTALL_SELECTION_TRACKER_JS =
        "(function(){"
            + "if(window.__risuSelTrackerInstalled)return;"
            + "window.__risuSelTrackerInstalled=true;"
            + "var timer=0;"
            + "function readSel(w){"
            + "  try{"
            + "    if(!w||!w.document)return '';"
            + "    var d=w.document,el=d.activeElement;"
            + "    while(el&&el.shadowRoot&&el.shadowRoot.activeElement){el=el.shadowRoot.activeElement;}"
            + "    if(el&&(el.tagName==='TEXTAREA'||(el.tagName==='INPUT'&&typeof el.selectionStart==='number'))){"
            + "      var st=el.selectionStart,en=el.selectionEnd;"
            + "      if(typeof st==='number'&&typeof en==='number'&&en>st)return el.value.slice(st,en);"
            + "    }"
            + "    var s=w.getSelection?w.getSelection():null;"
            + "    if(s&&!s.isCollapsed){var t=s.toString();if(t)return t;}"
            + "    var fs=d.querySelectorAll?d.querySelectorAll('iframe'):[];"
            + "    for(var i=0;i<fs.length;i++){"
            + "      try{var sub=readSel(fs[i].contentWindow);if(sub)return sub;}catch(e){}"
            + "    }"
            + "  }catch(e){}"
            + "  return '';"
            + "}"
            + "window.__risuReadFullSelection=function(){"
            + "  var cur=readSel(window);"
            + "  if(cur)return cur;"
            + "  var last=window.__risuLastSel;"
            + "  if(last&&last.text&&(Date.now()-last.ts)<15000)return last.text;"
            + "  return '';"
            + "};"
            + "document.addEventListener('selectionchange',function(){"
            + "  var s=window.getSelection?window.getSelection():null;"
            + "  var el=document.activeElement;"
            + "  var hasInputSel=el&&(el.tagName==='TEXTAREA'||(el.tagName==='INPUT'&&typeof el.selectionStart==='number'))&&el.selectionEnd>el.selectionStart;"
            + "  if((!s||s.isCollapsed)&&!hasInputSel)return;"
            + "  if(timer)clearTimeout(timer);"
            + "  timer=setTimeout(function(){"
            + "    timer=0;"
            + "    var cur=readSel(window);"
            + "    if(cur)window.__risuLastSel={text:cur,ts:Date.now()};"
            + "  },100);"
            + "},true);"
            + "})();";

    static final String GET_SELECTION_JS =
        "(function(){"
            + "try{"
            + "  if(typeof window.__risuReadFullSelection==='function'){"
            + "    return window.__risuReadFullSelection();"
            + "  }"
            + "  function readSel(w){"
            + "    if(!w||!w.document)return '';"
            + "    var d=w.document,el=d.activeElement;"
            + "    while(el&&el.shadowRoot&&el.shadowRoot.activeElement){el=el.shadowRoot.activeElement;}"
            + "    if(el&&(el.tagName==='TEXTAREA'||(el.tagName==='INPUT'&&typeof el.selectionStart==='number'))){"
            + "      var st=el.selectionStart,en=el.selectionEnd;"
            + "      if(typeof st==='number'&&typeof en==='number'&&en>st)return el.value.slice(st,en);"
            + "    }"
            + "    var s=w.getSelection?w.getSelection():null;"
            + "    if(s&&!s.isCollapsed){var t=s.toString();if(t)return t;}"
            + "    var fs=d.querySelectorAll?d.querySelectorAll('iframe'):[];"
            + "    for(var i=0;i<fs.length;i++){"
            + "      try{var sub=readSel(fs[i].contentWindow);if(sub)return sub;}catch(e){}"
            + "    }"
            + "    return '';"
            + "  }"
            + "  return readSel(window);"
            + "}catch(e){return '';}"
            + "})()";

    private ProcessTextHelper() {}

    /**
     * Decodes the JSON-encoded string literal returned by WebView.evaluateJavascript().
     */
    static String decodeJsStringResult(String raw) {
        if (raw == null || raw.length() < 2 || "null".equals(raw)) {
            return null;
        }
        if (raw.charAt(0) != '"' || raw.charAt(raw.length() - 1) != '"') {
            return null;
        }
        int end = raw.length() - 1;
        StringBuilder out = new StringBuilder(end - 1);
        for (int i = 1; i < end; i++) {
            char c = raw.charAt(i);
            if (c != '\\') {
                out.append(c);
                continue;
            }
            if (i + 1 >= end) {
                break;
            }
            char next = raw.charAt(++i);
            switch (next) {
                case '"':
                    out.append('"');
                    break;
                case '\\':
                    out.append('\\');
                    break;
                case '/':
                    out.append('/');
                    break;
                case 'b':
                    out.append('\b');
                    break;
                case 'f':
                    out.append('\f');
                    break;
                case 'n':
                    out.append('\n');
                    break;
                case 'r':
                    out.append('\r');
                    break;
                case 't':
                    out.append('\t');
                    break;
                case 'u':
                    if (i + 4 < end) {
                        int code = parseHex4(raw, i + 1);
                        if (code >= 0) {
                            out.append((char) code);
                            i += 4;
                        } else {
                            out.append("\\u");
                        }
                    } else {
                        out.append("\\u");
                    }
                    break;
                default:
                    out.append(next);
                    break;
            }
        }
        return out.toString();
    }

    private static int parseHex4(String s, int offset) {
        int val = 0;
        for (int j = 0; j < 4; j++) {
            int digit = Character.digit(s.charAt(offset + j), 16);
            if (digit < 0) {
                return -1;
            }
            val = (val << 4) | digit;
        }
        return val;
    }

    static String normalizeForMatch(String input) {
        if (input == null || input.isEmpty()) {
            return "";
        }
        StringBuilder sb = new StringBuilder(input.length());
        boolean pendingSpace = false;
        for (int i = 0; i < input.length(); i++) {
            char c = input.charAt(i);
            if (c == '\u200B' || c == '\u200C' || c == '\u200D' || c == '\uFEFF') {
                continue;
            }
            if (Character.isWhitespace(c) || c == '\u00A0') {
                if (sb.length() > 0) {
                    pendingSpace = true;
                }
            } else {
                if (pendingSpace) {
                    sb.append(' ');
                    pendingSpace = false;
                }
                sb.append(c);
            }
        }
        return sb.toString();
    }

    private static boolean endsWithEllipsis(String s) {
        if (s == null) return false;
        String trimmed = s.trim();
        return trimmed.endsWith("\u2026") || trimmed.endsWith("...");
    }

    private static String stripTrailingEllipsis(String normalized) {
        if (normalized == null || normalized.isEmpty()) {
            return "";
        }
        if (normalized.endsWith("\u2026")) {
            return normalized.substring(0, normalized.length() - 1).trim();
        }
        if (normalized.endsWith("...")) {
            return normalized.substring(0, normalized.length() - 3).trim();
        }
        return normalized;
    }

    /**
     * Returns the full replacement text if jsSelected is a verified match for originalExtra
     * and improves upon it (untruncated or preserves paragraph newlines), otherwise null.
     */
    static String resolveFullProcessText(CharSequence originalExtra, String jsSelected) {
        if (jsSelected == null || jsSelected.isEmpty()) {
            return null;
        }
        String jsNorm = normalizeForMatch(jsSelected);
        if (jsNorm.isEmpty()) {
            return null;
        }

        String originalStr = originalExtra != null ? originalExtra.toString() : "";
        boolean originalTruncated = endsWithEllipsis(originalStr);
        String originalNorm = normalizeForMatch(originalStr);
        String originalCore = stripTrailingEllipsis(originalNorm);

        if (!originalCore.isEmpty()) {
            int probeLen = Math.min(originalCore.length(), 48);
            String headProbe = originalCore.substring(0, probeLen);
            boolean matches = jsNorm.startsWith(headProbe)
                || (probeLen >= 16 && jsNorm.contains(headProbe));
            if (!matches && originalCore.length() >= 48) {
                String midProbe = originalCore.substring(16, 48);
                matches = jsNorm.contains(midProbe);
            }
            if (!matches) {
                return null;
            }
            if (jsNorm.length() < originalCore.length()) {
                return null;
            }
            boolean restoresNewlines = jsSelected.indexOf('\n') >= 0 && originalStr.indexOf('\n') < 0;
            boolean restoresTruncatedContent = jsNorm.length() > originalCore.length() || originalTruncated;
            if (!restoresTruncatedContent && !restoresNewlines) {
                return null;
            }
        }

        if (jsSelected.length() > MAX_PROCESS_TEXT_LENGTH) {
            return jsSelected.substring(0, MAX_PROCESS_TEXT_LENGTH);
        }
        return jsSelected;
    }
}
