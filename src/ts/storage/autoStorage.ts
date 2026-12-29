import localforage from "localforage"
import { replaceDbResources } from "../globalApi.svelte"
import { isCapacitor, isNodeServer } from "src/ts/platform"
import { NodeStorage } from "./nodeStorage"
import { OpfsStorage } from "./opfsStorage"
import { CapacitorSqliteStorage } from "./capacitorSqliteStorage"
import { sharedTextEncoder } from "./binaryUtils"
import { getRisuNativePlugin } from "../capacitorBridge"
import { LoadingStatusState } from "../stores.svelte"
import { alertError, alertInput, alertSelect, alertStore } from "../alert"
import { getDatabase, type Database } from "./database.svelte"
import { AccountStorage } from "./accountStorage"
import { decodeRisuSave, encodeRisuSave } from "./risuSave";
import { saveKV } from "./saveKV";
import { language } from "src/lang"
import { isSionywActive } from "../sionyw"

export class AutoStorage{
    isAccount:boolean = false

    realStorage:LocalForage|NodeStorage|OpfsStorage|AccountStorage|CapacitorSqliteStorage
    private initPromise: Promise<void> | null = null

    get isCapacitorSqlite(): boolean {
        return !this.isAccount && this.realStorage instanceof CapacitorSqliteStorage
    }

    async setItem(key:string, value:Uint8Array):Promise<string|null> {
        await this.Init()
        if(this.isAccount){
            return await (this.realStorage as AccountStorage).setItem(key, value)
        }
        await this.realStorage.setItem(key, value)
        return null
    }
    async setItemChunks(key:string, chunks:Uint8Array[]):Promise<string|null> {
        await this.Init()
        if (!this.isAccount && this.realStorage instanceof CapacitorSqliteStorage) {
            await this.realStorage.setItemChunks(key, chunks)
            return null
        }
        let total = 0
        for (const c of chunks) total += c.byteLength
        const merged = new Uint8Array(total)
        let offset = 0
        for (const c of chunks) {
            merged.set(c, offset)
            offset += c.byteLength
        }
        return await this.setItem(key, merged)
    }
    async setItemsBatch(entries: { key: string; value: Uint8Array }[]): Promise<void> {
        await this.Init()
        if (!entries || entries.length === 0) return
        if (this.realStorage instanceof CapacitorSqliteStorage) {
            await this.realStorage.setItemsBatch(entries)
            return
        }
        for (const entry of entries) {
            await this.setItem(entry.key, entry.value)
        }
    }
    async getItem(key:string):Promise<Buffer> {
        await this.Init()
        return await this.realStorage.getItem(key)

    }
    async keys():Promise<string[]>{
        await this.Init()
        return await this.realStorage.keys()

    }
    async keysWithPrefix(prefix: string): Promise<string[]> {
        await this.Init()
        if (this.realStorage instanceof CapacitorSqliteStorage) {
            return await this.realStorage.keysWithPrefix(prefix)
        }
        const all = await this.realStorage.keys()
        return all.filter((k) => k.startsWith(prefix))
    }
    async listKeysWithSizes(prefix: string = ""): Promise<{ key: string; size: number }[] | null> {
        await this.Init()
        if (this.realStorage instanceof CapacitorSqliteStorage) {
            return await this.realStorage.listKeysWithSizes(prefix)
        }
        return null
    }
    async copyItem(fromKey: string, toKey: string): Promise<boolean> {
        await this.Init()
        if (this.realStorage instanceof CapacitorSqliteStorage) {
            return await this.realStorage.copyItem(fromKey, toKey)
        }
        return false
    }
    async removeItem(key:string){
        await this.Init()
        return await this.realStorage.removeItem(key)
    }

