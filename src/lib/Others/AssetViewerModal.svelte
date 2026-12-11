<script lang="ts">
    import { onDestroy, onMount, tick } from 'svelte';
    import {
        ChevronLeftIcon,
        ChevronRightIcon,
        CopyIcon,
        DownloadIcon,
        SearchIcon,
        XIcon,
    } from '@lucide/svelte';
    import { assetViewerStore, closeAssetViewer } from 'src/ts/gui/assetViewerStore.svelte';
    import { downloadFile, getFileSrc, readImage } from 'src/ts/globalApi.svelte';
    import { alertNormal } from 'src/ts/alert';
    import { language } from 'src/lang';

    let searchQuery = $state('');
    let activeIdx = $state(assetViewerStore.initialIndex ?? -1);
    let resolvedUrls = $state<string[]>([]);
    let carouselEl: HTMLDivElement | null = $state(null);
    let scrollRaf = 0;

    $effect(() => {
        const items = assetViewerStore.items;
        const nextUrls = new Array<string>(items.length).fill('');
        resolvedUrls = nextUrls;

        let cancelled = false;
        items.forEach((item, idx) => {
            getFileSrc(item.path).then((src) => {
                if (!cancelled && src) {
                    resolvedUrls[idx] = src;
                }
            }).catch(() => {});
        });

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

    function scrollToSlide(index: number) {
        if (!carouselEl || index < 0 || index >= filteredItems.length) return;
        activeIdx = index;
        carouselEl.scrollLeft = index * carouselEl.clientWidth;
    }

    function stepSlide(delta: number) {
        scrollToSlide(activeIdx + delta);
    }

    function handleCarouselScroll() {
        if (scrollRaf) return;
        scrollRaf = requestAnimationFrame(() => {
            scrollRaf = 0;
            if (!carouselEl || !carouselEl.clientWidth) return;
            const next = Math.round(carouselEl.scrollLeft / carouselEl.clientWidth);
            if (next >= 0 && next < filteredItems.length && next !== activeIdx) {
                activeIdx = next;
            }
        });
    }

    $effect(() => {
        if (activeIdx >= 0 && carouselEl) {
            const targetIdx = activeIdx;
            tick().then(() => {
                if (carouselEl && carouselEl.clientWidth > 0) {
                    const expected = targetIdx * carouselEl.clientWidth;
                    if (Math.abs(carouselEl.scrollLeft - expected) > 4) {
                        carouselEl.scrollLeft = expected;
                    }
                }
            });
        }
    });

    async function copyAssetSyntax(name: string) {
        const tag = `{{img::${name}}}`;
        try {
            await navigator.clipboard.writeText(tag);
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
        if (e.key === 'Escape') {
            if (activeIdx >= 0) {
                activeIdx = -1;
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

    <!-- Gallery Grid -->
    <div class="flex-1 min-h-0 overflow-y-auto p-3">
        {#if filteredItems.length === 0}
            <div class="w-full h-full flex items-center justify-center text-white/50 text-sm">
                {language.noData || '표시할 에셋이 없습니다.'}
            </div>
        {:else}
            <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                {#each filteredItems as item, idx (item.origIndex)}
                    <button
                        type="button"
                        class="group flex flex-col justify-start items-stretch rounded-lg overflow-hidden border border-white/15 bg-white/5 hover:border-blue-400 transition-colors text-left"
                        onclick={() => (activeIdx = idx)}
                    >
                        <div class="w-full aspect-square bg-black/50 flex items-start justify-center overflow-hidden relative">
                            {#if resolvedUrls[item.origIndex]}
                                {#if item.isVideo}
                                    <!-- svelte-ignore a11y_media_has_caption -->
                                    <video
                                        src={resolvedUrls[item.origIndex]}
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
                                        src={resolvedUrls[item.origIndex]}
                                        alt={item.name}
                                        loading="lazy"
                                        decoding="async"
                                        class="w-full h-full object-contain object-top"
                                    />
                                {/if}
                            {:else}
                                <span class="text-xs text-white/30 my-auto">...</span>
                            {/if}
                        </div>
                        <div class="px-2 py-1.5 bg-black/40 border-t border-white/10 w-full">
                            <span class="block text-xs text-white/90 truncate">{item.name}</span>
                        </div>
                    </button>
                {/each}
            </div>
        {/if}
    </div>
</div>

<!-- Fullscreen Swipe Lightbox when an asset is tapped -->
{#if activeIdx >= 0 && activeItem}
    <div class="fixed inset-0 z-[980] bg-black/97 text-white flex flex-col w-full h-full">
        <!-- Lightbox Header -->
        <div class="flex items-center justify-between gap-2 px-3 py-2.5 border-b border-white/15 bg-black/80 shrink-0">
            <div class="flex flex-col min-w-0 grow">
                <span class="text-sm font-semibold truncate">{activeItem.name}</span>
                <span class="text-xs text-white/60 tabular-nums">{activeIdx + 1} / {filteredItems.length}</span>
            </div>

            <div class="flex items-center gap-1.5 shrink-0">
                <button
                    type="button"
                    class="flex items-center gap-1 px-2.5 py-1.5 rounded bg-white/10 hover:bg-white/20 text-xs text-white"
                    title="이미지 태그 복사"
                    onclick={() => copyAssetSyntax(activeItem.name)}
                >
                    <CopyIcon size={14} />
                    <span class="hidden sm:inline">태그 복사</span>
                </button>
                <button
                    type="button"
                    class="p-1.5 rounded bg-white/10 hover:bg-white/20 text-white"
                    title="다운로드"
                    onclick={() => saveAssetToDownloads(activeItem)}
                >
                    <DownloadIcon size={16} />
                </button>
                <button
                    type="button"
                    class="p-1.5 rounded bg-white/10 hover:bg-white/20 text-white"
                    title="목록으로 돌아가기"
                    onclick={() => (activeIdx = -1)}
                >
                    <XIcon size={18} />
                </button>
            </div>
        </div>

        <!-- Swipeable Carousel -->
        <div class="relative flex-1 min-h-0 flex items-center">
            {#if hasPrev}
                <button
                    type="button"
                    class="absolute left-2 z-20 p-2 rounded-full bg-black/60 hover:bg-black/85 border border-white/20 text-white"
                    title="이전 에셋"
                    onclick={() => stepSlide(-1)}
                >
                    <ChevronLeftIcon size={22} />
                </button>
            {/if}

            <div
                bind:this={carouselEl}
                class="w-full h-full flex overflow-x-auto snap-x snap-mandatory scroll-smooth"
                onscroll={handleCarouselScroll}
            >
                {#each filteredItems as item, idx (item.origIndex)}
                    <div class="w-full h-full shrink-0 snap-center flex items-start justify-center px-3 pt-4 pb-12 overflow-y-auto">
                        {#if Math.abs(idx - activeIdx) <= 1 && resolvedUrls[item.origIndex]}
                            {#if item.isVideo}
                                <!-- svelte-ignore a11y_media_has_caption -->
                                <video
                                    src={resolvedUrls[item.origIndex]}
                                    controls
                                    playsinline
                                    class="max-w-full max-h-[82vh] object-contain rounded"
                                ></video>
                            {:else}
                                <img
                                    src={resolvedUrls[item.origIndex]}
                                    alt={item.name}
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
                    class="absolute right-2 z-20 p-2 rounded-full bg-black/60 hover:bg-black/85 border border-white/20 text-white"
                    title="다음 에셋"
                    onclick={() => stepSlide(1)}
                >
                    <ChevronRightIcon size={22} />
                </button>
            {/if}
        </div>
    </div>
{/if}
