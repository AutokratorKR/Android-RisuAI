<script lang="ts">
    import { onDestroy, onMount } from 'svelte';
    import {
        CheckIcon,
        CopyIcon,
        DownloadIcon,
        EyeIcon,
        FileTextIcon,
        ImageIcon,
        ListChecksIcon,
        RefreshCwIcon,
        SlidersHorizontalIcon,
        XIcon,
    } from '@lucide/svelte';
    import { alertError } from 'src/ts/alert';
    import {
        buildHtmlLogPreview,
        buildPlainTextLog,
        exportLogAsHtml,
        exportLogAsPng,
        exportLogAsText,
        MINIMAL_LOG_THEMES,
        stripExcludedLogBlocks,
        type HtmlPreviewResult,
        type LogExportMessageItem,
        type LogExportOptions,
        type LogImageQuality,
        type LogTextSourceMode,
        type MinimalLogThemeId,
        type TurnFoldMode,
    } from 'src/ts/gui/chatLogExporter';
    import { chatLogExportStore, closeChatLogExportModal } from 'src/ts/gui/chatLogExportStore.svelte';

    const targetChar = chatLogExportStore.char;
    const chatName = chatLogExportStore.chatName;
    const firstMessage = chatLogExportStore.firstMessage;
    const allMessages = chatLogExportStore.messages;

    function buildInitialSelectedSet(): Set<number> {
        if (chatLogExportStore.initialSelectedIndices.length > 0) {
            return new Set(chatLogExportStore.initialSelectedIndices);
        }
        return new Set(allMessages.map((m) => m.index));
    }

    let selectedIndices = $state<Set<number>>(buildInitialSelectedSet());
    let includeFirstMessage = $state(
        Boolean(firstMessage && firstMessage !== '{{none}}' && firstMessage !== '{{blank}}' && targetChar?.type !== 'group')
    );

    let activeTab = $state<'select' | 'style' | 'preview'>('select');
    let previewView = $state<'render' | 'text'>('render');

    let rangeStart = $state(1);
    let rangeEnd = $state(Math.max(1, allMessages.length));
    let filterQuery = $state('');

    // Minimalist style & optimization options (single unsplit log; bot name + card main image header, NO chat name)
    let theme = $state<MinimalLogThemeId>('paper');
    let foldMode = $state<TurnFoldMode>('folded');
    let fontSizePx = $state(15);
    let lineHeight = $state(1.85);
    let includeBotHeader = $state(true);
    let includeSpeakerNames = $state(true);
    let includeTurnNumber = $state(true);
    let includeAvatars = $state(false);
    let includeImages = $state(true);
    let imageQuality = $state<LogImageQuality>('balanced');
    let highlightDialogue = $state(true);
    let highlightThoughts = $state(true);
    let textSourceMode = $state<LogTextSourceMode>('auto');
    let stripStatusBrackets = $state(true);
    let imageWidthPx = $state(680);
    let pixelRatio = $state(1.5);

    // Preview state
    let previewFullHtml = $state('');
    let previewText = $state('');
    let previewCharCount = $state(0);
    let previewSizeKb = $state(0);
    let previewImageCount = $state(0);
    let previewLoading = $state(false);
    let previewError = $state('');
    let previewSeq = 0;
    let previewDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    let cachedHtmlPreview: HtmlPreviewResult | null = null;
    let cachedHtmlConfigKey = '';

    // Busy & feedback
    let exportBusy = $state(false);
    let exportProgress = $state(0);
    let exportProgressLabel = $state('');
    let toastMsg = $state('');
    let toastTimer: ReturnType<typeof setTimeout> | null = null;

    const themeList = Object.values(MINIMAL_LOG_THEMES);

    function showToast(msg: string) {
        toastMsg = msg;
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
            toastMsg = '';
            toastTimer = null;
        }, 2800);
    }

    let filteredList = $derived.by(() => {
        const q = filterQuery.trim().toLowerCase();
        if (!q) return allMessages;
        return allMessages.filter((m) => {
            const num = `#${m.index + 1}`;
            return num.includes(q) || (m.data ?? '').toLowerCase().includes(q);
        });
    });

    let selectedExportItems = $derived.by<LogExportMessageItem[]>(() => {
        const out: LogExportMessageItem[] = [];
        if (
            includeFirstMessage &&
            targetChar &&
            targetChar.type !== 'group' &&
            firstMessage &&
            firstMessage !== '{{none}}' &&
            firstMessage !== '{{blank}}'
        ) {
            out.push({
                index: -1,
                role: 'char',
                data: firstMessage,
                name: targetChar.name,
            });
        }
        for (let i = 0; i < allMessages.length; i++) {
            const m = allMessages[i];
            if (selectedIndices.has(m.index)) out.push(m);
        }
        return out;
    });

    function toggleIndex(idx: number) {
        const next = new Set(selectedIndices);
        if (next.has(idx)) next.delete(idx);
        else next.add(idx);
        selectedIndices = next;
    }

    function selectAll() {
        selectedIndices = new Set(allMessages.map((m) => m.index));
    }

    function selectNone() {
        selectedIndices = new Set();
    }

    function selectByRole(role: 'char' | 'user') {
        selectedIndices = new Set(allMessages.filter((m) => m.role === role).map((m) => m.index));
    }

    function applyRangeSelection() {
        const s = Math.max(1, Math.min(allMessages.length, Number(rangeStart) || 1));
        const e = Math.max(s, Math.min(allMessages.length, Number(rangeEnd) || allMessages.length));
        const next = new Set<number>();
        for (let i = s - 1; i <= e - 1; i++) {
            const m = allMessages[i];
            if (m) next.add(m.index);
        }
        selectedIndices = next;
        showToast(`#${s} ~ #${e} (${next.size}개) 선택됨`);
    }

    function buildOptions(onProgress?: (pct: number, label: string) => void): LogExportOptions {
        return {
            char: targetChar!,
            chatName,
            messages: selectedExportItems,
            theme,
            foldMode,
            fontSizePx,
            lineHeight,
            includeBotHeader,
            includeSpeakerNames,
            includeTurnNumber,
            includeAvatars,
            includeImages,
            imageQuality,
            highlightDialogue,
            highlightThoughts,
            textSourceMode,
            stripStatusBrackets,
            imageWidthPx,
            pixelRatio,
            onProgress,
        };
    }

    function currentConfigKey(): string {
        return [
            selectedExportItems.map((m) => m.index).join(','),
            theme,
            foldMode,
            fontSizePx,
            lineHeight,
            includeBotHeader ? 1 : 0,
            includeSpeakerNames ? 1 : 0,
            includeTurnNumber ? 1 : 0,
            includeAvatars ? 1 : 0,
            includeImages ? 1 : 0,
            imageQuality,
            highlightDialogue ? 1 : 0,
            highlightThoughts ? 1 : 0,
            textSourceMode,
            stripStatusBrackets ? 1 : 0,
        ].join('|');
    }

    async function refreshPreview() {
        if (!targetChar) return;
        const seq = ++previewSeq;
        const configKey = currentConfigKey();
        if (selectedExportItems.length === 0) {
            previewFullHtml = '';
            previewText = '';
            previewCharCount = 0;
            previewSizeKb = 0;
            previewImageCount = 0;
            previewError = '';
            previewLoading = false;
            cachedHtmlPreview = null;
            cachedHtmlConfigKey = '';
            return;
        }
        previewLoading = true;
        previewError = '';
        try {
            if (previewView === 'text') {
                const txt = await buildPlainTextLog(buildOptions());
                if (seq !== previewSeq) return;
                previewText = txt;
                previewCharCount = txt.length;
                previewSizeKb = Math.max(1, Math.round((new TextEncoder().encode(txt).byteLength / 1024) * 10) / 10);
            } else {
                const res = await buildHtmlLogPreview(buildOptions());
                if (seq !== previewSeq) return;
                cachedHtmlPreview = res;
                cachedHtmlConfigKey = configKey;
                previewFullHtml = res.fullHtml;
                previewCharCount = res.charCount;
                previewSizeKb = res.sizeKb;
                previewImageCount = res.imageCount;
            }
        } catch (err) {
            if (seq !== previewSeq) return;
            previewError = err instanceof Error ? err.message : String(err);
        } finally {
            if (seq === previewSeq) previewLoading = false;
        }
    }

    function schedulePreview() {
        if (previewDebounceTimer) clearTimeout(previewDebounceTimer);
        previewDebounceTimer = setTimeout(() => {
            previewDebounceTimer = null;
            void refreshPreview();
        }, 120);
    }

    $effect(() => {
        const _key = currentConfigKey();
        const _tab = activeTab;
        const _view = previewView;
        void _key;
        void _view;
        if (_tab === 'preview') {
            schedulePreview();
        }
    });

    async function runExport(
        kind: 'txt_copy' | 'txt_save' | 'html_copy' | 'html_save' | 'png_copy' | 'png_save'
    ) {
        if (!targetChar || exportBusy) return;
        if (selectedExportItems.length === 0) {
            showToast('메시지를 1개 이상 선택해 주세요.');
            return;
        }
        exportBusy = true;
        exportProgress = 5;
        exportProgressLabel = '준비 중...';

        const opts = buildOptions((pct, label) => {
            exportProgress = pct;
            exportProgressLabel = label;
        });

        try {
            const reusablePreview =
                cachedHtmlPreview && cachedHtmlConfigKey === currentConfigKey()
                    ? cachedHtmlPreview
                    : null;
            if (kind === 'txt_copy') {
                await exportLogAsText(opts, 'copy');
                showToast('텍스트를 복사했습니다.');
            } else if (kind === 'txt_save') {
                await exportLogAsText(opts, 'save');
                showToast('TXT 파일을 저장했습니다.');
            } else if (kind === 'html_copy') {
                const res = await exportLogAsHtml(opts, 'copy', reusablePreview);
                previewCharCount = res.charCount;
                previewSizeKb = res.sizeKb;
                previewImageCount = res.imageCount;
                showToast(`HTML 복사 완료 (${res.charCount.toLocaleString()}자) · 일반 글쓰기 본문에 붙여넣기하세요`);
            } else if (kind === 'html_save') {
                const res = await exportLogAsHtml(opts, 'save', reusablePreview);
                previewCharCount = res.charCount;
                previewSizeKb = res.sizeKb;
                previewImageCount = res.imageCount;
                showToast('HTML 파일을 저장했습니다.');
            } else if (kind === 'png_copy') {
                await exportLogAsPng(opts, 'copy');
                showToast('PNG 이미지를 복사했습니다.');
            } else if (kind === 'png_save') {
                await exportLogAsPng(opts, 'save');
                showToast('PNG 이미지를 저장했습니다.');
            }
        } catch (err) {
            alertError(err instanceof Error ? err.message : String(err));
        } finally {
            exportBusy = false;
            exportProgress = 0;
            exportProgressLabel = '';
        }
    }

    function previewSnippet(raw: string): string {
        const cleaned = stripExcludedLogBlocks(raw || '')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\{\{[^}]+\}\}/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        return cleaned.length > 76 ? cleaned.slice(0, 76) + '…' : cleaned || '(빈 메시지)';
    }

    function handleKeydown(e: KeyboardEvent) {
        if (e.key === 'Escape' && !exportBusy) {
            e.preventDefault();
            closeChatLogExportModal();
        }
    }

    onMount(() => window.addEventListener('keydown', handleKeydown));
    onDestroy(() => {
        window.removeEventListener('keydown', handleKeydown);
        if (previewDebounceTimer) clearTimeout(previewDebounceTimer);
        if (toastTimer) clearTimeout(toastTimer);
    });
