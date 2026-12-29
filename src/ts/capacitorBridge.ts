import { writable } from 'svelte/store'
import { Capacitor, registerPlugin } from '@capacitor/core'

export interface DownloadProgressState {
    visible: boolean
    fileName: string
    writtenBytes: number
    totalBytes: number | null
    percent: number
    status: 'downloading' | 'done' | 'error'
    savedPath?: string
    errorMessage?: string
}

const initialDownloadState: DownloadProgressState = {
    visible: false,
    fileName: '',
    writtenBytes: 0,
    totalBytes: null,
    percent: 0,
    status: 'downloading',
}

export const downloadProgressStore = writable<DownloadProgressState>({ ...initialDownloadState })

let hideTimer: ReturnType<typeof setTimeout> | null = null

export function dismissDownloadProgress() {
    if (hideTimer) {
        clearTimeout(hideTimer)
        hideTimer = null
    }
    downloadProgressStore.set({ ...initialDownloadState })
}

function startDownloadProgress(fileName: string, totalBytes: number | null) {
    if (hideTimer) {
        clearTimeout(hideTimer)
        hideTimer = null
    }
    downloadProgressStore.set({
        visible: true,
        fileName,
        writtenBytes: 0,
        totalBytes,
        percent: 0,
        status: 'downloading',
    })
}

function updateDownloadProgress(writtenBytes: number, totalBytes: number | null) {
    const percent =
        totalBytes && totalBytes > 0
            ? Math.min(100, Math.round((writtenBytes / totalBytes) * 100))
            : 0
    downloadProgressStore.update((s) => ({
        ...s,
        visible: true,
        writtenBytes,
        totalBytes,
        percent,
        status: 'downloading',
    }))
}

function finishDownloadProgress(fileName: string, writtenBytes: number, savedPath?: string) {
    if (hideTimer) {
        clearTimeout(hideTimer)
        hideTimer = null
    }
    downloadProgressStore.set({
        visible: true,
        fileName,
        writtenBytes,
        totalBytes: writtenBytes,
        percent: 100,
        status: 'done',
        savedPath,
    })
    hideTimer = setTimeout(() => {
        downloadProgressStore.update((s) => (s.status === 'done' ? { ...initialDownloadState } : s))
        hideTimer = null
    }, 3500)
}

function failDownloadProgress(fileName: string, errorMessage: string) {
    if (hideTimer) {
        clearTimeout(hideTimer)
        hideTimer = null
    }
    downloadProgressStore.update((s) => ({
        ...s,
        visible: true,
        fileName,
        status: 'error',
        errorMessage,
    }))
    hideTimer = setTimeout(() => {
        downloadProgressStore.update((s) => (s.status === 'error' ? { ...initialDownloadState } : s))
        hideTimer = null
    }, 5000)
}

export interface RisuNativeStreamChunk {
    type: 'chunk' | 'headers' | 'end'
    id: string
    body?: any
    status?: number
}

export interface RisuNativePluginInterface {
    nativeFetch(options: {
        url: string
        method: string
        headers: { [key: string]: string }
        bodyBase64?: string
        timeoutMs?: number
    }): Promise<{
        ok: boolean
        status: number
        headers: { [key: string]: string }
        bodyBase64: string
        error?: string
    }>

    streamedFetch(options: {
        id: string
        url: string
        method: string
        headers: { [key: string]: string }
        bodyBase64?: string
        timeoutSecs?: number
    }): Promise<{ success: boolean; error: string }>

    cancelStreamedFetch(options: { id: string }): Promise<void>
    cancelAllStreamedFetch(): Promise<void>

    openDownloadStream(options: { fileName: string; mimeType?: string }): Promise<{ streamId: string; path: string }>
    writeDownloadChunk(options: { streamId: string; chunkBase64: string }): Promise<void>
    writeBackupKeysBatch(options: { streamId: string; keys: string[] }): Promise<{
        writtenCount: number
        bytesWritten: number
        missingKeys: string[]
    }>
    closeDownloadStream(options: { streamId: string }): Promise<{ path: string }>

    openExternalUrl(options: { url: string }): Promise<void>

    listCachedAssets(): Promise<{ items: string[] }>
    cacheAsset(options: { key: string; dataBase64: string }): Promise<{ ok: boolean }>
    deleteCachedAsset(options: { key: string }): Promise<void>
    copyTextToClipboard(options: { text: string; label?: string }): Promise<{
        ok: boolean
        reason?: string
        verifiedLength?: number
        textLength?: number
        error?: string
    }>
    copyHtmlToClipboard(options: { html: string; plainText?: string; label?: string }): Promise<{
        ok: boolean
        reason?: string
        verifiedLength?: number
        textLength?: number
        error?: string
    }>
    copyImageToClipboard(options: { dataBase64: string; fileName?: string }): Promise<{ ok: boolean }>

