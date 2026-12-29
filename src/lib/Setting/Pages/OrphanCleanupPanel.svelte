<script lang="ts">
    import { onMount } from "svelte"
    import { HardDriveIcon, ImageOffIcon, DatabaseIcon, RefreshCwIcon, Trash2Icon } from "@lucide/svelte"
    import Button from "src/lib/UI/GUI/Button.svelte"
    import Check from "src/lib/UI/GUI/CheckInput.svelte"
    import { alertConfirm, alertError, alertNormal } from "src/ts/alert"
    import { forageStorage } from "src/ts/globalApi.svelte"
    import {
        AUTO_CLEAN_ORPHANS_KEY,
        formatBytes,
        purgeOrphanData,
        purgeOrphanMedia,
        scanStorageAndOrphans,
        type OrphanScanResult,
    } from "src/ts/storage/orphanCleanup"

    let scanResult = $state<OrphanScanResult | null>(null)
    let scanning = $state(false)
    let purging = $state(false)
    let statusMsg = $state("")
    let autoClean = $state(localStorage.getItem(AUTO_CLEAN_ORPHANS_KEY) === "1")

    async function doScan(ignorePurging = false) {
        if (scanning || (!ignorePurging && purging)) return
        scanning = true
        statusMsg = ""
        try {
            scanResult = await scanStorageAndOrphans()
        } catch (err) {
            statusMsg = `스캔 실패: ${err}`
        } finally {
            scanning = false
        }
    }

    function runScan() {
        return doScan(false)
    }

    async function handlePurgeMedia() {
        if (!scanResult || purging) return
        const total = scanResult.orphanMedia.totalCount
        const bytes = scanResult.orphanMedia.totalBytes
        if (total === 0) {
            alertNormal("정리할 고아 미디어가 없습니다.")
            return
        }
        const msg =
            `참조되지 않는 고아 미디어 ${total}개(${formatBytes(bytes)})를 삭제할까요?\n` +
            `- 고아 에셋: ${scanResult.orphanMedia.assets.length}개 (${formatBytes(scanResult.orphanMedia.assetsBytes)})\n` +
            `- 고아 인레이: ${scanResult.orphanMedia.inlays.length}개 (${formatBytes(scanResult.orphanMedia.inlaysBytes)})\n\n` +
            `삭제된 파일은 복구할 수 없습니다.`
        if (!(await alertConfirm(msg))) return

        purging = true
        try {
            const res = await purgeOrphanMedia(scanResult)
            const count = res.deletedAssets + res.deletedInlays
            if (res.errors.length > 0) {
                alertError(`일부 항목 삭제 실패 (${res.errors.length}건)\n삭제 완료: ${count}개 (${formatBytes(res.freedBytes)})`)
            } else {
                alertNormal(`고아 미디어 ${count}개 (${formatBytes(res.freedBytes)})를 삭제했습니다.`)
            }
            await doScan(true)
        } catch (err) {
            alertError(`고아 미디어 삭제 실패: ${err}`)
        } finally {
            purging = false
        }
    }

    async function handlePurgeData() {
        if (!scanResult || purging) return
        const total = scanResult.orphanData.totalCount
        const bytes = scanResult.orphanData.totalBytes
        if (total === 0) {
            alertNormal("정리할 고아 데이터가 없습니다.")
            return
        }
        const msg =
            `참조되지 않는 고아 데이터 ${total}개(${formatBytes(bytes)})를 삭제할까요?\n` +
            `- 고아 리모트 캐시: ${scanResult.orphanData.remotes.length}개 (${formatBytes(scanResult.orphanData.remotesBytes)})\n` +
            `- 고아 콜드 스토리지: ${scanResult.orphanData.coldStorage.length}개 (${formatBytes(scanResult.orphanData.coldStorageBytes)})\n` +
            `- 고아 보관 데이터: ${scanResult.orphanData.archive.length}개 (${formatBytes(scanResult.orphanData.archiveBytes)})\n\n` +
            `삭제된 데이터는 복구할 수 없습니다.`
        if (!(await alertConfirm(msg))) return

        purging = true
        try {
            const res = await purgeOrphanData(scanResult)
            const count = res.deletedRemotes + res.deletedColdStorage + res.deletedArchive
            if (res.errors.length > 0) {
                alertError(`일부 항목 삭제 실패 (${res.errors.length}건)\n삭제 완료: ${count}개 (${formatBytes(res.freedBytes)})`)
            } else {
                alertNormal(`고아 데이터 ${count}개 (${formatBytes(res.freedBytes)})를 삭제했습니다.`)
            }
            await doScan(true)
        } catch (err) {
            alertError(`고아 데이터 삭제 실패: ${err}`)
        } finally {
            purging = false
        }
    }

    async function handlePurgeAll() {
        if (!scanResult || purging) return
        const totalCount = scanResult.orphanMedia.totalCount + scanResult.orphanData.totalCount
        const totalBytes = scanResult.orphanMedia.totalBytes + scanResult.orphanData.totalBytes
        if (totalCount === 0) {
            alertNormal("정리할 고아 항목이 없습니다.")
            return
        }
        const msg =
            `고아 미디어 ${scanResult.orphanMedia.totalCount}개와 고아 데이터 ${scanResult.orphanData.totalCount}개` +
            ` (총 ${totalCount}개, ${formatBytes(totalBytes)})를 모두 삭제할까요?\n삭제 후에는 복구할 수 없습니다.`
        if (!(await alertConfirm(msg))) return

        purging = true
        try {
            const mediaRes = await purgeOrphanMedia(scanResult)
            const dataRes = await purgeOrphanData(scanResult)
            const totalDeleted =
                mediaRes.deletedAssets +
                mediaRes.deletedInlays +
                dataRes.deletedRemotes +
                dataRes.deletedColdStorage +
                dataRes.deletedArchive
            const totalFreed = mediaRes.freedBytes + dataRes.freedBytes
            const errorCount = mediaRes.errors.length + dataRes.errors.length
            if (errorCount > 0) {
                alertError(`일부 항목 삭제 실패 (${errorCount}건)\n정리 완료: ${totalDeleted}개 (${formatBytes(totalFreed)})`)
            } else {
                alertNormal(`총 ${totalDeleted}개 항목 (${formatBytes(totalFreed)})을 정리했습니다.`)
            }
            await doScan(true)
        } catch (err) {
            alertError(`정리 실패: ${err}`)
        } finally {
            purging = false
        }
    }

    function toggleAutoClean(val: boolean) {
        autoClean = val
        localStorage.setItem(AUTO_CLEAN_ORPHANS_KEY, val ? "1" : "0")
    }

    onMount(() => {
        if (!forageStorage.isAccount) {
            runScan()
        }
    })