</script>

<div class="fixed inset-0 z-[10002] bg-neutral-950 text-neutral-100 flex flex-col">
    <!-- Minimal Header -->
    <div class="shrink-0 flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-neutral-800 bg-neutral-950">
        <div class="flex items-center gap-2 min-w-0">
            <span class="font-semibold text-sm tracking-tight text-neutral-100 truncate">로그 추출기</span>
            <span class="text-[11px] px-2 py-0.5 rounded-full border border-neutral-800 bg-neutral-900 text-neutral-400 shrink-0">
                {selectedExportItems.length}턴
            </span>
            {#if previewCharCount > 0}
                <span class="text-[11px] px-2 py-0.5 rounded-full border border-neutral-800 bg-neutral-900 text-neutral-300 shrink-0">
                    {previewCharCount.toLocaleString()}자 · {previewSizeKb}KB
                </span>
            {/if}
        </div>
        <button
            type="button"
            class="p-1.5 rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800/80 transition-colors"
            title="닫기"
            onclick={closeChatLogExportModal}
        >
            <XIcon size={17} />
        </button>
    </div>

    <!-- Clean 3-Tab Bar (No Splitting) -->
    <div class="shrink-0 grid grid-cols-3 border-b border-neutral-800 bg-neutral-950 text-xs">
        <button
            type="button"
            class="py-2.5 flex items-center justify-center gap-1.5 border-b-2 transition-colors {activeTab === 'select' ? 'border-neutral-100 text-neutral-100 font-medium' : 'border-transparent text-neutral-500 hover:text-neutral-300'}"
            onclick={() => { activeTab = 'select'; }}
        >
            <ListChecksIcon size={13} />
            <span>선택</span>
        </button>
        <button
            type="button"
            class="py-2.5 flex items-center justify-center gap-1.5 border-b-2 transition-colors {activeTab === 'style' ? 'border-neutral-100 text-neutral-100 font-medium' : 'border-transparent text-neutral-500 hover:text-neutral-300'}"
            onclick={() => { activeTab = 'style'; }}
        >
            <SlidersHorizontalIcon size={13} />
            <span>스타일</span>
        </button>
        <button
            type="button"
            class="py-2.5 flex items-center justify-center gap-1.5 border-b-2 transition-colors {activeTab === 'preview' ? 'border-neutral-100 text-neutral-100 font-medium' : 'border-transparent text-neutral-500 hover:text-neutral-300'}"
            onclick={() => { activeTab = 'preview'; }}
        >
            <EyeIcon size={13} />
            <span>미리보기</span>
        </button>
    </div>

    <!-- Main Body -->
    <div class="flex-1 min-h-0 flex flex-col overflow-hidden">
        {#if activeTab === 'select'}
            <div class="shrink-0 px-3.5 py-2.5 border-b border-neutral-800/80 space-y-2 bg-neutral-900/40">
                <div class="flex flex-wrap items-center gap-1.5 text-xs">
                    <button type="button" class="px-2.5 py-1 rounded-md border border-neutral-800 bg-neutral-900 hover:border-neutral-600 text-neutral-200" onclick={selectAll}>전체</button>
                    <button type="button" class="px-2.5 py-1 rounded-md border border-neutral-800 bg-neutral-900 hover:border-neutral-600 text-neutral-400" onclick={selectNone}>해제</button>
                    <button type="button" class="px-2.5 py-1 rounded-md border border-neutral-800 bg-neutral-900 hover:border-neutral-600 text-neutral-300" onclick={() => selectByRole('char')}>봇만</button>
                    <button type="button" class="px-2.5 py-1 rounded-md border border-neutral-800 bg-neutral-900 hover:border-neutral-600 text-neutral-300" onclick={() => selectByRole('user')}>유저만</button>

                    <div class="flex items-center gap-1 ml-auto">
                        <input type="number" min="1" max={Math.max(1, allMessages.length)} bind:value={rangeStart} class="w-12 px-1.5 py-1 rounded-md bg-neutral-950 border border-neutral-800 text-xs text-center text-neutral-200" />
                        <span class="text-neutral-500">~</span>
                        <input type="number" min="1" max={Math.max(1, allMessages.length)} bind:value={rangeEnd} class="w-12 px-1.5 py-1 rounded-md bg-neutral-950 border border-neutral-800 text-xs text-center text-neutral-200" />
                        <button type="button" class="px-2 py-1 rounded-md bg-neutral-100 text-neutral-950 font-medium hover:bg-white" onclick={applyRangeSelection}>적용</button>
                    </div>
                </div>

                <div class="flex items-center gap-2">
                    <input
                        type="text"
                        bind:value={filterQuery}
                        placeholder="메시지 번호(#3) 또는 내용 검색..."
                        class="flex-1 min-w-0 px-2.5 py-1.5 rounded-md bg-neutral-950 border border-neutral-800 text-xs text-neutral-200 placeholder:text-neutral-600 focus:outline-none focus:border-neutral-600"
                    />
                    {#if firstMessage && firstMessage !== '{{none}}' && firstMessage !== '{{blank}}' && targetChar?.type !== 'group'}
                        <label class="flex items-center gap-1.5 text-xs text-neutral-300 shrink-0 cursor-pointer select-none">
                            <input type="checkbox" bind:checked={includeFirstMessage} class="accent-neutral-200" />
                            <span>첫 메시지</span>
                        </label>
                    {/if}
                </div>
            </div>

            <div class="flex-1 overflow-y-auto divide-y divide-neutral-900">
                {#each filteredList as item (item.index)}
                    {@const checked = selectedIndices.has(item.index)}
                    <button
                        type="button"
                        class="w-full text-left px-3.5 py-2.5 flex items-start gap-2.5 transition-colors {checked ? 'bg-neutral-900/60' : 'hover:bg-neutral-900/30'}"
                        onclick={() => toggleIndex(item.index)}
                    >
                        <div class="mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors {checked ? 'bg-neutral-100 border-neutral-100 text-neutral-950' : 'border-neutral-700'}">
                            {#if checked}<CheckIcon size={11} />{/if}
                        </div>
                        <div class="min-w-0 flex-1">
                            <div class="flex items-center gap-2 text-[11px] mb-0.5">
                                <span class="font-mono text-neutral-500">#{item.index + 1}</span>
                                <span class="font-medium {item.role === 'user' ? 'text-sky-400' : 'text-neutral-200'}">
                                    {item.role === 'user' ? '유저' : (item.name || targetChar?.name || '캐릭터')}
                                </span>
                                <span class="text-neutral-600 ml-auto">{(item.data ?? '').length.toLocaleString()}자</span>
                            </div>
                            <p class="text-xs text-neutral-400 leading-relaxed truncate">{previewSnippet(item.data)}</p>
                        </div>
                    </button>
                {/each}
            </div>

        {:else if activeTab === 'style'}
            <div class="flex-1 overflow-y-auto px-4 py-3.5 space-y-5 text-xs">
                <!-- Theme & Turn Folding -->
                <section class="space-y-2.5">
                    <h3 class="text-[11px] font-semibold uppercase tracking-wider text-neutral-500">테마 · 응답 접기</h3>
                    <div class="grid grid-cols-4 gap-2">
                        {#each themeList as item}
                            <button
                                type="button"
                                class="p-2 rounded-lg border text-center transition-all {theme === item.id ? 'border-neutral-100 ring-1 ring-neutral-100/40' : 'border-neutral-800 hover:border-neutral-600'}"
                                style="background:{item.bg};color:{item.dialogue}"
                                onclick={() => { theme = item.id; }}
                            >
                                <div class="text-[11px] font-semibold">{item.label}</div>
                                <div class="text-[10px] mt-0.5 opacity-60">Aa 가나</div>
                            </button>
                        {/each}
                    </div>

                    <div class="grid grid-cols-3 gap-1.5">
                        {#each [
                            { id: 'folded', label: '응답별 접기 (접힘)' },
                            { id: 'open', label: '응답별 접기 (펼침)' },
                            { id: 'flat', label: '접기 없이 나누기' },
                        ] as fm}
                            <button
                                type="button"
                                class="py-1.5 px-2 rounded-md border text-[11px] transition-colors {foldMode === fm.id ? 'bg-neutral-100 text-neutral-950 border-neutral-100 font-medium' : 'bg-neutral-900 text-neutral-300 border-neutral-800'}"
                                onclick={() => { foldMode = fm.id as TurnFoldMode; }}
                            >
                                {fm.label}
                            </button>
                        {/each}
                    </div>

                    <div class="grid grid-cols-2 gap-3 pt-1">
                        <label class="space-y-1">
                            <div class="flex justify-between text-neutral-400"><span>글자 크기</span><span class="text-neutral-200">{fontSizePx}px</span></div>
                            <input type="range" min="13" max="19" step="1" bind:value={fontSizePx} class="w-full accent-neutral-200" />
                        </label>
                        <label class="space-y-1">
                            <div class="flex justify-between text-neutral-400"><span>줄 간격</span><span class="text-neutral-200">{lineHeight.toFixed(2)}</span></div>
                            <input type="range" min="1.5" max="2.2" step="0.05" bind:value={lineHeight} class="w-full accent-neutral-200" />
                        </label>
                    </div>
                </section>

                <!-- Asset Image Optimization (No Splitting) -->
                <section class="space-y-2.5">
                    <h3 class="text-[11px] font-semibold uppercase tracking-wider text-neutral-500">에셋 이미지 최적화</h3>
                    <div class="space-y-1.5">
                        <label class="flex items-center gap-2 text-neutral-200 cursor-pointer">
                            <input type="checkbox" bind:checked={includeImages} class="accent-neutral-200" />
                            <span>에셋 이미지 포함 (자동 추출 · JPEG 압축)</span>
                        </label>
                        {#if includeImages}
                            <div class="grid grid-cols-3 gap-1.5">
                                {#each [
                                    { id: 'compact', label: '경량 · 640px' },
                                    { id: 'balanced', label: '선명 · 900px' },
                                    { id: 'high', label: '원본급 · 1280px' },
                                ] as q}
                                    <button
                                        type="button"
                                        class="py-1 px-2 rounded-md border text-[11px] transition-colors {imageQuality === q.id ? 'bg-neutral-200 text-neutral-950 border-neutral-200 font-medium' : 'bg-neutral-900 text-neutral-400 border-neutral-800'}"
                                        onclick={() => { imageQuality = q.id as LogImageQuality; }}
                                    >
                                        {q.label}
                                    </button>
                                {/each}
                            </div>
                        {/if}
                    </div>
                </section>

                <!-- Display & Cleanup Options -->
                <section class="space-y-2">
                    <h3 class="text-[11px] font-semibold uppercase tracking-wider text-neutral-500">표시 · 정제</h3>
                    <div class="grid grid-cols-2 gap-2">
                        <label class="flex items-center gap-2 p-2 rounded-md border border-neutral-800/80 bg-neutral-900/50 cursor-pointer col-span-2">
                            <input type="checkbox" bind:checked={includeBotHeader} class="accent-neutral-200" />
                            <span>상단 봇 이름 · 봇카드 메인 이미지</span>
                        </label>
                        <label class="flex items-center gap-2 p-2 rounded-md border border-neutral-800/80 bg-neutral-900/50 cursor-pointer">
                            <input type="checkbox" bind:checked={includeTurnNumber} class="accent-neutral-200" />
                            <span>응답 번호 (01, 02)</span>
                        </label>
                        <label class="flex items-center gap-2 p-2 rounded-md border border-neutral-800/80 bg-neutral-900/50 cursor-pointer">
                            <input type="checkbox" bind:checked={includeSpeakerNames} class="accent-neutral-200" />
                            <span>화자 이름 표시</span>
                        </label>
                        <label class="flex items-center gap-2 p-2 rounded-md border border-neutral-800/80 bg-neutral-900/50 cursor-pointer">
                            <input type="checkbox" bind:checked={includeAvatars} class="accent-neutral-200" />
                            <span>프로필 아이콘</span>
                        </label>
                        <label class="flex items-center gap-2 p-2 rounded-md border border-neutral-800/80 bg-neutral-900/50 cursor-pointer">
                            <input type="checkbox" bind:checked={highlightDialogue} class="accent-neutral-200" />
                            <span>대사(" ") 강조</span>
                        </label>
                        <label class="flex items-center gap-2 p-2 rounded-md border border-neutral-800/80 bg-neutral-900/50 cursor-pointer">
                            <input type="checkbox" bind:checked={highlightThoughts} class="accent-neutral-200" />
                            <span>속마음(' ') 기울임</span>
                        </label>
                        <label class="flex items-center gap-2 p-2 rounded-md border border-neutral-800/80 bg-neutral-900/50 cursor-pointer">
                            <input type="checkbox" bind:checked={stripStatusBrackets} class="accent-neutral-200" />
                            <span>상태창·태그 정리</span>
                        </label>
                    </div>

                    <div class="flex items-center justify-between pt-1">
                        <span class="text-neutral-400">본문 소스 (&lt;GigaTrans&gt;)</span>
                        <div class="flex gap-1">
                            {#each [
                                { id: 'auto', label: '자동' },
                                { id: 'original', label: '원문' },
                                { id: 'gigatrans', label: '번역문' },
                            ] as srcOpt}
                                <button
                                    type="button"
                                    class="px-2.5 py-1 rounded border text-[11px] {textSourceMode === srcOpt.id ? 'bg-neutral-100 text-neutral-950 border-neutral-100 font-medium' : 'bg-neutral-900 text-neutral-400 border-neutral-800'}"
                                    onclick={() => { textSourceMode = srcOpt.id as LogTextSourceMode; }}
                                >
                                    {srcOpt.label}
                                </button>
                            {/each}
                        </div>
                    </div>

                    <p class="text-[11px] text-neutral-500 leading-relaxed pt-1">
                        • 아카라이브에 올릴 때는 코드 보기(<code>&lt;&gt;</code>)가 아닌 <strong>일반 글쓰기 본문에 바로 붙여넣기</strong>해야 에셋·봇카드 이미지가 자동 업로드됩니다.<br />
                        • 모든 텍스트에 <code>color:transparent;text-shadow</code> 색상 잠금이 적용되어 페이퍼·아이보리 등 밝은 테마도 아카라이브 다크모드에서 글자가 하얗게 반전되지 않습니다.<br />
                        • 정규식·루아(<code>editDisplay</code>) 스크립트의 에셋 표시 변경(교체·합성·필터·반전·숨김)이 자동 반영되며, <code>[LBDATA]</code>·<code>&lt;Thoughts&gt;</code>는 제외됩니다.
                    </p>
                </section>
            </div>

        {:else}
            <div class="shrink-0 px-3.5 py-2 border-b border-neutral-800 bg-neutral-900/40 flex items-center justify-between gap-2 text-xs">
                <div class="flex items-center gap-1">
                    <button
                        type="button"
                        class="px-2.5 py-1 rounded-md border {previewView === 'render' ? 'bg-neutral-100 text-neutral-950 border-neutral-100 font-medium' : 'bg-neutral-900 text-neutral-400 border-neutral-800'}"
                        onclick={() => { previewView = 'render'; }}
                    >
                        HTML 미리보기
                    </button>
                    <button
                        type="button"
                        class="px-2.5 py-1 rounded-md border {previewView === 'text' ? 'bg-neutral-100 text-neutral-950 border-neutral-100 font-medium' : 'bg-neutral-900 text-neutral-400 border-neutral-800'}"
                        onclick={() => { previewView = 'text'; }}
                    >
                        텍스트
                    </button>
                </div>
                <div class="flex items-center gap-2 text-[11px] text-neutral-400">
                    {#if previewView === 'render'}
                        <span>에셋 이미지 {previewImageCount}장</span>
                    {/if}
                    <button
                        type="button"
                        class="p-1 rounded border border-neutral-800 hover:border-neutral-600 text-neutral-300"
                        title="새로고침"
                        onclick={() => void refreshPreview()}
                    >
                        <RefreshCwIcon size={12} class={previewLoading ? 'animate-spin' : ''} />
                    </button>
                </div>
            </div>

            <div class="flex-1 min-h-0 relative overflow-hidden bg-neutral-950">
                {#if previewLoading}
                    <div class="absolute inset-0 flex items-center justify-center text-xs text-neutral-400 gap-2">
                        <RefreshCwIcon size={14} class="animate-spin" />
                        <span>미리보기 생성 중...</span>
                    </div>
                {:else if previewError}
                    <div class="p-4 text-xs text-rose-400">{previewError}</div>
                {:else if selectedExportItems.length === 0}
                    <div class="p-8 text-center text-xs text-neutral-500">선택된 메시지가 없습니다.</div>
                {:else if previewView === 'render'}
                    <iframe
                        title="미니멀 HTML 로그 미리보기"
                        srcdoc={previewFullHtml}
                        class="w-full h-full border-0 bg-white"
                        sandbox="allow-same-origin"
                    ></iframe>
                {:else}
                    <textarea
                        readonly
                        value={previewText}
                        class="w-full h-full p-3.5 bg-neutral-950 text-neutral-200 text-xs leading-relaxed resize-none focus:outline-none"
                    ></textarea>
                {/if}
            </div>
        {/if}
    </div>

    <!-- Progress & Toast -->
    {#if exportBusy}
        <div class="shrink-0 px-3.5 py-2 border-t border-neutral-800 bg-neutral-900">
            <div class="flex justify-between text-[11px] text-neutral-300 mb-1">
                <span>{exportProgressLabel || '처리 중...'}</span>
                <span>{exportProgress}%</span>
            </div>
            <div class="h-1 rounded-full bg-neutral-800 overflow-hidden">
                <div class="h-full bg-neutral-100 transition-all duration-150" style="width:{exportProgress}%"></div>
            </div>
        </div>
    {/if}

    {#if toastMsg}
        <div class="fixed bottom-24 left-1/2 -translate-x-1/2 z-[10005] px-3.5 py-2 rounded-full bg-neutral-100 text-neutral-950 text-xs font-medium shadow-lg whitespace-nowrap max-w-[92vw] truncate">
            {toastMsg}
        </div>
    {/if}

    <!-- Unified Clean Bottom Action Bar -->
    <div class="shrink-0 px-3.5 py-2.5 border-t border-neutral-800 bg-neutral-950 space-y-1.5">
        <div class="grid grid-cols-2 gap-1.5 text-xs">
            <button
                type="button"
                disabled={exportBusy || selectedExportItems.length === 0}
                class="py-2 px-3 rounded-md bg-neutral-100 text-neutral-950 font-semibold hover:bg-white disabled:opacity-40 flex items-center justify-center gap-1.5"
                onclick={() => void runExport('html_copy')}
            >
                <CopyIcon size={13} />
                <span>HTML 복사</span>
            </button>
            <button
                type="button"
                disabled={exportBusy || selectedExportItems.length === 0}
                class="py-2 px-3 rounded-md border border-neutral-700 bg-neutral-900 text-neutral-100 font-medium hover:border-neutral-500 disabled:opacity-40 flex items-center justify-center gap-1.5"
                onclick={() => void runExport('html_save')}
            >
                <DownloadIcon size={13} />
                <span>HTML 저장</span>
            </button>
        </div>

        <div class="grid grid-cols-4 gap-1.5 text-[11px]">
            <button
                type="button"
                disabled={exportBusy || selectedExportItems.length === 0}
                class="py-1.5 px-1.5 rounded-md border border-neutral-800 bg-neutral-900/60 text-neutral-300 hover:border-neutral-600 disabled:opacity-40 flex items-center justify-center gap-1"
                onclick={() => void runExport('txt_copy')}
            >
                <FileTextIcon size={11} />
                <span>TXT 복사</span>
            </button>
            <button
                type="button"
                disabled={exportBusy || selectedExportItems.length === 0}
                class="py-1.5 px-1.5 rounded-md border border-neutral-800 bg-neutral-900/60 text-neutral-300 hover:border-neutral-600 disabled:opacity-40 flex items-center justify-center gap-1"
                onclick={() => void runExport('txt_save')}
            >
                <DownloadIcon size={11} />
                <span>TXT 저장</span>
            </button>
            <button
                type="button"
                disabled={exportBusy || selectedExportItems.length === 0}
                class="py-1.5 px-1.5 rounded-md border border-neutral-800 bg-neutral-900/60 text-neutral-300 hover:border-neutral-600 disabled:opacity-40 flex items-center justify-center gap-1"
                onclick={() => void runExport('png_copy')}
            >
                <ImageIcon size={11} />
                <span>PNG 복사</span>
            </button>
            <button
                type="button"
                disabled={exportBusy || selectedExportItems.length === 0}
                class="py-1.5 px-1.5 rounded-md border border-neutral-800 bg-neutral-900/60 text-neutral-300 hover:border-neutral-600 disabled:opacity-40 flex items-center justify-center gap-1"
                onclick={() => void runExport('png_save')}
            >
                <DownloadIcon size={11} />
                <span>PNG 저장</span>
            </button>
        </div>
    </div>
</div>
