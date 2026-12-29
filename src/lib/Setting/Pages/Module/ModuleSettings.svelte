<script lang="ts">
    import { language } from "src/lang";
    
    import { DBState, ReloadGUIPointer } from 'src/ts/stores.svelte';
    import Button from "src/lib/UI/GUI/Button.svelte";
    import ModuleMenu from "src/lib/Setting/Pages/Module/ModuleMenu.svelte";
    import { exportModule, exportModuleLegacy, importModule, moduleUpdate, refreshModules, type RisuModule } from "src/ts/process/modules";
    import { SquarePen, TrashIcon, Globe, Share2Icon, PlusIcon, HardDriveUpload, Waypoints, UserIcon, GripVerticalIcon, ArrowUp, ArrowDown } from "@lucide/svelte";
    import { v4 } from "uuid";
    import { tooltip } from "src/ts/gui/tooltip";
    import { alertConfirm, alertNormal, alertSelect } from "src/ts/alert";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import { onDestroy } from "svelte";
    import { importMCPModule } from "src/ts/process/mcp/mcp";
    import { convertModuleToCharacter } from "src/ts/interchangeability";
    import { checkCharOrder } from "src/ts/globalApi.svelte";
    import { longPressSortable, reorderList } from "src/ts/gui/longPressReorder";
    let tempModule:RisuModule = $state({
        name: '',
        description: '',
        id: v4(),
    })
    let mode = $state(0)
    let editModuleIndex = $state(-1)
    let moduleSearch = $state('')
    let charConversionMode = $state(false)
    let isDragging = $state(false)

    const MODULE_PAGE_SIZE = 50
    let moduleVisibleCount = $state(MODULE_PAGE_SIZE)

    // Preserve DBState.db.modules array order (which determines actual runtime priority
    // for module regexes, triggers, lorebooks, toggles, and backgroundEmbedding).
    let filteredModules = $derived.by(() => {
        const query = moduleSearch.trim().toLowerCase()
        const list = DBState.db.modules ?? []
        const result: { module: RisuModule; origIndex: number }[] = []
        for (let idx = 0; idx < list.length; idx++) {
            const m = list[idx]
            if (!m) continue
            if (!query || (m.name ?? '').toLowerCase().includes(query) || (m.description ?? '').toLowerCase().includes(query)) {
                result.push({ module: m, origIndex: idx })
            }
        }
        return result
    })

    let visibleModules = $derived(filteredModules.slice(0, moduleVisibleCount))

    $effect(() => {
        moduleSearch
        moduleVisibleCount = MODULE_PAGE_SIZE
    })

    function observeModuleMore(node: HTMLElement) {
        if (typeof IntersectionObserver === 'undefined') return {}
        const obs = new IntersectionObserver((entries) => {
            if (entries.some((e) => e.isIntersecting) && moduleVisibleCount < filteredModules.length) {
                moduleVisibleCount = Math.min(filteredModules.length, moduleVisibleCount + MODULE_PAGE_SIZE)
            }
        }, { rootMargin: '240px' })
        obs.observe(node)
        return { destroy() { obs.disconnect() } }
    }

    let canReorder = $derived(moduleSearch.trim() === '' && (DBState.db.modules?.length ?? 0) > 1)

    function reorderModules(fromIndex: number, toIndex: number) {
        const next = reorderList(DBState.db.modules, fromIndex, toIndex)
        if (!next) return
        DBState.db.modules = next
        refreshModules()
        moduleUpdate()
        $ReloadGUIPointer += 1
    }

    onDestroy(() => {
        refreshModules()
    })
