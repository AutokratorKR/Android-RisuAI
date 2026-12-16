import { BaseDirectory, readDir, readFile, remove, stat } from "@tauri-apps/plugin-fs"
import { forageStorage, getBasename, getUncleanables } from "../globalApi.svelte"
import { isCapacitor, isTauri, isNodeServer } from "../platform"
import { deleteCapacitorCachedAsset } from "../capacitorBridge"
import { getDatabase, type Database, type character, type groupChat } from "./database.svelte"
import { listInlayAssets, removeInlayAsset, type InlayAsset } from "../process/files/inlays"
import {
    coldStorageHeader,
    getColdStorageItem,
    listColdDataKeys,
    listColdStorageItems,
    pluginStorage,
    removeColdStorageItems,
} from "../process/coldstorage.svelte"

export const AUTO_CLEAN_ORPHANS_KEY = "risu_auto_clean_orphans"

export interface OrphanItem {
    key: string
    bytes: number
}

export interface StorageBreakdown {
    dbBytes: number
    assetsCount: number
    assetsBytes: number
    inlayCount: number
    inlayBytes: number
    coldCount: number
    coldBytes: number
    remotesCount: number
    remotesBytes: number
    backupsCount: number
    backupsBytes: number
    otherCount: number
    otherBytes: number
    totalBytes: number
}

export interface OrphanScanResult {
    scannedAt: number
    summary: StorageBreakdown
    orphanMedia: {
        safe: boolean
        reason?: string
        assets: OrphanItem[]
        assetsBytes: number
        inlaySafe: boolean
        inlayReason?: string
        inlays: OrphanItem[]
        inlaysBytes: number
        totalCount: number
        totalBytes: number
    }
    orphanData: {
        safe: boolean
        reason?: string
        remotes: OrphanItem[]
        remotesBytes: number
        coldStorage: OrphanItem[]
        coldStorageBytes: number
        archive: OrphanItem[]
        archiveBytes: number
        totalCount: number
        totalBytes: number
    }
}

export interface PurgeMediaResult {
    deletedAssets: number
    deletedInlays: number
    freedBytes: number
    errors: string[]
}

export interface PurgeDataResult {
    deletedRemotes: number
    deletedColdStorage: number
    deletedArchive: number
    freedBytes: number
    errors: string[]
}

function getValueByteLength(val: unknown): number {
    if (!val) return 0
    if (val instanceof Uint8Array) return val.byteLength
    if (val instanceof ArrayBuffer) return val.byteLength
    if (typeof Blob !== "undefined" && val instanceof Blob) return val.size
    if (typeof val === "string") return val.length
    if (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(val)) return val.byteLength
    try {
        return new TextEncoder().encode(JSON.stringify(val)).byteLength
    } catch {
        return 0
    }
}

function getInlayByteLength(asset: InlayAsset | null | undefined): number {
    if (!asset) return 0
    if (asset.data instanceof Blob) return asset.data.size
    if (typeof asset.data === "string") {
        // Data URL base64 roughly 3/4 byte size
        const commaIdx = asset.data.indexOf(",")
        if (commaIdx > 0) {
            return Math.floor((asset.data.length - commaIdx - 1) * 0.75)
        }
        return asset.data.length
    }
    return 0
}

function extractAssetRefsFromText(value: unknown): string[] {
    let text = ""
    if (typeof value === "string") {
        text = value
    } else {
        try {
            text = JSON.stringify(value) ?? ""
        } catch {
            return []
        }
    }
    return Array.from(text.matchAll(/assets[/\\][\w-]+\.\w+/g), (m) => m[0])
}

const INLAY_REF_RE = /\{\{(?:inlay|inlayed|inlayeddata)::([^}]+)\}\}/gi

function extractInlayIdsFromText(text: unknown, target: Set<string>) {
    if (typeof text !== "string" || text.length === 0) return
    if (!text.includes("inlay")) return
    INLAY_REF_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = INLAY_REF_RE.exec(text)) !== null) {
        const id = match[1]?.trim()
        if (id) target.add(id)
    }
}

