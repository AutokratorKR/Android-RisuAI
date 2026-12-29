<script module lang="ts">
    import { isCapacitor } from "src/ts/platform";
    import { BoundedTwoLevelLruCache } from "src/ts/util/boundedLruCache";

    // End-to-end LRU cache for compiled backgroundHTML across character switches.
    // Module-scoped so it survives remounts and registers only ONE risu:trim-memory listener.
    const BG_CACHE_MAX = isCapacitor ? 8 : 16
    const BG_CACHE_MAX_CHARS = isCapacitor ? 8 * 1024 * 1024 : 16 * 1024 * 1024
    const bgDomCache = new BoundedTwoLevelLruCache<string>(
        BG_CACHE_MAX,
        BG_CACHE_MAX_CHARS,
        (md) => md.length
    )
    const VOLATILE_BG_CBS = /\{\{(?:random|pick|roll|time|date|isotime|isodate|idle_duration|lastmessage|lastcharmessage|lastusermessage|unixtime)/i

    if (typeof window !== 'undefined') {
        window.addEventListener('risu:trim-memory', () => {
            bgDomCache.clear()
        })
    }
</script>

<script lang="ts">
    import { getAssetsCacheFingerprint, ParseMarkdown, risuChatParser } from "src/ts/parser/parser.svelte";
    import { getChatVarRevision } from "src/ts/parser/chatVar.svelte";
    import { type character, type groupChat } from "src/ts/storage/database.svelte";
    import { DBState, moduleBackgroundEmbedding, ReloadGUIPointer, selIdState } from "src/ts/stores.svelte";
    import { onDestroy } from "svelte";

    let backgroundHTML = $derived(DBState.db?.characters?.[selIdState.selId]?.backgroundHTML)
    let currentChar:character|groupChat = $derived(DBState.db?.characters?.[selIdState.selId])
    let renderedMd = $state('')
    let renderSeq = 0
    let pendingRaf = 0
    let lastReloadPtr = $ReloadGUIPointer

    onDestroy(() => {
        renderSeq++
        if (pendingRaf) {
            cancelAnimationFrame(pendingRaf)
            pendingRaf = 0
        }
    })

    $effect(() => {
        const selId = selIdState.selId
        const bg = backgroundHTML || ''
        const modBg = $moduleBackgroundEmbedding || ''
        const charRef = currentChar
        // Track ReloadGUIPointer so Lua reloadDisplay() re-evaluates dynamic CBS without
        // polluting cache buckets with stale reload generations.
        const reloadPtr = $ReloadGUIPointer
        const forceRefresh = reloadPtr !== lastReloadPtr
        lastReloadPtr = reloadPtr
        const hideAllImages = !!DBState.db?.hideAllImages
        const returnCSSError = !!DBState.db?.returnCSSError
        const colorSchemeName = DBState.db?.colorSchemeName ?? ''
        const activeChatId = charRef?.chats?.[charRef?.chatPage]?.id ?? ''

        if (pendingRaf) {
            cancelAnimationFrame(pendingRaf)
            pendingRaf = 0
        }

        if (selId <= -1 || (!bg && !modBg)) {
            renderSeq++
            renderedMd = ''
            return
        }

        const rawCombined = bg + '\n' + modBg
        const canCache = !VOLATILE_BG_CBS.test(rawCombined)
        const cacheBucket = canCache
            ? `${charRef?.chaId ?? selId}|${activeChatId}|${getChatVarRevision()}|${getAssetsCacheFingerprint()}|${window.innerWidth}|${hideAllImages ? 1 : 0}|${returnCSSError ? 1 : 0}|${colorSchemeName}|${charRef?.customscript?.length ?? 0}|${charRef?.triggerscript?.length ?? 0}`
            : ''

        if (canCache && !forceRefresh) {
            const hit = bgDomCache.get(cacheBucket, rawCombined)
            if (hit !== undefined) {
                renderSeq++
                if (hit !== renderedMd) {
                    renderedMd = hit
                }
                return
            }
        }

        const seq = ++renderSeq
        const runCompile = () => {
            pendingRaf = 0
            if (seq !== renderSeq) return
            const combined = risuChatParser(rawCombined, { chara: charRef })
            ParseMarkdown(combined, charRef, 'back').then((md) => {
                if (seq !== renderSeq) return
                if (canCache) {
                    bgDomCache.set(cacheBucket, rawCombined, md)
                }
                if (md !== renderedMd) {
                    renderedMd = md
                }
            }).catch(() => {})
        }

        // For heavy backgroundHTML (>= 16KB), yield 1 animation frame on cold compile so the sidebar
        // closes & chat screen paints immediately on tap instead of freezing the click handler.
        if (rawCombined.length >= 16384 && typeof requestAnimationFrame === 'function') {
            pendingRaf = requestAnimationFrame(runCompile)
        } else {
            runCompile()
        }
    })
</script>

{#if renderedMd}
    <div class="absolute top-0 left-0 w-full h-full">
        {@html renderedMd}
    </div>
{/if}