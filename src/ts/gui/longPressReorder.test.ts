import { describe, expect, it } from 'vitest';
import { reorderList } from './longPressReorder';

describe('reorderList', () => {
    it('moves an element downward without mutating the original array', () => {
        const input = ['A', 'B', 'C', 'D'];
        const out = reorderList(input, 0, 2);
        expect(out).toEqual(['B', 'C', 'A', 'D']);
        expect(input).toEqual(['A', 'B', 'C', 'D']);
    });

    it('moves an element upward cleanly', () => {
        const input = ['A', 'B', 'C', 'D'];
        expect(reorderList(input, 3, 1)).toEqual(['A', 'D', 'B', 'C']);
    });

    it('returns null for identical or out-of-range indices', () => {
        expect(reorderList(['A', 'B'], 1, 1)).toBeNull();
        expect(reorderList(['A', 'B'], -1, 1)).toBeNull();
        expect(reorderList(['A', 'B'], 0, 2)).toBeNull();
        expect(reorderList(['A'], 0, 0)).toBeNull();
        expect(reorderList([], 0, 0)).toBeNull();
    });
});
