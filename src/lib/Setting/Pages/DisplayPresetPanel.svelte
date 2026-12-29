<script lang="ts">
    import { onDestroy, onMount } from 'svelte';
    import {
        CopyIcon,
        DownloadIcon,
        FolderUpIcon,
        Maximize2Icon,
        PaletteIcon,
        PencilIcon,
        PlusIcon,
        SlidersHorizontalIcon,
        TrashIcon,
        XIcon,
    } from '@lucide/svelte';
    import { DBState, ReloadGUIPointer } from 'src/ts/stores.svelte';
    import { alertConfirm, alertError } from 'src/ts/alert';
    import { language } from 'src/lang';
    import { fullscreenEditorStore, openFullscreenEditor } from 'src/ts/gui/fullscreenEditorStore.svelte';
    import { updateTextThemeAndCSS } from 'src/ts/gui/colorscheme';
    import {
        addCssPreset,
        addThemePreset,
        deleteCssPreset,
        deleteThemePreset,
        duplicateCssPreset,
        duplicateThemePreset,
        ensureCssPresetsInitialized,
        ensureThemePresetsInitialized,
        exportCssPreset,
        exportThemePreset,
        importCssPreset,
        importThemePreset,
        saveCurrentToActiveCssPreset,
        saveCurrentToActiveThemePreset,
        switchCssPreset,
        switchThemePreset,
    } from 'src/ts/gui/displayPresets';

    let openModal: 'none' | 'theme' | 'css' = $state('none');
    let renameMode = $state(false);
    const THEME_ONLY_KEY = 'risu_theme_preset_only_core';
    let switchThemeOnly = $state((() => {
        try {
            const v = localStorage.getItem(THEME_ONLY_KEY);
            return v === null ? true : v === '1';
        } catch {
            return true;
        }
    })());

    function toggleSwitchThemeOnly(next: boolean) {
        switchThemeOnly = next;
        try { localStorage.setItem(THEME_ONLY_KEY, next ? '1' : '0'); } catch {}
    }

    function handleKeydown(e: KeyboardEvent) {
        if (e.key === 'Escape' && openModal !== 'none' && !fullscreenEditorStore.open) {
            e.preventDefault();
            openModal = 'none';
        }
    }

    onMount(() => {
        ensureThemePresetsInitialized();
        ensureCssPresetsInitialized();
        window.addEventListener('keydown', handleKeydown);
    });

    onDestroy(() => {
        window.removeEventListener('keydown', handleKeydown);
    });

    let activeThemeName = $derived(
        DBState.db.themePresets?.[DBState.db.themePresetsId ?? 0]?.name ?? 'Default'
    );
    let activeCssName = $derived(
        DBState.db.cssPresets?.[DBState.db.cssPresetsId ?? 0]?.name ?? '기본 CSS'
    );

    function openThemeManager() {
        ensureThemePresetsInitialized();
        saveCurrentToActiveThemePreset();
        renameMode = false;
        openModal = 'theme';
    }

    function openCssManager() {
        ensureCssPresetsInitialized();
        saveCurrentToActiveCssPreset();
        renameMode = false;
        openModal = 'css';
    }
</script>

<!-- Preset Quick Selector Banner (PocketRisu-style) -->
<div class="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-4">
    <button
        type="button"
        class="flex items-center justify-between gap-2 px-3 py-2.5 rounded-md border border-darkborderc bg-darkbg/60 hover:bg-selected/40 text-left transition-colors"
        onclick={openThemeManager}
    >
        <div class="flex items-center gap-2 min-w-0">
            <PaletteIcon size={18} class="text-blue-400 shrink-0" />
            <div class="flex flex-col min-w-0">
                <span class="text-xs text-textcolor2">테마 프리셋</span>
                <span class="text-sm font-semibold text-textcolor truncate">{activeThemeName}</span>
            </div>
        </div>
        <span class="text-xs px-2 py-1 rounded bg-darkbutton text-textcolor shrink-0">관리</span>
    </button>

    <button
        type="button"
        class="flex items-center justify-between gap-2 px-3 py-2.5 rounded-md border border-darkborderc bg-darkbg/60 hover:bg-selected/40 text-left transition-colors"
        onclick={openCssManager}
    >
        <div class="flex items-center gap-2 min-w-0">
            <SlidersHorizontalIcon size={18} class="text-emerald-400 shrink-0" />
            <div class="flex flex-col min-w-0">
                <span class="text-xs text-textcolor2">CSS 프리셋</span>
                <span class="text-sm font-semibold text-textcolor truncate">{activeCssName}</span>
            </div>
        </div>
        <span class="text-xs px-2 py-1 rounded bg-darkbutton text-textcolor shrink-0">관리</span>
    </button>
