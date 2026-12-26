<script lang="ts">
    import { CircleCheckIcon, GripVerticalIcon, Waypoints, XIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import { moduleUpdate, refreshModules, type RisuModule } from "src/ts/process/modules";
    
    import { DBState, ReloadGUIPointer } from 'src/ts/stores.svelte';
    import { selectedCharID } from "src/ts/stores.svelte";
    import { SettingsMenuIndex, settingsOpen } from "src/ts/stores.svelte";
    import { longPressSortable, reorderList } from "src/ts/gui/longPressReorder";

    interface Props {
        close?: any;
        alertMode?: boolean;
    }

    let { close = (i:string) => {}, alertMode = false }: Props = $props();
    let moduleSearch = $state('')
    let isDragging = $state(false)

    let filteredModules = $derived.by(() => {
        const query = moduleSearch.trim().toLowerCase()
        const list = DBState.db.modules ?? []
        const result: { module: RisuModule; origIndex: number }[] = []
        for (let idx = 0; idx < list.length; idx++) {
            const m = list[idx]
            if (!m) continue
            if (!query || (m.name ?? '').toLowerCase().includes(query)) {
                result.push({ module: m, origIndex: idx })
            }
        }
        return result
    })

    let canReorder = $derived(!alertMode && moduleSearch.trim() === '' && (DBState.db.modules?.length ?? 0) > 1)

    function reorderModules(fromIndex: number, toIndex: number) {
        const next = reorderList(DBState.db.modules, fromIndex, toIndex)
        if (!next) return
        DBState.db.modules = next
        refreshModules()
        moduleUpdate()
        $ReloadGUIPointer += 1
    }

</script>


<div class="absolute w-full h-full z-40 bg-black/50 flex justify-center items-center">
    <div class="bg-darkbg p-4 break-any rounded-md flex flex-col max-w-3xl w-full max-h-full overflow-y-auto">
        <div class="flex items-center text-textcolor">
            <h2 class="mt-0 mb-0 text-lg">{language.modules}</h2>
            <div class="grow flex justify-end">
                <button class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer items-center" onclick={() => {
                    close('')
                }}>
                    <XIcon size={24}/>
                </button>
            </div>
        </div>

        <span class="text-sm text-textcolor2">{language.chatModulesInfo}</span>

        <TextInput className="mt-4" placeholder={language.search} bind:value={moduleSearch} />

        {#if !alertMode && (DBState.db.modules?.length ?? 0) > 1}
            <span class="mt-2 text-xs text-textcolor2">
                {#if moduleSearch.trim() === ''}
                    항목을 꾹 눌러 드래그하면 모듈 우선순위를 변경할 수 있습니다.
                {:else}
                    검색어를 지우면 꾹 눌러 우선순위를 변경할 수 있습니다.
                {/if}
            </span>
        {/if}

        <div
            class="contain w-full max-w-full mt-3 flex flex-col border-selected border-1 rounded-md"
            class:select-none={isDragging}
            use:longPressSortable={{
                enabled: canReorder,
                onReorder: reorderModules,
                onDragStateChange: (v) => { isDragging = v },
            }}
        >
            {#if DBState.db.modules.length === 0}
                <div class="text-textcolor2 p-3">{language.noModules}</div>
            {:else if filteredModules.length === 0}
                <div class="text-textcolor2 p-3">{language.noModules}</div>
            {:else}
                {#each filteredModules as entry (entry.module.id)}
                    {@const rmodule = entry.module}
                    <div
                        data-sortable-item
                        class="border-t-1 border-selected first:border-t-0 pl-2 pr-2 py-3 text-left flex items-center gap-1.5 select-none"
                        style:touch-action="pan-y"
                        oncontextmenu={(e) => {
                            if (canReorder) e.preventDefault()
                        }}
                    >
                        {#if canReorder}
                            <span class="shrink-0 text-textcolor2/70 cursor-grab flex items-center" aria-hidden="true">
                                <GripVerticalIcon size={16} />
                            </span>
                        {/if}
                        <span class="shrink-0 min-w-5 text-center text-xs font-mono text-textcolor2 bg-textcolor/10 rounded px-1 py-0.5">
                            {entry.origIndex + 1}
                        </span>
                        {#if rmodule.mcp}
                            <Waypoints size={18} class="shrink-0" />
                        {/if}
                        {#if !alertMode && DBState.db.enabledModules.includes(rmodule.id)}
                            <span class="text-textcolor2 truncate min-w-0 flex-1">{rmodule.name}</span>
                        {:else}
                            <span class="truncate min-w-0 flex-1">{rmodule.name}</span>
                        {/if}
                        <div class="shrink-0 flex justify-end">

                            {#if alertMode}
                                <button class={"no-sort text-textcolor2 mr-2 cursor-pointer hover:text-blue-500 transition-colors"} onclick={async (e) => {
                                    e.stopPropagation()

                                    close(rmodule.id)
                                }}>
                                    <CircleCheckIcon size={18}/>
                                </button>
                            {:else if DBState.db.enabledModules.includes(rmodule.id)}
                                <button class="no-sort mr-2 text-textcolor2 cursor-not-allowed" aria-labelledby="disabled">
                                </button>
                            {:else}
                                <button class={(DBState.db.characters[$selectedCharID].chats[DBState.db.characters[$selectedCharID].chatPage].modules.includes(rmodule.id)) ?
                                        "no-sort mr-2 cursor-pointer text-blue-500" :
                                        (DBState.db.characters[$selectedCharID]?.modules?.includes(rmodule.id)) ?
                                        "no-sort mr-2 cursor-pointer text-violet-500" :
                                        "no-sort text-textcolor2 hover:text-blue-400 mr-2 cursor-pointer"
                                } onclick={async (e) => {
                                    e.stopPropagation()
                                    if(DBState.db.characters[$selectedCharID].chats[DBState.db.characters[$selectedCharID].chatPage].modules.includes(rmodule.id)){
                                        DBState.db.characters[$selectedCharID].chats[DBState.db.characters[$selectedCharID].chatPage].modules.splice(DBState.db.characters[$selectedCharID].chats[DBState.db.characters[$selectedCharID].chatPage].modules.indexOf(rmodule.id), 1)

                                    }
                                    else{
                                        DBState.db.characters[$selectedCharID].chats[DBState.db.characters[$selectedCharID].chatPage].modules.push(rmodule.id)
                                    }
                                    DBState.db.characters[$selectedCharID].chats[DBState.db.characters[$selectedCharID].chatPage].modules = DBState.db.characters[$selectedCharID].chats[DBState.db.characters[$selectedCharID].chatPage].modules
                                    $ReloadGUIPointer += 1
                                }}
                                oncontextmenu={(e) => {
                                    e.preventDefault()
                                    e.stopPropagation()
                                    if(!DBState.db.characters[$selectedCharID].modules){
                                        DBState.db.characters[$selectedCharID].modules = []
                                    }
                                    if(DBState.db.characters[$selectedCharID].modules.includes(rmodule.id)){
                                        DBState.db.characters[$selectedCharID].modules.splice(DBState.db.characters[$selectedCharID].modules.indexOf(rmodule.id), 1)
                                    }
                                    else{
                                        DBState.db.characters[$selectedCharID].modules.push(rmodule.id)
                                    }
                                    $ReloadGUIPointer += 1
                                }}>

                                    <CircleCheckIcon size={18}/>
                                </button>
                            {/if}
                        </div>
                    </div>
                {/each}
            {/if}
        </div>
        <div>
            <Button className="mt-4 grow-0" size="sm" onclick={() => {
                $SettingsMenuIndex = 14
                $settingsOpen = true
                close('')
            }}>{language.edit}</Button>
        </div>
    </div>
</div>

<style>
    .break-any{
        word-break: normal;
        overflow-wrap: anywhere;
    }

    :global(.risu-reorder-chosen) {
        background-color: var(--risu-theme-selected) !important;
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
    }

    :global(.risu-reorder-ghost) {
        opacity: 0.35;
        background-color: var(--risu-theme-selected);
    }

    :global(.risu-reorder-fallback) {
        opacity: 0.92 !important;
        background-color: var(--risu-theme-darkbg) !important;
        border: 1px solid var(--risu-theme-borderc) !important;
        border-radius: 0.5rem;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
        z-index: 9999 !important;
    }
</style>