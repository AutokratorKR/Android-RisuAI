import {
    writeFile,
    BaseDirectory,
    readFile,
    exists,
    mkdir,
    readDir,
    remove
} from "@tauri-apps/plugin-fs"
import { changeFullscreen, checkNullish, sleep } from "./util"
import { convertFileSrc, invoke } from "@tauri-apps/api/core"
import { v4 as uuidv4, v4 } from 'uuid';
import { appDataDir, join } from "@tauri-apps/api/path";
import { get } from "svelte/store";
import { open } from '@tauri-apps/plugin-shell'
import streamSaver from 'streamsaver';
import { setDatabase, type Database, defaultSdDataFunc, getDatabase, appVer, getCurrentCharacter, type character, type groupChat, appSubVer } from "./storage/database.svelte";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { checkRisuUpdate } from "./update";
import { MobileGUI, botMakerMode, selectedCharID, loadedStore, DBState, LoadingStatusState, selIdState, ReloadGUIPointer, bodyIntercepterStore } from "./stores.svelte";
import { loadPlugins } from "./plugins/plugins.svelte";
import { alertConfirm, alertError, alertMd, alertNormal, alertNormalWait, alertSelect, alertTOS, waitAlert } from "./alert";
import { checkDriverInit, syncDrive } from "./drive/drive";
import { hasher } from "./parser/parser.svelte";
import { characterURLImport, hubURL } from "./characterCards";
import { defaultJailbreak, defaultMainPrompt, oldJailbreak, oldMainPrompt } from "./storage/defaultPrompts";
import { loadRisuAccountData } from "./drive/accounter";
import { decodeRisuSave, RisuSaveEncoder, type toSaveType } from "./storage/risuSave";
import { saveKV } from "./storage/saveKV";
import { registerSaveChangeTracking, trackDeep } from "./storage/saveChangeTracking.svelte";
import { AutoStorage } from "./storage/autoStorage";
import { updateAnimationSpeed } from "./gui/animation";
import { updateColorScheme, updateTextThemeAndCSS } from "./gui/colorscheme";
import { autoServerBackup, saveDbKei } from "./kei/backup";
import { save } from "@tauri-apps/plugin-dialog";
import { listen } from '@tauri-apps/api/event'
import { language } from "src/lang";
import { startObserveDom } from "./observer.svelte";
import { updateGuisize } from "./gui/guisize";
import { updateLorebooks } from "./characters";
import { initMobileGesture } from "./hotkey";
import { fetch as TauriHTTPFetch } from '@tauri-apps/plugin-http';
import { moduleUpdate } from "./process/modules";
import type { AccountStorage } from "./storage/accountStorage";
import { getColdStorageItem, makeColdData } from "./process/coldstorage.svelte";
import { attachFetchLogToResponse, pipeFetchLogEntry } from "./fetchLogPipe";
import { isTauri, isCapacitor, isNodeServer } from "./platform";
import { CapacitorDownloadWriter, base64ToUint8, capacitorSaveFileToDownloads, ensureCapacitorAssetUrl, getRisuNativePlugin, mirrorCapacitorAsset, uint8ToBase64, utf8ToHex } from "./capacitorBridge";
import { isLocalNetworkUrl } from "./network/localNetwork";
import { decodeProxyJobWsChunk, formatProxyStreamErrorMessage, parseProxyJobWsEvent } from "./network/proxyJobWs";
import { getNodeServerProxyAuth } from "./storage/nodeStorage";
import { OpfsStorage } from "./storage/opfsStorage";

export const forageStorage = new AutoStorage()

const appWindow = isTauri ? getCurrentWebviewWindow() : null

interface fetchLog {
    body: string
    header: string
    response: string
    success: boolean,
    date: string
    url: string
    responseType?: string
    chatId?: string
    status?: number
}

let fetchLog: fetchLog[] = []

export async function downloadFile(name: string, dat: Uint8Array | ArrayBuffer | string) {
    if (typeof (dat) === 'string') {
        dat = Buffer.from(dat, 'utf-8')
    }
    const data = new Uint8Array(dat)
    const downloadURL = (data: string, fileName: string) => {
        const a = document.createElement('a')
        a.href = data
        a.download = fileName
        document.body.appendChild(a)
        a.style.display = 'none'
        a.click()
        a.remove()
    }

    if (isTauri) {
        await writeFile(name, data, { baseDir: BaseDirectory.Download })
    }
    else if (isCapacitor) {
        try {
            const savedPath = await capacitorSaveFileToDownloads(name, data)
            if (savedPath) {
                return
            }
        } catch (err) {
            console.error('[Capacitor] saveToDownloads failed, falling back to blob:', err)
        }
        const blob = new Blob([data], { type: 'application/octet-stream' })
        const url = URL.createObjectURL(blob)
        downloadURL(url, name)
        setTimeout(() => URL.revokeObjectURL(url), 10000)
    }
    else {
        const blob = new Blob([data], { type: 'application/octet-stream' })
        const url = URL.createObjectURL(blob)

        downloadURL(url, name)

        setTimeout(() => {
            URL.revokeObjectURL(url)
        }, 10000)


    }
}

let fileCache: {
    origin: (string | null)[], res: (Uint8Array | 'loading' | 'done' | 'failed')[]
} = {
    origin: [],
    res: []
}

/**
 * Lets getFileSrc try a file again after it was saved, if an earlier attempt failed.
 * Re-importing a card writes the same hash path, which would otherwise stay blank until reload.
 */
function forgetFailedFile(loc: string) {
    const ind = fileCache.origin.indexOf(loc)
    if (ind !== -1 && fileCache.res[ind] === 'failed') {
        // Unlink the slot instead of removing it, so the indexes of other entries stay the same
        fileCache.origin[ind] = null
    }
}

let pathCache: { [key: string]: string } = {}
let checkedPaths: string[] = []

export function trimGlobalApiCaches() {
    if (!usingSw && fileCache.origin.length > 0) {
        fileCache.origin = []
        fileCache.res = []
    }
    if (isCapacitor && fetchLog.length > 10) {
        fetchLog.length = 10
    }
}

/**
 * Gets the source URL of a file.
 * 
 * @param {string} loc - The location of the file.
 * @returns {Promise<string>} - A promise that resolves to the source URL of the file.
 */
export async function getFileSrc(loc: string) {
    if (isTauri) {
        if (loc.startsWith('assets')) {
            if (appDataDirPath === '') {
                appDataDirPath = await appDataDir();
            }
            const cached = pathCache[loc]
            if (cached) {
                return convertFileSrc(cached)
            }
            else {
                const joined = await join(appDataDirPath, loc)
                pathCache[loc] = joined
                return convertFileSrc(joined)
            }
        }
        return convertFileSrc(loc)
    }
    if (forageStorage.isAccount && loc.startsWith('assets')) {
        return hubURL + `/rs/` + loc
    }
    if (isCapacitor && loc.startsWith('assets')) {
        if (forageStorage.isCapacitorSqlite) {
            return `/api/asset/${utf8ToHex(loc)}`
        }
        const cachedUrl = await ensureCapacitorAssetUrl(
            loc,
            async () => (await forageStorage.getItem(loc)) as unknown as Uint8Array | ArrayBuffer | null
        )
        if (cachedUrl !== null) {
            return cachedUrl
        }
    }
    try {
        if (usingSw) {
            const encoded = Buffer.from(loc, 'utf-8').toString('hex')
            let ind = fileCache.origin.indexOf(loc)
            if (ind !== -1) {
                while (fileCache.res[ind] === 'loading') {
                    await sleep(10)
                }
                // a failed file stays failed until the page is reloaded
                return fileCache.res[ind] === 'done' ? "/sw/img/" + encoded : ''
            }
            ind = fileCache.origin.length
            fileCache.origin.push(loc)
            fileCache.res.push('loading')
            try {
                const hasCache: boolean = (await (await fetch("/sw/check/" + encoded)).json()).able
                if (!hasCache) {
                    const f: Uint8Array = await forageStorage.getItem(loc) as unknown as Uint8Array
                    if (!f || f.byteLength === 0) {
                        throw new Error(`File not found: ${loc}`)
                    }
                    const registered = await fetch("/sw/register/" + encoded, {
                        method: "POST",
                        body: f as any
                    })
                    if (!registered.ok) {
                        throw new Error(`Failed to register file: ${loc}`)
                    }
                    await sleep(10)
                }
                fileCache.res[ind] = 'done'
                return "/sw/img/" + encoded
            } catch (error) {
                fileCache.res[ind] = 'failed'
                throw error
            }
        }
        else {
            let ind = fileCache.origin.indexOf(loc)
            const detectMime = (bytes: Uint8Array, p: string): string => {
                if (bytes.length >= 12) {
                    // PNG: 89 50 4E 47
                    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) return 'image/png'
                    // JPEG: FF D8 FF
                    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return 'image/jpeg'
                    // GIF: 47 49 46 38
                    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif'
                    // WEBP: RIFF....WEBP
                    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
                        bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
                    // AVIF: ....ftypavif / ftypavis
                    if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70 &&
                        bytes[8] === 0x61 && bytes[9] === 0x76 && bytes[10] === 0x69) return 'image/avif'
                }
                const ext = p.split('.').pop()?.toLowerCase() ?? ''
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
                    case 'mp4': return 'video/mp4'
                    case 'webm': return 'video/webm'
                    default: return 'image/png'
                }
            }
            if (ind !== -1) {
                while (fileCache.res[ind] === 'loading') {
                    await sleep(10)
                }
                const f = fileCache.res[ind]
                if (typeof f === 'string') {
                    return (f === 'done' || f === 'failed') ? '' : f
                }
                return f ? `data:image/png;base64,${uint8ToBase64(f)}` : ''
            }
            ind = fileCache.origin.length
            fileCache.origin.push(loc)
            fileCache.res.push('loading')
            try {
                const raw = await forageStorage.getItem(loc) as unknown as Uint8Array | ArrayBuffer | null
                if (!raw) {
                    fileCache.res[ind] = 'failed'
                    return ''
                }
                const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
                if (bytes.byteLength === 0) {
                    fileCache.res[ind] = 'failed'
                    return ''
                }
                const mime = detectMime(bytes, loc)
                const dataUri = `data:${mime};base64,${uint8ToBase64(bytes)}`
                fileCache.res[ind] = dataUri as unknown as Uint8Array
                return dataUri
            } catch (error) {
                fileCache.res[ind] = 'failed'
                throw error
            }
        }
    } catch (error) {
        console.error(error)
        return ''
    }
}

let appDataDirPath = ''

/**
 * Reads an image file and returns its data.
 * 
 * @param {string} data - The path to the image file.
 * @returns {Promise<Uint8Array>} - A promise that resolves to the data of the image file.
 */
export async function readImage(data: string) {
    if (isTauri) {
        if (data.startsWith('assets')) {
            if (appDataDirPath === '') {
                appDataDirPath = await appDataDir();
            }
            return await readFile(await join(appDataDirPath, data))
        }
        return await readFile(data)
    }
    else {
        return (await forageStorage.getItem(data) as unknown as Uint8Array)
    }
}

/**
 * Saves an asset file with the given data, custom ID, and file name.
 * 
 * @param {Uint8Array} data - The data of the asset file.
 * @param {string} [customId=''] - The custom ID for the asset file.
 * @param {string} [fileName=''] - The name of the asset file.
 * @returns {Promise<string>} - A promise that resolves to the path of the saved asset file.
 */
export async function saveAsset(data: Uint8Array, customId: string = '', fileName: string = '') {
    let id = ''
    if (customId !== '') {
        id = customId
    }
    else {
        try {
            id = await hasher(data)
        } catch (error) {
            id = uuidv4()
        }
    }
    let fileExtension: string = 'png'
    if (fileName && fileName.split('.').length > 0) {
        fileExtension = fileName.split('.').pop()
    }
    if (isTauri) {
        await writeFile(`assets/${id}.${fileExtension}`, data, {
            baseDir: BaseDirectory.AppData
        });
        return `assets/${id}.${fileExtension}`
    }
    else {
        let form = `assets/${id}.${fileExtension}`
        const replacer = await forageStorage.setItem(form, data)
        if (isCapacitor && !replacer && !forageStorage.isCapacitorSqlite) {
            void mirrorCapacitorAsset(form, data)
        }
        forgetFailedFile(form)
        if (replacer) {
            return replacer
        }
        return form
    }
}

/**
 * Saves multiple assets in one batched storage transaction on Android native SQLite,
 * preserving identical `assets/<hash>.<ext>` naming compatibility with `saveAsset`.
 */
