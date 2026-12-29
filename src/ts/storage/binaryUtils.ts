/**
 * Shared zero-dependency binary, hex, Base64, MIME sniffing, path basename, and 64-bit hash utilities.
 * Reuses module-level TextEncoder/TextDecoder instances to avoid per-call GC churn in hot render/save paths.
 */

export const sharedTextEncoder = new TextEncoder()
export const sharedTextDecoder = new TextDecoder()

export function uint8ToBase64(bytes: Uint8Array): string {
    let binary = ''
    const chunkSize = 0x4000
    for (let i = 0; i < bytes.length; i += chunkSize) {
        const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
        binary += String.fromCharCode.apply(null, slice as unknown as number[])
    }
    return btoa(binary)
}

export function base64ToUint8(base64: string): Uint8Array {
    if (!base64) return new Uint8Array(0)
    const binary = atob(base64)
    const len = binary.length
    const bytes = new Uint8Array(len)
    for (let i = 0; i < len; i++) {
        bytes[i] = binary.charCodeAt(i)
    }
    return bytes
}

export function utf8ToHex(str: string): string {
    const bytes = sharedTextEncoder.encode(str)
    let hex = ''
    for (let i = 0; i < bytes.length; i++) {
        hex += bytes[i].toString(16).padStart(2, '0')
    }
    return hex
}

export function toUint8Array(
    value: Uint8Array | ArrayBuffer | ArrayBufferView | string | null | undefined
): Uint8Array {
    if (!value) return new Uint8Array(0)
    if (value instanceof Uint8Array) return value
    if (value instanceof ArrayBuffer) return new Uint8Array(value)
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(value)) {
        return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    }
    if (typeof value === 'string') {
        return sharedTextEncoder.encode(value)
    }
    return sharedTextEncoder.encode(JSON.stringify(value))
}

export function getPathBasename(loc: string): string {
    if (!loc) return ''
    const norm = loc.replace(/\\/g, '/')
    const idx = norm.lastIndexOf('/')
    return idx >= 0 ? norm.slice(idx + 1) : norm
}

export function decodeDataUrlToBytes(dataUrl: string): Uint8Array | null {
    try {
        const commaIdx = dataUrl.indexOf(',')
        if (commaIdx === -1) return null
        const header = dataUrl.slice(0, commaIdx)
        const payload = dataUrl.slice(commaIdx + 1)
        if (/;base64/i.test(header)) {
            const normalized = payload.includes('%') ? decodeURIComponent(payload) : payload
            return base64ToUint8(normalized.replace(/\s+/g, ''))
        }
        return sharedTextEncoder.encode(decodeURIComponent(payload))
    } catch {
        return null
    }
}

export function detectMediaMime(bytes: Uint8Array, pathHint = ''): string {
    if (bytes && bytes.length >= 4) {
        // PNG: 89 50 4E 47
        if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) return 'image/png'
        // JPEG: FF D8 FF
        if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return 'image/jpeg'
        // GIF: GIF8
        if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif'
        // OGG: OggS
        if (bytes[0] === 0x4F && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) return 'audio/ogg'
        // FLAC: fLaC
        if (bytes[0] === 0x66 && bytes[1] === 0x4C && bytes[2] === 0x61 && bytes[3] === 0x43) return 'audio/flac'
        // WebM / Matroska EBML
        if (bytes[0] === 0x1A && bytes[1] === 0x45 && bytes[2] === 0xDF && bytes[3] === 0xA3) return 'video/webm'
        // MP3 ID3 or sync frame
        if ((bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) || (bytes[0] === 0xFF && (bytes[1] & 0xE0) === 0xE0)) {
            return 'audio/mpeg'
        }
        if (bytes.length >= 12) {
            // RIFF....WEBP or RIFF....WAVE
            if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
                if (bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
                if (bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45) return 'audio/wav'
            }
            // ISO BMFF: ....ftyp
            if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
                if (bytes[8] === 0x61 && bytes[9] === 0x76 && bytes[10] === 0x69) return 'image/avif'
                return 'video/mp4'
            }
        }
    }
    const ext = pathHint.split('.').pop()?.toLowerCase() ?? ''
    switch (ext) {
        case 'jpg': case 'jpeg': return 'image/jpeg'
        case 'webp': return 'image/webp'
        case 'gif': return 'image/gif'
        case 'avif': return 'image/avif'
        case 'svg': return 'image/svg+xml'
        case 'mp3': return 'audio/mpeg'
        case 'wav': return 'audio/wav'
        case 'ogg': return 'audio/ogg'
        case 'flac': return 'audio/flac'
        case 'mp4': case 'm4v': return 'video/mp4'
        case 'm4a': return 'audio/mp4'
        case 'webm': return 'video/webm'
        default: return 'image/png'
    }
}

const cachedSingleChunkHash = new WeakMap<Uint8Array, { len: number; h1: number; h2: number }>()

/**
 * Computes a fast 64-bit fingerprint over an ordered list of immutable Uint8Array chunks
 * (such as RisuSaveEncoder blocks) by caching each chunk's hash in a WeakMap.
 * Unchanged blocks skip byte scanning completely (~0.01ms vs ~400ms on 20MB mobile saves).
 */
export function hashChunkListFast(chunks: readonly Uint8Array[]): { totalLen: number; hash1: number; hash2: number } {
    let totalLen = 0
    let acc1 = 0x811c9dc5
    let acc2 = 5381
    for (let c = 0; c < chunks.length; c++) {
        const data = chunks[c]
        let entry = cachedSingleChunkHash.get(data)
        if (!entry) {
            let h1 = 0x811c9dc5
            let h2 = 5381
            const len = data.length
            for (let i = 0; i < len; i++) {
                const b = data[i]
                h1 ^= b
                h1 = Math.imul(h1, 0x01000193)
                h2 = ((h2 << 5) + h2) ^ b
            }
            entry = { len, h1: h1 >>> 0, h2: h2 >>> 0 }
            cachedSingleChunkHash.set(data, entry)
        }
        totalLen += entry.len
        acc1 = Math.imul(acc1 ^ entry.len, 0x01000193)
        acc1 = Math.imul(acc1 ^ entry.h1, 0x01000193)
        acc2 = ((acc2 << 5) + acc2) ^ entry.h2
        acc2 = ((acc2 << 5) + acc2) ^ entry.len
    }
    return { totalLen, hash1: acc1 >>> 0, hash2: acc2 >>> 0 }
}

/**
 * Dual independent 32-bit hashes (FNV-1a + DJB2-XOR) computed in a single pass across chunks
 * for effective 64-bit change detection with zero concatenation allocation.
 */
export function hashChunks64(chunks: readonly Uint8Array[]): { totalLen: number; hash1: number; hash2: number } {
    let h1 = 0x811c9dc5
    let h2 = 5381
    let totalLen = 0
    for (let c = 0; c < chunks.length; c++) {
        const data = chunks[c]
        const len = data.length
        totalLen += len
        for (let i = 0; i < len; i++) {
            const b = data[i]
            h1 ^= b
            h1 = Math.imul(h1, 0x01000193)
            h2 = ((h2 << 5) + h2) ^ b
        }
    }
    return { totalLen, hash1: h1 >>> 0, hash2: h2 >>> 0 }
}
