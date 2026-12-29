/**
 * True O(1) two-level bounded LRU cache keyed by (bucket, keyString).
 *
 * - For normal keys (<= 8 KB), uses V8's native C++ string hashing directly on `key`.
 * - For huge keys (> 8 KB, such as 479 KB – 1.23 MB bot backgroundHTML or 611 KB regex panels),
 *   computes a compact 128-bit digest + exact length + boundary slice so the cache never retains
 *   a redundant multi-megabyte copy of the input key in Android RAM.
 * - Uses an intrusive doubly-linked list so `get()` refreshes recency in O(1), overwrites never
 *   leave stale queue tuples, and eviction is strictly LRU in O(1).
 */

const LARGE_KEY_DIGEST_THRESHOLD = 8192

function normalizeCacheKey(key: string): string {
    const len = key.length
    if (len <= LARGE_KEY_DIGEST_THRESHOLD) {
        return key
    }
    let h1 = 0x811c9dc5 | 0
    let h2 = 0x9e3779b9 | 0
    let h3 = 0x85ebca6b | 0
    let h4 = 0xc2b2ae35 | 0
    for (let i = 0; i < len; i++) {
        const c = key.charCodeAt(i)
        h1 = Math.imul(h1 ^ c, 0x01000193)
        h2 = Math.imul(h2 ^ ((c + i) & 0xffff), 2654435761)
        h3 = Math.imul(h3 ^ (c ^ (i * 31)), 2246822507)
        h4 = (((h4 << 5) - h4) ^ c) | 0
    }
    h1 ^= h3 >>> 13
    h2 ^= h4 >>> 15
    return `\u0000#${len}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}:${(h3 >>> 0).toString(36)}:${(h4 >>> 0).toString(36)}:${key.slice(0, 24)}:${key.slice(-24)}`
}

interface LruNode<V> {
    bucket: string
    key: string
    value: V
    chars: number
    prev: LruNode<V> | null
    next: LruNode<V> | null
}

export class BoundedTwoLevelLruCache<V> {
    private buckets = new Map<string, Map<string, LruNode<V>>>()
    private head: LruNode<V> | null = null // Most recently used
    private tail: LruNode<V> | null = null // Least recently used
    private totalChars = 0
    private count = 0

    constructor(
        private readonly maxEntries: number,
        private readonly maxChars: number,
        private readonly measureValue: (val: V) => number
    ) {}

    private linkHead(node: LruNode<V>) {
        node.prev = null
        node.next = this.head
        if (this.head) {
            this.head.prev = node
        } else {
            this.tail = node
        }
        this.head = node
    }

    private unlink(node: LruNode<V>) {
        if (node.prev) {
            node.prev.next = node.next
        } else {
            this.head = node.next
        }
        if (node.next) {
            node.next.prev = node.prev
        } else {
            this.tail = node.prev
        }
        node.prev = null
        node.next = null
    }

    private evictTail() {
        const node = this.tail
        if (!node) return
        this.unlink(node)
        const inner = this.buckets.get(node.bucket)
        if (inner) {
            inner.delete(node.key)
            if (inner.size === 0) {
                this.buckets.delete(node.bucket)
            }
        }
        this.totalChars -= node.chars
        this.count -= 1
    }

    get(bucket: string, key: string): V | undefined {
        const inner = this.buckets.get(bucket)
        if (!inner) return undefined
        const normKey = normalizeCacheKey(key)
        const node = inner.get(normKey)
        if (!node) return undefined
        if (node !== this.head) {
            this.unlink(node)
            this.linkHead(node)
        }
        return node.value
    }

    set(bucket: string, key: string, value: V): void {
        const normKey = normalizeCacheKey(key)
        const entryChars = normKey.length + this.measureValue(value)
        if (entryChars > Math.floor(this.maxChars * 0.85)) {
            return
        }
        let inner = this.buckets.get(bucket)
        if (!inner) {
            inner = new Map<string, LruNode<V>>()
            this.buckets.set(bucket, inner)
        }
        const existing = inner.get(normKey)
        if (existing) {
            this.unlink(existing)
            this.totalChars -= existing.chars
            existing.value = value
            existing.chars = entryChars
            this.totalChars += entryChars
            this.linkHead(existing)
        } else {
            const node: LruNode<V> = {
                bucket,
                key: normKey,
                value,
                chars: entryChars,
                prev: null,
                next: null,
            }
            inner.set(normKey, node)
            this.linkHead(node)
            this.totalChars += entryChars
            this.count += 1
        }
        while (this.count > this.maxEntries || this.totalChars > this.maxChars) {
            if (!this.tail) break
            this.evictTail()
        }
    }

    deleteBucket(bucket: string): void {
        const inner = this.buckets.get(bucket)
        if (!inner) return
        for (const node of inner.values()) {
            this.unlink(node)
            this.totalChars -= node.chars
            this.count -= 1
        }
        this.buckets.delete(bucket)
    }

    clear(): void {
        this.buckets.clear()
        this.head = null
        this.tail = null
        this.totalChars = 0
        this.count = 0
    }

    get size(): number {
        return this.count
    }

    get chars(): number {
        return this.totalChars
    }
}