export async function saveAssetsBatch(
    entries: { data: Uint8Array; customId?: string; fileName?: string }[]
): Promise<string[]> {
    if (!entries || entries.length === 0) {
        return []
    }
    if (isTauri || forageStorage.isAccount || !forageStorage.isCapacitorSqlite) {
        const paths: string[] = []
        for (const entry of entries) {
            paths.push(await saveAsset(entry.data, entry.customId ?? '', entry.fileName ?? ''))
        }
        return paths
    }
    const batchItems: { key: string; value: Uint8Array }[] = new Array(entries.length)
    const paths: string[] = new Array(entries.length)
    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]
        let id = ''
        if (entry.customId && entry.customId !== '') {
            id = entry.customId
        }
        else {
            try {
                id = await hasher(entry.data)
            } catch (error) {
                id = uuidv4()
            }
        }
        let fileExtension: string = 'png'
        if (entry.fileName && entry.fileName.split('.').length > 0) {
            fileExtension = entry.fileName.split('.').pop()
        }
        const form = `assets/${id}.${fileExtension}`
        paths[i] = form
        batchItems[i] = { key: form, value: entry.data }
    }
    await forageStorage.setItemsBatch(batchItems)
    for (let i = 0; i < paths.length; i++) {
        forgetFailedFile(paths[i])
    }
    return paths
}

/**
 * Loads an asset file with the given ID.
 * 
 * @param {string} id - The ID of the asset file to load.
 * @returns {Promise<Uint8Array>} - A promise that resolves to the data of the loaded asset file.
 */
export async function loadAsset(id: string) {
    if (id && (typeof id !== 'string' || !id.startsWith('assets/') || id.split(/[\\/]/).includes('..'))) {
        throw new Error('Invalid asset id')
    }
    if (isTauri) {
        return await readFile(id, { baseDir: BaseDirectory.AppData })
    }
    else {
        return await forageStorage.getItem(id) as unknown as Uint8Array
    }
}

let lastSave = ''
export let saving = $state({
    state: false
})

/**
 * Saves the current state of the database.
 * 
 * @returns {Promise<void>} - A promise that resolves when the database has been saved.
 */
export let requiresFullEncoderReload = $state({
    state: false
})

const debounceTime = isCapacitor ? 800 : 500;
// a plugin that keeps patching characters would otherwise push the save back forever
const pendingCharacterSavesMaxWait = 2000 // milliseconds

const pendingCharacterSaves = new Set<string>()
// a burst of patches is saved once, after the same quiet period as other changes
let pendingCharacterSavesSince: number | null = null
let pendingCharacterSavesDueAt = 0

let notifyDbChangedHook: ((chaId?: string, opts?: { immediate?: boolean; fullReload?: boolean; modules?: boolean }) => void) | null = null
let wakeSaveLoopHook: (() => void) | null = null

export function markDbChanged(chaId?: string, opts?: { immediate?: boolean; fullReload?: boolean; modules?: boolean }) {
    if (opts?.fullReload) {
        requiresFullEncoderReload.state = true
    }
    if (notifyDbChangedHook) {
        notifyDbChangedHook(chaId, opts)
    }
}

export function markModulesDirty(immediate: boolean = false) {
    markDbChanged(undefined, { modules: true, immediate })
}

export function markCharactersForSave(chaIds: Iterable<string>) {
    let marked = false
    for (const chaId of chaIds) {
        pendingCharacterSaves.add(chaId)
        marked = true
    }
    if (!marked) {
        return
    }
    const now = performance.now()
    pendingCharacterSavesSince ??= now
    // once the batch is due, later marks do not push it back
    if (now < pendingCharacterSavesDueAt || pendingCharacterSavesDueAt === 0) {
        pendingCharacterSavesDueAt = Math.min(now + debounceTime, pendingCharacterSavesSince + pendingCharacterSavesMaxWait)
    }
    wakeSaveLoopHook?.()
}

function pendingCharacterSavesDue() {
    return pendingCharacterSaves.size > 0 && performance.now() >= pendingCharacterSavesDueAt
}

/**
 * Dual independent 32-bit hashes (FNV-1a + DJB2-XOR mix) computed in a single pass
 * for effective 64-bit change detection with negligible collision probability.
 */
function hashBytes64(data: Uint8Array): [number, number] {
    let h1 = 0x811c9dc5
    let h2 = 5381
    const len = data.length
    for (let i = 0; i < len; i++) {
        const b = data[i]
        h1 ^= b
        h1 = Math.imul(h1, 0x01000193)
        h2 = ((h2 << 5) + h2) ^ b
    }
    return [h1 >>> 0, h2 >>> 0]
}

function hashChunks64(chunks: Uint8Array[]): { totalLen: number; hash1: number; hash2: number } {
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

/**
 * Tracks all module metadata/lorebook/regex/trigger changes deeply without cloning,
 * while tracking module.assets by array reference + length only so tens of thousands
 * of inactive module asset tuples don't allocate ~150k+ Svelte reactive Proxy/Signals on startup.
 */
function trackModulesShallowAssets(modules: any) {
    if (!Array.isArray(modules)) {
        trackDeep(modules)
        return
    }
    const len = modules.length
    for (let i = 0; i < len; i++) {
        const mod = modules[i]
        if (!mod || typeof mod !== 'object') continue
        for (const key in mod) {
            if (!Object.prototype.hasOwnProperty.call(mod, key)) continue
            if (key === 'assets') {
                const assets = mod.assets
                if (Array.isArray(assets)) {
                    void assets.length
                }
            } else {
                trackDeep(mod[key])
            }
        }
    }
}

export async function saveDb() {
    let changed = false
    let wakeResolver: (() => void) | null = null

    function wakeSaveLoop() {
        if (wakeResolver) {
            const resolve = wakeResolver
            wakeResolver = null
            resolve()
        }
    }
    wakeSaveLoopHook = wakeSaveLoop
    saveKV.setOnDirtyListener(wakeSaveLoop)

    function waitForSaveSignal(timeoutMs: number): Promise<void> {
        return new Promise((resolve) => {
            let done = false
            const finish = () => {
                if (done) return
                done = true
                if (wakeResolver === finish) {
                    wakeResolver = null
                }
                clearTimeout(timer)
                resolve()
            }
            const timer = setTimeout(finish, timeoutMs)
            wakeResolver = finish
        })
    }

    syncDrive()
    let gotChannel = false
    const sessionID = v4()
    let channel: BroadcastChannel
    if (window.BroadcastChannel) {
        channel = new BroadcastChannel('risu-db')
    }
    if (channel) {
        channel.onmessage = (ev) => {
            if (ev.data === sessionID) {
                return
            }
            if (!gotChannel) {
                gotChannel = true
                alertNormalWait(language.activeTabChange).then(() => {
                    location.reload()
                })
            }
        }
    }

    const changeTracker: toSaveType = {
        character: [],
        chat: [],
        allChats: [],
        botPreset: false,
        modules: false,
        loadouts: false,
        plugins: false,
        pluginCustomStorage: false
    }

    //experimental: save each chat as its own block. Never with account storage.
    const wantsSplitChats = () => {
        try {
            return !!getDatabase()?.splitChatSaving && !forageStorage.isAccount
        } catch (error) {
            return false
        }
    }

    /** puts the dirty state of a save attempt that did not complete back into the tracker */
    const restoreDirty = (pending: toSaveType) => {
        for (const chaId of pending.character) {
            if (!changeTracker.character.includes(chaId)) {
                changeTracker.character.push(chaId)
            }
        }
        for (const [chaId, chatId] of pending.chat) {
            if (!changeTracker.chat.some((v) => v[0] === chaId && v[1] === chatId)) {
                changeTracker.chat.push([chaId, chatId])
            }
        }
        for (const chaId of pending.allChats ?? []) {
            if (!changeTracker.allChats.includes(chaId)) {
                changeTracker.allChats.push(chaId)
            }
        }
        changeTracker.botPreset ||= pending.botPreset
        changeTracker.modules ||= pending.modules
        changeTracker.loadouts ||= pending.loadouts
        changeTracker.plugins ||= pending.plugins
        changeTracker.pluginCustomStorage ||= pending.pluginCustomStorage
    }

    // On Android native SQLite WAL storage, skip redundant per-block IndexedDB cache writes
    // and gzip-compress static blocks (plugins/modules/preset/cold chars) to cut RAM & disk size by ~65%.
    let encoder = new RisuSaveEncoder({
        cache: !isCapacitor,
        splitChats: wantsSplitChats(),
        compressStaticBlocks: isCapacitor && !forageStorage.isAccount
    })
    await encoder.init(getDatabase(), {
        compression: forageStorage.isAccount,
        kv: saveKV
    })

    $effect.root(() => {

        let selIdState = $state(0)

        let saveTimeout: ReturnType<typeof setTimeout> | null = null;

        selectedCharID.subscribe((v) => {
            selIdState = v
        })

        function triggerSaveNow() {
            if (saveTimeout) {
                clearTimeout(saveTimeout);
                saveTimeout = null;
            }
            changed = true;
            wakeSaveLoop();
        }

        function saveTimeoutExecute() {
            if (saveTimeout) {
                clearTimeout(saveTimeout);
            }
            saveTimeout = setTimeout(() => {
                saveTimeout = null;
                changed = true;
                wakeSaveLoop();
            }, debounceTime);
        }

        function flushPendingSaveNow() {
            if (saveTimeout || changed || saveKV.hasDirty()) {
                triggerSaveNow();
            }
        }

        notifyDbChangedHook = (chaId?: string, opts?: { immediate?: boolean; fullReload?: boolean; modules?: boolean }) => {
            if (chaId && !changeTracker.character.includes(chaId)) {
                changeTracker.character.unshift(chaId)
            }
            if (opts?.modules) {
                changeTracker.modules = true
            }
            if (opts?.immediate) {
                triggerSaveNow()
            } else {
                saveTimeoutExecute()
            }
        }

        if (isCapacitor && typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'hidden') {
                    flushPendingSaveNow()
                }
            })
            window.addEventListener('pagehide', () => {
                flushPendingSaveNow()
            })
            window.addEventListener('beforeunload', () => {
                flushPendingSaveNow()
            })
        }

        $effect(() => {
            DBState.db.botPresetsId
            DBState.db.botPresets.length
            changeTracker.botPreset = true
            saveTimeoutExecute()
        })
        $effect(() => {
            trackModulesShallowAssets(DBState.db.modules)
            changeTracker.modules = true
            saveTimeoutExecute()
        })
        $effect(() => {
            trackDeep(DBState.db.loadouts)
            changeTracker.loadouts = true
            saveTimeoutExecute()
        })
        $effect(() => {
            trackDeep(DBState.db.plugins)
            changeTracker.plugins = true
            saveTimeoutExecute()
        })
        $effect(() => {
            trackDeep(DBState.db.pluginCustomStorage)
            changeTracker.pluginCustomStorage = true
            saveTimeoutExecute()
        })
        registerSaveChangeTracking({
            tracker: changeTracker,
            getDb: () => DBState.db,
            getSelectedIndex: () => selIdState,
            onChange: saveTimeoutExecute
        })
    })

    let savetrys = 0
    let pausedForSionywLogin = false
    let lastSavedLen = -1
    let lastSavedHash1 = 0
    let lastSavedHash2 = 0
    let lastBackupAt = 0
    const CAPACITOR_BACKUP_INTERVAL_MS = 60_000
    await waitForSaveSignal(1000)
    while (true) {
        if (pausedForSionywLogin) {
            if (!changed) {
                await sleep(500)
                continue
            }
            pausedForSionywLogin = false
        }
        //SaveKV is not reactive: it reports its own changes
        if (!changed && !saveKV.hasDirty() && !pendingCharacterSavesDue()) {
            const idleWaitMs = pendingCharacterSaves.size > 0
                ? Math.max(10, Math.min(500, pendingCharacterSavesDueAt - performance.now()))
                : (isCapacitor ? 5000 : 500)
            await waitForSaveSignal(idleWaitMs)
            continue
        }

        saving.state = true
        const hadChange = changed
        changed = false
        let kvDirty: string[] = []
        let toSave: toSaveType | null = null
        let characterDirty: string[] = []
        try {

            if (encoder.splitChats !== wantsSplitChats()) {
                //the split chat setting was toggled: rebuild every block in the new format
                requiresFullEncoderReload.state = true
            }
            if (requiresFullEncoderReload.state) {
                encoder = new RisuSaveEncoder({
                    cache: !isCapacitor,
                    splitChats: wantsSplitChats(),
                    compressStaticBlocks: isCapacitor && !forageStorage.isAccount
                })
                await encoder.init(getDatabase(), {
                    compression: forageStorage.isAccount,
                    skipRemoteSavingOnCharacters: false,
                    kv: saveKV
                })
                requiresFullEncoderReload.state = false
                lastSavedLen = -1
            }

            toSave = safeStructuredClone(changeTracker)
            // the current character and the current chat stay dirty, so they are always re-encoded
            changeTracker.character = changeTracker.character.length === 0 ? [] : [changeTracker.character[0]]
            changeTracker.chat = changeTracker.chat.length === 0 ? [] : [changeTracker.chat[0]]
            changeTracker.allChats = []
            changeTracker.botPreset = false
            changeTracker.modules = false
            changeTracker.loadouts = false
            changeTracker.plugins = false
            changeTracker.pluginCustomStorage = false
            if (gotChannel) {
                //Data is saved in other tab
                restoreDirty(toSave)
                toSave = null
                await sleep(1000)
                continue
            }
            if (channel) {
                channel.postMessage(sessionID)
            }
            let db = getDatabase()
            if (!db.characters) {
                restoreDirty(toSave)
                toSave = null
                await sleep(1000)
                continue
            }

            kvDirty = saveKV.takeDirty()
            toSave.kv = kvDirty
            characterDirty = [...pendingCharacterSaves]
            pendingCharacterSaves.clear()
            pendingCharacterSavesSince = null
            pendingCharacterSavesDueAt = 0
            toSave.allChats ??= []
            for (const chaId of characterDirty) {
                if (!toSave.character.includes(chaId)) {
                    toSave.character.push(chaId)
                }
                // a patch may have written any of its chats, so re-encode all of them
                if (!toSave.allChats.includes(chaId)) {
                    toSave.allChats.push(chaId)
                }
            }
            // the encoder consumes its argument; keep toSave intact in case this attempt fails
            await encoder.set(db, safeStructuredClone(toSave))
            const useZeroCopyChunks = !isTauri && !forageStorage.isAccount && forageStorage.isCapacitorSqlite
            if (useZeroCopyChunks) {
                const chunks = encoder.encodeChunks()
                if (!chunks) {
                    saveKV.markDirty(kvDirty)
                    restoreDirty(toSave)
                    toSave = null
                    markCharactersForSave(characterDirty)
                    await sleep(1000)
                    continue
                }
                const { totalLen, hash1, hash2 } = hashChunks64(chunks)
                const isIdenticalToLastSave = (
                    lastSavedLen >= 0 &&
                    totalLen === lastSavedLen &&
                    hash1 === lastSavedHash1 &&
                    hash2 === lastSavedHash2 &&
                    kvDirty.length === 0
                )
                if (isIdenticalToLastSave) {
                    savetrys = 0
                    saving.state = false
                    if (!changed) {
                        await waitForSaveSignal(250)
                    }
                    continue
                }
                await forageStorage.setItemChunks('database/database.bin', chunks)
                const now = Date.now()
                const shouldWriteBackup = lastBackupAt === 0 || (now - lastBackupAt >= CAPACITOR_BACKUP_INTERVAL_MS)
                if (shouldWriteBackup) {
                    const backupKey = `database/dbbackup-${(now / 100).toFixed()}.bin`
                    const copiedNatively = await forageStorage.copyItem('database/database.bin', backupKey)
                    if (!copiedNatively) {
                        await forageStorage.setItemChunks(backupKey, chunks)
                    }
                    lastBackupAt = now
                    await getDbBackups()
                }
                lastSavedLen = totalLen
                lastSavedHash1 = hash1
                lastSavedHash2 = hash2
            }
            else {
                const encoded = encoder.encode()
                if (!encoded) {
                    saveKV.markDirty(kvDirty)
                    restoreDirty(toSave)
                    toSave = null
                    markCharactersForSave(characterDirty)
                    await sleep(1000)
                    continue
                }
                const dbData = new Uint8Array(encoded)
                const [hash1, hash2] = hashBytes64(dbData)
                const isIdenticalToLastSave = (
                    lastSavedLen >= 0 &&
                    dbData.byteLength === lastSavedLen &&
                    hash1 === lastSavedHash1 &&
                    hash2 === lastSavedHash2 &&
                    kvDirty.length === 0
                )
                if (isIdenticalToLastSave) {
                    savetrys = 0
                    saving.state = false
                    if (!changed) {
                        await waitForSaveSignal(250)
                    }
                    continue
                }

                if (isTauri) {
                    await writeFile('database/database.bin', dbData, { baseDir: BaseDirectory.AppData });
                    await writeFile(`database/dbbackup-${(Date.now() / 100).toFixed()}.bin`, dbData, { baseDir: BaseDirectory.AppData });
                }
                else {
                    await forageStorage.setItem('database/database.bin', dbData)
                    if (!forageStorage.isAccount) {
                        const now = Date.now()
                        const shouldWriteBackup = !isCapacitor
                            || lastBackupAt === 0
                            || (now - lastBackupAt >= CAPACITOR_BACKUP_INTERVAL_MS)
                        if (shouldWriteBackup) {
                            const backupKey = `database/dbbackup-${(now / 100).toFixed()}.bin`
                            await forageStorage.setItem(backupKey, dbData)
                            lastBackupAt = now
                            await getDbBackups()
                        }
                    }
                    if (forageStorage.isAccount) {
                        await sleep(3000)
                    }
                }
                lastSavedLen = dbData.byteLength
                lastSavedHash1 = hash1
                lastSavedHash2 = hash2
            }
            if (isTauri && !forageStorage.isAccount) {
                await getDbBackups()
            }
            savetrys = 0
            toSave = null
            await saveDbKei()
            if (!changed) {
                await waitForSaveSignal(isCapacitor ? 250 : 500)
            }
        } catch (error) {
            //the KV blocks were not written; encode them again on the next attempt
            saveKV.markDirty(kvDirty)
            lastSavedLen = -1
            //same for characters and chats that were dirty
            if (toSave) {
                restoreDirty(toSave)
                toSave = null
            }
            markCharactersForSave(characterDirty)
            const isSionywLoginRequired = typeof error === 'string' && error.startsWith('Sionyw login required.')
            if (isSionywLoginRequired) {
                pausedForSionywLogin = true
                savetrys = 0
                console.error(error)
                await sleep(1000)
                saving.state = false
                continue
            }
            savetrys += 1
            const repeatsPendingRetry = !hadChange && kvDirty.length === 0 && savetrys > 5
            if (savetrys > 4 && !repeatsPendingRetry) {
                alertError(error)
            }
            else {
                console.error(error)
                if (isCapacitor) {
                    changed = true
                    await sleep(1000)
                }
            }
            await sleep(1000)
        }

        saving.state = false
    }
}

