import { BaseDirectory, readDir, remove, stat } from "@tauri-apps/plugin-fs"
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
import { getPluginStorageIndexPointer } from "../process/coldstorageData"
import { getRemoteSaveCleanupAction } from "./remoteSaveCleanup"
import { saveKV } from "./saveKV"
import { sharedTextDecoder, sharedTextEncoder } from "./binaryUtils"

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
        return sharedTextEncoder.encode(JSON.stringify(val)).byteLength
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
    if (!text.toLowerCase().includes("inlay")) return
    INLAY_REF_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = INLAY_REF_RE.exec(text)) !== null) {
        const id = match[1]?.trim()
        if (id) target.add(id)
    }
}

function scanObjectForRefs(
    obj: unknown,
    assetTargets: Set<string> | null,
    inlayTargets: Set<string> | null,
    depth = 0
) {
    if (!obj || depth > 10) return
    if (typeof obj === "string") {
        if (assetTargets && (obj.includes("assets/") || obj.includes("assets\\"))) {
            for (const ref of extractAssetRefsFromText(obj)) {
                const bn = getBasename(ref)
                if (bn) assetTargets.add(bn)
            }
        }
        if (inlayTargets) {
            extractInlayIdsFromText(obj, inlayTargets)
        }
        return
    }
    if (Array.isArray(obj)) {
        for (let i = 0; i < obj.length; i++) {
            scanObjectForRefs(obj[i], assetTargets, inlayTargets, depth + 1)
        }
        return
    }
    if (typeof obj === "object") {
        for (const val of Object.values(obj as Record<string, unknown>)) {
            if (typeof val === "string") {
                scanObjectForRefs(val, assetTargets, inlayTargets, depth + 1)
            } else if (val && typeof val === "object") {
                scanObjectForRefs(val, assetTargets, inlayTargets, depth + 1)
            }
        }
    }
}

async function resolveCharactersOnce(db: Database): Promise<{
    chars: (character | groupChat)[]
    coldLoadFailed: boolean
}> {
    const chars: (character | groupChat)[] = []
    let coldLoadFailed = false
    if (!Array.isArray(db.characters)) {
        return { chars, coldLoadFailed: true }
    }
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
        chars.push(cha)
    }
    return { chars, coldLoadFailed }
}

async function scanPluginStorageForRefs(
    db: Database,
    assetRefs: Set<string>,
    inlayRefs: Set<string>
): Promise<{ ok: boolean }> {
    try {
        await pluginStorage.load()
    } catch {
        // Proceed to verify index directly below; fail closed if pointer is unreadable
    }

    if (db.pluginCustomStorage && typeof db.pluginCustomStorage === "object") {
        scanObjectForRefs(db.pluginCustomStorage, assetRefs, inlayRefs)
    }

    const indexPointer = getPluginStorageIndexPointer(db)
    if (!indexPointer) {
        return { ok: true }
    }

    try {
        const indexData = await getColdStorageItem(indexPointer) as { entries?: { v?: unknown; l?: string }[] } | null
        if (!indexData || typeof indexData !== "object" || !Array.isArray(indexData.entries)) {
            return { ok: false }
        }
        for (const entry of indexData.entries) {
            if (!entry || typeof entry !== "object") continue
            if ("v" in entry && entry.v !== undefined) {
                scanObjectForRefs(entry.v, assetRefs, inlayRefs)
            }
            if (typeof entry.l === "string" && entry.l.length > 0) {
                const largeVal = await getColdStorageItem(entry.l)
                if (largeVal === null || largeVal === undefined) {
                    return { ok: false }
                }
                scanObjectForRefs(largeVal, assetRefs, inlayRefs)
            }
        }
        return { ok: true }
    } catch {
        return { ok: false }
    }
}

