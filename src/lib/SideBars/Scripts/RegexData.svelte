<script lang="ts">
    import { onDestroy } from "svelte";
    import { CheckIcon, CopyIcon, DownloadIcon, EraserIcon, Maximize2Icon, XIcon } from "@lucide/svelte";
    import { openFullscreenEditor } from "src/ts/gui/fullscreenEditorStore.svelte";
    import { copyTextToClipboard } from "src/ts/gui/clipboard";
    import { exportSingleRegex } from "src/ts/process/scripts";
    import { language } from "src/lang";
    import { ReloadGUIPointer, requestGuiReload } from "src/ts/stores.svelte";
    import { alertConfirm } from "src/ts/alert";
    import type { customscript } from "src/ts/storage/database.svelte";
    import Check from "../../UI/GUI/CheckInput.svelte";
    import TextInput from "../../UI/GUI/TextInput.svelte";
    import TextAreaInput from "../../UI/GUI/TextAreaInput.svelte";
    import SelectInput from "../../UI/GUI/SelectInput.svelte";
    import OptionInput from "../../UI/GUI/OptionInput.svelte";
    import Accordion from "src/lib/UI/Accordion.svelte";
  import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
  
interface Props {
    value: customscript;
    onRemove?: () => void;
    onClose?: () => void;
    onOpen?: () => void;
    idx: number;
  }

  let {
    value = $bindable(),
    onRemove = () => {},
    onClose = () => {},
    onOpen = () => {},
    idx
  }: Props = $props();

    const checkFlagContain = (flag:string, matchFlag:string) => {
        if(flag.length === 1){
            matchFlag = value.flag.replace(/<(.+?)>/g, '')
        }
        return matchFlag.includes(flag)
    }

    const toggleFlag = (flag:string) => {
        console.log(flag, checkFlagContain(flag, value.flag), value.flag)
        if(checkFlagContain(flag, value.flag)){
            value.flag = value.flag.replace(flag, '')
        }
        else{
            value.flag += flag
        }
    }

    const getOrder = (flag:string) => {
        const order = flag.match(/<order (-?\d+)>/)?.[1]
        if(order === undefined || order === null){
            return 0
        }
        return parseInt(order)
    }

    const changeOrder = (order:number) => {
        if(value.flag.includes('<order')){
            value.flag = value.flag.replace(/<order (-?\d+)>/, `<order ${order}>`)
        }
        else{
            value.flag += `<order ${order}>`
        }
    }

    const flags = [
        //Vanila JS flags
        ['Global (g)', 'g'],
        ['Case Insensitive (i)', 'i'],
        ['Multi Line (m)', 'm'],
        ['Unicode (u)', 'u'],
        ['Dot All (s)', 's'],

        //Custom flags
        ['Move Top', '<move_top>'],
        ['Move Bottom', '<move_bottom>'],
        ['Repeat Back', '<repeat_back>'],
        ['IN CBS Parsing', '<cbs>'],
        ['No Newline Subfix', '<no_end_nl>'],
    ]

    let open = $state(false)
    let copiedIn = $state(false)
    let copiedInTimer: ReturnType<typeof setTimeout> | null = null
    let guiReloadPending = false

    // Local drafts for comment & IN prevent per-keystroke DBState proxy mutations & trackDeep traversals
    // svelte-ignore state_referenced_locally
    let commentDraft = $state(value.comment ?? '')
    // svelte-ignore state_referenced_locally
    let lastCommittedComment = value.comment ?? ''
    let commentCommitTimer: ReturnType<typeof setTimeout> | null = null

    // svelte-ignore state_referenced_locally
    let inDraft = $state(value.in ?? '')
    // svelte-ignore state_referenced_locally
    let lastCommittedIn = value.in ?? ''
    let inCommitTimer: ReturnType<typeof setTimeout> | null = null

    function flushCommentDraft() {
        if (commentCommitTimer) {
            clearTimeout(commentCommitTimer)
            commentCommitTimer = null
        }
        if (commentDraft !== lastCommittedComment || commentDraft !== (value.comment ?? '')) {
            lastCommittedComment = commentDraft
            value.comment = commentDraft
        }
    }

    function scheduleCommentCommit() {
        if (commentCommitTimer) clearTimeout(commentCommitTimer)
        commentCommitTimer = setTimeout(() => {
            commentCommitTimer = null
            flushCommentDraft()
        }, 280)
    }

    function flushInDraft() {
        if (inCommitTimer) {
            clearTimeout(inCommitTimer)
            inCommitTimer = null
        }
        if (inDraft !== lastCommittedIn || inDraft !== (value.in ?? '')) {
            lastCommittedIn = inDraft
            value.in = inDraft
            guiReloadPending = true
        }
    }

    function scheduleInCommit() {
        guiReloadPending = true
        if (inCommitTimer) clearTimeout(inCommitTimer)
        inCommitTimer = setTimeout(() => {
            inCommitTimer = null
            flushInDraft()
        }, 280)
    }

    $effect(() => {
        const ext = value.comment ?? ''
        if (ext !== lastCommittedComment) {
            if (commentCommitTimer) {
                clearTimeout(commentCommitTimer)
                commentCommitTimer = null
            }
            commentDraft = ext
            lastCommittedComment = ext
        }
    })

    $effect(() => {
        const ext = value.in ?? ''
        if (ext !== lastCommittedIn) {
            if (inCommitTimer) {
                clearTimeout(inCommitTimer)
                inCommitTimer = null
            }
            inDraft = ext
            lastCommittedIn = ext
        }
    })

    function markGuiReloadPending() {
        guiReloadPending = true
    }

    function flushGuiReload() {
        flushCommentDraft()
        flushInDraft()
        if (guiReloadPending) {
            guiReloadPending = false
            requestGuiReload()
        }
    }

    onDestroy(() => {
        if (copiedInTimer) {
            clearTimeout(copiedInTimer)
            copiedInTimer = null
        }
        flushGuiReload()
    })
    async function copyRegexIn() {
        flushInDraft()
        const text = inDraft ?? ''
        const res = await copyTextToClipboard(text, commentDraft || 'Regex IN')
        if (res.ok) {
            copiedIn = true
            if (copiedInTimer) clearTimeout(copiedInTimer)
            copiedInTimer = setTimeout(() => {
                copiedIn = false
                copiedInTimer = null
            }, 1500)
        }
    }
    async function clearRegexIn() {
        if (!inDraft) return
        if (await alertConfirm('이 입력란의 내용을 모두 지울까요?')) {
            inDraft = ''
            lastCommittedIn = ''
            value.in = ''
            requestGuiReload()
        }
    }
