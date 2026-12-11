<script lang="ts">
    import { language } from "src/lang";
    import { openURL } from "src/ts/globalApi.svelte";
    import {
        ANDROID_RISU_APP_NAME,
        ANDROID_RISU_PRIVACY_URL,
        ANDROID_RISU_TERMS_URL,
        ORIGINAL_RISU_PRIVACY_URL,
        ORIGINAL_RISU_TERMS_URL,
        POCKETRISU_GITHUB_URL,
        UPSTREAM_RISU_GITHUB_URL,
        openLegalDocument,
    } from "src/ts/legalDocs.svelte";
</script>

<h2 class="mb-2 text-2xl font-bold mt-2">{ANDROID_RISU_APP_NAME} (Unofficial Fork)</h2>
<p class="text-xs text-textcolor2 ml-2 mr-2 mb-2 leading-relaxed">
    RisuAI(GPL-3.0)를 기반으로 수정된 비공식 안드로이드 포크입니다. 아래에서 본 앱의 이용약관, 개인정보 처리방침 및 오픈소스 라이선스를 언제든지 확인할 수 있습니다.
</p>
<button
    onclick={() => {
        if (ANDROID_RISU_TERMS_URL) {
            openURL(ANDROID_RISU_TERMS_URL);
        } else {
            openLegalDocument('terms');
        }
    }}
    class="drop-shadow-lg p-3 border-darkbutton border-solid mt-2 flex justify-center items-center ml-2 mr-2 border-1 hover:bg-selected text-sm">
    {ANDROID_RISU_APP_NAME} 이용약관 (Terms of Service)
</button>
<button
    onclick={() => {
        if (ANDROID_RISU_PRIVACY_URL) {
            openURL(ANDROID_RISU_PRIVACY_URL);
        } else {
            openLegalDocument('privacy');
        }
    }}
    class="drop-shadow-lg p-3 border-darkbutton border-solid mt-2 flex justify-center items-center ml-2 mr-2 border-1 hover:bg-selected text-sm">
    {ANDROID_RISU_APP_NAME} 개인정보 처리방침 (Privacy Policy)
</button>
<button
    onclick={() => openLegalDocument('license')}
    class="drop-shadow-lg p-3 border-darkbutton border-solid mt-2 flex justify-center items-center ml-2 mr-2 border-1 hover:bg-selected text-sm">
    오픈소스 라이선스 · 출처 고지 (GPL-3.0)
</button>

<h2 class="mb-2 text-xl font-bold mt-6">{language.community} · Original RisuAI (Upstream)</h2>
<button
    onclick={async () => {openURL(UPSTREAM_RISU_GITHUB_URL)}}
    class="drop-shadow-lg p-3 border-darkbutton border-solid mt-2 flex justify-center items-center ml-2 mr-2 border-1 hover:bg-selected text-sm">
    Original RisuAI GitHub (Kwaroran)
</button>
<button
    onclick={async () => {openURL(POCKETRISU_GITHUB_URL)}}
    class="drop-shadow-lg p-3 border-darkbutton border-solid mt-2 flex justify-center items-center ml-2 mr-2 border-1 hover:bg-selected text-sm">
    PocketRisu GitHub (Reference)
</button>
<button
    onclick={async () => {openURL("https://discord.gg/JzP8tB9ZK8")}}
    class="drop-shadow-lg p-3 border-darkbutton border-solid mt-2 flex justify-center items-center ml-2 mr-2 border-1 hover:bg-selected text-sm">
    Original RisuAI Discord
</button>
<button
    onclick={async () => {openURL("https://www.patreon.com/RisuAI")}}
    class="drop-shadow-lg p-3 border-darkbutton border-solid mt-2 flex justify-center items-center ml-2 mr-2 border-1 hover:bg-selected text-sm">
    Support Original RisuAI
</button>
<div class="mt-4 ml-2 mr-2 text-xs text-textcolor2">
    RisuAI 공식 서비스 약관:
    <button type="button" class="text-blue-400 underline hover:text-blue-300 ml-1" onclick={() => openURL(ORIGINAL_RISU_TERMS_URL)}>원본 이용약관</button>
    ·
    <button type="button" class="text-blue-400 underline hover:text-blue-300" onclick={() => openURL(ORIGINAL_RISU_PRIVACY_URL)}>원본 개인정보 처리방침</button>
</div>