const dbBackupPrefix = 'database/dbbackup-'
const dbBackupSuffix = '.bin'
const webLocalForageDbName = 'risuai'
const webLocalForageStoreName = 'keyvaluepairs'

function parseDbBackupKey(key: string): number | null {
    if (!key.startsWith(dbBackupPrefix) || !key.endsWith(dbBackupSuffix)) {
        return null
    }

    const valueText = key.slice(dbBackupPrefix.length, -dbBackupSuffix.length)

    if (!/^\d+$/.test(valueText)) {
        return null
    }

    const value = Number(valueText)

    return Number.isNaN(value) ? null : value
}

function openWebLocalForageDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === 'undefined') {
        return Promise.resolve(null)
    }

    return new Promise((resolve) => {
        const request = indexedDB.open(webLocalForageDbName)

        request.onerror = () => {
            resolve(null)
        }

        request.onsuccess = () => {
            resolve(request.result)
        }
    })
}

async function canUseIndexedDbBackupFastPath(): Promise<boolean> {
    if (isNodeServer) {
        return false
    }

    await forageStorage.Init()

    if (forageStorage.isAccount) {
        return false
    }

    if (forageStorage.realStorage instanceof OpfsStorage) {
        return false
    }

    const driver = (forageStorage.realStorage as { driver?: () => string }).driver?.()

    return driver === 'asyncStorage'
}

async function getDbBackupsFromIndexedDB(): Promise<number[] | null> {
    const db = await openWebLocalForageDb()

    if (!db) {
        return null
    }

    try {
        if (!db.objectStoreNames.contains(webLocalForageStoreName)) {
            return null
        }

        const backups: number[] = []

        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(webLocalForageStoreName, 'readonly')
            const store = tx.objectStore(webLocalForageStoreName)
            // Use U+FFFF as an upper-bound sentinel to scan only keys with this prefix.
            const range = IDBKeyRange.bound(dbBackupPrefix, dbBackupPrefix + '\uffff')
            const request = store.openKeyCursor(range)

            request.onerror = () => reject(request.error)

            request.onsuccess = () => {
                const cursor = request.result

                if (!cursor) {
                    resolve()
                    return
                }

                const backup = parseDbBackupKey(String(cursor.key))

                if (backup !== null) {
                    backups.push(backup)
                }

                cursor.continue()
            }
        })

        backups.sort((a, b) => b - a)

        const deleteKeys: string[] = []

        while (backups.length > 20) {
            const last = backups.pop()

            if (last !== undefined) {
                deleteKeys.push(`${dbBackupPrefix}${last}${dbBackupSuffix}`)
            }
        }

        if (deleteKeys.length > 0) {
            await new Promise<void>((resolve, reject) => {
                const tx = db.transaction(webLocalForageStoreName, 'readwrite')
                const store = tx.objectStore(webLocalForageStoreName)

                for (const key of deleteKeys) {
                    store.delete(key)
                }

                tx.oncomplete = () => resolve()
                tx.onerror = () => reject(tx.error)
                tx.onabort = () => reject(tx.error)
            })
        }

        return backups
    } catch {
        return null
    } finally {
        db.close()
    }
}

/**
 * Retrieves the database backups.
 * 
 * @returns {Promise<number[]>} - A promise that resolves to an array of backup timestamps.
 */
export async function getDbBackups() {
    let db = getDatabase()
    if (db?.account?.useSync && !isTauri && !isNodeServer) {
        return []
    }
    if (isTauri) {
        const keys = await readDir('database', { baseDir: BaseDirectory.AppData })
        let backups: number[] = []
        for (const key of keys) {
            if (key.name.startsWith("dbbackup-")) {
                let da = key.name.substring(9)
                da = da.substring(0, da.length - 4)
                backups.push(parseInt(da, 10))
            }
        }
        backups.sort((a, b) => b - a)
        while (backups.length > 20) {
            const last = backups.pop()
            await remove(`database/dbbackup-${last}.bin`, { baseDir: BaseDirectory.AppData })
        }
        return backups
    }
    else {
        const maxBackups = isCapacitor ? 8 : 20
        if (!forageStorage.isCapacitorSqlite && await canUseIndexedDbBackupFastPath()) {
            const indexedBackups = await getDbBackupsFromIndexedDB()

            if (indexedBackups) {
                return indexedBackups
            }
        }

        const keys = await forageStorage.keysWithPrefix(dbBackupPrefix)
        const backups = keys
            .map(parseDbBackupKey)
            .filter((key): key is number => key !== null)
            .sort((a, b) => b - a)

        while (backups.length > maxBackups) {
            const last = backups.pop()

            if (last !== undefined) {
                await forageStorage.removeItem(`${dbBackupPrefix}${last}${dbBackupSuffix}`)
            }
        }

        return backups
    }
}

let usingSw = false

export function setUsingSw(value: boolean) {
    usingSw = value
}

/**
 * Retrieves fetch data for a given chat ID.
 * 
 * @param {string} id - The chat ID to search for in the fetch log.
 * @returns {fetchLog | null} - The fetch log entry if found, otherwise null.
 */
export function getFetchData(id: string) {
    for (const log of fetchLog) {
        if (log.chatId === id) {
            return log;
        }
    }
    return null;
}

const knownHostes = ["localhost", "127.0.0.1", "0.0.0.0"];
const webLocalNetworkBlockedMessage = "웹에서는 사설망 직접 호출 불가. Tauri 또는 LAN Node self-host 사용";
const defaultProxyJobHeartbeatSec = 15;

function getProxy2Url() {
    return !isTauri && !isNodeServer ? `${hubURL}/proxy2` : `/proxy2`;
}

function getProxyStreamJobBaseUrl() {
    return isNodeServer ? '' : `${hubURL}`;
}

function buildTimeoutSignal(originalSignal?: AbortSignal, timeoutMs?: number) {
    if (!timeoutMs || timeoutMs <= 0) {
        return {
            signal: originalSignal,
            cleanup: () => { /* no-op */ }
        };
    }

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (originalSignal) {
        if (originalSignal.aborted) {
            controller.abort();
        }
        else {
            originalSignal.addEventListener('abort', onAbort, { once: true });
        }
    }

    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    return {
        signal: controller.signal,
        cleanup: () => {
            clearTimeout(timeoutId);
            originalSignal?.removeEventListener('abort', onAbort);
        }
    };
}

