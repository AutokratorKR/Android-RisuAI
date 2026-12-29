<div 
    class={"risu-field border border-darkborderc relative n-scroll flex flex-col overflow-hidden focus-within:border-borderc rounded-control shadow-xs text-textcolor bg-transparent focus-within:ring-borderc focus-within:ring-2 focus-within:outline-hidden transition-colors duration-200 z-20 focus-within:z-40" + ((className) ? (' ' + className) : '')} 
    class:text-sm={size === 'sm' || (size === 'default' && $textAreaTextSize === 1)}
    class:text-md={size === 'md' || (size === 'default' && $textAreaTextSize === 2)}
    class:text-lg={size === 'lg' || (size === 'default' && $textAreaTextSize === 3)}
    class:text-xl={size === 'xl'}
    class:text-xs={size === 'xs' || (size === 'default' && $textAreaTextSize === 0)}
    class:w-full={fullwidth}
    class:h-20={height === '20' || (height === 'default' && $textAreaSize === -5)}
    class:h-24={height === '24' || (height === 'default' && $textAreaSize === -4)}
    class:h-28={height === '28' || (height === 'default' && $textAreaSize === -3)}
    class:h-32={height === '32' || (height === 'default' && $textAreaSize === -2)}
    class:h-36={height === '36' || (height === 'default' && $textAreaSize === -1)}
    class:h-40={height === 'default' && $textAreaSize === 0}
    class:h-44={height === 'default' && $textAreaSize === 1}
    class:h-48={height === 'default' && $textAreaSize === 2}
    class:h-52={height === 'default' && $textAreaSize === 3}
    class:h-56={height === 'default' && $textAreaSize === 4}
    class:h-60={height === 'default' && $textAreaSize === 5}
    class:h-full={height === 'full'}
    class:min-h-20={height === '20' || (height === 'default' && $textAreaSize === -5)}
    class:min-h-24={height === '24' || (height === 'default' && $textAreaSize === -4)}
    class:min-h-28={height === '28' || (height === 'default' && $textAreaSize === -3)}
    class:min-h-32={height === '32' || (height === 'default' && $textAreaSize === -2)}
    class:min-h-36={height === '36' || (height === 'default' && $textAreaSize === -1)}
    class:min-h-40={height === 'default' && $textAreaSize === 0}
    class:min-h-48={height === 'default' && $textAreaSize === 1}
    class:min-h-56={height === 'default' && $textAreaSize === 2}
    class:min-h-64={height === 'default' && $textAreaSize === 3}
    class:min-h-72={height === 'default' && $textAreaSize === 4}
    class:min-h-80={height === 'default' && $textAreaSize === 5}
    class:mb-4={margin === 'bottom'}
    class:mb-2={margin === 'both'}
    class:mt-4={margin === 'top'}
    class:mt-2={margin === 'both'}
    bind:this={highlightDom}
    onfocusout={() => {
        hideAutoComplete()
    }}
