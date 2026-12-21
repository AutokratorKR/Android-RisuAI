<script lang="ts">
    import { onDestroy, onMount, tick } from 'svelte';
    import { fade, fly } from 'svelte/transition';
    import { cubicOut } from 'svelte/easing';
    import {
        ArrowDownAZIcon,
        ArrowLeftRightIcon,
        ArrowUpDownIcon,
        CheckIcon,
        ChevronLeftIcon,
        ChevronRightIcon,
        CopyIcon,
        DownloadIcon,
        PencilIcon,
        RefreshCwIcon,
        SearchIcon,
        XIcon,
    } from '@lucide/svelte';
    import {
        assetViewerStore,
        closeAssetViewer,
        moveAssetInViewer,
        renameAssetInViewer,
        replaceAssetInViewer,
        sortAssetsInViewer,
        type AssetSortMode,
    } from 'src/ts/gui/assetViewerStore.svelte';
    import { downloadFile, getFileSrc, readImage } from 'src/ts/globalApi.svelte';
    import { alertInput, alertNormal } from 'src/ts/alert';
    import { language } from 'src/lang';

    let searchQuery = $state('');
    let activeIdx = $state(assetViewerStore.initialIndex ?? -1);
    let resolvedUrlMap = $state<Record<string, string>>({});
    let carouselEl: HTMLDivElement | null = $state(null);
    let scrollRaf = 0;
    // Lock scroll-listener feedback while jumping programmatically so it never overwrites activeIdx
    let ignoreScrollUntil = 0;
    // Position carousel ONCE on lightbox open (never hijack scrollLeft mid-swipe when activeIdx updates!)
    let lightboxPositioned = false;

    // Gallery reorder mode & sort menu
    let reorderMode = $state(false);
    let replacingAsset = $state(false);
    let galleryToast = $state('');
    let galleryToastTimer: ReturnType<typeof setTimeout> | null = null;

    // Inline asset rename state & feedback inside preview lightbox
    let editingName = $state(false);
    let editNameDraft = $state('');
    let renameInputEl: HTMLInputElement | null = $state(null);
    let justRenamed = $state(false);
    let toastMessage = $state('');
    let renamePulseTimer: ReturnType<typeof setTimeout> | null = null;
    let toastTimer: ReturnType<typeof setTimeout> | null = null;

    function showLightboxToast(msg: string) {
        toastMessage = msg;
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
            toastMessage = '';
            toastTimer = null;
        }, 1800);
    }

    function showGalleryToast(msg: string) {
        galleryToast = msg;
        if (galleryToastTimer) clearTimeout(galleryToastTimer);
        galleryToastTimer = setTimeout(() => {
            galleryToast = '';
            galleryToastTimer = null;
        }, 1800);
    }

    $effect(() => {
        const items = assetViewerStore.items;
        let cancelled = false;
        for (const item of items) {
            if (!item.path || resolvedUrlMap[item.path]) continue;
            const path = item.path;
            getFileSrc(path).then((src) => {
                if (!cancelled && src) {
                    resolvedUrlMap[path] = src;
                }
            }).catch(() => {});
        }

        return () => {
            cancelled = true;
        };
    });

    let filteredItems = $derived.by(() => {
        const q = searchQuery.trim().toLowerCase();
        const mapped = assetViewerStore.items.map((item, origIndex) => ({
            ...item,
            origIndex,
        }));
        return q ? mapped.filter((it) => it.name.toLowerCase().includes(q)) : mapped;
    });

    let activeItem = $derived(
        activeIdx >= 0 && activeIdx < filteredItems.length ? filteredItems[activeIdx] : null
    );
    let hasPrev = $derived(activeIdx > 0);
    let hasNext = $derived(activeIdx >= 0 && activeIdx < filteredItems.length - 1);

    function openLightboxAt(idx: number) {
        if (idx < 0 || idx >= filteredItems.length) return;
        editingName = false;
        lightboxPositioned = false;
        ignoreScrollUntil = performance.now() + 400;
        activeIdx = idx;
    }

    function closeLightbox() {
        editingName = false;
        lightboxPositioned = false;
        activeIdx = -1;
    }

    function scrollToSlide(index: number, smooth = true) {
        if (!carouselEl || index < 0 || index >= filteredItems.length) return;
        editingName = false;
        activeIdx = index;
        ignoreScrollUntil = performance.now() + (smooth ? 480 : 220);
        const left = index * carouselEl.clientWidth;
        if (smooth && typeof carouselEl.scrollTo === 'function') {
            carouselEl.scrollTo({ left, behavior: 'smooth' });
        } else {
            carouselEl.scrollLeft = left;
        }
    }

    function stepSlide(delta: number) {
        scrollToSlide(activeIdx + delta, true);
    }

    function handleCarouselScroll() {
        if (performance.now() < ignoreScrollUntil) return;
        if (scrollRaf) return;
        scrollRaf = requestAnimationFrame(() => {
            scrollRaf = 0;
            if (performance.now() < ignoreScrollUntil) return;
            if (!carouselEl || !carouselEl.clientWidth) return;
            const next = Math.round(carouselEl.scrollLeft / carouselEl.clientWidth);
            if (next >= 0 && next < filteredItems.length && next !== activeIdx) {
                editingName = false;
                activeIdx = next;
            }
        });
    }

    // Position carousel ONCE when lightbox opens (never snap scrollLeft during user touch swipes!)
    $effect(() => {
        if (activeIdx < 0 || !carouselEl) {
            lightboxPositioned = false;
            return;
        }
        if (lightboxPositioned) {
            return;
        }
        lightboxPositioned = true;
        const targetIdx = activeIdx;
        ignoreScrollUntil = performance.now() + 300;
        tick().then(() => {
            requestAnimationFrame(() => {
                if (carouselEl && carouselEl.clientWidth > 0) {
                    carouselEl.scrollLeft = targetIdx * carouselEl.clientWidth;
                }
            });
        });
    });

    function startRename() {
        if (!activeItem || !assetViewerStore.onRename) return;
        editNameDraft = activeItem.name;
        editingName = true;
        tick().then(() => {
            renameInputEl?.focus();
            renameInputEl?.select();
        });
    }

    function commitRename() {
        if (!activeItem) {
            editingName = false;
            return;
        }
        const trimmed = editNameDraft.trim();
        if (trimmed && trimmed !== activeItem.name) {
            renameAssetInViewer(activeItem.origIndex, trimmed);
            justRenamed = true;
            if (renamePulseTimer) clearTimeout(renamePulseTimer);
            renamePulseTimer = setTimeout(() => {
                justRenamed = false;
                renamePulseTimer = null;
            }, 750);
            showLightboxToast(`이름 변경됨: ${trimmed}`);
        }
        editingName = false;
    }

    function cancelRename() {
        editingName = false;
    }

    async function handleReplaceAsset(origIndex: number, fromLightbox = false) {
        if (replacingAsset || !assetViewerStore.onReplace) return;
        replacingAsset = true;
        try {
            const updated = await replaceAssetInViewer(origIndex);
            if (updated) {
                const src = await getFileSrc(updated.path);
                if (src) {
                    resolvedUrlMap[updated.path] = src;
                }
                if (fromLightbox) {
                    showLightboxToast('에셋이 교체되었습니다.');
                } else {
                    showGalleryToast(`"${updated.name}" 에셋이 교체되었습니다.`);
                }
            }
        } finally {
            replacingAsset = false;
        }
    }

    function handleMoveInGallery(fromOrigIndex: number, toOrigIndex: number) {
        if (!assetViewerStore.onMove || searchQuery.trim()) return;
        if (toOrigIndex < 0 || toOrigIndex >= assetViewerStore.items.length || fromOrigIndex === toOrigIndex) return;
        moveAssetInViewer(fromOrigIndex, toOrigIndex);
        showGalleryToast(`위치 이동: #${fromOrigIndex + 1} → #${toOrigIndex + 1}`);
    }

    async function handlePromptMove(fromOrigIndex: number, fromLightbox = false) {
        if (!assetViewerStore.onMove || searchQuery.trim()) return;
        const total = assetViewerStore.items.length;
        if (total <= 1) return;
        const input = await alertInput(`이동할 위치 번호를 입력하세요 (1 ~ ${total})`, [], String(fromOrigIndex + 1));
        if (!input) return;
        const targetNum = parseInt(input.trim(), 10);
        if (Number.isNaN(targetNum)) return;
        const targetIdx = Math.max(0, Math.min(total - 1, targetNum - 1));
        if (targetIdx === fromOrigIndex) return;
        const nextIdx = moveAssetInViewer(fromOrigIndex, targetIdx);
        if (fromLightbox) {
            lightboxPositioned = false;
            activeIdx = nextIdx;
            showLightboxToast(`위치 이동: #${fromOrigIndex + 1} → #${nextIdx + 1}`);
        } else {
            showGalleryToast(`위치 이동: #${fromOrigIndex + 1} → #${nextIdx + 1}`);
        }
    }

    function handleMoveInLightbox(delta: -1 | 1) {
        if (!activeItem || !assetViewerStore.onMove || searchQuery.trim()) return;
        const target = activeIdx + delta;
        if (target < 0 || target >= filteredItems.length) return;
        const nextIdx = moveAssetInViewer(activeItem.origIndex, target);
        lightboxPositioned = false;
        activeIdx = nextIdx;
        showLightboxToast(`위치 이동: #${nextIdx + 1} / ${assetViewerStore.items.length}`);
    }

    function handleSortChange(mode: AssetSortMode) {
        if (!assetViewerStore.onSort) return;
        sortAssetsInViewer(mode);
        const labels: Record<AssetSortMode, string> = {
            'name-asc': '이름순 (A→Z) 정렬됨',
            'name-desc': '이름 역순 (Z→A) 정렬됨',
            'ext-asc': '확장자순 정렬됨',
            reverse: '순서가 뒤집어졌습니다',
        };
        showGalleryToast(labels[mode]);
    }

    async function copyAssetSyntax(name: string) {
        const tag = `{{img::${name}}}`;
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(tag);
            } else {
                const ta = document.createElement('textarea');
                ta.value = tag;
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.focus();
                ta.select();
                document.execCommand('copy');
                document.body.removeChild(ta);
            }
            alertNormal(`${tag} 복사됨`);
        } catch {}
    }

    async function saveAssetToDownloads(item: { name: string; path: string; ext: string }) {
        try {
            const bytes = await readImage(item.path);
            if (!bytes) return;
            const safeBase = (item.name || 'asset').replace(/[\\/:*?"<>|]/g, '_');
            const ext = item.ext || 'png';
            const filename = safeBase.toLowerCase().endsWith(`.${ext}`) ? safeBase : `${safeBase}.${ext}`;
            await downloadFile(filename, bytes);
        } catch {}
    }

    function handleKeydown(e: KeyboardEvent) {
        if (!assetViewerStore.open) return;
        if (editingName) {
            if (e.key === 'Escape') {
                e.preventDefault();
                cancelRename();
            }
            return;
        }
        if (e.key === 'Escape') {
            if (activeIdx >= 0) {
                closeLightbox();
            } else {
                closeAssetViewer();
            }
        } else if (activeIdx >= 0 && e.key === 'ArrowLeft' && hasPrev) {
            stepSlide(-1);
        } else if (activeIdx >= 0 && e.key === 'ArrowRight' && hasNext) {
            stepSlide(1);
        }
    }

    onMount(() => {
        document.addEventListener('keydown', handleKeydown);
    });

    onDestroy(() => {
        if (scrollRaf) cancelAnimationFrame(scrollRaf);
        if (renamePulseTimer) clearTimeout(renamePulseTimer);
        if (toastTimer) clearTimeout(toastTimer);
        if (galleryToastTimer) clearTimeout(galleryToastTimer);
        document.removeEventListener('keydown', handleKeydown);
    });
</script>

<!-- Fullscreen Gallery Overlay -->
<div class="fixed inset-0 z-[950] bg-black/92 text-white flex flex-col w-full h-full">
    <!-- Top Header -->
    <div class="flex items-center gap-2 px-3 py-2.5 border-b border-white/15 bg-black/70 shrink-0">
        <div class="flex flex-col min-w-0 grow">
            <span class="text-sm font-bold truncate">{assetViewerStore.title}</span>
            <span class="text-[11px] text-white/60 tabular-nums">
                {filteredItems.length} / {assetViewerStore.items.length}개 에셋
            </span>
        </div>

        <div class="relative w-36 sm:w-52 shrink-0">
            <SearchIcon size={14} class="absolute left-2.5 top-1/2 -translate-y-1/2 text-white/50 pointer-events-none" />
            <input
                type="text"
                bind:value={searchQuery}
                placeholder={language.search || '검색'}
                class="w-full bg-white/10 border border-white/15 rounded-md pl-8 pr-2 py-1.5 text-xs text-white placeholder:text-white/40 focus:outline-hidden focus:border-blue-400"
            />
        </div>

        <button
            type="button"
            class="p-1.5 rounded-md bg-white/10 hover:bg-white/20 text-white shrink-0 transition-colors"
            title="닫기"
            onclick={closeAssetViewer}
        >
            <XIcon size={18} />
        </button>
    </div>

    <!-- Gallery Sort & Reorder Bar -->
    {#if (assetViewerStore.onSort || assetViewerStore.onMove) && assetViewerStore.items.length > 0}
        <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b border-white/10 bg-black/55 shrink-0 text-[11px]">
            {#if assetViewerStore.onSort}
                <div class="flex flex-wrap items-center gap-1">
                    <span class="text-white/50 flex items-center gap-1 mr-0.5">
                        <ArrowDownAZIcon size={13} />
                        <span>정렬</span>
                    </span>
                    <button
                        type="button"
                        class="px-2 py-1 rounded bg-white/10 hover:bg-white/20 active:scale-95 text-white/90 transition-all"
                        onclick={() => handleSortChange('name-asc')}
                    >
                        이름 ▲
                    </button>
                    <button
                        type="button"
                        class="px-2 py-1 rounded bg-white/10 hover:bg-white/20 active:scale-95 text-white/90 transition-all"
                        onclick={() => handleSortChange('name-desc')}
                    >
                        이름 ▼
                    </button>
                    <button
                        type="button"
                        class="px-2 py-1 rounded bg-white/10 hover:bg-white/20 active:scale-95 text-white/90 transition-all"
                        onclick={() => handleSortChange('ext-asc')}
                    >
                        확장자순
                    </button>
                    <button
                        type="button"
                        class="px-2 py-1 rounded bg-white/10 hover:bg-white/20 active:scale-95 text-white/90 transition-all"
                        onclick={() => handleSortChange('reverse')}
                    >
                        역순
                    </button>
                </div>
            {/if}

            {#if assetViewerStore.onMove || assetViewerStore.onReplace}
                <button
                    type="button"
                    class={`flex items-center gap-1 px-2.5 py-1 rounded border transition-colors ${
                        reorderMode
                            ? 'bg-blue-600 border-blue-400 text-white'
                            : 'bg-white/10 border-white/15 text-white/85 hover:bg-white/20'
                    }`}
                    onclick={() => (reorderMode = !reorderMode)}
                >
                    <ArrowUpDownIcon size={12} />
                    <span>{reorderMode ? '편집 완료' : '위치 · 교체 편집'}</span>
                </button>
            {/if}
        </div>
    {/if}

    {#if galleryToast}
        <div
            class="shrink-0 bg-emerald-600/30 border-b border-emerald-400/35 text-emerald-200 text-xs px-3 py-1.5 text-center font-medium"
            in:fly={{ y: -6, duration: 180, easing: cubicOut }}
            out:fade={{ duration: 150 }}
        >
            {galleryToast}
        </div>
    {/if}

    <!-- Gallery Grid -->
    <div class="flex-1 min-h-0 overflow-y-auto p-3">
        {#if filteredItems.length === 0}
            <div class="w-full h-full flex items-center justify-center text-white/50 text-sm">
                {language.noData || '표시할 에셋이 없습니다.'}
            </div>
        {:else}
            <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                {#each filteredItems as item, idx (item.rawIndex + ':' + item.path)}
                    {@const imgSrc = resolvedUrlMap[item.path]}
                    <div class="group flex flex-col justify-start items-stretch rounded-lg overflow-hidden border border-white/15 bg-white/5 hover:border-blue-400 transition-colors text-left">
                        <button
                            type="button"
                            class="w-full aspect-square bg-black/50 flex items-start justify-center overflow-hidden relative p-0 border-0 cursor-pointer"
                            onclick={() => openLightboxAt(idx)}
                        >
                            {#if imgSrc}
                                {#if item.isVideo}
                                    <!-- svelte-ignore a11y_media_has_caption -->
                                    <video
                                        src={imgSrc}
                                        class="w-full h-full object-contain object-top"
                                        muted
                                        playsinline
                                        preload="metadata"
                                    ></video>
                                    <span class="absolute top-1.5 right-1.5 text-[10px] px-1.5 py-0.5 rounded bg-black/70 text-white/90 uppercase">
                                        {item.ext}
                                    </span>
                                {:else}
                                    <img
                                        src={imgSrc}
                                        alt={item.name}
                                        loading="lazy"
                                        decoding="async"
                                        class="w-full h-full object-contain object-top"
                                    />
                                {/if}
                            {:else}
                                <span class="text-xs text-white/30 my-auto">...</span>
                            {/if}
                            <span class="absolute top-1.5 left-1.5 text-[10px] px-1.5 py-0.5 rounded bg-black/70 text-white/80 tabular-nums">
                                #{item.origIndex + 1}
                            </span>
                        </button>
                        <div class="px-2 py-1.5 bg-black/40 border-t border-white/10 w-full flex flex-col gap-1.5">
                            <span class="block text-xs text-white/90 truncate">{item.name}</span>
                            {#if reorderMode}
                                <div class="flex items-center justify-between gap-1 pt-0.5">
                                    {#if assetViewerStore.onMove && !searchQuery.trim()}
                                        <div class="flex items-center gap-1">
                                            <button
                                                type="button"
                                                disabled={item.origIndex === 0}
                                                class="p-1 rounded bg-white/10 hover:bg-blue-600/80 disabled:opacity-30 text-white transition-colors"
                                                title="앞으로 이동"
                                                onclick={() => handleMoveInGallery(item.origIndex, item.origIndex - 1)}
                                            >
                                                <ChevronLeftIcon size={13} />
                                            </button>
                                            <button
                                                type="button"
                                                class="px-1.5 py-0.5 rounded bg-white/10 hover:bg-blue-600/80 text-[10px] text-white/90 tabular-nums transition-colors"
                                                title="번호로 위치 이동"
                                                onclick={() => handlePromptMove(item.origIndex, false)}
                                            >
                                                #{item.origIndex + 1}
                                            </button>
                                            <button
                                                type="button"
                                                disabled={item.origIndex >= assetViewerStore.items.length - 1}
                                                class="p-1 rounded bg-white/10 hover:bg-blue-600/80 disabled:opacity-30 text-white transition-colors"
                                                title="뒤로 이동"
                                                onclick={() => handleMoveInGallery(item.origIndex, item.origIndex + 1)}
                                            >
                                                <ChevronRightIcon size={13} />
                                            </button>
                                        </div>
                                    {/if}
                                    {#if assetViewerStore.onReplace}
                                        <button
                                            type="button"
                                            disabled={replacingAsset}
                                            class="flex items-center gap-1 px-1.5 py-1 rounded bg-amber-600/80 hover:bg-amber-500 disabled:opacity-40 text-[10px] text-white transition-colors ml-auto"
                                            title="에셋 파일 교체"
                                            onclick={() => handleReplaceAsset(item.origIndex, false)}
                                        >
                                            <RefreshCwIcon size={11} class={replacingAsset ? 'animate-spin' : ''} />
                                            <span>교체</span>
                                        </button>
                                    {/if}
                                </div>
                            {/if}
                        </div>
                    </div>
                {/each}
            </div>
        {/if}
    </div>
</div>

<!-- Fullscreen Swipe Lightbox when an asset is tapped -->
{#if activeIdx >= 0 && activeItem}
    <div
        class="fixed inset-0 z-[980] bg-black text-white flex flex-col w-full h-full"
        transition:fade={{ duration: 150, easing: cubicOut }}
    >
        <!-- Lightbox Header -->
        <div class="flex items-center justify-between gap-2 px-3 py-2.5 border-b border-white/15 bg-black shrink-0 min-h-[58px]">
            <div class="flex flex-col min-w-0 grow">
                <div class="grid grid-cols-1 items-center min-h-[32px] w-full">
                    {#if editingName}
                        <div
                            class="col-start-1 row-start-1 flex items-center gap-1.5 w-full"
                            in:fly={{ y: -8, duration: 200, easing: cubicOut }}
                            out:fade={{ duration: 110 }}
                        >
                            <input
                                bind:this={renameInputEl}
                                type="text"
                                bind:value={editNameDraft}
                                placeholder="에셋 이름 입력"
                                class="w-full min-w-0 bg-white/15 border border-blue-400 ring-2 ring-blue-400/35 rounded-md px-2.5 py-1 text-sm text-white placeholder:text-white/40 focus:outline-hidden transition-all duration-200"
                                onkeydown={(e) => {
                                    if (e.key === 'Enter') {
                                        e.preventDefault();
                                        commitRename();
                                    } else if (e.key === 'Escape') {
                                        e.preventDefault();
                                        cancelRename();
                                    }
                                }}
                            />
                            <button
                                type="button"
                                class="p-1.5 rounded-md bg-blue-600 hover:bg-blue-500 active:scale-90 text-white shrink-0 transition-all duration-150"
                                title="이름 저장"
                                onclick={commitRename}
                            >
                                <CheckIcon size={15} />
                            </button>
                            <button
                                type="button"
                                class="p-1.5 rounded-md bg-white/10 hover:bg-white/20 active:scale-90 text-white shrink-0 transition-all duration-150"
                                title="취소"
                                onclick={cancelRename}
                            >
                                <XIcon size={15} />
                            </button>
                        </div>
                    {:else}
                        <div
                            class="col-start-1 row-start-1 flex items-center gap-1.5 min-w-0 w-full"
                            in:fly={{ y: 6, duration: 190, easing: cubicOut }}
                            out:fade={{ duration: 100 }}
                        >
                            <span
                                class={`text-sm font-semibold truncate transition-colors duration-500 ${
                                    justRenamed ? 'text-emerald-300' : 'text-white'
                                }`}
                            >
                                {activeItem.name}
                            </span>
                            {#if assetViewerStore.onRename}
                                <button
                                    type="button"
                                    class="p-1 rounded-md bg-white/10 hover:bg-blue-600/80 active:scale-90 text-white/80 hover:text-white shrink-0 transition-all duration-150"
                                    title="에셋 이름 변경"
                                    aria-label="에셋 이름 변경"
                                    onclick={startRename}
                                >
                                    <PencilIcon size={12} />
                                </button>
                            {/if}
                        </div>
                    {/if}
                </div>
                <span class="text-xs text-white/60 tabular-nums">{activeIdx + 1} / {filteredItems.length}</span>
            </div>

            {#if !editingName}
                <div
                    class="flex items-center gap-1 shrink-0"
                    in:fade={{ duration: 180, easing: cubicOut }}
                    out:fade={{ duration: 100 }}
                >
                    {#if assetViewerStore.onMove && !searchQuery.trim() && filteredItems.length > 1}
                        <button
                            type="button"
                            disabled={!hasPrev}
                            class="p-1.5 rounded bg-white/10 hover:bg-blue-600/80 disabled:opacity-30 active:scale-95 text-white transition-all duration-150"
                            title="에셋 순서 앞으로 이동"
                            onclick={() => handleMoveInLightbox(-1)}
                        >
                            <ChevronLeftIcon size={15} />
                        </button>
                        <button
                            type="button"
                            class="p-1.5 rounded bg-white/10 hover:bg-blue-600/80 active:scale-95 text-white transition-all duration-150"
                            title="번호로 위치 이동"
                            onclick={() => handlePromptMove(activeItem.origIndex, true)}
                        >
                            <ArrowLeftRightIcon size={14} />
                        </button>
                        <button
                            type="button"
                            disabled={!hasNext}
                            class="p-1.5 rounded bg-white/10 hover:bg-blue-600/80 disabled:opacity-30 active:scale-95 text-white transition-all duration-150"
                            title="에셋 순서 뒤로 이동"
                            onclick={() => handleMoveInLightbox(1)}
                        >
                            <ChevronRightIcon size={15} />
                        </button>
                    {/if}
                    {#if assetViewerStore.onReplace}
                        <button
                            type="button"
                            disabled={replacingAsset}
                            class="p-1.5 rounded bg-amber-600/80 hover:bg-amber-500 disabled:opacity-40 active:scale-95 text-white transition-all duration-150"
                            title="에셋 파일 교체"
                            onclick={() => handleReplaceAsset(activeItem.origIndex, true)}
                        >
                            <RefreshCwIcon size={15} class={replacingAsset ? 'animate-spin' : ''} />
                        </button>
                    {/if}
                    <button
                        type="button"
                        class="flex items-center gap-1 px-2 py-1.5 rounded bg-white/10 hover:bg-white/20 active:scale-95 text-xs text-white transition-all duration-150"
                        title="이미지 태그 복사"
                        onclick={() => copyAssetSyntax(activeItem.name)}
                    >
                        <CopyIcon size={14} />
                        <span class="hidden sm:inline">태그 복사</span>
                    </button>
                    <button
                        type="button"
                        class="p-1.5 rounded bg-white/10 hover:bg-white/20 active:scale-95 text-white transition-all duration-150"
                        title="다운로드"
                        onclick={() => saveAssetToDownloads(activeItem)}
                    >
                        <DownloadIcon size={16} />
                    </button>
                    <button
                        type="button"
                        class="p-1.5 rounded bg-white/10 hover:bg-white/20 active:scale-95 text-white transition-all duration-150"
                        title="목록으로 돌아가기"
                        onclick={closeLightbox}
                    >
                        <XIcon size={18} />
                    </button>
                </div>
            {/if}
        </div>

        <!-- Swipeable Carousel (opaque slides + isolated GPU layers eliminate ghosting/afterimage) -->
        <div class="relative flex-1 min-h-0 flex items-center bg-black overflow-hidden">
            {#if hasPrev}
                <button
                    type="button"
                    class="absolute left-2 z-20 p-2 rounded-full bg-black/70 hover:bg-black/90 active:scale-90 border border-white/20 text-white transition-all duration-150"
                    title="이전 에셋"
                    onclick={() => stepSlide(-1)}
                >
                    <ChevronLeftIcon size={22} />
                </button>
            {/if}

            <div
                bind:this={carouselEl}
                class="w-full h-full flex overflow-x-auto overflow-y-hidden snap-x snap-mandatory bg-black"
                style="overscroll-behavior-x: contain; -webkit-overflow-scrolling: touch;"
                onscroll={handleCarouselScroll}
            >
                {#each filteredItems as item, idx (item.rawIndex + ':' + item.path)}
                    {@const slideSrc = resolvedUrlMap[item.path]}
                    <div
                        class="w-full h-full shrink-0 snap-center snap-always bg-black flex items-start justify-center px-3 pt-4 pb-12 overflow-y-auto overflow-x-hidden"
                        style="transform: translateZ(0); backface-visibility: hidden;"
                    >
                        {#if Math.abs(idx - activeIdx) <= 2 && slideSrc}
                            {#if item.isVideo}
                                <!-- svelte-ignore a11y_media_has_caption -->
                                <video
                                    src={slideSrc}
                                    controls
                                    playsinline
                                    class="max-w-full max-h-[82vh] object-contain rounded"
                                ></video>
                            {:else}
                                <img
                                    src={slideSrc}
                                    alt={item.name}
                                    decoding="sync"
                                    draggable="false"
                                    class="max-w-full max-h-[82vh] object-contain object-top select-none"
                                />
                            {/if}
                        {/if}
                    </div>
                {/each}
            </div>

            {#if hasNext}
                <button
                    type="button"
                    class="absolute right-2 z-20 p-2 rounded-full bg-black/70 hover:bg-black/90 active:scale-90 border border-white/20 text-white transition-all duration-150"
                    title="다음 에셋"
                    onclick={() => stepSlide(1)}
                >
                    <ChevronRightIcon size={22} />
                </button>
            {/if}

            {#if toastMessage}
                <div
                    class="pointer-events-none fixed bottom-6 left-1/2 -translate-x-1/2 z-30 px-3.5 py-2 rounded-full bg-emerald-600/95 text-white text-xs font-medium shadow-lg border border-emerald-400/40 whitespace-nowrap"
                    in:fly={{ y: 14, duration: 220, easing: cubicOut }}
                    out:fade={{ duration: 180 }}
                >
                    {toastMessage}
                </div>
            {/if}
        </div>
    </div>
{/if}