/**
 * Interface representing the arguments for the global fetch function.
 * 
 * @interface GlobalFetchArgs
 * @property {boolean} [plainFetchForce] - Whether to force plain fetch.
 * @property {any} [body] - The body of the request.
 * @property {{ [key: string]: string }} [headers] - The headers of the request.
 * @property {boolean} [rawResponse] - Whether to return the raw response.
 * @property {'POST' | 'GET'} [method] - The HTTP method to use.
 * @property {AbortSignal} [abortSignal] - The abort signal to cancel the request.
 * @property {boolean} [useRisuToken] - Whether to use the Risu token.
 * @property {string} [chatId] - The chat ID associated with the request.
 */
export interface GlobalFetchArgs {
    plainFetchForce?: boolean;
    plainFetchDeforce?: boolean;
    body?: any;
    headers?: { [key: string]: string };
    rawResponse?: boolean;
    method?: 'POST' | 'GET';
    abortSignal?: AbortSignal;
    useRisuToken?: boolean;
    chatId?: string;
    interceptor?: string;
    requestTimeoutMs?: number;
    networkRoute?: 'auto' | 'local_network';
}

/**
 * Interface representing the result of the global fetch function.
 * 
 * @interface GlobalFetchResult
 * @property {boolean} ok - Whether the request was successful.
 * @property {any} data - The data returned from the request.
 * @property {{ [key: string]: string }} headers - The headers returned from the request.
 */
interface GlobalFetchResult {
    ok: boolean;
    data: any;
    headers: { [key: string]: string };
    status: number;
}

/**
 * Adds a fetch log entry.
 * 
 * @param {Object} arg - The arguments for the fetch log entry.
 * @param {any} arg.body - The body of the request.
 * @param {{ [key: string]: string }} [arg.headers] - The headers of the request.
 * @param {any} arg.response - The response from the request.
 * @param {boolean} arg.success - Whether the request was successful.
 * @param {string} arg.url - The URL of the request.
 * @param {string} [arg.resType] - The response type.
 * @param {string} [arg.chatId] - The chat ID associated with the request.
 * @returns {number} - The index of the added fetch log entry.
 */
const MAX_FETCH_LOG_ENTRIES = isCapacitor ? 20 : 100
const MAX_FETCH_LOG_FIELD_CHARS = isCapacitor ? 128 * 1024 : 2 * 1024 * 1024

function formatFetchLogField(value: any): string {
    const str = typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? '')
    if (str.length > MAX_FETCH_LOG_FIELD_CHARS) {
        return str.slice(0, MAX_FETCH_LOG_FIELD_CHARS) + `\n... [truncated ${str.length - MAX_FETCH_LOG_FIELD_CHARS} chars]`
    }
    return str
}

export function addFetchLog(arg: {
    body: any,
    headers?: { [key: string]: string },
    response: any,
    success: boolean,
    url: string,
    resType?: string,
    chatId?: string,
    status?: number
}): number {
    fetchLog.unshift({
        body: formatFetchLogField(arg.body),
        header: formatFetchLogField(arg.headers ?? {}),
        response: formatFetchLogField(arg.response),
        responseType: arg.resType ?? 'json',
        success: arg.success,
        date: (new Date()).toLocaleTimeString(),
        url: arg.url,
        chatId: arg.chatId,
        status: arg.status
    });
    if (fetchLog.length > MAX_FETCH_LOG_ENTRIES) {
        fetchLog.length = MAX_FETCH_LOG_ENTRIES
    }
    return 0;
}

/**
 * Performs a global fetch request.
 * 
 * @param {string} url - The URL to fetch.
 * @param {GlobalFetchArgs} [arg={}] - The arguments for the fetch request.
 * @returns {Promise<GlobalFetchResult>} - The result of the fetch request.
 */
export async function globalFetch(url: string, arg: GlobalFetchArgs = {}): Promise<GlobalFetchResult> {
    try {
        const db = getDatabase();
        if (arg.abortSignal?.aborted) { return { ok: false, data: 'aborted', headers: {}, status: 400 }; }

        const urlHost = new URL(url).hostname
        const useLocalNetworkRoute = arg.networkRoute === 'local_network' && isLocalNetworkUrl(url)
        const forcePlainFetch = ((knownHostes.includes(urlHost) && !isTauri && !isCapacitor) || db.usePlainFetch || arg.plainFetchForce) && !arg.plainFetchDeforce && !useLocalNetworkRoute

        if (useLocalNetworkRoute && !isTauri && !isCapacitor && !isNodeServer) {
            return { ok: false, headers: {}, status: 400, data: webLocalNetworkBlockedMessage };
        }

        if (knownHostes.includes(urlHost) && !isTauri && !isCapacitor && !isNodeServer) {
            return { ok: false, headers: {}, status: 400, data: 'You are trying local request on web version. This is not allowed due to browser security policy. Use the desktop version instead, or use a tunneling service like ngrok and set the CORS to allow all.' };
        }

        if(arg.interceptor){
            for (const interceptor of bodyIntercepterStore) {
                try {
                    arg.body = await interceptor.callback(arg.body, arg.interceptor) || arg.body
                }
                catch (e) {
                    console.error(e)
                }
            }
        }

        const timeoutSignal = buildTimeoutSignal(arg.abortSignal, arg.requestTimeoutMs)
        const requestArg = timeoutSignal.signal === arg.abortSignal
            ? arg
            : { ...arg, abortSignal: timeoutSignal.signal }

        try {
            if (useLocalNetworkRoute) {
                if (isTauri) {
                    return await fetchWithTauri(url, requestArg);
                }
                if (isCapacitor) {
                    return await fetchWithCapacitor(url, requestArg);
                }
                return await fetchWithProxy(url, requestArg);
            }
            if (forcePlainFetch) {
                return await fetchWithPlainFetch(url, requestArg);
            }
            //userScriptFetch is provided by userscript
            if (window.userScriptFetch) {
                return await fetchWithUSFetch(url, requestArg);
            }
            if (isTauri) {
                return await fetchWithTauri(url, requestArg);
            }
            if (isCapacitor) {
                return await fetchWithCapacitor(url, requestArg);
            }
            return await fetchWithProxy(url, requestArg);
        } finally {
            timeoutSignal.cleanup();
        }

    } catch (error) {
        console.error(error);
        return { ok: false, data: `${error}`, headers: {}, status: 400 };
    }
}

/**
 * Adds a fetch log entry in the global fetch log.
 * 
 * @param {any} response - The response data.
 * @param {boolean} success - Indicates if the fetch was successful.
 * @param {string} url - The URL of the fetch request.
 * @param {GlobalFetchArgs} arg - The arguments for the fetch request.
 */
function addFetchLogInGlobalFetch(response: any, success: boolean, url: string, arg: GlobalFetchArgs, status?: number) {
    try {
        fetchLog.unshift({
            body: formatFetchLogField(arg.body),
            header: formatFetchLogField(arg.headers ?? {}),
            response: formatFetchLogField(response),
            success: success,
            date: (new Date()).toLocaleTimeString(),
            url: url,
            chatId: arg.chatId,
            status: status
        })
    }
    catch {
        fetchLog.unshift({
            body: formatFetchLogField(arg.body),
            header: formatFetchLogField(arg.headers ?? {}),
            response: formatFetchLogField(`${response}`),
            success: success,
            date: (new Date()).toLocaleTimeString(),
            url: url,
            chatId: arg.chatId,
            status: status
        })
    }

    if (fetchLog.length > MAX_FETCH_LOG_ENTRIES) {
        fetchLog.length = MAX_FETCH_LOG_ENTRIES
    }
}

/**
 * Performs a fetch request using plain fetch.
 * 
 * @param {string} url - The URL to fetch.
 * @param {GlobalFetchArgs} arg - The arguments for the fetch request.
 * @returns {Promise<GlobalFetchResult>} - The result of the fetch request.
 */
async function fetchWithPlainFetch(url: string, arg: GlobalFetchArgs): Promise<GlobalFetchResult> {
    try {
        const headers = { 'Content-Type': 'application/json', ...arg.headers };
        const response = await fetch(new URL(url), { body: JSON.stringify(arg.body), headers, method: arg.method ?? "POST", signal: arg.abortSignal });
        const data = arg.rawResponse ? new Uint8Array(await response.arrayBuffer()) : await response.json();
        const ok = response.ok && response.status >= 200 && response.status < 300;
        addFetchLogInGlobalFetch(data, ok, url, arg, response.status);
        return { ok, data, headers: Object.fromEntries(response.headers), status: response.status };
    } catch (error) {
        return { ok: false, data: `${error}`, headers: {}, status: 400 };
    }
}

/**
 * Performs a fetch request using userscript provided fetch.
 * 
 * @param {string} url - The URL to fetch.
 * @param {GlobalFetchArgs} arg - The arguments for the fetch request.
 * @returns {Promise<GlobalFetchResult>} - The result of the fetch request.
 */
async function fetchWithUSFetch(url: string, arg: GlobalFetchArgs): Promise<GlobalFetchResult> {
    try {
        const headers = { 'Content-Type': 'application/json', ...arg.headers };
        const response = await userScriptFetch(url, { body: JSON.stringify(arg.body), headers, method: arg.method ?? "POST", signal: arg.abortSignal });
        const data = arg.rawResponse ? new Uint8Array(await response.arrayBuffer()) : await response.json();
        const ok = response.ok && response.status >= 200 && response.status < 300;
        addFetchLogInGlobalFetch(data, ok, url, arg, response.status);
        return { ok, data, headers: Object.fromEntries(response.headers), status: response.status };
    } catch (error) {
        return { ok: false, data: `${error}`, headers: {}, status: 400 };
    }
}

/**
 * Performs a fetch request using Tauri.
 * 
 * @param {string} url - The URL to fetch.
 * @param {GlobalFetchArgs} arg - The arguments for the fetch request.
 * @returns {Promise<GlobalFetchResult>} - The result of the fetch request.
 */
async function fetchWithTauri(url: string, arg: GlobalFetchArgs): Promise<GlobalFetchResult> {
    try {
        const headers = { 'Content-Type': 'application/json', ...arg.headers };
        const response = await TauriHTTPFetch(new URL(url), { body: JSON.stringify(arg.body), headers, method: arg.method ?? "POST", signal: arg.abortSignal });
        const data = arg.rawResponse ? new Uint8Array(await response.arrayBuffer()) : await response.json();
        const ok = response.status >= 200 && response.status < 300;
        addFetchLogInGlobalFetch(data, ok, url, arg, response.status);
        return { ok, data, headers: Object.fromEntries(response.headers), status: response.status };
    } catch (error) {
        return { ok: false, data: `${error}`, headers: {}, status: 400 };
    }
}

async function fetchWithCapacitor(url: string, arg: GlobalFetchArgs): Promise<GlobalFetchResult> {
    try {
        const plugin = getRisuNativePlugin();
        if (!plugin) {
            return await fetchWithProxy(url, arg);
        }
        const method = (arg.method ?? "POST").toUpperCase();
        const isUrlParams = arg.body instanceof URLSearchParams;
        const hasBody = method !== 'GET' && method !== 'HEAD' && arg.body !== undefined;
        const headers: { [key: string]: string } = {
            ...(hasBody ? { 'Content-Type': isUrlParams ? 'application/x-www-form-urlencoded' : 'application/json' } : {}),
            ...arg.headers
        };
        let bodyBase64 = '';
        if (method !== 'GET' && arg.body !== undefined) {
            if (isUrlParams) {
                bodyBase64 = uint8ToBase64(new TextEncoder().encode(arg.body.toString()));
            } else if (typeof arg.body === 'string') {
                bodyBase64 = uint8ToBase64(new TextEncoder().encode(arg.body));
            } else if (arg.body instanceof Uint8Array) {
                bodyBase64 = uint8ToBase64(arg.body);
            } else {
                bodyBase64 = uint8ToBase64(new TextEncoder().encode(JSON.stringify(arg.body)));
            }
        }
        const res = await plugin.nativeFetch({
            url,
            method,
            headers,
            bodyBase64,
            timeoutMs: arg.requestTimeoutMs ?? 120000
        });
        if (res.error) {
            addFetchLogInGlobalFetch(res.error, false, url, arg, res.status || 400);
            return { ok: false, data: res.error, headers: res.headers ?? {}, status: res.status || 400 };
        }
        const rawBytes = base64ToUint8(res.bodyBase64 || '');
        const ok = res.status >= 200 && res.status < 300;
        if (arg.rawResponse) {
            addFetchLogInGlobalFetch("Uint8Array Response", ok, url, arg, res.status);
            return { ok, data: rawBytes, headers: res.headers ?? {}, status: res.status };
        }
        const text = new TextDecoder().decode(rawBytes);
        try {
            const parsed = JSON.parse(text);
            addFetchLogInGlobalFetch(parsed, ok, url, arg, res.status);
            return { ok, data: parsed, headers: res.headers ?? {}, status: res.status };
        } catch {
            addFetchLogInGlobalFetch(text, ok, url, arg, res.status);
            return { ok, data: text, headers: res.headers ?? {}, status: res.status };
        }
    } catch (error) {
        return { ok: false, data: `${error}`, headers: {}, status: 400 };
    }
}

