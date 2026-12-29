import { getRisuNativePlugin } from "../capacitorBridge"
import {
    sharedTextEncoder,
    toUint8Array,
    uint8ToBase64,
    utf8ToHex,
} from "./binaryUtils"

const SINGLE_SHOT_THRESHOLD = 256 * 1024 // 256 KB
const STREAM_CHUNK_SIZE = 512 * 1024 // 512 KB
const LOCAL_SERVER_RETRY_BACKOFF_MS = 5000

type LocalServerEndpoint = {
    baseUrl: string
    token: string
}

function encodeUint32LE(v: number): Uint8Array {
    const out = new Uint8Array(4)
    out[0] = v & 0xff
    out[1] = (v >>> 8) & 0xff
    out[2] = (v >>> 16) & 0xff
    out[3] = (v >>> 24) & 0xff
    return out
}

/**
 * Android Native SQLite (WAL) + file-backed BLOB storage backend for AutoStorage.
 *
 * - Reads stream directly over Capacitor's intercepted local HTTP endpoint
 *   `/__risu_sqlite__/get/<hex>` with zero Base64 / JSON bridge overhead.
 * - Writes stream raw binary bytes directly over the authenticated loopback
 *   RisuLocalStorageServer (`PUT /kv/<hex>`, `POST /kv-batch`) with ZERO Base64,
 *   ZERO JSON serialization, and ~64 KB fixed Java heap usage — seamlessly falling
 *   back to Capacitor plugin chunked writes if the loopback server is unavailable.
 * - `assets/<filename>` entries live directly in `getFilesDir()/risu_assets/`,
 *   eliminating double storage and serving `/api/asset/<hex>` at native disk speed.
 */
export class CapacitorSqliteStorage {
    readonly isCapacitorSqlite = true
    private localServer: LocalServerEndpoint | null | undefined = undefined
    private localServerUnavailableUntil = 0
    private localServerInitPromise: Promise<LocalServerEndpoint | null> | null = null

    private async getLocalServer(): Promise<LocalServerEndpoint | null> {
        if (this.localServer === null) {
            return null
        }
        if (this.localServer !== undefined) {
            return this.localServer
        }
        if (Date.now() < this.localServerUnavailableUntil) {
            return null
        }
        if (this.localServerInitPromise) {
            return this.localServerInitPromise
        }
        this.localServerInitPromise = (async () => {
            try {
                const plugin = getRisuNativePlugin()
                if (!plugin || typeof plugin.getLocalServerInfo !== "function") {
                    this.localServer = null
                    return null
                }
                const info = await plugin.getLocalServerInfo()
                if (!info?.port || !info?.token) {
                    this.localServerUnavailableUntil = Date.now() + LOCAL_SERVER_RETRY_BACKOFF_MS
                    return null
                }
                const baseUrl = `http://127.0.0.1:${info.port}`
                const pingRes = await fetch(`${baseUrl}/ping`, {
                    method: "GET",
                    headers: { "X-Risu-Token": info.token },
                    cache: "no-store",
                })
                if (!pingRes.ok) {
                    this.localServerUnavailableUntil = Date.now() + LOCAL_SERVER_RETRY_BACKOFF_MS
                    return null
                }
                this.localServer = { baseUrl, token: info.token }
                return this.localServer
            } catch {
                // Retry later instead of permanently disabling fast binary server after a cold-start glitch
                this.localServerUnavailableUntil = Date.now() + LOCAL_SERVER_RETRY_BACKOFF_MS
                return null
            } finally {
                this.localServerInitPromise = null
            }
        })()
        return this.localServerInitPromise
    }

    private async putRawViaLocalServer(key: string, body: Blob | Uint8Array): Promise<boolean> {
        const srv = await this.getLocalServer()
        if (!srv) return false
        try {
            const res = await fetch(`${srv.baseUrl}/kv/${utf8ToHex(key)}`, {
                method: "PUT",
                headers: {
                    "X-Risu-Token": srv.token,
                    "Content-Type": "application/octet-stream",
                },
                body: body as BodyInit,
                cache: "no-store",
            })
            if (res.ok) {
                return true
            }
            console.warn(`[CapacitorSqlite] Local PUT failed for ${key}: HTTP ${res.status}`)
        } catch (err) {
            console.warn(`[CapacitorSqlite] Local PUT error for ${key}, falling back to plugin:`, err)
            this.localServer = undefined
        }
        return false
    }

    async setItem(key: string, value: Uint8Array | ArrayBuffer | string): Promise<void> {
        const bytes = toUint8Array(value)

        // Fast zero-Base64 binary streaming write via authenticated localhost server
        if (await this.putRawViaLocalServer(key, bytes)) {
            return
        }

        const plugin = getRisuNativePlugin()
        if (!plugin) {
            throw new Error("RisuNative plugin unavailable")
        }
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
    }

