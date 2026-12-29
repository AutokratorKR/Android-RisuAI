import { get } from "svelte/store";
import { CharEmotion, selectedCharID } from "../stores.svelte";
import { type character, type customscript, type groupChat, getDatabase, getCurrentCharacter, getCurrentChat } from "../storage/database.svelte";
import { downloadFile } from "../globalApi.svelte";
import { alertError, alertNormal } from "../alert";
import { language } from "src/lang";
import { selectSingleFile } from "../util";
import { assetRegex, type CbsConditions, risuChatParser as risuChatParserOrg, type simpleCharacterArgument } from "../parser/parser.svelte";
import { getModuleAssets, getModuleRegexScripts } from "./modules";
import { HypaProcesser } from "./memory/hypamemory";
import { runLuaEditTrigger } from "./scriptings";
import { pluginV2 } from "../plugins/plugins.svelte";
import { runTrigger } from "./triggers";
import { isCapacitor } from "../platform";

const dreg = /{{data}}/g
const randomness = /\|\|\|/g

export type ScriptMode = 'editinput'|'editoutput'|'editprocess'|'editdisplay'

type pScript = {
    script: customscript,
    order: number
    actions: string[]
}

export async function processScript(char:character|groupChat, data:string, mode:ScriptMode, cbsConditions:CbsConditions = {}){
    return (await processScriptFull(char, data, mode, -1, cbsConditions)).data
}

export function exportRegex(s?:customscript[]){
    let db = getDatabase()
    const script = s ?? db.globalscript
    const data = Buffer.from(JSON.stringify({
        type: 'regex',
        data: script
    }), 'utf-8')
    downloadFile(`regexscript_export.json`,data)
    alertNormal(language.successExport)
}