    sqliteSet(options: { key: string; dataBase64: string }): Promise<void>
    sqliteSetBatch(options: { items: { key: string; dataBase64: string }[] }): Promise<{ count: number }>
    sqliteCopyKey(options: { fromKey: string; toKey: string }): Promise<{ copied: boolean }>
    getLocalServerInfo(): Promise<{ port: number; token: string }>
    sqliteWriteOpen(options: { key: string }): Promise<{ streamId: string }>
    sqliteWriteChunk(options: { streamId: string; chunkBase64: string }): Promise<void>
    sqliteWriteCommit(options: { streamId: string }): Promise<void>
    sqliteWriteAbort(options: { streamId: string }): Promise<void>
    sqliteRemove(options: { key: string }): Promise<void>
    sqliteHas(options: { key: string }): Promise<{ exists: boolean }>
    sqliteKeys(options?: { prefix?: string }): Promise<{ items: string[] }>
    sqliteListWithSizes(options?: { prefix?: string }): Promise<{ items: { key: string; size: number }[] }>

    addListener(
        eventName: 'streamed_fetch',
        listenerFunc: (data: RisuNativeStreamChunk) => void
    ): Promise<{ remove: () => Promise<void> }> | { remove: () => Promise<void> }
}

const RisuNative = registerPlugin<RisuNativePluginInterface>('RisuNative')

export function getRisuNativePlugin(): RisuNativePluginInterface | null {
    if (!Capacitor.isNativePlatform()) return null
    return RisuNative
}

function uint8ToBase64(bytes: Uint8Array): string {
    let binary = ''
    const chunkSize = 0x4000
    for (let i = 0; i < bytes.length; i += chunkSize) {
        const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
        binary += String.fromCharCode.apply(null, slice as unknown as number[])
    }
    return btoa(binary)
}

function base64ToUint8(base64: string): Uint8Array {
    if (!base64) return new Uint8Array(0)
    const binary = atob(base64)
    const len = binary.length
    const bytes = new Uint8Array(len)
    for (let i = 0; i < len; i++) {
        bytes[i] = binary.charCodeAt(i)
    }
    return bytes
}

export async function capacitorSaveFileToDownloads(fileName: string, data: Uint8Array): Promise<string | null> {
    const plugin = getRisuNativePlugin()
    if (!plugin) return null

    const totalBytes = data.byteLength
    startDownloadProgress(fileName, totalBytes)

    let streamId: string | null = null
    try {
        const opened = await plugin.openDownloadStream({
            fileName,
            mimeType: 'application/octet-stream',
        })
        streamId = opened.streamId

        // Use 512 KB chunks for fast native MediaStore writes with smooth progress updates
        const CHUNK_SIZE = 512 * 1024
        let written = 0
        for (let offset = 0; offset < totalBytes; offset += CHUNK_SIZE) {
            const slice = data.subarray(offset, Math.min(offset + CHUNK_SIZE, totalBytes))
            await plugin.writeDownloadChunk({
                streamId,
                chunkBase64: uint8ToBase64(slice),
            })
            written += slice.byteLength
            updateDownloadProgress(written, totalBytes)
        }

        const res = await plugin.closeDownloadStream({ streamId })
        streamId = null
        const savedPath = res?.path ?? `Download/RisuAI/${fileName}`
        finishDownloadProgress(fileName, totalBytes, savedPath)
        return savedPath
    } catch (err) {
        if (streamId) {
            try {
                await plugin.closeDownloadStream({ streamId })
            } catch {
                // ignore cleanup errors
            }
        }
        failDownloadProgress(fileName, err instanceof Error ? err.message : String(err))
        throw err
    }
}

export class CapacitorDownloadWriter {
    private streamId: string | null = null
    private fileName: string
    private pendingBuf: Uint8Array[] = []
    private pendingLen = 0
    private totalWritten = 0
    private savedPath = ''
    private readonly FLUSH_THRESHOLD = 768 * 1024

    constructor(fileName: string) {
        this.fileName = fileName
    }

    async open(): Promise<boolean> {
        const plugin = getRisuNativePlugin()
        if (!plugin) return false
        startDownloadProgress(this.fileName, null)
        try {
            const res = await plugin.openDownloadStream({
                fileName: this.fileName,
                mimeType: 'application/octet-stream',
            })
            this.streamId = res.streamId
            this.savedPath = res.path || `Download/RisuAI/${this.fileName}`
            this.totalWritten = 0
            return true
        } catch (err) {
            failDownloadProgress(this.fileName, err instanceof Error ? err.message : String(err))
            return false
        }
    }

