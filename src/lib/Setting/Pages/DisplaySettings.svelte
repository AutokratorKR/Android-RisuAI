<script lang="ts">
    import { PaletteIcon, RotateCcwIcon, SlidersHorizontalIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import { DBState } from "src/ts/stores.svelte";
    import { alertConfirm, alertNormal } from "src/ts/alert";
    import SettingRenderer from "../SettingRenderer.svelte";
    import DisplayPresetPanel from "./DisplayPresetPanel.svelte";
    import {
        displayOtherSettingsItems,
        displaySizeSettingsItems,
        displayTextFontSettingsItems,
        displayThemeSettingsItems,
    } from "src/ts/setting/displaySettingsData.svelte";
    import {
        resetAllNonThemeDisplayDefaults,
        resetDisplayOtherDefaults,
        resetDisplaySizeDefaults,
        resetDisplayTextFontDefaults,
        resetDisplayThemeCssDefaults,
    } from "src/ts/gui/displayPresets";

    // Two distinct screens inside Sound & Display:
    // 'theme' = 테마 · 커스텀 CSS · 색상 팔레트 화면
    // 'other' = 그 외 디스플레이 · 소리 설정 화면 (글자·폰트 / 크기 및 속도 / 기타)
    let activeScreen: 'theme' | 'other' = $state('theme');
    let submenu = $state(DBState.db.useLegacyGUI ? -1 : 0);

    async function handleResetThemeCssAll() {
        const ok = await alertConfirm(
            '테마, 커스텀 HTML, 커스텀 CSS, 색상 팔레트를 모두 기본값으로 초기화하시겠습니까?\n(글자·폰트, 크기 및 속도, 기타 설정은 유지됩니다)'
        );
        if (!ok) return;
        resetDisplayThemeCssDefaults();
        alertNormal('테마 및 CSS 설정이 기본값으로 초기화되었습니다.');
    }

    async function handleResetOtherAll() {
        const ok = await alertConfirm(
            '테마·커스텀 CSS·색상 팔레트를 제외한 모든 디스플레이·소리 항목(글자·폰트, 크기 및 속도, 기타)을 기본값으로 초기화하시겠습니까?'
        );
        if (!ok) return;
        resetAllNonThemeDisplayDefaults();
        alertNormal('디스플레이·소리 설정이 기본값으로 초기화되었습니다.');
    }

    async function handleResetSubSection(section: 'textFont' | 'size' | 'other') {
        const labels = {
            textFont: '글자 · 폰트 항목을 기본값으로 초기화하시겠습니까?',
            size: '크기 및 속도 항목을 기본값으로 초기화하시겠습니까?',
            other: '기타 항목을 기본값으로 초기화하시겠습니까?',
        };
        const ok = await alertConfirm(labels[section]);
        if (!ok) return;

        if (section === 'textFont') {
            resetDisplayTextFontDefaults();
        } else if (section === 'size') {
            resetDisplaySizeDefaults();
        } else {
            resetDisplayOtherDefaults();
        }
        alertNormal('기본값으로 초기화되었습니다.');
    }
</script>

<h2 class="mb-3 text-2xl font-bold mt-2 pr-12">{language.display}</h2>

<!-- 2-Screen Switcher inside Sound & Display -->
<div class="grid grid-cols-2 gap-2 mb-4 risu-seg">
    <button
        type="button"
        class="flex items-center justify-center gap-2 px-3 py-2.5 rounded-md border text-sm font-semibold transition-colors"
        class:bg-blue-600={activeScreen === 'theme'}
        class:text-white={activeScreen === 'theme'}
        class:border-blue-500={activeScreen === 'theme'}
        class:bg-darkbg={activeScreen !== 'theme'}
        class:text-textcolor2={activeScreen !== 'theme'}
        class:border-darkborderc={activeScreen !== 'theme'}
        onclick={() => (activeScreen = 'theme')}
    >
        <PaletteIcon size={16} />
        <span>테마 및 CSS</span>
    </button>
    <button
        type="button"
        class="flex items-center justify-center gap-2 px-3 py-2.5 rounded-md border text-sm font-semibold transition-colors"
        class:bg-blue-600={activeScreen === 'other'}
        class:text-white={activeScreen === 'other'}
        class:border-blue-500={activeScreen === 'other'}
        class:bg-darkbg={activeScreen !== 'other'}
        class:text-textcolor2={activeScreen !== 'other'}
        class:border-darkborderc={activeScreen !== 'other'}
        onclick={() => (activeScreen = 'other')}
    >
        <SlidersHorizontalIcon size={16} />
        <span>디스플레이 · 소리 설정</span>
    </button>
</div>

{#if activeScreen === 'theme'}
    <!-- Screen 1: Theme, Custom CSS, Color Palette (with exactly ONE full reset button) -->
    <div class="flex items-center justify-between gap-2 mb-3 flex-wrap">
        <span class="text-sm font-semibold text-textcolor2">테마 · 커스텀 CSS · 색상 팔레트</span>
        <button
            type="button"
            class="flex items-center gap-1.5 px-3 py-1.5 rounded border border-red-500/60 bg-red-950/30 hover:bg-red-900/40 text-xs text-red-300 shrink-0"
            onclick={handleResetThemeCssAll}
        >
            <RotateCcwIcon size={14} />
            <span>전체 초기화</span>
        </button>
    </div>

    <DisplayPresetPanel />

    <SettingRenderer items={displayThemeSettingsItems} />
{:else}
    <!-- Screen 2: Other Display & Sound Settings (with exactly ONE full reset button + per-tab resets) -->
    <div class="flex items-center justify-between gap-2 mb-3 flex-wrap">
        <span class="text-sm font-semibold text-textcolor2">글자 · 폰트 · 크기 · 소리 · 기타</span>
        <button
            type="button"
            class="flex items-center gap-1.5 px-3 py-1.5 rounded border border-red-500/60 bg-red-950/30 hover:bg-red-900/40 text-xs text-red-300 shrink-0"
            onclick={handleResetOtherAll}
        >
            <RotateCcwIcon size={14} />
            <span>전체 초기화</span>
        </button>
    </div>

    {#if submenu !== -1}
        <div class="flex w-full rounded-md border border-darkborderc mb-4 overflow-x-auto min-h-14 overflow-y-clip">
            <button
                type="button"
                onclick={() => {
                    submenu = 0;
                }}
                class="px-2 py-2 flex-1 border-r border-darkborderc text-xs sm:text-sm whitespace-nowrap"
                class:bg-darkbutton={submenu === 0}
            >
                <span>글자 · 폰트</span>
            </button>
            <button
                type="button"
                onclick={() => {
                    submenu = 1;
                }}
                class="px-2 py-2 flex-1 border-r border-darkborderc text-xs sm:text-sm whitespace-nowrap"
                class:bg-darkbutton={submenu === 1}
            >
                <span>{language.sizeAndSpeed}</span>
            </button>
            <button
                type="button"
                onclick={() => {
                    submenu = 2;
                }}
                class="px-2 py-2 flex-1 text-xs sm:text-sm whitespace-nowrap"
                class:bg-darkbutton={submenu === 2}
            >
                <span>{language.others}</span>
            </button>
        </div>
    {/if}

    {#if submenu === 0 || submenu === -1}
        {#if submenu === -1}
            <hr class="my-4 border-darkborderc" />
            <h3 class="text-lg font-bold mb-2">글자 · 폰트</h3>
        {/if}
        <div class="flex mb-3">
            <button
                type="button"
                class="flex items-center gap-1.5 px-3 py-1.5 rounded border border-darkborderc bg-darkbg hover:bg-selected text-xs text-textcolor"
                onclick={() => handleResetSubSection('textFont')}
            >
                <RotateCcwIcon size={14} />
                <span>글자 · 폰트 기본값 초기화</span>
            </button>
        </div>
        <SettingRenderer items={displayTextFontSettingsItems} />
    {/if}

    {#if submenu === 1 || submenu === -1}
        {#if submenu === -1}
            <hr class="my-4 border-darkborderc" />
            <h3 class="text-lg font-bold mb-2">{language.sizeAndSpeed}</h3>
        {/if}
        <div class="flex mb-3">
            <button
                type="button"
                class="flex items-center gap-1.5 px-3 py-1.5 rounded border border-darkborderc bg-darkbg hover:bg-selected text-xs text-textcolor"
                onclick={() => handleResetSubSection('size')}
            >
                <RotateCcwIcon size={14} />
                <span>크기 및 속도 기본값 초기화</span>
            </button>
        </div>
        <SettingRenderer items={displaySizeSettingsItems} />
    {/if}

    {#if submenu === 2 || submenu === -1}
        {#if submenu === -1}
            <hr class="my-4 border-darkborderc" />
            <h3 class="text-lg font-bold mb-2">{language.others}</h3>
        {/if}
        <div class="flex mb-3">
            <button
                type="button"
                class="flex items-center gap-1.5 px-3 py-1.5 rounded border border-darkborderc bg-darkbg hover:bg-selected text-xs text-textcolor"
                onclick={() => handleResetSubSection('other')}
            >
                <RotateCcwIcon size={14} />
                <span>기타 항목 기본값 초기화</span>
            </button>
        </div>
        <SettingRenderer items={displayOtherSettingsItems} />
    {/if}
{/if}