</script>
{#if mode === 0}
    <h2 class="mb-2 text-2xl font-bold mt-2">{language.modules}</h2>

    <TextInput className="mt-4" placeholder={language.search} bind:value={moduleSearch} />

    {#if (DBState.db.modules?.length ?? 0) > 1}
        <p class="mt-2 text-xs text-textcolor2">
            {#if moduleSearch.trim() === ''}
                항목을 꾹 눌러 위아래로 드래그하면 우선순위가 변경됩니다. (위쪽일수록 먼저 적용)
            {:else}
                검색어를 지우면 꾹 눌러 우선순위를 변경할 수 있습니다.
            {/if}
        </p>
    {/if}

    <div
        class="contain w-full max-w-full mt-3 flex flex-col border-selected border-1 rounded-md flex-1 overflow-y-auto"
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
            {#each visibleModules as entry, i (entry.module.id)}
                {@const rmodule = entry.module}
                <div
                    data-sortable-item
                    class="border-t-1 border-selected first:border-t-0 transition-colors select-none"
                    style:touch-action="pan-y"
                    oncontextmenu={(e) => {
                        if (canReorder) e.preventDefault()
                    }}
                >
                    <div class="pl-2 pr-2 pt-3 text-left flex items-center gap-1.5">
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
                        <span class="text-lg truncate min-w-0 flex-1">{rmodule.name}</span>
                        <div class="shrink-0 flex items-center justify-end gap-0.5">
                            {#if canReorder && !charConversionMode}
                                <button
                                    class="no-sort p-1 text-textcolor2 hover:text-textcolor cursor-pointer disabled:opacity-25 disabled:cursor-default"
                                    disabled={entry.origIndex === 0}
                                    aria-label="위로 이동"
                                    onclick={(e) => {
                                        e.stopPropagation()
                                        reorderModules(entry.origIndex, entry.origIndex - 1)
                                    }}
                                >
                                    <ArrowUp size={15} />
                                </button>
                                <button
                                    class="no-sort p-1 text-textcolor2 hover:text-textcolor cursor-pointer disabled:opacity-25 disabled:cursor-default mr-1"
                                    disabled={entry.origIndex === DBState.db.modules.length - 1}
                                    aria-label="아래로 이동"
                                    onclick={(e) => {
                                        e.stopPropagation()
                                        reorderModules(entry.origIndex, entry.origIndex + 1)
                                    }}
                                >
                                    <ArrowDown size={15} />
                                </button>
                            {/if}
                            {#if charConversionMode}
                                <button class="no-sort cursor-pointer text-violet-500 mr-1" onclick={async (e) => {
                                    e.stopPropagation()
                                    const module = DBState.db.modules.find((v) => v.id === rmodule.id)
                                    const char = convertModuleToCharacter(module)
                                    DBState.db.characters.push(char)
                                    alertNormal(language.successfullyConverted)
                                    checkCharOrder()
                                }}>
                                    <UserIcon size={18}/>
                                </button>
                            {:else}
                                <button class={(DBState.db.enabledModules.includes(rmodule.id)) ?
                                        "no-sort mr-1.5 cursor-pointer text-blue-500" :
                                        rmodule.namespace && 
                                        DBState.db.moduleIntergration?.split(',').map((s) => s.trim()).includes(rmodule.namespace) ?
                                        "no-sort text-amber-500 hover:text-green-500 mr-1.5 cursor-pointer" :
                                        "no-sort text-textcolor2 hover:text-green-500 mr-1.5 cursor-pointer"
                                    } use:tooltip={language.enableGlobal} onclick={async (e) => {
                                    e.stopPropagation()
                                    if(DBState.db.enabledModules.includes(rmodule.id)){
                                        DBState.db.enabledModules.splice(DBState.db.enabledModules.indexOf(rmodule.id), 1)
                                    }
                                    else{
                                        DBState.db.enabledModules.push(rmodule.id)
                                    }
                                    DBState.db.enabledModules = DBState.db.enabledModules
                                    charConversionMode = false
                                }}>
                                    <Globe size={18}/>
                                </button>
                                {#if !rmodule.mcp}
                                    <button class="no-sort text-textcolor2 hover:text-green-500 mr-1.5 cursor-pointer" use:tooltip={language.download} onclick={async (e) => {
                                        e.stopPropagation()
                                        const sel = parseInt(await alertSelect([`CharX (${language.recommended})`, `RisuM (Legacy)`]))
                                        if(sel === 0){
                                            exportModule(rmodule)
                                        }
                                        else{
                                            exportModuleLegacy(rmodule)
                                        }
                                    }}>
                                        <Share2Icon size={18}/>
                                    </button>
                                    <button class="no-sort text-textcolor2 hover:text-green-500 mr-1.5 cursor-pointer" use:tooltip={language.edit} onclick={async (e) => {
                                        e.stopPropagation()
                                        const index = DBState.db.modules.findIndex((v) => v.id === rmodule.id)
                                        tempModule = rmodule
                                        editModuleIndex = index
                                        mode = 2
                                    }}>
                                        <SquarePen size={18}/>
                                    </button>
                                {:else}
                                    <button class="no-sort text-textcolor2 mr-1.5 cursor-not-allowed">
                                        <Share2Icon size={18}/>
                                    </button>
                                    <button class="no-sort text-textcolor2 mr-1.5 cursor-not-allowed">
                                        <SquarePen size={18}/>
                                    </button>
                                {/if}
                                <button class="no-sort text-textcolor2 hover:text-green-500 mr-1 cursor-pointer" use:tooltip={language.remove} onclick={async (e) => {
                                    e.stopPropagation()
                                    const d = await alertConfirm(`${language.removeConfirm}` + rmodule.name)
                                    if(d){
                                        if(DBState.db.enabledModules.includes(rmodule.id)){
                                            DBState.db.enabledModules.splice(DBState.db.enabledModules.indexOf(rmodule.id), 1)
                                            DBState.db.enabledModules = DBState.db.enabledModules
                                        }
                                        const index = DBState.db.modules.findIndex((v) => v.id === rmodule.id)
                                        DBState.db.modules.splice(index, 1)
                                        DBState.db.modules = DBState.db.modules
                                    }
                                }}>
                                    <TrashIcon size={18}/>
                                </button>
                            {/if}

                        </div>
                    </div>
                    <div class="mt-1 mb-3 pl-3 pr-3">
                        <span class="text-sm text-textcolor2">{rmodule.description || 'No description provided'}</span>
                    </div>
                </div>
            {/each}
            {#if moduleVisibleCount < filteredModules.length}
                <div use:observeModuleMore class="border-t-1 border-selected py-3 flex justify-center">
                    <button
                        type="button"
                        class="no-sort px-4 py-1.5 rounded-md border border-darkborderc bg-darkbg text-xs text-textcolor2 hover:text-textcolor"
                        onclick={() => { moduleVisibleCount = Math.min(filteredModules.length, moduleVisibleCount + MODULE_PAGE_SIZE) }}
                    >
                        더 보기 ({moduleVisibleCount} / {filteredModules.length})
                    </button>
                </div>
            {/if}
        {/if}
    </div>

    <div class="flex mr-2 mt-4">
        <button class="text-textcolor2 hover:text-blue-500 mr-2 cursor-pointer" onclick={async () => {
            tempModule = {
                name: '',
                description: '',
                id: v4(),
            }
            DBState.db.modules.push(tempModule)
            mode = 1
        }}>
            <PlusIcon />
        </button>
        <button class="text-textcolor2 hover:text-blue-500 mr-2 cursor-pointer" onclick={async () => {
            charConversionMode = !charConversionMode
        }}>
            <UserIcon />
        </button>
        <button class="text-textcolor2 hover:text-blue-500 mr-2 cursor-pointer" onclick={async () => {
            importMCPModule()
        }}>
            <Waypoints />
        </button>
        <button class="text-textcolor2 hover:text-blue-500 mr-2 cursor-pointer flex items-center gap-1" use:tooltip={"모듈 가져오기 (여러 개 동시 선택 가능)"} onclick={async () => {
            importModule()
        }}>
            <HardDriveUpload />
            <span class="text-xs">일괄 가져오기</span>
        </button>
    </div>
{:else if mode === 1}
    <h2 class="mb-2 text-2xl font-bold mt-2">{language.createModule}</h2>
    <ModuleMenu bind:currentModule={tempModule}/>
    <Button className="mt-6" onclick={() => {
        mode = 0
    }}>{language.close}</Button>
{:else if mode === 2}
    <h2 class="mb-2 text-2xl font-bold mt-2">{language.editModule}</h2>
    <ModuleMenu bind:currentModule={tempModule}/>
    {#if tempModule.name !== ''}
        <Button className="mt-6" onclick={() => {
            DBState.db.modules[editModuleIndex] = tempModule
            mode = 0
        }}>{language.editModule}</Button>
    {/if}
{/if}

<style>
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