import { language } from "src/lang"
import { alertClear, alertConfirm, alertError, alertModuleSelect, alertNormal, alertStore, alertWait } from "../alert"
import { getCurrentCharacter, getCurrentChat, getDatabase, setCurrentCharacter, setDatabase, type customscript, type loreBook, type triggerscript } from "../storage/database.svelte"
import { AppendableBuffer, downloadFile, forageStorage, LocalWriter, readImage, saveAsset, saveAssetsBatch, VirtualWriter } from "../globalApi.svelte"
import { checkPersonaBinded, selectFileByDom, sleep } from "../util"
import { v4 } from "uuid"
import { convertExternalLorebook } from "./lorebook.svelte"
import { compressImage } from '../media'
import { decodeRPack, encodeRPack } from "../rpack/rpack_js"
import { DBState, HideIconStore, moduleBackgroundEmbedding, ReloadChatPointer, ReloadGUIPointer, selIdState } from "../stores.svelte"
import {get} from "svelte/store"
import { convertCharacterToModule, convertModuleToCharacter } from "../interchangeability"
import { exportCharacterCard, importCharacterProcess } from "../characterCards"
import { isCapacitor } from "../platform"

export interface MCPModule{
    url: string
}

export interface RisuModule{
    name: string
    description: string
    lorebook?: loreBook[]
    regex?: customscript[]
    cjs?: string
    trigger?: triggerscript[]
    id: string
    lowLevelAccess?: boolean
    hideIcon?: boolean
    backgroundEmbedding?:string
    assets?:[string,string,string][]
    namespace?:string
    customModuleToggle?:string
    mcp?:MCPModule
    icon?:string
}

export async function exportModule(module:RisuModule, arg:{
    alertEnd?:boolean
} = {}){
    const alertEnd = arg.alertEnd ?? true

    const char = convertModuleToCharacter(module)
    if(!char.image){
        const res = await fetch('/none.webp')
        const data = new Uint8Array(await res.arrayBuffer())
        char.image = await saveAsset(data)
        char.extentions ??= {}
        char.extentions['moduleNoneImage'] = true
    }
    const writer = new LocalWriter()
    await writer.init(module.name + '.module', ['charx'])
    await exportCharacterCard(char, 'charx', {
        spec: 'v3',
        writer
    })
    if(alertEnd){
        alertNormal(language.successExport)
    }
}

export async function exportModuleLegacy(module:RisuModule, arg:{
    alertEnd?:boolean
    saveData?:boolean
} = {}){
    const alertEnd = arg.alertEnd ?? true
    const saveData = arg.saveData ?? true
    const apb = new AppendableBuffer()
    const writeLength = (len:number) => {
        const lenbuf = Buffer.alloc(4)
        lenbuf.writeUInt32LE(len, 0)
        apb.append(lenbuf)
    }
    const writeByte = (byte:number) => {
        //byte is 0-255
        const buf = Buffer.alloc(1)
        buf.writeUInt8(byte, 0)
        apb.append(buf)
    }

    const assets = module.assets ?? []
    module = safeStructuredClone(module)
    module.assets ??= []
    module.assets = module.assets.map((asset) => {
        return [asset[0], '', asset[2]] as [string,string,string]
    })

    const mainbuf = await encodeRPack(Buffer.from(JSON.stringify({
        module: module,
        type: 'risuModule'
    }, null, 2), 'utf-8'))

    writeByte(111) //magic number
    writeByte(0) //version
    writeLength(mainbuf.length)
    apb.append(mainbuf)

    for(let i=0;i<assets.length;i++){
        const asset = assets[i]
        writeByte(1) //mark as asset
        alertStore.set({
            type: 'wait',
            msg: `Loading... (Adding Assets ${i} / ${assets.length})`
        })
        let rData = await readImage(asset[1])
        if(!rData){
            rData = new Uint8Array(0) //blank buffer
        }
        let encoded = await encodeRPack(Buffer.from(await compressImage(rData)))
        writeLength(encoded.length)
        apb.append(encoded)
    }

    writeByte(0) //end of file

    if(saveData){
        await downloadFile(module.name + '.risum', apb.buffer)
    }
    if(alertEnd){
        alertNormal(language.successExport)
    }

    return apb.buffer
}