function scanObjectForInlays(obj: unknown, target: Set<string>, depth = 0) {
    if (!obj || depth > 8) return
    if (typeof obj === "string") {
        extractInlayIdsFromText(obj, target)
        return
    }
    if (Array.isArray(obj)) {
        for (let i = 0; i < obj.length; i++) {
            scanObjectForInlays(obj[i], target, depth + 1)
        }
        return
    }
    if (typeof obj === "object") {
        for (const val of Object.values(obj as Record<string, unknown>)) {
            if (typeof val === "string") {
                extractInlayIdsFromText(val, target)
            } else if (val && typeof val === "object") {
                scanObjectForInlays(val, target, depth + 1)
            }
        }
    }
}

async function buildComprehensiveReferencedAssets(db: Database): Promise<{
    refs: Set<string>
    coldLoadFailed: boolean
}> {
    const refs = new Set<string>()
    let coldLoadFailed = false

    const add = (v: unknown) => {
        if (typeof v !== "string" || !v) return
        const bn = getBasename(v)
        if (bn) refs.add(bn)
    }

    // 1. Upstream RisuAI uncleanables (covers standard fields + coldstorage characters)
    try {
        const base = await getUncleanables(db, "basename")
        for (const bn of base) {
            if (bn) refs.add(bn)
        }
    } catch (e) {
        console.error("[OrphanCleanup] getUncleanables failed:", e)
    }

    // 2. PocketRisu extended reference walker (settings sounds, image-gen refs, legacy persona image, GPT-SoVITS, pluginCustomStorage)
    const anyDb = db as unknown as Record<string, any>
    add(anyDb.customBackground)
    add(anyDb.userIcon)
    add(anyDb.messageSound)
    add(anyDb.translateSound)
    if (Array.isArray(anyDb.customSounds)) {
        for (const s of anyDb.customSounds) add(s?.path)
    }
    add(anyDb.NAIImgConfig?.character_image)
    add(anyDb.NAIImgConfig?.image)
    add(anyDb.wavespeedImage?.reference_image)

    if (Array.isArray(db.characters)) {
        for (let cha of db.characters) {
            if (!cha) continue
            if (cha.coldstorage) {
                try {
                    const coldData = await getColdStorageItem(cha.coldstorage)
                    if (coldData?.character && coldData.character.chaId === cha.chaId) {
                        cha = coldData.character
                    } else {
                        coldLoadFailed = true
                    }
                } catch {
                    coldLoadFailed = true
                }
            }
            const anyCha = cha as unknown as Record<string, any>
            add(anyCha.image)
            if (Array.isArray(anyCha.emotionImages)) {
                for (const em of anyCha.emotionImages) add(em?.[1])
            }
            if (Array.isArray(anyCha.additionalAssets)) {
                for (const em of anyCha.additionalAssets) add(em?.[1])
            }
            if (anyCha.vits?.files) {
                for (const k of Object.keys(anyCha.vits.files)) add(anyCha.vits.files[k])
            }
            if (Array.isArray(anyCha.ccAssets)) {
                for (const a of anyCha.ccAssets) add(a?.uri)
            }
            add(anyCha.gptSoVitsConfig?.ref_audio_data?.assetId)
        }
    }

    if (Array.isArray(db.modules)) {
        for (const m of db.modules) {
            if (!m) continue
            if (Array.isArray(m.assets)) {
                for (const a of m.assets) add(a?.[1])
            }
            add(m.icon)
        }
    }

    if (Array.isArray(db.personas)) {
        for (const p of db.personas) {
            if (!p) continue
            const anyP = p as unknown as Record<string, any>
            add(anyP.icon)
            add(anyP.image)
            if (Array.isArray(p.embeddedModule?.assets)) {
                for (const a of p.embeddedModule.assets) add(a?.[1])
            }
            add(p.embeddedModule?.icon)
        }
    }

    if (Array.isArray(db.characterOrder)) {
        for (const item of db.characterOrder) {
            if (item && typeof item === "object" && "imgFile" in item) {
                add((item as { imgFile?: string }).imgFile)
            }
        }
    }

    if (db.pluginCustomStorage && typeof db.pluginCustomStorage === "object") {
        for (const value of Object.values(db.pluginCustomStorage)) {
            for (const ref of extractAssetRefsFromText(value)) add(ref)
        }
    }

    return { refs, coldLoadFailed }
}