/**
 * Performs a fetch request using a proxy.
 * 
 * @param {string} url - The URL to fetch.
 * @param {GlobalFetchArgs} arg - The arguments for the fetch request.
 * @returns {Promise<GlobalFetchResult>} - The result of the fetch request.
 */
async function fetchWithProxy(url: string, arg: GlobalFetchArgs): Promise<GlobalFetchResult> {
    try {
        const furl = getProxy2Url();
        arg.headers ??= {};
        arg.headers["Content-Type"] ??= arg.body instanceof URLSearchParams ? "application/x-www-form-urlencoded" : "application/json";
        const nodeProxyAuth = isNodeServer ? await getNodeServerProxyAuth() : null;
        const headers = {
            "risu-header": encodeURIComponent(JSON.stringify(arg.headers)),
            "risu-url": encodeURIComponent(url),
            "Content-Type": arg.body instanceof URLSearchParams ? "application/x-www-form-urlencoded" : "application/json",
            ...(arg.useRisuToken && { "x-risu-tk": "use" }),
            ...(arg.requestTimeoutMs && { "risu-timeout-ms": Math.max(1, Math.floor(arg.requestTimeoutMs)).toString() }),
            ...(nodeProxyAuth && { "risu-auth": nodeProxyAuth }),
            ...(DBState?.db?.requestLocation && { "risu-location": DBState.db.requestLocation }),
        };

        const body = arg.body instanceof URLSearchParams ? arg.body.toString() : JSON.stringify(arg.body);

        const response = await fetch(furl, { body, headers, method: arg.method ?? "POST", signal: arg.abortSignal });
        const isSuccess = response.ok && response.status >= 200 && response.status < 300;

        if (arg.rawResponse) {
            const data = new Uint8Array(await response.arrayBuffer());
            addFetchLogInGlobalFetch("Uint8Array Response", isSuccess, url, arg, response.status);
            return { ok: isSuccess, data, headers: Object.fromEntries(response.headers), status: response.status };
        }

        const text = await response.text();
        try {
            const data = JSON.parse(text);
            addFetchLogInGlobalFetch(data, isSuccess, url, arg, response.status);
            return { ok: isSuccess, data, headers: Object.fromEntries(response.headers), status: response.status };
        } catch (error) {
            const errorMsg = text.startsWith('<!DOCTYPE') ? "Responded HTML. Is your URL, API key, and password correct?" : text;
            addFetchLogInGlobalFetch(text, false, url, arg, response.status);
            return { ok: false, data: errorMsg, headers: Object.fromEntries(response.headers), status: response.status };
        }
    } catch (error) {
        return { ok: false, data: `${error}`, headers: {}, status: 400 };
    }
}

/**
 * Regular expression to match backslashes.
 * 
 * @constant {RegExp}
 */
const re = /\\/g;

/**
 * Gets the basename of a given path.
 * 
 * @param {string} data - The path to get the basename from.
 * @returns {string} - The basename of the path.
 */
export function getBasename(data: string) {
    const splited = data.replace(re, '/').split('/');
    const lasts = splited[splited.length - 1];
    return lasts;
}

export async function getUncleanables(db: Database, uptype: 'basename' | 'pure' = 'basename') {
    let chars: (character|groupChat)[] = []
    if (db.characters) {
        for(let cha of db.characters){
            if(cha?.coldstorage){
                const coldData = await getColdStorageItem(cha.coldstorage!)
                if(coldData?.character && coldData.character.chaId === cha.chaId){
                    cha = coldData.character
                }
            }
            chars.push(cha)
        }
    }

    return getUncleanablesSync(db, uptype, { chars });
}

/**
 * Retrieves uncleanable resources from the database.
 * 
 * @param {Database} db - The database to retrieve uncleanable resources from.
 * @param {'basename'|'pure'} [uptype='basename'] - The type of uncleanable resources to retrieve.
 * @returns {Promise<string[]>} - An array of uncleanable resources.
 */
export function getUncleanablesSync(db: Database, uptype: 'basename' | 'pure' = 'basename', options?:{
    chars: (character|groupChat)[],
}) {
    const uncleanable = new Set<string>();

    /**
     * Adds a resource to the uncleanable list if it is not already included.
     * 
     * @param {string} data - The resource to add.
     */
    function addUncleanable(data: string) {
        if (!data) {
            return;
        }
        if (data === '') {
            return;
        }
        const bn = uptype === 'basename' ? getBasename(data) : data;
        uncleanable.add(bn);
    }

    addUncleanable(db.customBackground);
    addUncleanable(db.userIcon);
    const chars = options?.chars ?? db.characters

    for (let cha of chars) {
        if (cha.image) {
            addUncleanable(cha.image);
        }
        if (cha.emotionImages) {
            for (const em of cha.emotionImages) {
                addUncleanable(em[1]);
            }
        }
        if (cha.type !== 'group') {
            if (cha.additionalAssets) {
                for (const em of cha.additionalAssets) {
                    addUncleanable(em[1]);
                }
            }
            if (cha.vits) {
                const keys = Object.keys(cha.vits.files);
                for (const key of keys) {
                    const vit = cha.vits.files[key];
                    addUncleanable(vit);
                }
            }
            if (cha.ccAssets) {
                for (const asset of cha.ccAssets) {
                    addUncleanable(asset.uri);
                }
            }
        }
    }

    if (db.modules) {
        for (const module of db.modules) {
            const assets = module.assets
            if (assets) {
                for (const asset of assets) {
                    addUncleanable(asset[1])
                }
            }
            if(module.icon){
                addUncleanable(module.icon)
            }
        }
    }

    if (db.personas) {
        db.personas.map((v) => {
            addUncleanable(v.icon);

            if(v.embeddedModule){
                const assets = v.embeddedModule.assets
                if (assets) {
                    for (const asset of assets) {
                        addUncleanable(asset[1])
                    }
                }
                if(v.embeddedModule.icon){
                    addUncleanable(v.embeddedModule.icon)
                }
            }
        });
    }

    if (db.characterOrder) {
        db.characterOrder.forEach((item) => {
            if (typeof item === 'object' && 'imgFile' in item) {
                addUncleanable(item.imgFile);
            }
        })
    }
    return Array.from(uncleanable);
}


/**
 * Replaces database resources with the provided replacer object.
 * 
 * @param {Database} db - The database object containing resources to be replaced.
 * @param {{[key: string]: string}} replacer - An object mapping original resource keys to their replacements.
 * @returns {Database} - The updated database object with replaced resources.
 */
export function replaceDbResources(db: Database, replacer: { [key: string]: string }): Database {
    /**
     * Replaces a given data string with its corresponding value from the replacer object.
     * 
     * @param {string} data - The data string to be replaced.
     * @returns {string} - The replaced data string or the original data if no replacement is found.
     */
    function replaceData(data: string): string {
        if (!data) {
            return data;
        }
        return replacer[data] ?? data;
    }

    db.customBackground = replaceData(db.customBackground);
    db.userIcon = replaceData(db.userIcon);

    for (const cha of db.characters) {
        if (cha.image) {
            cha.image = replaceData(cha.image);
        }
        if (cha.emotionImages) {
            for (let i = 0; i < cha.emotionImages.length; i++) {
                cha.emotionImages[i][1] = replaceData(cha.emotionImages[i][1]);
            }
        }
        if (cha.type !== 'group') {
            if (cha.additionalAssets) {
                for (let i = 0; i < cha.additionalAssets.length; i++) {
                    cha.additionalAssets[i][1] = replaceData(cha.additionalAssets[i][1]);
                }
            }
        }
    }
    return db;
}

/**
 * Checks and updates the character order in the database.
 * Ensures that all characters are properly ordered and removes any invalid entries.
 */
export function checkCharOrder() {
    DBState.db.characterOrder = DBState.db.characterOrder ?? []
    const ordered = new Set<string>()
    for (let i = 0; i < DBState.db.characterOrder.length; i++) {
        const folder = DBState.db.characterOrder[i]
        if (typeof (folder) !== 'string' && folder) {
            for (const f of folder.data) {
                ordered.add(f)
            }
        }
        if (typeof (folder) === 'string') {
            ordered.add(folder)
        }
    }

    const charIdSet = new Set<string>()

    for (let i = 0; i < DBState.db.characters.length; i++) {
        const char = DBState.db.characters[i]
        const charId = char.chaId
        if (!char.trashTime) {
            charIdSet.add(charId)
        }
        if (!ordered.has(charId)) {
            if (charId !== '§temp' && charId !== '§playground' && !char.trashTime) {
                DBState.db.characterOrder.push(charId)
            }
        }
    }


    for (let i = 0; i < DBState.db.characterOrder.length; i++) {
        const data = DBState.db.characterOrder[i]
        if (typeof (data) !== 'string') {
            if (!data) {
                DBState.db.characterOrder.splice(i, 1)
                i--;
                continue
            }
            if (data.data.length === 0) {
                DBState.db.characterOrder.splice(i, 1)
                i--;
                continue
            }
            for (let i2 = 0; i2 < data.data.length; i2++) {
                const data2 = data.data[i2]
                if (!charIdSet.has(data2)) {
                    data.data.splice(i2, 1)
                    i2--;
                }
            }
            DBState.db.characterOrder[i] = data
        }
        else {
            if (!charIdSet.has(data)) {
                DBState.db.characterOrder.splice(i, 1)
                i--;
            }
        }
    }
}

/**
 * Retrieves the request log as a formatted string.
 * 
 * @returns {string} The formatted request log.
 */
export function getRequestLog() {
    let logString = ''
    const b = '\n\`\`\`json\n'
    const bend = '\n\`\`\`\n'

    for (const log of fetchLog) {
        logString += `## ${log.date}\n\n* Request URL\n\n${b}${log.url}${bend}\n\n* Request Body\n\n${b}${log.body}${bend}\n\n* Request Header\n\n${b}${log.header}${bend}\n\n`
            + `* Response Body\n\n${b}${log.response}${bend}\n\n* Response Success\n\n${b}${log.success}${bend}\n\n`
    }
    return logString
}

/**
 * Retrieves the fetch logs array.
 *
 * @returns {fetchLog[]} The fetch logs array.
 */
export function getFetchLogs() {
    return fetchLog
}

/**
 * Opens a URL in the appropriate environment.
 * 
 * @param {string} url - The URL to open.
 */
export function openURL(url: string): Promise<void> | void {
    if (isTauri) {
        // returned so callers that await it see a failed launch
        return open(url)
    }
    else if (isCapacitor) {
        const plugin = getRisuNativePlugin()
        if (plugin) {
            plugin.openExternalUrl({ url }).catch(() => window.open(url, "_blank"))
        } else {
            window.open(url, "_blank")
        }
    }
    else {
        window.open(url, "_blank")
    }
}

/**
 * Converts FormData to a URL-encoded string.
 * 
 * @param {FormData} formData - The FormData to convert.
 * @returns {string} The URL-encoded string.
 */
function formDataToString(formData: FormData): string {
    const params: string[] = [];

    for (const [name, value] of formData.entries()) {
        params.push(`${encodeURIComponent(name)}=${encodeURIComponent(value.toString())}`);
    }

    return params.join('&');
}

/**
 * A writer class for Tauri environment.
 */
export class TauriWriter {
    path: string
    firstWrite: boolean = true

    /**
     * Creates an instance of TauriWriter.
     * 
     * @param {string} path - The file path to write to.
     */
    constructor(path: string) {
        this.path = path
    }

    /**
     * Writes data to the file.
     * 
     * @param {Uint8Array} data - The data to write.
     */
    async write(data: Uint8Array) {
        await writeFile(this.path, data, {
            append: !this.firstWrite
        })
        this.firstWrite = false
    }

    /**
     * Closes the writer. (No operation for TauriWriter)
     */
    async close() {
        // do nothing
    }
}


/**
 * Class representing a local writer.
 */
export class LocalWriter {
    writer: WritableStreamDefaultWriter | TauriWriter | CapacitorDownloadWriter

