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
                disabled={!value}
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
    {#if !highlight || $disableHighlight}
        <textarea
            class="w-full h-full bg-transparent focus-within:outline-hidden resize-none absolute top-0 left-0 z-50 overflow-y-auto"
            class:px-4={padding}
            class:py-2={padding}
            {autocomplete}
            {placeholder}
            id={id}
            bind:value={value}
            oncompositionstart={() => {
                isComposing = true
            }}
            oncompositionend={() => {
                isComposing = false
                onInput()
            }}
            oninput={() => {
                if (isComposing) return
                onInput()
            }}
            onchange={(e) => {
                onInput()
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
                    popUpEditorStore.value = value
                    popUpEditorStore.mode = 'default'
                    popUpEditorStore.language = popupLanguage
                    popUpEditorStore.open = true

                    //lazy wait
                    while(popUpEditorStore.open){
                        await sleep(100)
                    }

                    value = popUpEditorStore.value
                    onInput()
                }
            }}

            oncontextmenu={(e) => {
                if(DBState.db.longPressToPopupEditor){
                    e.preventDefault()
                    popUpEditorStore.value = value
                    popUpEditorStore.mode = 'default'
                    popUpEditorStore.language = popupLanguage
                    popUpEditorStore.open = true

                    //lazy wait
                    const checkInterval = setInterval(() => {
                        if(!popUpEditorStore.open){
                            value = popUpEditorStore.value
                            onInput()
                            clearInterval(checkInterval)
                        }
                    }, 100)
                }
            }}
></textarea>
{:else}
    <div
        class="w-full h-full bg-transparent focus-within:outline-hidden resize-none absolute top-0 left-0 z-50 overflow-y-auto px-4 py-2 wrap-break-word whitespace-pre-wrap"
        contenteditable="true"
        bind:textContent={value}
        oncompositionstart={() => {
            isComposing = true
            if (highlightTimer) {
                clearTimeout(highlightTimer)
                highlightTimer = null
            }
        }}
        oncompositionend={() => {
            isComposing = false
            onInput()
            scheduleHighlight()
        }}
        onkeydown={(e) => {
            handleKeyDown(e)
            if (!isComposing) {
                onInput()
            }
        }}
        role="textbox"
        tabindex="0"
        oninput={() => {
            if (isComposing) return
            autoComplete()
        }}
        onchange={(e) => {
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
    import { openFullscreenEditor } from 'src/ts/gui/fullscreenEditorStore.svelte';
    import { textAreaSize, textAreaTextSize } from 'src/ts/gui/guisize'
    import { highlighter, getNewHighlightId, removeHighlight, AllCBS } from 'src/ts/gui/highlight'
    import { sleep } from 'src/ts/util';
    import { onDestroy, onMount } from 'svelte';
  import { DBState, disableHighlight, popUpEditorStore } from 'src/ts/stores.svelte';
  import { isMobile } from 'src/ts/platform'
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

    let copied = $state(false);
    let copyTimer: ReturnType<typeof setTimeout> | null = null;

    function notifyTextChanged() {
        onInput();
        try {
            const target = inputDom ?? (highlightDom?.querySelector('textarea') as HTMLTextAreaElement | null);
            if (target) {
                onchange({ currentTarget: target });
            }
        } catch {}
    }

    async function copyFieldValue(e: MouseEvent) {
        e.preventDefault();
        e.stopPropagation();
        const text = value ?? '';
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(text);
            } else {
                const ta = document.createElement('textarea');
                ta.value = text;
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.focus();
                ta.select();
                document.execCommand('copy');
                document.body.removeChild(ta);
            }
            copied = true;
            if (copyTimer) clearTimeout(copyTimer);
            copyTimer = setTimeout(() => {
                copied = false;
                copyTimer = null;
            }, 1500);
        } catch {}
    }

    async function clearFieldValue(e: MouseEvent) {
        e.preventDefault();
        e.stopPropagation();
        if (!value) return;
        const ok = await alertConfirm('이 입력란의 내용을 모두 지울까요?');
        if (!ok) return;
        value = '';
        notifyTextChanged();
    }

    function openLargeEditor(e: MouseEvent) {
        e.preventDefault();
        e.stopPropagation();
        openFullscreenEditor({
            title: editorTitle || placeholder || '전체화면 편집기',
            value: value ?? '',
            language: popupLanguage,
            onApply: (nextValue: string) => {
                value = nextValue;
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

    onMount(() => {
        if (inputDom && inputDom.textContent !== (value ?? '')) {
            inputDom.textContent = value ?? ''
        }
        if (highlight && !$disableHighlight) {
            highlighter(highlightDom, highlightId)
        }
    })

    onDestroy(() => {
        if (highlightTimer) clearTimeout(highlightTimer)
        if (copyTimer) clearTimeout(copyTimer)
        removeHighlight(highlightId)
    })

    function scheduleHighlight() {
        if (!highlight || $disableHighlight || !highlightDom || isComposing) return
        if (highlightTimer) {
            clearTimeout(highlightTimer)
        }
        // Debounce CBS syntax highlighting so Android typing & Korean IME never stall on TreeWalker/CSS.highlights rebuilds
        highlightTimer = setTimeout(() => {
            highlightTimer = null
            if (!isComposing && highlightDom && highlight && !$disableHighlight) {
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
        void value
        void highlightId
        scheduleHighlight()
    });

</script>