    async checkAccountSync(){
        if(this.isAccount){
            return true
        }

        const syncMode = localStorage.getItem('dosync')
        if(syncMode === 'avoid'){
            return false
        }

        const accountState = localStorage.getItem('accountst')
        if(accountState === 'able'){
            localStorage.setItem('accountst', 'able')
            this.realStorage = new AccountStorage()
            this.isAccount = true
            return false
        }

        const shouldSync = syncMode === 'sync' || getDatabase().account?.useSync
        if(shouldSync){
            const db = getDatabase({ snapshot: true })
            const keys = (await this.realStorage.keys()).filter((key) => {
                return key !== 'database/database.bin'
                    && !key.startsWith('coldstorage/')
                    && !key.startsWith('coldstorage_')
            })
            let i = 0;
            const accountStorage = new AccountStorage()

            let a:Buffer | null = null
            try {
                a = await accountStorage.getItem('database/database.bin')
            } catch (error) {
                alertError(error)
                return false
            }
            if(a){
                const sel = await alertSelect([language.loadDataFromAccount, language.saveCurrentDataToAccount, language.cancelAccountSync])
                if(sel === "0"){
                    this.realStorage = accountStorage
                    alertStore.set({
                        type: "none",
                        msg: ""
                    })
                    localStorage.setItem('accountst', 'able')
                    if(!isSionywActive()){
                        // a sionyw login has no legacy token; a fallback copy could later shadow it
                        localStorage.setItem('fallbackRisuToken',JSON.stringify(db.account))
                    }
                    this.isAccount = true
                    return true
                }
                else if(sel === "2"){
                    localStorage.setItem('dosync', 'avoid')
                    if(db?.account){
                        db.account.useSync = false
                    }
                    return false
                }
            }

            const confirm = await alertInput(`to overwrite your data, type "RISUAI"`)
            if(confirm !== "RISUAI"){
                localStorage.setItem('dosync', 'avoid')
                return false
            }

            const {
                collectColdStorageBackupPayloads,
                replaceColdStoragePayloadResources,
                setAccountColdStorageItem
            } = await import("../process/coldstorage.svelte")
            const coldStoragePayloads = await collectColdStorageBackupPayloads(db)
            const unavailableColdStorageCount = coldStoragePayloads.missingKeys.length + coldStoragePayloads.invalidKeys.length
            if(unavailableColdStorageCount > 0){
                alertError(`Failed to migrate ${unavailableColdStorageCount} cold storage item(s) to account sync because they are missing or invalid.`)
                return false
            }

            let replaced:{[key:string]:string} = {}
            try {
                for(const key of keys){
                    alertStore.set({
                        type: "wait",
                        msg: `Migrating your data...(${i}/${keys.length})`
                    })
                    const rkey = await accountStorage.setItem(key,await this.realStorage.getItem(key))
                    if(rkey !== key){
                        replaced[key] = rkey
                    }
                    i += 1
                }
            } catch (error) {
                alertError(error)
                return false
            }

            const failedColdKeys:string[] = []
            for(let coldIndex = 0; coldIndex < coldStoragePayloads.payloads.length; coldIndex++){
                const payload = coldStoragePayloads.payloads[coldIndex]
                alertStore.set({
                    type: "wait",
                    msg: `Migrating cold storage data...(${coldIndex + 1}/${coldStoragePayloads.payloads.length})`
                })
                const rewrittenPayload = replaceColdStoragePayloadResources(payload.value, replaced)
                if(!await setAccountColdStorageItem(payload.key, rewrittenPayload)){
                    failedColdKeys.push(payload.key)
                }
            }
            if(failedColdKeys.length > 0){
                alertError(`Failed to migrate ${failedColdKeys.length} cold storage item(s) to account sync.`)
                return false
            }

            const dba = replaceDbResources(db, replaced)
            const comp = await encodeRisuSave(dba, { compression: true, kv: saveKV })
            //try decoding
            try {
                const z:Database = (await decodeRisuSave(comp)).database
                if(!z.formatversion){
                    throw new Error('Encoded account database is invalid.')
                }
                await accountStorage.setItem('database/database.bin', comp)
            } catch (error) {
                alertError(error)
                return false
            }
            this.realStorage = accountStorage
            alertStore.set({
                type: "none",
                msg: ""
            })

            localStorage.setItem('accountst', 'able')
            if(!isSionywActive()){
                // a sionyw login has no legacy token; a fallback copy could later shadow it
                localStorage.setItem('fallbackRisuToken',JSON.stringify(db.account))
            }
            this.isAccount = true
            await localforage.clear()
            return true
        }
        return false
    }

    private async toMigrationBytes(raw: unknown): Promise<Uint8Array | null> {
        if (raw == null) return null
        if (raw instanceof Uint8Array) return raw
        if (raw instanceof ArrayBuffer) return new Uint8Array(raw)
        if (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(raw)) {
            return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
        }
        if (typeof Blob !== "undefined" && raw instanceof Blob) {
            return new Uint8Array(await raw.arrayBuffer())
        }
        if (typeof raw === "string") {
            return sharedTextEncoder.encode(raw)
        }
        return sharedTextEncoder.encode(JSON.stringify(raw))
    }