async function buildReferencedInlays(db: Database): Promise<{
    refs: Set<string>
    coldLoadFailed: boolean
}> {
    const refs = new Set<string>()
    let coldLoadFailed = false

    const scanChar = async (cha: character | groupChat) => {
        if (!cha) return
        let targetCha: any = cha
        if (cha.coldstorage) {
            try {
                const coldData = await getColdStorageItem(cha.coldstorage)
                if (coldData?.character) {
                    targetCha = coldData.character
                } else {
                    coldLoadFailed = true
                }
            } catch {
                coldLoadFailed = true
            }
        }

        extractInlayIdsFromText(targetCha.firstMessage, refs)
        extractInlayIdsFromText(targetCha.desc, refs)
        extractInlayIdsFromText(targetCha.creatorNotes, refs)
        if (Array.isArray(targetCha.alternateGreetings)) {
            for (const g of targetCha.alternateGreetings) extractInlayIdsFromText(g, refs)
        }
        if (Array.isArray(targetCha.globalLore)) {
            for (const l of targetCha.globalLore) extractInlayIdsFromText(l?.content, refs)
        }

        const chats = Array.isArray(targetCha.chats) ? targetCha.chats : []
        for (const chat of chats) {
            if (!chat) continue
            extractInlayIdsFromText(chat.note, refs)
            if (Array.isArray(chat.localLore)) {
                for (const l of chat.localLore) extractInlayIdsFromText(l?.content, refs)
            }
            if (chat.hypaV2Data) scanObjectForInlays(chat.hypaV2Data, refs)
            if (chat.hypaV3Data) scanObjectForInlays(chat.hypaV3Data, refs)

            const messages = Array.isArray(chat.message) ? chat.message : []
            const firstMsg = messages[0]
            if (firstMsg?.data?.startsWith(coldStorageHeader)) {
                const coldKey = firstMsg.data.slice(coldStorageHeader.length)
                try {
                    const coldChat = await getColdStorageItem(coldKey)
                    if (coldChat) {
                        scanObjectForInlays(coldChat, refs)
                    } else {
                        coldLoadFailed = true
                    }
                } catch {
                    coldLoadFailed = true
                }
            } else {
                for (const m of messages) {
                    if (!m) continue
                    extractInlayIdsFromText(m.data, refs)
                    if (m.generationInfo) scanObjectForInlays(m.generationInfo, refs)
                }
            }
        }
    }

    if (Array.isArray(db.characters)) {
        for (const cha of db.characters) {
            await scanChar(cha)
        }
    }

    extractInlayIdsFromText(db.personaPrompt, refs)
    if (Array.isArray(db.personas)) {
        for (const p of db.personas) {
            extractInlayIdsFromText(p?.personaPrompt, refs)
        }
    }
    if (Array.isArray(db.modules)) {
        for (const m of db.modules) {
            if (Array.isArray(m?.lorebook)) {
                for (const l of m.lorebook) extractInlayIdsFromText(l?.content, refs)
            }
        }
    }

    return { refs, coldLoadFailed }
}

