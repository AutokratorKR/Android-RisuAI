<script lang="ts">
    import { onDestroy, onMount, tick } from 'svelte';
    import {
        CheckIcon,
        ChevronDownIcon,
        ChevronUpIcon,
        MinusIcon,
        PlusIcon,
        ReplaceIcon,
        SearchIcon,
        WrapTextIcon,
        XIcon,
    } from '@lucide/svelte';
    import { closeFullscreenEditor, fullscreenEditorStore } from 'src/ts/gui/fullscreenEditorStore.svelte';
    import { replaceRegexMatchAt } from 'src/ts/gui/textReplace';
    import { alertConfirm } from 'src/ts/alert';

    const FONT_SIZE_KEY = 'risu_fs_editor_font_size';

    function loadFontSize(): number {
        try {
            const raw = localStorage.getItem(FONT_SIZE_KEY);
            const n = raw ? parseInt(raw, 10) : NaN;
            if (Number.isFinite(n) && n >= 10 && n <= 24) return n;
        } catch {}
        return 13;
    }

    const codeLanguages = new Set(['lua', 'css', 'html', 'regex', 'json', 'javascript', 'typescript']);

    let draft = $state(fullscreenEditorStore.value ?? '');
    const initialValue = fullscreenEditorStore.value ?? '';
    let fontSize = $state(loadFontSize());
    let wordWrap = $state(!codeLanguages.has((fullscreenEditorStore.language ?? '').toLowerCase()));
    let showFind = $state(false);
    let showReplace = $state(false);
    let searchQuery = $state('');
    let replaceQuery = $state('');
    let caseSensitive = $state(false);
    let useRegex = $state(false);
    let currentMatchIdx = $state(-1);
    let showGoToLine = $state(false);
    let goToLineInput = $state('');

    let cursorLine = $state(1);
    let cursorCol = $state(1);

    let scrollContainerEl: HTMLDivElement | null = $state(null);
    let codeViewportEl: HTMLDivElement | null = $state(null);
    let textareaEl: HTMLTextAreaElement | null = $state(null);
    let mirrorEl: HTMLDivElement | null = $state(null);
    let searchInputEl: HTMLInputElement | null = $state(null);

    let viewportHeight = $state(400);
    let scrollTop = $state(0);
    let codeViewportWidth = $state(300);
    let noWrapContentWidth = $state(300);
    let lastMeasuredWidth = 0;
    let cachedFontSize = 0;
    let cachedAsciiCharW = 7.8;
    let cachedCjkCharW = 13;

    let lineHeightPx = $derived(Math.max(18, Math.round(fontSize * 1.55)));
    let lines = $derived(draft.split('\n'));
    let isDirty = $derived(draft !== initialValue);

    // Exact visual row count per logical line when wordWrap is ON
    let wrappedRows = $state<number[]>([]);
    let measureRaf = 0;
    let measureDebounceTimer: ReturnType<typeof setTimeout> | null = null;

    // Prefix sum of visual rows for O(log N) virtualized gutter/guide rendering
    let rowPrefixSums = $derived.by(() => {
        const len = lines.length;
        const sums = new Int32Array(len + 1);
        const hasWrap = wordWrap && wrappedRows.length === len;
        let acc = 0;
        for (let i = 0; i < len; i++) {
            sums[i] = acc;
            acc += hasWrap ? (wrappedRows[i] || 1) : 1;
        }
        sums[len] = acc;
        return sums;
    });

    let totalVisualRows = $derived(Math.max(1, rowPrefixSums[lines.length] || lines.length));

    // Virtualized visible line window so 3,000–15,000 line regex OUT scripts render only ~70 DOM nodes!
    let visibleWindow = $derived.by(() => {
        const len = lines.length;
        if (len <= 250) {
            return { start: 0, end: len, topSpacerPx: 0 };
        }
        const padRows = 25;
        const firstRow = Math.max(0, Math.floor(scrollTop / lineHeightPx) - padRows);
        const lastRow = Math.ceil((scrollTop + viewportHeight) / lineHeightPx) + padRows;

        // Binary search first line whose end visual row > firstRow
        let lo = 0;
        let hi = len;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (rowPrefixSums[mid + 1] <= firstRow) lo = mid + 1;
            else hi = mid;
        }
        const start = Math.min(lo, len);

        lo = start;
        hi = len;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (rowPrefixSums[mid] <= lastRow) lo = mid + 1;
            else hi = mid;
        }
        const end = Math.min(len, Math.max(start + 1, lo));
        return { start, end, topSpacerPx: rowPrefixSums[start] * lineHeightPx };
    });

    let visibleLineIndices = $derived.by(() => {
        const arr: number[] = [];
        for (let i = visibleWindow.start; i < visibleWindow.end; i++) arr.push(i);
        return arr;
    });

    // Full height inside single scroll container (20px = py-2.5 top+bottom, +120px comfortable bottom breathing room)
    let contentHeightPx = $derived(Math.max(viewportHeight, totalVisualRows * lineHeightPx + 140));

    function scheduleMeasureLayout(debounceMs = 0) {
        if (measureDebounceTimer) {
            clearTimeout(measureDebounceTimer);
            measureDebounceTimer = null;
        }
        const run = () => {
            if (measureRaf) cancelAnimationFrame(measureRaf);
            measureRaf = requestAnimationFrame(() => {
                measureRaf = 0;
                measureLayoutNow();
            });
        };
        if (debounceMs > 0) {
            measureDebounceTimer = setTimeout(() => {
                measureDebounceTimer = null;
                run();
            }, debounceMs);
        } else {
            run();
        }
    }

    function ensureMonospaceCharMetrics(computed: CSSStyleDeclaration) {
        if (!mirrorEl || cachedFontSize === fontSize) return;
        mirrorEl.style.fontFamily = computed.fontFamily;
        mirrorEl.style.fontSize = computed.fontSize;
        mirrorEl.style.fontWeight = computed.fontWeight;
        mirrorEl.style.letterSpacing = computed.letterSpacing;
        mirrorEl.style.wordSpacing = computed.wordSpacing;
        mirrorEl.style.width = 'auto';
        mirrorEl.style.whiteSpace = 'pre';
        mirrorEl.innerHTML = '<span>0123456789</span><span>가나다라마바사아자차</span>';
        const s0 = mirrorEl.children[0] as HTMLElement | undefined;
        const s1 = mirrorEl.children[1] as HTMLElement | undefined;
        const aW = s0 ? s0.getBoundingClientRect().width / 10 : fontSize * 0.6;
        const cW = s1 ? s1.getBoundingClientRect().width / 10 : fontSize;
        if (aW > 2) cachedAsciiCharW = aW;
        if (cW > 2) cachedCjkCharW = cW;
        cachedFontSize = fontSize;
        mirrorEl.innerHTML = '';
    }

    function measureLayoutNow() {
        if (!mirrorEl || !textareaEl || !codeViewportEl) return;

        if (scrollContainerEl) {
            viewportHeight = Math.max(200, scrollContainerEl.clientHeight);
        }
        codeViewportWidth = Math.max(120, codeViewportEl.clientWidth);

        const computed = getComputedStyle(textareaEl);
        const padL = parseFloat(computed.paddingLeft) || 12;
        const padR = parseFloat(computed.paddingRight) || 12;
        ensureMonospaceCharMetrics(computed);

        const textLines = lines;

        if (!wordWrap) {
            wrappedRows = [];
            let maxPx = 0;
            const asciiW = cachedAsciiCharW;
            const cjkW = cachedCjkCharW;
            for (let i = 0; i < textLines.length; i++) {
                const s = textLines[i];
                // Fast upper-bound prune so short lines skip inner loop
                if (s.length * cjkW <= maxPx) continue;
                let w = 0;
                for (let j = 0; j < s.length; j++) {
                    const c = s.charCodeAt(j);
                    w += c === 9 ? asciiW * 4 : c > 0x2e7f ? cjkW : asciiW;
                }
                if (w > maxPx) maxPx = w;
            }
            const measuredW = Math.ceil(maxPx) + padL + padR + 40;
            noWrapContentWidth = Math.max(codeViewportWidth, measuredW);
            return;
        }

        const innerW = Math.max(24, codeViewportWidth - padL - padR);
        lastMeasuredWidth = innerW;

        // For large scripts (> 15KB or > 400 lines), compute wrapped row counts in ~0.3ms pure math
        // instead of creating thousands of mirror DOM nodes and triggering synchronous layout reflows!
        if (draft.length > 15000 || textLines.length > 400) {
            const rows = new Array<number>(textLines.length);
            const asciiW = cachedAsciiCharW;
            const cjkW = cachedCjkCharW;
            const safeW = Math.max(asciiW * 4, innerW - 2);
            for (let i = 0; i < textLines.length; i++) {
                const s = textLines[i];
                if (s.length === 0 || s.length * cjkW <= safeW) {
                    rows[i] = 1;
                    continue;
                }
                let w = 0;
                for (let j = 0; j < s.length; j++) {
                    const c = s.charCodeAt(j);
                    w += c === 9 ? asciiW * 4 : c > 0x2e7f ? cjkW : asciiW;
                }
                rows[i] = Math.max(1, Math.ceil(w / safeW));
            }
            wrappedRows = rows;
            return;
        }

        mirrorEl.style.fontFamily = computed.fontFamily;
        mirrorEl.style.fontSize = computed.fontSize;
        mirrorEl.style.fontWeight = computed.fontWeight;
        mirrorEl.style.letterSpacing = computed.letterSpacing;
        mirrorEl.style.wordSpacing = computed.wordSpacing;
        mirrorEl.style.lineHeight = `${lineHeightPx}px`;
        mirrorEl.style.tabSize = computed.tabSize;
        mirrorEl.style.width = `${innerW}px`;
        mirrorEl.style.whiteSpace = 'pre-wrap';

        const frag = document.createDocumentFragment();
        for (let i = 0; i < textLines.length; i++) {
            const row = document.createElement('div');
            row.className = 'fs-mirror-line';
            row.textContent = textLines[i].length > 0 ? textLines[i] : '\u200b';
            frag.appendChild(row);
        }
        mirrorEl.innerHTML = '';
        mirrorEl.appendChild(frag);

        const rows = new Array<number>(textLines.length);
        const children = mirrorEl.children;
        for (let i = 0; i < children.length; i++) {
            const h = (children[i] as HTMLElement).getBoundingClientRect().height;
            rows[i] = Math.max(1, Math.round(h / lineHeightPx));
        }
        wrappedRows = rows;
    }

    function getVisualRowCount(lineIdx: number): number {
        if (!wordWrap) return 1;
        return wrappedRows[lineIdx] ?? 1;
    }

    // Search match computation (pure derived — no state mutation)
    interface MatchRange {
        start: number;
        end: number;
    }

    let searchResult = $derived.by<{ list: MatchRange[]; error: string }>(() => {
        if (!searchQuery) return { list: [], error: '' };
        const result: MatchRange[] = [];
        try {
            if (useRegex) {
                const flags = caseSensitive ? 'g' : 'gi';
                const re = new RegExp(searchQuery, flags);
                let m: RegExpExecArray | null;
                let guard = 0;
                while ((m = re.exec(draft)) !== null && guard < 10000) {
                    guard++;
                    const len = m[0].length;
                    if (len === 0) {
                        re.lastIndex++;
                        continue;
                    }
                    result.push({ start: m.index, end: m.index + len });
                }
            } else {
                const haystack = caseSensitive ? draft : draft.toLowerCase();
                const needle = caseSensitive ? searchQuery : searchQuery.toLowerCase();
                let pos = 0;
                const step = needle.length;
                if (step > 0) {
                    while (result.length < 10000) {
                        const found = haystack.indexOf(needle, pos);
                        if (found === -1) break;
                        result.push({ start: found, end: found + step });
                        pos = found + step;
                    }
                }
            }
        } catch (err: any) {
            return { list: [], error: err?.message ?? '잘못된 정규식' };
        }
        return { list: result, error: '' };
    });

    let matches = $derived(searchResult.list);
    let regexError = $derived(searchResult.error);

    $effect(() => {
        if (matches.length === 0) {
            currentMatchIdx = -1;
        } else if (currentMatchIdx < 0 || currentMatchIdx >= matches.length) {
            currentMatchIdx = 0;
        }
    });

    function escapeHtml(str: string): string {
        return str
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    const BACKDROP_MAX_CHARS = 100_000;
    let backdropHtml = $derived.by(() => {
        if (!showFind || !searchQuery || matches.length === 0 || draft.length > BACKDROP_MAX_CHARS) return '';
        let out = '';
        let last = 0;
        const limit = Math.min(matches.length, 2000);
        for (let i = 0; i < limit; i++) {
            const m = matches[i];
            if (m.start > last) {
                out += escapeHtml(draft.slice(last, m.start));
            }
            const isActive = i === currentMatchIdx;
            const cls = isActive ? 'fs-match-active' : 'fs-match';
            out += `<mark class="${cls}">${escapeHtml(draft.slice(m.start, m.end))}</mark>`;
            last = m.end;
        }
        if (last < draft.length) {
            out += escapeHtml(draft.slice(last));
        }
        if (draft.endsWith('\n')) {
            out += ' ';
        }
        return out;
    });

    function updateCursorInfo() {
        if (!textareaEl) return;
        const pos = Math.min(textareaEl.selectionStart ?? 0, draft.length);
        let line = 1;
        let lastNl = -1;
        for (let i = 0; i < pos; i++) {
            if (draft.charCodeAt(i) === 10) {
                line++;
                lastNl = i;
            }
        }
        cursorLine = line;
        cursorCol = pos - lastNl;
    }

    function getLineIndexForOffset(offset: number): number {
        let lineIdx = 0;
        const lim = Math.min(offset, draft.length);
        for (let i = 0; i < lim; i++) {
            if (draft.charCodeAt(i) === 10) lineIdx++;
        }
        return lineIdx;
    }

    function scrollToLineIndex(lineIdx: number) {
        if (!scrollContainerEl) return;
        const safeIdx = Math.max(0, Math.min(lineIdx, lines.length));
        const visualRowsAbove = rowPrefixSums[safeIdx] ?? safeIdx;
        const topPx = visualRowsAbove * lineHeightPx;
        const targetTop = Math.max(0, topPx - Math.floor(scrollContainerEl.clientHeight / 3));
        scrollContainerEl.scrollTop = targetTop;
    }

    function jumpToMatch(index: number, focusTextarea = false) {
        if (matches.length === 0 || !textareaEl) return;
        const wrapped = ((index % matches.length) + matches.length) % matches.length;
        currentMatchIdx = wrapped;
        const m = matches[wrapped];
        const lineIdx = getLineIndexForOffset(m.start);
        scrollToLineIndex(lineIdx);
        cursorLine = lineIdx + 1;
        if (focusTextarea) {
            textareaEl.focus();
            textareaEl.setSelectionRange(m.start, m.end);
            updateCursorInfo();
        }
    }

    function findNext() {
        if (matches.length === 0) return;
        jumpToMatch(currentMatchIdx + 1, false);
    }

    function findPrev() {
        if (matches.length === 0) return;
        jumpToMatch(currentMatchIdx - 1, false);
    }

    function selectCurrentMatch() {
        if (matches.length === 0 || currentMatchIdx < 0) return;
        jumpToMatch(currentMatchIdx, true);
    }

    function replaceCurrent() {
        if (matches.length === 0 || currentMatchIdx < 0) return;
        const m = matches[currentMatchIdx];
        if (useRegex) {
            try {
                draft = replaceRegexMatchAt(draft, searchQuery, caseSensitive, m.start, m.end, replaceQuery);
            } catch {
                return;
            }
        } else {
            draft = draft.slice(0, m.start) + replaceQuery + draft.slice(m.end);
        }
        scheduleMeasureLayout();
        tick().then(() => {
            if (matches.length > 0) {
                jumpToMatch(Math.min(currentMatchIdx, matches.length - 1), false);
            }
        });
    }

    function replaceAll() {
        if (matches.length === 0) return;
        if (useRegex) {
            try {
                const re = new RegExp(searchQuery, caseSensitive ? 'g' : 'gi');
                draft = draft.replace(re, replaceQuery);
            } catch {
                return;
            }
        } else {
            let out = '';
            let last = 0;
            for (const m of matches) {
                out += draft.slice(last, m.start) + replaceQuery;
                last = m.end;
            }
            out += draft.slice(last);
            draft = out;
        }
        scheduleMeasureLayout();
    }

    function jumpToLineNumber() {
        const n = parseInt(goToLineInput, 10);
        if (!Number.isFinite(n)) return;
        const clamped = Math.max(1, Math.min(lines.length, n));
        let offset = 0;
        for (let i = 0; i < clamped - 1; i++) {
            offset += lines[i].length + 1;
        }
        showGoToLine = false;
        goToLineInput = '';
        scrollToLineIndex(clamped - 1);
        if (textareaEl) {
            textareaEl.focus();
            textareaEl.setSelectionRange(offset, offset);
            updateCursorInfo();
        }
    }

    function changeFontSize(delta: number) {
        fontSize = Math.max(10, Math.min(24, fontSize + delta));
        try { localStorage.setItem(FONT_SIZE_KEY, String(fontSize)); } catch {}
        tick().then(() => scheduleMeasureLayout());
    }

    function toggleWordWrap() {
        wordWrap = !wordWrap;
        tick().then(() => scheduleMeasureLayout());
    }

    async function toggleFindBar() {
        showFind = !showFind;
        if (showFind) {
            await tick();
            searchInputEl?.focus();
            searchInputEl?.select();
        } else {
            showReplace = false;
        }
    }

    function handleApply() {
        fullscreenEditorStore.onApply?.(draft);
        closeFullscreenEditor();
    }

    async function handleCancel() {
        if (isDirty) {
            const ok = await alertConfirm('변경 사항을 저장하지 않고 닫으시겠습니까?');
            if (!ok) return;
        }
        closeFullscreenEditor();
    }

    function handleGlobalKeydown(e: KeyboardEvent) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
            e.preventDefault();
            showFind = true;
            tick().then(() => {
                searchInputEl?.focus();
                searchInputEl?.select();
            });
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            handleApply();
        } else if (e.key === 'Escape') {
            if (showFind) {
                showFind = false;
                showReplace = false;
            } else if (showGoToLine) {
                showGoToLine = false;
            } else {
                handleCancel();
            }
        }
    }

    let resizeObserver: ResizeObserver | null = null;
    let initialMeasureTimer: ReturnType<typeof setTimeout> | null = null;

    onMount(() => {
        if (typeof ResizeObserver !== 'undefined') {
            resizeObserver = new ResizeObserver(() => {
                if (scrollContainerEl) {
                    viewportHeight = Math.max(200, scrollContainerEl.clientHeight);
                }
                if (codeViewportEl && textareaEl) {
                    const computed = getComputedStyle(textareaEl);
                    const padL = parseFloat(computed.paddingLeft) || 12;
                    const padR = parseFloat(computed.paddingRight) || 12;
                    const innerW = Math.max(24, codeViewportEl.clientWidth - padL - padR);
                    if (Math.abs(innerW - lastMeasuredWidth) >= 1 || !wordWrap) {
                        scheduleMeasureLayout();
                    }
                }
            });
            if (scrollContainerEl) resizeObserver.observe(scrollContainerEl);
            if (codeViewportEl) resizeObserver.observe(codeViewportEl);
        }
        scheduleMeasureLayout();
        initialMeasureTimer = setTimeout(() => {
            initialMeasureTimer = null;
            scheduleMeasureLayout();
        }, 120);
        window.addEventListener('keydown', handleGlobalKeydown);
    });

    onDestroy(() => {
        if (initialMeasureTimer) clearTimeout(initialMeasureTimer);
        if (measureDebounceTimer) clearTimeout(measureDebounceTimer);
        if (measureRaf) cancelAnimationFrame(measureRaf);
        resizeObserver?.disconnect();
        window.removeEventListener('keydown', handleGlobalKeydown);
    });

    $effect(() => {
        void draft;
        void wordWrap;
        void fontSize;
        scheduleMeasureLayout(draft.length > 15000 ? 160 : 0);
    });
