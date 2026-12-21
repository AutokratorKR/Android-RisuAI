<script lang="ts">
    import { onDestroy, onMount } from 'svelte';
    import {
        CheckIcon,
        CopyIcon,
        DownloadIcon,
        EyeIcon,
        FileCodeIcon,
        FileTextIcon,
        ImageIcon,
        LayersIcon,
        ListChecksIcon,
        RefreshCwIcon,
        SlidersHorizontalIcon,
        XIcon,
    } from '@lucide/svelte';
    import { alertError } from 'src/ts/alert';
    import {
        buildHtmlLogPreview,
        buildPlainTextLog,
        buildSplitHtmlParts,
        copySplitHtmlPart,
        exportLogAsHtml,
        exportLogAsPng,
        exportLogAsText,
        saveSplitHtmlPart,
        stripExcludedLogBlocks,
        type HtmlSplitMode,
        type LogExportMessageItem,
        type LogExportOptions,
        type SplitHtmlPart,
    } from 'src/ts/gui/chatLogExporter';
    import { chatLogExportStore, closeChatLogExportModal } from 'src/ts/gui/chatLogExportStore.svelte';

    const targetChar = chatLogExportStore.char;
    const chatName = chatLogExportStore.chatName;
    const firstMessage = chatLogExportStore.firstMessage;
    const allMessages = chatLogExportStore.messages;

    // Initial selection: if caller passed checked indices, use them; otherwise select all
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

    // Main screen toggle: 'select' (설정 · 메시지 선택) vs 'preview' (미리보기) vs 'split' (분할 복사)
    let activeScreen = $state<'select' | 'preview' | 'split'>('select');
    let previewFormat = $state<'html' | 'txt'>('html');
    let htmlPreviewKind = $state<'inline' | 'file'>('inline');

    // Selection helpers inside export window
    let rangeStart = $state(1);
    let rangeEnd = $state(Math.max(1, allMessages.length));
    let filterQuery = $state('');

    // Export options
    let includeSpeakerNames = $state(true);
    let includeAvatars = $state(true);
    let includeCustomCss = $state(true);
    let stripHtmlForText = $state(false);
    let htmlSplitMode = $state<HtmlSplitMode>('auto');
    let imageWidthPx = $state(720);
    let pixelRatio = $state(1.5);

    // Split HTML copy parts state
    let splitParts = $state<SplitHtmlPart[]>([]);
    let splitPreferredMode = $state<'copy' | 'copy_code'>('copy');
    let copiedPartNumbers = $state<Set<number>>(new Set());
    let splitKey = $state('');

    // Preview & export state
    let previewHtml = $state('');
    let previewText = $state('');
    let previewLoading = $state(false);
    let previewError = $state('');
    let previewSeq = 0;
    let previewDebounceTimer: ReturnType<typeof setTimeout> | null = null;

    let exportBusy = $state(false);
    let exportProgress = $state(0);
    let exportProgressLabel = $state('');
    let statusToast = $state('');
    let statusTimer: ReturnType<typeof setTimeout> | null = null;

    function showToast(msg: string) {
        statusToast = msg;
        if (statusTimer) clearTimeout(statusTimer);
        statusTimer = setTimeout(() => {
            statusToast = '';
            statusTimer = null;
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
            if (selectedIndices.has(m.index)) {
                out.push(m);
            }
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
        showToast(`#${s} ~ #${e} (${next.size}개) 메시지를 선택했습니다.`);
    }

    function buildExportOptions(onProgress?: (pct: number, label: string) => void): LogExportOptions {
        return {
            char: targetChar!,
            chatName,
            messages: selectedExportItems,
            includeSpeakerNames,
            includeAvatars,
            includeCustomCss,
            stripHtmlForText,
            imageWidthPx,
            pixelRatio,
            onProgress,
        };
    }

    async function refreshPreview() {
        if (!targetChar || activeScreen !== 'preview') return;
        const mySeq = ++previewSeq;
        previewError = '';

        if (selectedExportItems.length === 0) {
            previewHtml = '';
            previewText = '';
            previewLoading = false;
            return;
        }

        previewLoading = true;
        try {
            const opts = buildExportOptions();
            if (previewFormat === 'html') {
                const html = await buildHtmlLogPreview(opts, htmlPreviewKind);
                if (mySeq !== previewSeq) return;
                previewHtml = html;
            } else {
                const txt = await buildPlainTextLog(opts);
                if (mySeq !== previewSeq) return;
                previewText = txt;
            }
        } catch (err: any) {
            if (mySeq !== previewSeq) return;
            previewError = err?.message ?? String(err);
        } finally {
            if (mySeq === previewSeq) {
                previewLoading = false;
            }
        }
    }

    function schedulePreviewRefresh() {
        if (activeScreen !== 'preview') return;
        if (previewDebounceTimer) clearTimeout(previewDebounceTimer);
        previewDebounceTimer = setTimeout(() => {
            previewDebounceTimer = null;
            void refreshPreview();
        }, 120);
    }

    $effect(() => {
        if (activeScreen !== 'preview') return;
        void previewFormat;
        void htmlPreviewKind;
        void selectedExportItems;
        void includeSpeakerNames;
        void includeAvatars;
        void includeCustomCss;
        void stripHtmlForText;
        void imageWidthPx;
        schedulePreviewRefresh();
    });

    function currentSplitSignature(): string {
        const ids = selectedExportItems.map((m) => m.index).join(',');
        return `${ids}|${includeSpeakerNames}|${includeAvatars}|${includeCustomCss}|${htmlSplitMode}|${imageWidthPx}`;
    }

    async function prepareSplitParts(autoCopyMode?: 'copy' | 'copy_code') {
        if (exportBusy || !targetChar) return;
        if (selectedExportItems.length === 0) {
            alertError('추출할 메시지를 1개 이상 선택해 주세요.');
            return;
        }
        exportBusy = true;
        exportProgress = 5;
        exportProgressLabel = 'HTML 분할 파트 생성 중...';

        const opts = buildExportOptions((pct, label) => {
            exportProgress = pct;
            exportProgressLabel = label;
        });

        try {
            const parts = await buildSplitHtmlParts(opts, htmlSplitMode);
            if (parts.length === 0) {
                alertError('추출할 메시지 내용이 없습니다.');
                return;
            }
            splitParts = parts;
            splitKey = currentSplitSignature();
            copiedPartNumbers = new Set();
            if (autoCopyMode) {
                splitPreferredMode = autoCopyMode;
            }

            if (autoCopyMode) {
                await copySplitHtmlPart(parts[0], autoCopyMode, chatName);
                copiedPartNumbers = new Set([1]);
                if (parts.length > 1) {
                    activeScreen = 'split';
                    showToast(
                        `총 ${parts.length}개 파트로 분할되었고, 파트 1이 클립보드에 복사되었습니다! 순서대로 복사·붙여넣기 하세요.`
                    );
                } else {
                    showToast(
                        autoCopyMode === 'copy'
                            ? 'HTML 서식(리치)이 클립보드에 복사되었습니다.'
                            : 'HTML 코드가 클립보드에 복사되었습니다.'
                    );
                }
            } else {
                activeScreen = 'split';
                showToast(`총 ${parts.length}개 분할 파트가 준비되었습니다.`);
            }
            exportProgress = 100;
            exportProgressLabel = '완료!';
        } catch (err: any) {
            console.error('[ChatLogExportModal] split build failed:', err);
            alertError(`HTML 분할 실패: ${err?.message ?? String(err)}`);
        } finally {
            exportBusy = false;
        }
    }

    async function handleCopyPart(part: SplitHtmlPart, mode: 'copy' | 'copy_code') {
        if (exportBusy) return;
        exportBusy = true;
        exportProgress = 60;
        exportProgressLabel = `파트 ${part.partNumber}/${part.totalParts} 복사 중...`;
        try {
            await copySplitHtmlPart(part, mode, chatName);
            const next = new Set(copiedPartNumbers);
            next.add(part.partNumber);
            copiedPartNumbers = next;
            splitPreferredMode = mode;
            showToast(
                `파트 ${part.partNumber}/${part.totalParts} (${part.turnLabel}) ${mode === 'copy' ? '서식' : 'HTML 코드'} 복사 완료!`
            );
            exportProgress = 100;
            exportProgressLabel = '완료!';
        } catch (err: any) {
            alertError(`파트 ${part.partNumber} 복사 실패: ${err?.message ?? String(err)}`);
        } finally {
            exportBusy = false;
        }
    }

    async function handleSavePart(part: SplitHtmlPart) {
        if (exportBusy) return;
        exportBusy = true;
        exportProgress = 70;
        exportProgressLabel = `파트 ${part.partNumber}/${part.totalParts} 저장 중...`;
        try {
            await saveSplitHtmlPart(part, chatName);
            showToast(`파트 ${part.partNumber}/${part.totalParts} HTML 파일이 저장되었습니다.`);
            exportProgress = 100;
            exportProgressLabel = '완료!';
        } catch (err: any) {
            alertError(`파트 ${part.partNumber} 저장 실패: ${err?.message ?? String(err)}`);
        } finally {
            exportBusy = false;
        }
    }

    async function handleSaveAllSplitParts() {
        if (exportBusy || splitParts.length === 0) return;
        exportBusy = true;
        try {
            for (let i = 0; i < splitParts.length; i++) {
                const p = splitParts[i];
                exportProgress = Math.round(((i + 1) / splitParts.length) * 100);
                exportProgressLabel = `분할 HTML 저장 중 (${i + 1}/${splitParts.length})...`;
                await saveSplitHtmlPart(p, chatName);
            }
            showToast(`총 ${splitParts.length}개의 분할 HTML 파일이 저장되었습니다.`);
        } catch (err: any) {
            alertError(`분할 HTML 저장 실패: ${err?.message ?? String(err)}`);
        } finally {
            exportBusy = false;
        }
    }

    async function runExport(format: 'txt' | 'html' | 'png', mode: 'copy' | 'copy_code' | 'save') {
        if (exportBusy || !targetChar) return;
        if (selectedExportItems.length === 0) {
            alertError('추출할 메시지를 1개 이상 선택해 주세요.');
            return;
        }

        if (format === 'html' && (mode === 'copy' || mode === 'copy_code')) {
            await prepareSplitParts(mode);
            return;
        }

        exportBusy = true;
        exportProgress = 5;
        exportProgressLabel = '준비 중...';

        const opts = buildExportOptions((pct, label) => {
            exportProgress = pct;
            exportProgressLabel = label;
        });

        try {
            if (format === 'txt') {
                const txtMode = mode === 'save' ? 'save' : 'copy';
                await exportLogAsText(opts, txtMode);
                showToast(txtMode === 'copy' ? '텍스트 로그가 클립보드에 복사되었습니다.' : 'TXT 로그 파일이 저장되었습니다.');
            } else if (format === 'html') {
                await exportLogAsHtml(opts, 'save', htmlSplitMode);
                showToast('에셋 포함 HTML 로그가 저장되었습니다.');
            } else {
                const pngMode = mode === 'save' ? 'save' : 'copy';
                const res = await exportLogAsPng(opts, pngMode);
                if (pngMode === 'copy') {
                    showToast('PNG 이미지가 클립보드에 복사되었습니다.');
                } else if (res.partCount > 1) {
                    showToast(`긴 로그가 ${res.partCount}장의 PNG 파일로 분할 저장되었습니다.`);
                } else {
                    showToast('PNG 로그 이미지가 저장되었습니다.');
                }
            }
            exportProgress = 100;
            exportProgressLabel = '완료!';
        } catch (err: any) {
            console.error('[ChatLogExportModal] export failed:', err);
            alertError(`로그 추출 실패: ${err?.message ?? String(err)}`);
        } finally {
            exportBusy = false;
        }
    }

    function summarizeText(raw: string): string {
        const cleaned = stripExcludedLogBlocks(raw ?? '');
        const flat = cleaned.replace(/\s+/g, ' ').trim();
        if (!flat) return '(LBDATA 제외 후 빈 메시지)';
        return flat.length > 130 ? flat.slice(0, 130) + '…' : flat;
    }

    function onKeydown(e: KeyboardEvent) {
        if (e.key === 'Escape' && !exportBusy) {
            closeChatLogExportModal();
        }
    }

    onMount(() => {
        window.addEventListener('keydown', onKeydown);
    });

    onDestroy(() => {
        window.removeEventListener('keydown', onKeydown);
        if (statusTimer) clearTimeout(statusTimer);
        if (previewDebounceTimer) clearTimeout(previewDebounceTimer);
    });
</script>

<div class="fixed inset-0 z-[975] bg-[#0e1117] text-[#e6eaf2] flex flex-col overflow-hidden">
    <!-- Top Header with Screen Switcher -->
    <header class="shrink-0 bg-[#171b24] border-b border-emerald-500/30 px-3 py-2 flex items-center justify-between gap-2">
        <div class="min-w-0 flex items-center gap-2">
            <DownloadIcon size={16} class="text-emerald-400 shrink-0" />
            <div class="min-w-0">
                <div class="text-sm font-bold text-emerald-300 truncate">
                    로그 추출기
                    <span class="text-xs font-normal text-[#9aa4b6]">· {chatName}</span>
                </div>
            </div>
            <span class="shrink-0 text-[11px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-200 border border-emerald-400/30">
                {selectedExportItems.length}개 선택
            </span>
        </div>

        <div class="shrink-0 flex items-center gap-1.5">
            <button
                type="button"
                class={`px-2.5 py-1.5 rounded text-xs font-semibold flex items-center gap-1 transition-colors ${activeScreen === 'preview' ? 'bg-blue-600 text-white' : 'bg-emerald-600 text-white hover:bg-emerald-500'}`}
                onclick={() => {
                    activeScreen = activeScreen === 'select' ? 'preview' : 'select';
                }}
            >
                {#if activeScreen === 'select'}
                    <EyeIcon size={14} />
                    <span>미리보기</span>
                {:else}
                    <ListChecksIcon size={14} />
                    <span>메시지 선택</span>
                {/if}
            </button>
            <button
                type="button"
                class="p-1.5 rounded bg-white/5 hover:bg-red-500/30 text-[#cbd5e1]"
                title="추출 창 닫기"
                onclick={closeChatLogExportModal}
            >
                <XIcon size={16} />
            </button>
        </div>
    </header>

    <!-- Mode Tab Strip -->
    <div class="shrink-0 bg-[#131720] border-b border-white/10 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-1.5">
            <button
                type="button"
                class={`px-2.5 py-1 rounded text-xs font-medium flex items-center gap-1 transition-colors ${activeScreen === 'select' ? 'bg-white/15 text-white' : 'text-[#9aa4b6] hover:text-white'}`}
                onclick={() => (activeScreen = 'select')}
            >
                <SlidersHorizontalIcon size={13} />
                <span>설정·선택</span>
            </button>
            <button
                type="button"
                class={`px-2.5 py-1 rounded text-xs font-medium flex items-center gap-1 transition-colors ${activeScreen === 'preview' ? 'bg-emerald-600 text-white' : 'text-[#9aa4b6] hover:text-white'}`}
                onclick={() => (activeScreen = 'preview')}
            >
                <EyeIcon size={13} />
                <span>미리보기</span>
            </button>
            <button
                type="button"
                class={`px-2.5 py-1 rounded text-xs font-medium flex items-center gap-1 transition-colors ${activeScreen === 'split' ? 'bg-amber-600 text-white' : 'text-[#9aa4b6] hover:text-white'}`}
                onclick={() => {
                    if (splitParts.length > 0 && splitKey === currentSplitSignature()) {
                        activeScreen = 'split';
                    } else {
                        void prepareSplitParts();
                    }
                }}
            >
                <LayersIcon size={13} />
                <span>분할 복사{#if splitParts.length > 0 && splitKey === currentSplitSignature()} ({splitParts.length}){/if}</span>
            </button>
        </div>

        {#if activeScreen === 'preview'}
            <div class="flex items-center gap-1 flex-wrap">
                <button
                    type="button"
                    class={`px-2 py-1 rounded text-[11px] font-medium ${previewFormat === 'html' && htmlPreviewKind === 'inline' ? 'bg-amber-600 text-white' : 'bg-white/5 text-[#9aa4b6]'}`}
                    onclick={() => {
                        previewFormat = 'html';
                        htmlPreviewKind = 'inline';
                    }}
                >
                    복사 결과
                </button>
                <button
                    type="button"
                    class={`px-2 py-1 rounded text-[11px] font-medium ${previewFormat === 'html' && htmlPreviewKind === 'file' ? 'bg-emerald-600 text-white' : 'bg-white/5 text-[#9aa4b6]'}`}
                    onclick={() => {
                        previewFormat = 'html';
                        htmlPreviewKind = 'file';
                    }}
                >
                    HTML 파일
                </button>
                <button
                    type="button"
                    class={`px-2 py-1 rounded text-[11px] font-medium ${previewFormat === 'txt' ? 'bg-sky-600 text-white' : 'bg-white/5 text-[#9aa4b6]'}`}
                    onclick={() => (previewFormat = 'txt')}
                >
                    TXT
                </button>
                <button
                    type="button"
                    class="p-1 rounded bg-white/5 hover:bg-white/15 text-[#cbd5e1] disabled:opacity-40"
                    disabled={previewLoading}
                    title="미리보기 새로고침"
                    onclick={() => void refreshPreview()}
                >
                    <RefreshCwIcon size={13} class={previewLoading ? 'animate-spin' : ''} />
                </button>
            </div>
        {/if}
    </div>

    <!-- Status / Export Progress Banner -->
    {#if statusToast}
        <div class="shrink-0 bg-blue-600/25 border-b border-blue-400/30 text-blue-200 text-xs px-3 py-1.5 text-center font-medium">
            {statusToast}
        </div>
    {/if}
    {#if exportBusy}
        <div class="shrink-0 bg-[#121721] border-b border-emerald-500/30 px-3 py-2 space-y-1">
            <div class="flex justify-between text-[11px] text-emerald-300">
                <span>{exportProgressLabel}</span>
                <span>{exportProgress}%</span>
            </div>
            <div class="w-full h-1.5 rounded bg-white/10 overflow-hidden">
                <div class="h-full bg-emerald-500 transition-all duration-150" style:width="{exportProgress}%"></div>
            </div>
        </div>
    {/if}

    <!-- Body: Screen 1 (Settings & Message Selector) OR Screen 2 (Live Preview) -->
    {#if activeScreen === 'select'}
        <div class="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3">
            <!-- Export Options Card -->
            <section class="rounded-lg border border-white/10 bg-[#151a23] p-3 space-y-2.5">
                <div class="flex items-center justify-between gap-2">
                    <span class="text-xs font-bold text-[#e6eaf2]">추출 옵션</span>
                    <span class="text-[11px] px-2 py-0.5 rounded bg-white/5 text-[#9aa4b6]">
                        [LBDATA START ~ END] 자동 제외
                    </span>
                </div>
                <div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[#cbd5e1]">
                    {#if targetChar?.type !== 'group' && firstMessage && firstMessage !== '{{none}}' && firstMessage !== '{{blank}}'}
                        <label class="inline-flex items-center gap-1.5 cursor-pointer">
                            <input type="checkbox" bind:checked={includeFirstMessage} class="accent-emerald-500" />
                            <span>#0 첫 메시지 포함</span>
                        </label>
                    {/if}
                    <label class="inline-flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" bind:checked={includeSpeakerNames} class="accent-emerald-500" />
                        <span>화자 이름 표시</span>
                    </label>
                    <label class="inline-flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" bind:checked={includeAvatars} class="accent-emerald-500" />
                        <span>프로필 아이콘</span>
                    </label>
                    <label class="inline-flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" bind:checked={includeCustomCss} class="accent-emerald-500" />
                        <span>커스텀 CSS/백그라운드</span>
                    </label>
                    <label class="inline-flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" bind:checked={stripHtmlForText} class="accent-emerald-500" />
                        <span>TXT 태그 제거(순수 글)</span>
                    </label>
                    <div class="inline-flex items-center gap-1.5">
                        <span class="text-[#9aa4b6]">HTML 분할:</span>
                        <select
                            bind:value={htmlSplitMode}
                            class="bg-[#0d0f13] border border-amber-500/40 rounded px-1.5 py-0.5 text-xs text-amber-200"
                        >
                            <option value="auto">자동 분할 (~260KB, 권장)</option>
                            <option value="1">1턴씩 분할</option>
                            <option value="2">2턴씩 분할</option>
                            <option value="3">3턴씩 분할</option>
                            <option value="5">5턴씩 분할</option>
                            <option value="none">분할 안 함 (1회 복사)</option>
                        </select>
                    </div>
                    <div class="inline-flex items-center gap-1.5">
                        <span class="text-[#9aa4b6]">폭:</span>
                        <select
                            bind:value={imageWidthPx}
                            class="bg-[#0d0f13] border border-white/15 rounded px-1.5 py-0.5 text-xs"
                        >
                            <option value={540}>540px (모바일)</option>
                            <option value={720}>720px (기본)</option>
                            <option value={960}>960px (넓게)</option>
                        </select>
                    </div>
                </div>
            </section>

            <!-- Message Selector Card -->
            <section class="rounded-lg border border-white/10 bg-[#151a23] p-3 space-y-2.5">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <span class="text-xs font-bold text-[#e6eaf2]">
                        메시지 선택 ({selectedIndices.size} / {allMessages.length})
                    </span>
                    <div class="flex flex-wrap items-center gap-1 text-[11px]">
                        <button type="button" class="px-2 py-1 rounded bg-white/10 hover:bg-white/20" onclick={selectAll}>
                            전체 선택
                        </button>
                        <button type="button" class="px-2 py-1 rounded bg-white/10 hover:bg-white/20" onclick={selectNone}>
                            전체 해제
                        </button>
                        <button type="button" class="px-2 py-1 rounded bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30" onclick={() => selectByRole('char')}>
                            봇만
                        </button>
                        <button type="button" class="px-2 py-1 rounded bg-blue-500/20 text-blue-300 hover:bg-blue-500/30" onclick={() => selectByRole('user')}>
                            유저만
                        </button>
                    </div>
                </div>

                <!-- Range Selector + Quick Filter -->
                <div class="flex flex-wrap items-center gap-2 text-xs">
                    <div class="flex items-center gap-1">
                        <span class="text-[#9aa4b6]">범위:</span>
                        <input
                            type="number"
                            min="1"
                            max={Math.max(1, allMessages.length)}
                            bind:value={rangeStart}
                            class="w-16 bg-[#0d0f13] border border-white/15 rounded px-2 py-1 text-xs"
                        />
                        <span>~</span>
                        <input
                            type="number"
                            min="1"
                            max={Math.max(1, allMessages.length)}
                            bind:value={rangeEnd}
                            class="w-16 bg-[#0d0f13] border border-white/15 rounded px-2 py-1 text-xs"
                        />
                        <button
                            type="button"
                            class="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium"
                            onclick={applyRangeSelection}
                        >
                            범위 적용
                        </button>
                    </div>
                    <input
                        type="text"
                        bind:value={filterQuery}
                        placeholder="메시지 필터 (#번호 또는 키워드)..."
                        class="flex-1 min-w-[160px] bg-[#0d0f13] border border-white/15 focus:border-emerald-500 rounded px-2.5 py-1 text-xs outline-none"
                    />
                </div>

                <!-- Checkable Message List -->
                <div class="space-y-1.5 pt-1">
                    {#if filteredList.length === 0}
                        <div class="py-8 text-center text-xs text-[#9aa4b6]">
                            표시할 메시지가 없습니다.
                        </div>
                    {:else}
                        {#each filteredList as msg (msg.index)}
                            {@const checked = selectedIndices.has(msg.index)}
                            <!-- svelte-ignore a11y_click_events_have_key_events -->
                            <!-- svelte-ignore a11y_no_static_element_interactions -->
                            <div
                                class={`flex items-start gap-2.5 p-2.5 rounded-md border cursor-pointer transition-colors ${checked ? 'bg-emerald-500/10 border-emerald-500/40' : 'bg-[#101319] border-white/10 hover:bg-white/5'}`}
                                onclick={() => toggleIndex(msg.index)}
                            >
                                <input
                                    type="checkbox"
                                    checked={checked}
                                    onclick={(e) => e.stopPropagation()}
                                    onchange={() => toggleIndex(msg.index)}
                                    class="mt-0.5 cursor-pointer accent-emerald-500 shrink-0"
                                />
                                <div class="min-w-0 flex-1 space-y-1">
                                    <div class="flex items-center gap-1.5 text-xs">
                                        <span class="font-mono font-bold text-[#e6eaf2]">#{msg.index + 1}</span>
                                        <span
                                            class={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${msg.role === 'user' ? 'bg-blue-500/20 text-blue-300' : 'bg-emerald-500/20 text-emerald-300'}`}
                                        >
                                            {msg.role === 'user' ? '유저' : (msg.name || '봇')}
                                        </span>
                                        <span class="text-[11px] text-[#6c7587] ml-auto">
                                            {(msg.data ?? '').length}자
                                        </span>
                                    </div>
                                    <div class="text-xs text-[#9aa4b6] leading-snug line-clamp-2 break-words">
                                        {summarizeText(msg.data)}
                                    </div>
                                </div>
                            </div>
                        {/each}
                    {/if}
                </div>
            </section>
        </div>
    {:else if activeScreen === 'preview'}
        <!-- Screen 2: Live Preview Viewport -->
        <div class="flex-1 min-h-0 overflow-hidden relative bg-[#0b0d12]">
            {#if previewError}
                <div class="p-6 text-center text-sm text-red-400">
                    미리보기 생성 오류: {previewError}
                </div>
            {:else if selectedExportItems.length === 0}
                <div class="p-8 text-center text-sm text-[#9aa4b6] space-y-3">
                    <div>선택된 메시지가 없습니다.</div>
                    <button
                        type="button"
                        class="px-3 py-1.5 rounded bg-emerald-600 text-white text-xs font-medium"
                        onclick={() => (activeScreen = 'select')}
                    >
                        메시지 선택으로 이동
                    </button>
                </div>
            {:else if previewFormat === 'html'}
                <div class="w-full h-full flex justify-center overflow-auto">
                    <iframe
                        title="로그 추출 HTML/PNG 미리보기"
                        srcdoc={previewHtml}
                        sandbox="allow-same-origin"
                        class="w-full h-full border-0 bg-transparent"
                        style:max-width="{imageWidthPx}px"
                    ></iframe>
                </div>
            {:else}
                <div class="w-full h-full overflow-auto p-3 sm:p-4">
                    <pre class="m-0 whitespace-pre-wrap break-words text-xs sm:text-sm leading-relaxed text-[#e6eaf2] font-mono">{previewText}</pre>
                </div>
            {/if}

            {#if previewLoading}
                <div class="pointer-events-none absolute top-2 right-3 px-2.5 py-1 rounded-full bg-black/75 border border-emerald-400/40 text-[11px] text-emerald-300 flex items-center gap-1.5">
                    <RefreshCwIcon size={12} class="animate-spin" />
                    <span>미리보기 렌더링 중...</span>
                </div>
            {/if}
        </div>
    {:else}
        <!-- Screen 3: Split HTML Copy & Save Panel -->
        <div class="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3">
            <div class="rounded-lg border border-amber-500/30 bg-[#151a23] p-3 space-y-2">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <div class="text-xs font-bold text-amber-300 flex items-center gap-1.5">
                            <LayersIcon size={14} />
                            <span>HTML 분할 복사 ({splitParts.length}개 파트)</span>
                        </div>
                        <div class="text-[11px] text-[#9aa4b6] mt-0.5">
                            안드로이드 클립보드 한도 내에서 에셋 이미지와 서식을 원본 그대로 유지하도록 분할했습니다.
                        </div>
                    </div>
                    <div class="flex flex-wrap items-center gap-1.5">
                        <select
                            bind:value={htmlSplitMode}
                            onchange={() => void prepareSplitParts()}
                            class="bg-[#0d0f13] border border-amber-500/40 rounded px-2 py-1 text-[11px] text-amber-200"
                        >
                            <option value="auto">자동 분할 (~260KB)</option>
                            <option value="1">1턴씩 분할</option>
                            <option value="2">2턴씩 분할</option>
                            <option value="3">3턴씩 분할</option>
                            <option value="5">5턴씩 분할</option>
                            <option value="none">분할 안 함</option>
                        </select>
                        <button
                            type="button"
                            disabled={exportBusy}
                            class="px-2.5 py-1 rounded bg-white/10 hover:bg-white/20 disabled:opacity-40 text-[11px] flex items-center gap-1"
                            onclick={() => void prepareSplitParts()}
                        >
                            <RefreshCwIcon size={11} />
                            <span>다시 분할</span>
                        </button>
                        {#if splitParts.length > 1}
                            <button
                                type="button"
                                disabled={exportBusy}
                                class="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white text-[11px] font-medium flex items-center gap-1"
                                onclick={() => void handleSaveAllSplitParts()}
                            >
                                <DownloadIcon size={11} />
                                <span>분할 파일 전체 저장</span>
                            </button>
                        {/if}
                    </div>
                </div>

                {#if splitKey !== currentSplitSignature() && splitParts.length > 0}
                    <div class="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-400/30 rounded px-2.5 py-1.5">
                        선택한 메시지나 옵션이 변경되었습니다. [다시 분할]을 눌러 최신 파트를 생성하세요.
                    </div>
                {/if}
            </div>

            {#if splitParts.length === 0}
                <div class="py-10 text-center text-xs text-[#9aa4b6] space-y-3">
                    <div>아직 생성된 분할 파트가 없습니다.</div>
                    <button
                        type="button"
                        disabled={exportBusy || selectedExportItems.length === 0}
                        class="px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium"
                        onclick={() => void prepareSplitParts()}
                    >
                        분할 파트 생성하기
                    </button>
                </div>
            {:else}
                <div class="space-y-2">
                    {#each splitParts as part (part.partNumber)}
                        {@const isCopied = copiedPartNumbers.has(part.partNumber)}
                        <div
                            class={`rounded-lg border p-3 space-y-2 transition-colors ${isCopied ? 'bg-emerald-500/10 border-emerald-500/40' : 'bg-[#151a23] border-white/10'}`}
                        >
                            <div class="flex flex-wrap items-center justify-between gap-2">
                                <div class="flex items-center gap-2 min-w-0">
                                    <span class="text-xs font-bold text-amber-300 shrink-0">
                                        파트 {part.partNumber} / {part.totalParts}
                                    </span>
                                    <span class="text-xs font-mono text-[#e6eaf2] truncate">
                                        {part.turnLabel}
                                    </span>
                                    {#if isCopied}
                                        <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/25 text-emerald-300 inline-flex items-center gap-0.5">
                                            <CheckIcon size={10} />
                                            <span>복사됨</span>
                                        </span>
                                    {/if}
                                </div>
                                <div class="flex items-center gap-2 text-[11px] text-[#9aa4b6]">
                                    <span>{part.messageCount}턴</span>
                                    <span>·</span>
                                    <span>이미지 {part.imageCount}개</span>
                                    <span>·</span>
                                    <span class={part.sizeKb > 700 ? 'text-amber-300 font-semibold' : ''}>약 {part.sizeKb.toLocaleString()} KB</span>
                                </div>
                            </div>

                            <div class="grid grid-cols-3 gap-1.5">
                                <button
                                    type="button"
                                    disabled={exportBusy}
                                    class={`py-1.5 rounded text-[11px] font-medium flex items-center justify-center gap-1 disabled:opacity-40 ${splitPreferredMode === 'copy' ? 'bg-amber-500/25 hover:bg-amber-500/35 text-amber-200 border border-amber-400/35' : 'bg-white/10 hover:bg-white/20 text-[#e6eaf2]'}`}
                                    onclick={() => void handleCopyPart(part, 'copy')}
                                >
                                    <CopyIcon size={11} />
                                    <span>서식 복사</span>
                                </button>
                                <button
                                    type="button"
                                    disabled={exportBusy}
                                    class={`py-1.5 rounded text-[11px] font-medium flex items-center justify-center gap-1 disabled:opacity-40 ${splitPreferredMode === 'copy_code' ? 'bg-amber-500/25 hover:bg-amber-500/35 text-amber-200 border border-amber-400/35' : 'bg-white/10 hover:bg-white/20 text-[#e6eaf2]'}`}
                                    onclick={() => void handleCopyPart(part, 'copy_code')}
                                >
                                    <FileCodeIcon size={11} />
                                    <span>코드 복사</span>
                                </button>
                                <button
                                    type="button"
                                    disabled={exportBusy}
                                    class="py-1.5 rounded bg-amber-600/80 hover:bg-amber-500 disabled:opacity-40 text-white text-[11px] font-medium flex items-center justify-center gap-1"
                                    onclick={() => void handleSavePart(part)}
                                >
                                    <DownloadIcon size={11} />
                                    <span>HTML 저장</span>
                                </button>
                            </div>
                        </div>
                    {/each}
                </div>
            {/if}
        </div>
    {/if}

    <!-- Sticky Bottom Action Bar (TXT / PNG + HTML Rich / Code / Save) -->
    <footer class="shrink-0 bg-[#171b24] border-t border-white/10 px-2.5 py-2 space-y-1.5">
        <!-- HTML (Rich Paste / HTML Code / File Save) -->
        <div class="rounded border border-amber-500/25 bg-[#101319] p-1.5 space-y-1">
            <div class="text-[11px] font-semibold text-amber-300 flex items-center justify-center gap-1">
                <FileCodeIcon size={12} />
                <span>HTML (에셋·스타일 포함)</span>
            </div>
            <div class="grid grid-cols-3 gap-1">
                <button
                    type="button"
                    disabled={exportBusy || selectedExportItems.length === 0}
                    class="py-1.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-400/30 disabled:opacity-40 text-[11px] font-medium flex items-center justify-center gap-1"
                    title="아카라이브 기본 에디터·블로그·노트 등에 서식과 이미지를 그대로 붙여넣기"
                    onclick={() => runExport('html', 'copy')}
                >
                    <CopyIcon size={11} />
                    <span>서식 복사</span>
                </button>
                <button
                    type="button"
                    disabled={exportBusy || selectedExportItems.length === 0}
                    class="py-1.5 rounded bg-white/10 hover:bg-white/20 disabled:opacity-40 text-[11px] font-medium flex items-center justify-center gap-1"
                    title="<> HTML 코드 모드·HTML 뷰어에 붙여넣을 HTML 소스 복사"
                    onclick={() => runExport('html', 'copy_code')}
                >
                    <FileCodeIcon size={11} />
                    <span>코드 복사</span>
                </button>
                <button
                    type="button"
                    disabled={exportBusy || selectedExportItems.length === 0}
                    class="py-1.5 rounded bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white text-[11px] font-medium flex items-center justify-center gap-1"
                    onclick={() => runExport('html', 'save')}
                >
                    <DownloadIcon size={11} />
                    <span>파일 저장</span>
                </button>
            </div>
        </div>

        <div class="grid grid-cols-2 gap-1.5 sm:gap-2">
            <!-- TXT -->
            <div class="rounded border border-white/10 bg-[#101319] p-1.5 space-y-1">
                <div class="text-[11px] font-semibold text-sky-300 flex items-center justify-center gap-1">
                    <FileTextIcon size={12} />
                    <span>TXT</span>
                </div>
                <div class="flex gap-1">
                    <button
                        type="button"
                        disabled={exportBusy || selectedExportItems.length === 0}
                        class="flex-1 py-1.5 rounded bg-white/10 hover:bg-white/20 disabled:opacity-40 text-[11px] flex items-center justify-center gap-0.5"
                        onclick={() => runExport('txt', 'copy')}
                    >
                        <CopyIcon size={11} />
                        <span>복사</span>
                    </button>
                    <button
                        type="button"
                        disabled={exportBusy || selectedExportItems.length === 0}
                        class="flex-1 py-1.5 rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white text-[11px] flex items-center justify-center gap-0.5"
                        onclick={() => runExport('txt', 'save')}
                    >
                        <DownloadIcon size={11} />
                        <span>저장</span>
                    </button>
                </div>
            </div>

            <!-- PNG -->
            <div class="rounded border border-white/10 bg-[#101319] p-1.5 space-y-1">
                <div class="text-[11px] font-semibold text-emerald-300 flex items-center justify-center gap-1">
                    <ImageIcon size={12} />
                    <span>PNG</span>
                </div>
                <div class="flex gap-1">
                    <button
                        type="button"
                        disabled={exportBusy || selectedExportItems.length === 0}
                        class="flex-1 py-1.5 rounded bg-white/10 hover:bg-white/20 disabled:opacity-40 text-[11px] flex items-center justify-center gap-0.5"
                        onclick={() => runExport('png', 'copy')}
                    >
                        <CopyIcon size={11} />
                        <span>복사</span>
                    </button>
                    <button
                        type="button"
                        disabled={exportBusy || selectedExportItems.length === 0}
                        class="flex-1 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-[11px] flex items-center justify-center gap-0.5"
                        onclick={() => runExport('png', 'save')}
                    >
                        <DownloadIcon size={11} />
                        <span>저장</span>
                    </button>
                </div>
            </div>
        </div>
    </footer>
</div>