async function getColdItemSize(key: string): Promise<number> {
    if (forageStorage.isAccount) return 0
    if (isNodeServer) {
        try {
            const val = await forageStorage.getItem("coldstorage/" + key)
            return getValueByteLength(val)
        } catch {
            return 0
        }
    }
    if (isTauri) {
        try {
            const info = await stat("./coldstorage/" + key + ".json", { baseDir: BaseDirectory.AppData })
            return info?.size ?? 0
        } catch {
            return 0
        }
    }
    try {
        const val = await forageStorage.getItem("coldstorage/" + key)
        if (val) return getValueByteLength(val)
    } catch {
        // ignore and try OPFS
    }
    try {
        if (navigator.storage?.getDirectory) {
            const opfs = await navigator.storage.getDirectory()
            const fh = await opfs.getFileHandle("coldstorage_" + key + ".json")
            const f = await fh.getFile()
            return f.size
        }
    } catch {
        // ignore
    }
    return 0
}

export async function scanStorageAndOrphans(): Promise<OrphanScanResult> {
    const db = getDatabase()
    const summary: StorageBreakdown = {
        dbBytes: 0,
        assetsCount: 0,
        assetsBytes: 0,
        inlayCount: 0,
        inlayBytes: 0,
        coldCount: 0,
        coldBytes: 0,
        remotesCount: 0,
        remotesBytes: 0,
        backupsCount: 0,
        backupsBytes: 0,
        otherCount: 0,
        otherBytes: 0,
        totalBytes: 0,
    }

    const orphanAssets: OrphanItem[] = []
    const orphanInlays: OrphanItem[] = []
    const orphanRemotes: OrphanItem[] = []
    const orphanCold: OrphanItem[] = []
    const orphanArchive: OrphanItem[] = []

    const hasValidCharacters = Array.isArray(db?.characters)
    const activeCharIds = new Set<string>(
        hasValidCharacters ? db.characters.map((c) => c?.chaId).filter(Boolean) as string[] : []
    )

    // 1. Collect referenced assets
    const { refs: referencedAssets, coldLoadFailed: assetColdFailed } = hasValidCharacters
        ? await buildComprehensiveReferencedAssets(db)
        : { refs: new Set<string>(), coldLoadFailed: true }

    // 2. Scan primary storage (Tauri FS or forageStorage)
    const allAssetItems: { key: string; bytes: number }[] = []
    const allRemoteItems: { key: string; bytes: number }[] = []
    const allArchiveItems: { key: string; bytes: number }[] = []
    const sqliteSizeMap = new Map<string, number>()

    if (isTauri) {
        try {
            const dbStat = await stat("database/database.bin", { baseDir: BaseDirectory.AppData })
            summary.dbBytes = dbStat?.size ?? 0
        } catch {}

        try {
            const assets = await readDir("assets", { baseDir: BaseDirectory.AppData })
            for (const entry of assets) {
                if (!entry.name) continue
                const key = "assets/" + entry.name
                let size = 0
                try {
                    size = (await stat(key, { baseDir: BaseDirectory.AppData }))?.size ?? 0
                } catch {}
                allAssetItems.push({ key, bytes: size })
                summary.assetsCount++
                summary.assetsBytes += size
            }
        } catch {}

        try {
            const remotes = await readDir("remotes", { baseDir: BaseDirectory.AppData })
            for (const entry of remotes) {
                if (!entry.name) continue
                const key = "remotes/" + entry.name
                let size = 0
                try {
                    size = (await stat(key, { baseDir: BaseDirectory.AppData }))?.size ?? 0
                } catch {}
                allRemoteItems.push({ key, bytes: size })
                summary.remotesCount++
                summary.remotesBytes += size
            }
        } catch {}

        try {
            const dbFiles = await readDir("database", { baseDir: BaseDirectory.AppData })
            for (const entry of dbFiles) {
                if (!entry.name?.startsWith("dbbackup-")) continue
                let size = 0
                try {
                    size = (await stat("database/" + entry.name, { baseDir: BaseDirectory.AppData }))?.size ?? 0
                } catch {}
                summary.backupsCount++
                summary.backupsBytes += size
            }
        } catch {}
    } else if (!forageStorage.isAccount) {
        const sqliteEntries = await forageStorage.listKeysWithSizes()
        if (sqliteEntries) {
            // Instant metadata-only scan via SQLite index (zero asset bytes loaded into RAM)
            for (const { key, size } of sqliteEntries) {
                sqliteSizeMap.set(key, size)
                if (key === "database/database.bin") {
                    summary.dbBytes += size
                } else if (key.startsWith("database/dbbackup-")) {
                    summary.backupsCount++
                    summary.backupsBytes += size
                } else if (key.startsWith("assets/")) {
                    allAssetItems.push({ key, bytes: size })
                    summary.assetsCount++
                    summary.assetsBytes += size
                } else if (key.startsWith("remotes/")) {
                    allRemoteItems.push({ key, bytes: size })
                    summary.remotesCount++
                    summary.remotesBytes += size
                } else if (key.startsWith("archive/") || key.startsWith("archive-meta/")) {
                    allArchiveItems.push({ key, bytes: size })
                    summary.otherCount++
                    summary.otherBytes += size
                } else if (key.startsWith("coldstorage/")) {
                    // handled below via listColdStorageItems
                } else {
                    summary.otherCount++
                    summary.otherBytes += size
                }
            }
        } else {
            const keys = await forageStorage.keys()
            for (const key of keys) {
                let size = 0
                try {
                    const val = await forageStorage.getItem(key)
                    size = getValueByteLength(val)
                } catch {}

                if (key === "database/database.bin") {
                    summary.dbBytes += size
                } else if (key.startsWith("database/dbbackup-")) {
                    summary.backupsCount++
                    summary.backupsBytes += size
                } else if (key.startsWith("assets/")) {
                    allAssetItems.push({ key, bytes: size })
                    summary.assetsCount++
                    summary.assetsBytes += size
                } else if (key.startsWith("remotes/")) {
                    allRemoteItems.push({ key, bytes: size })
                    summary.remotesCount++
                    summary.remotesBytes += size
                } else if (key.startsWith("archive/") || key.startsWith("archive-meta/")) {
                    allArchiveItems.push({ key, bytes: size })
                    summary.otherCount++
                    summary.otherBytes += size
                } else if (key.startsWith("coldstorage/")) {
                    // handled below via listColdStorageItems
                } else {
                    summary.otherCount++
                    summary.otherBytes += size
                }
            }
        }
    }

    // Safety guard matching PocketRisu: refuse to mark assets as orphan if DB decode/walk looks empty/broken
    let assetSafe = hasValidCharacters && !assetColdFailed
    let assetReason: string | undefined
    if (!hasValidCharacters) {
        assetSafe = false
        assetReason = "데이터베이스 캐릭터 목록을 읽을 수 없어 안전을 위해 삭제를 차단했습니다."
    } else if (assetColdFailed) {
        assetSafe = false
        assetReason = "일부 콜드 스토리지 캐릭터를 불러오지 못해 에셋 삭제를 중단했습니다."
    } else if (
        referencedAssets.size === 0 &&
        allAssetItems.length > 0 &&
        (db.characters.length > 0 || (db.modules?.length ?? 0) > 0)
    ) {
        assetSafe = false
        assetReason = "참조 검사 결과가 비어 있어 안전을 위해 고아 미디어 삭제를 차단했습니다."
    }

    if (assetSafe) {
        for (const item of allAssetItems) {
            const bn = getBasename(item.key)
            if (!referencedAssets.has(bn)) {
                orphanAssets.push(item)
            }
        }
    }

    // 3. Scan Inlay Media (PocketRisu InlayImageGallery orphan detection)
    let inlaySafe = hasValidCharacters
    let inlayReason: string | undefined
    try {
        const allInlays = await listInlayAssets()
        const { refs: referencedInlays, coldLoadFailed: inlayColdFailed } = hasValidCharacters
            ? await buildReferencedInlays(db)
            : { refs: new Set<string>(), coldLoadFailed: true }

        if (inlayColdFailed) {
            inlaySafe = false
            inlayReason = "일부 콜드 스토리지 데이터를 불러오지 못해 인레이 정리를 건너뜁니다."
        }

        for (const [id, asset] of allInlays) {
            const size = getInlayByteLength(asset)
            summary.inlayCount++
            summary.inlayBytes += size
            if (inlaySafe && !referencedInlays.has(id)) {
                orphanInlays.push({ key: id, bytes: size })
            }
        }
    } catch (e) {
        console.error("[OrphanCleanup] Inlay scan failed:", e)
        inlaySafe = false
        inlayReason = "인레이 스토리지 검사 중 오류가 발생했습니다."
    }

    // 4. Scan Orphan Data: Remotes
    const dataSafe = hasValidCharacters
    let dataReason: string | undefined
    if (!dataSafe) {
        dataReason = "데이터베이스 캐릭터 목록을 읽을 수 없습니다."
    } else {
        const remoteKeySet = new Set(allRemoteItems.map((it) => it.key))
        const orphanedBaseKeys = new Set<string>()

        for (const item of allRemoteItems) {
            if (item.key.endsWith(".meta")) continue
            const base = getBasename(item.key)
            if (!base.endsWith(".local.bin")) continue
            const chaId = base.slice(0, -".local.bin".length)
            if (!activeCharIds.has(chaId)) {
                orphanRemotes.push(item)
                orphanedBaseKeys.add(item.key)
            }
        }

        for (const item of allRemoteItems) {
            if (!item.key.endsWith(".meta")) continue
            const baseKey = item.key.slice(0, -".meta".length)
            if (!remoteKeySet.has(baseKey) || orphanedBaseKeys.has(baseKey)) {
                orphanRemotes.push(item)
            }
        }
    }

    // 5. Scan Orphan Data: Cold Storage
    if (!forageStorage.isAccount) {
        try {
            const listed = await listColdStorageItems()
            const allColdKeys = listed?.items ?? []
            const usedColdKeys = new Set<string>([
                ...(await listColdDataKeys(db)),
                ...pluginStorage.protectedIds(),
            ])

            for (const key of allColdKeys) {
                const cachedSize = sqliteSizeMap.get("coldstorage/" + key)
                const size = cachedSize !== undefined ? cachedSize : await getColdItemSize(key)
                summary.coldCount++
                summary.coldBytes += size
                if (dataSafe && !usedColdKeys.has(key)) {
                    orphanCold.push({ key, bytes: size })
                }
            }
        } catch (e) {
            console.warn("[OrphanCleanup] Cold storage scan skipped:", e)
        }
    }

    // 6. Scan Orphan Data: Archive rows (if migrated/leftover)
    if (dataSafe) {
        for (const item of allArchiveItems) {
            const bn = getBasename(item.key).replace(/\.meta$/, "")
            if (!activeCharIds.has(bn)) {
                orphanArchive.push(item)
            }
        }
    }

    summary.totalBytes =
        summary.dbBytes +
        summary.assetsBytes +
        summary.inlayBytes +
        summary.coldBytes +
        summary.remotesBytes +
        summary.backupsBytes +
        summary.otherBytes

    const assetsBytes = orphanAssets.reduce((s, it) => s + it.bytes, 0)
    const inlaysBytes = orphanInlays.reduce((s, it) => s + it.bytes, 0)
    const remotesBytes = orphanRemotes.reduce((s, it) => s + it.bytes, 0)
    const coldStorageBytes = orphanCold.reduce((s, it) => s + it.bytes, 0)
    const archiveBytes = orphanArchive.reduce((s, it) => s + it.bytes, 0)

    return {
        scannedAt: Date.now(),
        summary,
        orphanMedia: {
            safe: assetSafe,
            reason: assetReason,
            assets: orphanAssets,
            assetsBytes,
            inlaySafe,
            inlayReason,
            inlays: orphanInlays,
            inlaysBytes,
            totalCount: orphanAssets.length + orphanInlays.length,
            totalBytes: assetsBytes + inlaysBytes,
        },
        orphanData: {
            safe: dataSafe,
            reason: dataReason,
            remotes: orphanRemotes,
            remotesBytes,
            coldStorage: orphanCold,
            coldStorageBytes,
            archive: orphanArchive,
            archiveBytes,
            totalCount: orphanRemotes.length + orphanCold.length + orphanArchive.length,
            totalBytes: remotesBytes + coldStorageBytes + archiveBytes,
        },
    }
}