</script>

<div class="fixed inset-0 z-[999] bg-darkbg text-textcolor flex flex-col w-full h-full">
    <!-- Top Toolbar -->
    <div class="flex items-center gap-1.5 px-2.5 py-2 border-b border-darkborderc bg-bgcolor shrink-0">
        <div class="flex items-center gap-1.5 min-w-0 grow">
            <span class="font-semibold text-sm truncate">
                {fullscreenEditorStore.title || '전체화면 편집기'}
            </span>
            {#if isDirty}
                <span class="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 shrink-0">수정됨</span>
            {/if}
        </div>

        <button
            type="button"
            class="p-1.5 rounded border border-darkborderc text-textcolor2 hover:text-textcolor"
            class:bg-blue-600={showFind}
            class:text-white={showFind}
            class:border-blue-500={showFind}
            title="찾기 / 바꾸기"
            onclick={toggleFindBar}
        >
            <SearchIcon size={16} />
        </button>

        <button
            type="button"
            class="p-1.5 rounded border border-darkborderc text-textcolor2 hover:text-textcolor"
            class:bg-selected={wordWrap}
            class:text-textcolor={wordWrap}
            title={wordWrap ? '자동 줄바꿈 켜짐 (눌러서 끄기)' : '자동 줄바꿈 꺼짐 (눌러서 켜기)'}
            onclick={toggleWordWrap}
        >
            <WrapTextIcon size={16} />
        </button>

        <button
            type="button"
            class="p-1.5 rounded border border-darkborderc text-textcolor2 hover:text-textcolor"
            title="글자 작게"
            onclick={() => changeFontSize(-1)}
        >
            <MinusIcon size={14} />
        </button>
        <button
            type="button"
            class="p-1.5 rounded border border-darkborderc text-textcolor2 hover:text-textcolor"
            title="글자 크게"
            onclick={() => changeFontSize(1)}
        >
            <PlusIcon size={14} />
        </button>

        <button
            type="button"
            class="px-2.5 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1 shrink-0"
            onclick={handleApply}
        >
            <CheckIcon size={15} />
            <span>적용</span>
        </button>

        <button
            type="button"
            class="p-1.5 rounded bg-red-600/80 hover:bg-red-500 text-white shrink-0"
            title="닫기"
            onclick={handleCancel}
        >
            <XIcon size={16} />
        </button>
    </div>

    <!-- Find & Replace Bar -->
    {#if showFind}
        <div class="flex flex-col gap-1.5 px-2.5 py-2 border-b border-darkborderc bg-bgcolor/95 shrink-0">
            <div class="flex items-center gap-1.5 flex-wrap">
                <input
                    bind:this={searchInputEl}
                    type="text"
                    bind:value={searchQuery}
                    placeholder="찾을 내용 입력..."
                    class="grow min-w-32 bg-darkbg border border-darkborderc rounded px-2 py-1 text-xs text-textcolor focus:outline-hidden focus:border-blue-500"
                    onkeydown={(e) => {
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            if (e.shiftKey) findPrev();
                            else findNext();
                        }
                    }}
                />
                <span class="text-xs text-textcolor2 min-w-12 text-center tabular-nums">
                    {#if searchQuery}
                        {matches.length > 0 ? `${currentMatchIdx + 1}/${matches.length}` : '0/0'}
                    {:else}
                        0/0
                    {/if}
                </span>
                <button
                    type="button"
                    class="px-1.5 py-1 rounded border border-darkborderc text-xs"
                    class:bg-blue-600={caseSensitive}
                    class:text-white={caseSensitive}
                    title="대소문자 구분"
                    onclick={() => (caseSensitive = !caseSensitive)}
                >
                    Aa
                </button>
                <button
                    type="button"
                    class="px-1.5 py-1 rounded border border-darkborderc text-xs"
                    class:bg-blue-600={useRegex}
                    class:text-white={useRegex}
                    title="정규식 검색"
                    onclick={() => (useRegex = !useRegex)}
                >
                    .*
                </button>
                <button
                    type="button"
                    class="p-1 rounded border border-darkborderc text-textcolor hover:bg-selected disabled:opacity-40"
                    disabled={matches.length === 0}
                    title="이전 결과"
                    onclick={findPrev}
                >
                    <ChevronUpIcon size={15} />
                </button>
                <button
                    type="button"
                    class="p-1 rounded border border-darkborderc text-textcolor hover:bg-selected disabled:opacity-40"
                    disabled={matches.length === 0}
                    title="다음 결과"
                    onclick={findNext}
                >
                    <ChevronDownIcon size={15} />
                </button>
                <button
                    type="button"
                    class="px-2 py-1 rounded border border-darkborderc text-xs text-textcolor hover:bg-selected disabled:opacity-40"
                    disabled={matches.length === 0}
                    title="현재 일치 위치로 커서 이동"
                    onclick={selectCurrentMatch}
                >
                    이동
                </button>
                <button
                    type="button"
                    class="p-1 rounded border border-darkborderc text-textcolor2 hover:text-textcolor"
                    class:bg-selected={showReplace}
                    title="바꾸기 열기"
                    onclick={() => (showReplace = !showReplace)}
                >
                    <ReplaceIcon size={15} />
                </button>
            </div>
            {#if regexError}
                <div class="text-xs text-red-400">{regexError}</div>
            {/if}
            {#if showReplace}
                <div class="flex items-center gap-1.5">
                    <input
                        type="text"
                        bind:value={replaceQuery}
                        placeholder="바꿀 내용 입력..."
                        class="grow min-w-28 bg-darkbg border border-darkborderc rounded px-2 py-1 text-xs text-textcolor focus:outline-hidden focus:border-blue-500"
                    />
                    <button
                        type="button"
                        class="px-2 py-1 rounded border border-darkborderc text-xs hover:bg-selected disabled:opacity-40 shrink-0"
                        disabled={matches.length === 0}
                        onclick={replaceCurrent}
                    >
                        바꾸기
                    </button>
                    <button
                        type="button"
                        class="px-2 py-1 rounded border border-darkborderc text-xs hover:bg-selected disabled:opacity-40 shrink-0"
                        disabled={matches.length === 0}
                        onclick={replaceAll}
                    >
                        모두
                    </button>
                </div>
            {/if}
        </div>
    {/if}

    <!-- Go-to-line inline bar -->
    {#if showGoToLine}
        <div class="flex items-center gap-2 px-2.5 py-1.5 border-b border-darkborderc bg-bgcolor shrink-0">
            <span class="text-xs text-textcolor2">이동할 줄 (1~{lines.length}):</span>
            <input
                type="number"
                min={1}
                max={lines.length}
                bind:value={goToLineInput}
                class="w-24 bg-darkbg border border-darkborderc rounded px-2 py-0.5 text-xs text-textcolor"
                onkeydown={(e) => {
                    if (e.key === 'Enter') jumpToLineNumber();
                }}
            />
            <button
                type="button"
                class="px-2 py-0.5 rounded bg-blue-600 text-white text-xs"
                onclick={jumpToLineNumber}
            >
                이동
            </button>
            <button
                type="button"
                class="px-2 py-0.5 rounded border border-darkborderc text-xs text-textcolor2"
                onclick={() => (showGoToLine = false)}
            >
                닫기
            </button>
        </div>
    {/if}

    <!-- SINGLE unified vertical scroll container so gutter, guides, highlights, and text scroll as ONE 100% locked layer -->
    <div
        bind:this={scrollContainerEl}
        onscroll={(e) => {
            scrollTop = e.currentTarget.scrollTop;
        }}
        class="fs-editor-root flex-1 min-h-0 overflow-y-auto overflow-x-hidden relative bg-darkbg"
    >
        <div class="flex items-stretch w-full" style:min-height="{contentHeightPx}px">
            <!-- Virtualized Line Number Gutter (scrolls natively with the exact same parent container — zero lag!) -->
            <div
                class="fs-gutter select-none text-right border-r border-darkborderc bg-bgcolor/70 text-textcolor2 shrink-0 py-2.5 px-2"
                style:font-size="{fontSize}px"
                style:line-height="{lineHeightPx}px"
                style:min-width="{Math.max(3, String(lines.length).length) * 0.65 + 1.1}rem"
                style:height="{contentHeightPx}px"
                aria-hidden="true"
            >
                {#if visibleWindow.topSpacerPx > 0}
                    <div style:height="{visibleWindow.topSpacerPx}px"></div>
                {/if}
                {#each visibleLineIndices as i (i)}
                    {@const rowCount = getVisualRowCount(i)}
                    <div
                        class="fs-gutter-line tabular-nums box-border border-b border-darkborderc/25"
                        class:fs-active-gutter={cursorLine === i + 1}
                        style:height="{rowCount * lineHeightPx}px"
                    >
                        <div style:height="{lineHeightPx}px">{i + 1}</div>
                        {#if rowCount > 1}
                            {#each { length: rowCount - 1 } as __}
                                <div class="text-textcolor2/35" style:height="{lineHeightPx}px">·</div>
                            {/each}
                        {/if}
                    </div>
                {/each}
            </div>

            <!-- Right Code Column (horizontal scroll ONLY when wordWrap is OFF; vertical scroll belongs to outer container) -->
            <div
                bind:this={codeViewportEl}
                class="flex-1 min-w-0 overflow-y-hidden"
                class:overflow-x-auto={!wordWrap}
                class:overflow-x-hidden={wordWrap}
            >
                <div
                    class="relative"
                    style:height="{contentHeightPx}px"
                    style:width={wordWrap ? '100%' : `${noWrapContentWidth}px`}
                >
                    <!-- Virtualized Horizontal Line Guides & Active Line Highlight -->
                    <div
                        class="pointer-events-none absolute inset-0 py-2.5 z-0"
                        aria-hidden="true"
                    >
                        {#if visibleWindow.topSpacerPx > 0}
                            <div style:height="{visibleWindow.topSpacerPx}px"></div>
                        {/if}
                        {#each visibleLineIndices as i (i)}
                            {@const rowCount = getVisualRowCount(i)}
                            <div
                                class="w-full box-border border-b border-darkborderc/20"
                                class:fs-active-line={cursorLine === i + 1}
                                style:height="{rowCount * lineHeightPx}px"
                            ></div>
                        {/each}
                    </div>

                    <!-- Search Match Highlight Layer (physically inside same scrolled box — zero drift!) -->
                    {#if backdropHtml}
                        <div
                            class="fs-editor-layer fs-backdrop pointer-events-none absolute inset-0 z-[5] overflow-hidden py-2.5 px-3"
                            class:fs-wrap={wordWrap}
                            class:fs-nowrap={!wordWrap}
                            style:font-size="{fontSize}px"
                            style:line-height="{lineHeightPx}px"
                            aria-hidden="true"
                        >
                            {@html backdropHtml}
                        </div>
                    {/if}

                    <textarea
                        bind:this={textareaEl}
                        bind:value={draft}
                        spellcheck="false"
                        autocapitalize="off"
                        autocomplete="off"
                        autocorrect="off"
                        wrap={wordWrap ? 'soft' : 'off'}
                        class="fs-editor-layer relative z-10 w-full h-full bg-transparent text-textcolor resize-none focus:outline-hidden py-2.5 px-3 overflow-hidden"
                        class:fs-wrap={wordWrap}
                        class:fs-nowrap={!wordWrap}
                        style:font-size="{fontSize}px"
                        style:line-height="{lineHeightPx}px"
                        oninput={updateCursorInfo}
                        onclick={updateCursorInfo}
                        onkeyup={updateCursorInfo}
                        onselect={updateCursorInfo}
                    ></textarea>
                </div>
            </div>
        </div>

        <!-- Offscreen mirror (inherits exact monospace font from .fs-editor-root!) -->
        <div
            bind:this={mirrorEl}
            class="fs-mirror pointer-events-none fixed -left-[99999px] top-0 invisible"
            aria-hidden="true"
        ></div>
    </div>

    <!-- Bottom Status Bar -->
    <div class="flex items-center justify-between px-3 py-1.5 border-t border-darkborderc bg-bgcolor text-[11px] text-textcolor2 shrink-0">
        <button
            type="button"
            class="hover:text-textcolor tabular-nums"
            title="줄 번호로 이동"
            onclick={() => {
                goToLineInput = String(cursorLine);
                showGoToLine = !showGoToLine;
            }}
        >
            줄 {cursorLine} / {lines.length} · 칸 {cursorCol}
        </button>
        <div class="flex items-center gap-3 tabular-nums">
            <span>{wordWrap ? '줄바꿈 ON' : '줄바꿈 OFF'}</span>
            <span>{fontSize}px</span>
            <span>{draft.length.toLocaleString()}자</span>
        </div>
    </div>
</div>

<style>
    /* Override global `* { font-family: var(--risu-font-family); }` inside editor & mirror! */
    .fs-editor-root,
    .fs-editor-root :global(*) {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
        font-variant-ligatures: none;
        tab-size: 4;
    }

    .fs-wrap {
        white-space: pre-wrap;
        overflow-wrap: break-word;
        word-break: normal;
    }

    .fs-nowrap {
        white-space: pre;
        overflow-wrap: normal;
        word-break: normal;
    }

    .fs-mirror {
        box-sizing: content-box;
        padding: 0;
        margin: 0;
        border: 0;
        white-space: pre-wrap;
        overflow-wrap: break-word;
        word-break: normal;
    }

    .fs-mirror :global(.fs-mirror-line) {
        margin: 0;
        padding: 0;
        border: 0;
        white-space: pre-wrap;
        overflow-wrap: break-word;
        word-break: normal;
    }

    .fs-active-gutter {
        color: #60a5fa;
        font-weight: 700;
        background-color: rgba(59, 130, 246, 0.14);
    }

    .fs-active-line {
        background-color: rgba(59, 130, 246, 0.1);
    }

    .fs-backdrop {
        color: transparent;
    }

    .fs-backdrop :global(.fs-match) {
        background-color: rgba(250, 204, 21, 0.32);
        color: transparent;
        border-radius: 2px;
    }

    .fs-backdrop :global(.fs-match-active) {
        background-color: rgba(249, 115, 22, 0.72);
        color: transparent;
        border-radius: 2px;
        outline: 1px solid rgba(251, 146, 60, 0.95);
    }
</style>
