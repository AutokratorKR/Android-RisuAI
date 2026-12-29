<script lang="ts">
    import { language } from "src/lang";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import type { loreBook } from "src/ts/storage/database.svelte";
    import LoreBookList from "src/lib/SideBars/LoreBook/LoreBookList.svelte";
    import { type CCLorebook, convertExternalLorebook } from "src/ts/process/lorebook.svelte";
    import type { RisuModule } from "src/ts/process/modules";
    import {
        ArrowDownAZIcon,
        DownloadIcon,
        EyeIcon,
        FolderPlusIcon,
        GripVerticalIcon,
        HardDriveUploadIcon,
        ImageIcon,
        PlusIcon,
        RefreshCwIcon,
        TrashIcon,
    } from "@lucide/svelte";
    import RegexList from "src/lib/SideBars/Scripts/RegexList.svelte";
    import TriggerList from "src/lib/SideBars/Scripts/TriggerList.svelte";
    import Check from "src/lib/UI/GUI/CheckInput.svelte";
    import Help from "src/lib/Others/Help.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import { getAssetThumbSrc, getFileSrc, saveAsset, downloadFile } from "src/ts/globalApi.svelte";
    import { alertInput, alertNormal, alertError } from "src/ts/alert";
    import { exportRegex, importRegex } from "src/ts/process/scripts";
    import { selectMultipleFile, selectSingleFile } from "src/ts/util";
    import {
        getAssetExtension,
        hasViewableAssets,
        isViewableAsset,
        openAssetViewer,
        type AssetSortMode,
        type AssetViewerCallbacks,
    } from "src/ts/gui/assetViewerStore.svelte";
    import { onDestroy, untrack } from "svelte";
    import { DBState } from 'src/ts/stores.svelte';
    import { v4 } from "uuid";

    const ASSET_PICKER_EXTS = ['png', 'webp', 'mp4', 'mp3', 'gif', 'jpeg', 'jpg', 'ttf', 'otf', 'css', 'webm', 'woff', 'woff2', 'svg', 'avif'];

    const ASSET_ROW_PAGE_SIZE = 40
    let submenu = $state(0)
    interface Props {
        currentModule: RisuModule;
    }

    let { currentModule = $bindable() }: Props = $props();
    let assetUrlMap: Record<string, string> = $state({})
    let assetSearch = $state('')
    let assetVisibleCount = $state(ASSET_ROW_PAGE_SIZE)

    let filteredModuleAssets = $derived.by(() => {
        const list = currentModule?.assets
        if (!Array.isArray(list)) return [] as { entry: [string, string, string]; origIdx: number }[]
        const q = assetSearch.trim().toLowerCase()
        const out: { entry: [string, string, string]; origIdx: number }[] = []
        for (let idx = 0; idx < list.length; idx++) {
            const entry = list[idx]
            if (!entry) continue
            if (!q || (entry[0] ?? '').toLowerCase().includes(q)) {
                out.push({ entry, origIdx: idx })
            }
        }
        return out
    })

    let visibleModuleAssets = $derived(filteredModuleAssets.slice(0, assetVisibleCount))

    $effect(() => {
        currentModule?.id
        assetUrlMap = {}
        assetSearch = ''
        assetVisibleCount = ASSET_ROW_PAGE_SIZE
    })

    $effect(() => {
        assetSearch
        assetVisibleCount = ASSET_ROW_PAGE_SIZE
    })

    // Grab-and-drag reordering for module assets (matches CharConfig additionalAssets UX)
    let assetTableBodyEl: HTMLTableSectionElement | null = $state(null)
    let draggingAssetIndex = $state(-1)
    let dragOverAssetIndex = $state(-1)
    let dragInsertAfter = $state(false)

    interface AssetRowDragState {
        fromIdx: number
        pointerId: number
        handleEl: HTMLElement
        ghost: HTMLElement
        ghostOffsetY: number
        scrollParent: HTMLElement | null
        lastClientY: number
        autoScrollRaf: number
    }
    let assetRowDrag: AssetRowDragState | null = null

    function findVerticalScrollParent(el: HTMLElement | null): HTMLElement | null {
        let cur = el?.parentElement ?? null
        while (cur) {
            const style = window.getComputedStyle(cur)
            if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight + 4) {
                return cur
            }
            cur = cur.parentElement
        }
        return null
    }

    function computeAssetRowDropTarget(clientY: number) {
        if (!assetTableBodyEl || !assetRowDrag) return
        const rows = Array.from(assetTableBodyEl.querySelectorAll<HTMLElement>('tr[data-asset-row]'))
        if (rows.length === 0) return

        let bestIdx = assetRowDrag.fromIdx
        let bestAfter = false
        let bestDist = Infinity

        for (const row of rows) {
            const idx = parseInt(row.dataset.assetRow ?? '', 10)
            if (Number.isNaN(idx)) continue
            const rect = row.getBoundingClientRect()
            const midY = rect.top + rect.height / 2
            const dist = Math.abs(clientY - midY)
            if (dist < bestDist) {
                bestDist = dist
                bestIdx = idx
                bestAfter = clientY >= midY
            }
        }
        dragOverAssetIndex = bestIdx
        dragInsertAfter = bestAfter
    }

    function runAssetRowAutoScroll() {
        if (!assetRowDrag) return
        const sp = assetRowDrag.scrollParent
        if (sp) {
            const rect = sp.getBoundingClientRect()
            const edge = 56
            let delta = 0
            if (assetRowDrag.lastClientY < rect.top + edge) {
                const r = Math.min(1, (rect.top + edge - assetRowDrag.lastClientY) / edge)
                delta = -Math.ceil(r * 12)
            } else if (assetRowDrag.lastClientY > rect.bottom - edge) {
                const r = Math.min(1, (assetRowDrag.lastClientY - (rect.bottom - edge)) / edge)
                delta = Math.ceil(r * 12)
            }
            if (delta !== 0) {
                sp.scrollTop += delta
                computeAssetRowDropTarget(assetRowDrag.lastClientY)
            }
        }
        assetRowDrag.autoScrollRaf = requestAnimationFrame(runAssetRowAutoScroll)
    }

    function onAssetRowPointerMove(e: PointerEvent) {
        if (!assetRowDrag || e.pointerId !== assetRowDrag.pointerId) return
        e.preventDefault()
        assetRowDrag.lastClientY = e.clientY
        assetRowDrag.ghost.style.top = `${e.clientY - assetRowDrag.ghostOffsetY}px`
        computeAssetRowDropTarget(e.clientY)
    }

    function onAssetRowPointerUp(e: PointerEvent) {
        if (!assetRowDrag || e.pointerId !== assetRowDrag.pointerId) return
        const fromIdx = assetRowDrag.fromIdx
        const overIdx = dragOverAssetIndex
        const after = dragInsertAfter
        cleanupAssetRowDrag()

        if (overIdx >= 0 && overIdx !== fromIdx) {
            let targetIdx = after ? overIdx + 1 : overIdx
            if (fromIdx < targetIdx) targetIdx -= 1
            const len = currentModule.assets?.length ?? 0
            targetIdx = Math.max(0, Math.min(len - 1, targetIdx))
            if (targetIdx !== fromIdx) {
                moveModuleAsset(fromIdx, targetIdx)
            }
        }
    }

    function cleanupAssetRowDrag() {
        if (typeof window !== 'undefined') {
            window.removeEventListener('pointermove', onAssetRowPointerMove)
            window.removeEventListener('pointerup', onAssetRowPointerUp)
            window.removeEventListener('pointercancel', onAssetRowPointerUp)
        }
        if (assetRowDrag) {
            if (assetRowDrag.autoScrollRaf) cancelAnimationFrame(assetRowDrag.autoScrollRaf)
            try { assetRowDrag.handleEl.releasePointerCapture(assetRowDrag.pointerId) } catch {}
            assetRowDrag.ghost.remove()
            assetRowDrag = null
        }
        draggingAssetIndex = -1
        dragOverAssetIndex = -1
        dragInsertAfter = false
    }

    function startAssetRowDrag(index: number, e: PointerEvent) {
        if (e.button !== 0 && e.pointerType === 'mouse') return
        if (!currentModule.assets || currentModule.assets.length <= 1) return

        const handleEl = e.currentTarget as HTMLElement
        const rowEl = handleEl.closest<HTMLElement>('tr[data-asset-row]')
        if (!rowEl) return

        e.preventDefault()
        e.stopPropagation()
        cleanupAssetRowDrag()

        const rect = rowEl.getBoundingClientRect()
        const entry = currentModule.assets[index]
        const ghost = document.createElement('div')
        ghost.className = 'fixed pointer-events-none z-[9999] flex items-center gap-2 px-3 py-2 rounded-lg bg-[#1e2430]/95 border-2 border-blue-400 text-white shadow-2xl'
        ghost.style.width = `${Math.max(180, rect.width)}px`
        ghost.style.left = `${rect.left}px`
        ghost.style.top = `${e.clientY - 24}px`
        const numSpan = document.createElement('span')
        numSpan.className = 'text-xs font-mono px-1.5 py-0.5 rounded bg-blue-500/30 text-blue-200 shrink-0'
        numSpan.textContent = `#${index + 1}`
        const nameSpan = document.createElement('span')
        nameSpan.className = 'text-xs font-semibold truncate'
        nameSpan.textContent = entry?.[0] || '에셋'
        ghost.appendChild(numSpan)
        ghost.appendChild(nameSpan)
        document.body.appendChild(ghost)

        try { handleEl.setPointerCapture(e.pointerId) } catch {}
        try { navigator.vibrate?.(18) } catch {}

        draggingAssetIndex = index
        dragOverAssetIndex = index
        dragInsertAfter = false

        assetRowDrag = {
            fromIdx: index,
            pointerId: e.pointerId,
            handleEl,
            ghost,
            ghostOffsetY: 24,
            scrollParent: findVerticalScrollParent(rowEl),
            lastClientY: e.clientY,
            autoScrollRaf: 0,
        }

        window.addEventListener('pointermove', onAssetRowPointerMove, { passive: false })
        window.addEventListener('pointerup', onAssetRowPointerUp)
        window.addEventListener('pointercancel', onAssetRowPointerUp)
        assetRowDrag.autoScrollRaf = requestAnimationFrame(runAssetRowAutoScroll)
    }

    onDestroy(() => {
        cleanupAssetRowDrag()
    })

    // Lazy-load 128px downscaled thumbnails ONLY when the module assets tab is open & ONLY for visible rows
    $effect(() => {
        if (submenu !== 5 || !DBState.db.useAdditionalAssetsPreview) return
        const items = visibleModuleAssets
        let cancelled = false
        for (let idx = 0; idx < items.length; idx++) {
            const entry = items[idx]?.entry
            const p = entry?.[1]
            if (!p || untrack(() => assetUrlMap[p])) continue
            const ext = getAssetExtension(entry)
            const isRasterImg = ['png', 'webp', 'jpeg', 'jpg', 'gif', 'avif', 'svg'].includes(ext)
            const loader = isRasterImg ? getAssetThumbSrc(p, 128) : getFileSrc(p)
            loader.then((filePath) => {
                if (!cancelled && filePath) {
                    assetUrlMap[p] = filePath
                }
            }).catch(() => {})
        }
        return () => {
            cancelled = true
        }
    })

    function moveModuleAsset(fromIdx: number, toIdx: number): [string, string, string][] | void {
        if (!currentModule.assets) return
        const list = currentModule.assets
        if (fromIdx < 0 || fromIdx >= list.length || toIdx < 0 || toIdx >= list.length || fromIdx === toIdx) return
        const next = [...list]
        const [moved] = next.splice(fromIdx, 1)
        next.splice(toIdx, 0, moved)
        currentModule.assets = next
        return next
    }

    async function promptMoveModuleAsset(fromIdx: number) {
        if (!currentModule.assets || currentModule.assets.length <= 1) return
        const total = currentModule.assets.length
        const raw = await alertInput(`이동할 위치 번호를 입력하세요 (1 ~ ${total})`, [], String(fromIdx + 1))
        if (!raw) return
        const parsed = parseInt(raw.trim(), 10)
        if (Number.isNaN(parsed)) return
        const toIdx = Math.max(0, Math.min(total - 1, parsed - 1))
        moveModuleAsset(fromIdx, toIdx)
    }

    async function replaceModuleAsset(index: number): Promise<[string, string, string] | null> {
        if (!currentModule.assets?.[index]) return null
        const file = await selectSingleFile(ASSET_PICKER_EXTS)
        if (!file) return null
        const extension = (file.name.split('.').pop() || 'png').toLowerCase()
        const newPath = await saveAsset(file.data, '', extension)
        const existing = currentModule.assets[index]
        const keepName = existing[0] || file.name
        const updatedEntry: [string, string, string] = [keepName, newPath, extension]
        const next = [...currentModule.assets]
        next[index] = updatedEntry
        currentModule.assets = next
        if (DBState.db.useAdditionalAssetsPreview) {
            const isRasterImg = ['png', 'webp', 'jpeg', 'jpg', 'gif', 'avif', 'svg'].includes(extension)
            const src = isRasterImg ? await getAssetThumbSrc(newPath, 128) : await getFileSrc(newPath)
            if (src) assetUrlMap[newPath] = src
        }
        return updatedEntry
    }

    function sortModuleAssets(mode: AssetSortMode): [string, string, string][] | void {
        if (!currentModule.assets || currentModule.assets.length <= 1) return
        const next = [...currentModule.assets]
        const collator = (a: string, b: string) =>
            (a || '').localeCompare(b || '', undefined, { numeric: true, sensitivity: 'base' })
        if (mode === 'name-asc') {
            next.sort((a, b) => collator(a[0], b[0]))
        } else if (mode === 'name-desc') {
            next.sort((a, b) => collator(b[0], a[0]))
        } else if (mode === 'ext-asc') {
            next.sort((a, b) => {
                const extCmp = collator(getAssetExtension(a), getAssetExtension(b))
                return extCmp !== 0 ? extCmp : collator(a[0], b[0])
            })
        } else if (mode === 'reverse') {
            next.reverse()
        }
        currentModule.assets = next
        return next
    }

    function buildModuleAssetViewerCallbacks(): AssetViewerCallbacks {
        return {
            onRename: (rawIdx, newName) => {
                if (currentModule.assets?.[rawIdx]) {
                    currentModule.assets[rawIdx][0] = newName
                    currentModule.assets = [...currentModule.assets]
                }
            },
            onReplace: async (rawIdx) => {
                return await replaceModuleAsset(rawIdx)
            },
            onMove: (fromRawIdx, toRawIdx) => {
                return moveModuleAsset(fromRawIdx, toRawIdx)
            },
            onSort: (mode) => {
                return sortModuleAssets(mode)
            },
        }
    }

    function openModuleAssetPreview(initialRawIndex?: number) {
        openAssetViewer(
            currentModule.name || language.additionalAssets,
            currentModule.assets,
            initialRawIndex,
            buildModuleAssetViewerCallbacks()
        )
    }

    function addLorebook(){
        if(Array.isArray(currentModule.lorebook)){
            currentModule.lorebook.push({
                key: '',
                comment: `New Lore`,
                content: '',
                mode: 'normal',
                insertorder: 100,
                alwaysActive: false,
                secondkey: "",
                selective: false
            })

            currentModule.lorebook = currentModule.lorebook
        }
    }

    function addLorebookFolder(){
        if(Array.isArray(currentModule.lorebook)){
            const id = v4()
            currentModule.lorebook.push({
                key: '\uf000folder:' + id,
                comment: `New Folder`,
                content: '',
                mode: 'folder',
                insertorder: 100,
                alwaysActive: false,
                secondkey: "",
                selective: false,
            })

            currentModule.lorebook = currentModule.lorebook
        }
    }

    async function exportLoreBook(){
        try {
            const lore = currentModule.lorebook        
            const stringl = Buffer.from(JSON.stringify({
                type: 'risu',
                ver: 1,
                data: lore
            }), 'utf-8')

            await downloadFile(`lorebook_export.json`, stringl)

            alertNormal(language.successExport)
        } catch (error) {
            alertError(`${error}`)
        }
    }

    async function importLoreBook(){
        let lore = currentModule.lorebook
        const lorebook = (await selectMultipleFile(['json', 'lorebook']))
        if(!lorebook){
            return
        }
        try {
            for(const f of lorebook){
                const importedlore = JSON.parse(Buffer.from(f.data).toString('utf-8'))
                if(importedlore.type === 'risu' && importedlore.data){
                    const datas:loreBook[] = importedlore.data
                    for(const data of datas){
                        lore.push(data)
                    }
                }
                else if(importedlore.entries){
                    const entries:{[key:string]:CCLorebook} = importedlore.entries
                    lore.push(...convertExternalLorebook(entries))
                }
            }
        } catch (error) {
            alertError(`${error}`)
        }
    }

    function addRegex(){
        if(Array.isArray(currentModule.regex)){
            currentModule.regex.push({
                comment: "",
                in: "",
                out: "",
                type: "editinput"
            })

            currentModule.regex = currentModule.regex
        }
    }

    function addTrigger(){
        if(Array.isArray(currentModule.trigger)){
            currentModule.trigger.push({
                conditions: [],
                type: 'start',
                comment: '',
                effect: []
            })

            currentModule.trigger = currentModule.trigger
        }
    }
