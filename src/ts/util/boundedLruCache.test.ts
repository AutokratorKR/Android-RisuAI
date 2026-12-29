import { describe, expect, it } from 'vitest';
import { BoundedTwoLevelLruCache } from './boundedLruCache';
import {
    base64ToUint8,
    decodeDataUrlToBytes,
    detectMediaMime,
    getPathBasename,
    hashChunkListFast,
    hashChunks64,
    uint8ToBase64,
    utf8ToHex,
} from '../storage/binaryUtils';

describe('BoundedTwoLevelLruCache', () => {
    it('promotes accessed entries to MRU and evicts true LRU on maxEntries overflow', () => {
        const cache = new BoundedTwoLevelLruCache<string>(3, 1000, (v) => v.length);

        cache.set('b1', 'k1', 'v1');
        cache.set('b1', 'k2', 'v2');
        cache.set('b2', 'k3', 'v3');
        expect(cache.size).toBe(3);

        // Touch k1 so k2 becomes the least-recently-used item
        expect(cache.get('b1', 'k1')).toBe('v1');

        cache.set('b2', 'k4', 'v4');
        expect(cache.size).toBe(3);
        expect(cache.get('b1', 'k2')).toBeUndefined();
        expect(cache.get('b1', 'k1')).toBe('v1');
        expect(cache.get('b2', 'k3')).toBe('v3');
        expect(cache.get('b2', 'k4')).toBe('v4');
    });

    it('overwrites existing keys in place without stale eviction or budget drift', () => {
        const cache = new BoundedTwoLevelLruCache<string>(2, 100, (v) => v.length);

        cache.set('b', 'k1', 'aaaa');
        cache.set('b', 'k2', 'bbbb');
        const initialChars = cache.chars;

        // Overwrite k1 multiple times — k2 must NOT be evicted because size remains 2
        cache.set('b', 'k1', 'cccc');
        cache.set('b', 'k1', 'dddd');
        cache.set('b', 'k1', 'eeee');
        expect(cache.size).toBe(2);
        expect(cache.chars).toBe(initialChars);
        expect(cache.get('b', 'k1')).toBe('eeee');
        expect(cache.get('b', 'k2')).toBe('bbbb');
    });

    it('accounts for key + value char budget and enforces 85% single-entry cap', () => {
        // maxChars = 40 -> single-entry cap is floor(40 * 0.85) = 34
        const cache = new BoundedTwoLevelLruCache<string>(10, 40, (v) => v.length);

        // Key (10) + value (10) = 20 chars -> fits
        cache.set('b', '0123456789', 'abcdefghij');
        expect(cache.size).toBe(1);
        expect(cache.chars).toBe(20);

        // Oversized key (20) + value (15) = 35 > 34 -> skipped
        cache.set('b', '01234567890123456789', 'abcdefghijklmno');
        expect(cache.size).toBe(1);

        // Adding 15-char entry brings total to 35 <= 40 -> both fit
        cache.set('b', '12345', '1234567890');
        expect(cache.size).toBe(2);
        expect(cache.chars).toBe(35);

        // Adding another 15-char entry exceeds 40 -> evicts LRU ('0123456789')
        cache.set('b', '67890', '1234567890');
        expect(cache.size).toBe(2);
        expect(cache.chars).toBe(30);
        expect(cache.get('b', '0123456789')).toBeUndefined();
        expect(cache.get('b', '12345')).toBe('1234567890');
        expect(cache.get('b', '67890')).toBe('1234567890');
    });

    it('digests huge (> 8KB) keys without retaining duplicate multi-MB raw key strings', () => {
        // Realistic 1.23MB backgroundHTML scenario inside an 8MB mobile cache
        const cache = new BoundedTwoLevelLruCache<string>(4, 2 * 1024 * 1024, (v) => v.length);
        const hugeKeyA = '<style>' + 'a'.repeat(1_200_000) + '</style>';
        const hugeKeyB = '<style>' + 'a'.repeat(600_000) + 'b' + 'a'.repeat(599_999) + '</style>';
        const valA = '<style>.chattext .a{color:red}</style>';
        const valB = '<style>.chattext .b{color:blue}</style>';

        cache.set('back', hugeKeyA, valA);
        cache.set('back', hugeKeyB, valB);
        expect(cache.size).toBe(2);
        // Digested keys are ~100 chars each, NOT 1.2MB each!
        expect(cache.chars).toBeLessThan(1000);
        expect(cache.get('back', hugeKeyA)).toBe(valA);
        expect(cache.get('back', hugeKeyB)).toBe(valB);
    });
});

describe('binaryUtils', () => {
    it('round-trips base64 and hex accurately including UTF-8 Korean text', () => {
        const bytes = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
        const b64 = uint8ToBase64(bytes);
        expect(Array.from(base64ToUint8(b64))).toEqual(Array.from(bytes));
        expect(utf8ToHex('assets/테스트.png')).toBe(
            Buffer.from('assets/테스트.png', 'utf8').toString('hex')
        );
    });

    it('detects media MIME types, extracts safe basenames, and decodes data URLs safely', () => {
        const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        expect(detectMediaMime(pngHeader)).toBe('image/png');
        expect(detectMediaMime(new Uint8Array([0x66, 0x4c, 0x61, 0x43]))).toBe('audio/flac');
        expect(getPathBasename('assets/sub/test.png')).toBe('test.png');
        expect(getPathBasename('..\\..\\evil\\pic.webp')).toBe('pic.webp');

        const dataUrl = `data:image/png;base64,${uint8ToBase64(pngHeader)}`;
        const decoded = decodeDataUrlToBytes(dataUrl);
        expect(Array.from(decoded ?? [])).toEqual(Array.from(pngHeader));
        expect(decodeDataUrlToBytes('not-a-data-url')).toBeNull();
    });

    it('hashes multi-chunk payloads deterministically and caches immutable chunks in hashChunkListFast', () => {
        const a = new Uint8Array([1, 2, 3, 4]);
        const b = new Uint8Array([5, 6, 7, 8]);
        const c = new Uint8Array([5, 6, 7, 9]);
        const combined = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
        expect(hashChunks64([a, b])).toStrictEqual(hashChunks64([combined]));
        expect(hashChunks64([a, b])).not.toStrictEqual(hashChunks64([b, a]));

        const fast1 = hashChunkListFast([a, b]);
        const fast2 = hashChunkListFast([a, b]);
        const fastChanged = hashChunkListFast([a, c]);
        expect(fast1).toStrictEqual(fast2);
        expect(fast1).not.toStrictEqual(fastChanged);
    });
});
