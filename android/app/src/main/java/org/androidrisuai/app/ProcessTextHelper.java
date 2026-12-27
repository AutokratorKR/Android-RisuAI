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

    static final class SelectionPayload {
        final boolean editable;
        final String text;

        SelectionPayload(boolean editable, String text) {
            this.editable = editable;
            this.text = text;
        }
    }

    static final String INSTALL_SELECTION_TRACKER_JS =
        "(function(){"
            + "if(window.__risuSelTrackerInstalled)return;"
            + "window.__risuSelTrackerInstalled=true;"
            + "var timer=0;"
            + "function readSelPayload(w){"
            + "  try{"
            + "    if(!w||!w.document)return null;"
            + "    var d=w.document,el=d.activeElement;"
            + "    while(el&&el.shadowRoot&&el.shadowRoot.activeElement){el=el.shadowRoot.activeElement;}"
            + "    if(el&&(el.tagName==='TEXTAREA'||(el.tagName==='INPUT'&&typeof el.selectionStart==='number'))){"
            + "      var st=el.selectionStart,en=el.selectionEnd;"
            + "      if(typeof st==='number'&&typeof en==='number'&&en>st){"
            + "        return {editable:!(el.readOnly||el.disabled),text:el.value.slice(st,en)};"
            + "      }"
            + "    }"
            + "    var s=w.getSelection?w.getSelection():null;"
            + "    if(s&&!s.isCollapsed){"
            + "      var t=s.toString();"
            + "      if(t){"
            + "        var isEd=!!(el&&el.isContentEditable);"
            + "        return {editable:isEd,text:t};"
            + "      }"
            + "    }"
            + "    var fs=d.querySelectorAll?d.querySelectorAll('iframe'):[];"
            + "    for(var i=0;i<fs.length;i++){"
            + "      try{var sub=readSelPayload(fs[i].contentWindow);if(sub&&sub.text)return sub;}catch(e){}"
            + "    }"
            + "  }catch(e){}"
            + "  return null;"
            + "}"
            + "window.__risuReadFullSelectionPayload=function(){"
            + "  var cur=readSelPayload(window);"
            + "  if(cur&&cur.text)return (cur.editable?'E:':'R:')+cur.text;"
            + "  var last=window.__risuLastSel;"
            + "  if(last&&last.text&&(Date.now()-last.ts)<15000)return (last.editable?'E:':'R:')+last.text;"
            + "  return '';"
            + "};"
            + "window.__risuReadFullSelection=function(){"
            + "  var p=window.__risuReadFullSelectionPayload();"
            + "  return p.length>2?p.slice(2):'';"
            + "};"
            + "document.addEventListener('selectionchange',function(){"
            + "  var s=window.getSelection?window.getSelection():null;"
            + "  var el=document.activeElement;"
            + "  var hasInputSel=el&&(el.tagName==='TEXTAREA'||(el.tagName==='INPUT'&&typeof el.selectionStart==='number'))&&el.selectionEnd>el.selectionStart;"
            + "  if((!s||s.isCollapsed)&&!hasInputSel)return;"
            + "  if(timer)clearTimeout(timer);"
            + "  timer=setTimeout(function(){"
            + "    timer=0;"
            + "    var cur=readSelPayload(window);"
            + "    if(cur&&cur.text)window.__risuLastSel={editable:cur.editable,text:cur.text,ts:Date.now()};"
            + "  },80);"
            + "},true);"
            + "})();";

    static final String GET_SELECTION_PAYLOAD_JS =
        "(function(){"
            + "try{"
            + "  if(typeof window.__risuReadFullSelectionPayload==='function'){"
            + "    return window.__risuReadFullSelectionPayload();"
            + "  }"
            + "  function readSelPayload(w){"
            + "    if(!w||!w.document)return null;"
            + "    var d=w.document,el=d.activeElement;"
            + "    while(el&&el.shadowRoot&&el.shadowRoot.activeElement){el=el.shadowRoot.activeElement;}"
            + "    if(el&&(el.tagName==='TEXTAREA'||(el.tagName==='INPUT'&&typeof el.selectionStart==='number'))){"
            + "      var st=el.selectionStart,en=el.selectionEnd;"
            + "      if(typeof st==='number'&&typeof en==='number'&&en>st){"
            + "        return {editable:!(el.readOnly||el.disabled),text:el.value.slice(st,en)};"
            + "      }"
            + "    }"
            + "    var s=w.getSelection?w.getSelection():null;"
            + "    if(s&&!s.isCollapsed){"
            + "      var t=s.toString();"
            + "      if(t)return {editable:!!(el&&el.isContentEditable),text:t};"
            + "    }"
            + "    var fs=d.querySelectorAll?d.querySelectorAll('iframe'):[];"
            + "    for(var i=0;i<fs.length;i++){"
            + "      try{var sub=readSelPayload(fs[i].contentWindow);if(sub&&sub.text)return sub;}catch(e){}"
            + "    }"
            + "    return null;"
            + "  }"
            + "  var p=readSelPayload(window);"
            + "  return p&&p.text?(p.editable?'E:':'R:')+p.text:'';"
            + "}catch(e){return '';}"
            + "})()";

    static final String GET_SELECTION_JS =
        "(function(){"
            + "try{"
            + "  if(typeof window.__risuReadFullSelection==='function'){"
            + "    return window.__risuReadFullSelection();"
            + "  }"
            + "  var p=" + GET_SELECTION_PAYLOAD_JS + ";"
            + "  return p&&p.length>2?p.slice(2):'';"
            + "}catch(e){return '';}"
            + "})()";

    private ProcessTextHelper() {}

    static SelectionPayload parseSelectionPayload(String decoded) {
        if (decoded == null || decoded.length() <= 2) {
            return null;
        }
        if (decoded.startsWith("E:")) {
            return new SelectionPayload(true, decoded.substring(2));
        }
        if (decoded.startsWith("R:")) {
            return new SelectionPayload(false, decoded.substring(2));
        }
        return new SelectionPayload(false, decoded);
    }

    static String prepareDirectProcessText(String selected) {
        if (selected == null || selected.isEmpty()) {
            return null;
        }
        if (selected.length() > MAX_PROCESS_TEXT_LENGTH) {
            return selected.substring(0, MAX_PROCESS_TEXT_LENGTH);
        }
        return selected;
    }

    /**
     * Builds a JS snippet that replaces the currently selected text in an editable field
     * (textarea, input, or contenteditable) when a PROCESS_TEXT app returns RESULT_OK.
     */
    static String buildReplaceSelectionJs(String replacement) {
        String escaped = encodeJsStringLiteral(replacement != null ? replacement : "");
        return "(function(){"
            + "try{"
            + "  var rep=" + escaped + ";"
            + "  var el=document.activeElement;"
            + "  while(el&&el.shadowRoot&&el.shadowRoot.activeElement){el=el.shadowRoot.activeElement;}"
            + "  if(el&&(el.tagName==='TEXTAREA'||(el.tagName==='INPUT'&&typeof el.selectionStart==='number'))){"
            + "    if(el.readOnly||el.disabled)return;"
            + "    var st=el.selectionStart,en=el.selectionEnd;"
            + "    if(typeof st==='number'&&typeof en==='number'&&en>=st){"
            + "      if(typeof el.setRangeText==='function'){"
            + "        el.setRangeText(rep,st,en,'end');"
            + "      }else{"
            + "        el.value=el.value.slice(0,st)+rep+el.value.slice(en);"
            + "        el.selectionStart=el.selectionEnd=st+rep.length;"
            + "      }"
            + "      el.dispatchEvent(new Event('input',{bubbles:true}));"
            + "      return;"
            + "    }"
            + "  }"
            + "  if(el&&el.isContentEditable){"
            + "    document.execCommand('insertText',false,rep);"
            + "  }"
            + "}catch(e){}"
            + "})();";
    }

    static String encodeJsStringLiteral(String text) {
        if (text == null) {
            return "\"\"";
        }
        StringBuilder sb = new StringBuilder(text.length() + 16);
        sb.append('"');
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            switch (c) {
                case '"':
                    sb.append("\\\"");
                    break;
                case '\\':
                    sb.append("\\\\");
                    break;
                case '\b':
                    sb.append("\\b");
                    break;
                case '\f':
                    sb.append("\\f");
                    break;
                case '\n':
                    sb.append("\\n");
                    break;
                case '\r':
                    sb.append("\\r");
                    break;
                case '\t':
                    sb.append("\\t");
                    break;
                case '\u2028':
                    sb.append("\\u2028");
                    break;
                case '\u2029':
                    sb.append("\\u2029");
                    break;
                default:
                    if (c < 0x20) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
                    break;
            }
        }
        sb.append('"');
        return sb.toString();
    }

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