async function buildComprehensiveReferencedAssets(
    db: Database,
    resolvedChars: (character | groupChat)[],
    initialColdFailed: boolean
): Promise<{
    refs: Set<string>
    coldLoadFailed: boolean
}> {
    const refs = new Set<string>()
    let coldLoadFailed = initialColdFailed

    const add = (v: unknown) => {
        if (typeof v !== "string" || !v) return
        const bn = getBasename(v)
        if (bn) refs.add(bn)
    }

    // 1. Upstream RisuAI uncleanables (fail-closed if it throws)
    try {
        const base = await getUncleanables(db, "basename")
        for (const bn of base) {
            if (bn) refs.add(bn)
        }
    } catch (e) {
        console.error("[OrphanCleanup] getUncleanables failed:", e)
        coldLoadFailed = true
    }

    // 2. Extended reference walker (themePresets, botPresets, image-gen refs, GPT-SoVITS, personas, modules, folders, saveKV)
    const anyDb = db as unknown as Record<string, any>
    add(anyDb.customBackground)
    add(anyDb.userIcon)
    add(anyDb.NAIImgConfig?.character_image)
    add(anyDb.NAIImgConfig?.image)
    add(anyDb.wavespeedImage?.reference_image)

    if (Array.isArray(db.themePresets)) {
        for (const preset of db.themePresets) {
            add(preset?.customBackground)
        }
    }
    if (Array.isArray(db.botPresets)) {
        for (const preset of db.botPresets) {
            add((preset as any)?.image)
        }
    }

    for (const cha of resolvedChars) {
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
            if (Array.isArray(p.embeddedModule?.assets)) {
                for (const a of p.embeddedModule.assets) add(a?.[1])
            }
            add(p.embeddedModule?.icon)
        }
    }

    if (Array.isArray(db.characterOrder)) {
        for (const item of db.characterOrder) {
            if (item && typeof item === "object") {
                const anyItem = item as Record<string, any>
                add(anyItem.imgFile)
                add(anyItem.img)
            }
        }
    }

    for (const ns of saveKV.namespaces()) {
        const encoded = saveKV.encodeNamespace(ns)
        if (encoded) {
            scanObjectForRefs(encoded, refs, null)
        }
    }

    return { refs, coldLoadFailed }
}