</div>

<!-- Theme Presets Modal -->
{#if openModal === 'theme'}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
        class="fixed inset-0 z-[900] bg-black/60 backdrop-blur-xs flex items-center justify-center p-3"
        onclick={() => (openModal = 'none')}
    >
        <div
            class="bg-darkbg border border-darkborderc rounded-lg w-full max-w-lg max-h-[85vh] flex flex-col p-4"
            onclick={(e) => e.stopPropagation()}
        >
            <div class="flex items-center justify-between mb-2">
                <div class="flex flex-col">
                    <h3 class="text-lg font-bold text-textcolor">테마 프리셋</h3>
                    <span class="text-xs text-textcolor2">테마·커스텀 CSS·색상 팔레트 프리셋을 저장하고 전환합니다.</span>
                </div>
                <button
                    type="button"
                    class="p-1.5 rounded text-textcolor2 hover:text-textcolor"
                    onclick={() => (openModal = 'none')}
                >
                    <XIcon size={18} />
                </button>
            </div>

            <label class="flex items-center gap-2 mb-3 px-2.5 py-1.5 rounded bg-bgcolor/70 border border-darkborderc text-xs text-textcolor cursor-pointer select-none">
                <input
                    type="checkbox"
                    checked={switchThemeOnly}
                    onchange={(e) => toggleSwitchThemeOnly(e.currentTarget.checked)}
                />
                <span>테마 · 커스텀 CSS · 색상 팔레트만 전환 (글자·크기·기타 설정 유지)</span>
            </label>

            <div class="flex-1 overflow-y-auto flex flex-col gap-1.5 pr-1">
                {#each DBState.db.themePresets ?? [] as preset, i}
                    <div
                        class="flex items-center gap-2 px-3 py-2 rounded-md border border-darkborderc cursor-pointer transition-colors"
                        class:bg-selected={i === (DBState.db.themePresetsId ?? 0)}
                        class:border-blue-500={i === (DBState.db.themePresetsId ?? 0)}
                        onclick={() => {
                            if (!renameMode) {
                                switchThemePreset(i, true, switchThemeOnly);
                                openModal = 'none';
                            }
                        }}
                    >
                        <div class="grow min-w-0">
                            {#if renameMode}
                                <input
                                    type="text"
                                    class="w-full bg-bgcolor border border-darkborderc rounded px-2 py-1 text-sm text-textcolor"
                                    bind:value={DBState.db.themePresets[i].name}
                                    onclick={(e) => e.stopPropagation()}
                                />
                            {:else}
                                <div class="text-sm font-medium text-textcolor truncate">{preset.name || `Theme ${i + 1}`}</div>
                                <div class="text-[11px] text-textcolor2 truncate">
                                    {preset.theme || 'Standard Risu'} · {preset.colorSchemeName || 'default'}
                                    {#if preset.customCSS?.trim()} · CSS 적용{/if}
                                </div>
                            {/if}
                        </div>

                        <button
                            type="button"
                            class="p-1.5 rounded text-textcolor2 hover:text-blue-400"
                            title="복제"
                            onclick={(e) => {
                                e.stopPropagation();
                                duplicateThemePreset(i);
                            }}
                        >
                            <CopyIcon size={16} />
                        </button>
                        <button
                            type="button"
                            class="p-1.5 rounded text-textcolor2 hover:text-green-400"
                            title="JSON 내보내기"
                            onclick={(e) => {
                                e.stopPropagation();
                                exportThemePreset(i, 'json');
                            }}
                        >
                            <DownloadIcon size={16} />
                        </button>
                        <button
                            type="button"
                            class="p-1.5 rounded text-textcolor2 hover:text-red-400"
                            title="삭제"
                            onclick={async (e) => {
                                e.stopPropagation();
                                if ((DBState.db.themePresets?.length ?? 0) <= 1) {
                                    alertError('최소 1개의 프리셋이 필요합니다.');
                                    return;
                                }
                                const ok = await alertConfirm(`${language.removeConfirm}${preset.name}`);
                                if (ok) {
                                    deleteThemePreset(i, switchThemeOnly);
                                }
                            }}
                        >
                            <TrashIcon size={16} />
                        </button>
                    </div>
                {/each}
            </div>

            <div class="flex flex-wrap gap-2 mt-3 pt-3 border-t border-darkborderc">
                <button
                    type="button"
                    class="flex items-center gap-1.5 px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
                    onclick={() => addThemePreset()}
                >
                    <PlusIcon size={15} />
                    <span>새 프리셋 추가</span>
                </button>
                <button
                    type="button"
                    class="flex items-center gap-1.5 px-3 py-1.5 rounded border border-darkborderc hover:bg-selected text-xs text-textcolor"
                    class:bg-selected={renameMode}
                    onclick={() => (renameMode = !renameMode)}
                >
                    <PencilIcon size={14} />
                    <span>{renameMode ? '이름 편집 완료' : '이름 변경'}</span>
                </button>
                <button
                    type="button"
                    class="flex items-center gap-1.5 px-3 py-1.5 rounded border border-darkborderc hover:bg-selected text-xs text-textcolor"
                    onclick={() => importThemePreset()}
                >
                    <FolderUpIcon size={14} />
                    <span>가져오기 (.json/.risutheme)</span>
                </button>
            </div>
        </div>
    </div>
{/if}

<!-- CSS Presets Modal -->
{#if openModal === 'css'}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
        class="fixed inset-0 z-[900] bg-black/60 backdrop-blur-xs flex items-center justify-center p-3"
        onclick={() => (openModal = 'none')}
    >
        <div
            class="bg-darkbg border border-darkborderc rounded-lg w-full max-w-lg max-h-[85vh] flex flex-col p-4"
            onclick={(e) => e.stopPropagation()}
        >
            <div class="flex items-center justify-between mb-3">
                <div class="flex flex-col">
                    <h3 class="text-lg font-bold text-textcolor">CSS 프리셋</h3>
                    <span class="text-xs text-textcolor2">커스텀 CSS를 여러 개 저장해두고 원클릭으로 전환·편집합니다.</span>
                </div>
                <button
                    type="button"
                    class="p-1.5 rounded text-textcolor2 hover:text-textcolor"
                    onclick={() => (openModal = 'none')}
                >
                    <XIcon size={18} />
                </button>
            </div>

            <div class="flex-1 overflow-y-auto flex flex-col gap-1.5 pr-1">
                {#each DBState.db.cssPresets ?? [] as preset, i}
                    <div
                        class="flex items-center gap-2 px-3 py-2 rounded-md border border-darkborderc cursor-pointer transition-colors"
                        class:bg-selected={i === (DBState.db.cssPresetsId ?? 0)}
                        class:border-emerald-500={i === (DBState.db.cssPresetsId ?? 0)}
                        onclick={() => {
                            if (!renameMode) {
                                switchCssPreset(i, true);
                                openModal = 'none';
                            }
                        }}
                    >
                        <div class="grow min-w-0">
                            {#if renameMode}
                                <input
                                    type="text"
                                    class="w-full bg-bgcolor border border-darkborderc rounded px-2 py-1 text-sm text-textcolor"
                                    bind:value={DBState.db.cssPresets[i].name}
                                    onclick={(e) => e.stopPropagation()}
                                />
                            {:else}
                                <div class="text-sm font-medium text-textcolor truncate">{preset.name || `CSS ${i + 1}`}</div>
                                <div class="text-[11px] text-textcolor2 truncate">
                                    {(preset.css?.length ?? 0).toLocaleString()}자
                                </div>
                            {/if}
                        </div>

                        <button
                            type="button"
                            class="p-1.5 rounded text-textcolor2 hover:text-emerald-400"
                            title="큰 화면으로 CSS 편집"
                            onclick={(e) => {
                                e.stopPropagation();
                                const targetIdx = i;
                                openFullscreenEditor({
                                    title: `CSS 프리셋: ${preset.name}`,
                                    value: DBState.db.cssPresets[targetIdx].css ?? '',
                                    language: 'css',
                                    onApply: (nextCss) => {
                                        DBState.db.cssPresets[targetIdx].css = nextCss;
                                        if (targetIdx === (DBState.db.cssPresetsId ?? 0)) {
                                            DBState.db.customCSS = nextCss;
                                            if (Array.isArray(DBState.db.themePresets) && DBState.db.themePresets[DBState.db.themePresetsId ?? 0]) {
                                                saveCurrentToActiveThemePreset();
                                            }
                                            updateTextThemeAndCSS();
                                            $ReloadGUIPointer += 1;
                                        }
                                    },
                                });
                            }}
                        >
                            <Maximize2Icon size={15} />
                        </button>
                        <button
                            type="button"
                            class="p-1.5 rounded text-textcolor2 hover:text-blue-400"
                            title="복제"
                            onclick={(e) => {
                                e.stopPropagation();
                                duplicateCssPreset(i);
                            }}
                        >
                            <CopyIcon size={16} />
                        </button>
                        <button
                            type="button"
                            class="p-1.5 rounded text-textcolor2 hover:text-green-400"
                            title=".css 파일로 내보내기"
                            onclick={(e) => {
                                e.stopPropagation();
                                exportCssPreset(i);
                            }}
                        >
                            <DownloadIcon size={16} />
                        </button>
                        <button
                            type="button"
                            class="p-1.5 rounded text-textcolor2 hover:text-red-400"
                            title="삭제"
                            onclick={async (e) => {
                                e.stopPropagation();
                                if ((DBState.db.cssPresets?.length ?? 0) <= 1) {
                                    alertError('최소 1개의 CSS 프리셋이 필요합니다.');
                                    return;
                                }
                                const ok = await alertConfirm(`${language.removeConfirm}${preset.name}`);
                                if (ok) {
                                    deleteCssPreset(i);
                                }
                            }}
                        >
                            <TrashIcon size={16} />
                        </button>
                    </div>
                {/each}
            </div>

            <div class="flex flex-wrap gap-2 mt-3 pt-3 border-t border-darkborderc">
                <button
                    type="button"
                    class="flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium"
                    onclick={() => addCssPreset(undefined, '')}
                >
                    <PlusIcon size={15} />
                    <span>빈 CSS 프리셋</span>
                </button>
                <button
                    type="button"
                    class="flex items-center gap-1.5 px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
                    onclick={() => addCssPreset()}
                >
                    <CopyIcon size={14} />
                    <span>현재 CSS로 저장</span>
                </button>
                <button
                    type="button"
                    class="flex items-center gap-1.5 px-3 py-1.5 rounded border border-darkborderc hover:bg-selected text-xs text-textcolor"
                    class:bg-selected={renameMode}
                    onclick={() => (renameMode = !renameMode)}
                >
                    <PencilIcon size={14} />
                    <span>{renameMode ? '이름 편집 완료' : '이름 변경'}</span>
                </button>
                <button
                    type="button"
                    class="flex items-center gap-1.5 px-3 py-1.5 rounded border border-darkborderc hover:bg-selected text-xs text-textcolor"
                    onclick={() => importCssPreset()}
                >
                    <FolderUpIcon size={14} />
                    <span>가져오기 (.css/.json)</span>
                </button>
            </div>
        </div>
    </div>
{/if}