    /**
     * Streams multiple ordered Uint8Array chunks as a single stored value WITHOUT ever
     * concatenating them into one large contiguous ArrayBuffer in JS heap (critical for
     * 40+ MB database.bin saves on Android WebView).
     */
    async setItemChunks(key: string, chunks: Uint8Array[]): Promise<void> {
        if (!chunks || chunks.length === 0) {
            await this.setItem(key, new Uint8Array(0))
            return
        }
        const blob = new Blob(chunks as BlobPart[], { type: "application/octet-stream" })
        if (await this.putRawViaLocalServer(key, blob)) {
            return
        }

        const plugin = getRisuNativePlugin()
        if (!plugin) {
            throw new Error("RisuNative plugin unavailable")
        }
        const { streamId } = await plugin.sqliteWriteOpen({ key })
        try {
            for (const chunk of chunks) {
                if (!chunk || chunk.byteLength === 0) continue
                for (let offset = 0; offset < chunk.byteLength; offset += STREAM_CHUNK_SIZE) {
                    const slice = chunk.subarray(offset, Math.min(offset + STREAM_CHUNK_SIZE, chunk.byteLength))
                    await plugin.sqliteWriteChunk({
                        streamId,
                        chunkBase64: uint8ToBase64(slice),
                    })
                }
            }
            await plugin.sqliteWriteCommit({ streamId })
        } catch (err) {
            try {
                await plugin.sqliteWriteAbort({ streamId })
            } catch {}
            throw err
        }
    }

    /**
     * Writes multiple items in grouped native SQLite transactions for fast backup restores
     * and bulk imports. Uses zero-Base64 binary framing over the loopback server whenever available.
     */
    async setItemsBatch(entries: { key: string; value: Uint8Array }[]): Promise<void> {
        if (!entries || entries.length === 0) return

        let remainingEntries = entries
        const srv = await this.getLocalServer()
        if (srv) {
            const MAX_HTTP_BATCH_BYTES = 4 * 1024 * 1024 // 4 MB raw binary streamed in 64 KB Java buffer
            const MAX_HTTP_BATCH_COUNT = 32

            let batchEntries: { key: string; bytes: Uint8Array }[] = []
            let batchBytes = 0
            let committedCount = 0

            const flushHttp = async () => {
                if (batchEntries.length === 0) return
                const toSend = batchEntries
                batchEntries = []
                batchBytes = 0

                const parts: BlobPart[] = [encodeUint32LE(toSend.length) as BlobPart]
                for (const item of toSend) {
                    const keyBytes = sharedTextEncoder.encode(item.key)
                    parts.push(encodeUint32LE(keyBytes.byteLength) as BlobPart)
                    parts.push(keyBytes as BlobPart)
                    parts.push(encodeUint32LE(item.bytes.byteLength) as BlobPart)
                    if (item.bytes.byteLength > 0) {
                        parts.push(item.bytes as BlobPart)
                    }
                }
                const bodyBlob = new Blob(parts, { type: "application/octet-stream" })
                const res = await fetch(`${srv.baseUrl}/kv-batch`, {
                    method: "POST",
                    headers: {
                        "X-Risu-Token": srv.token,
                        "Content-Type": "application/octet-stream",
                    },
                    body: bodyBlob,
                    cache: "no-store",
                })
                if (!res.ok) {
                    throw new Error(`Local batch POST failed: HTTP ${res.status}`)
                }
                committedCount += toSend.length
            }

            try {
                for (const entry of entries) {
                    const bytes = toUint8Array(entry.value)
                    if (bytes.byteLength > MAX_HTTP_BATCH_BYTES) {
                        await flushHttp()
                        await this.setItem(entry.key, bytes)
                        committedCount += 1
                        continue
                    }
                    if (
                        batchEntries.length >= MAX_HTTP_BATCH_COUNT ||
                        (batchEntries.length > 0 && batchBytes + bytes.byteLength > MAX_HTTP_BATCH_BYTES)
                    ) {
                        await flushHttp()
                    }
                    batchEntries.push({ key: entry.key, bytes })
                    batchBytes += bytes.byteLength
                }
                await flushHttp()
                return
            } catch (err) {
                console.warn("[CapacitorSqlite] Local batch POST failed, falling back to plugin:", err)
                this.localServer = undefined
                this.localServerUnavailableUntil = Date.now() + LOCAL_SERVER_RETRY_BACKOFF_MS
                remainingEntries = entries.slice(committedCount)
            }
        }

        if (remainingEntries.length === 0) return

        const plugin = getRisuNativePlugin()
        if (!plugin) {
            throw new Error("RisuNative plugin unavailable")
        }

        const MAX_SINGLE_BATCH_ITEM = 512 * 1024 // 512 KB
        const MAX_BATCH_BYTES = 1024 * 1024 // 1 MB raw (~1.33 MB base64)
        const MAX_BATCH_COUNT = 16

        let currentBatch: { key: string; dataBase64: string }[] = []
        let currentBatchBytes = 0

        const flush = async () => {
            if (currentBatch.length === 0) return
            const toSend = currentBatch
            currentBatch = []
            currentBatchBytes = 0
            await plugin.sqliteSetBatch({ items: toSend })
        }

        for (const entry of remainingEntries) {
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
        return !!res?.copied
    }

    async removeItem(key: string): Promise<void> {
        const plugin = getRisuNativePlugin()
        if (!plugin) return
        await plugin.sqliteRemove({ key })
    }

    listItem = this.keys
}
