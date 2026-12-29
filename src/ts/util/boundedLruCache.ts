/**
 * True O(1) two-level bounded LRU cache keyed by (bucket, exactKeyString).
 *
 * - Uses V8's native C++ string hashing directly on `key` (zero concatenated key allocations).
 * - Tracks exact memory budget counting BOTH `key.length` and `valueChars` so huge input strings
 *   cannot bypass Android RAM limits.
 * - Uses an intrusive doubly-linked list so `get()` refreshes recency in O(1), overwrites never
 *   leave stale queue tuples, and eviction is strictly LRU in O(1).
 */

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
        const node = inner.get(key)
        if (!node) return undefined
        if (node !== this.head) {
            this.unlink(node)
            this.linkHead(node)
        }
        return node.value
    }

    set(bucket: string, key: string, value: V): void {
        const entryChars = key.length + this.measureValue(value)
        if (entryChars > this.maxChars / 2) {
            return
        }
        let inner = this.buckets.get(bucket)
        if (!inner) {
            inner = new Map<string, LruNode<V>>()
            this.buckets.set(bucket, inner)
        }
        const existing = inner.get(key)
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
                key,
                value,
                chars: entryChars,
                prev: null,
                next: null,
            }
            inner.set(key, node)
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
