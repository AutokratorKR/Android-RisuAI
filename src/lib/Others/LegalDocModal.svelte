<script lang="ts">
    import { XIcon, ExternalLinkIcon } from '@lucide/svelte';
    import {
        LEGAL_DOCUMENTS,
        ORIGINAL_RISU_PATREON_URL,
        ORIGINAL_RISU_PRIVACY_URL,
        ORIGINAL_RISU_TERMS_URL,
        POCKETRISU_GITHUB_URL,
        UPSTREAM_RISU_GITHUB_URL,
        closeLegalDocument,
        legalDocModalStore,
        type LegalDocType,
    } from 'src/ts/legalDocs.svelte';
    import { openURL } from 'src/ts/globalApi.svelte';

    let lang = $state<'ko' | 'en'>(
        typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('ko')
            ? 'ko'
            : 'en'
    );

    const activeContent = $derived(LEGAL_DOCUMENTS[legalDocModalStore.doc][lang]);

    function switchTab(doc: LegalDocType) {
        legalDocModalStore.doc = doc;
    }
</script>

{#if legalDocModalStore.open}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
        class="fixed inset-0 z-[2500] bg-black/75 flex items-center justify-center p-3 sm:p-6"
        onclick={(e) => {
            if (e.target === e.currentTarget) {
                closeLegalDocument();
            }
        }}
    >
        <div
            class="bg-darkbg border border-darkborderc rounded-lg shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden text-textcolor"
            role="dialog"
            aria-modal="true"
            aria-label={activeContent.title}
        >
            <div class="flex items-center justify-between gap-2 px-4 py-3 border-b border-darkborderc bg-bgcolor/60">
                <div class="min-w-0">
                    <h2 class="text-base sm:text-lg font-bold truncate">{activeContent.title}</h2>
                    <p class="text-xs text-textcolor2 mt-0.5 truncate">{activeContent.subtitle}</p>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                    <button
                        type="button"
                        class="px-2 py-1 text-xs rounded border border-darkborderc hover:bg-selected transition-colors"
                        class:bg-selected={lang === 'ko'}
                        onclick={() => (lang = 'ko')}
                    >
                        한국어
                    </button>
                    <button
                        type="button"
                        class="px-2 py-1 text-xs rounded border border-darkborderc hover:bg-selected transition-colors"
                        class:bg-selected={lang === 'en'}
                        onclick={() => (lang = 'en')}
                    >
                        EN
                    </button>
                    <button
                        type="button"
                        class="p-1.5 rounded hover:bg-selected text-textcolor2 hover:text-textcolor transition-colors"
                        onclick={closeLegalDocument}
                        aria-label="Close"
                    >
                        <XIcon size={18} />
                    </button>
                </div>
            </div>

            <div class="flex gap-1 px-4 pt-2.5 pb-2 border-b border-darkborderc bg-darkbg text-xs sm:text-sm">
                <button
                    type="button"
                    class="px-3 py-1.5 rounded-md border border-darkborderc transition-colors"
                    class:bg-selected={legalDocModalStore.doc === 'terms'}
                    onclick={() => switchTab('terms')}
                >
                    {lang === 'ko' ? '이용약관' : 'Terms'}
                </button>
                <button
                    type="button"
                    class="px-3 py-1.5 rounded-md border border-darkborderc transition-colors"
                    class:bg-selected={legalDocModalStore.doc === 'privacy'}
                    onclick={() => switchTab('privacy')}
                >
                    {lang === 'ko' ? '개인정보 처리방침' : 'Privacy'}
                </button>
                <button
                    type="button"
                    class="px-3 py-1.5 rounded-md border border-darkborderc transition-colors"
                    class:bg-selected={legalDocModalStore.doc === 'license'}
                    onclick={() => switchTab('license')}
                >
                    {lang === 'ko' ? '라이선스 · 출처' : 'License & Credits'}
                </button>
            </div>

            <div class="flex-1 overflow-y-auto px-4 py-4 space-y-4 text-sm leading-relaxed">
                {#each activeContent.sections as section}
                    <section class="space-y-1.5">
                        <h3 class="font-semibold text-textcolor text-sm sm:text-base">{section.heading}</h3>
                        {#each section.paragraphs as para}
                            <p class="text-textcolor2 whitespace-pre-line">{para}</p>
                        {/each}
                    </section>
                {/each}

                <div class="mt-4 pt-3 border-t border-darkborderc flex flex-wrap gap-2 text-xs">
                    <button
                        type="button"
                        class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-darkborderc text-textcolor2 hover:text-textcolor hover:bg-selected transition-colors"
                        onclick={() => openURL(ORIGINAL_RISU_TERMS_URL)}
                    >
                        <span>{lang === 'ko' ? '원본 RisuAI 약관' : 'Original RisuAI Terms'}</span>
                        <ExternalLinkIcon size={12} />
                    </button>
                    <button
                        type="button"
                        class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-darkborderc text-textcolor2 hover:text-textcolor hover:bg-selected transition-colors"
                        onclick={() => openURL(ORIGINAL_RISU_PRIVACY_URL)}
                    >
                        <span>{lang === 'ko' ? '원본 RisuAI 개인정보방침' : 'Original RisuAI Privacy'}</span>
                        <ExternalLinkIcon size={12} />
                    </button>
                    <button
                        type="button"
                        class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-darkborderc text-textcolor2 hover:text-textcolor hover:bg-selected transition-colors"
                        onclick={() => openURL(UPSTREAM_RISU_GITHUB_URL)}
                    >
                        <span>Original RisuAI GitHub</span>
                        <ExternalLinkIcon size={12} />
                    </button>
                    <button
                        type="button"
                        class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-darkborderc text-textcolor2 hover:text-textcolor hover:bg-selected transition-colors"
                        onclick={() => openURL(POCKETRISU_GITHUB_URL)}
                    >
                        <span>PocketRisu GitHub</span>
                        <ExternalLinkIcon size={12} />
                    </button>
                    <button
                        type="button"
                        class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-darkborderc text-textcolor2 hover:text-textcolor hover:bg-selected transition-colors"
                        onclick={() => openURL(ORIGINAL_RISU_PATREON_URL)}
                    >
                        <span>{lang === 'ko' ? '원작자 RisuAI 후원' : 'Support Original RisuAI'}</span>
                        <ExternalLinkIcon size={12} />
                    </button>
                </div>
            </div>

            <div class="px-4 py-3 border-t border-darkborderc flex justify-end bg-bgcolor/40">
                <button
                    type="button"
                    class="px-4 py-1.5 rounded-md bg-selected text-textcolor text-sm font-medium hover:opacity-90 transition-opacity"
                    onclick={closeLegalDocument}
                >
                    {lang === 'ko' ? '닫기' : 'Close'}
                </button>
            </div>
        </div>
    </div>
{/if}