    private async flushPending() {
        if (!this.streamId || this.pendingLen === 0) return
        const plugin = getRisuNativePlugin()
        if (!plugin) return

        const merged = new Uint8Array(this.pendingLen)
        let offset = 0
        for (const chunk of this.pendingBuf) {
            merged.set(chunk, offset)
            offset += chunk.byteLength
        }
        this.pendingBuf = []
        this.pendingLen = 0

        const CHUNK_SIZE = 768 * 1024
        for (let i = 0; i < merged.length; i += CHUNK_SIZE) {
            const slice = merged.subarray(i, Math.min(i + CHUNK_SIZE, merged.length))
            await plugin.writeDownloadChunk({
                streamId: this.streamId,
                chunkBase64: uint8ToBase64(slice),
            })
            this.totalWritten += slice.byteLength
            updateDownloadProgress(this.totalWritten, null)
        }
    }

    async writeBackupKeysBatch(keys: string[]): Promise<{ writtenCount: number; missingKeys: string[] }> {
        if (!this.streamId || !keys || keys.length === 0) {
            return { writtenCount: 0, missingKeys: [] }
        }
        const plugin = getRisuNativePlugin()
        if (!plugin) {
            throw new Error('RisuNative plugin unavailable')
        }
        await this.flushPending()
        try {
            const res = await plugin.writeBackupKeysBatch({
                streamId: this.streamId,
                keys,
            })
            const bytesWritten = Number(res?.bytesWritten ?? 0)
            if (bytesWritten > 0) {
                this.totalWritten += bytesWritten
                updateDownloadProgress(this.totalWritten, null)
            }
            return {
                writtenCount: Number(res?.writtenCount ?? 0),
                missingKeys: Array.isArray(res?.missingKeys) ? res.missingKeys : [],
            }
        } catch (err) {
            failDownloadProgress(this.fileName, err instanceof Error ? err.message : String(err))
            throw err
        }
    }

    async write(data: Uint8Array | ArrayBuffer): Promise<void> {
        if (!this.streamId || !data) return
        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
        if (bytes.byteLength === 0) return
        this.pendingBuf.push(bytes)
        this.pendingLen += bytes.byteLength
        if (this.pendingLen >= this.FLUSH_THRESHOLD) {
            try {
                await this.flushPending()
            } catch (err) {
                failDownloadProgress(this.fileName, err instanceof Error ? err.message : String(err))
                throw err
            }
        }
    }

    async close(): Promise<void> {
        if (!this.streamId) return
        const plugin = getRisuNativePlugin()
        try {
            await this.flushPending()
            let finalPath = this.savedPath
            if (plugin) {
                const res = await plugin.closeDownloadStream({ streamId: this.streamId })
                if (res?.path) finalPath = res.path
            }
            finishDownloadProgress(this.fileName, this.totalWritten, finalPath)
        } catch (err) {
            failDownloadProgress(this.fileName, err instanceof Error ? err.message : String(err))
            throw err
        } finally {
            this.streamId = null
        }
    }
}

export function installCapacitorDownloadInterceptor() {
    if (!Capacitor.isNativePlatform()) return
    const win = window as Window & { __risuCapDownloadPatched__?: boolean }
    if (win.__risuCapDownloadPatched__) return
    win.__risuCapDownloadPatched__ = true

    // Never retain Blob object references in JS (previously leaked every plugin/preview blob).
    // Instead, fetch active blob: URLs on demand ONLY when an <a download> is actually clicked,
    // and defer native revokeObjectURL only for URLs currently being read for a download.
    const activeDownloadBlobUrls = new Set<string>()
    const deferredRevokeUrls = new Set<string>()
    const origRevokeObjectURL = URL.revokeObjectURL.bind(URL)

    URL.revokeObjectURL = (url: string) => {
        if (activeDownloadBlobUrls.has(url)) {
            deferredRevokeUrls.add(url)
            return
        }
        try { origRevokeObjectURL(url) } catch {}
    }

    const decodeDataUrl = (dataUrl: string): Uint8Array | null => {
        const commaIdx = dataUrl.indexOf(',')
        if (commaIdx === -1) return null
        const header = dataUrl.slice(0, commaIdx)
        const payload = dataUrl.slice(commaIdx + 1)
        if (/;base64/i.test(header)) {
            return base64ToUint8(payload)
        }
        return new TextEncoder().encode(decodeURIComponent(payload))
    }

    const handleAnchor = (anchor: HTMLAnchorElement): boolean => {
        if (!anchor.hasAttribute('download')) return false
        const href = anchor.getAttribute('href') || anchor.href || ''
        if (!href.startsWith('blob:') && !href.startsWith('data:')) return false
        const fileName = anchor.getAttribute('download') || 'download.bin'

        if (href.startsWith('blob:')) {
            activeDownloadBlobUrls.add(href)
            fetch(href)
                .then((res) => res.arrayBuffer())
                .then((buf) => capacitorSaveFileToDownloads(fileName, new Uint8Array(buf)))
                .catch((err) => console.error('[Capacitor Main Download] blob save failed:', err))
                .finally(() => {
                    activeDownloadBlobUrls.delete(href)
                    if (deferredRevokeUrls.delete(href)) {
                        try { origRevokeObjectURL(href) } catch {}
                    }
                })
            return true
        }
        if (href.startsWith('data:')) {
            const bytes = decodeDataUrl(href)
            if (!bytes) return false
            capacitorSaveFileToDownloads(fileName, bytes)
                .catch((err) => console.error('[Capacitor Main Download] data URI save failed:', err))
            return true
        }
        return false
    }

    const origClick = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () {
        if (handleAnchor(this)) return
        return origClick.call(this)
    }

    document.addEventListener('click', (ev) => {
        const target = (ev.target as HTMLElement | null)?.closest?.('a[download]') as HTMLAnchorElement | null
        if (target && handleAnchor(target)) {
            ev.preventDefault()
            ev.stopPropagation()
        }
    }, true)
}