export async function purgeOrphanMedia(
    scan: OrphanScanResult,
    options: { includeAssets?: boolean; includeInlays?: boolean } = { includeAssets: true, includeInlays: true }
): Promise<PurgeMediaResult> {
    const includeAssets = options.includeAssets ?? true
    const includeInlays = options.includeInlays ?? true
    let deletedAssets = 0
    let deletedInlays = 0
    let freedBytes = 0
    const errors: string[] = []

    if (includeAssets && scan.orphanMedia.safe) {
        for (const item of scan.orphanMedia.assets) {
            try {
                if (isTauri) {
                    await remove(item.key, { baseDir: BaseDirectory.AppData })
                } else {
                    await forageStorage.removeItem(item.key)
                    if (isCapacitor) {
                        await deleteCapacitorCachedAsset(item.key)
                    }
                }
                deletedAssets++
                freedBytes += item.bytes
            } catch (e) {
                errors.push(`${item.key}: ${e}`)
            }
        }
    }

    if (includeInlays && scan.orphanMedia.inlaySafe) {
        for (const item of scan.orphanMedia.inlays) {
            try {
                await removeInlayAsset(item.key)
                deletedInlays++
                freedBytes += item.bytes
            } catch (e) {
                errors.push(`inlay/${item.key}: ${e}`)
            }
        }
    }

    return { deletedAssets, deletedInlays, freedBytes, errors }
}