export async function readModule(source:Buffer|File, arg:{
    confirmLowLevelAccess?:boolean
} = {}):Promise<RisuModule> {
    const confirmLowLevelAccess = arg.confirmLowLevelAccess ?? true
    const readChunkBytes = isCapacitor ? 2 * 1024 * 1024 : 4 * 1024 * 1024
    let pos = 0
    let chunk:Uint8Array = source instanceof File ? new Uint8Array(0) : source
    let chunkStart = 0

    const readData = async (len:number) => {
        if(source instanceof File && pos + len > chunkStart + chunk.length){
            chunk = new Uint8Array(await source.slice(pos, pos + Math.max(len, readChunkBytes)).arrayBuffer())
            chunkStart = pos
        }
        const data = chunk.subarray(pos - chunkStart, pos - chunkStart + len)
        if(data.length < len){
            throw new RangeError("Unexpected end of module data")
        }
        pos += len
        return data
    }
    const readByte = async () => {
        return (await readData(1))[0]
    }
    const readLength = async () => {
        const data = await readData(4)
        return new DataView(data.buffer, data.byteOffset, 4).getUint32(0, true)
    }

    if(await readByte() !== 111){
        console.error("Invalid magic number")
        alertError(language.errors.noData)
        return
    }
    if(await readByte() !== 0){ //Version check
        console.error("Invalid version")
        alertError(language.errors.noData)
        return
    }

    const mainLen = await readLength()
    const mainData = await readData(mainLen)
    const main:{
        type:'risuModule'
        module:RisuModule
    } = JSON.parse(Buffer.from(await decodeRPack(mainData)).toString())

    if(main.type !== 'risuModule'){
        console.error("Invalid module type")
        alertError(language.errors.noData)
        return
    }

    let module = main.module

    const maxConcurrentAssetSaves = isCapacitor ? 3 : 10
    const retryDelayMs = 5000
    const maxRetries = 3
    const totalAssets = module.assets?.length ?? 0
    let completed = 0

    type AssetTask = {
        index: number
        offset: number
        length: number
        data?: Uint8Array
    }

    const readAssetData = async (task: AssetTask) => {
        if (source instanceof File) {
            return new Uint8Array(await source.slice(task.offset, task.offset + task.length).arrayBuffer())
        }
        return source.subarray(task.offset, task.offset + task.length)
    }

    const runAssetTasks = async (tasks: AsyncIterable<AssetTask> | AssetTask[]) => {
        const useCapacitorBatch = isCapacitor && forageStorage.isCapacitorSqlite
        if (useCapacitorBatch) {
            const BATCH_MAX_ITEMS = 24
            const BATCH_MAX_BYTES = 3 * 1024 * 1024
            const BATCH_SINGLE_ITEM_LIMIT = 512 * 1024
            const failed: AssetTask[] = []
            let pendingTasks: AssetTask[] = []
            let pendingEntries: { data: Uint8Array }[] = []
            let pendingBytes = 0
            let lastAlertAt = 0

            const updateProgress = (force = false) => {
                const now = Date.now()
                if (force || now - lastAlertAt >= 120 || completed >= totalAssets) {
                    lastAlertAt = now
                    alertWait(`Loading... (Adding Assets ${completed} / ${totalAssets})`)
                }
            }

            const flushBatch = async () => {
                if (pendingTasks.length === 0) return
                const tasksToSave = pendingTasks
                const entriesToSave = pendingEntries
                pendingTasks = []
                pendingEntries = []
                pendingBytes = 0
                try {
                    const savedPaths = await saveAssetsBatch(entriesToSave)
                    for (let i = 0; i < tasksToSave.length; i++) {
                        const task = tasksToSave[i]
                        if (!module.assets?.[task.index]) {
                            throw new Error(`Missing asset metadata for index ${task.index}`)
                        }
                        module.assets[task.index][1] = savedPaths[i]
                    }
                    completed += tasksToSave.length
                } catch {
                    for (const task of tasksToSave) {
                        failed.push({ index: task.index, offset: task.offset, length: task.length })
                    }
                } finally {
                    updateProgress(true)
                }
            }

            for await (const task of tasks) {
                try {
                    const decoded = await decodeRPack(task.data ?? await readAssetData(task))
                    // Release raw encoded chunk reference immediately after decoding
                    task.data = undefined
                    if (!module.assets?.[task.index]) {
                        throw new Error(`Missing asset metadata for index ${task.index}`)
                    }
                    if (decoded.byteLength > BATCH_SINGLE_ITEM_LIMIT) {
                        await flushBatch()
                        module.assets[task.index][1] = await saveAsset(decoded)
                        completed += 1
                        updateProgress()
                    } else {
                        pendingTasks.push(task)
                        pendingEntries.push({ data: decoded })
                        pendingBytes += decoded.byteLength
                        if (pendingTasks.length >= BATCH_MAX_ITEMS || pendingBytes >= BATCH_MAX_BYTES) {
                            await flushBatch()
                        }
                    }
                } catch {
                    failed.push({ index: task.index, offset: task.offset, length: task.length })
                    updateProgress()
                }
            }
            await flushBatch()
            return failed
        }

        const inFlight = new Set<Promise<void>>()
        const failed: AssetTask[] = []
        const runTask = (task: AssetTask) => {
            const promise = (async () => {
                try {
                    const decoded = await decodeRPack(task.data ?? await readAssetData(task))
                    if (!module.assets?.[task.index]) {
                        throw new Error(`Missing asset metadata for index ${task.index}`)
                    }
                    module.assets[task.index][1] = await saveAsset(decoded)
                    completed += 1
                } catch (error) {
                    // Keep only the position, or the data pins its whole read chunk until the retry
                    failed.push({ index: task.index, offset: task.offset, length: task.length })
                } finally {
                    alertWait(`Loading... (Adding Assets ${completed} / ${totalAssets})`)
                }
            })()
            inFlight.add(promise)
            promise.finally(() => inFlight.delete(promise))
        }

        try {
            for await (const task of tasks) {
                while (inFlight.size >= maxConcurrentAssetSaves) {
                    await Promise.race(inFlight)
                }
                runTask(task)
            }
        } finally {
            await Promise.all(inFlight)
        }
        return failed
    }

    let invalidMark = false
    async function* readAssetTasks(): AsyncGenerator<AssetTask> {
        let index = 0
        while(true){
            const mark = await readByte()
            if(mark === 0){
                return
            }
            if(mark !== 1){
                invalidMark = true
                return
            }
            const length = await readLength()
            const offset = pos
            yield {
                index: index++,
                offset,
                length,
                data: await readData(length)
            }
        }
    }

    try {
        let failed = await runAssetTasks(readAssetTasks())
        let retryCount = 0
        while (failed.length > 0 && retryCount < maxRetries) {
            await sleep(retryDelayMs)
            retryCount += 1
            failed = await runAssetTasks(failed)
        }
        if (failed.length > 0) {
            throw new Error(`Failed to save ${failed.length} assets`)
        }
    } finally {
        alertClear()
    }

    if(invalidMark){
        alertError(language.errors.noData)
        return
    }

    module.id = v4()
    delete module.mcp
    if(confirmLowLevelAccess && module.lowLevelAccess && !(await alertConfirm(language.lowLevelAccessConfirm))){
        module.lowLevelAccess = false
    }
    return module
}