>
    {#if expandable && height !== '20'}
        <div class="shrink-0 flex items-center justify-end gap-1 px-1.5 py-1 border-b border-darkborderc/80 bg-darkbg/60 z-60">
            <button
                type="button"
                class="p-1 rounded bg-darkbg/90 border border-darkborderc/80 text-textcolor2 hover:text-textcolor hover:border-blue-500 transition-colors"
                title={copied ? '복사됨' : '내용 복사'}
                aria-label="내용 복사"
                onclick={copyFieldValue}
            >
                {#if copied}
                    <CheckIcon size={13} class="text-green-400" />
                {:else}
                    <CopyIcon size={13} />
                {/if}
            </button>
            <button
                type="button"
                class="p-1 rounded bg-darkbg/90 border border-darkborderc/80 text-textcolor2 hover:text-red-400 hover:border-red-500/70 transition-colors disabled:opacity-35"
                disabled={!localValue}
                title="입력란 비우기"
                aria-label="입력란 비우기"
                onclick={clearFieldValue}
            >
                <EraserIcon size={13} />
            </button>
            <button
                type="button"
                class="p-1 rounded bg-darkbg/90 border border-darkborderc/80 text-textcolor2 hover:text-textcolor hover:border-blue-500 transition-colors"
                title="큰 화면으로 편집 (줄 번호 · 찾기)"
                aria-label="큰 화면으로 편집"
                onclick={openLargeEditor}
            >
                <Maximize2Icon size={13} />
            </button>
        </div>
    {/if}
    <div class="relative flex-1 min-h-0 w-full">
    {#if useNativeTextarea}
        <textarea
            bind:this={textareaDom}
            class="w-full h-full bg-transparent focus-within:outline-hidden resize-none absolute top-0 left-0 z-50 overflow-y-auto"
            class:px-4={padding}
            class:py-2={padding}
            {autocomplete}
            spellcheck={enableSpellcheck}
            autocorrect={enableSpellcheck ? 'on' : 'off'}
            autocapitalize={enableSpellcheck ? 'sentences' : 'off'}
            {placeholder}
            id={id}
            value={localValue}
            oncompositionstart={() => {
                isComposing = true
            }}
            oncompositionend={(e) => {
                isComposing = false
                handleTextareaInput(e.currentTarget.value)
            }}
            oninput={(e) => {
                handleTextareaInput(e.currentTarget.value)
            }}
            onblur={() => {
                flushLocalValue(true)
            }}
            onchange={(e) => {
                localValue = e.currentTarget.value
                flushLocalValue(true)
                onchange(e)
            }}
            onkeydown={async (e) => {
                const hotkeyModifierOptions = {
                    useLegacyMacOSCtrlHotkeys: DBState.db.useLegacyMacOSCtrlHotkeys ?? false
                }

                if(
                    hasAnyHotkeyModifier(e, hotkeyModifierOptions)
                    && hotkeyMatches(DBState.db.hotkeys.find(hk => hk.action === 'popupEditor'), e, hotkeyModifierOptions)
                ){
                    e.preventDefault()
                    flushLocalValue(false)
                    popUpEditorStore.value = localValue
                    popUpEditorStore.mode = 'default'
                    popUpEditorStore.language = popupLanguage
                    popUpEditorStore.open = true

                    //lazy wait
                    while(!destroyed && popUpEditorStore.open){
                        await sleep(100)
                    }
                    if (destroyed) return

                    applyProgrammaticValue(popUpEditorStore.value)
                    flushLocalValue(true)
                }
            }}

            oncontextmenu={(e) => {
                if(DBState.db.longPressToPopupEditor){
                    e.preventDefault()
                    flushLocalValue(false)
                    popUpEditorStore.value = localValue
                    popUpEditorStore.mode = 'default'
                    popUpEditorStore.language = popupLanguage
                    popUpEditorStore.open = true

                    if (popupCheckInterval) {
                        clearInterval(popupCheckInterval)
                    }
                    //lazy wait
                    popupCheckInterval = setInterval(() => {
                        if(destroyed){
                            if (popupCheckInterval) {
                                clearInterval(popupCheckInterval)
                                popupCheckInterval = null
                            }
                            return
                        }
                        if(!popUpEditorStore.open){
                            if (popupCheckInterval) {
                                clearInterval(popupCheckInterval)
                                popupCheckInterval = null
                            }
                            applyProgrammaticValue(popUpEditorStore.value)
                            flushLocalValue(true)
                        }
                    }, 100)
                }
            }}
></textarea>
{:else}
    <div
        class="w-full h-full bg-transparent focus-within:outline-hidden resize-none absolute top-0 left-0 z-50 overflow-y-auto px-4 py-2 wrap-break-word whitespace-pre-wrap"
        contenteditable="true"
        spellcheck="false"
        bind:textContent={localValue}
        onpaste={(e) => {
            const pasted = e.clipboardData?.getData('text/plain')
            if (typeof pasted !== 'string') return
            e.preventDefault()
            const sel = window.getSelection()
            const cur = inputDom?.textContent ?? localValue ?? ''
            let start = cur.length
            let end = cur.length
            if (sel && sel.rangeCount > 0 && inputDom?.contains(sel.anchorNode)) {
                const range = sel.getRangeAt(0)
                const pre = range.cloneRange()
                pre.selectNodeContents(inputDom)
                pre.setEnd(range.startContainer, range.startOffset)
                start = pre.toString().length
                end = start + range.toString().length
            }
            const nextVal = cur.slice(0, start) + pasted.replace(/\r\n?/g, '\n') + cur.slice(end)
            const caretPos = start + pasted.replace(/\r\n?/g, '\n').length
            if (nextVal.length > HIGHLIGHT_MAX_CHARS) {
                localValue = nextVal
                scheduleCommit(280)
                requestAnimationFrame(() => {
                    if (textareaDom) {
                        textareaDom.focus()
                        try { textareaDom.setSelectionRange(caretPos, caretPos) } catch {}
                    }
                })
                return
            }
            localValue = nextVal
            if (inputDom) {
                inputDom.textContent = nextVal
                try {
                    const r = document.createRange()
                    if (inputDom.firstChild) {
                        const pos = Math.min(caretPos, inputDom.firstChild.textContent?.length ?? 0)
                        r.setStart(inputDom.firstChild, pos)
                        r.setEnd(inputDom.firstChild, pos)
                        sel?.removeAllRanges()
                        sel?.addRange(r)
                    }
                } catch {}
            }
            handleTextareaInput(nextVal)
            scheduleHighlight()
        }}
        oncompositionstart={() => {
            isComposing = true
            if (highlightTimer) {
                clearTimeout(highlightTimer)
                highlightTimer = null
            }
        }}
        oncompositionend={() => {
            isComposing = false
            handleTextareaInput(inputDom?.textContent ?? localValue)
            scheduleHighlight()
        }}
        onkeydown={(e) => {
            handleKeyDown(e)
        }}
        role="textbox"
        tabindex="0"
        oninput={() => {
            if (isComposing) return
            handleTextareaInput(inputDom?.textContent ?? localValue)
            autoComplete()
            scheduleHighlight()
        }}
        onblur={() => {
            flushLocalValue(true)
        }}
        onchange={(e) => {
            flushLocalValue(true)
            onchange(e)
        }}
        bind:this={inputDom}
        translate="no"
    ></div>
{/if}
    <div class="hidden absolute z-100 bg-bgcolor border border-darkborderc p-2 flex-col" bind:this={autoCompleteDom}>
        {#each autocompleteContents as content, i}
            <button class="w-full text-left py-1 px-2 bg-bgcolor" class:text-blue-500={selectingAutoComplete === i} onclick={() => {
                insertContent(content)
            }}>{content}</button>
        {/each}
    </div>
    </div>
</div>
<script lang="ts">
    import { CheckIcon, CopyIcon, EraserIcon, Maximize2Icon } from '@lucide/svelte';
    import { alertConfirm } from 'src/ts/alert';
    import { copyTextToClipboard } from 'src/ts/gui/clipboard';
    import { openFullscreenEditor } from 'src/ts/gui/fullscreenEditorStore.svelte';
    import { textAreaSize, textAreaTextSize } from 'src/ts/gui/guisize'
    import { highlighter, getNewHighlightId, removeHighlight, AllCBS } from 'src/ts/gui/highlight'
    import { sleep } from 'src/ts/util';
    import { onDestroy, onMount } from 'svelte';
  import { DBState, disableHighlight, popUpEditorStore } from 'src/ts/stores.svelte';
  import { isCapacitor, isMobile } from 'src/ts/platform'
    import { hotkeyMatches } from 'src/ts/hotkey';
    import { hasAnyHotkeyModifier } from 'src/ts/hotkeyModifiers';
    interface Props {
        size?: 'xs'|'sm'|'md'|'lg'|'xl'|'default';
        autocomplete?: 'on'|'off';
        placeholder?: string;
        value: string;
        id?: string;
        padding?: boolean;
        margin?: "none"|"top"|"bottom"|"both";
        onInput?: any;
        fullwidth?: boolean;
        height?: '20'|'24'|'28'|'32'|'36'|'full'|'default';
        className?: string;
        optimaizedInput?: boolean;
        highlight?: boolean;
        onchange?: (e: { currentTarget: HTMLTextAreaElement|HTMLDivElement }) => void;
        popupLanguage?: string;
        editorTitle?: string;
        expandable?: boolean;
    }

    let {
        size = 'default',
        autocomplete = 'off',
        placeholder = '',
        value = $bindable(),
        id = undefined,
        padding = true,
        margin = "none",
        onInput = () => {},
        fullwidth = false,
        height = 'default',
        className = '',
        optimaizedInput = true,
        highlight = false,
        onchange = () => {},
        popupLanguage = 'markdown',
        editorTitle = '',
        expandable = true
    }: Props = $props();

    const HIGHLIGHT_MAX_CHARS = 8000;
    let copied = $state(false);
    let copyTimer: ReturnType<typeof setTimeout> | null = null;
    let commitTimer: ReturnType<typeof setTimeout> | null = null;
    let popupCheckInterval: ReturnType<typeof setInterval> | null = null;
    let destroyed = false;
    // Unproxied local draft keeps typing/pasting/backspacing on 100KB–350KB regex OUT fields at 60 FPS
    // without triggering reactive DBState deep-snapshots on every keystroke.
    // svelte-ignore state_referenced_locally
    let localValue = $state(value ?? '');
    // svelte-ignore state_referenced_locally
    let lastCommittedValue = value ?? '';
    let textareaDom: HTMLTextAreaElement = $state();

    // Always use native <textarea> on Android Capacitor to eliminate WebView contenteditable + CSS.highlights IME jank
    let useNativeTextarea = $derived(isCapacitor || !highlight || $disableHighlight || (localValue?.length ?? 0) > HIGHLIGHT_MAX_CHARS);
    let enableSpellcheck = $derived(!highlight && popupLanguage === 'markdown' && (localValue?.length ?? 0) <= 6000);

    function applyProgrammaticValue(nextValue: string) {
        if (commitTimer) {
            clearTimeout(commitTimer);
            commitTimer = null;
        }
        const safe = nextValue ?? '';
        localValue = safe;
        lastCommittedValue = safe;
        value = safe;
        if (textareaDom && textareaDom.value !== safe) {
            textareaDom.value = safe;
        }
        if (inputDom && inputDom.textContent !== safe) {
            inputDom.textContent = safe;
        }
    }

    function flushLocalValue(fireOnInput: boolean) {
        if (commitTimer) {
            clearTimeout(commitTimer);
            commitTimer = null;
        }
        const next = (useNativeTextarea && textareaDom) ? textareaDom.value : (localValue ?? '');
        if (localValue !== next) {
            localValue = next;
        }
        const changed = next !== lastCommittedValue || next !== (value ?? '');
        if (changed) {
            lastCommittedValue = next;
            value = next;
        }
        if (fireOnInput && changed) {
            onInput();
        }
    }

    function scheduleCommit(delayMs: number) {
        if (commitTimer) {
            clearTimeout(commitTimer);
        }
        commitTimer = setTimeout(() => {
            commitTimer = null;
            flushLocalValue(true);
        }, delayMs);
    }

    function handleTextareaInput(nextVal: string) {
        if (isComposing) return;
        localValue = nextVal;
        const len = nextVal.length;
        // Always debounce committing to reactive DBState proxies so typing even in short regex/lorebook
        // fields never triggers synchronous deep reactive tracking on every single keystroke.
        if (isCapacitor) {
            scheduleCommit(len > 12000 ? 450 : 280);
        } else if (len <= 2000) {
            scheduleCommit(100);
        } else {
            scheduleCommit(len > 12000 ? 280 : 150);
        }
    }

    function notifyTextChanged() {
        flushLocalValue(false);
        onInput();
        try {
            const target = textareaDom ?? inputDom ?? (highlightDom?.querySelector('textarea') as HTMLTextAreaElement | null);
            if (target) {
                onchange({ currentTarget: target });
            }
        } catch {}
    }

    async function copyFieldValue(e: MouseEvent) {
        e.preventDefault();
        e.stopPropagation();
        flushLocalValue(false);
        const text = localValue ?? '';
        const res = await copyTextToClipboard(text, editorTitle || placeholder || 'RisuAI');
        if (res.ok && !destroyed) {
            copied = true;
            if (copyTimer) clearTimeout(copyTimer);
            copyTimer = setTimeout(() => {
                copied = false;
                copyTimer = null;
            }, 1500);
        }
    }

    async function clearFieldValue(e: MouseEvent) {
        e.preventDefault();
        e.stopPropagation();
        if (!localValue) return;
        const ok = await alertConfirm('이 입력란의 내용을 모두 지울까요?');
        if (!ok || destroyed) return;
        applyProgrammaticValue('');
        notifyTextChanged();
    }

    function openLargeEditor(e: MouseEvent) {
        e.preventDefault();
        e.stopPropagation();
        flushLocalValue(false);
        openFullscreenEditor({
            title: editorTitle || placeholder || '전체화면 편집기',
            value: localValue ?? '',
            language: popupLanguage,
            onApply: (nextValue: string) => {
                if (destroyed) return;
                applyProgrammaticValue(nextValue);
                notifyTextChanged();
            }
        });
    }
    let selectingAutoComplete = $state(0)
    // TODO: Review if highlight prop can change dynamically - if so, this needs to be reactive
    // svelte-ignore state_referenced_locally
    let highlightId = highlight ? getNewHighlightId() : 0
    let highlightDom: HTMLDivElement = $state()
    let autoCompleteDom: HTMLDivElement = $state()
    let autocompleteContents:string[] = $state([])
    let inputDom: HTMLDivElement = $state()
    let isComposing = false
    let highlightTimer: ReturnType<typeof setTimeout> | null = null

    const autoComplete = () => {
        if(isMobile){
            return
        }
        //autocomplete
        selectingAutoComplete = 0
        const sel = window.getSelection()
        if(!sel){
            return
        }

        const range = sel.getRangeAt(0)

        if(range){
            const qValue = (range.startContainer).textContent
            const splited = qValue.substring(0, range.startOffset).split('{{')
            if(splited.length === 1){
                hideAutoComplete()
                return
            }
            const qText = splited.pop()
            let filtered = AllCBS.filter((cb) => cb.startsWith(qText))
            if(filtered.length === 0){
                hideAutoComplete()
                return
            }
            filtered = filtered.slice(0, 10)
            autocompleteContents = filtered
        }

        const hlRect = highlightDom.getBoundingClientRect()
        const rect = range.getBoundingClientRect()
        if(rect.top === 0 && rect.left === 0){
            hideAutoComplete()
            return
        }
        const top = rect.top - hlRect.top + 15
        const left = rect.left - hlRect.left
        autoCompleteDom.style.top = top + 'px'
        autoCompleteDom.style.left = left + 'px'
        autoCompleteDom.style.display = 'flex'
    }

    const insertContent = (insertContent:string, type:'autoComplete'|'paste' = 'autoComplete') => {
        console.log(insertContent)
        const sel = window.getSelection()
        if(sel){
            const range = sel.getRangeAt(0)
            let content = (range.startContainer).textContent
            let contentStart = content.substring(0, range.startOffset)
            let contentEnd = content.substring(range.startOffset)
            if(type === 'autoComplete'){
                contentStart = contentStart.substring(0, contentStart.lastIndexOf('{{'))
                if(insertContent.endsWith(':')){
                    insertContent = `{{${insertContent}:`
                }
                else if(insertContent.startsWith('#')){
                    insertContent = `{{${insertContent} `
                }
                else{
                    insertContent = `{{${insertContent}}}`
                }
            }

            const cons = contentStart + insertContent + contentEnd
            range.startContainer.textContent = cons
            hideAutoComplete()

            try {
                sel.collapse(range.startContainer, contentStart.length + insertContent.length)                
            } catch (error) {}
            //invoke onInput
            
            try {
                inputDom.dispatchEvent(new Event('input'))
                inputDom.dispatchEvent(new Event('change'))
            } catch (error) {}
        }
    }

    const hideAutoComplete = () => {
        autoCompleteDom.style.display = 'none'
        selectingAutoComplete = 0
        autocompleteContents = []
    }

    const onVisibilityFlush = () => {
        if (document.visibilityState === 'hidden') {
            flushLocalValue(false)
        }
    }

    onMount(() => {
        if (inputDom && inputDom.textContent !== (localValue ?? '')) {
            inputDom.textContent = localValue ?? ''
        }
        if (highlight && !$disableHighlight && !useNativeTextarea) {
            scheduleHighlight()
        }
        document.addEventListener('visibilitychange', onVisibilityFlush)
    })

    onDestroy(() => {
        destroyed = true
        document.removeEventListener('visibilitychange', onVisibilityFlush)
        flushLocalValue(false)
        if (highlightTimer) clearTimeout(highlightTimer)
        if (copyTimer) clearTimeout(copyTimer)
        if (popupCheckInterval) {
            clearInterval(popupCheckInterval)
            popupCheckInterval = null
        }
        removeHighlight(highlightId)
    })

    function scheduleHighlight() {
        if (!highlight || $disableHighlight || useNativeTextarea || !highlightDom || isComposing) return
        if (highlightTimer) {
            clearTimeout(highlightTimer)
        }
        // Debounce CBS syntax highlighting so Android typing & Korean IME never stall on TreeWalker/CSS.highlights rebuilds
        highlightTimer = setTimeout(() => {
            highlightTimer = null
            if (!isComposing && !useNativeTextarea && highlightDom && highlight && !$disableHighlight) {
                highlighter(highlightDom, highlightId)
            }
        }, isMobile ? 240 : 120)
    }

    const handleKeyDown = (e:KeyboardEvent) => {
        if(autocompleteContents.length >= 1){
            switch(e.key){
                case 'ArrowDown':
                    selectingAutoComplete = Math.min(selectingAutoComplete + 1, autocompleteContents.length - 1)
                    e.preventDefault()
                    return
                case 'ArrowUp':
                    selectingAutoComplete = Math.max(selectingAutoComplete - 1, 0)
                    e.preventDefault()
                    return
                case 'Enter':
                case 'Tab':
                    e.preventDefault()
                    insertContent(autocompleteContents[selectingAutoComplete])
                    return
                case 'Escape':
                    hideAutoComplete()
                    return
            }
        }
        if(e.key === 'Enter'){
            e.stopPropagation()
            e.preventDefault()
            insertTextAtSelection('\n')
        }
    }

    function insertTextAtSelection(txt:string) {

        txt = txt.replace(/\r/g, '')

        let div = inputDom;
        let sel = window.getSelection();
        let text = div.textContent;
        let before = Math.min(sel.focusOffset, sel.anchorOffset);
        let after = Math.max(sel.focusOffset, sel.anchorOffset);
        let afterStr = text.substring(after);
        if (afterStr == "") afterStr = "\n";
        div.textContent = text.substring(0, before) + txt + afterStr;
        sel.removeAllRanges();
        let range = document.createRange();
        range.setStart(div.childNodes[0], before + txt.length);
        range.setEnd(div.childNodes[0], before + txt.length);
        sel.addRange(range);
        try {
            inputDom.dispatchEvent(new Event('input'))
            inputDom.dispatchEvent(new Event('change'))
        } catch (error) {}
    }
        
    $effect(() => {
        const external = value ?? ''
        if (external !== lastCommittedValue) {
            if (commitTimer) {
                clearTimeout(commitTimer)
                commitTimer = null
            }
            localValue = external
            lastCommittedValue = external
            if (textareaDom && textareaDom.value !== external) {
                textareaDom.value = external
            }
            if (inputDom && inputDom.textContent !== external) {
                inputDom.textContent = external
            }
        }
    });

    $effect(() => {
        void localValue
        void highlightId
        if (!useNativeTextarea) {
            scheduleHighlight()
        } else if (highlight) {
            removeHighlight(highlightId)
        }
    });

</script>
