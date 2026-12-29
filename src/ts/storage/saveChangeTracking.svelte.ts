import { untrack } from "svelte"
import type { toSaveType } from "./risuSave"

/**
 * Registers the effects that mark the root settings and the selected character dirty for saveDb.
 * Must be called inside an effect root.
 *
 * The parts are tracked by separate effects, so that a streaming update of the current chat
 * only re-runs the current chat effect (d):
 * (a) root-level keys
 * (b) the selected character, except its chats (and reloadKeys, which is bumped on every streaming chunk)
 * (c) the chats array of the selected character and every chat except the current one: marks all chats dirty
 * (d) the current chat and reloadKeys: marks only the current chat dirty
 * Every effect marks the selected character dirty and calls onChange, as the single effect did before.
 * When the selection changes to no character, (b) still calls onChange (only (b), so a deselect
 * schedules one save, not three), as the single effect did: deleting a non-selected character ends
 * by deselecting, and the full-encoder-reload flag it sets is only picked up by a save.
 */
/**
 * Own string keys of a $state proxy. Unlike for...in / Object.keys, this does not read the value
 * signal of every key (the proxy's getOwnPropertyDescriptor trap does), so only key additions and
 * removals are tracked.
 */
/**
 * Zero-allocation deep reactive dependency reader for Svelte 5 $state proxies.
 * Subscribes to the exact same signals as `$state.snapshot(value)` without allocating
 * a throwaway deep clone of multi-megabyte characters, modules, lorebooks, or plugins.
 */
export function trackDeep(value: any, seen?: WeakSet<object>): void {
    if (!value || typeof value !== 'object') {
        return
    }
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof Date || value instanceof RegExp) {
        return
    }
    const visited = seen ?? new WeakSet<object>()
    if (visited.has(value)) {
        return
    }
    visited.add(value)
    if (Array.isArray(value)) {
        const len = value.length
        for (let i = 0; i < len; i++) {
            trackDeep(value[i], visited)
        }
        return
    }
    for (const key in value) {
        if (Object.prototype.hasOwnProperty.call(value, key)) {
            trackDeep(value[key], visited)
        }
    }
}

function ownKeys(obj: any): string[] {
    if (!obj || typeof obj !== 'object') {
        return []
    }
    return Reflect.ownKeys(obj).filter((key): key is string => typeof key === 'string')
}

export function registerSaveChangeTracking(arg: {
    tracker: toSaveType
    getDb: () => any
    getSelectedIndex: () => number
    onChange: () => void
}) {
    const { tracker, getDb, getSelectedIndex, onChange } = arg
    tracker.allChats ??= []

    function markCharacterDirty(chaId: string) {
        if (tracker.character[0] !== chaId) {
            tracker.character.unshift(chaId)
        }
    }
    function markChatDirty(chaId: string, chatId: string) {
        if (tracker.chat[0]?.[0] !== chaId || tracker.chat[0]?.[1] !== chatId) {
            tracker.chat.unshift([chaId, chatId])
        }
    }
    function markAllChatsDirty(chaId: string) {
        if (!tracker.allChats.includes(chaId)) {
            tracker.allChats.push(chaId)
        }
    }

    // (a) root-level keys
    $effect(() => {
        const db = getDb()
        for (const key of ownKeys(db)) {
            if (
                key !== 'characters' && key !== 'botPresets' && key !== 'modules' &&
                key !== 'loadouts' && key !== 'plugins' && key !== 'pluginCustomStorage'
            ) {
                trackDeep(db[key])
            }
        }
        untrack(() => {
            const character = getDb()?.characters?.[getSelectedIndex()]
            if (character) {
                markCharacterDirty(character.chaId)
            }
        })
        onChange()
    })
    // (b1) selected character core fields (desc, firstMessage, etc. — isolated from heavy lore/scripts/assets/chats)
    $effect(() => {
        const character = getDb()?.characters?.[getSelectedIndex()]
        if (!character) {
            // Nothing to mark dirty, but the selection changed to no character: still schedule a save
            onChange()
            return
        }
        for (const key of ownKeys(character)) {
            if (
                key !== 'chats' &&
                key !== 'reloadKeys' &&
                key !== 'globalLore' &&
                key !== 'customscript' &&
                key !== 'triggerscript' &&
                key !== 'additionalAssets' &&
                key !== 'emotionImages' &&
                key !== 'ccAssets'
            ) {
                trackDeep(character[key])
            }
        }
        untrack(() => {
            markCharacterDirty(character.chaId)
        })
        onChange()
    })
    // (b2) selected character global lorebook (isolated so lorebook edits never clone desc/scripts/assets/chats)
    $effect(() => {
        const character = getDb()?.characters?.[getSelectedIndex()]
        if (!character || !('globalLore' in character)) {
            return
        }
        trackDeep(character.globalLore)
        untrack(() => {
            markCharacterDirty(character.chaId)
        })
        onChange()
    })
    // (b3) selected character regex & Lua trigger scripts
    $effect(() => {
        const character = getDb()?.characters?.[getSelectedIndex()]
        if (!character) {
            return
        }
        let tracked = false
        if ('customscript' in character) {
            trackDeep(character.customscript)
            tracked = true
        }
        if ('triggerscript' in character) {
            trackDeep(character.triggerscript)
            tracked = true
        }
        if (!tracked) {
            return
        }
        untrack(() => {
            markCharacterDirty(character.chaId)
        })
        onChange()
    })
    // (b4) selected character assets & emotion images
    $effect(() => {
        const character = getDb()?.characters?.[getSelectedIndex()]
        if (!character) {
            return
        }
        let tracked = false
        if ('additionalAssets' in character) {
            trackDeep(character.additionalAssets)
            tracked = true
        }
        if ('emotionImages' in character) {
            trackDeep(character.emotionImages)
            tracked = true
        }
        if ('ccAssets' in character) {
            trackDeep(character.ccAssets)
            tracked = true
        }
        if (!tracked) {
            return
        }
        untrack(() => {
            markCharacterDirty(character.chaId)
        })
        onChange()
    })
    // (c) the chats array of the selected character and every chat except the current one
    $effect(() => {
        const character = getDb()?.characters?.[getSelectedIndex()]
        if (!character) {
            return
        }
        const chats = character.chats
        const chatPage = character.chatPage
        if (Array.isArray(chats)) {
            const length = chats.length
            for (let i = 0; i < length; i++) {
                if (i !== chatPage) {
                    trackDeep(chats[i])
                }
            }
        }
        else {
            trackDeep(chats)
        }
        untrack(() => {
            markCharacterDirty(character.chaId)
            markAllChatsDirty(character.chaId)
        })
        onChange()
    })
    // (d) the current chat
    $effect(() => {
        const character = getDb()?.characters?.[getSelectedIndex()]
        if (!character) {
            return
        }
        character.reloadKeys
        const currentChat = character.chats?.[character.chatPage]
        trackDeep(currentChat)
        untrack(() => {
            markCharacterDirty(character.chaId)
            if (currentChat) {
                markChatDirty(character.chaId, currentChat.id)
            }
        })
        onChange()
    })
}