    /**
     * Initializes the writer.
     * 
     * @param {string} [name='Binary'] - The name of the file.
     * @param {string[]} [ext=['bin']] - The file extensions.
     * @returns {Promise<boolean>} - A promise that resolves to a boolean indicating success.
     */
    async init(name = 'Binary', ext = ['bin']): Promise<boolean> {
        if (isTauri) {
            const filePath = await save({
                filters: [{
                    name: name,
                    extensions: ext
                }]
            });
            if (!filePath) {
                return false
            }
            this.writer = new TauriWriter(filePath)
            return true
        }
        if (isCapacitor) {
            const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
            const fileName = `${name}-${stamp}.${ext[0]}`
            const capWriter = new CapacitorDownloadWriter(fileName)
            const ok = await capWriter.open()
            if (!ok) {
                return false
            }
            this.writer = capWriter
            return true
        }
        const writableStream = streamSaver.createWriteStream(name + '.' + ext[0])
        this.writer = writableStream.getWriter()
        return true
    }

    /**
     * Writes backup data to the file.
     * 
     * @param {string} name - The name of the backup.
     * @param {Uint8Array} data - The data to write.
     */
    async writeBackup(name: string, data: Uint8Array): Promise<void> {
        const encodedName = new TextEncoder().encode(getBasename(name))
        const nameLength = new Uint32Array([encodedName.byteLength])
        await this.writer.write(new Uint8Array(nameLength.buffer))
        await this.writer.write(encodedName)
        const dataLength = new Uint32Array([data.byteLength])
        await this.writer.write(new Uint8Array(dataLength.buffer))
        await this.writer.write(data)
    }

    canUseNativeBackupBatch(): boolean {
        return this.writer instanceof CapacitorDownloadWriter
    }

    async writeBackupKeysBatch(keys: string[]): Promise<{ writtenCount: number; missingKeys: string[] }> {
        if (this.writer instanceof CapacitorDownloadWriter) {
            return await this.writer.writeBackupKeysBatch(keys)
        }
        throw new Error('Native backup batch writer unavailable')
    }

    /**
     * Writes data to the file.
     * 
     * @param {Uint8Array} data - The data to write.
     */
    async write(data: Uint8Array): Promise<void> {
        await this.writer.write(data)
    }

    /**
     * Closes the writer.
     */
    async close(): Promise<void> {
        await this.writer.close()
    }
}

/**
 * Class representing a virtual writer.
 */
export class VirtualWriter {
    buf = new AppendableBuffer()

    /**
     * Writes data to the buffer.
     * 
     * @param {Uint8Array} data - The data to write.
     */
    write(data: Uint8Array): void {
        this.buf.append(data)
    }

    /**
     * Closes the writer. (No operation for VirtualWriter)
     */
    close(): void {
        // do nothing
    }
}

/**
 * Index for fetch operations.
 * @type {number}
 */
let fetchIndex = 0

/**
 * Per page load prefix for Tauri streamed fetch ids, so a request left running
 * by a previous page load does not share an id with a new one.
 * @type {string}
 */
const streamedFetchSessionId = Math.random().toString(36).slice(2, 10)

/**
 * Stores native fetch data.
 * @type {{ [key: string]: StreamedFetchChunk[] }}
 */
let nativeFetchData: { [key: string]: StreamedFetchChunk[] } = {}

/**
 * Interface representing a streamed fetch chunk data.
 * @interface
 */
interface StreamedFetchChunkData {
    type: 'chunk',
    body: string,
    id: string
}

/**
 * Interface representing a streamed fetch header data.
 * @interface
 */
interface StreamedFetchHeaderData {
    type: 'headers',
    body: { [key: string]: string },
    id: string,
    status: number
}

/**
 * Interface representing a streamed fetch end data.
 * @interface
 */
interface StreamedFetchEndData {
    type: 'end',
    id: string
}

/**
 * Type representing a streamed fetch chunk.
 * @typedef {StreamedFetchChunkData | StreamedFetchHeaderData | StreamedFetchEndData} StreamedFetchChunk
 */
type StreamedFetchChunk = StreamedFetchChunkData | StreamedFetchHeaderData | StreamedFetchEndData

/**
 * Interface representing a streamed fetch plugin.
 * @interface
 */
interface StreamedFetchPlugin {
    streamedFetch(options: { id: string, url: string, method?: string, body?: string, bodyBase64?: string, headers: { [key: string]: string }, timeoutSecs?: number }): Promise<{ "error": string, "success": boolean }>;
    cancelStreamedFetch?(options: { id: string }): Promise<void>;
    cancelAllStreamedFetch?(): Promise<void>;
    addListener(eventName: 'streamed_fetch', listenerFunc: (data: StreamedFetchChunk) => void): any;
}

/**
 * Indicates whether streamed fetch listening is active.
 * @type {boolean}
 */
let streamedFetchListening = false

/**
 * The streamed fetch plugin instance.
 * @type {StreamedFetchPlugin | undefined}
 */
let capStreamedFetch: StreamedFetchPlugin | undefined

if (isTauri) {
    listen('streamed_fetch', (event) => {
        try {
            const parsed = JSON.parse(event.payload as string)
            const id = parsed.id
            nativeFetchData[id]?.push(parsed)
        } catch (error) {
            console.error(error)
        }
    }).then(async (v) => {
        // Must finish before new requests start, or it would cancel them too
        await invoke('cancel_all_streamed_fetch').catch(() => {})
        streamedFetchListening = true
    })
}
else if (isCapacitor) {
    const nativePlugin = getRisuNativePlugin()
    if (nativePlugin) {
        capStreamedFetch = nativePlugin as unknown as StreamedFetchPlugin
        Promise.resolve(nativePlugin.addListener('streamed_fetch', (parsed: any) => {
            try {
                const id = parsed?.id
                if (id && nativeFetchData[id]) {
                    nativeFetchData[id].push(parsed)
                }
            } catch (error) {
                console.error(error)
            }
        })).then(async () => {
            await nativePlugin.cancelAllStreamedFetch().catch(() => {})
        }).catch((err) => {
            console.error('[Capacitor] streamed_fetch listener setup error:', err)
        }).finally(() => {
            streamedFetchListening = true
        })
    }
}

/**
 * A class to manage a buffer that can be appended to and deappended from.
 */
export class AppendableBuffer {
    deapended: number = 0
    #buffer: Uint8Array
    #byteLength: number = 0

    /**
     * Creates an instance of AppendableBuffer.
     */
    constructor() {
        this.#buffer = new Uint8Array(128)
    }

    get buffer(): Uint8Array {
        return this.#buffer.slice(0, this.#byteLength)
    }

    /**
     * Appends data to the buffer.
     * @param {Uint8Array} data - The data to append.
     */
    append(data: Uint8Array) {
        // New way (faster)
        const requiredLength = this.#byteLength + data.length
        if (this.#buffer.byteLength < requiredLength) {
            let newLength = this.#buffer.byteLength * 2
            while (newLength < requiredLength) {
                newLength *= 2
            }
            const newBuffer = new Uint8Array(newLength)
            newBuffer.set(this.#buffer)
            this.#buffer = newBuffer
        }
        this.#buffer.set(data, this.#byteLength)
        this.#byteLength += data.length
    }

    /**
     * Deappends a specified length from the buffer.
     * @param {number} length - The length to deappend.
     */
    deappend(length: number) {
        this.#buffer = this.#buffer.slice(length)
        this.deapended += length
        this.#byteLength -= length
    }

    /**
     * Slices the buffer from start to end.
     * @param {number} start - The start index.
     * @param {number} end - The end index.
     * @returns {Uint8Array} - The sliced buffer.
     */
    slice(start: number, end: number) {
        return this.buffer.slice(start - this.deapended, end - this.deapended)
    }

    /**
     * Gets the total length of the buffer including deappended length.
     * @returns {number} - The total length.
     */
    length() {
        return this.#byteLength + this.deapended
    }

    /**
     * Clears the buffer.
     */
    clear() {
        this.#buffer = new Uint8Array(128)
        this.#byteLength = 0
        this.deapended = 0
    }
}

/**
 * Pipes the fetch log to a readable stream.
 * @param {number | fetchLog} fetchLogTarget - The fetch log entry (or index) to populate.
 * @param {ReadableStream<Uint8Array>} readableStream - The readable stream to pipe.
 * @returns {ReadableStream<Uint8Array>} - The new readable stream.
 */
const pipeFetchLog = (fetchLogTarget: number | fetchLog, readableStream: ReadableStream<Uint8Array>) => {
    const entry = typeof fetchLogTarget === 'number' ? fetchLog[fetchLogTarget] : fetchLogTarget
    return pipeFetchLogEntry(entry, readableStream)
}

async function fetchViaProxyJobWs(url: string, arg: {
    body: Uint8Array,
    headers?: { [key: string]: string },
    method: "POST" | "GET" | "PUT" | "DELETE",
    signal?: AbortSignal,
    requestTimeoutMs?: number,
    chatId?: string,
    fetchLogEntry?: fetchLog | null
}): Promise<Response> {
    const auth = await getNodeServerProxyAuth();

    const requestSignal = arg.signal;
    const baseUrl = getProxyStreamJobBaseUrl();

    let jobId = '';
    const createRes = await fetch(`${baseUrl}/proxy-stream-jobs`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'risu-auth': auth
        },
        body: JSON.stringify({
            url,
            method: arg.method,
            headers: arg.headers ?? {},
            bodyBase64: Buffer.from(arg.body).toString('base64'),
            timeoutMs: arg.requestTimeoutMs,
            heartbeatSec: defaultProxyJobHeartbeatSec
        }),
        signal: requestSignal
    });

    if (!createRes.ok) {
        const errText = await createRes.text();
        throw new Error(`Proxy stream job creation failed: ${createRes.status} ${errText}`);
    }

    const created = await createRes.json() as { jobId?: string };
    if (!created.jobId) {
        throw new Error('Proxy stream job creation returned no jobId');
    }
    jobId = created.jobId;

    const wsProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${wsProtocol}//${location.host}/proxy-stream-jobs/${encodeURIComponent(jobId)}/ws?risu-auth=${encodeURIComponent(auth)}`;

    let headersReady = false;
    let status = 200;
    let responseHeaders: HeadersInit = { 'content-type': 'text/event-stream' };
    let settled = false;
    let resolveHeaders: () => void = () => {};
    const waitHeaders = new Promise<void>((resolve) => {
        resolveHeaders = resolve;
    });
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const encoder = new TextEncoder();

    const ws = new WebSocket(wsUrl);
    const readable = new ReadableStream<Uint8Array>({
        start(controller) {
            streamController = controller;
        },
        cancel() {
            try {
                ws.close();
            } catch {
                // no-op
            }
        }
    });
    const pipedReadable = arg.fetchLogEntry != null ? pipeFetchLog(arg.fetchLogEntry, readable) : readable;

    const ensureHeadersReady = () => {
        if (!headersReady) {
            headersReady = true;
            resolveHeaders();
        }
    };

    const closeAndEnd = () => {
        if (settled) {
            return;
        }
        settled = true;
        if (streamController) {
            try {
                streamController.close();
            } catch {
                // no-op
            }
        }
        try {
            ws.close();
        } catch {
            // no-op
        }
    };

    ws.onmessage = (event) => {
        const parsed = parseProxyJobWsEvent(typeof event.data === 'string' ? event.data : '');
        if (!parsed || !streamController) {
            return;
        }
        switch (parsed.type) {
            case 'job_accepted':
            case 'ping':
                return;
            case 'upstream_headers':
                status = parsed.status;
                responseHeaders = parsed.headers ?? {};
                ensureHeadersReady();
                return;
            case 'chunk':
                ensureHeadersReady();
                streamController.enqueue(decodeProxyJobWsChunk(parsed.dataBase64));
                return;
            case 'error': {
                status = parsed.status ?? 502;
                responseHeaders = { 'content-type': 'text/plain; charset=utf-8' };
                ensureHeadersReady();
                const msg = formatProxyStreamErrorMessage(parsed.status, parsed.message);
                streamController.enqueue(encoder.encode(msg));
                closeAndEnd();
                return;
            }
            case 'done':
                ensureHeadersReady();
                closeAndEnd();
                return;
        }
    };

    ws.onerror = () => {
        if (!streamController) {
            return;
        }
        status = 502;
        responseHeaders = { 'content-type': 'text/plain; charset=utf-8' };
        ensureHeadersReady();
        streamController.enqueue(encoder.encode('Proxy WebSocket stream error'));
        closeAndEnd();
    };

    ws.onclose = () => {
        if (!headersReady) {
            status = 502;
            responseHeaders = { 'content-type': 'text/plain; charset=utf-8' };
            ensureHeadersReady();
        }
        closeAndEnd();
    };

    const abortHandler = () => {
        status = 499;
        responseHeaders = { 'content-type': 'text/plain; charset=utf-8' };
        ensureHeadersReady();
        if (streamController && !settled) {
            streamController.enqueue(encoder.encode('Aborted'));
        }
        void fetch(`${baseUrl}/proxy-stream-jobs/${encodeURIComponent(jobId)}`, {
            method: 'DELETE',
            headers: {
                'risu-auth': auth
            }
        }).catch(() => {});
        closeAndEnd();
    };
    if (requestSignal?.aborted) {
        abortHandler();
    }
    else {
        requestSignal?.addEventListener('abort', abortHandler, { once: true });
    }

    await waitHeaders;
    requestSignal?.removeEventListener('abort', abortHandler);
    if (arg.fetchLogEntry != null) {
        arg.fetchLogEntry.status = status;
        arg.fetchLogEntry.success = status >= 200 && status < 300;
    }
    return new Response(pipedReadable, {
        status,
        headers: new Headers(responseHeaders)
    });
}