    /**
     * One-time upgrade safety pass: migrates any legacy OPFS `coldstorage_<uuid>.json` files
     * written by older Android WebView builds into native SQLite `coldstorage/<uuid>` keys.
     */
    private async migrateOpfsColdStorageToSqlite(sqlite: CapacitorSqliteStorage): Promise<void> {
        const OPFS_COLD_FLAG = "risu_opfs_cold_migrated_v1"
        if (localStorage.getItem(OPFS_COLD_FLAG) === "true") {
            return
        }
        try {
            if (!navigator?.storage?.getDirectory) {
                localStorage.setItem(OPFS_COLD_FLAG, "true")
                return
            }
            const opfs = await navigator.storage.getDirectory() as any
            if (typeof opfs?.entries !== "function") {
                localStorage.setItem(OPFS_COLD_FLAG, "true")
                return
            }
            const toMigrate: { fileName: string; key: string }[] = []
            for await (const [name, handle] of opfs.entries()) {
                if (handle?.kind === "file" && typeof name === "string" && name.startsWith("coldstorage_") && name.endsWith(".json")) {
                    const uuid = name.slice("coldstorage_".length, -".json".length)
                    if (uuid) {
                        toMigrate.push({ fileName: name, key: "coldstorage/" + uuid })
                    }
                }
            }
            for (const item of toMigrate) {
                if (await sqlite.hasItem(item.key)) continue
                const fh = await opfs.getFileHandle(item.fileName)
                const file = await fh.getFile()
                const bytes = new Uint8Array(await file.arrayBuffer())
                if (bytes.byteLength > 0) {
                    await sqlite.setItem(item.key, bytes)
                }
            }
            localStorage.setItem(OPFS_COLD_FLAG, "true")
        } catch (err) {
            console.warn("[CapacitorSqlite] OPFS coldstorage migration skipped:", err)
        }
    }

    /**
     * Zero-loss automatic migration from legacy WebView IndexedDB (localforage) or OPFS
     * into Android Native SQLite WAL storage.
     * Legacy storage is NEVER cleared unless every key writes cleanly AND
     * database/database.bin passes byte-length & header verification.
     */
    private async migrateForageToSqlite(sqlite: CapacitorSqliteStorage): Promise<boolean> {
        const MIGRATED_FLAG = "risu_sqlite_migrated_v1"
        let wroteMainDb = false
        try {
            if (localStorage.getItem(MIGRATED_FLAG) === "true") {
                await this.migrateOpfsColdStorageToSqlite(sqlite)
                return true
            }

            // If SQLite already holds a live database.bin (e.g., localStorage cleared),
            // never overwrite newer SQLite data with stale IndexedDB data.
            if (await sqlite.hasItem("database/database.bin")) {
                await this.migrateOpfsColdStorageToSqlite(sqlite)
                localStorage.setItem(MIGRATED_FLAG, "true")
                return true
            }

            const useLegacyOpfs = localStorage.getItem("opfs_flag!") === "able"
                && !!window.navigator?.storage?.getDirectory
                && typeof FileSystemFileHandle !== "undefined"
                && typeof FileSystemFileHandle.prototype?.createWritable === "function"
            const legacyForage = localforage.createInstance({ name: "risuai" })
            const legacySource: { keys: () => Promise<string[]>; getItem: (k: string) => Promise<unknown> } = useLegacyOpfs
                ? new OpfsStorage()
                : legacyForage
            const legacyKeys = await legacySource.keys()
            if (!legacyKeys || legacyKeys.length === 0) {
                await this.migrateOpfsColdStorageToSqlite(sqlite)
                localStorage.setItem(MIGRATED_FLAG, "true")
                return true
            }

            // Keep newest 5 backups during migration (skip excess ancient backups for speed)
            const backupKeys = legacyKeys
                .filter((k) => k.startsWith("database/dbbackup-"))
                .sort((a, b) => {
                    const ta = parseInt(a.slice(18, -4)) || 0
                    const tb = parseInt(b.slice(18, -4)) || 0
                    return tb - ta
                })
                .slice(0, 5)
            const backupKeepSet = new Set(backupKeys)

            const nonDbKeys: string[] = []
            let hasMainDb = false
            for (const key of legacyKeys) {
                if (key === "migrated" || key === "denied_opfs") continue
                if (key === "database/database.bin") {
                    hasMainDb = true
                    continue
                }
                if (key.startsWith("database/dbbackup-") && !backupKeepSet.has(key)) {
                    continue
                }
                nonDbKeys.push(key)
            }

            // Always write database/database.bin LAST so an interrupted migration cleanly resumes
            const orderedKeys = hasMainDb ? [...nonDbKeys, "database/database.bin"] : nonDbKeys
            const total = orderedKeys.length
            let expectedDbBytes = -1
            let expectedDbHeader: Uint8Array | null = null

            for (let idx = 0; idx < total; idx++) {
                const key = orderedKeys[idx]
                if (idx === 0 || idx === total - 1 || idx % 5 === 0) {
                    LoadingStatusState.text = `SQLite DB 최적화 마이그레이션 중... (${idx + 1}/${total})`
                }
                const raw = await legacySource.getItem(key)
                const bytes = await this.toMigrationBytes(raw)
                if (!bytes) continue
                if (key === "database/database.bin") {
                    expectedDbBytes = bytes.byteLength
                    expectedDbHeader = bytes.slice(0, Math.min(16, bytes.byteLength))
                    wroteMainDb = true
                }
                await sqlite.setItem(key, bytes)
            }

            // Strict byte-length & header verification before finalizing
            if (expectedDbBytes >= 0) {
                const verified = await sqlite.getItem("database/database.bin")
                if (!verified || verified.byteLength !== expectedDbBytes) {
                    throw new Error(
                        `SQLite migration verification mismatch (expected ${expectedDbBytes}, got ${verified?.byteLength ?? -1})`
                    )
                }
                if (expectedDbHeader) {
                    for (let h = 0; h < expectedDbHeader.length; h++) {
                        if (verified[h] !== expectedDbHeader[h]) {
                            throw new Error(`SQLite migration header byte mismatch at offset ${h}`)
                        }
                    }
                }
            }

            await this.migrateOpfsColdStorageToSqlite(sqlite)
            localStorage.setItem(MIGRATED_FLAG, "true")
            LoadingStatusState.text = "SQLite DB 마이그레이션 완료! 정리 중..."

            // Reclaim duplicate IndexedDB space after verified migration
            if (!useLegacyOpfs) {
                try {
                    await legacyForage.clear()
                } catch (cleanErr) {
                    console.warn("[CapacitorSqlite] legacy localforage clear warning:", cleanErr)
                }
            }
            try {
                const blockCache = localforage.createInstance({ name: "risuSaveCache" })
                await blockCache.clear()
            } catch {}

            return true
        } catch (err) {
            if (wroteMainDb) {
                // Remove unverified database.bin so next boot doesn't falsely assume SQLite migration succeeded
                try {
                    await sqlite.removeItem("database/database.bin")
                } catch {}
            }
            console.error("[CapacitorSqlite] Migration failed; keeping legacy storage intact:", err)
            return false
        }
    }

