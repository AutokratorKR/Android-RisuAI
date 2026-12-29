<script lang="ts">
    import { language } from "../../lang";
    import { tokenizeAccurate } from "../../ts/tokenizer";
    import { getCurrentCharacter, saveImage as saveAsset, type character, type groupChat } from "../../ts/storage/database.svelte";
    import { DBState } from 'src/ts/stores.svelte';
    import { untrack, onDestroy } from 'svelte';
    import { CharConfigSubMenu, MobileGUI, ShowRealmFrameStore, selectedCharID, hypaV3ModalOpen } from "../../ts/stores.svelte";
    import { PlusIcon, SmileIcon, TrashIcon, UserIcon, ActivityIcon, BookIcon, User, Braces, Volume2Icon, DownloadIcon, HardDriveUploadIcon, Share2Icon, ImageIcon, ImageOffIcon, ArrowUp, ArrowDown, RefreshCwIcon, ArrowDownAZIcon, GripVerticalIcon } from '@lucide/svelte'
    import Check from "../UI/GUI/CheckInput.svelte";
    import { addCharEmotion, addingEmotion, getCharImage, rmCharEmotion, selectCharImg, makeGroupImage, removeChar, changeCharImage } from "../../ts/characters";
    import LoreBook from "./LoreBook/LoreBookSetting.svelte";
    import { alertInput, alertNormal, alertTOS, showHypaV2Alert } from "../../ts/alert";
    import BarIcon from "./BarIcon.svelte";
    import { findCharacterbyId, getAuthorNoteDefaultText, selectMultipleFile, selectSingleFile } from "../../ts/util";
    import Help from "../Others/Help.svelte";
    import { exportChar } from "src/ts/characterCards";
    import { getElevenTTSVoices, getWebSpeechTTSVoices, getVOICEVOXVoices, oaiVoices, getNovelAIVoices } from "src/ts/process/tts";
    import { getAssetThumbSrc, getFileSrc } from "src/ts/globalApi.svelte";
    import { addGroupChar, rmCharFromGroup } from "src/ts/process/group";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import NumberInput from "../UI/GUI/NumberInput.svelte";
    import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
    import Button from "../UI/GUI/Button.svelte";
    import SelectInput from "../UI/GUI/SelectInput.svelte";
    import OptionInput from "../UI/GUI/OptionInput.svelte";
    import RegexList from "./Scripts/RegexList.svelte";
    import TriggerList from "./Scripts/TriggerList.svelte";
    import CheckInput from "../UI/GUI/CheckInput.svelte";
    import { updateInlayScreen } from "src/ts/process/inlayScreen";
    import { registerOnnxModel } from "src/ts/process/transformers";
    import MultiLangInput from "../UI/GUI/MultiLangInput.svelte";
    import { applyModule } from "src/ts/process/modules";
    import { exportRegex, importRegex } from "src/ts/process/scripts";
    import SliderInput from "../UI/GUI/SliderInput.svelte";
    import Toggles from "./Toggles.svelte";
    import { convertCharacterToModule } from "src/ts/interchangeability";
    import OnboardingEditor from "./OnboardingEditor.svelte";
    import { hasViewableAssets, openAssetViewer, type AssetSortMode, type AssetViewerCallbacks } from "src/ts/gui/assetViewerStore.svelte";

    let iconRemoveMode = $state(false)
    let viewSubMenu = $state(0)
    let emos:[string, string][] = $state([])
    let iconButtonSize = window.innerWidth > 360 ? 24 as const : 20 as const
    let tokens = $state({
        desc: 0,
        firstMsg: 0,
        localNote: 0,
        charaNote: 0
    })

    let lasttokens = {
        desc: '',
        firstMsg: '',
        localNote: '',
        charaNote: ''
    }

    let tokenizeTimer: ReturnType<typeof setTimeout> | null = null
    let tokenizeSeq = 0

    function scheduleTokenize(
        desc: string | null,
        firstMsg: string | null,
        localNote: string
    ) {
        if (tokenizeTimer) {
            clearTimeout(tokenizeTimer)
        }
        const seq = ++tokenizeSeq
        tokenizeTimer = setTimeout(async () => {
            tokenizeTimer = null
            if (seq !== tokenizeSeq) return
            if (desc !== null && lasttokens.desc !== desc) {
                lasttokens.desc = desc
                const count = await tokenizeAccurate(desc)
                if (seq === tokenizeSeq) tokens.desc = count
            }
            if (firstMsg !== null && lasttokens.firstMsg !== firstMsg) {
                lasttokens.firstMsg = firstMsg
                const count = await tokenizeAccurate(firstMsg)
                if (seq === tokenizeSeq) tokens.firstMsg = count
            }
            if (lasttokens.localNote !== localNote) {
                lasttokens.localNote = localNote
                const count = await tokenizeAccurate(localNote)
                if (seq === tokenizeSeq) tokens.localNote = count
            }
        }, 350)
    }

    onDestroy(() => {
        if (tokenizeTimer) clearTimeout(tokenizeTimer)
        cleanupAssetRowDrag()
    })

    // ==================== Grab-and-Drag Reordering for Additional Assets ====================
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
        ghostLeft: number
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
            const ch = DBState.db.characters[$selectedCharID]
            const len = ch?.type === 'character' ? (ch.additionalAssets?.length ?? 0) : 0
            targetIdx = Math.max(0, Math.min(len - 1, targetIdx))
            if (targetIdx !== fromIdx) {
                moveAdditionalAsset(fromIdx, targetIdx)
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
        const ch = DBState.db.characters[$selectedCharID]
        if (!ch || ch.type !== 'character' || !ch.additionalAssets || ch.additionalAssets.length <= 1) return

        const handleEl = e.currentTarget as HTMLElement
        const rowEl = handleEl.closest<HTMLElement>('tr[data-asset-row]')
        if (!rowEl) return

        e.preventDefault()
        e.stopPropagation()
        cleanupAssetRowDrag()

        const rect = rowEl.getBoundingClientRect()
        const entry = ch.additionalAssets[index]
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
            ghostLeft: rect.left,
            scrollParent: findVerticalScrollParent(rowEl),
            lastClientY: e.clientY,
            autoScrollRaf: 0,
        }

        window.addEventListener('pointermove', onAssetRowPointerMove, { passive: false })
        window.addEventListener('pointerup', onAssetRowPointerUp)
        window.addEventListener('pointercancel', onAssetRowPointerUp)
        assetRowDrag.autoScrollRaf = requestAnimationFrame(runAssetRowAutoScroll)
    }

    const ASSET_PICKER_EXTS = ['png', 'webp', 'mp4', 'mp3', 'gif', 'jpeg', 'jpg', 'ttf', 'otf', 'css', 'webm', 'woff', 'woff2', 'svg', 'avif']

    function getAdditionalAssetExt(entry: [string, string, string?]): string {
        if (entry.length > 2 && entry[2]) return entry[2].toLowerCase()
        return (entry[1]?.split('.').pop() || '').toLowerCase()
    }

    const ASSET_ROW_PAGE_SIZE = 40
    let assetUrlMap: Record<string, string> = $state({})
    let assetSearch = $state('')
    let assetVisibleCount = $state(ASSET_ROW_PAGE_SIZE)
    let licensed = $state((DBState.db.characters[$selectedCharID].type === 'character') ? (DBState.db.characters[$selectedCharID] as character).license : '')

    let filteredAdditionalAssets = $derived.by(() => {
        const ch = DBState.db.characters[$selectedCharID]
        if (!ch || ch.type !== 'character' || !ch.additionalAssets) return [] as { entry: [string, string, string?]; origIdx: number }[]
        const q = assetSearch.trim().toLowerCase()
        const out: { entry: [string, string, string?]; origIdx: number }[] = []
        for (let idx = 0; idx < ch.additionalAssets.length; idx++) {
            const entry = ch.additionalAssets[idx]
            if (!entry) continue
            if (!q || (entry[0] ?? '').toLowerCase().includes(q)) {
                out.push({ entry, origIdx: idx })
            }
        }
        return out
    })

    let visibleAdditionalAssets = $derived(filteredAdditionalAssets.slice(0, assetVisibleCount))

    $effect(() => {
        $selectedCharID
        assetUrlMap = {}
        assetSearch = ''
        assetVisibleCount = ASSET_ROW_PAGE_SIZE
    })

    $effect(() => {
        assetSearch
        assetVisibleCount = ASSET_ROW_PAGE_SIZE
    })

    $effect.pre(() => {
        emos = DBState.db.characters[$selectedCharID].emotionImages
    });

    $effect.pre(() => {
        const chara = DBState.db.characters[$selectedCharID]
        const desc = chara.type !== 'group' ? (chara as character).desc : null
        const firstMsg = chara.type !== 'group' ? chara.firstMessage : null
        const localNote = chara.chats[chara.chatPage].note

        untrack(() => {
            scheduleTokenize(desc, firstMsg, localNote)
        })
    });

    // Lazy-load 128px downscaled thumbnails ONLY when the Additional Assets tab is open & ONLY for visible rows
    $effect(() => {
        if ($CharConfigSubMenu !== 1 || viewSubMenu !== 2 || !DBState.db.useAdditionalAssetsPreview) return
        const items = visibleAdditionalAssets
        let cancelled = false
        for (let idx = 0; idx < items.length; idx++) {
            const entry = items[idx]?.entry
            const p = entry?.[1]
            if (!p || untrack(() => assetUrlMap[p])) continue
            const ext = getAdditionalAssetExt(entry)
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
    });

    function moveAdditionalAsset(fromIdx: number, toIdx: number): [string, string, string?][] | void {
        const ch = DBState.db.characters[$selectedCharID]
        if (!ch || ch.type !== 'character' || !ch.additionalAssets) return
        const list = ch.additionalAssets
        if (fromIdx < 0 || fromIdx >= list.length || toIdx < 0 || toIdx >= list.length || fromIdx === toIdx) return
        const next = [...list]
        const [moved] = next.splice(fromIdx, 1)
        next.splice(toIdx, 0, moved)
        ch.additionalAssets = next
        return next
    }

    async function promptMoveAdditionalAsset(fromIdx: number) {
        const ch = DBState.db.characters[$selectedCharID]
        if (!ch || ch.type !== 'character' || !ch.additionalAssets || ch.additionalAssets.length <= 1) return
        const total = ch.additionalAssets.length
        const raw = await alertInput(`이동할 위치 번호를 입력하세요 (1 ~ ${total})`, [], String(fromIdx + 1))
        if (!raw) return
        const parsed = parseInt(raw.trim(), 10)
        if (Number.isNaN(parsed)) return
        const toIdx = Math.max(0, Math.min(total - 1, parsed - 1))
        moveAdditionalAsset(fromIdx, toIdx)
    }

    async function replaceAdditionalAsset(index: number): Promise<[string, string, string?] | null> {
        const ch = DBState.db.characters[$selectedCharID]
        if (!ch || ch.type !== 'character' || !ch.additionalAssets?.[index]) return null
        const file = await selectSingleFile(ASSET_PICKER_EXTS)
        if (!file) return null
        const extension = (file.name.split('.').pop() || 'png').toLowerCase()
        const newPath = await saveAsset(file.data, '', extension)
        const existing = ch.additionalAssets[index]
        const keepName = existing[0] || file.name
        const updatedEntry: [string, string, string?] = [keepName, newPath, extension]
        const next = [...ch.additionalAssets]
        next[index] = updatedEntry
        ch.additionalAssets = next
        if (DBState.db.useAdditionalAssetsPreview) {
            const isRasterImg = ['png', 'webp', 'jpeg', 'jpg', 'gif', 'avif', 'svg'].includes(extension)
            const src = isRasterImg ? await getAssetThumbSrc(newPath, 128) : await getFileSrc(newPath)
            if (src) assetUrlMap[newPath] = src
        }
        return updatedEntry
    }

    function sortAdditionalAssets(mode: AssetSortMode): [string, string, string?][] | void {
        const ch = DBState.db.characters[$selectedCharID]
        if (!ch || ch.type !== 'character' || !ch.additionalAssets || ch.additionalAssets.length <= 1) return
        const next = [...ch.additionalAssets]
        const collator = (a: string, b: string) =>
            (a || '').localeCompare(b || '', undefined, { numeric: true, sensitivity: 'base' })
        if (mode === 'name-asc') {
            next.sort((a, b) => collator(a[0], b[0]))
        } else if (mode === 'name-desc') {
            next.sort((a, b) => collator(b[0], a[0]))
        } else if (mode === 'ext-asc') {
            next.sort((a, b) => {
                const extCmp = collator(getAdditionalAssetExt(a), getAdditionalAssetExt(b))
                return extCmp !== 0 ? extCmp : collator(a[0], b[0])
            })
        } else if (mode === 'reverse') {
            next.reverse()
        }
        ch.additionalAssets = next
        return next
    }

    function buildAssetViewerCallbacks(ch: character): AssetViewerCallbacks {
        return {
            onRename: (rawIdx, newName) => {
                if (ch.additionalAssets?.[rawIdx]) {
                    ch.additionalAssets[rawIdx][0] = newName
                    ch.additionalAssets = [...ch.additionalAssets]
                }
            },
            onReplace: async (rawIdx) => {
                return await replaceAdditionalAsset(rawIdx)
            },
            onMove: (fromRawIdx, toRawIdx) => {
                return moveAdditionalAsset(fromRawIdx, toRawIdx)
            },
            onSort: (mode) => {
                return sortAdditionalAssets(mode)
            },
        }
    }

    $effect.pre(() => {
        licensed = (DBState.db.characters[$selectedCharID].type === 'character') ? (DBState.db.characters[$selectedCharID] as character).license : ''
    });
    $effect.pre(() => {
        if(licensed === 'private' && $CharConfigSubMenu !== 0 && $CharConfigSubMenu !== 6){
            $CharConfigSubMenu = 0
        }
    });
    $effect.pre(() => {
        if (DBState.db.characters[$selectedCharID].ttsMode === 'novelai' && (DBState.db.characters[$selectedCharID] as character).naittsConfig === undefined) {
            (DBState.db.characters[$selectedCharID] as character).naittsConfig = {
                customvoice: false,
                voice: 'Aini',
                version: 'v2'
            };
        }
    });
    $effect.pre(() => {
        if (DBState.db.characters[$selectedCharID].ttsMode === 'gptsovits' && (DBState.db.characters[$selectedCharID] as character).gptSoVitsConfig === undefined) {
            (DBState.db.characters[$selectedCharID] as character).gptSoVitsConfig = {
                url: '',
                use_auto_path: false,
                ref_audio_path: '',
                use_long_audio: false,
                ref_audio_data: {
                    fileName: '',
                    assetId: ''  
                },
                volume: 1.0,
                text_lang: 'auto',
                text: 'en',
                use_prompt: false,
                prompt_lang: 'en',
                top_p: 1,
                temperature: 0.7,
                speed: 1,
                top_k: 5,
                text_split_method: 'cut0',
            };
        }
    });

    let fishSpeechModels:{
        _id:string,
        title:string,
        description:string
    }[] = $state([])

    $effect.pre(() => {
        if (DBState.db.characters[$selectedCharID].ttsMode === 'fishspeech' && (DBState.db.characters[$selectedCharID] as character).fishSpeechConfig === undefined) {
            (DBState.db.characters[$selectedCharID] as character).fishSpeechConfig = {
                model: {
                    _id: '',
                    title: '',
                    description: ''
                },
                chunk_length: 200,
                normalize: false,
            };
        }
    });

    $effect.pre(() => {
        if (DBState.db.characters[$selectedCharID].ttsMode === 'openai' && (DBState.db.characters[$selectedCharID] as character).oaiTTSConfig === undefined) {
            (DBState.db.characters[$selectedCharID] as character).oaiTTSConfig = {
                enabled: false,
                format: 'mp3',
            };
        }
    });

    $effect.pre(() => {
        if(DBState.db.characters[$selectedCharID].type === 'group' && ($CharConfigSubMenu === 4 || $CharConfigSubMenu === 5)){
            $CharConfigSubMenu = 0
        }

    });

    // The forms bind directly to these configs, and blocks can update before
    // $effect.pre runs, so hold a form back until the effects above have created its config.
    const ttsConfigReady = $derived.by(() => {
        const chara = DBState.db.characters[$selectedCharID] as character
        switch (chara.ttsMode) {
            case 'novelai': return chara.naittsConfig !== undefined
            case 'gptsovits': return chara.gptSoVitsConfig !== undefined
            case 'fishspeech': return chara.fishSpeechConfig !== undefined
            case 'openai': return chara.oaiTTSConfig !== undefined
            default: return true
        }
    })

    async function getFishSpeechModels() {
        try {
            const res = await fetch(`https://api.fish.audio/model?self=true`, {
                headers: {
                    'Authorization': `Bearer ${DBState.db.fishSpeechKey}`
                }
            });
            const data = await res.json();
            console.log(data.items);
            console.log(DBState.db.characters[$selectedCharID])
            
            if (Array.isArray(data.items)) {
                fishSpeechModels = data.items.map((item) => ({
                    _id: item._id || '',
                    title: item.title || '',
                    description: item.description || ''
                }));
            } else {
                console.error('Expected an array of items, but received:', data.items);
                fishSpeechModels = [];
            }
        } catch (error) {
            console.error('Error fetching fish speech models:', error);
            fishSpeechModels = [];
        }
    }

    function moveAlternateGreetingUp(index: number) {
        if(index === 0) return
        if(DBState.db.characters[$selectedCharID].type === 'character'){
            let alternateGreetings = DBState.db.characters[$selectedCharID].alternateGreetings
            let temp = alternateGreetings[index]
            alternateGreetings[index] = alternateGreetings[index - 1]
            alternateGreetings[index - 1] = temp
            DBState.db.characters[$selectedCharID].alternateGreetings = alternateGreetings
        }
    }

    function moveAlternateGreetingDown(index: number) {
        if(index === DBState.db.characters[$selectedCharID].alternateGreetings.length - 1) return
        if(DBState.db.characters[$selectedCharID].type === 'character'){
            let alternateGreetings = DBState.db.characters[$selectedCharID].alternateGreetings
            let temp = alternateGreetings[index]
            alternateGreetings[index] = alternateGreetings[index + 1]
            alternateGreetings[index + 1] = temp
            DBState.db.characters[$selectedCharID].alternateGreetings = alternateGreetings
        }
    }

</script>

{#if licensed === 'private' && !$MobileGUI}
    <div class="flex mb-2 risu-charconfig-tabs" class:gap-2={iconButtonSize === 24} class:gap-1={iconButtonSize < 24}>
        <button class={$CharConfigSubMenu === 0 ? 'text-textcolor ' : 'text-textcolor2'} onclick={() => {$CharConfigSubMenu = 0}}>
            <UserIcon size={iconButtonSize} />
        </button>
        <button class={$CharConfigSubMenu === 6 ? 'text-textcolor' : 'text-textcolor2'} onclick={() => {$CharConfigSubMenu = 6}}>
            <Share2Icon size={iconButtonSize} />
        </button>
    </div>
{:else if !$MobileGUI}
    <div class="flex mb-2 risu-charconfig-tabs" class:gap-2={iconButtonSize === 24} class:gap-1={iconButtonSize < 24}>
        <button class={$CharConfigSubMenu === 0 ? 'text-textcolor ' : 'text-textcolor2'} onclick={() => {$CharConfigSubMenu = 0}}>
            <UserIcon size={iconButtonSize} />
        </button>
        <button class={$CharConfigSubMenu === 1 ? 'text-textcolor' : 'text-textcolor2'} onclick={() => {$CharConfigSubMenu = 1}}>
            <SmileIcon size={iconButtonSize} />
        </button>
        <button class={$CharConfigSubMenu === 3 ? 'text-textcolor' : 'text-textcolor2'} onclick={() => {$CharConfigSubMenu = 3}}>
            <BookIcon size={iconButtonSize} />
        </button>
        {#if DBState.db.characters[$selectedCharID].type === 'character'}
            <button class={$CharConfigSubMenu === 5 ? 'text-textcolor' : 'text-textcolor2'} onclick={() => {$CharConfigSubMenu = 5}}>
                <Volume2Icon size={iconButtonSize} />
            </button>
            <button class={$CharConfigSubMenu === 4 ? 'text-textcolor' : 'text-textcolor2'} onclick={() => {$CharConfigSubMenu = 4}}>
                <Braces size={iconButtonSize} />
            </button>
        {/if}
        <button class={$CharConfigSubMenu === 2 ? 'text-textcolor' : 'text-textcolor2'} onclick={() => {$CharConfigSubMenu = 2}}>
            <ActivityIcon size={iconButtonSize} />
        </button>
        {#if DBState.db.characters[$selectedCharID].type === 'character'}
            <button class={$CharConfigSubMenu === 6 ? 'text-textcolor' : 'text-textcolor2'} onclick={() => {$CharConfigSubMenu = 6}}>
                <Share2Icon size={iconButtonSize} />
            </button>
        {/if}
    </div>
{/if}


{#if $CharConfigSubMenu === 0}
    {#if DBState.db.characters[$selectedCharID].type !== 'group' && licensed !== 'private'}
        <TextInput size="xl" marginBottom placeholder="Character Name" bind:value={DBState.db.characters[$selectedCharID].name} />
        <span class="text-textcolor">{language.description} <Help key="charDesc"/></span>
        <TextAreaInput highlight margin="both" autocomplete="off" editorTitle={language.description} bind:value={(DBState.db.characters[$selectedCharID] as character).desc}></TextAreaInput>
        <span class="text-textcolor2 mb-6 text-sm risu-token-count">{tokens.desc} {language.tokens}</span>
        <span class="text-textcolor">{language.firstMessage} <Help key="charFirstMessage"/></span>
        <TextAreaInput highlight margin="both" autocomplete="off" editorTitle={language.firstMessage} bind:value={DBState.db.characters[$selectedCharID].firstMessage}></TextAreaInput>
        <span class="text-textcolor2 mb-6 text-sm risu-token-count">{tokens.firstMsg} {language.tokens}</span>

    {:else if licensed !== 'private' && DBState.db.characters[$selectedCharID].type === 'group'}
        <TextInput size="xl" marginBottom placeholder="Group Name" bind:value={DBState.db.characters[$selectedCharID].name} />
        <span class="text-textcolor">{language.character}</span>
        <div class="p-4 gap-2 bg-bgcolor rounded-lg char-grid risu-panel">
            {#if (DBState.db.characters[$selectedCharID] as groupChat).characters.length === 0}
                <span class="text-textcolor2">No Character</span>
            {:else}
                <div></div>
                <div class="text-center">{language.talkness}</div>
                <div class="text-center">{language.active}</div>
                {#each (DBState.db.characters[$selectedCharID] as groupChat).characters as char, i}
                    {#await getCharImage(findCharacterbyId(char).image, 'css')}
                        <BarIcon onClick={() => {
                            rmCharFromGroup(i)
                        }}>
                            <User/>
                        </BarIcon>
                    {:then im} 
                        <BarIcon onClick={() => {
                            rmCharFromGroup(i)
                        }} additionalStyle={im} />
                    {/await}
                    <div class="flex items-center px-2 py-3">
                        {#each [1,2,3,4,5,6] as barIndex}
                            <button class="bg-selected h-full flex-1 border-r-bgcolor border-r risu-talk-bar" 
                                aria-labelledby="loading"
                                class:bg-green-500={(DBState.db.characters[$selectedCharID] as groupChat).characterTalks[i] >= (1 / 6 * barIndex)}
                                class:bg-selected={(DBState.db.characters[$selectedCharID] as groupChat).characterTalks[i] < (1 / 6 * barIndex)}
                                class:rounded-l-lg={barIndex === 1}
                                class:rounded-r-lg={barIndex === 6}
                                onclick={() => {
                                    if(DBState.db.characters[$selectedCharID].type === 'group'){
                                        (DBState.db.characters[$selectedCharID] as groupChat).characterTalks[i] = (1 / 6 * barIndex)
                                    }
                                }}
                            ></button>
                        {/each}
                    </div>
                    <div class="flex items-center justify-center">
                        <Check margin={false} bind:check={(DBState.db.characters[$selectedCharID] as groupChat).characterActive[i]} />
                    </div>
                {/each}
            {/if}
        </div>
        <div class="text-textcolor2 mt-1 flex mb-6 risu-icon-row">
            <button onclick={addGroupChar} class="hover:text-textcolor cursor-pointer">
                <PlusIcon />
            </button>
        </div>

    {/if}
    <span class="text-textcolor">{language.authorNote} <Help key="chatNote"/></span>
    <TextAreaInput
        margin="both"
        autocomplete="off"
        editorTitle={language.authorNote}
        bind:value={DBState.db.characters[$selectedCharID].chats[DBState.db.characters[$selectedCharID].chatPage].note}
        highlight
        placeholder={getAuthorNoteDefaultText()}
    />
    <span class="text-textcolor2 mb-6 text-sm risu-token-count">{tokens.localNote} {language.tokens}</span>

    {#if !$MobileGUI}
        <Toggles bind:chara={DBState.db.characters[$selectedCharID]} noContainer />

        {#if DBState.db.characters[$selectedCharID].type === 'group'}
            <div class="flex mt-2 items-center">
                <Check bind:check={(DBState.db.characters[$selectedCharID] as groupChat).orderByOrder} name={language.orderByOrder}/>
            </div>
        {/if}
    {/if}
{:else if licensed === 'private' && $CharConfigSubMenu !== 6}
    <span>{language.notAllowed}</span>
{:else if $CharConfigSubMenu === 1}
    {#if !$MobileGUI}
        <h2 class="mb-2 text-2xl font-bold mt-2 risu-charconfig-title">{language.characterDisplay}</h2>
    {/if}

    <div class="flex w-full rounded-md border border-selected mb-4 risu-seg risu-seg-wrap">
        <button onclick={() => {
            viewSubMenu = 0
        }} class="p-2 flex-1" class:bg-selected={viewSubMenu === 0}>
            <span>{DBState.db.characters[$selectedCharID].type !== 'group' ? language.charIcon : language.groupIcon}</span>
        </button>
        <button onclick={() => {
            viewSubMenu = 1
        }} class="p2 flex-1 border-r border-l border-selected" class:bg-selected={viewSubMenu === 1}>
            <span>{language.viewScreen}</span>
        </button>
        <button onclick={() => {
            viewSubMenu = 2
        }} class="p-2 flex-1" class:bg-selected={viewSubMenu === 2}>
            <span>{language.additionalAssets}</span>
        </button>
    </div>

    {#if viewSubMenu === 0}
        {#if DBState.db.characters[$selectedCharID].type === 'group'}
            <button onclick={async () => {await selectCharImg($selectedCharID)}}>
                {#await getCharImage(DBState.db.characters[$selectedCharID].image, 'css')}
                    <div class="rounded-md h-24 w-24 shadow-lg bg-textcolor2 cursor-pointer ring-3 risu-icon-tile"></div>
                {:then im}
                    <div class="rounded-md h-24 w-24 shadow-lg bg-textcolor2 cursor-pointer ring-3 risu-icon-tile" style={im}></div>     
                {/await}
            </button>
        {:else}
            <div class="p-2 border-darkborderc border rounded-md flex flex-wrap gap-2 risu-panel">
                {#if DBState.db.characters[$selectedCharID].image !== '' && DBState.db.characters[$selectedCharID].image}
                    <button onclick={() => {
                        if(
                            DBState.db.characters[$selectedCharID].type === 'character' &&
                            DBState.db.characters[$selectedCharID].image !== '' &&
                            DBState.db.characters[$selectedCharID].image &&
                            iconRemoveMode
                        ){
                            DBState.db.characters[$selectedCharID].image = ''
                            if((DBState.db.characters[$selectedCharID] as character).ccAssets && (DBState.db.characters[$selectedCharID] as character).ccAssets.length > 0){
                                changeCharImage($selectedCharID, 0)
                            }
                            iconRemoveMode = false
                        }
                    }}>
                        {#await getCharImage(DBState.db.characters[$selectedCharID].image, (DBState.db.characters[$selectedCharID] as character).largePortrait ? 'lgcss' : 'css')}
                            <div
                                class="rounded-md h-24 w-24 shadow-lg bg-textcolor2 cursor-pointer ring-3 transition-shadow risu-icon-tile"
                                class:ring-red-500={iconRemoveMode}
    ></div>
                        {:then im}
                            <div
                                class="rounded-md h-24 w-24 shadow-lg bg-textcolor2 cursor-pointer ring-3 transition-shadow risu-icon-tile"
                                class:ring-red-500={iconRemoveMode}
                                style={im}
    ></div>     
                        {/await}
                    </button>
                {/if}
                {#if (DBState.db.characters[$selectedCharID] as character).ccAssets}
                    {#each (DBState.db.characters[$selectedCharID] as character).ccAssets as assets, i}
                        <button onclick={async () => {
                            if(!iconRemoveMode){
                                changeCharImage($selectedCharID, i)
                            }
                            else if(DBState.db.characters[$selectedCharID].type === 'character'){
                                (DBState.db.characters[$selectedCharID] as character).ccAssets.splice(i, 1)
                                iconRemoveMode = false
                            }
                        }}>
                            {#await getCharImage(assets.uri, (DBState.db.characters[$selectedCharID] as character).largePortrait ? 'lgcss' : 'css')}
                                <div
                                    class="rounded-md h-24 w-24 shadow-lg bg-textcolor2 cursor-pointer hover:ring-3 transition-shadow risu-icon-tile"
                                    class:ring-red-500={iconRemoveMode} class:ring-3={iconRemoveMode}
    ></div>
                            {:then im}
                                <div
                                    class="rounded-md h-24 w-24 shadow-lg bg-textcolor2 cursor-pointer hover:ring-3 transition-shadow risu-icon-tile"
                                    style={im} class:ring-red-500={iconRemoveMode} class:ring-3={iconRemoveMode}
    ></div>     
                            {/await}
                        </button>
                    {/each}
                {/if}
                <button onclick={async () => {await selectCharImg($selectedCharID);}}>
                    <div
                        class="rounded-md h-24 w-24 cursor-pointer border-darkborderc border border-dashed flex justify-center items-center hover:border-blue-500 risu-icon-add"
                        style={(DBState.db.characters[$selectedCharID] as character).largePortrait ? 'height: 10.66rem;' : ''}
                    >
                        <PlusIcon />
                    </div>
                </button>
            </div>
            <div class="flex w-full items-end justify-end mt-2 risu-icon-row">
                <button class={iconRemoveMode ? "text-red-500" : "text-textcolor2 hover:text-textcolor"} onclick={() => {
                    iconRemoveMode = !iconRemoveMode
                }}>
                    <TrashIcon size="18" />
                </button>
            </div>
        {/if}

        {#if DBState.db.characters[$selectedCharID].type === 'character' && DBState.db.characters[$selectedCharID].image !== ''}
            <div class="flex items-center mt-4">
                <Check bind:check={(DBState.db.characters[$selectedCharID] as character).largePortrait} name={language.largePortrait}/>
            </div>
        {/if}

        {#if DBState.db.characters[$selectedCharID].type === 'group'}
            <Button onclick={makeGroupImage}>
                {language.createGroupImg}
            </Button>
        {/if}


    {:else if viewSubMenu === 1}
        <!-- svelte-ignore block_empty -->

        {#if DBState.db.characters[$selectedCharID].type !== 'group'}
            <SelectInput className="mb-2" bind:value={DBState.db.characters[$selectedCharID].viewScreen} onchange={() => {
                if(DBState.db.characters[$selectedCharID].type === 'character'){
                    DBState.db.characters[$selectedCharID] = updateInlayScreen((DBState.db.characters[$selectedCharID] as character))
                }
            }}>
                <OptionInput value="none">{language.none}</OptionInput>
                <OptionInput value="emotion">{language.emotionImage}</OptionInput>
                <OptionInput value="imggen">{language.imageGeneration}</OptionInput>
            </SelectInput>
        {:else}
            <SelectInput className="mb-2" bind:value={DBState.db.characters[$selectedCharID].viewScreen}>
                <OptionInput value="none">{language.none}</OptionInput>
                <OptionInput value="single">{language.singleView}</OptionInput>
                <OptionInput value="multiple">{language.SpacedView}</OptionInput>
                <OptionInput value="emp">{language.emphasizedView}</OptionInput>

            </SelectInput>
        {/if}

        {#if DBState.db.characters[$selectedCharID].viewScreen === 'emotion'}
            <span class="text-textcolor mt-6">{language.emotionImage} <Help key="emotion"/></span>
            <span class="text-textcolor2 text-xs">{language.emotionWarn}</span>

            <div class="w-full max-w-full border border-selected p-2 rounded-md risu-panel">

                <table class="w-full max-w-full tabler">
                    <tbody>
                    <tr>
                        <th class="font-medium w-1/3">{language.image}</th>
                        <th class="font-medium w-1/2">{language.emotion}</th>
                        <th class="font-medium"></th>
                    </tr>
                    {#if DBState.db.characters[$selectedCharID].emotionImages.length === 0}
                        <tr>
                            <td colspan="3">{language.noImages}</td>
                        </tr>
                    {:else}
                        {#each emos as emo, i}
                            <tr>
                                {#await getCharImage(emo[1], 'plain')}
                                    <td class="font-medium truncate w-1/3"></td>
                                {:then im}
                                    <td class="font-medium truncate w-1/3"><img src={im} alt="img" class="w-full"></td>                        
                                {/await}
                                <td class="font-medium truncate w-1/2">
                                    <TextInput marginBottom size='lg' bind:value={DBState.db.characters[$selectedCharID].emotionImages[i][0]} />
                                </td>
                                <td>
                                    <button class="font-medium cursor-pointer hover:text-green-500" onclick={() => {
                                        rmCharEmotion($selectedCharID,i)
                                    }}><TrashIcon /></button>
                                </td>

                            </tr>
                        {/each}
                    {/if}
                    </tbody>
                </table>

            </div>

            <div class="text-textcolor2 hover:text-textcolor mt-2 flex risu-icon-row">
                {#if !$addingEmotion}
                    <button class="cursor-pointer hover:text-green-500" onclick={() => {addCharEmotion($selectedCharID)}}>
                        <PlusIcon />
                    </button>
                {:else}
                    <span>Loading...</span>
                {/if}
            </div>

            {#if (DBState.db.characters[$selectedCharID] as character).inlayViewScreen}
                <span class="text-textcolor mt-2">{language.imgGenInstructions}</span>
                <TextAreaInput highlight bind:value={(DBState.db.characters[$selectedCharID] as character).newGenData.emotionInstructions} />
            {/if}

            <CheckInput bind:check={(DBState.db.characters[$selectedCharID] as character).inlayViewScreen} name={language.inlayViewScreen} onChange={() => {
                if(DBState.db.characters[$selectedCharID].type === 'character'){
                    if((DBState.db.characters[$selectedCharID] as character).inlayViewScreen && (DBState.db.characters[$selectedCharID] as character).additionalAssets === undefined){
                        (DBState.db.characters[$selectedCharID] as character).additionalAssets = []
                    }else if(!(DBState.db.characters[$selectedCharID] as character).inlayViewScreen && (DBState.db.characters[$selectedCharID] as character).additionalAssets.length === 0){
                        (DBState.db.characters[$selectedCharID] as character).additionalAssets = undefined
                    }
                    
                    DBState.db.characters[$selectedCharID] = updateInlayScreen((DBState.db.characters[$selectedCharID] as character))
                }
            }}/>
        {/if}
        {#if DBState.db.characters[$selectedCharID].viewScreen === 'imggen'}
            <span class="text-textcolor mt-6">{language.imageGeneration} <Help key="imggen"/></span>
            <span class="text-textcolor2 text-xs">{language.emotionWarn}</span>
            
            <span class="text-textcolor mt-2">{language.imgGenPrompt}</span>
            <TextAreaInput highlight bind:value={(DBState.db.characters[$selectedCharID] as character).newGenData.prompt} />
            <span class="text-textcolor mt-2">{language.imgGenNegatives}</span>
            <TextAreaInput highlight bind:value={(DBState.db.characters[$selectedCharID] as character).newGenData.negative} />
            <span class="text-textcolor mt-2">{language.imgGenInstructions}</span>
            <TextAreaInput highlight bind:value={(DBState.db.characters[$selectedCharID] as character).newGenData.instructions} />

            <CheckInput bind:check={(DBState.db.characters[$selectedCharID] as character).inlayViewScreen} name={language.inlayViewScreen} onChange={() => {
                if((DBState.db.characters[$selectedCharID] as character).type === 'character'){
                    (DBState.db.characters[$selectedCharID] as character) = updateInlayScreen((DBState.db.characters[$selectedCharID] as character))
                }
            }}/>
        {/if}
    {:else if viewSubMenu === 2}

            {#if DBState.db.characters[$selectedCharID].type === 'character' && hasViewableAssets((DBState.db.characters[$selectedCharID] as character).additionalAssets)}
                <Button
                    size="sm"
                    className="mb-2 flex items-center justify-center gap-2"
                    onclick={() => {
                        const ch = DBState.db.characters[$selectedCharID] as character;
                        openAssetViewer(
                            ch.name || language.additionalAssets,
                            ch.additionalAssets,
                            undefined,
                            buildAssetViewerCallbacks(ch)
                        );
                    }}
                >
                    <ImageIcon size={16} />
                    <span>추가 에셋 보기 ({(DBState.db.characters[$selectedCharID] as character).additionalAssets?.length ?? 0}개)</span>
                </Button>
            {/if}

            {#if DBState.db.characters[$selectedCharID].type === 'character' && ((DBState.db.characters[$selectedCharID] as character).additionalAssets?.length ?? 0) > 1}
                <div class="flex flex-wrap items-center gap-1.5 mb-2 text-xs">
                    <span class="text-textcolor2 flex items-center gap-1 mr-0.5">
                        <ArrowDownAZIcon size={14} />
                        <span>정렬</span>
                    </span>
                    <button
                        type="button"
                        class="px-2 py-1 rounded border border-darkborderc bg-darkbg/70 hover:border-blue-500 text-textcolor transition-colors"
                        onclick={() => sortAdditionalAssets('name-asc')}
                    >
                        이름 ▲
                    </button>
                    <button
                        type="button"
                        class="px-2 py-1 rounded border border-darkborderc bg-darkbg/70 hover:border-blue-500 text-textcolor transition-colors"
                        onclick={() => sortAdditionalAssets('name-desc')}
                    >
                        이름 ▼
                    </button>
                    <button
                        type="button"
                        class="px-2 py-1 rounded border border-darkborderc bg-darkbg/70 hover:border-blue-500 text-textcolor transition-colors"
                        onclick={() => sortAdditionalAssets('ext-asc')}
                    >
                        확장자순
                    </button>
                    <button
                        type="button"
                        class="px-2 py-1 rounded border border-darkborderc bg-darkbg/70 hover:border-blue-500 text-textcolor transition-colors"
                        onclick={() => sortAdditionalAssets('reverse')}
                    >
                        역순
                    </button>
                </div>
            {/if}

            {#if DBState.db.characters[$selectedCharID].type === 'character' && ((DBState.db.characters[$selectedCharID] as character).additionalAssets?.length ?? 0) > ASSET_ROW_PAGE_SIZE}
                <div class="mb-2">
                    <TextInput size="sm" fullwidth bind:value={assetSearch} placeholder={`${language.search || '검색'} (${filteredAdditionalAssets.length}개)`} />
                </div>
            {/if}

            {#if DBState.db.newImageHandlingBeta}
            <CheckInput bind:check={DBState.db.characters[$selectedCharID].prebuiltAssetCommand} name={language.insertAssetPrompt}/>

            <span class="text-textcolor mt-2">{language.assetStyle}</span>
            <SelectInput className="mb-2" bind:value={DBState.db.characters[$selectedCharID].prebuiltAssetStyle}>
                <OptionInput value="">{language.static}</OptionInput>
                <OptionInput value="dynamic">{language.dynamic}</OptionInput>
            </SelectInput>
            {/if}
            <div class="w-full max-w-full border border-selected rounded-md p-2 mt-2 risu-panel">
                <table class="contain w-full max-w-full tabler mt-2">
                <tbody bind:this={assetTableBodyEl}>
                    <tr>
                        <th class="font-medium">{language.value}</th>
                        <th class="font-medium cursor-pointer w-10">
                            <button class="hover:text-green-500" onclick={async () => {
                                if(DBState.db.characters[$selectedCharID].type === 'character'){
                                    const da = await selectMultipleFile(['png', 'webp', 'mp4', 'mp3', 'gif', 'jpeg', 'jpg', 'ttf', 'otf', 'css', 'webm', 'woff', 'woff2', 'svg', 'avif'])
                                    DBState.db.characters[$selectedCharID].additionalAssets = DBState.db.characters[$selectedCharID].additionalAssets ?? []
                                    if(!da){
                                        return
                                    }
                                    for(const f of da){
                                        const img = f.data
                                        const name = f.name
                                        const extension = name.split('.').pop().toLowerCase()
                                        const imgp = await saveAsset(img,'', extension)
                                        DBState.db.characters[$selectedCharID].additionalAssets.push([name, imgp, extension])
                                        DBState.db.characters[$selectedCharID].additionalAssets = DBState.db.characters[$selectedCharID].additionalAssets
                                    }
                                }
                            }}>
                                <PlusIcon />
                            </button>
                        </th>
                    </tr>
                    {#if (!DBState.db.characters[$selectedCharID].additionalAssets) || DBState.db.characters[$selectedCharID].additionalAssets.length === 0}
                        <tr>
                            <td class="text-textcolor2"> No Assets</td>
                        </tr>
                    {:else if visibleAdditionalAssets.length === 0}
                        <tr>
                            <td colspan="2" class="text-textcolor2 text-xs py-2">검색 결과가 없습니다.</td>
                        </tr>
                    {:else}
                        {#each visibleAdditionalAssets as item (item.entry[1] + ':' + item.origIdx)}
                            {@const assets = item.entry}
                            {@const i = item.origIdx}
                            {@const ext = getAdditionalAssetExt(assets)}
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
                                                {#if thumbSrc && DBState.db.useAdditionalAssetsPreview}
                                                    {#if ext === 'mp4'}
                                                    <!-- svelte-ignore a11y_media_has_caption -->
                                                        <video controls preload="none" class="w-28 rounded-md shrink-0"><source src={thumbSrc} type="video/mp4"></video>
                                                    {:else if ext === 'mp3'}
                                                        <audio controls preload="none" class="w-40 h-10 rounded-md shrink-0" loop><source src={thumbSrc} type="audio/mpeg"></audio>
                                                    {:else if ['png', 'webp', 'jpeg', 'jpg', 'gif', 'avif', 'svg'].includes(ext)}
                                                        <button
                                                            type="button"
                                                            class="block p-0 border-0 bg-transparent cursor-pointer shrink-0"
                                                            title="크게 보기"
                                                            onclick={() => {
                                                                const ch = DBState.db.characters[$selectedCharID] as character;
                                                                openAssetViewer(
                                                                    ch.name || language.additionalAssets,
                                                                    ch.additionalAssets,
                                                                    i,
                                                                    buildAssetViewerCallbacks(ch)
                                                                );
                                                            }}
                                                        >
                                                            <img src={thumbSrc} loading="lazy" decoding="async" class="block w-14 h-14 rounded-md object-cover object-top" alt={assets[0]}/>
                                                        </button>
                                                    {/if}
                                                {/if}
                                                <button
                                                    type="button"
                                                    class="px-1.5 py-0.5 rounded bg-darkbg border border-darkborderc text-[11px] text-textcolor2 hover:text-textcolor hover:border-blue-500 tabular-nums shrink-0 transition-colors"
                                                    title="클릭하여 번호로 바로 이동"
                                                    onclick={() => promptMoveAdditionalAsset(i)}
                                                >
                                                    #{i + 1}
                                                </button>
                                            </div>

                                            <div class="flex items-center gap-1 shrink-0">
                                                <button
                                                    type="button"
                                                    class="p-1.5 rounded bg-darkbg/80 border border-darkborderc text-textcolor2 hover:text-amber-400 hover:border-amber-500 transition-colors"
                                                    title="에셋 파일 교체 (이름·위치 유지)"
                                                    aria-label="에셋 교체"
                                                    onclick={() => replaceAdditionalAsset(i)}
                                                >
                                                    <RefreshCwIcon size={15} />
                                                </button>
                                                {#if DBState.db.useAdditionalAssetsPreview}
                                                    <button
                                                        type="button"
                                                        class="p-1.5 rounded bg-darkbg/80 border border-darkborderc hover:text-blue-400 hover:border-blue-500 transition-colors"
                                                        class:text-textcolor2={DBState.db.characters[$selectedCharID].prebuiltAssetExclude?.includes?.(assets[1])}
                                                        title="프리빌트 에셋 제외 토글"
                                                        onclick={() => {
                                                            DBState.db.characters[$selectedCharID].prebuiltAssetExclude ??= []
                                                            if(DBState.db.characters[$selectedCharID].prebuiltAssetExclude.includes(assets[1])){
                                                                DBState.db.characters[$selectedCharID].prebuiltAssetExclude = DBState.db.characters[$selectedCharID].prebuiltAssetExclude.filter((e) => e !== assets[1])
                                                            }
                                                            else {
                                                                DBState.db.characters[$selectedCharID].prebuiltAssetExclude.push(assets[1])
                                                            }
                                                        }}
                                                    >
                                                        {#if DBState.db.characters[$selectedCharID]?.prebuiltAssetExclude?.includes?.(assets[1])}
                                                            <ImageOffIcon size={15} />
                                                        {:else}
                                                            <ImageIcon size={15} />
                                                        {/if}
                                                    </button>
                                                {/if}
                                                <button
                                                    type="button"
                                                    class="p-1.5 rounded bg-darkbg/80 border border-darkborderc text-textcolor2 hover:text-red-400 hover:border-red-500 transition-colors"
                                                    title="에셋 삭제"
                                                    aria-label="에셋 삭제"
                                                    onclick={() => {
                                                        if(DBState.db.characters[$selectedCharID].type === 'character'){
                                                            DBState.db.characters[$selectedCharID].chats[DBState.db.characters[$selectedCharID].chatPage].fmIndex = -1
                                                            let additionalAssets = [...DBState.db.characters[$selectedCharID].additionalAssets]
                                                            additionalAssets.splice(i, 1)
                                                            DBState.db.characters[$selectedCharID].additionalAssets = additionalAssets
                                                        }
                                                    }}
                                                >
                                                    <TrashIcon size={15} />
                                                </button>
                                            </div>
                                        </div>
                                        <TextInput size="sm" fullwidth marginBottom bind:value={DBState.db.characters[$selectedCharID].additionalAssets[i][0]} placeholder="..." />
                                    </div>
                                </td>
                            </tr>
                        {/each}
                        {#if assetVisibleCount < filteredAdditionalAssets.length}
                            <tr>
                                <td colspan="2" class="py-2 text-center">
                                    <div class="flex items-center justify-center gap-2">
                                        <button
                                            type="button"
                                            class="px-3 py-1.5 rounded border border-darkborderc bg-darkbg text-xs text-textcolor hover:border-blue-500 transition-colors"
                                            onclick={() => { assetVisibleCount = Math.min(filteredAdditionalAssets.length, assetVisibleCount + ASSET_ROW_PAGE_SIZE) }}
                                        >
                                            더 보기 ({assetVisibleCount} / {filteredAdditionalAssets.length})
                                        </button>
                                        {#if filteredAdditionalAssets.length <= 250}
                                            <button
                                                type="button"
                                                class="px-3 py-1.5 rounded border border-darkborderc bg-darkbg/60 text-xs text-textcolor2 hover:text-textcolor transition-colors"
                                                onclick={() => { assetVisibleCount = filteredAdditionalAssets.length }}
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
{:else if $CharConfigSubMenu === 3}
    {#if !$MobileGUI}
        <h2 class="mb-2 text-2xl font-bold mt-2 risu-charconfig-title">{language.loreBook} <Help key="lorebook"/></h2>
    {/if}
    <LoreBook />
{:else if $CharConfigSubMenu === 4}
    {#if DBState.db.characters[$selectedCharID].type === 'character'}
        {#if !$MobileGUI}
            <h2 class="mb-2 text-2xl font-bold mt-2 risu-charconfig-title">{language.scripts}</h2>
        {/if}

        <span class="text-textcolor mt-2">{language.backgroundHTML} <Help key="backgroundHTML" /></span>
        <TextAreaInput highlight margin="both" autocomplete="off" editorTitle={language.backgroundHTML} popupLanguage="html" bind:value={DBState.db.characters[$selectedCharID].backgroundHTML}></TextAreaInput>

        <span class="text-textcolor mt-4">{language.regexScript} <Help key="regexScript"/></span>
        <RegexList bind:value={DBState.db.characters[$selectedCharID].customscript} />
        <div class="text-textcolor2 mt-2 flex gap-2 risu-icon-row">
            <button class="font-medium cursor-pointer hover:text-green-500" onclick={() => {
                if(DBState.db.characters[$selectedCharID].type === 'character'){
                    let script = DBState.db.characters[$selectedCharID].customscript
                    script.push({
                    comment: "",
                    in: "",
                    out: "",
                    type: "editinput"
                    })
                    DBState.db.characters[$selectedCharID].customscript = script
                }
            }}><PlusIcon /></button>
            <button class="font-medium cursor-pointer hover:text-green-500" onclick={() => {
                exportRegex(DBState.db.characters[$selectedCharID].customscript)
            }}><DownloadIcon /></button>
            <button class="font-medium cursor-pointer hover:text-green-500" onclick={async () => {
                DBState.db.characters[$selectedCharID].customscript = await importRegex(DBState.db.characters[$selectedCharID].customscript)
            }}><HardDriveUploadIcon /></button>
        </div>

        <span class="text-textcolor mt-4">{language.triggerScript} <Help key="triggerScript"/></span>
        <TriggerList bind:value={(DBState.db.characters[$selectedCharID] as character).triggerscript} lowLevelAble={DBState.db.characters[$selectedCharID].lowLevelAccess} />

        <OnboardingEditor />


        {#if DBState.db.characters[$selectedCharID].virtualscript || DBState.db.showUnrecommended}
            <span class="text-textcolor mt-4">{language.charjs} <Help key="charjs" unrecommended/></span>
            <TextAreaInput margin="both" autocomplete="off" bind:value={DBState.db.characters[$selectedCharID].virtualscript}></TextAreaInput>
        {/if}
    {/if}
{:else if $CharConfigSubMenu === 6}

    <!-- Edit-protected characters only get the remove button -->
    {#if licensed !== 'private'}
        {#if DBState.db.characters[$selectedCharID].license !== 'CC BY-NC-SA 4.0'
        && DBState.db.characters[$selectedCharID].license !== 'CC BY-SA 4.0'
        }
            <Button size="lg" onclick={async () => {
                if(await alertTOS()){
                    $ShowRealmFrameStore = 'character'
                }
            }} className="mt-2 risu-share-main">
                {#if DBState.db.characters[$selectedCharID].realmId}
                    {language.updateRealm}
                {:else}
                    {language.shareCloud}
                {/if}
            </Button>
        {/if}

        {#if DBState.db.characters[$selectedCharID].license !== 'CC BY-NC-SA 4.0'
            && DBState.db.characters[$selectedCharID].license !== 'CC BY-SA 4.0'
            && DBState.db.characters[$selectedCharID].license !== 'CC BY-ND 4.0'
            && DBState.db.characters[$selectedCharID].license !== 'CC BY-NC-ND 4.0'
            }
            <Button size="sm" onclick={async () => {
                const res = await exportChar($selectedCharID)
            }} className="mt-2 risu-share-btn">{language.exportCharacter}</Button>
        {/if}
    {/if}

    <Button onclick={async () => {
        removeChar($selectedCharID, DBState.db.characters[$selectedCharID].name)
    }} className="mt-2 risu-share-btn risu-share-remove" size="sm">{ DBState.db.characters[$selectedCharID].type === 'group' ? language.removeGroup : language.removeCharacter}</Button>
    
{:else if $CharConfigSubMenu === 5}
    {#if DBState.db.characters[$selectedCharID].type === 'character'}
        {#if !$MobileGUI}
            <h2 class="mb-2 text-2xl font-bold mt-2 risu-charconfig-title">TTS</h2>
        {/if}
        <span class="text-textcolor">{language.provider}</span>
        <SelectInput className="mb-4 mt-2" bind:value={DBState.db.characters[$selectedCharID].ttsMode} onchange={(e) => {
            if(DBState.db.characters[$selectedCharID].type === 'character'){
                (DBState.db.characters[$selectedCharID] as character).ttsSpeech = ''
            }
        }}>
            <OptionInput value="">{language.disabled}</OptionInput>
            <OptionInput value="elevenlab">ElevenLabs</OptionInput>
            <OptionInput value="webspeech">Web Speech</OptionInput>
            <OptionInput value="VOICEVOX">VOICEVOX</OptionInput>
            <OptionInput value="openai">OpenAI</OptionInput>
            <OptionInput value="novelai">NovelAI</OptionInput>
            <OptionInput value="huggingface">Huggingface</OptionInput>
            <OptionInput value="vits">VITS</OptionInput>
            <OptionInput value="gptsovits">GPT-SoVITS</OptionInput>
            <OptionInput value="fishspeech">fish-speech</OptionInput>
        </SelectInput>
        

        {#if DBState.db.characters[$selectedCharID].ttsMode === 'webspeech'}
            {#if !speechSynthesis}
                <span class="text-textcolor">Web Speech isn't supported in your browser or OS</span>
            {:else}
                <span class="text-textcolor">{language.Speech}</span>
                <SelectInput className="mb-4 mt-2" bind:value={(DBState.db.characters[$selectedCharID] as character).ttsSpeech}>
                    <OptionInput value="">Auto</OptionInput>
                    {#each getWebSpeechTTSVoices() as voice}
                        <OptionInput value={voice}>{voice}</OptionInput>
                    {/each}
                </SelectInput>
                {#if (DBState.db.characters[$selectedCharID] as character).ttsSpeech !== ''}
                    <span class="text-red-400 text-sm">{language.ttsAutoImportWarning}</span>
                {/if}
            {/if}
        {:else if DBState.db.characters[$selectedCharID].ttsMode === 'elevenlab'}
            <span class="text-sm mb-2 text-textcolor2">{language.elevenLabsKeyLocationHint}</span>
            {#await getElevenTTSVoices() then voices}
                <span class="text-textcolor">{language.Speech}</span>
                <SelectInput className="mb-4 mt-2" bind:value={(DBState.db.characters[$selectedCharID] as character).ttsSpeech}>
                    <OptionInput value="">Unset</OptionInput>
                        {#each voices as voice}
                            <OptionInput value={voice.voice_id}>{voice.name}</OptionInput>
                        {/each}
                </SelectInput>
            {/await}
         {:else if DBState.db.characters[$selectedCharID].ttsMode === 'VOICEVOX'}
                <span class="text-textcolor">Speaker</span>
                <SelectInput className="mb-4 mt-2" bind:value={DBState.db.characters[$selectedCharID].voicevoxConfig.speaker}>
                    {#await getVOICEVOXVoices() then voices}
                        {#each voices as voice}
                            <OptionInput value={voice.list}  selected={DBState.db.characters[$selectedCharID].voicevoxConfig.speaker === voice.list}>{voice.name}</OptionInput>
                        {/each}
                    {/await}
                </SelectInput>
                {#if DBState.db.characters[$selectedCharID].voicevoxConfig.speaker}
                <span class="text=neutral-200">Style</span>
                <SelectInput className="mb-4 mt-2" bind:value={DBState.db.characters[$selectedCharID].ttsSpeech}>
                {#each JSON.parse(DBState.db.characters[$selectedCharID].voicevoxConfig.speaker) as styles}
                        <OptionInput value={styles.id} selected={DBState.db.characters[$selectedCharID].ttsSpeech === styles.id}>{styles.name}</OptionInput>
                {/each}
                </SelectInput>
                {/if}
                <span class="text-textcolor">Speed scale</span>
                <NumberInput size={"sm"} marginBottom bind:value={DBState.db.characters[$selectedCharID].voicevoxConfig.SPEED_SCALE}/>

                <span class="text-textcolor">Pitch scale</span>
                <NumberInput size={"sm"} marginBottom bind:value={DBState.db.characters[$selectedCharID].voicevoxConfig.PITCH_SCALE}/>

                <span class="text-textcolor">Volume scale</span>
                <NumberInput size={"sm"} marginBottom bind:value={DBState.db.characters[$selectedCharID].voicevoxConfig.VOLUME_SCALE}/>

                <span class="text-textcolor">Intonation scale</span>
                <NumberInput size={"sm"} marginBottom bind:value={DBState.db.characters[$selectedCharID].voicevoxConfig.INTONATION_SCALE}/>
                <span class="text-sm mb-2 text-textcolor2">To use VOICEVOX, you need to run a colab and put the localtunnel URL in "Settings → Other Bots". https://colab.research.google.com/drive/1tyeXJSklNfjW-aZJAib1JfgOMFarAwze</span>
        {:else if DBState.db.characters[$selectedCharID].ttsMode === 'novelai' && ttsConfigReady}
            <span class="text-textcolor">Custom Voice Seed</span>
            <Check bind:check={DBState.db.characters[$selectedCharID].naittsConfig.customvoice}/>
            {#if !DBState.db.characters[$selectedCharID].naittsConfig.customvoice}
                <span class="text-textcolor">Voice</span>
                <SelectInput className="mb-4 mt-2" bind:value={DBState.db.characters[$selectedCharID].naittsConfig.voice}>
                    {#await getNovelAIVoices() then voices}
                        {#each voices as voiceGroup}
                            <optgroup label={voiceGroup.gender} class="bg-darkbg appearance-none">
                                {#each voiceGroup.voices as voice}
                                    <OptionInput value={voice} selected={DBState.db.characters[$selectedCharID].naittsConfig.voice === voice}>{voice}</OptionInput>
                                {/each}
                            </optgroup>
                        {/each}
                    {/await}
                </SelectInput>
            {:else}
                <span class="text-textcolor">Voice</span>
                <TextInput size={"sm"} bind:value={DBState.db.characters[$selectedCharID].naittsConfig.voice}/>
            {/if}
            <span class="text-textcolor">Version</span>
            <SelectInput className="mb-4 mt-2" bind:value={DBState.db.characters[$selectedCharID].naittsConfig.version}>
                <OptionInput value="v1">v1</OptionInput>
                <OptionInput value="v2">v2</OptionInput>
            </SelectInput>
        {:else if DBState.db.characters[$selectedCharID].ttsMode === 'openai' && ttsConfigReady}
            <span class="text-textcolor">Voice</span>
            {#if !DBState.db.characters[$selectedCharID].oaiTTSConfig?.enabled}
                <SelectInput className="mb-4 mt-2" bind:value={DBState.db.characters[$selectedCharID].oaiVoice}>
                    <OptionInput value="">Unset</OptionInput>
                    {#each oaiVoices as voice}
                        <OptionInput value={voice}>{voice}</OptionInput>
                    {/each}
                </SelectInput>
            {:else}
                <TextInput className="mb-4 mt-2"
                    bind:value={DBState.db.characters[$selectedCharID].oaiTTSConfig.voice}
                    placeholder={DBState.db.characters[$selectedCharID].oaiVoice || 'alloy'} />
            {/if}

            <span class="text-textcolor">Advanced (OpenAI-compatible endpoint)</span>
            <Check bind:check={DBState.db.characters[$selectedCharID].oaiTTSConfig.enabled} />

            {#if DBState.db.characters[$selectedCharID].oaiTTSConfig?.enabled}
                <span class="text-textcolor">Base URL</span>
                <TextInput className="mb-4 mt-2"
                    bind:value={DBState.db.characters[$selectedCharID].oaiTTSConfig.baseURL}
                    placeholder="https://api.openai.com/v1" />

                <span class="text-textcolor">API Key (overrides global)</span>
                <TextInput className="mb-4 mt-2" hideText={DBState.db.hideApiKey}
                    bind:value={DBState.db.characters[$selectedCharID].oaiTTSConfig.apiKey}
                    placeholder="Leave empty to use global OpenAI API key" />

                <span class="text-textcolor">Model</span>
                <TextInput className="mb-4 mt-2"
                    bind:value={DBState.db.characters[$selectedCharID].oaiTTSConfig.model}
                    placeholder="tts-1" />

                <span class="text-textcolor">Response Format</span>
                <SelectInput className="mb-4 mt-2"
                    bind:value={DBState.db.characters[$selectedCharID].oaiTTSConfig.format}>
                    <OptionInput value="mp3">mp3</OptionInput>
                    <OptionInput value="opus">opus</OptionInput>
                    <OptionInput value="aac">aac</OptionInput>
                    <OptionInput value="flac">flac</OptionInput>
                    <OptionInput value="wav">wav</OptionInput>
                    <OptionInput value="pcm">pcm</OptionInput>
                </SelectInput>
            {/if}
        {:else if DBState.db.characters[$selectedCharID].ttsMode === 'huggingface'}
            <span class="text-textcolor">Model</span>
            <TextInput className="mb-4 mt-2" bind:value={DBState.db.characters[$selectedCharID].hfTTS.model} />

            <span class="text-textcolor">Language</span>
            <TextInput className="mb-4 mt-2" bind:value={DBState.db.characters[$selectedCharID].hfTTS.language} placeholder="en" />
        {:else if DBState.db.characters[$selectedCharID].ttsMode === 'vits'}
            {#if DBState.db.characters[$selectedCharID].vits}
                <span class="text-textcolor">{DBState.db.characters[$selectedCharID].vits.name ?? 'Unnamed VitsModel'}</span>
            {:else}
                <span class="text-textcolor">No Model</span>
            {/if}
            <Button onclick={async () => {
                const model = await registerOnnxModel()
                if(model && DBState.db.characters[$selectedCharID].type === 'character'){
                    DBState.db.characters[$selectedCharID].vits = model
                }
            }}>{language.selectModel}</Button>
        {:else if DBState.db.characters[$selectedCharID].ttsMode === 'gptsovits' && ttsConfigReady}
            <span class="text-textcolor">Volume</span>
            <SliderInput min={0.0} max={1.0} step={0.01} fixed={2} bind:value={DBState.db.characters[$selectedCharID].gptSoVitsConfig.volume}/>
            <span class="text-textcolor">URL</span>
            <TextInput className="mb-4 mt-2" bind:value={DBState.db.characters[$selectedCharID].gptSoVitsConfig.url}/>

            <span class="text-textcolor">Use Auto Path</span>
            <Check bind:check={DBState.db.characters[$selectedCharID].gptSoVitsConfig.use_auto_path}/>

            {#if !DBState.db.characters[$selectedCharID].gptSoVitsConfig.use_auto_path}
                <span class="text-textcolor">Reference Audio Path (e.g. C:/Users/user/Downloads/GPT-SoVITS-v2-240821)</span>
                <TextInput className="mb-4 mt-2" bind:value={DBState.db.characters[$selectedCharID].gptSoVitsConfig.ref_audio_path}/>
            {/if}

            <span class="text-textcolor">Use Long Audio</span>
            <Check bind:check={DBState.db.characters[$selectedCharID].gptSoVitsConfig.use_long_audio}/>

            <span class="text-textcolor">Reference Audio Data (3~10s audio file)</span>
            <Button onclick={async () => {
                const audio = await selectSingleFile([
                    'wav',
                    'ogg',
                    'aac',
                    'mp3'
                ])
                if(!audio){
                    return null
                }
                const saveId = await saveAsset(audio.data)
                DBState.db.characters[$selectedCharID].gptSoVitsConfig.ref_audio_data = {
                    fileName: audio.name,
                    assetId: saveId
                }

            }}
            className="h-10">
                
                {#if DBState.db.characters[$selectedCharID].gptSoVitsConfig.ref_audio_data.assetId === '' || DBState.db.characters[$selectedCharID].gptSoVitsConfig.ref_audio_data.assetId === undefined}
                    {language.selectFile}
                {:else}
                    {DBState.db.characters[$selectedCharID].gptSoVitsConfig.ref_audio_data.fileName}
                {/if}
            </Button>
            <span class="text-textcolor">Text Language</span>
            <SelectInput className="mb-4 mt-2" bind:value={DBState.db.characters[$selectedCharID].gptSoVitsConfig.text_lang}>
                <OptionInput value="auto">Multi-language Mixed</OptionInput>
                <OptionInput value="auto_yue">Multi-language Mixed (Cantonese)</OptionInput>
                <OptionInput value="en">English</OptionInput>
                <OptionInput value="zh">Chinese-English Mixed</OptionInput>
                <OptionInput value="ja">Japanese-English Mixed</OptionInput>
                <OptionInput value="yue">Cantonese-English Mixed</OptionInput>
                <OptionInput value="ko">Korean-English Mixed</OptionInput>
                <OptionInput value="all_zh">Chinese</OptionInput>
                <OptionInput value="all_ja">Japanese</OptionInput>
                <OptionInput value="all_yue">Cantonese</OptionInput>
                <OptionInput value="all_ko">Korean</OptionInput>
            </SelectInput>

            {#if !DBState.db.characters[$selectedCharID].gptSoVitsConfig.use_long_audio}
                <span class="text-textcolor">Use Reference Audio Script</span>
                <Check bind:check={DBState.db.characters[$selectedCharID].gptSoVitsConfig.use_prompt}/>
            {/if}

            {#if DBState.db.characters[$selectedCharID].gptSoVitsConfig.use_prompt && !DBState.db.characters[$selectedCharID].gptSoVitsConfig.use_long_audio}
                <span class="text-textcolor">Reference Audio Script</span>
                <TextAreaInput className="mb-4 mt-2" bind:value={DBState.db.characters[$selectedCharID].gptSoVitsConfig.prompt}/>
            {/if}

            <span class="text-textcolor">Reference Audio Language</span>
            <SelectInput className="mb-4 mt-2" bind:value={DBState.db.characters[$selectedCharID].gptSoVitsConfig.prompt_lang}>
                <OptionInput value="auto">Multi-language Mixed</OptionInput>
                <OptionInput value="auto_yue">Multi-language Mixed (Cantonese)</OptionInput>
                <OptionInput value="en">English</OptionInput>
                <OptionInput value="zh">Chinese-English Mixed</OptionInput>
                <OptionInput value="ja">Japanese-English Mixed</OptionInput>
                <OptionInput value="yue">Cantonese-English Mixed</OptionInput>
                <OptionInput value="ko">Korean-English Mixed</OptionInput>
                <OptionInput value="all_zh">Chinese</OptionInput>
                <OptionInput value="all_ja">Japanese</OptionInput>
                <OptionInput value="all_yue">Cantonese</OptionInput>
                <OptionInput value="all_ko">Korean</OptionInput>
            </SelectInput>
            <span class="text-textcolor">Top P</span>
            <SliderInput min={0.0} max={1.0} step={0.05} fixed={2} bind:value={DBState.db.characters[$selectedCharID].gptSoVitsConfig.top_p}/>

            <span class="text-textcolor">Temperature</span>
            <SliderInput min={0.0} max={1.0} step={0.05} fixed={2} bind:value={DBState.db.characters[$selectedCharID].gptSoVitsConfig.temperature}/>

            <span class="text-textcolor">Speed</span>
            <SliderInput min={0.6} max={1.65} step={0.05} fixed={2} bind:value={DBState.db.characters[$selectedCharID].gptSoVitsConfig.speed}/>

            <span class="text-textcolor">Top K</span>
            <SliderInput min={1} max={100} step={1} bind:value={DBState.db.characters[$selectedCharID].gptSoVitsConfig.top_k}/>

            <span class="text-textcolor">Text Split Method</span>
            <SelectInput className="mb-4 mt-2" bind:value={DBState.db.characters[$selectedCharID].gptSoVitsConfig.text_split_method}>
                <OptionInput value="cut0">Cut 0 (No splitting)</OptionInput>
                <OptionInput value="cut1">Cut 1 (Split every 4 sentences)</OptionInput>
                <OptionInput value="cut2">Cut 2 (Split every 50 characters)</OptionInput>
                <OptionInput value="cut3">Cut 3 (Split by Chinese periods)</OptionInput>
                <OptionInput value="cut4">Cut 4 (Split by English periods)</OptionInput>
                <OptionInput value="cut5">Cut 5 (Split by various punctuation marks)</OptionInput>
            </SelectInput>        
        {:else if DBState.db.characters[$selectedCharID].ttsMode === 'fishspeech' && ttsConfigReady}
            {#await getFishSpeechModels()}
                <span class="text-textcolor">Loading...</span>
            {:then}
                <span class="text-textcolor">Model</span>
                <SelectInput className="mb-4 mt-2" bind:value={DBState.db.characters[$selectedCharID].fishSpeechConfig.model._id}>
                    <OptionInput value="">Not selected</OptionInput>
                    {#each fishSpeechModels as model}
                        <OptionInput value={model._id}>
                            <div class="flex items-center">
                                <span>{model.title}</span>
                                <span class="text-sm text-textcolor2">{model.description}</span>
                            </div>
                        </OptionInput>
                    {/each}
                </SelectInput>
            {:catch}
                <span class="text-textcolor">{language.modelFetchError}</span>
            {/await}

            <span class="text-textcolor">Chunk Length</span>
            <NumberInput className="mb-4 mt-2" bind:value={DBState.db.characters[$selectedCharID].fishSpeechConfig.chunk_length}/>

            <span class="mt-2 text-textcolor">Normalize</span>
            <Check className="mb-4 mt-2" bind:check={DBState.db.characters[$selectedCharID].fishSpeechConfig.normalize}/>
        {/if}
        {#if DBState.db.characters[$selectedCharID].ttsMode}
            <div class="flex items-center mt-2">
                <Check bind:check={DBState.db.characters[$selectedCharID].ttsReadOnlyQuoted} name={language.ttsReadOnlyQuoted}/>
            </div>
        {/if}
    {/if}
{:else if $CharConfigSubMenu === 2}
    {#if !$MobileGUI}
        <h2 class="mb-2 text-2xl font-bold mt-2 risu-charconfig-title">{language.advancedSettings}</h2>
    {/if}
        {#if DBState.db.characters[$selectedCharID].type !== 'group'}
        <span class="text-textcolor mt-2">Bias <Help key="bias"/></span>
        <div class="w-full max-w-full border border-selected rounded-md p-2 mb-2 risu-panel">

        <table class="w-full max-w-full tabler mt-2">
            <tbody>
            <tr>
                <th class="font-medium w-1/2">Bias</th>
                <th class="font-medium w-1/3">{language.value}</th>
                <th>
                    <button class="font-medium cursor-pointer hover:text-green-500" onclick={() => {
                        if(DBState.db.characters[$selectedCharID].type === 'character'){
                            (DBState.db.characters[$selectedCharID] as character).bias.push(['', 0])
                        }
                    }}><PlusIcon /></button>
                </th>
            </tr>
            {#if (DBState.db.characters[$selectedCharID] as character).bias.length === 0}
                <tr>
                    <td colspan="3">{language.noBias}</td>

                </tr>
            {/if}
            {#each (DBState.db.characters[$selectedCharID] as character).bias as bias, i}
                <tr class="align-middle text-center">
                    <td class="font-medium truncate w-1/2">
                        <TextInput fullh fullwidth bind:value={(DBState.db.characters[$selectedCharID] as character).bias[i][0]} placeholder="string" />
                    </td> 
                    <td class="font-medium truncate w-1/3">
                        <NumberInput fullh fullwidth bind:value={(DBState.db.characters[$selectedCharID] as character).bias[i][1]} max={100} min={-100} />
                    </td>
                    <td>
                        <button class="font-medium flex justify-center items-center w-full h-full cursor-pointer hover:text-green-500" onclick={() => {
                            if(DBState.db.characters[$selectedCharID].type === 'character'){
                                (DBState.db.characters[$selectedCharID] as character).bias.splice(i, 1)
                            }
                        }}><TrashIcon /></button>
                    </td>
                </tr>
            {/each}
            </tbody>
            
        </table>
        </div>

        <span class="text-textcolor">{language.exampleMessage} <Help key="exampleMessage"/></span>
        <TextAreaInput highlight margin="both" autocomplete="off" editorTitle={language.exampleMessage} bind:value={DBState.db.characters[$selectedCharID].exampleMessage}></TextAreaInput>

        <span class="text-textcolor">{language.creatorNotes} <Help key="creatorQuotes"/></span>
        <MultiLangInput bind:value={DBState.db.characters[$selectedCharID].creatorNotes} className="my-2" onInput={() => {
            DBState.db.characters[$selectedCharID].removedQuotes = false
        }}></MultiLangInput>

        <span class="text-textcolor">{language.systemPrompt} <Help key="systemPrompt"/></span>
        <TextAreaInput highlight margin="both" autocomplete="off" editorTitle={language.systemPrompt} bind:value={DBState.db.characters[$selectedCharID].systemPrompt}></TextAreaInput>

        <span class="text-textcolor">{language.replaceGlobalNote} <Help key="replaceGlobalNote"/></span>
        <TextAreaInput highlight margin="both" autocomplete="off" editorTitle={language.replaceGlobalNote} bind:value={DBState.db.characters[$selectedCharID].replaceGlobalNote}></TextAreaInput>

        <span class="text-textcolor mt-2">{language.additionalText} <Help key="additionalText" /></span>
        <TextAreaInput highlight margin="both" autocomplete="off" editorTitle={language.additionalText} bind:value={DBState.db.characters[$selectedCharID].additionalText}></TextAreaInput>

        {#if DBState.db.showUnrecommended || DBState.db.characters[$selectedCharID].personality.length > 3}
            <span class="text-textcolor">{language.personality} <Help key="personality" unrecommended/></span>
            <TextAreaInput highlight margin="both" autocomplete="off" editorTitle={language.personality} bind:value={DBState.db.characters[$selectedCharID].personality}></TextAreaInput>
        {/if}
        {#if DBState.db.showUnrecommended || DBState.db.characters[$selectedCharID].scenario.length > 3}
            <span class="text-textcolor">{language.scenario} <Help key="scenario" unrecommended/></span>
            <TextAreaInput highlight margin="both" autocomplete="off" editorTitle={language.scenario} bind:value={DBState.db.characters[$selectedCharID].scenario}></TextAreaInput>
        {/if}

        <span class="text-textcolor mt-2">{language.defaultVariables} <Help key="defaultVariables" /></span>
        <TextAreaInput margin="both" autocomplete="off" editorTitle={language.defaultVariables} bind:value={DBState.db.characters[$selectedCharID].defaultVariables}></TextAreaInput>

        <span class="text-textcolor mt-2">{language.translatorNote} <Help key="translatorNote" /></span>
        <TextAreaInput margin="both" autocomplete="off" editorTitle={language.translatorNote} bind:value={DBState.db.characters[$selectedCharID].translatorNote}></TextAreaInput>

        <span class="text-textcolor mt-2">{language.customPromptTemplateToggle} <Help key="customPromptTemplateToggle" /></span>
        <TextAreaInput margin="both" autocomplete="off" editorTitle={language.customPromptTemplateToggle} bind:value={DBState.db.characters[$selectedCharID].customModuleToggle}></TextAreaInput>

        <span class="text-textcolor">{language.creator}</span>
        <TextInput size="sm" autocomplete="off" bind:value={DBState.db.characters[$selectedCharID].additionalData.creator} />

        <span class="text-textcolor">{language.CharVersion}</span>
        <TextInput size="sm" bind:value={DBState.db.characters[$selectedCharID].additionalData.character_version}/>

        <span class="text-textcolor">{language.nickname} <Help key="nickname" /></span>
        <TextInput size="sm" bind:value={DBState.db.characters[$selectedCharID].nickname}/>

        <span class="text-textcolor">{language.depthPrompt}</span>
        <div class="flex justify-center items-center risu-field-row">
            <NumberInput size="sm" bind:value={DBState.db.characters[$selectedCharID].depth_prompt.depth} className="w-12"/>
            <TextInput size="sm" bind:value={DBState.db.characters[$selectedCharID].depth_prompt.prompt} className="flex-1"/>
        </div>

        <span class="text-textcolor mt-2">{language.altGreet}</span>
        <div class="w-full max-w-full border border-selected rounded-md p-2 risu-panel">
            <table class="contain w-full max-w-full tabler mt-2">
                <tbody>
                <tr>
                    <th class="font-medium">{language.value}</th>
                    <th class="font-medium cursor-pointer w-8">
                        <button class="hover:text-green-500" onclick={() => {
                            if(DBState.db.characters[$selectedCharID].type === 'character'){
                                let alternateGreetings = DBState.db.characters[$selectedCharID].alternateGreetings
                                alternateGreetings.push('')
                                DBState.db.characters[$selectedCharID].alternateGreetings = alternateGreetings
                            }
                        }}>
                            <PlusIcon />
                        </button>
                    </th>
                </tr>
                {#if DBState.db.characters[$selectedCharID].alternateGreetings.length === 0}
                    <tr>
                        <td colspan="3">{language.noData}</td>
                    </tr>
                {/if}
                {#each DBState.db.characters[$selectedCharID].alternateGreetings as bias, i}
                    <tr>
                        <td class="font-medium truncate">
                            <TextAreaInput highlight editorTitle={`${language.altGreet} #${i + 1}`} bind:value={DBState.db.characters[$selectedCharID].alternateGreetings[i]} placeholder="..." fullwidth />
                        </td>
                        <th class="font-medium cursor-pointer w-8">
                            <div class="flex flex-col items-center">
                                <button class="hover:text-blue-500 p-1" onclick={() => moveAlternateGreetingUp(i)} disabled={i === 0}>
                                    <ArrowUp size={16} />
                                </button>
                                <button class="hover:text-blue-500 p-1" onclick={() => moveAlternateGreetingDown(i)} disabled={i === DBState.db.characters[$selectedCharID].alternateGreetings.length - 1}>
                                    <ArrowDown size={16} />
                                </button>
                                <button class="hover:text-red-500 p-1" onclick={() => {
                                    if(DBState.db.characters[$selectedCharID].type === 'character'){
                                        DBState.db.characters[$selectedCharID].chats[DBState.db.characters[$selectedCharID].chatPage].fmIndex = -1
                                        let alternateGreetings = DBState.db.characters[$selectedCharID].alternateGreetings
                                        alternateGreetings.splice(i, 1)
                                        DBState.db.characters[$selectedCharID].alternateGreetings = alternateGreetings
                                    }
                                }}>
                                    <TrashIcon size={16} />
                                </button>
                            </div>
                        </th>
                    </tr>
                {/each}
            </tbody>
            </table>
        </div>

        <div class="flex items-center mt-4">
            <Check bind:check={DBState.db.characters[$selectedCharID].lowLevelAccess} name={language.lowLevelAccess}/>
            <span> <Help key="lowLevelAccess" name={language.lowLevelAccess}/></span>
        </div>

        <div class="flex items-center mt-4">
            <Check bind:check={DBState.db.characters[$selectedCharID].hideChatIcon} name={language.hideChatIcon}/>
        </div>

        <div class="flex items-center mt-4">
            <Check bind:check={DBState.db.characters[$selectedCharID].utilityBot} name={language.utilityBot}/>
            <span> <Help key="utilityBot" name={language.utilityBot}/></span>
        </div>

        <div class="flex items-center mt-4">
            <Check bind:check={DBState.db.characters[$selectedCharID].escapeOutput} name={language.escapeOutput}/>
        </div>

        {#if DBState.db.supaModelType !== 'none' && DBState.db.hypav2}
            <Button
                onclick={() => {
                    DBState.db.characters[$selectedCharID].chats[DBState.db.characters[$selectedCharID].chatPage].hypaV2Data ??= {
                        lastMainChunkID: 0,
                        mainChunks: [],
                        chunks: [],
                    }
                    showHypaV2Alert()
                }}
                className="mt-4"
            >
                {language.hypaMemoryV2Modal}
            </Button>
        {:else if DBState.db.hypaV3}
            <Button
                onclick={() => {
                    $hypaV3ModalOpen = true
                }}
                className="mt-4"
            >
                {language.hypaMemoryV3Modal}
            </Button>
        {:else if DBState.db.characters[$selectedCharID].chats[DBState.db.characters[$selectedCharID].chatPage].supaMemoryData && DBState.db.characters[$selectedCharID].chats[DBState.db.characters[$selectedCharID].chatPage].supaMemoryData.length > 4 || DBState.db.characters[$selectedCharID].supaMemory}
            <span class="text-textcolor mt-4">{language.SuperMemory}</span>
            <TextAreaInput margin="both" autocomplete="off" bind:value={DBState.db.characters[$selectedCharID].chats[DBState.db.characters[$selectedCharID].chatPage].supaMemoryData}></TextAreaInput>
        {/if}

        <Button
            onclick={applyModule}
            className="mt-4"
        >
            {language.applyModule}
        </Button>

        <Button
            onclick={async () => {
                const char = getCurrentCharacter()
                if(char.type === 'group'){
                    return
                }
                const m = convertCharacterToModule(char)
                DBState.db.modules.push(m)
                alertNormal(language.successfullyConverted)
            }}
            className="mt-4"
        >
            {language.convertToModule}
        </Button>
    {:else}
        {#if DBState.db.characters[$selectedCharID].chats[DBState.db.characters[$selectedCharID].chatPage].supaMemoryData && DBState.db.characters[$selectedCharID].chats[DBState.db.characters[$selectedCharID].chatPage].supaMemoryData.length > 4 || DBState.db.characters[$selectedCharID].supaMemory}
            <span class="text-textcolor mt-4">{language.SuperMemory}</span>
            <TextAreaInput margin="both" autocomplete="off" bind:value={DBState.db.characters[$selectedCharID].chats[DBState.db.characters[$selectedCharID].chatPage].supaMemoryData}></TextAreaInput>
        {/if}

        <div class="flex items-center mt-4">
            <Check bind:check={DBState.db.characters[$selectedCharID].lowLevelAccess} name={language.lowLevelAccess}/>
            <span> <Help key="lowLevelAccess" name={language.lowLevelAccess}/></span>
        </div>
    {/if}
{/if}


<style>

    .tabler {
    table-layout: fixed;
    }

    .tabler td {
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .char-grid{
        display: grid;
        grid-template-columns: auto 1fr auto;
    }
</style>