</script>

<div class="flex w-full rounded-md border border-darkborderc mb-4 risu-seg overflow-x-auto h-16 min-h-16 overflow-y-clip">
    <button onclick={() => {
        submenu = 0
    }} class="p-2 flex-1 border-r border-darkborderc" class:bg-darkbutton={submenu === 0}>
        <span>{language.basicInfo}</span>
    </button>
    <button onclick={() => {
        currentModule.lorebook ??= []
        submenu = 1
    }} class="p2 flex-1 border-r border-darkborderc" class:bg-darkbutton={submenu === 1}>
        <span>{language.loreBook}</span>
    </button>
    <button onclick={() => {
        currentModule.regex ??= []
        submenu = 2
    }} class="p-2 flex-1 border-r border-darkborderc" class:bg-darkbutton={submenu === 2}>
        <span>{language.regexScript}</span>
    </button>
    <button onclick={() => {
        currentModule.trigger ??= [{
            comment: "",
            type: "manual",
            conditions: [],
            effect: [{
                type: "v2Header",
                code: "",
                indent: 0
            }]
        }, {
            comment: "New Event",
            type: 'manual',
            conditions: [],
            effect: []
        }]
        submenu = 3
    }} class="p-2 flex-1 border-r border-darkborderc" class:bg-darkbutton={submenu === 3}>
        <span>{language.triggerScript}</span>
    </button>
    <button onclick={() => {
        currentModule.assets ??= []
        submenu = 5
    }} class="p-2 flex-1" class:bg-darkbutton={submenu === 5}>
        <span>{language.additionalAssets}</span>
    </button>
