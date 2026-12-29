<script lang="ts">
    import { getAssetsCacheRevision, ParseMarkdown, risuChatParser } from "src/ts/parser/parser.svelte";
    import { getChatVarRevision } from "src/ts/parser/chatVar.svelte";
    import { type character, type groupChat } from "src/ts/storage/database.svelte";
    import { DBState, moduleBackgroundEmbedding, ReloadGUIPointer, selIdState } from "src/ts/stores.svelte";
    import { isCapacitor } from "src/ts/platform";
    import { onDestroy } from "svelte";

    // End-to-end LRU cache for compiled backgroundHTML across character switches.
    // Avoids re-running risuChatParser(479KB) + parseAdditionalAssets(1,365) +
    // processScriptFull(479KB) + DOMPurify + CSS scoper when returning to a heavy bot!
    const BG_CACHE_MAX = isCapacitor ? 4 : 16
    const BG_CACHE_MAX_CHARS = isCapacitor ? 3 * 1024 * 1024 : 16 * 1024 * 1024
    const bgDomCache = new Map<string, Map<string, string>>()
    const bgDomOrder: [string, string, number][] = []
    let bgDomChars = 0
    const VOLATILE_BG_CBS = /\{\{(?:random|pick|roll|time|date|isotime|isodate|idle_duration|lastmessage|lastcharmessage|lastusermessage|unixtime)/i

    function clearBgDomCache() {
        bgDomCache.clear()
        bgDomOrder.length = 0
        bgDomChars = 0
    }

    function getCachedBg(bucket: string, raw: string): string | undefined {
        return bgDomCache.get(bucket)?.get(raw)
    }

    function setCachedBg(bucket: string, raw: string, md: string) {
        if (md.length > BG_CACHE_MAX_CHARS / 2) return
        let inner = bgDomCache.get(bucket)
        if (!inner) {
            inner = new Map<string, string>()
            bgDomCache.set(bucket, inner)
        }
        const prev = inner.get(raw)
        if (prev !== undefined) {
            bgDomChars -= prev.length
        }
        inner.set(raw, md)
        bgDomChars += md.length
        bgDomOrder.push([bucket, raw, md.length])
        while (bgDomOrder.length > BG_CACHE_MAX || bgDomChars > BG_CACHE_MAX_CHARS) {
            const oldest = bgDomOrder.shift()
            if (!oldest) break
            const [ob, oraw, olen] = oldest
            const oInner = bgDomCache.get(ob)
            if (oInner) {
                const cur = oInner.get(oraw)
                if (cur !== undefined && cur.length === olen) {
                    oInner.delete(oraw)
                    bgDomChars -= cur.length
                    if (oInner.size === 0) bgDomCache.delete(ob)
                }
            }
        }
    }

    const handleTrimMemory = () => {
        clearBgDomCache()
    }
    if (typeof window !== 'undefined') {
        window.addEventListener('risu:trim-memory', handleTrimMemory)
    }

    let backgroundHTML = $derived(DBState.db?.characters?.[selIdState.selId]?.backgroundHTML)
    let currentChar:character|groupChat = $derived(DBState.db?.characters?.[selIdState.selId])
    let renderedMd = $state('')
    let renderSeq = 0
    let pendingRaf = 0

    onDestroy(() => {
        renderSeq++
        if (pendingRaf) {
            cancelAnimationFrame(pendingRaf)
            pendingRaf = 0
        }
        if (typeof window !== 'undefined') {
            window.removeEventListener('risu:trim-memory', handleTrimMemory)
        }
    })

    $effect(() => {
        const selId = selIdState.selId
        const bg = backgroundHTML || ''
        const modBg = $moduleBackgroundEmbedding || ''
        const charRef = currentChar
        // Track ReloadGUIPointer so Lua reloadDisplay() re-evaluates dynamic CBS without
        // unmounting & flashing the stylesheet when the rendered CSS is unchanged.
        const reloadPtr = $ReloadGUIPointer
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
            ? `${charRef?.chaId ?? selId}|${activeChatId}|${getChatVarRevision()}|${getAssetsCacheRevision()}|${window.innerWidth}|${hideAllImages ? 1 : 0}|${returnCSSError ? 1 : 0}|${colorSchemeName}|${reloadPtr}|${charRef?.customscript?.length ?? 0}|${charRef?.triggerscript?.length ?? 0}`
            : ''

        if (canCache) {
            const hit = getCachedBg(cacheBucket, rawCombined)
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
                    setCachedBg(cacheBucket, rawCombined, md)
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