async function importSingleModuleFile(f: File): Promise<{ ok: boolean, name?: string, skipped?: boolean, error?: string }> {
    const lowerName = f.name.toLowerCase()
    if(lowerName.endsWith('.charx')){
        try {
            const char = await importCharacterProcess({
                name: f.name,
                data: f,
                returnCharacter: true
            })
            if(!char || typeof char === 'number'){
                return { ok: false, error: language.errors.noData }
            }
            const module = convertCharacterToModule(char)
            DBState.db.modules.push(module)
            return { ok: true, name: module.name || f.name }
        } catch (error) {
            console.error(error)
            return { ok: false, error: language.errors.noData }
        }
    }
    if(lowerName.endsWith('.risum')){
        try {
            const module = await readModule(f)
            if(!module){
                return { ok: false, skipped: true }
            }
            DBState.db.modules.push(module)
            return { ok: true, name: module.name || f.name }
        } catch (error) {
            console.error(error)
            return { ok: false, error: language.errors.noData }
        }
    }
    try {
        const importData = JSON.parse(await f.text())
        if(importData.type === 'risuModule'){
            if(
                (!importData.name)
                || (!importData.id)
            ){
                return { ok: false, error: language.errors.noData }
            }
            importData.id = v4()
            delete importData.mcp

            if(importData.lowLevelAccess){
                const conf = await alertConfirm(`${importData.name}: ${language.lowLevelAccessConfirm}`)
                if(!conf){
                    return { ok: false, skipped: true }
                }
            }
            DBState.db.modules.push(importData)
            return { ok: true, name: importData.name }
        }
        // importData.type === 'risu' in conflict with HypaV3 preset exports
        // difference: record vs. array
        if(importData.type === 'risu' && importData.data && Array.isArray(importData.data)){
            const lores:loreBook[] = importData.data
            const importedModule = {
                name: importData.name || 'Imported Lorebook',
                description: importData.description || 'Converted from risu lorebook',
                lorebook: lores,
                id: v4()
            }
            DBState.db.modules.push(importedModule)
            return { ok: true, name: importedModule.name }
        }
        if(importData.entries){
            const lores:loreBook[] = convertExternalLorebook(importData.entries)
            const importedModule = {
                name: importData.name || 'Imported Lorebook',
                description: importData.description || 'Converted from external lorebook',
                lorebook: lores,
                id: v4()
            }
            DBState.db.modules.push(importedModule)
            return { ok: true, name: importedModule.name }
        }
        if(importData.type === 'regex' && importData.data){
            const regexs:customscript[] = importData.data
            const importedModule = {
                name: importData.name || 'Imported Regex',
                description: importData.description || 'Converted from risu regex',
                regex: regexs,
                id: v4()
            }
            DBState.db.modules.push(importedModule)
            return { ok: true, name: importedModule.name }
        }
    } catch (error) {
        console.error(error)
    }

    return { ok: false, error: language.errors.noData }
}