</div>

{#if submenu === 0}
    <span>{language.name}</span>
    <TextInput bind:value={currentModule.name} className="mt-1"/>
    <span class="mt-4">{language.description}</span>
    <TextInput bind:value={currentModule.description} className="mt-1" size="sm"/>
    <span class="mt-4">{language.namespace} <Help key="namespace" /></span>
    <TextInput bind:value={currentModule.namespace} className="mt-1" size="sm"/>
    <div class="flex items-center mt-4">
        <Check bind:check={currentModule.hideIcon} name={language.hideChatIcon}/>
    </div>
    <span class="mt-4">{language.customPromptTemplateToggle} <Help key='customPromptTemplateToggle' /></span>
    <TextAreaInput bind:value={currentModule.customModuleToggle}/>
{/if}
{#if submenu === 1 && (Array.isArray(currentModule.lorebook))}
    <LoreBookList externalLoreBooks={currentModule.lorebook} />
    <div class="text-textcolor2 mt-2 flex">
        <button onclick={() => {addLorebook()}} class="hover:text-textcolor cursor-pointer ml-1">
            <PlusIcon />
        </button>
        <button onclick={() => {exportLoreBook()}} class="hover:text-textcolor cursor-pointer ml-2">
            <DownloadIcon />
        </button>
        <button onclick={() => {
            addLorebookFolder()
        }} class="hover:text-textcolor ml-2  cursor-pointer">
            <FolderPlusIcon />
        </button>
        <button onclick={() => {importLoreBook()}} class="hover:text-textcolor cursor-pointer ml-2">
            <HardDriveUploadIcon />
        </button>
    </div>
{/if}

{#if submenu === 2 && (Array.isArray(currentModule.regex))}
    <TextAreaInput bind:value={currentModule.backgroundEmbedding} className="mt-2" placeholder={language.backgroundHTML} size="sm"/>
    <RegexList bind:value={currentModule.regex}/>
    <div class="text-textcolor2 mt-2 flex gap-2">
        <button class="font-medium cursor-pointer hover:text-green-500" onclick={() => {
            addRegex()
        }}><PlusIcon /></button>
        <button class="font-medium cursor-pointer hover:text-green-500" onclick={() => {
            exportRegex(currentModule.regex)
        }}><DownloadIcon /></button>
        <button class="font-medium cursor-pointer hover:text-green-500" onclick={async () => {
            currentModule.regex = await importRegex(currentModule.regex)
        }}><HardDriveUploadIcon /></button>
    </div>
{/if}

{#if submenu === 5 && (Array.isArray(currentModule.assets))}
    {#if hasViewableAssets(currentModule.assets)}
        <Button
            size="sm"
            className="mb-2 flex items-center justify-center gap-2"
            onclick={() => openModuleAssetPreview()}
        >
            <ImageIcon size={16} />
            <span>추가 에셋 보기 ({currentModule.assets.length}개)</span>
        </Button>
    {/if}

    {#if currentModule.assets.length > 1}
        <div class="flex flex-wrap items-center gap-1.5 mb-2 text-xs">
            <span class="text-textcolor2 flex items-center gap-1 mr-0.5">
                <ArrowDownAZIcon size={14} />
                <span>정렬</span>
            </span>
            <button
                type="button"
                class="px-2 py-1 rounded border border-darkborderc bg-darkbg/70 hover:border-blue-500 text-textcolor transition-colors"
                onclick={() => sortModuleAssets('name-asc')}
            >
                이름 ▲
            </button>
            <button
                type="button"
                class="px-2 py-1 rounded border border-darkborderc bg-darkbg/70 hover:border-blue-500 text-textcolor transition-colors"
                onclick={() => sortModuleAssets('name-desc')}
            >
                이름 ▼
            </button>
            <button
                type="button"
                class="px-2 py-1 rounded border border-darkborderc bg-darkbg/70 hover:border-blue-500 text-textcolor transition-colors"
                onclick={() => sortModuleAssets('ext-asc')}
            >
                확장자순
            </button>
            <button
                type="button"
                class="px-2 py-1 rounded border border-darkborderc bg-darkbg/70 hover:border-blue-500 text-textcolor transition-colors"
                onclick={() => sortModuleAssets('reverse')}
            >
                역순
            </button>
        </div>
    {/if}

    {#if currentModule.assets.length > ASSET_ROW_PAGE_SIZE}
        <div class="mb-2">
            <TextInput size="sm" fullwidth bind:value={assetSearch} placeholder={`${language.search || '검색'} (${filteredModuleAssets.length}개)`} />
        </div>
    {/if}

    <div class="w-full max-w-full border border-selected rounded-md p-2">
        <table class="contain w-full max-w-full tabler mt-2">
            <tbody bind:this={assetTableBodyEl}>
            <tr>
                <th class="font-medium">{language.value}</th>
                <th class="font-medium cursor-pointer w-10">
                    <button class="hover:text-green-500" onclick={async () => {
                        const da = await selectMultipleFile(ASSET_PICKER_EXTS)
                        currentModule.assets = currentModule.assets ?? []
                        if(!da){
                            return
                        }
                        for(const f of da){
                            const img = f.data
                            const name = f.name
                            const extension = (name.split('.').pop() || 'png').toLowerCase()
                            const imgp = await saveAsset(img,'', extension)
                            currentModule.assets.push([name, imgp, extension])
                            currentModule.assets = currentModule.assets
                        }
                    }}>
                        <PlusIcon />
                    </button>
                </th>
            </tr>
            {#if (!currentModule.assets) || currentModule.assets.length === 0}
                <tr>
                    <td colspan="2" class="text-textcolor2">{language.noData}</td>
                </tr>
            {:else if visibleModuleAssets.length === 0}
                <tr>
                    <td colspan="2" class="text-textcolor2 text-xs py-2">검색 결과가 없습니다.</td>
                </tr>
            {:else}
                {#each visibleModuleAssets as item (item.entry[1] + ':' + item.origIdx)}
                    {@const assets = item.entry}
                    {@const i = item.origIdx}
                    {@const ext = getAssetExtension(assets)}
                    {@const viewable = isViewableAsset(assets)}
                    {@const thumbSrc = assetUrlMap[assets[1]]}
                    {@const isDragging = draggingAssetIndex === i}
                    {@const isDropBefore = draggingAssetIndex >= 0 && dragOverAssetIndex === i && !dragInsertAfter && draggingAssetIndex !== i}
                    {@const isDropAfter = draggingAssetIndex >= 0 && dragOverAssetIndex === i && dragInsertAfter && draggingAssetIndex !== i}
                    <tr
                        data-asset-row={i}
                        class={`transition-opacity ${isDragging ? 'opacity-35' : ''}`}
                    >
                        <td
                            class={`font-medium align-top py-1.5 ${
                                isDropBefore ? 'border-t-2 border-t-blue-400' : ''
                            } ${
                                isDropAfter ? 'border-b-2 border-b-blue-400' : ''
                            }`}
                            colspan="2"
                        >
                            <div class="flex flex-col items-stretch gap-1.5 w-full">
                                <div class="flex items-center justify-between gap-2 w-full">
                                    <div class="flex items-center gap-1.5 min-w-0">
                                        {#if currentModule.assets.length > 1}
                                            <button
                                                type="button"
                                                class="p-1.5 rounded bg-darkbg/80 border border-darkborderc text-textcolor2 hover:text-blue-400 hover:border-blue-500 cursor-grab active:cursor-grabbing shrink-0 select-none"
                                                style="touch-action: none; -webkit-touch-callout: none; -webkit-user-select: none;"
                                                title="잡고 끌어서 위치 이동"
                                                aria-label="잡고 끌어서 위치 이동"
                                                onpointerdown={(e) => startAssetRowDrag(i, e)}
                                                oncontextmenu={(e) => e.preventDefault()}
                                            >
                                                <GripVerticalIcon size={16} />
                                            </button>
                                        {/if}
                                        {#if thumbSrc && DBState.db.useAdditionalAssetsPreview}
                                            {#if ext === 'mp4' || ext === 'webm'}
                                            <!-- svelte-ignore a11y_media_has_caption -->
                                                <video controls preload="none" class="w-28 rounded-md shrink-0"><source src={thumbSrc} type={ext === 'webm' ? 'video/webm' : 'video/mp4'}></video>
                                            {:else if ext === 'mp3'}
                                                <audio controls preload="none" class="w-40 h-10 rounded-md shrink-0" loop><source src={thumbSrc} type="audio/mpeg"></audio>
                                            {:else if viewable}
                                                <button
                                                    type="button"
                                                    class="block p-0 border-0 bg-transparent cursor-pointer shrink-0"
                                                    title="크게 보기"
                                                    onclick={() => openModuleAssetPreview(i)}
                                                >
                                                    <img src={thumbSrc} loading="lazy" decoding="async" class="block w-14 h-14 rounded-md object-cover object-top" alt={assets[0]}/>
                                                </button>
                                            {/if}
                                        {/if}
                                        <button
                                            type="button"
                                            class="px-1.5 py-0.5 rounded bg-darkbg border border-darkborderc text-[11px] text-textcolor2 hover:text-textcolor hover:border-blue-500 tabular-nums shrink-0 transition-colors"
                                            title="클릭하여 번호로 바로 이동"
                                            onclick={() => promptMoveModuleAsset(i)}
                                        >
                                            #{i + 1}
                                        </button>
                                    </div>

                                    <div class="flex items-center gap-1 shrink-0">
                                        {#if viewable}
                                            <button
                                                type="button"
                                                class="p-1.5 rounded bg-darkbg/80 border border-darkborderc text-textcolor2 hover:text-blue-400 hover:border-blue-500 transition-colors"
                                                title="에셋 미리보기"
                                                aria-label="에셋 미리보기"
                                                onclick={() => openModuleAssetPreview(i)}
                                            >
                                                <EyeIcon size={15} />
                                            </button>
                                        {/if}
                                        <button
                                            type="button"
                                            class="p-1.5 rounded bg-darkbg/80 border border-darkborderc text-textcolor2 hover:text-amber-400 hover:border-amber-500 transition-colors"
                                            title="에셋 파일 교체 (이름·위치 유지)"
                                            aria-label="에셋 교체"
                                            onclick={() => replaceModuleAsset(i)}
                                        >
                                            <RefreshCwIcon size={15} />
                                        </button>
                                        <button
                                            type="button"
                                            class="p-1.5 rounded bg-darkbg/80 border border-darkborderc text-textcolor2 hover:text-red-400 hover:border-red-500 transition-colors"
                                            title="에셋 삭제"
                                            aria-label="에셋 삭제"
                                            onclick={() => {
                                                const next = [...currentModule.assets]
                                                next.splice(i, 1)
                                                currentModule.assets = next
                                            }}
                                        >
                                            <TrashIcon size={15} />
                                        </button>
                                    </div>
                                </div>
                                <TextInput fullwidth size="sm" marginBottom bind:value={currentModule.assets[i][0]} placeholder="..." />
                            </div>
                        </td>
                    </tr>
                {/each}
                {#if assetVisibleCount < filteredModuleAssets.length}
                    <tr>
                        <td colspan="2" class="py-2 text-center">
                            <div class="flex items-center justify-center gap-2">
                                <button
                                    type="button"
                                    class="px-3 py-1.5 rounded border border-darkborderc bg-darkbg text-xs text-textcolor hover:border-blue-500 transition-colors"
                                    onclick={() => { assetVisibleCount = Math.min(filteredModuleAssets.length, assetVisibleCount + ASSET_ROW_PAGE_SIZE) }}
                                >
                                    더 보기 ({assetVisibleCount} / {filteredModuleAssets.length})
                                </button>
                                {#if filteredModuleAssets.length <= 250}
                                    <button
                                        type="button"
                                        class="px-3 py-1.5 rounded border border-darkborderc bg-darkbg/60 text-xs text-textcolor2 hover:text-textcolor transition-colors"
                                        onclick={() => { assetVisibleCount = filteredModuleAssets.length }}
                                    >
                                        모두 보기
                                    </button>
                                {/if}
                            </div>
                        </td>
                    </tr>
                {/if}
            {/if}
            </tbody>
        </table>
    </div>
{/if}

{#if submenu === 3 && (Array.isArray(currentModule.trigger))}
    <TriggerList bind:value={currentModule.trigger} lowLevelAble={currentModule.lowLevelAccess} />

    <div class="flex items-center mt-4">
        <Check bind:check={currentModule.lowLevelAccess} name={language.lowLevelAccess}/>
        <span> <Help key="lowLevelAccess" name={language.lowLevelAccess}/></span>
    </div>
{/if}