async function buildReferencedInlays(
    db: Database,
    resolvedChars: (character | groupChat)[],
    initialColdFailed: boolean
): Promise<{
    refs: Set<string>
    coldLoadFailed: boolean
}> {
    const refs = new Set<string>()
    let coldLoadFailed = initialColdFailed

    // Scan root-level prompts, lorebooks, personas, modules, global chat variables, and saveKV
    extractInlayIdsFromText(db.personaPrompt, refs)
    extractInlayIdsFromText(db.mainPrompt, refs)
    extractInlayIdsFromText(db.jailbreak, refs)
    extractInlayIdsFromText(db.globalNote, refs)
    extractInlayIdsFromText((db as any).additionalPrompt, refs)
    if (db.globalChatVariables) scanObjectForRefs(db.globalChatVariables, null, refs)
    if ((db as any).loreBook) scanObjectForRefs((db as any).loreBook, null, refs)
    if (Array.isArray(db.personas)) {
        for (const p of db.personas) {
            if (!p) continue
            extractInlayIdsFromText(p.personaPrompt, refs)
            extractInlayIdsFromText((p as any).note, refs)
            if (p.embeddedModule) scanObjectForRefs(p.embeddedModule, null, refs)
        }
    }
    if (Array.isArray(db.modules)) {
        for (const m of db.modules) {
            if (!m) continue
            if (m.lorebook) scanObjectForRefs(m.lorebook, null, refs)
            if (m.regex) scanObjectForRefs(m.regex, null, refs)
            extractInlayIdsFromText(m.backgroundEmbedding, refs)
        }
    }
    for (const ns of saveKV.namespaces()) {
        const encoded = saveKV.encodeNamespace(ns)
        if (encoded) extractInlayIdsFromText(encoded, refs)
    }

    for (const cha of resolvedChars) {
        const targetCha: any = cha
        extractInlayIdsFromText(targetCha.firstMessage, refs)
        extractInlayIdsFromText(targetCha.desc, refs)
        extractInlayIdsFromText(targetCha.creatorNotes, refs)
        extractInlayIdsFromText(targetCha.notes, refs)
        extractInlayIdsFromText(targetCha.systemPrompt, refs)
        extractInlayIdsFromText(targetCha.postHistoryInstructions, refs)
        extractInlayIdsFromText(targetCha.personality, refs)
        extractInlayIdsFromText(targetCha.scenario, refs)
        extractInlayIdsFromText(targetCha.exampleMessage, refs)
        extractInlayIdsFromText(targetCha.backgroundHTML, refs)
        extractInlayIdsFromText(targetCha.replaceGlobalNote, refs)
        extractInlayIdsFromText(targetCha.additionalText, refs)
        extractInlayIdsFromText(targetCha.depth_prompt?.prompt, refs)
        if (targetCha.scriptstate) scanObjectForRefs(targetCha.scriptstate, null, refs)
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
            extractInlayIdsFromText(chat.supaMemoryData, refs)
            extractInlayIdsFromText(chat.lastMemory, refs)
            if (chat.scriptstate) scanObjectForRefs(chat.scriptstate, null, refs)
            if (Array.isArray(chat.localLore)) {
                for (const l of chat.localLore) extractInlayIdsFromText(l?.content, refs)
            }
            if (chat.hypaV2Data) scanObjectForRefs(chat.hypaV2Data, null, refs)
            if (chat.hypaV3Data) scanObjectForRefs(chat.hypaV3Data, null, refs)

            const messages = Array.isArray(chat.message) ? chat.message : []
            const firstMsg = messages[0]
            if (firstMsg?.data?.startsWith(coldStorageHeader)) {
                const coldKey = firstMsg.data.slice(coldStorageHeader.length)
                try {
                    const coldChat = await getColdStorageItem(coldKey)
                    if (coldChat) {
                        scanObjectForRefs(coldChat, null, refs)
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
                    if (m.generationInfo) scanObjectForRefs(m.generationInfo, null, refs)
                    if (m.promptInfo) scanObjectForRefs(m.promptInfo, null, refs)
                }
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

    // 1. Resolve cold characters ONCE and collect referenced assets, inlays, and pluginStorage refs
    const { chars: resolvedChars, coldLoadFailed: charColdFailed } = hasValidCharacters
        ? await resolveCharactersOnce(db)
        : { chars: [] as (character | groupChat)[], coldLoadFailed: true }

    const { refs: referencedAssets, coldLoadFailed: assetColdFailed } = hasValidCharacters
        ? await buildComprehensiveReferencedAssets(db, resolvedChars, charColdFailed)
        : { refs: new Set<string>(), coldLoadFailed: true }

    const { refs: referencedInlays, coldLoadFailed: inlayColdFailed } = hasValidCharacters
        ? await buildReferencedInlays(db, resolvedChars, charColdFailed)
        : { refs: new Set<string>(), coldLoadFailed: true }

    const pluginScan = hasValidCharacters
        ? await scanPluginStorageForRefs(db, referencedAssets, referencedInlays)
        : { ok: false }

    // 2. Scan primary storage (Tauri FS or forageStorage)
    const allAssetItems: { key: string; bytes: number }[] = []
    const allRemoteItems: { key: string; bytes: number }[] = []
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
                if (key === "database/database.bin") {
                    try { summary.dbBytes += getValueByteLength(await forageStorage.getItem(key)) } catch {}
                } else if (key.startsWith("database/dbbackup-")) {
                    summary.backupsCount++
                } else if (key.startsWith("assets/")) {
                    allAssetItems.push({ key, bytes: 0 })
                    summary.assetsCount++
                } else if (key.startsWith("remotes/")) {
                    allRemoteItems.push({ key, bytes: 0 })
                    summary.remotesCount++
                } else if (key.startsWith("coldstorage/")) {
                    // handled below via listColdStorageItems
                } else {
                    summary.otherCount++
                }
            }
        }
    }

    // Fail-closed safety guard: never delete assets/inlays/cold data if DB, cold storage, or pluginStorage index failed to load
    let assetSafe = hasValidCharacters && !assetColdFailed && pluginScan.ok
    let assetReason: string | undefined
    if (!hasValidCharacters) {
        assetSafe = false
        assetReason = "데이터베이스 캐릭터 목록을 읽을 수 없어 안전을 위해 삭제를 차단했습니다."
    } else if (assetColdFailed) {
        assetSafe = false
        assetReason = "일부 콜드 스토리지 캐릭터를 불러오지 못해 에셋 삭제를 중단했습니다."
    } else if (!pluginScan.ok) {
        assetSafe = false
        assetReason = "플러그인 스토리지 인덱스를 검증할 수 없어 안전을 위해 에셋 삭제를 차단했습니다."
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

    // 3. Scan Inlay Media
    let inlaySafe = hasValidCharacters && !inlayColdFailed && pluginScan.ok
    let inlayReason: string | undefined
    if (!inlaySafe) {
        inlayReason = !pluginScan.ok
            ? "플러그인 스토리지 인덱스를 검증할 수 없어 인레이 정리를 건너뜁니다."
            : "일부 콜드 스토리지 데이터를 불러오지 못해 인레이 정리를 건너뜁니다."
    }
    try {
        const allInlays = await listInlayAssets()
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

    // 4. Scan Orphan Data: Remotes (strictly honors upstream 7-day .meta grace period)
    const dataSafe = hasValidCharacters && !assetColdFailed && !inlayColdFailed && pluginScan.ok
    let dataReason: string | undefined
    if (!dataSafe) {
        dataReason = !pluginScan.ok
            ? "플러그인 스토리지 인덱스를 검증할 수 없어 데이터 정리를 차단했습니다."
            : "콜드 스토리지 또는 캐릭터 목록 검증에 실패해 데이터 정리를 차단했습니다."
    } else {
        const remoteKeySet = new Set(allRemoteItems.map((it) => it.key))
        const orphanedBaseKeys = new Set<string>()
        const now = Date.now()

        for (const item of allRemoteItems) {
            if (item.key.endsWith(".meta")) continue
            const base = getBasename(item.key)
            const metaKey = item.key + ".meta"
            const hasMeta = remoteKeySet.has(metaKey)
            let metaLastUsed: unknown = undefined
            if (hasMeta && !isTauri) {
                try {
                    const rawMeta = await forageStorage.getItem(metaKey) as unknown as Uint8Array | null
                    if (rawMeta) {
                        const parsed = JSON.parse(sharedTextDecoder.decode(rawMeta))
                        metaLastUsed = parsed?.lastUsed
                    }
                } catch {}
            }
            const action = getRemoteSaveCleanupAction({
                fileName: base,
                activeCharacterIds: activeCharIds,
                hasMeta,
                metaLastUsed,
                now,
            })
            if (action === "create-meta" && !isTauri && !forageStorage.isAccount) {
                try {
                    await forageStorage.setItem(metaKey, sharedTextEncoder.encode(JSON.stringify({ lastUsed: now })))
                } catch {}
            } else if (action === "delete") {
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

    if (includeAssets && scan.orphanMedia.safe && scan.orphanMedia.assets.length > 0) {
        // Re-verify live references right before deleting to prevent TOCTOU deletion of newly imported assets
        const db = getDatabase()
        const { chars, coldLoadFailed } = await resolveCharactersOnce(db)
        const liveAssets = await buildComprehensiveReferencedAssets(db, chars, coldLoadFailed)
        const liveInlays = new Set<string>()
        const livePlugin = await scanPluginStorageForRefs(db, liveAssets.refs, liveInlays)
        if (liveAssets.coldLoadFailed || !livePlugin.ok) {
            errors.push("삭제 직전 재검증 실패로 고아 에셋 삭제를 중단했습니다.")
        } else {
            for (const item of scan.orphanMedia.assets) {
                if (liveAssets.refs.has(getBasename(item.key))) {
                    continue
                }
                try {
                    if (isTauri) {
                        await remove(item.key, { baseDir: BaseDirectory.AppData })
                    } else {
                        await forageStorage.removeItem(item.key)
                        if (isCapacitor && !forageStorage.isCapacitorSqlite) {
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