</script>

{#if !forageStorage.isAccount}
    <div class="bg-darkbg p-3 rounded-md mt-4 mb-2 border border-selected flex flex-col gap-3">
        <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
                <HardDriveIcon size={20} />
                <h3 class="text-lg font-bold">스토리지 & 고아 데이터 정리</h3>
            </div>
            <button
                class="flex items-center gap-1 text-xs px-2.5 py-1.5 rounded bg-selected hover:bg-blue-600 transition-colors cursor-pointer disabled:opacity-50"
                disabled={scanning || purging}
                onclick={runScan}
            >
                <RefreshCwIcon size={14} class={scanning ? "animate-spin" : ""} />
                <span>{scanning ? "검사 중..." : "다시 검사"}</span>
            </button>
        </div>

        <p class="text-xs text-textcolor2 leading-relaxed">
            캐릭터·모듈·페르소나·채팅 어디에서도 참조하지 않는 고아 미디어(에셋·인레이)와 고아 데이터(리모트 캐시·콜드 스토리지·보관 데이터)를 검사하고 삭제합니다.
        </p>

        {#if statusMsg}
            <div class="text-xs text-red-400">{statusMsg}</div>
        {/if}

        {#if scanResult}
            <!-- Storage Overview -->
            <div class="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs bg-bgcolor/60 p-2.5 rounded border border-darkborderc">
                <div>
                    <div class="text-textcolor2">총 사용량</div>
                    <div class="font-semibold text-sm">{formatBytes(scanResult.summary.totalBytes)}</div>
                </div>
                <div>
                    <div class="text-textcolor2">데이터베이스</div>
                    <div class="font-semibold">{formatBytes(scanResult.summary.dbBytes)}</div>
                </div>
                <div>
                    <div class="text-textcolor2">미디어 에셋 ({scanResult.summary.assetsCount})</div>
                    <div class="font-semibold">{formatBytes(scanResult.summary.assetsBytes)}</div>
                </div>
                <div>
                    <div class="text-textcolor2">인레이 미디어 ({scanResult.summary.inlayCount})</div>
                    <div class="font-semibold">{formatBytes(scanResult.summary.inlayBytes)}</div>
                </div>
                <div>
                    <div class="text-textcolor2">콜드 스토리지 ({scanResult.summary.coldCount})</div>
                    <div class="font-semibold">{formatBytes(scanResult.summary.coldBytes)}</div>
                </div>
                <div>
                    <div class="text-textcolor2">내부 백업 ({scanResult.summary.backupsCount})</div>
                    <div class="font-semibold">{formatBytes(scanResult.summary.backupsBytes)}</div>
                </div>
            </div>

            <!-- Orphan Media Card -->
            <div class="p-2.5 rounded border border-darkborderc bg-bgcolor/40 flex flex-col gap-2">
                <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-1.5 font-semibold text-sm">
                        <ImageOffIcon size={16} />
                        <span>고아 미디어</span>
                    </div>
                    <span class="text-xs font-mono px-2 py-0.5 rounded bg-selected">
                        {scanResult.orphanMedia.totalCount}개 · {formatBytes(scanResult.orphanMedia.totalBytes)}
                    </span>
                </div>
                <div class="text-xs text-textcolor2 flex flex-col gap-0.5">
                    <span>· 미사용 에셋: {scanResult.orphanMedia.assets.length}개 ({formatBytes(scanResult.orphanMedia.assetsBytes)})</span>
                    <span>· 미사용 인레이: {scanResult.orphanMedia.inlays.length}개 ({formatBytes(scanResult.orphanMedia.inlaysBytes)})</span>
                    {#if !scanResult.orphanMedia.safe && scanResult.orphanMedia.reason}
                        <span class="text-amber-400">⚠ {scanResult.orphanMedia.reason}</span>
                    {/if}
                    {#if !scanResult.orphanMedia.inlaySafe && scanResult.orphanMedia.inlayReason}
                        <span class="text-amber-400">⚠ {scanResult.orphanMedia.inlayReason}</span>
                    {/if}
                </div>
                <Button
                    size="sm"
                    disabled={purging || scanning || scanResult.orphanMedia.totalCount === 0}
                    onclick={handlePurgeMedia}
                >
                    <span class="flex items-center justify-center gap-1.5">
                        <Trash2Icon size={14} />
                        <span>{purging ? "정리 중..." : "고아 미디어 삭제"}</span>
                    </span>
                </Button>
            </div>

            <!-- Orphan Data Card -->
            <div class="p-2.5 rounded border border-darkborderc bg-bgcolor/40 flex flex-col gap-2">
                <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-1.5 font-semibold text-sm">
                        <DatabaseIcon size={16} />
                        <span>고아 데이터</span>
                    </div>
                    <span class="text-xs font-mono px-2 py-0.5 rounded bg-selected">
                        {scanResult.orphanData.totalCount}개 · {formatBytes(scanResult.orphanData.totalBytes)}
                    </span>
                </div>
                <div class="text-xs text-textcolor2 flex flex-col gap-0.5">
                    <span>· 미사용 리모트 캐시: {scanResult.orphanData.remotes.length}개 ({formatBytes(scanResult.orphanData.remotesBytes)})</span>
                    <span>· 미사용 콜드 스토리지: {scanResult.orphanData.coldStorage.length}개 ({formatBytes(scanResult.orphanData.coldStorageBytes)})</span>
                    {#if scanResult.orphanData.archive.length > 0}
                        <span>· 미사용 보관 데이터: {scanResult.orphanData.archive.length}개 ({formatBytes(scanResult.orphanData.archiveBytes)})</span>
                    {/if}
                    {#if !scanResult.orphanData.safe && scanResult.orphanData.reason}
                        <span class="text-amber-400">⚠ {scanResult.orphanData.reason}</span>
                    {/if}
                </div>
                <Button
                    size="sm"
                    disabled={purging || scanning || scanResult.orphanData.totalCount === 0}
                    onclick={handlePurgeData}
                >
                    <span class="flex items-center justify-center gap-1.5">
                        <Trash2Icon size={14} />
                        <span>{purging ? "정리 중..." : "고아 데이터 삭제"}</span>
                    </span>
                </Button>
            </div>

            {#if scanResult.orphanMedia.totalCount + scanResult.orphanData.totalCount > 0}
                <Button
                    styled="danger"
                    size="sm"
                    disabled={purging || scanning}
                    onclick={handlePurgeAll}
                >
                    고아 미디어 + 고아 데이터 전체 삭제 ({scanResult.orphanMedia.totalCount + scanResult.orphanData.totalCount}개 · {formatBytes(scanResult.orphanMedia.totalBytes + scanResult.orphanData.totalBytes)})
                </Button>
            {/if}
        {:else if scanning}
            <div class="text-xs text-textcolor2 py-2">스토리지를 검사하는 중입니다...</div>
        {/if}

        <div class="pt-1 border-t border-darkborderc flex flex-col gap-1">
            <Check
                check={autoClean}
                name="부팅 시 고아 항목 자동 정리"
                onChange={(v) => toggleAutoClean(v)}
            />
            <span class="text-xs text-textcolor2">
                기본값은 꺼짐입니다. 중요한 데이터가 있다면 수동 정리를 권장합니다.
            </span>
        </div>
    </div>
{/if}