/**
 * Fetches data from a given URL using native fetch or through a proxy.
 * @param {string} url - The URL to fetch data from.
 * @param {Object} arg - The arguments for the fetch request.
 * @param {string} arg.body - The body of the request.
 * @param {Object} [arg.headers] - The headers of the request.
 * @param {string} [arg.method="POST"] - The HTTP method of the request.
 * @param {AbortSignal} [arg.signal] - The signal to abort the request.
 * @param {boolean} [arg.useRisuTk] - Whether to use Risu token.
 * @param {string} [arg.chatId] - The chat ID associated with the request.
 * @returns {Promise<Object>} - A promise that resolves to an object containing the response body, headers, and status.
 * @returns {ReadableStream<Uint8Array>} body - The response body as a readable stream.
 * @returns {Headers} headers - The response headers.
 * @returns {number} status - The response status code.
 * @throws {Error} - Throws an error if the request is aborted or if there is an error in the response.
 */
export async function fetchNative(url: string, arg: {
    body?: string | Uint8Array | ArrayBuffer,
    headers?: { [key: string]: string },
    method?: "POST" | "GET" | "PUT" | "DELETE" | "PATCH" | "HEAD",
    signal?: AbortSignal,
    useRisuTk?: boolean,
    chatId?: string
    interceptor?: string
    logFetch?: boolean
    requestTimeoutMs?: number
    networkRoute?: 'auto' | 'local_network'
} = {}): Promise<Response> {

    arg = arg ?? {}
    const useInterceptor = !!arg.interceptor
    console.log(arg.body, 'body')
    if (arg.body === undefined && (arg.method === 'POST' || arg.method === 'PUT')) {
        throw new Error('Body is required for POST and PUT requests')
    }

    arg.method = (arg.method ?? (arg.body !== undefined ? 'POST' : 'GET')) as any

    let headers = arg.headers ?? {}
    let realBody: Uint8Array

    if (arg.method === 'GET' || arg.method === 'DELETE' || arg.method === 'HEAD' || arg.body === undefined || arg.body === null) {
        realBody = undefined
    }
    else if (typeof arg.body === 'string') {
        let body: string = arg.body
        if(useInterceptor) {
            for (const interceptor of bodyIntercepterStore) {
                try {
                    body = await interceptor.callback(body, arg.interceptor) || body
                }
                catch (e) {
                    console.error(e)
                }
            }
        }
        realBody = new TextEncoder().encode(body)
    }
    else if (arg.body instanceof Uint8Array) {
        realBody = arg.body
    }
    else if (arg.body instanceof ArrayBuffer) {
        realBody = new Uint8Array(arg.body)
    }
    else {
        throw new Error('Invalid body type')
    }

    const db = getDatabase()
    const useLocalNetworkRoute = arg.networkRoute === 'local_network' && isLocalNetworkUrl(url)
    if (useLocalNetworkRoute && !isTauri && !isCapacitor && !isNodeServer) {
        throw new Error(webLocalNetworkBlockedMessage)
    }
    let throughProxy = (!isTauri) && (!isCapacitor) && (!isNodeServer) && (!db.usePlainFetch)
    if (useLocalNetworkRoute) {
        if (isNodeServer) {
            throughProxy = true
        }
        else if (isTauri || isCapacitor) {
            throughProxy = false
        }
    }
    const timeoutSignal = buildTimeoutSignal(arg.signal, arg.requestTimeoutMs)
    const requestSignal = timeoutSignal.signal
    const shouldLogFetch = arg.logFetch ?? true
    let fetchLogEntry: fetchLog | null = null
    if (shouldLogFetch) {
        const fetchLogIndex = addFetchLog({
            body: new TextDecoder().decode(realBody),
            headers: arg.headers,
            response: 'Streamed Fetch',
            success: true,
            url: url,
            resType: 'stream',
            chatId: arg.chatId,
        })
        fetchLogEntry = fetchLog[fetchLogIndex] ?? null
    }
    try {
        if (window.userScriptFetch && !throughProxy) {
            const r = await window.userScriptFetch(url, {
            body: realBody as any,
            headers: headers,
            method: arg.method,
            signal: requestSignal
        })
            return attachFetchLogToResponse(fetchLogEntry, r)
        }
        else if (isTauri || (isCapacitor && capStreamedFetch)) {
        fetchIndex++
        if (requestSignal && requestSignal.aborted) {
            throw new Error('aborted')
        }
        if (fetchIndex >= 100000) {
            fetchIndex = 0
        }
        let fetchId = fetchIndex.toString().padStart(5, '0')
        if (isTauri || isCapacitor) {
            fetchId = `${streamedFetchSessionId}-${fetchId}`
        }
        nativeFetchData[fetchId] = []
        let resolved = false

        let error = ''
        while (!streamedFetchListening) {
            await sleep(100)
        }

        let cancelled = false
        const cancelStreamedFetch = () => {
            if ((!isTauri && !isCapacitor) || resolved) {
                return
            }
            cancelled = true
            resolved = true
            if (isTauri) {
                invoke('cancel_streamed_fetch', { id: fetchId }).catch(() => {})
            } else if (capStreamedFetch?.cancelStreamedFetch) {
                capStreamedFetch.cancelStreamedFetch({ id: fetchId }).catch(() => {})
            }
        }

        if (isTauri) {
            if (requestSignal && requestSignal.aborted) {
                throw new Error('aborted')
            }
            arg.signal?.addEventListener('abort', cancelStreamedFetch, { once: true })
            invoke('streamed_fetch', {
                id: fetchId,
                url: url,
                headers: JSON.stringify(headers),
                body: realBody ? Buffer.from(realBody).toString('base64') : '',
                method: arg.method,
                timeout_secs: arg.requestTimeoutMs ? Math.max(1, Math.ceil(arg.requestTimeoutMs / 1000)) : undefined
            }).then((res) => {
                if (cancelled) {
                    return
                }
                try {
                    const parsedRes = JSON.parse(res as string)
                    if (!parsedRes.success) {
                        error = parsedRes.body
                        resolved = true
                    }
                } catch (e) {
                    // Error properties (message/name/stack) are non-enumerable, so
                    // JSON.stringify(e) returns "{}" and discards the real cause.
                    error = e instanceof Error
                        ? (e.message || e.name || 'streamed_fetch parse failed')
                        : String(e)
                    resolved = true
                }
            })
        }
        else if (capStreamedFetch) {
            if (requestSignal && requestSignal.aborted) {
                throw new Error('aborted')
            }
            arg.signal?.addEventListener('abort', cancelStreamedFetch, { once: true })
            capStreamedFetch.streamedFetch({
                id: fetchId,
                url: url,
                method: arg.method,
                headers: headers,
                bodyBase64: realBody ? uint8ToBase64(realBody) : '',
                timeoutSecs: arg.requestTimeoutMs ? Math.max(1, Math.ceil(arg.requestTimeoutMs / 1000)) : 300,
            }).then((res) => {
                if (cancelled) return
                if (!res.success) {
                    error = res.error || 'Native streamed fetch failed'
                    resolved = true
                }
            }).catch((e) => {
                if (cancelled) return
                error = e instanceof Error ? e.message : String(e)
                resolved = true
            })
        }

        let resHeaders: { [key: string]: string } = null
        let status = 400

        const tauriReadableStream = new ReadableStream<Uint8Array>({
            async start(controller) {
                try {
                    while (!resolved || (nativeFetchData[fetchId] && nativeFetchData[fetchId].length > 0)) {
                        // Drain everything that arrived since the last tick and hand it over as one chunk,
                        // so a busy renderer pays the per-chunk parse/render cost once per tick, not once per network chunk.
                        const pending = nativeFetchData[fetchId]?.splice(0) ?? []
                        const parts: Uint8Array[] = []
                        let totalPartBytes = 0
                        for (const data of pending) {
                            if (data.type === 'chunk') {
                                const chunk = base64ToUint8(data.body)
                                if (chunk.byteLength > 0) {
                                    parts.push(chunk)
                                    totalPartBytes += chunk.byteLength
                                }
                            }
                            else if (data.type === 'headers') {
                                resHeaders = data.body
                                status = data.status
                            }
                            else if (data.type === 'end') {
                                resolved = true
                            }
                        }
                        if (parts.length === 1) {
                            controller.enqueue(parts[0])
                        } else if (parts.length > 1) {
                            const merged = new Uint8Array(totalPartBytes)
                            let offset = 0
                            for (const p of parts) {
                                merged.set(p, offset)
                                offset += p.byteLength
                            }
                            controller.enqueue(merged)
                        }
                        if (!resolved) {
                            await sleep(10)
                        }
                    }
                    controller.close()
                } finally {
                    delete nativeFetchData[fetchId]
                    arg.signal?.removeEventListener('abort', cancelStreamedFetch)
                }
            },
            cancel() {
                cancelStreamedFetch()
            }
        })

        let readableStream = tauriReadableStream
        if (shouldLogFetch && fetchLogEntry !== null) {
            readableStream = pipeFetchLog(fetchLogEntry, tauriReadableStream)
        }

        while (resHeaders === null && !resolved) {
            await sleep(10)
        }

        if (resHeaders === null) {
            resHeaders = {}
        }

        if (error !== '') {
            throw new Error(error)
        }

        const safeStatus = status >= 200 && status <= 599 ? status : 502
        if (fetchLogEntry !== null) {
            fetchLogEntry.status = safeStatus
            fetchLogEntry.success = safeStatus >= 200 && safeStatus < 300
        }

        const safeHeaders = new Headers()
        for (const [hk, hv] of Object.entries(resHeaders)) {
            try {
                if (hk && hv !== undefined && hv !== null) {
                    safeHeaders.set(hk, String(hv))
                }
            } catch {}
        }

        const isNullBodyStatus = safeStatus === 204 || safeStatus === 205 || safeStatus === 304
        return new Response(isNullBodyStatus ? null : readableStream, {
            headers: safeHeaders,
            status: safeStatus
        })


    }
    else if (throughProxy) {
        const useProxyJobWs = isNodeServer
            && arg.interceptor === 'openai_streaming'
            && arg.method === 'POST'
            && useLocalNetworkRoute;
        const nodeProxyAuth = isNodeServer ? await getNodeServerProxyAuth() : null;

        if (useProxyJobWs) {
            try {
                return await fetchViaProxyJobWs(url, {
                    body: realBody,
                    headers,
                    method: arg.method,
                    signal: requestSignal,
                    requestTimeoutMs: arg.requestTimeoutMs,
                    chatId: arg.chatId,
                    fetchLogEntry
                });
            } catch (wsErr) {
                console.warn('[ProxyJobWS] fallback to /proxy2 due to error:', wsErr);
            }
        }

        const r = await fetch(getProxy2Url(), {
            body: realBody as any,
            headers: arg.useRisuTk ? {
                "risu-header": encodeURIComponent(JSON.stringify(headers)),
                "risu-url": encodeURIComponent(url),
                "Content-Type": "application/json",
                "x-risu-tk": "use",
                ...(arg.requestTimeoutMs && { "risu-timeout-ms": Math.max(1, Math.floor(arg.requestTimeoutMs)).toString() }),
                ...(nodeProxyAuth ? { "risu-auth": nodeProxyAuth } : {}),
                ...(DBState?.db?.requestLocation && { "risu-location": DBState.db.requestLocation }),
            } : {
                "risu-header": encodeURIComponent(JSON.stringify(headers)),
                "risu-url": encodeURIComponent(url),
                "Content-Type": "application/json",
                ...(arg.requestTimeoutMs && { "risu-timeout-ms": Math.max(1, Math.floor(arg.requestTimeoutMs)).toString() }),
                ...(nodeProxyAuth ? { "risu-auth": nodeProxyAuth } : {}),
                ...(DBState?.db?.requestLocation && { "risu-location": DBState.db.requestLocation }),
            },
            method: arg.method,
            signal: requestSignal
        })

        return attachFetchLogToResponse(fetchLogEntry, r)
    }
    else {
        const r = await fetch(url, {
            body: realBody as any,
            headers: headers,
            method: arg.method,
            signal: requestSignal,
        })
        return attachFetchLogToResponse(fetchLogEntry, r)
    }
    } finally {
        timeoutSignal.cleanup()
    }
}