export function exportSingleRegex(script: customscript){
    if(!script) return
    const safeName = (script.comment || 'unnamed_script')
        .trim()
        .replace(/[\\/:*?"<>|]/g, '_')
        .replace(/\s+/g, '_')
        .slice(0, 64) || 'unnamed_script'
    const data = Buffer.from(JSON.stringify({
        type: 'regex',
        data: [script]
    }, null, 2), 'utf-8')
    downloadFile(`${safeName}_regex.json`, data)
    alertNormal(language.successExport)
}

export async function importRegex(o?:customscript[]):Promise<customscript[]>{
    o = o ?? []
    const selectedFile = await selectSingleFile(['json'])
    if(!selectedFile){
        return o
    }
    const filedata = selectedFile.data
    let db = getDatabase()
    try {
        const imported= JSON.parse(Buffer.from(filedata).toString('utf-8'))
        if(imported.type === 'regex' && imported.data){
            const datas:customscript[] = imported.data
            const script = o
            for(const data of datas){
                script.push(data)
            }
            return o
        }
        else{
            alertError("File invaid or corrupted")
        }

    } catch (error) {
        alertError(error)
    }
    return o
}

let bestMatchCache = new Map<string, string>()
const BEST_MATCH_CACHE_MAX = isCapacitor ? 250 : 1000
let processScriptCache = new Map<string, Map<string, string>>()
let processScriptCacheOrder: [string, string, number][] = []
let processScriptCacheCount = 0
let processScriptCacheChars = 0
const PROCESS_SCRIPT_CACHE_MAX_ENTRIES = isCapacitor ? 100 : 300
const PROCESS_SCRIPT_CACHE_MAX_CHARS = (isCapacitor ? 3 : 16) * 1024 * 1024

const COMPILED_REGEX_CACHE_MAX = isCapacitor ? 256 : 512
const compiledRegexCache = new Map<string, RegExp>()

function getCompiledRegex(pattern: string, flags: string): RegExp {
    const key = flags + '\0' + pattern
    let reg = compiledRegexCache.get(key)
    if (reg) {
        reg.lastIndex = 0
        return reg
    }
    reg = new RegExp(pattern, flags)
    compiledRegexCache.set(key, reg)
    if (compiledRegexCache.size > COMPILED_REGEX_CACHE_MAX) {
        const oldest = compiledRegexCache.keys().next().value
        if (oldest !== undefined) compiledRegexCache.delete(oldest)
    }
    return reg
}

// Fast 128-bit non-cryptographic sync hash (four independent 32-bit mixers + length)
// Avoids allocating multi-megabyte concatenated cache key strings for heavy-script bots.
function hashString128(str: string): string {
    let h1 = 0xdeadbeef | 0
    let h2 = 0x41c6ce57 | 0
    let h3 = 0x9e3779b9 | 0
    let h4 = 0x85ebca6b | 0
    const len = str.length
    for (let i = 0; i < len; i++) {
        const ch = str.charCodeAt(i)
        h1 = Math.imul(h1 ^ ch, 2654435761)
        h2 = Math.imul(h2 ^ ch, 1597334677)
        h3 = Math.imul(h3 ^ (ch + i), 2246822519)
        h4 = Math.imul(h4 ^ (ch ^ (i << 1)), 3266489917)
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
    h3 = Math.imul(h3 ^ (h3 >>> 16), 2246822507) ^ Math.imul(h4 ^ (h4 >>> 13), 3266489909)
    h4 = Math.imul(h4 ^ (h4 >>> 16), 2246822507) ^ Math.imul(h3 ^ (h3 >>> 13), 3266489909)
    return `${len}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}:${(h3 >>> 0).toString(36)}:${(h4 >>> 0).toString(36)}`
}

const scriptStaticHashCache = new WeakMap<customscript, {
    inStr: string
    outStr: string
    flag: string | undefined
    ableFlag: boolean | undefined
    hash: string
}>()

function getScriptStaticHash(script: customscript): string {
    const cached = scriptStaticHashCache.get(script)
    if (
        cached &&
        cached.inStr === script.in &&
        cached.outStr === script.out &&
        cached.flag === script.flag &&
        cached.ableFlag === script.ableFlag
    ) {
        return cached.hash
    }
    const hash = hashString128(`${script.in}\0${script.out}\0${script.flag ?? ''}\0${script.ableFlag ? 1 : 0}`)
    scriptStaticHashCache.set(script, {
        inStr: script.in,
        outStr: script.out,
        flag: script.flag,
        ableFlag: script.ableFlag,
        hash,
    })
    return hash
}

const preparedOutCache = new WeakMap<customscript, { rawOut: string; noEndNl: boolean; prepared: string }>()

function getPreparedOutScript(script: customscript, noEndNl: boolean): string {
    const cached = preparedOutCache.get(script)
    if (cached && cached.rawOut === script.out && cached.noEndNl === noEndNl) {
        return cached.prepared
    }
    let outScript = script.out.replaceAll("$n", "\n").replace(dreg, "$&")
    if (outScript.endsWith('>') && !noEndNl) {
        outScript += '\n'
    }
    preparedOutCache.set(script, { rawOut: script.out, noEndNl, prepared: outScript })
    return outScript
}

function generateScriptCacheBucket(scripts: customscript[], mode: ScriptMode, chatID = -1, cbsConditions: CbsConditions = {}) {
    let key = `${mode}|${chatID}|${cbsConditions.firstmsg ? 1 : 0}|${cbsConditions.chatRole ?? ''}`
    for (const script of scripts) {
        if(script.type !== mode){
            continue
        }
        if (script.flag?.includes('<cbs>')) {
            const parsedIn = risuChatParser(script.in, { chatID: chatID, cbsConditions })
            key += '|' + hashString128(`${parsedIn}\0${script.out}\0${script.flag ?? ''}\0${script.ableFlag ? 1 : 0}`)
        } else {
            key += '|' + getScriptStaticHash(script)
        }
    }
    return key
}

function cacheScript(bucket:string, inputData:string, result:string){
    if (result.length > PROCESS_SCRIPT_CACHE_MAX_CHARS / 2) {
        return
    }
    let inner = processScriptCache.get(bucket)
    if (!inner) {
        inner = new Map<string, string>()
        processScriptCache.set(bucket, inner)
    }
    const prev = inner.get(inputData)
    if (prev !== undefined) {
        processScriptCacheChars -= prev.length
        processScriptCacheCount--
    }
    inner.set(inputData, result)
    processScriptCacheChars += result.length
    processScriptCacheCount++
    processScriptCacheOrder.push([bucket, inputData, result.length])

    while (processScriptCacheCount > PROCESS_SCRIPT_CACHE_MAX_ENTRIES || processScriptCacheChars > PROCESS_SCRIPT_CACHE_MAX_CHARS){
        const oldest = processScriptCacheOrder.shift()
        if (!oldest) break
        const [ob, ok, olen] = oldest
        const oInner = processScriptCache.get(ob)
        if (!oInner) continue
        const cur = oInner.get(ok)
        if (cur !== undefined && cur.length === olen) {
            oInner.delete(ok)
            processScriptCacheChars -= cur.length
            processScriptCacheCount--
            if (oInner.size === 0) processScriptCache.delete(ob)
        }
    }
}

function getScriptCache(bucket:string, inputData:string){
    const inner = processScriptCache.get(bucket)
    if (!inner) return undefined
    return inner.get(inputData)
}

export function resetScriptCache(){
    processScriptCache = new Map()
    processScriptCacheOrder = []
    processScriptCacheCount = 0
    processScriptCacheChars = 0
}

export function trimScriptCaches(aggressive: boolean = false){
    resetScriptCache()
    bestMatchCache.clear()
    if (aggressive) {
        compiledRegexCache.clear()
    }
}

const MAX_SCRIPT_CBS_PASSES = 5

function parseScriptCBS(text: string, chatID: number, cbsConditions: CbsConditions): string {
    let current = text
    for (let pass = 0; pass < MAX_SCRIPT_CBS_PASSES; pass++) {
        const next = risuChatParser(current, { chatID, cbsConditions })
        if (next === current || (!next.includes('{') && !next.includes('<'))) {
            return next
        }
        current = next
    }
    return current
}

export async function processScriptFull(char:character|groupChat|simpleCharacterArgument, data:string, mode:ScriptMode, chatID = -1, cbsConditions:CbsConditions = {}){
    let db = getDatabase()
    let emoChanged = false
    data = await runLuaEditTrigger(char, mode, data, { index:chatID })

    if(mode === 'editdisplay'){
        const currentChar = getCurrentCharacter()
        if(currentChar.type !== 'group'){
            try{
                const perf = performance.now()
                const d = await runTrigger(currentChar, 'display', {
                    chat: getCurrentChat(),
                    displayMode: true,
                    displayData: data
                })
    
                data = d?.displayData ?? data
                console.log('Trigger time', performance.now() - perf)
            }
            catch(e){
                console.error(e)
            }
        }
    }

    if(pluginV2[mode].size > 0){
        for(const plugin of pluginV2[mode]){
            const res = await plugin(data)
            if(res !== null && res !== undefined){
                data = res
            }
        }
    }

    data = parseScriptCBS(data, chatID, cbsConditions)
    const initialData = data
    const scripts = (db.presetRegex ?? []).concat(char.customscript).concat(getModuleRegexScripts())
    const cacheBucket = generateScriptCacheBucket(scripts, mode, chatID, cbsConditions)
    const cached = getScriptCache(cacheBucket, initialData)
    if(cached !== undefined){
        return {data: cached, emoChanged: false}
    }
    
    if(scripts.length === 0 && !db.dynamicAssets){
        cacheScript(cacheBucket, initialData, data)
        return {data, emoChanged}
    }
    function executeScript(pscript:pScript){
        const script = pscript.script
        
        if(script.in === ''){
            return
        }

        if(script.type === mode){
            const rawOut = script.out
            const hasAtAction = rawOut.startsWith('@@')
            const isMoveAction =
                rawOut.startsWith('@@move_top') ||
                rawOut.startsWith('@@move_bottom') ||
                pscript.actions.includes('move_top') ||
                pscript.actions.includes('move_bottom')

            let flag = 'g'
            if(script.ableFlag){
                flag = script.flag || 'g'
            }
            if(isMoveAction){
                flag = flag.replace('g', '') //temperary fix
            }
            //remove unsupported flag
            flag = flag.trim().replace(/[^dgimsuvy]/g, '')

            //remove repeated flags
            flag = flag.split('').filter((v, i, a) => a.indexOf(v) === i).join('')
            
            if(flag.length === 0){
                flag = 'u'
            }

            let input = script.in
            if(pscript.actions.includes('cbs')){
                input = risuChatParser(input, { chatID: chatID, cbsConditions })
            }

            const reg = getCompiledRegex(input, flag)
            if(hasAtAction || pscript.actions.length > 0){
                if(reg.test(data)){
                    const outScript = getPreparedOutScript(script, pscript.actions.includes('no_end_nl'))
                    if(outScript.startsWith('@@emo ')){
                        const emoName = script.out.substring(6).trim()
                        let charemotions = get(CharEmotion)
                        let tempEmotion = charemotions[char.chaId]
                        if(!tempEmotion){
                            tempEmotion = []
                        }
                        if(tempEmotion.length > 4){
                            tempEmotion.splice(0, 1)
                        }
                        if(char.type !== 'simple'){
                            for(const emo of char.emotionImages){
                                if(emo[0] === emoName){
                                    const emos:[string, string,number] = [emo[0], emo[1], Date.now()]
                                    tempEmotion.push(emos)
                                    charemotions[char.chaId] = tempEmotion
                                    CharEmotion.set(charemotions)
                                    emoChanged = true
                                    break
                                }
                            }
                        }
                    }
                    else if((outScript.startsWith('@@inject') || pscript.actions.includes('inject')) && chatID !== -1){
                        const selchar = db.characters[get(selectedCharID)]
                        selchar.chats[selchar.chatPage].message[chatID].data = data
                        const replaced = data.replace(reg, "")
                        if(replaced !== data){
                            data = parseScriptCBS(replaced, chatID, cbsConditions)
                        }
                    }
                    else if(
                        outScript.startsWith('@@move_top') || outScript.startsWith('@@move_bottom') ||
                        pscript.actions.includes('move_top') || pscript.actions.includes('move_bottom')
                    ){
                        const beforeMove = data
                        const isGlobal = flag.includes('g')
                        const matchAll = isGlobal ? data.matchAll(reg) : [data.match(reg)]
                        data = data.replace(reg, "")
                        for(const matched of matchAll){
                            if(matched){
                                const inData = matched[0]
                                let out = outScript.replace('@@move_top ', '').replace('@@move_bottom ', '')
                                    .replace(/(?<!\$)\$[0-9]+/g, (v)=>{
                                        const index = parseInt(v.substring(1))
                                        if(index < matched.length){
                                            return matched[index]
                                        }
                                        return v
                                    })
                                    .replace(/\$\&/g, inData)
                                    .replace(/(?<!\$)\$<([^>]+)>/g, (v) => {
                                        const groupName = parseInt(v.substring(2, v.length - 1))
                                        if(matched.groups && matched.groups[groupName]){
                                            return matched.groups[groupName]
                                        }
                                        return v
                                    })
                                if(outScript.startsWith('@@move_top') || pscript.actions.includes('move_top')){
                                    data = out + '\n' +data
                                }
                                else{
                                    data = data + '\n' + out
                                }
                            }
                        }
                        if(data !== beforeMove){
                            data = parseScriptCBS(data, chatID, cbsConditions)
                        }
                    }
                    else{
                        const replaced = data.replace(reg, outScript)
                        //only re-run the CBS parser when the script actually changed the text
                        if(replaced !== data){
                            data = parseScriptCBS(replaced, chatID, cbsConditions)
                        }
                    }
                }
                else{
                    if((rawOut.startsWith('@@repeat_back') || pscript.actions.includes('repeat_back'))  && chatID !== -1){
                        const outScript = getPreparedOutScript(script, pscript.actions.includes('no_end_nl'))
                        const v = outScript.split(' ', 2)[1]
                        const selchar = db.characters[get(selectedCharID)]
                        const chat = selchar.chats[selchar.chatPage]
                        let lastChat = chat.fmIndex === -1 ? selchar.firstMessage : selchar.alternateGreetings[chat.fmIndex]
                        let pointer = chatID - 1
                        while(pointer >= 0){
                            if(chat.message[pointer].role === chat.message[chatID].role){
                                lastChat = chat.message[pointer].data
                                break
                            }
                            pointer--
                        }

                        const r = lastChat.match(reg)
                        const beforeRepeat = data
                        if(!v){
                            if(r?.[0]){
                                data = data + r[0]
                            }
                        }
                        else if(r?.[0]){
                            switch(v){
                                case 'end':
                                    data = data + r[0]
                                    break
                                case 'start':
                                    data = r[0] + data
                                    break
                                case 'end_nl':
                                    data = data + "\n" + r[0]
                                    break
                                case 'start_nl':
                                    data = r[0] + "\n" + data
                                    break
                            }

                        }
                        if(data !== beforeRepeat){
                            data = parseScriptCBS(data, chatID, cbsConditions)
                        }
                    }
                }
            }
            else{
                if(reg.test(data)){
                    reg.lastIndex = 0
                    const outScript = getPreparedOutScript(script, pscript.actions.includes('no_end_nl'))
                    const replaced = data.replace(reg, outScript)
                    //only re-run the CBS parser when the script actually changed the text
                    if(replaced !== data){
                        data = parseScriptCBS(replaced, chatID, cbsConditions)
                    }
                }
            }
        }
    }

    let parsedScripts:pScript[] = []
    let orderChanged = false
    for (const script of scripts){
        if(script.ableFlag && script.flag?.includes('<')){
            const rregex = /<(.+?)>/g
            const scriptData = { ...script }
            let order = 0
            const actions:string[] = []
            scriptData.flag = scriptData.flag?.replace(rregex, (v:string, p1:string) => {
                const meta = p1.split(',').map((v) => v.trim())
                for(const m of meta){
                    if(m.startsWith('order ')){
                        order = parseInt(m.substring(6))
                        orderChanged = true
                    }
                    else{
                        actions.push(m)
                    }
                }

                return ''
            })
            parsedScripts.push({
                script: scriptData,
                order,
                actions
            })
            continue
        }
        parsedScripts.push({
            script,
            order: 0,
            actions: []
        })
    }

    if(orderChanged){
        parsedScripts.sort((a, b) => b.order - a.order) //sort by order
    }
    for (const script of parsedScripts){
        try {
            executeScript(script)            
        } catch (error) {
            console.error(error)
        }
    }

    

    if(db.dynamicAssets && (char.type === 'simple' || char.type === 'character') && char.additionalAssets && char.additionalAssets.length > 0){
        if((!db.dynamicAssetsEditDisplay && mode === 'editdisplay')
            || mode === 'editinput' || mode === 'editprocess'){
            cacheScript(cacheBucket, initialData, data)
            return {data, emoChanged}
        }
        const assetNames = char.additionalAssets.map((v) => v[0])

        const moduleAssets = getModuleAssets()
        if(moduleAssets.length > 0){
            for(const asset of moduleAssets){
                assetNames.push(asset[0])
            }
        }

        const processer = new HypaProcesser()
        //embed the asset names only when a tag needs a new match, so a reply without one never touches the embedding model
        let assetsEmbedded = false
        const matches = data.matchAll(assetRegex)

        for(const match of matches){
            const type = match[1]
            const assetName = match[2]
            const cacheKey = char.chaId + '::' + assetName
            if(type !== 'emotion' && type !== 'source'){
                if(bestMatchCache.has(cacheKey)){
                    data = data.replaceAll(match[0], `{{${type}::${bestMatchCache.get(cacheKey)}}}`)
                }
                else if(!assetNames.includes(assetName)){
                    if(!assetsEmbedded){
                        await processer.addText(assetNames)
                        assetsEmbedded = true
                    }
                    const searched = await processer.similaritySearch(assetName)
                    const bestMatch = searched[0]
                    if(bestMatch){
                        data = data.replaceAll(match[0], `{{${type}::${bestMatch}}}`)
                        bestMatchCache.set(cacheKey, bestMatch)
                        if (bestMatchCache.size > BEST_MATCH_CACHE_MAX) {
                            const oldestKey = bestMatchCache.keys().next().value
                            if (oldestKey !== undefined) bestMatchCache.delete(oldestKey)
                        }
                    }
                }
            }
        }
    }

    cacheScript(cacheBucket, initialData, data)

    return {data, emoChanged}
}


const rgx = /(?:{{|<)(.+?)(?:}}|>)/gm
export const risuChatParser = risuChatParserOrg
