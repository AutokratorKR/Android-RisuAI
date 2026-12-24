<script lang="ts">
    import { ParseMarkdown, risuChatParser } from "src/ts/parser/parser.svelte";
    import { type character, type groupChat } from "src/ts/storage/database.svelte";
    import { DBState } from 'src/ts/stores.svelte';
    import { moduleBackgroundEmbedding, ReloadGUIPointer, selIdState } from "src/ts/stores.svelte";

    let backgroundHTML = $derived(DBState.db?.characters?.[selIdState.selId]?.backgroundHTML)
    let currentChar:character|groupChat = $derived(DBState.db?.characters?.[selIdState.selId])
    let renderedMd = $state('')
    let renderSeq = 0

    $effect(() => {
        const selId = selIdState.selId
        const bg = backgroundHTML || ''
        const modBg = $moduleBackgroundEmbedding || ''
        const charRef = currentChar
        // Track ReloadGUIPointer so Lua reloadDisplay() re-evaluates dynamic CBS without
        // unmounting & flashing the stylesheet when the rendered CSS is unchanged.
        const _reload = $ReloadGUIPointer
        void _reload

        if (selId <= -1 || (!bg && !modBg)) {
            renderSeq++
            renderedMd = ''
            return
        }

        const seq = ++renderSeq
        const combined = risuChatParser(bg + '\n' + modBg, { chara: charRef })
        ParseMarkdown(combined, charRef, 'back').then((md) => {
            if (seq !== renderSeq) return
            if (md !== renderedMd) {
                renderedMd = md
            }
        }).catch(() => {})
    })
</script>

{#if renderedMd}
    <div class="absolute top-0 left-0 w-full h-full">
        {@html renderedMd}
    </div>
{/if}