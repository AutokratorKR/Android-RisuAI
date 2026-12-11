<script lang="ts">
    import { CheckCircle2Icon, DownloadIcon, AlertCircleIcon, XIcon } from "@lucide/svelte"
    import { dismissDownloadProgress, downloadProgressStore } from "src/ts/capacitorBridge"

    function fmtSize(bytes: number): string {
        if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
        if (bytes < 1024) return `${bytes} B`
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
        if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`
        return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
    }
</script>

{#if $downloadProgressStore.visible}
    <div
        class="fixed top-2 left-1/2 -translate-x-1/2 z-[9999] w-[calc(100%-1.5rem)] max-w-md bg-darkbg/95 backdrop-blur-xs border border-selected rounded-lg shadow-2xl p-3 text-textcolor"
        role="status"
        aria-live="polite"
    >
        <div class="flex items-center justify-between gap-2 mb-1.5">
            <div class="flex items-center gap-2 min-w-0">
                {#if $downloadProgressStore.status === 'done'}
                    <CheckCircle2Icon size={18} class="text-green-400 shrink-0" />
                {:else if $downloadProgressStore.status === 'error'}
                    <AlertCircleIcon size={18} class="text-red-400 shrink-0" />
                {:else}
                    <DownloadIcon size={18} class="text-blue-400 shrink-0 animate-bounce" />
                {/if}
                <div class="min-w-0">
                    <div class="text-xs font-semibold truncate">
                        {$downloadProgressStore.fileName}
                    </div>
                    <div class="text-[11px] text-textcolor2 truncate">
                        {#if $downloadProgressStore.status === 'done'}
                            저장 완료 · {$downloadProgressStore.savedPath || 'Download/RisuAI'}
                        {:else if $downloadProgressStore.status === 'error'}
                            저장 실패: {$downloadProgressStore.errorMessage || '알 수 없는 오류'}
                        {:else if $downloadProgressStore.totalBytes !== null}
                            다운로드 중 · {fmtSize($downloadProgressStore.writtenBytes)} / {fmtSize($downloadProgressStore.totalBytes)} ({$downloadProgressStore.percent}%)
                        {:else}
                            저장 중 · {fmtSize($downloadProgressStore.writtenBytes)} 기록됨...
                        {/if}
                    </div>
                </div>
            </div>

            <button
                class="p-1 text-textcolor2 hover:text-textcolor rounded cursor-pointer shrink-0"
                onclick={dismissDownloadProgress}
                aria-label="닫기"
            >
                <XIcon size={16} />
            </button>
        </div>

        <div class="w-full h-2 bg-bgcolor rounded-full overflow-hidden border border-darkborderc">
            {#if $downloadProgressStore.status === 'error'}
                <div class="h-full bg-red-500 w-full"></div>
            {:else if $downloadProgressStore.status === 'done'}
                <div class="h-full bg-green-500 w-full transition-all duration-200"></div>
            {:else if $downloadProgressStore.totalBytes !== null}
                <div
                    class="h-full bg-gradient-to-r from-blue-500 to-cyan-400 transition-all duration-150"
                    style:width={`${$downloadProgressStore.percent}%`}
                ></div>
            {:else}
                <div class="h-full w-1/3 bg-gradient-to-r from-blue-500 to-cyan-400 rounded-full download-indeterminate"></div>
            {/if}
        </div>
    </div>
{/if}

<style>
    @keyframes risuDownloadSlide {
        0% {
            transform: translateX(-100%);
        }
        100% {
            transform: translateX(350%);
        }
    }

    .download-indeterminate {
        animation: risuDownloadSlide 1.2s ease-in-out infinite;
    }
</style>