export async function purgeOrphanData(scan: OrphanScanResult): Promise<PurgeDataResult> {
    let deletedRemotes = 0
    let deletedColdStorage = 0
    let deletedArchive = 0
    let freedBytes = 0
    const errors: string[] = []

    if (!scan.orphanData.safe) {
        return { deletedRemotes, deletedColdStorage, deletedArchive, freedBytes, errors: [scan.orphanData.reason || "Unsafe state"] }
    }

    // 1. Delete orphan remotes
    for (const item of scan.orphanData.remotes) {
        try {
            if (isTauri) {
                await remove(item.key, { baseDir: BaseDirectory.AppData })
            } else {
                await forageStorage.removeItem(item.key)
            }
            deletedRemotes++
            freedBytes += item.bytes
        } catch (e) {
            errors.push(`${item.key}: ${e}`)
        }
    }

    // 2. Delete orphan cold storage items
    if (scan.orphanData.coldStorage.length > 0) {
        try {
            const keys = scan.orphanData.coldStorage.map((it) => it.key)
            await removeColdStorageItems(keys)
            deletedColdStorage = keys.length
            freedBytes += scan.orphanData.coldStorageBytes
        } catch (e) {
            errors.push(`coldstorage: ${e}`)
        }
    }

    // 3. Delete orphan archive items
    for (const item of scan.orphanData.archive) {
        try {
            if (isTauri) {
                await remove(item.key, { baseDir: BaseDirectory.AppData })
            } else {
                await forageStorage.removeItem(item.key)
            }
            deletedArchive++
            freedBytes += item.bytes
        } catch (e) {
            errors.push(`${item.key}: ${e}`)
        }
    }

    return { deletedRemotes, deletedColdStorage, deletedArchive, freedBytes, errors }
}

export async function runAutoOrphanCleanupIfEnabled() {
    try {
        if (localStorage.getItem(AUTO_CLEAN_ORPHANS_KEY) !== "1") return
        if (forageStorage.isAccount) return
        const scan = await scanStorageAndOrphans()
        if (scan.orphanMedia.totalCount > 0) {
            await purgeOrphanMedia(scan)
        }
        if (scan.orphanData.totalCount > 0) {
            await purgeOrphanData(scan)
        }
    } catch (e) {
        console.warn("[OrphanCleanup] Auto cleanup skipped:", e)
    }
}

export function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`
    return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}