export async function importModule(){
    const files = await selectFileByDom(['json', 'lorebook', 'risum', 'charx'], 'multiple')
    if(!files || files.length === 0){
        return
    }

    if(files.length === 1){
        const res = await importSingleModuleFile(files[0])
        if(res.ok){
            DBState.db.modules = DBState.db.modules
            refreshModules()
            alertNormal(language.successImport)
        }
        else if(!res.skipped){
            alertError(res.error || language.errors.noData)
        }
        return
    }

    const succeeded: string[] = []
    const failed: string[] = []
    const skipped: string[] = []

    for(let i = 0; i < files.length; i++){
        const f = files[i]
        alertWait(`모듈 설치 중... (${i + 1}/${files.length})\n${f.name}`)
        const res = await importSingleModuleFile(f)
        if(res.ok){
            succeeded.push(res.name || f.name)
        }
        else if(res.skipped){
            skipped.push(f.name)
        }
        else{
            failed.push(f.name)
        }
    }

    alertClear()
    DBState.db.modules = DBState.db.modules
    refreshModules()

    if(failed.length === 0 && skipped.length === 0){
        alertNormal(`${succeeded.length}개의 모듈을 설치했습니다.`)
    }
    else {
        const parts: string[] = []
        parts.push(`설치 완료: ${succeeded.length}개`)
        if(skipped.length > 0){
            parts.push(`건너뜀: ${skipped.length}개`)
        }
        if(failed.length > 0){
            parts.push(`실패: ${failed.length}개 (${failed.join(', ')})`)
        }
        if(succeeded.length > 0){
            alertNormal(parts.join('\n'))
        }
        else{
            alertError(parts.join('\n'))
        }
    }
}