const cachedNativeAssetNames = new Set<string>()
let assetCacheInitPromise: Promise<void> | null = null
const inFlightAssetCaching = new Map<string, Promise<string>>()

function utf8ToHex(str: string): string {
    const bytes = new TextEncoder().encode(str)
    let hex = ''
    for (let i = 0; i < bytes.length; i++) {
        hex += bytes[i].toString(16).padStart(2, '0')
    }
    return hex
}

function assetBasename(loc: string): string {
    const norm = loc.replace(/\\/g, '/')
    const idx = norm.lastIndexOf('/')
    return idx >= 0 ? norm.slice(idx + 1) : norm
}

export function initCapacitorAssetCache(): Promise<void> {
    if (!Capacitor.isNativePlatform()) return Promise.resolve()
    if (assetCacheInitPromise) return assetCacheInitPromise
    const plugin = getRisuNativePlugin()
    if (!plugin) return Promise.resolve()
    assetCacheInitPromise = plugin.listCachedAssets()
        .then((res) => {
            for (const name of res?.items ?? []) {
                if (name) cachedNativeAssetNames.add(name)
            }
        })
        .catch(() => {})
    return assetCacheInitPromise
}

export async function mirrorCapacitorAsset(loc: string, data: Uint8Array): Promise<void> {
    if (!Capacitor.isNativePlatform() || !data || data.byteLength === 0) return
    const plugin = getRisuNativePlugin()
    if (!plugin) return
    const base = assetBasename(loc)
    if (!base) return
    try {
        const res = await plugin.cacheAsset({ key: base, dataBase64: uint8ToBase64(data) })
        if (res?.ok) {
            cachedNativeAssetNames.add(base)
        }
    } catch {}
}

export async function deleteCapacitorCachedAsset(loc: string): Promise<void> {
    if (!Capacitor.isNativePlatform()) return
    const plugin = getRisuNativePlugin()
    if (!plugin) return
    const base = assetBasename(loc)
    if (!base) return
    cachedNativeAssetNames.delete(base)
    try {
        await plugin.deleteCachedAsset({ key: base })
    } catch {}
}

export async function ensureCapacitorAssetUrl(
    loc: string,
    loadBytes: () => Promise<Uint8Array | ArrayBuffer | null>
): Promise<string | null> {
    if (!Capacitor.isNativePlatform()) return null
    const plugin = getRisuNativePlugin()
    if (!plugin) return null
    await initCapacitorAssetCache()

    const base = assetBasename(loc)
    if (!base) return null
    const assetUrl = `/api/asset/${utf8ToHex(loc)}`
    if (cachedNativeAssetNames.has(base)) {
        return assetUrl
    }

    const existing = inFlightAssetCaching.get(base)
    if (existing) return existing

    const task = (async () => {
        try {
            const raw = await loadBytes()
            if (!raw) return ''
            const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
            if (bytes.byteLength === 0) return ''
            const res = await plugin.cacheAsset({ key: base, dataBase64: uint8ToBase64(bytes) })
            if (res?.ok) {
                cachedNativeAssetNames.add(base)
                return assetUrl
            }
            return ''
        } catch {
            return ''
        } finally {
            inFlightAssetCaching.delete(base)
        }
    })()

    inFlightAssetCaching.set(base, task)
    return task
}

export function markCapacitorAssetCached(loc: string) {
    if (!assetCacheInitPromise) return
    const base = assetBasename(loc)
    if (base) {
        cachedNativeAssetNames.add(base)
    }
}

export function unmarkCapacitorAssetCached(loc: string) {
    if (!assetCacheInitPromise) return
    const base = assetBasename(loc)
    if (base) {
        cachedNativeAssetNames.delete(base)
    }
}

export { uint8ToBase64, base64ToUint8, utf8ToHex }
