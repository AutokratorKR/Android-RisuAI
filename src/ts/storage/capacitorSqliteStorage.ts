import {
    getRisuNativePlugin,
    markCapacitorAssetCached,
    unmarkCapacitorAssetCached,
    uint8ToBase64,
    utf8ToHex,
} from "../capacitorBridge"

const SINGLE_SHOT_THRESHOLD = 256 * 1024 // 256 KB
const STREAM_CHUNK_SIZE = 512 * 1024 // 512 KB

function toUint8Array(value: Uint8Array | ArrayBuffer | ArrayBufferView | string | null | undefined): Uint8Array {
    if (!value) return new Uint8Array(0)
    if (value instanceof Uint8Array) return value
    if (value instanceof ArrayBuffer) return new Uint8Array(value)
    if (ArrayBuffer.isView(value)) {
        return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    }
    if (typeof value === "string") {
        return new TextEncoder().encode(value)
    }
    return new TextEncoder().encode(JSON.stringify(value))
}

/**
 * Android Native SQLite (WAL) + file-backed BLOB storage backend for AutoStorage.
 *
 * - Reads stream directly over Capacitor's intercepted local HTTP endpoint
 *   `/__risu_sqlite__/get/<hex>` with zero Base64 / JSON bridge overhead.
 * - Writes <= 256 KB go through a single native call into SQLite WAL;
 *   larger writes stream in 512 KB chunks atomically to disk and index in SQLite.
 * - `assets/<filename>` entries live directly in `getFilesDir()/risu_assets/`,
 *   eliminating double storage and serving `/api/asset/<hex>` at native disk speed.
 */
export class CapacitorSqliteStorage {
    readonly isCapacitorSqlite = true

    async setItem(key: string, value: Uint8Array | ArrayBuffer | string): Promise<void> {
        const plugin = getRisuNativePlugin()
        if (!plugin) {
            throw new Error("RisuNative plugin unavailable")
        }
        const bytes = toUint8Array(value)
        if (bytes.byteLength <= SINGLE_SHOT_THRESHOLD) {
            await plugin.sqliteSet({
                key,
                dataBase64: bytes.byteLength > 0 ? uint8ToBase64(bytes) : "",
            })
        } else {
            const { streamId } = await plugin.sqliteWriteOpen({ key })
            try {
                for (let offset = 0; offset < bytes.byteLength; offset += STREAM_CHUNK_SIZE) {
                    const slice = bytes.subarray(offset, Math.min(offset + STREAM_CHUNK_SIZE, bytes.byteLength))
                    await plugin.sqliteWriteChunk({
                        streamId,
                        chunkBase64: uint8ToBase64(slice),
                    })
                }
                await plugin.sqliteWriteCommit({ streamId })
            } catch (err) {
                try {
                    await plugin.sqliteWriteAbort({ streamId })
                } catch {}
                throw err
            }
        }

        if (key.startsWith("assets/")) {
            markCapacitorAssetCached(key)
        }
    }

    /**
     * Writes multiple items in grouped native SQLite transactions for fast backup restores.
     */
    async setItemsBatch(entries: { key: string; value: Uint8Array }[]): Promise<void> {
        if (!entries || entries.length === 0) return
        const plugin = getRisuNativePlugin()
        if (!plugin) {
            throw new Error("RisuNative plugin unavailable")
        }

        const MAX_SINGLE_BATCH_ITEM = 512 * 1024 // 512 KB
        const MAX_BATCH_BYTES = 1024 * 1024 // 1 MB raw (~1.33 MB base64) for low Java heap pressure
        const MAX_BATCH_COUNT = 16

        let currentBatch: { key: string; dataBase64: string }[] = []
        let currentBatchBytes = 0

        const flush = async () => {
            if (currentBatch.length === 0) return
            const toSend = currentBatch
            currentBatch = []
            currentBatchBytes = 0
            await plugin.sqliteSetBatch({ items: toSend })
            for (const item of toSend) {
                if (item.key.startsWith("assets/")) {
                    markCapacitorAssetCached(item.key)
                }
            }
        }

        for (const entry of entries) {
            const bytes = toUint8Array(entry.value)
            if (bytes.byteLength > MAX_SINGLE_BATCH_ITEM) {
                await flush()
                await this.setItem(entry.key, bytes)
                continue
            }
            if (
                currentBatch.length >= MAX_BATCH_COUNT ||
                (currentBatch.length > 0 && currentBatchBytes + bytes.byteLength > MAX_BATCH_BYTES)
            ) {
                await flush()
            }
            currentBatch.push({
                key: entry.key,
                dataBase64: bytes.byteLength > 0 ? uint8ToBase64(bytes) : "",
            })
            currentBatchBytes += bytes.byteLength
        }

        await flush()
    }

    async getItem(key: string): Promise<Buffer | null> {
        const hex = utf8ToHex(key)
        const res = await fetch(`/__risu_sqlite__/get/${hex}`, {
            method: "GET",
            cache: "no-store",
        })
        if (res.status === 404) {
            return null
        }
        if (!res.ok) {
            throw new Error(`SQLite read failed for ${key}: HTTP ${res.status}`)
        }
        const buf = await res.arrayBuffer()
        return Buffer.from(buf)
    }

    async hasItem(key: string): Promise<boolean> {
        const plugin = getRisuNativePlugin()
        if (!plugin) return false
        const res = await plugin.sqliteHas({ key })
        return !!res?.exists
    }

    async keys(): Promise<string[]> {
        const plugin = getRisuNativePlugin()
        if (!plugin) return []
        const res = await plugin.sqliteKeys({ prefix: "" })
        return Array.isArray(res?.items) ? res.items : []
    }

    async keysWithPrefix(prefix: string): Promise<string[]> {
        const plugin = getRisuNativePlugin()
        if (!plugin) return []
        const res = await plugin.sqliteKeys({ prefix })
        return Array.isArray(res?.items) ? res.items : []
    }

    async listKeysWithSizes(prefix: string = ""): Promise<{ key: string; size: number }[]> {
        const plugin = getRisuNativePlugin()
        if (!plugin) return []
        const res = await plugin.sqliteListWithSizes({ prefix })
        return Array.isArray(res?.items) ? res.items : []
    }

    async copyItem(fromKey: string, toKey: string): Promise<boolean> {
        const plugin = getRisuNativePlugin()
        if (!plugin) return false
        const res = await plugin.sqliteCopyKey({ fromKey, toKey })
        if (res?.copied && toKey.startsWith("assets/")) {
            markCapacitorAssetCached(toKey)
        }
        return !!res?.copied
    }

    async removeItem(key: string): Promise<void> {
        const plugin = getRisuNativePlugin()
        if (!plugin) return
        await plugin.sqliteRemove({ key })
        if (key.startsWith("assets/")) {
            unmarkCapacitorAssetCached(key)
        }
    }

    listItem = this.keys
}