function getModuleById(id:string){
    const db = getDatabase()
    for(let i=0;i<db.modules.length;i++){
        if(db.modules[i].id === id){
            return db.modules[i]
        }
    }

    if(id === '$embedded'){
        const persona = checkPersonaBinded()
        if(persona && persona.embeddedModule){
            return persona.embeddedModule
        }
    }
    return null
}

function getModuleByIds(ids:string[]){
    const db = getDatabase()
    const idSet = new Set(ids)
    const modules = db.modules.filter(m => 
        idSet.has(m.id) || (m.namespace && idSet.has(m.namespace))
    )
    return deduplicateModuleById(modules)
}

function deduplicateModuleById(modules:RisuModule[]){
    let ids:string[] = []
    let newModules:RisuModule[] = []
    for(let i=0;i<modules.length;i++){
        if(ids.includes(modules[i].id)){
            continue
        }
        ids.push(modules[i].id)
        newModules.push(modules[i])
    }
    return newModules
}

let lastModules = ''
let lastModuleData:RisuModule[] = []
export function getModules(){
    const currentChat = getCurrentChat()
    const character = getCurrentCharacter()
    const persona = checkPersonaBinded()
    const db = getDatabase()
    let ids = db.enabledModules ?? []
    if (currentChat){
        ids = ids.concat(currentChat.modules ?? [])
    }
    if(character && character.modules){
        ids = ids.concat(character.modules)
    }
    if(persona && persona.embeddedModule){
        ids = ids.concat([persona.embeddedModule?.id])
    }
    if(db.moduleIntergration){
        const intList = db.moduleIntergration.split(',').map((s) => s.trim())
        ids = ids.concat(intList)
    }
    const idsJoined = ids.join('-')
    if(lastModules === idsJoined){
        return lastModuleData
    }

    let modules:RisuModule[] = getModuleByIds(ids)
    lastModules = idsJoined
    lastModuleData = modules
    return modules

}


export function getModuleLorebooks() {
    const modules = getModules()
    let lorebooks: loreBook[] = []
    for (const module of modules) {
        if(!module){
            continue
        }
        if (module.lorebook) {
            lorebooks = lorebooks.concat(module.lorebook)
        }
    }
    return lorebooks
}

let cachedModuleAssetsSource: RisuModule[] | null = null
let cachedModuleAssetsRefs: (([string, string, string][] | undefined))[] = []
let cachedModuleAssetsLens: number[] = []
let cachedModuleAssetsResult: [string, string, string][] = []

export function getModuleAssets() {
    const modules = getModules()
    let hit = cachedModuleAssetsSource === modules && cachedModuleAssetsRefs.length === modules.length
    if (hit) {
        for (let i = 0; i < modules.length; i++) {
            const a = modules[i]?.assets
            if (a !== cachedModuleAssetsRefs[i] || (a ? a.length : -1) !== cachedModuleAssetsLens[i]) {
                hit = false
                break
            }
        }
    }
    if (hit) {
        return cachedModuleAssetsResult
    }
    let total = 0
    for (let i = 0; i < modules.length; i++) {
        const a = modules[i]?.assets
        if (a) {
            total += a.length
        }
    }
    const assets: [string, string, string][] = new Array(total)
    const refs: (([string, string, string][] | undefined))[] = new Array(modules.length)
    const lens: number[] = new Array(modules.length)
    let offset = 0
    for (let i = 0; i < modules.length; i++) {
        const a = modules[i]?.assets
        refs[i] = a
        lens[i] = a ? a.length : -1
        if (a) {
            for (let j = 0; j < a.length; j++) {
                assets[offset++] = a[j]
            }
        }
    }
    cachedModuleAssetsSource = modules
    cachedModuleAssetsRefs = refs
    cachedModuleAssetsLens = lens
    cachedModuleAssetsResult = assets
    return assets
}


