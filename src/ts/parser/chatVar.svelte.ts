import { get } from 'svelte/store'
import { DBState, selectedCharID } from '../stores.svelte'
import { parseKeyValue } from '../util'
import { getCurrentCharacter, getCurrentChat } from '../storage/database.svelte'

let chatVarRevisionCounter = 0

export function getChatVarRevision(): number {
    return chatVarRevisionCounter
}

export function bumpChatVarRevision(): void {
    chatVarRevisionCounter++
}

const DEFAULT_VAR_CACHE_MAX = 32
const defaultVarMapCache = new Map<string, Map<string, string>>()

function getDefaultVarMap(raw: string | undefined): Map<string, string> | null {
    if (!raw) return null
    let map = defaultVarMapCache.get(raw)
    if (map) return map
    map = new Map<string, string>()
    const pairs = parseKeyValue(raw)
    for (let i = 0; i < pairs.length; i++) {
        const pair = pairs[i]
        if (pair && !map.has(pair[0])) {
            map.set(pair[0], pair[1])
        }
    }
    defaultVarMapCache.set(raw, map)
    if (defaultVarMapCache.size > DEFAULT_VAR_CACHE_MAX) {
        const oldest = defaultVarMapCache.keys().next().value
        if (oldest !== undefined) defaultVarMapCache.delete(oldest)
    }
    return map
}

export function getChatVar(key:string): string {
    const selectedChar = get(selectedCharID)
    const char = DBState.db.characters[selectedChar]
    if(!char){
        return 'null'
    }
    const chat = char.chats[char.chatPage]
    chat.scriptstate ??= {}
    const state = (chat.scriptstate['$' + key])
    if(state === undefined || state === null){
        const charMap = getDefaultVarMap(char.defaultVariables)
        if (charMap) {
            const v = charMap.get(key)
            if (v !== undefined) return v
        }
        const tplMap = getDefaultVarMap(DBState.db.templateDefaultVariables)
        if (tplMap) {
            const v = tplMap.get(key)
            if (v !== undefined) return v
        }
        return 'null'
    }
    return state.toString()
}

export function setChatVar(key:string, value:string): boolean {
    const selectedChar = get(selectedCharID)
    const chat = DBState.db.characters[selectedChar].chats[DBState.db.characters[selectedChar].chatPage]
    chat.scriptstate ??= {}

    const stateKey = '$' + key
    if(chat.scriptstate[stateKey] === value){
        return false
    }

    chat.scriptstate[stateKey] = value
    chatVarRevisionCounter++
    return true
}

export function getGLChatVar(key:string): string {
    console.log('getGLChatVar', key)
    const chat = getCurrentChat()
    return chat?.GLGlobalVariables?.[key]
}

export function setGLChatVar(key:string, value:string) {
    console.log('setGLChatVar', key, value)
    const chat = getCurrentChat()
    if(chat){
        console.log('setGLChatVar', key, value, chat.GLGlobalVariables)
        chat.GLGlobalVariables ??= {}
        chat.GLGlobalVariables[key] = value
        chatVarRevisionCounter++
    }
}

export function getGlobalChatVar(key:string): string {
    const vt = getGLChatVar(key)
    if(vt !== 'null' && vt){
        return vt
    }
    return DBState.db.globalChatVariables[key] ?? 'null'
}

export function setGlobalChatVar(key:string, value:string) {
    if(getCurrentChat()?.useLocallySetGlobalVariables){
        setGLChatVar(key, value)
        return
    }
    else if(getGLChatVar(key) !== undefined){
        delete getCurrentChat().GLGlobalVariables[key]
    }
    DBState.db.globalChatVariables[key] = value
    chatVarRevisionCounter++
}

export function isLocallyHandledGlobalChatVar(key:string): boolean {
    return !!getGLChatVar(key)
}

export function removeLocallyHandledGlobalChatVar(key:string): boolean {
    if(getGLChatVar(key) !== undefined){
        delete getCurrentChat().GLGlobalVariables[key]
        chatVarRevisionCounter++
        return true
    }
    return false
}