    async Init(){
        if (this.realStorage) {
            return
        }
        if (this.initPromise) {
            await this.initPromise
            return
        }
        this.initPromise = this.doInit()
        try {
            await this.initPromise
        } finally {
            this.initPromise = null
        }
    }

    private async doInit(){
        if(!this.realStorage){
            if(localStorage.getItem('accountst') === 'able'){
                this.realStorage = new AccountStorage()
                this.isAccount = true
                return
            }
            if(isNodeServer){
                console.log("using node storage")
                this.realStorage = new NodeStorage()
                return
            }
            if(isCapacitor && getRisuNativePlugin()){
                const sqlite = new CapacitorSqliteStorage()
                const migrated = await this.migrateForageToSqlite(sqlite)
                if (migrated) {
                    console.log("using capacitor native sqlite storage (WAL)")
                    this.realStorage = sqlite
                    return
                }
                console.warn("falling back to legacy localforage storage")
            }
            else if(window.navigator?.storage?.getDirectory &&
                    FileSystemFileHandle?.prototype?.createWritable &&
                    localStorage.getItem('opfs_flag!') === "able"){
                console.log("using opfs storage")

                const forage = localforage.createInstance({
                    name: "risuai"
                })

                const i = await forage.getItem("database/database.bin")

                if((!i) || (await forage.getItem("migrated"))){
                    this.realStorage = new OpfsStorage()
                    return
                }
                else if(!(await forage.getItem("denied_opfs"))){
                    console.log("migrating")
                    const keys = await forage.keys()
                    let i = 0;
                    const opfs = new OpfsStorage()
                    for(const key of keys){
                        alertStore.set({
                            type: "wait",
                            msg: `Migrating your data...(${i}/${keys.length})`
                        })
                        await opfs.setItem(key,await forage.getItem(key))
                        i += 1
                    }
                    this.realStorage = opfs
                    alertStore.set({
                        type: "none",
                        msg: ""
                    })
                    await forage.setItem("migrated", true)
                    return
                }
            }
            console.log("using forage storage")
            this.realStorage = localforage.createInstance({
                name: "risuai"
            })
        }
    }

    listItem = this.keys
}