export function getModuleTriggers() {
    const modules = getModules()
    let triggers: triggerscript[] = []
    for (const module of modules) {
        if(!module){
            continue
        }
        if (module.trigger) {
            triggers = triggers.concat(module.trigger.map((t) => {
                t.lowLevelAccess = module.lowLevelAccess
                return t
            }))
        }
    }
    return triggers
}

export function getModuleRegexScripts() {
    const modules = getModules()
    let customscripts: customscript[] = []
    for (const module of modules) {
        if(!module){
            continue
        }
        if (module.regex) {
            customscripts = customscripts.concat(module.regex)
        }
    }
    return customscripts
}

export function getModuleToggles() {
    const modules = getModules()
    let costomModuleToggles: string = ''
    for (const module of modules) {
        if(!module){
            continue
        }
        if (module.customModuleToggle) {
            costomModuleToggles += '\n' + module.customModuleToggle + '\n'
        }
    }
    return costomModuleToggles
}

export function getModuleMcps() {
    const modules = getModules()

    return modules.map((v) => v.mcp?.url).filter((v) => v)
}

export async function applyModule() {
    const sel = await alertModuleSelect()
    if (!sel) {
        return
    }

    const module = safeStructuredClone(getModuleById(sel))
    if (!module) {
        return
    }

    const currentChar = getCurrentCharacter()
    if (!currentChar) {
        return
    }
    if(currentChar.type === 'group'){
        return
    }

    if (module.lorebook) {
        for (const lore of module.lorebook) {
            currentChar.globalLore.push(lore)
        }
    }
    if (module.regex) {
        for (const regex of module.regex) {
            currentChar.customscript.push(regex)
        }
    }
    if (module.trigger) {
        for (const trigger of module.trigger) {
            currentChar.triggerscript.push(trigger)
        }
    }

    setCurrentCharacter(currentChar)

    alertNormal(language.successApplyModule)
}

let lastModuleIds:string = ''
let lastModuleCharId:number = -999

export function moduleUpdate(){


    const m = getModules()

    const ids = m.map((m) => m.id).join('-')
    const currentCharId = selIdState.selId
    const charChanged = lastModuleCharId !== currentCharId
    lastModuleCharId = currentCharId
    
    let moduleHideIcon = false
    let backgroundEmbedding = ''
    m.forEach((module) => {
        if(!module){
            return
        }

        if(module.hideIcon){
            moduleHideIcon = true
        }
        if(module.backgroundEmbedding){
            backgroundEmbedding += '\n' + module.backgroundEmbedding + '\n'
        }
    })

    if(backgroundEmbedding){
        moduleBackgroundEmbedding.set(backgroundEmbedding)
    }
    HideIconStore.set(getCurrentCharacter()?.hideChatIcon || moduleHideIcon)

    if(charChanged){
        ReloadChatPointer.set({})
    }

    if(lastModuleIds !== ids){
        lastModuleIds = ids
        // Only trigger global GUI reload + script cache wipe when modules change on the SAME character
        // (e.g., user toggled a module). Switching characters already mounts fresh Chat/BackgroundDom
        // views, and processScriptCache keys already include charId + active script hashes!
        if(!charChanged){
            ReloadGUIPointer.set(get(ReloadGUIPointer) + 1)
        }
    }
}

export function refreshModules(){
    lastModules = ''
    lastModuleData = []
}