</script>

<div class="w-full flex flex-col pt-2 mt-2 border-t border-t-selected first:pt-0 first:mt-0 first:border-0 risu-list-item" data-risu-idx={idx}>
    <div class="flex items-center transition-colors w-full risu-list-row">
        <button class="endflex valuer border-borderc" onclick={() => {
            open = !open
            if(open){
                onOpen()
            }
            else{
                flushGuiReload()
                onClose()
            }
        }}>
            <span>{commentDraft.length === 0 ? 'Unnamed Script' : commentDraft}</span>
        </button>
        <button
            class="valuer mr-1"
            title="이 정규식 스크립트 개별 다운로드"
            aria-label="이 정규식 스크립트 개별 다운로드"
            onclick={(e) => {
                e.stopPropagation()
                exportSingleRegex($state.snapshot(value))
            }}
        >
            <DownloadIcon size={18} />
        </button>
        <button class="valuer" onclick={async () => {
            const d = await alertConfirm(language.removeConfirm + value.comment)
            if(d){
                if(!open){
                    onClose()
                }
                onRemove()
            }
        }}>
            <XIcon />
        </button>
    </div>
    {#if open}
        <div class="seperator p-2 risu-list-editor">
            <span class="text-textcolor mt-6">{language.name}</span>
            <TextInput size="sm" bind:value={commentDraft} oninput={scheduleCommentCommit} onchange={() => {
                flushCommentDraft()
                requestGuiReload()
            }} />
            <span class="text-textcolor mt-4">Modification Type</span>
            <SelectInput bind:value={value.type} onchange={() => {
                requestGuiReload()
            }}>
                <OptionInput value="editinput">{language.editInput}</OptionInput>
                <OptionInput value="editoutput">{language.editOutput}</OptionInput>
                <OptionInput value="editprocess">{language.editProcess}</OptionInput>
                <OptionInput value="editdisplay">{language.editDisplay}</OptionInput>
                <OptionInput value="edittrans">{language.editTranslationDisplay}</OptionInput>
                <OptionInput value="disabled">{language.disabled}</OptionInput>
            </SelectInput>
            <div class="flex items-center justify-between mt-6">
                <span class="text-textcolor">IN:</span>
                <div class="flex items-center gap-1">
                    <button
                        type="button"
                        class="p-1 rounded border border-darkborderc text-textcolor2 hover:text-textcolor hover:border-blue-500"
                        title={copiedIn ? '복사됨' : 'IN 복사'}
                        onclick={copyRegexIn}
                    >
                        {#if copiedIn}
                            <CheckIcon size={13} class="text-green-400" />
                        {:else}
                            <CopyIcon size={13} />
                        {/if}
                    </button>
                    <button
                        type="button"
                        class="p-1 rounded border border-darkborderc text-textcolor2 hover:text-red-400 hover:border-red-500/70 disabled:opacity-35"
                        disabled={!inDraft}
                        title="IN 비우기"
                        onclick={clearRegexIn}
                    >
                        <EraserIcon size={13} />
                    </button>
                    <button
                        type="button"
                        class="p-1 rounded border border-darkborderc text-textcolor2 hover:text-textcolor hover:border-blue-500"
                        title="정규식 IN 큰 화면으로 편집"
                        onclick={() => {
                            flushInDraft()
                            openFullscreenEditor({
                                title: `${commentDraft || language.regexScript} (IN)`,
                                value: inDraft ?? '',
                                language: 'regex',
                                onApply: (nextVal) => {
                                    inDraft = nextVal
                                    lastCommittedIn = nextVal
                                    value.in = nextVal
                                    requestGuiReload()
                                }
                            })
                        }}
                    >
                        <Maximize2Icon size={13} />
                    </button>
                </div>
            </div>
            <TextInput size="sm" bind:value={inDraft} oninput={scheduleInCommit} onchange={() => {
                flushInDraft()
                flushGuiReload()
            }} />
            <span class="text-textcolor mt-6">OUT:</span>
            <TextAreaInput
                highlight
                autocomplete="off"
                size="sm"
                editorTitle={`${commentDraft || language.regexScript} (OUT)`}
                popupLanguage="html"
                bind:value={value.out}
                onInput={() => {
                    markGuiReloadPending()
                }}
                onchange={() => {
                    flushGuiReload()
                }}
            />
            {#if value.ableFlag}
                <!-- <span class="text-textcolor mt-6">FLAG:</span>
                <TextInput size="sm" bind:value={value.flag} /> -->
                <Accordion styled name="FLAGS">
                    <span class="text-textcolor mt-3">Normal Flag</span>
                    <div class="grid w-full grid-cols-2 rounded-md border border-darkborderc risu-flag-grid">
                        {#each flags as flag, i}
                            <button class="w-full bg-darkbg border-darkborderc text-sm py-1"
                                aria-pressed={checkFlagContain(flag[1], value.flag)}
                                class:border-r-1={i % 2 === 0}
                                class:border-b-1={i < flags.length - 2}
                                class:text-textcolor2={!checkFlagContain(flag[1], value.flag)}
                                class:text-textcolor={checkFlagContain(flag[1], value.flag)}
                                onclick={() => {
                                    toggleFlag(flag[1])
                                }}
                            >
                                <span>{flag[0]}</span>
                                </button>     
                        {/each}
                    </div>

                    <span class="text-textcolor mt-3">Order Flag</span>
                    <NumberInput value={getOrder(value.flag)} onChange={(e)=>{
                        changeOrder(parseInt(e.currentTarget.value))
                    }} />
                    
                </Accordion>
            {/if}
            <div class="flex items-center mt-4">
                <Check bind:check={value.ableFlag} onChange={() => {
                    if(!value.flag){
                        value.flag = 'g'
                    }
                }}/>
                <span>Custom Flag</span>
            </div>
       </div>
    {/if}
</div>

<style>
    .valuer:hover{
        color: rgba(16, 185, 129, 1);
        cursor: pointer;
    }

    .endflex{
        display: flex;
        flex-grow: 1;
        cursor: pointer;
    }

    .seperator{
        border: none;
        outline: 0;
        width: 100%;
        display: flex;
        flex-direction: column;
        margin-bottom: 0.5rem;
    }
    
</style>