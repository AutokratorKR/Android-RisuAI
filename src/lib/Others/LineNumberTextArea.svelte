<script lang="ts">
    import { onDestroy, onMount } from 'svelte';

    export interface TextMatchRange {
        start: number;
        end: number;
        globalIndex: number;
    }

    interface Props {
        value: string;
        fontSize?: number;
        wordWrap?: boolean;
        matches?: TextMatchRange[];
        activeGlobalMatchIndex?: number;
        placeholder?: string;
        onfocus?: () => void;
        oninput?: () => void;
    }

    let {
        value = $bindable(''),
        fontSize = 13,
        wordWrap = true,
        matches = [],
        activeGlobalMatchIndex = -1,
        placeholder = '',
        onfocus,
        oninput,
    }: Props = $props();

    let rootEl: HTMLDivElement | null = $state(null);
    let viewportEl: HTMLDivElement | null = $state(null);
    let textareaEl: HTMLTextAreaElement | null = $state(null);
    let mirrorEl: HTMLDivElement | null = $state(null);

    let isNearViewport = $state(true);
    let viewportWidth = $state(280);
    let noWrapWidth = $state(280);
    let wrappedRows = $state<number[]>([]);
    let cursorLine = $state(0);
    let isFocused = $state(false);
    let measureRaf = 0;

    let lineHeightPx = $derived(Math.max(18, Math.round(fontSize * 1.55)));
    let lines = $derived((value ?? '').split('\n'));

    let totalVisualRows = $derived.by(() => {
        if (!wordWrap) return Math.max(1, lines.length);
        if (wrappedRows.length === lines.length) {
            let sum = 0;
            for (let i = 0; i < wrappedRows.length; i++) sum += wrappedRows[i];
            return Math.max(1, sum);
        }
        return Math.max(1, lines.length);
    });

    // Exact height matching lines + 20px vertical padding (py-2.5) + 8px breathing room
    let contentHeightPx = $derived(Math.max(lineHeightPx * 2 + 24, totalVisualRows * lineHeightPx + 24));

    let gutterWidthPx = $derived.by(() => {
        const digits = Math.max(2, String(lines.length).length);
        return Math.max(38, digits * Math.ceil(fontSize * 0.68) + 16);
    });

    function getVisualRowCount(lineIdx: number): number {
        if (!wordWrap) return 1;
        return wrappedRows[lineIdx] ?? 1;
    }

    function escapeHtml(str: string): string {
        return str
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    let backdropHtml = $derived.by(() => {
        if (!matches || matches.length === 0) return '';
        const text = value ?? '';
        let out = '';
        let last = 0;
        const limit = Math.min(matches.length, 1000);
        for (let i = 0; i < limit; i++) {
            const m = matches[i];
            if (m.start < last || m.end > text.length) continue;
            if (m.start > last) {
                out += escapeHtml(text.slice(last, m.start));
            }
            const isActive = m.globalIndex === activeGlobalMatchIndex;
            const cls = isActive ? 'dce-match-active' : 'dce-match';
            out += `<mark class="${cls}">${escapeHtml(text.slice(m.start, m.end))}</mark>`;
            last = m.end;
        }
        if (last < text.length) {
            out += escapeHtml(text.slice(last));
        }
        if (text.endsWith('\n')) {
            out += ' ';
        }
        return out;
    });

    function scheduleMeasure() {
        if (!isNearViewport) return;
        if (measureRaf) cancelAnimationFrame(measureRaf);
        measureRaf = requestAnimationFrame(() => {
            measureRaf = 0;
            measureNow();
        });
    }

    function measureNow() {
        if (!mirrorEl || !textareaEl || !viewportEl) return;
        viewportWidth = Math.max(100, viewportEl.clientWidth);

        const computed = getComputedStyle(textareaEl);
        const padL = parseFloat(computed.paddingLeft) || 10;
        const padR = parseFloat(computed.paddingRight) || 10;

        mirrorEl.style.fontFamily = computed.fontFamily;
        mirrorEl.style.fontSize = computed.fontSize;
        mirrorEl.style.fontWeight = computed.fontWeight;
        mirrorEl.style.letterSpacing = computed.letterSpacing;
        mirrorEl.style.wordSpacing = computed.wordSpacing;
        mirrorEl.style.lineHeight = `${lineHeightPx}px`;
        mirrorEl.style.tabSize = computed.tabSize;

        const textLines = (value ?? '').split('\n');

        if (!wordWrap) {
            wrappedRows = [];
            let longestLine = '';
            let longestScore = 0;
            for (let i = 0; i < textLines.length; i++) {
                const s = textLines[i];
                if (s.length * 2 > longestScore) {
                    let score = 0;
                    for (let j = 0; j < s.length; j++) {
                        const c = s.charCodeAt(j);
                        score += c === 9 ? 4 : c > 0x2e7f ? 2 : 1;
                    }
                    if (score > longestScore) {
                        longestScore = score;
                        longestLine = s;
                    }
                }
            }
            mirrorEl.style.width = 'auto';
            mirrorEl.style.whiteSpace = 'pre';
            mirrorEl.innerHTML = '';
            const span = document.createElement('span');
            span.textContent = longestLine || ' ';
            mirrorEl.appendChild(span);
            const measuredW = Math.ceil(span.getBoundingClientRect().width) + padL + padR + 28;
            noWrapWidth = Math.max(viewportWidth, measuredW);
            return;
        }

        const innerW = Math.max(24, viewportWidth - padL - padR);

        // For large messages (> 15KB or > 400 lines), compute wrapped row counts in pure math
        // instead of creating thousands of mirror DOM nodes OR clipping long texts!
        if ((value ?? '').length > 15000 || textLines.length > 400) {
            mirrorEl.style.width = 'auto';
            mirrorEl.style.whiteSpace = 'pre';
            mirrorEl.innerHTML = '<span>0123456789</span><span>가나다라마바사아자차</span>';
            const s0 = mirrorEl.children[0] as HTMLElement | undefined;
            const s1 = mirrorEl.children[1] as HTMLElement | undefined;
            const asciiW = s0 ? Math.max(2, s0.getBoundingClientRect().width / 10) : fontSize * 0.6;
            const cjkW = s1 ? Math.max(2, s1.getBoundingClientRect().width / 10) : fontSize;
            mirrorEl.innerHTML = '';

            const safeW = Math.max(asciiW * 4, innerW - 2);
            const rows = new Array<number>(textLines.length);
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

        mirrorEl.style.width = `${innerW}px`;
        mirrorEl.style.whiteSpace = 'pre-wrap';

        const frag = document.createDocumentFragment();
        for (let i = 0; i < textLines.length; i++) {
            const row = document.createElement('div');
            row.className = 'dce-mirror-line';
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

    function updateCursor() {
        if (!textareaEl) return;
        const pos = textareaEl.selectionStart ?? 0;
        const before = (value ?? '').slice(0, pos);
        let ln = 1;
        for (let i = 0; i < before.length; i++) {
            if (before.charCodeAt(i) === 10) ln++;
        }
        cursorLine = ln;
    }

    export function focusAndRevealRange(start: number, end: number) {
        if (!textareaEl) return;
        measureNow();
        try {
            textareaEl.focus({ preventScroll: true });
            textareaEl.setSelectionRange(start, end);
            updateCursor();
        } catch {}
    }

    let resizeObs: ResizeObserver | null = null;
    let intersectObs: IntersectionObserver | null = null;

    onMount(() => {
        if (rootEl && typeof IntersectionObserver !== 'undefined') {
            intersectObs = new IntersectionObserver(
                (entries) => {
                    const visible = entries.some((e) => e.isIntersecting);
                    if (visible && !isNearViewport) {
                        isNearViewport = true;
                        scheduleMeasure();
                    } else if (!visible) {
                        isNearViewport = false;
                    }
                },
                { rootMargin: '500px 0px' }
            );
            intersectObs.observe(rootEl);
        }
        if (viewportEl && typeof ResizeObserver !== 'undefined') {
            resizeObs = new ResizeObserver(() => {
                scheduleMeasure();
            });
            resizeObs.observe(viewportEl);
        }
        scheduleMeasure();
    });

    onDestroy(() => {
        if (measureRaf) cancelAnimationFrame(measureRaf);
        resizeObs?.disconnect();
        intersectObs?.disconnect();
    });

    $effect(() => {
        void value;
        void fontSize;
        void wordWrap;
        void isNearViewport;
        scheduleMeasure();
    });
</script>

<div class="dce-editor-box relative flex w-full rounded-b-md overflow-hidden bg-[#14161a]" bind:this={rootEl}>
    <!-- Line number gutter (unified height with textarea so zero scroll lag!) -->
    <div
        class="dce-gutter shrink-0 select-none text-right bg-[#181b21] border-r border-white/10 text-[#6c7587]"
        style:width="{gutterWidthPx}px"
        style:min-height="{contentHeightPx}px"
        style:padding-top="10px"
        style:padding-bottom="10px"
        style:font-size="{Math.max(10, fontSize - 1)}px"
        style:line-height="{lineHeightPx}px"
        aria-hidden="true"
    >
        {#each lines as _, idx}
            {@const rowCount = getVisualRowCount(idx)}
            {@const isCur = isFocused && cursorLine === idx + 1}
            <div
                class="dce-line-num pr-2 pl-1 box-border"
                class:dce-line-num-active={isCur}
                style:height="{lineHeightPx}px"
                style:line-height="{lineHeightPx}px"
            >
                {idx + 1}
            </div>
            {#if rowCount > 1}
                {#each Array(rowCount - 1) as __}
                    <div
                        class="dce-line-wrap pr-2 pl-1 box-border"
                        class:dce-line-num-active={isCur}
                        style:height="{lineHeightPx}px"
                        style:line-height="{lineHeightPx}px"
                    >
                        ·
                    </div>
                {/each}
            {/if}
        {/each}
    </div>

    <!-- Code/text viewport -->
    <div
        class="relative flex-1 min-w-0"
        class:overflow-x-auto={!wordWrap}
        class:overflow-x-hidden={wordWrap}
        bind:this={viewportEl}
    >
        <div
            class="relative"
            style:width={wordWrap ? '100%' : `${noWrapWidth}px`}
            style:min-height="{contentHeightPx}px"
        >
            <!-- Subtle horizontal line guides + active line highlight -->
            <div
                class="pointer-events-none absolute inset-0"
                style:padding-top="10px"
                style:padding-bottom="10px"
                aria-hidden="true"
            >
                {#each lines as _, idx}
                    {@const rowCount = getVisualRowCount(idx)}
                    <div
                        class="dce-guide-row w-full box-border"
                        class:dce-guide-row-active={isFocused && cursorLine === idx + 1}
                        style:height="{rowCount * lineHeightPx}px"
                    ></div>
                {/each}
            </div>

            <!-- Search highlight backdrop -->
            {#if backdropHtml}
                <div
                    class="dce-backdrop pointer-events-none absolute inset-0 m-0 border-0 text-transparent"
                    class:whitespace-pre-wrap={wordWrap}
                    class:break-words={wordWrap}
                    class:whitespace-pre={!wordWrap}
                    style:padding="10px"
                    style:font-size="{fontSize}px"
                    style:line-height="{lineHeightPx}px"
                    aria-hidden="true"
                >
                    {@html backdropHtml}
                </div>
            {/if}

            <!-- Auto-height textarea (no internal vertical scroll!) -->
            <textarea
                bind:this={textareaEl}
                bind:value={value}
                {placeholder}
                spellcheck="false"
                autocapitalize="off"
                autocomplete="off"
                autocorrect="off"
                wrap={wordWrap ? 'soft' : 'off'}
                class="dce-textarea relative block w-full m-0 border-0 bg-transparent text-[#e6eaf2] outline-none resize-none overflow-hidden"
                class:whitespace-pre-wrap={wordWrap}
                class:break-words={wordWrap}
                class:whitespace-pre={!wordWrap}
                style:padding="10px"
                style:height="{contentHeightPx}px"
                style:font-size="{fontSize}px"
                style:line-height="{lineHeightPx}px"
                onfocus={() => {
                    isFocused = true;
                    updateCursor();
                    onfocus?.();
                }}
                onblur={() => {
                    isFocused = false;
                }}
                oninput={() => {
                    updateCursor();
                    oninput?.();
                }}
                onkeyup={updateCursor}
                onclick={updateCursor}
                onselect={updateCursor}
            ></textarea>

            <!-- Hidden off-screen mirror for exact wrapped row measurement -->
            <div
                bind:this={mirrorEl}
                class="dce-mirror pointer-events-none invisible fixed -left-[99999px] top-0 m-0 p-0 border-0 break-words"
                aria-hidden="true"
            ></div>
        </div>
    </div>
</div>

<style>
    .dce-editor-box,
    .dce-editor-box :global(*) {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace !important;
        font-variant-ligatures: none;
    }

    .dce-textarea,
    .dce-backdrop,
    .dce-mirror {
        box-sizing: border-box;
        tab-size: 4;
        letter-spacing: 0px;
        word-spacing: 0px;
        overflow-wrap: anywhere;
        word-break: normal;
        caret-color: #60a5fa;
    }

    .dce-mirror :global(.dce-mirror-line) {
        margin: 0;
        padding: 0;
        border: 0;
        overflow-wrap: anywhere;
        word-break: normal;
    }

    .dce-line-num {
        border-bottom: 1px solid rgba(255, 255, 255, 0.035);
    }

    .dce-line-wrap {
        color: rgba(148, 163, 184, 0.35);
    }

    .dce-line-num-active {
        color: #93c5fd;
        background-color: rgba(59, 130, 246, 0.14);
        font-weight: 600;
    }

    .dce-guide-row {
        border-bottom: 1px solid rgba(255, 255, 255, 0.035);
    }

    .dce-guide-row-active {
        background-color: rgba(59, 130, 246, 0.09);
    }

    .dce-backdrop :global(mark.dce-match) {
        background-color: rgba(250, 204, 21, 0.34);
        color: transparent;
        border-radius: 2px;
    }

    .dce-backdrop :global(mark.dce-match-active) {
        background-color: rgba(249, 115, 22, 0.72);
        color: transparent;
        border-radius: 2px;
        box-shadow: 0 0 0 1px rgba(251, 146, 60, 0.95);
    }
</style>