/**
 * Converts a ReadableStream of Uint8Array to a text string.
 * 
 * @param {ReadableStream<Uint8Array>} stream - The readable stream to convert.
 * @returns {Promise<string>} A promise that resolves to the text content of the stream.
 */
export function textifyReadableStream(stream: ReadableStream<Uint8Array>) {
    return new Response(stream).text()
}

/**
 * Toggles the fullscreen mode of the document.
 * If the document is currently in fullscreen mode, it exits fullscreen.
 * If the document is not in fullscreen mode, it requests fullscreen with navigation UI hidden.
 */
export function toggleFullscreen() {
    const fullscreenElement = document.fullscreenElement
    fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen({
        navigationUI: "hide"
    })
}

/**
 * Removes non-Latin characters from a string, replaces multiple spaces with a single space, and trims the string.
 * 
 * @param {string} data - The input string to be processed.
 * @returns {string} The processed string with non-Latin characters removed, multiple spaces replaced by a single space, and trimmed.
 */
export function trimNonLatin(data: string) {
    return data.replace(/[^\x00-\x7F]/g, "")
        .replace(/ +/g, ' ')
        .trim()
}

/**
 * A class that provides a blank writer implementation.
 * 
 * This class is used to provide a no-op implementation of a writer, making it compatible with other writer interfaces.
 */
export class BlankWriter {
    constructor() {
    }

    /**
     * Initializes the writer.
     * 
     * This method does nothing and is provided for compatibility with other writer interfaces.
     */
    async init() {
        //do nothing, just to make compatible with other writer
    }

    /**
     * Writes data to the writer.
     * 
     * This method does nothing and is provided for compatibility with other writer interfaces.
     * 
     * @param {string} key - The key associated with the data.
     * @param {Uint8Array|string} data - The data to be written.
     */
    async write(key: string, data: Uint8Array | string) {
        //do nothing, just to make compatible with other writer
    }

    /**
     * Ends the writing process.
     * 
     * This method does nothing and is provided for compatibility with other writer interfaces.
     */
    async end() {
        //do nothing, just to make compatible with other writer
    }
}

export async function loadInternalBackup() {

    const keys = isTauri ? (await readDir('database', { baseDir: BaseDirectory.AppData })).map((v) => {
        return v.name
    }) : (await forageStorage.keysWithPrefix('database/dbbackup-'))
    let internalBackups: string[] = []
    for (const key of keys) {
        if (key.includes('dbbackup-')) {
            internalBackups.push(key)
        }
    }

    const selectOptions = [
        'Cancel',
        ...(internalBackups.map((a) => {
            return (new Date(parseInt(a.replace('database/dbbackup-', '').replace('dbbackup-', '')) * 100)).toLocaleString()
        }))
    ]

    const alertResult = parseInt(
        await alertSelect(selectOptions)
    ) - 1

    if (alertResult === -1) {
        return
    }

    const selectedBackup = internalBackups[alertResult]

    const data = isTauri ? (
        await readFile('database/' + selectedBackup, { baseDir: BaseDirectory.AppData })
    ) : (await forageStorage.getItem(selectedBackup))

    const decoded = await decodeRisuSave(Buffer.from(data) as unknown as Uint8Array)
    setDatabase(decoded.database)
    saveKV.load(decoded.kv)

    alertNormal('Loaded backup')



}

/**
 * A debugging class for performance measurement.
*/

export class PerformanceDebugger {
    kv: { [key: string]: number[] } = {}
    startTime: number
    endTime: number

    /**
     * Starts the timing measurement.
    */
    start() {
        this.startTime = performance.now()
    }

    /**
     * Ends the timing measurement and records the time difference.
     * 
     * @param {string} key - The key to associate with the recorded time.
    */
    endAndRecord(key: string) {
        this.endTime = performance.now()
        if (!this.kv[key]) {
            this.kv[key] = []
        }
        this.kv[key].push(this.endTime - this.startTime)
    }

    /**
     * Ends the timing measurement, records the time difference, and starts a new timing measurement.
     * 
     * @param {string} key - The key to associate with the recorded time.
    */
    endAndRecordAndStart(key: string) {
        this.endAndRecord(key)
        this.start()
    }

    /**
     * Logs the average time for each key to the console.
    */
    log() {
        let table: { [key: string]: number } = {}

        for (const key in this.kv) {
            table[key] = this.kv[key].reduce((a, b) => a + b, 0) / this.kv[key].length
        }


        console.table(table)
    }

    combine(other: PerformanceDebugger) {
        for (const key in other.kv) {
            if (!this.kv[key]) {
                this.kv[key] = []
            }
            this.kv[key].push(...other.kv[key])
        }
    }
}

export function getLanguageCodes() {
    let languageCodes: {
        code: string
        name: string
    }[] = []

    for (let i = 0x41; i <= 0x5A; i++) {
        for (let j = 0x41; j <= 0x5A; j++) {
            languageCodes.push({
                code: String.fromCharCode(i) + String.fromCharCode(j),
                name: ''
            })
        }
    }

    languageCodes = languageCodes.map(v => {
        return {
            code: v.code.toLocaleLowerCase(),
            name: new Intl.DisplayNames([
                DBState.db.language === 'cn' ? 'zh' : DBState.db.language
            ], {
                type: 'language',
                fallback: 'none'
            }).of(v.code)
        }
    }).filter((a) => {
        return a.name
    }).sort((a, b) => a.name.localeCompare(b.name))

    return languageCodes
}

export function getVersionString(): string {
    let versionString = appVer
    if(appSubVer) {
        versionString += '-' + appSubVer
    }
    if (import.meta.env.VITE_RISU_NIGHTLY_BUILD === 'TRUE') {
        versionString = 'Nightly Build ' + import.meta.env.VITE_RISU_BUILD_TIME
    }
    if (window.location.hostname === 'stable.risuai.xyz') {
        versionString += ' (Stable)';
    }
    return versionString
}

export function toGetter<T extends object>(
    getterFn: () => T,
    args?: {
        //blocks this.children from being accessed
        restrictChildren:string[]
    }
): T {

    const dummyTarget = () => { };

    return new Proxy(dummyTarget, {
        get(target, prop, receiver) {

            const realInstance = getterFn();
            
            if (args?.restrictChildren && args.restrictChildren.includes(prop as string)) {
                throw new Error(`Access to property '${String(prop)}' is restricted`);
            }

            if (realInstance === null || realInstance === undefined) {
                return (realInstance as any)[prop];
            }

            const value = Reflect.get(realInstance as object, prop);

            if (typeof value === 'function') {
                return value.bind(realInstance);
            }

            return value;
        },

        set(target, prop, value, receiver) {

            if(args?.restrictChildren && args.restrictChildren.includes(prop as string)) {
                throw new Error(`Access to property '${String(prop)}' is restricted`);
            }
            const realInstance = getterFn();
            return Reflect.set(realInstance as object, prop, value, receiver);
        },

        has(target, prop) {
            const realInstance = getterFn();
            return Reflect.has(realInstance as object, prop);
        },

        ownKeys(target) {
            const realInstance = getterFn();
            return Reflect.ownKeys(realInstance as object);
        },

        construct(target, argArray, newTarget) {
            const realInstance = getterFn() as any;
            return new realInstance(...argArray);
        },

        deleteProperty(target, prop) {
            const realInstance = getterFn();
            return Reflect.deleteProperty(realInstance as object, prop);
        },

        getPrototypeOf() {
            const realInstance = getterFn();
            return Reflect.getPrototypeOf(realInstance as object);
        }
    }) as unknown as T;
}

const countriesWithAiLaw = new Set<string>([

    // EU
    // AI Act
    // https://artificialintelligenceact.eu/
    
    "AT",
    "BE",
    "BG",
    "HR",
    "CY",
    "CZ",
    "DK",
    "EE",
    "FI",
    "FR",
    "DE",
    "EL",
    "GR",
    "HU",
    "IE",
    "IT",
    "LV",
    "LT",
    "LU",
    "MT",
    "NL",
    "PL",
    "PT",
    "RO",
    "SK",
    "SI",
    "ES",
    "SE",

    //China 
    //Measures for Labeling of AI-Generated Synthetic Content
    // 关于印发《人工智能生成合成内容标识办法》的通知 
    // https://www.cac.gov.cn/2025-03/14/c_1743654684782215.htm
    "CN",

    //Although CN Law doesn't apply, just in case
    "HK",
    "MO",

    //TW isn't under mainland china jurisdiction
    //de facto, de jure in TW law, unlike HK and MO,
    //So we don't include it for now
    //"TW", 

    // Republic of Korea
    // AI Basic Act
    // 인공지능 발전과 신뢰 기반 조성 등에 관한 기본법
    // https://www.law.go.kr/%EB%B2%95%EB%A0%B9/%EC%9D%B8%EA%B3%B5%EC%A7%80%EB%8A%A5%20%EB%B0%9C%EC%A0%84%EA%B3%BC%20%EC%8B%A0%EB%A2%B0%20%EA%B8%B0%EB%B0%98%20%EC%A1%B0%EC%84%B1%20%EB%93%B1%EC%97%90%20%EA%B4%80%ED%95%9C%20%EA%B8%B0%EB%B3%B8%EB%B2%95/(20676,20250121)
    "KR",

    // Vietnam
    // Digital Tech Law
    // Luật Công nghệ số
    "VN",

])

export function aiLawApplies(): boolean {

    //TODO: implement actual logic
    //lets now assume it always applies
    //so we don't have legal issues later

    return true
}

export function aiWatermarkingLawApplies(): boolean {

    //TODO: implement actual logic
    //lets now assume it is false for now,
    //becuase very few countries have it for now
    return false
}

export const chatFoldedState = $state<{
    data: null| {
        targetCharacterId: string,
        targetChatId: string,
        targetMessageId: string,
    }
}>({
    data: null
})

//Since its exported, we cannot use $derived here
export let chatFoldedStateMessageIndex = $state({
    index: -1
})

$effect.root(() => {
    $effect(() => {
        if(!chatFoldedState.data){
            return
        }
        const char = DBState.db.characters[selIdState.selId]
        const chat = char.chats[char.chatPage]
        if(chatFoldedState.data.targetCharacterId !== char.chaId){
            chatFoldedState.data = null
        }
        if(chatFoldedState.data.targetChatId !== chat.id){
            chatFoldedState.data = null
        }
    })

    $effect(() => {
        if(chatFoldedState.data === null){
            chatFoldedStateMessageIndex.index = -1
            return
        }
        const char = DBState.db.characters[selIdState.selId]
        const chat = char.chats[char.chatPage]
        const messageIndex = chat.message.findIndex((v) => {
            return chatFoldedState.data?.targetMessageId === v.chatId
        })
        if(messageIndex === -1){
            console.warn('Target message for folding id' + chatFoldedState.data?.targetMessageId + ' not found')
            chatFoldedStateMessageIndex.index = -1
            return
        }
        chatFoldedStateMessageIndex.index = messageIndex
    })
})

export function foldChatToMessage(targetMessageIdOrIndex: string | number) {
    let targetMessageId = ''
    if (typeof targetMessageIdOrIndex === 'number') {
        const char = getCurrentCharacter()
        const chat = char.chats[char.chatPage]
        const message = chat.message[targetMessageIdOrIndex]
        targetMessageId = message.chatId
    }
    else{
        targetMessageId = targetMessageIdOrIndex
    }
    const char = getCurrentCharacter()
    const chat = char.chats[char.chatPage]
    chatFoldedState.data = {
        targetCharacterId: char.chaId,
        targetChatId: chat.id,
        targetMessageId: targetMessageId,
    }
}

export function changeChatTo(IdOrIndex: string | number) {
    let index = -1
    if (typeof IdOrIndex === 'number') {
        index = IdOrIndex
    }

    if (typeof IdOrIndex === 'string') {
        const currentCharacter = getCurrentCharacter()
        index = currentCharacter.chats.findIndex((v) => {
            return v.id === IdOrIndex
        })
    }

    if(index === -1){
        return
    }

    DBState.db.characters[selIdState.selId].chatPage = index
    ReloadGUIPointer.set(Math.random())
}

export function createChatCopyName(originalName: string,type:'Copy'|'Branch'): string {
    let name = originalName.replaceAll(/\(((Copy|Branch)( \d+)?)\)$/g, '').trim()
    let copyIndex = 1
    let newName = `${name} (${type})`
    const char = getCurrentCharacter()
    while (char.chats.find((v) => v.name === newName)) {
        copyIndex++
        newName = `${name} (${type} ${copyIndex})`
    }
    return newName
}
