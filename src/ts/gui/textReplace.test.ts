import { describe, expect, it } from 'vitest';
import { expandRegexReplacement, replaceRegexMatchAt } from './textReplace';

describe('textReplace regex replacement helpers', () => {
    it('expands $1, $&, $$, $`, $\', and named capture groups accurately', () => {
        const input = 'prefix [hero:Sera] suffix';
        const re = /\[(?<role>\w+):(\w+)\]/g;
        const m = re.exec(input)!;
        expect(expandRegexReplacement(m, input, '$<role>=$2 ($& / $$)')).toBe(
            'hero=Sera ([hero:Sera] / $)'
        );
        expect(expandRegexReplacement(m, input, "<$`|$'>")).toBe('<prefix | suffix>');
    });

    it('replaces a single match with lookbehind/lookahead context intact', () => {
        const input = 'foo=10 bar=20 foo=30';
        const secondStart = input.lastIndexOf('30');
        const out = replaceRegexMatchAt(input, '(?<=foo=)(\\d+)', true, secondStart, secondStart + 2, '[$1]');
        expect(out).toBe('foo=10 bar=20 foo=[30]');
    });

    it('handles case-insensitive capture group substitution on targeted match only', () => {
        const input = 'Hello world, HELLO universe';
        const start = input.indexOf('HELLO');
        const out = replaceRegexMatchAt(input, '(hello) (\\w+)', false, start, start + 14, '$2:$1');
        expect(out).toBe('Hello world, universe:HELLO');
    });
});
