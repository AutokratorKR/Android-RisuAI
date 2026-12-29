/**
 * Expands a JavaScript RegExp replacement template (`$$`, `$&`, `` $` ``, `$'`, `$n`, `$nn`, `$<name>`)
 * against a single `RegExpExecArray` match in the full source string so lookarounds, anchors,
 * and capture groups behave identically to `String.prototype.replace`.
 */
export function expandRegexReplacement(
    match: RegExpExecArray,
    input: string,
    template: string
): string {
    if (!template.includes('$')) return template;
    const matchStr = match[0];
    const matchIdx = match.index;
    const groups = match.groups;
    const groupCount = match.length - 1;
    let out = '';

    for (let i = 0; i < template.length; i++) {
        if (template.charCodeAt(i) !== 36 || i + 1 >= template.length) {
            out += template[i];
            continue;
        }
        const next = template[i + 1];
        if (next === '$') {
            out += '$';
            i++;
        } else if (next === '&') {
            out += matchStr;
            i++;
        } else if (next === '`') {
            out += input.slice(0, matchIdx);
            i++;
        } else if (next === "'") {
            out += input.slice(matchIdx + matchStr.length);
            i++;
        } else if (next === '<' && groups) {
            const closeIdx = template.indexOf('>', i + 2);
            if (closeIdx !== -1) {
                const name = template.slice(i + 2, closeIdx);
                out += groups[name] ?? '';
                i = closeIdx;
                continue;
            }
            out += '$';
        } else if (next >= '0' && next <= '9') {
            const d1 = next.charCodeAt(0) - 48;
            if (i + 2 < template.length) {
                const c2 = template[i + 2];
                if (c2 >= '0' && c2 <= '9') {
                    const twoDigit = d1 * 10 + (c2.charCodeAt(0) - 48);
                    if (twoDigit >= 1 && twoDigit <= groupCount) {
                        out += match[twoDigit] ?? '';
                        i += 2;
                        continue;
                    }
                }
            }
            if (d1 >= 1 && d1 <= groupCount) {
                out += match[d1] ?? '';
                i++;
            } else {
                out += '$';
            }
        } else {
            out += '$';
        }
    }
    return out;
}

/**
 * Replaces a single regex match located at `matchStart..matchEnd` within `input`,
 * preserving full-string context (lookarounds, anchors) and capture group expansions.
 */
export function replaceRegexMatchAt(
    input: string,
    pattern: string,
    caseSensitive: boolean,
    matchStart: number,
    matchEnd: number,
    replaceTemplate: string
): string {
    const re = new RegExp(pattern, caseSensitive ? 'g' : 'gi');
    let m: RegExpExecArray | null;
    while ((m = re.exec(input)) !== null) {
        if (m.index === matchStart && m.index + m[0].length === matchEnd) {
            const expanded = expandRegexReplacement(m, input, replaceTemplate);
            return input.slice(0, matchStart) + expanded + input.slice(matchEnd);
        }
        if (m.index > matchStart) break;
        if (m[0].length === 0) re.lastIndex++;
    }
    return input.slice(0, matchStart) + replaceTemplate + input.slice(matchEnd);
}
