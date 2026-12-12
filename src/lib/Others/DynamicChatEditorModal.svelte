<script lang="ts">
    import { onDestroy, onMount, tick } from 'svelte';
    import {
        ArrowDownIcon,
        ArrowUpIcon,
        CheckIcon,
        ChevronDownIcon,
        ChevronRightIcon,
        ChevronUpIcon,
        CopyIcon,
        DownloadIcon,
        EyeIcon,
        FileCodeIcon,
        FileTextIcon,
        ImageIcon,
        Maximize2Icon,
        MinusIcon,
        PlusIcon,
        RefreshCwIcon,
        ReplaceIcon,
        SearchIcon,
        SlidersHorizontalIcon,
        Trash2Icon,
        Undo2Icon,
        WrapTextIcon,
        XIcon,
    } from '@lucide/svelte';
    import { v4 as uuidv4 } from 'uuid';
    import { DBState, ReloadGUIPointer } from 'src/ts/stores.svelte';
    import type { character, groupChat, Message } from 'src/ts/storage/database.svelte';
    import { closeDynamicChatEditor, dynamicChatEditorStore } from 'src/ts/gui/dynamicChatEditorStore.svelte';
    import { openFullscreenEditor } from 'src/ts/gui/fullscreenEditorStore.svelte';
    import { alertConfirm, alertError, alertNormal } from 'src/ts/alert';
    import {
        buildHtmlLogPreview,
        buildPlainTextLog,
        exportLogAsHtml,
        exportLogAsPng,
        exportLogAsText,
        type LogExportMessageItem,
        type LogExportOptions,
    } from 'src/ts/gui/chatLogExporter';
    import LineNumberTextArea, { type TextMatchRange } from './LineNumberTextArea.svelte';

    const FONT_SIZE_KEY = 'risu_dce_font_size';

    function loadFontSize(): number {
        try {
            const raw = localStorage.getItem(FONT_SIZE_KEY);
            const n = raw ? parseInt(raw, 10) : NaN;
            if (Number.isFinite(n) && n >= 10 && n <= 22) return n;
        } catch {}
        return 13;
    }

    interface DraftMessage {
        uid: string;
        role: 'user' | 'char';
        data: string;
        /** Preserve every original RisuAI Message property untouched for 100% save compatibility */
        original: Message;
    }

    const charIndex = dynamicChatEditorStore.charIndex;
    const chatIndex = dynamicChatEditorStore.chatIndex;
    const targetChar = DBState.db.characters[charIndex] as character | groupChat | undefined;
    const targetChat = targetChar?.chats?.[chatIndex];

    function getOriginalFirstMessage(): string {
        if (!targetChar || targetChar.type === 'group') return '';
        const fmIdx = targetChat?.fmIndex ?? -1;
        if (fmIdx === -1) return targetChar.firstMessage ?? '';
        return targetChar.alternateGreetings?.[fmIdx] ?? targetChar.firstMessage ?? '';
    }

    function cloneMessagesFromChat(): DraftMessage[] {
        const list = targetChat?.message ?? [];
        return list.map((m, idx) => {
            const snap = $state.snapshot(m) as Message;
            return {
                uid: snap.chatId || `msg-${idx}-${uuidv4()}`,
                role: snap.role === 'user' ? 'user' : 'char',
                data: snap.data ?? '',
                original: snap,
            };
        });
    }

    let draftMessages = $state<DraftMessage[]>(cloneMessagesFromChat());
    let firstMessageText = $state<string>(getOriginalFirstMessage());
    const initialFirstMessage = getOriginalFirstMessage();
    let includeFirstMsgEdit = $state(false);
    let dirty = $state(false);

    // Undo stack (snapshots of draftMessages for safe bulk replace / delete / reorder)
    let undoStack = $state<DraftMessage[][]>([]);
    function pushUndoSnapshot() {
        const snap = draftMessages.map((m) => ({
            uid: m.uid,
            role: m.role,
            data: m.data,
            original: m.original,
        }));
        undoStack = [...undoStack.slice(-19), snap];
    }
    function performUndo() {
        if (undoStack.length === 0) return;
        const prev = undoStack[undoStack.length - 1];
        undoStack = undoStack.slice(0, -1);
        draftMessages = prev;
        dirty = true;
        showStatusToast('이전 상태로 되돌렸습니다.');
    }

    // View controls
    let fontSize = $state(loadFontSize());
    let wordWrap = $state(true);
    let roleFilter = $state<'all' | 'char' | 'user'>('all');
    let collapsedUids = $state<Set<string>>(new Set());
    let selectedUids = $state<Set<string>>(new Set());
    let jumpInput = $state('');

    // Find & Replace controls
    let showFindBar = $state(true);
    let showReplaceRow = $state(true);
    let searchQuery = $state('');
    let replaceQuery = $state('');
    let caseSensitive = $state(false);
    let useRegex = $state(false);
    let searchOnlySelected = $state(false);
    let activeGlobalMatchIdx = $state(-1);

    // Log Export & Live Preview controls
    let showExportPanel = $state(false);
    let exportPreviewTab = $state<'html' | 'txt'>('html');
    let showExportOptions = $state(true);
    let exportScope = $state<'all' | 'range' | 'selected'>('all');
    let exportIncludeFirst = $state(true);
    let exportRangeStart = $state(1);
    let exportRangeEnd = $state(Math.max(1, targetChat?.message?.length ?? 1));
    let exportIncludeSpeaker = $state(true);
    let exportIncludeAvatars = $state(true);
    let exportIncludeCustomCss = $state(true);
    let exportStripHtmlForText = $state(false);
    let exportImageWidth = $state(720);
    let exportPixelRatio = $state(1.5);
    let exportBusy = $state(false);
    let exportProgress = $state(0);
    let exportProgressLabel = $state('');

    let previewHtml = $state('');
    let previewText = $state('');
    let previewLoading = $state(false);
    let previewError = $state('');
    let previewCount = $state(0);
    let previewSeq = 0;
    let previewDebounceTimer: ReturnType<typeof setTimeout> | null = null;

    let statusToast = $state('');
    let statusTimer: ReturnType<typeof setTimeout> | null = null;

    function showStatusToast(msg: string) {
        statusToast = msg;
        if (statusTimer) clearTimeout(statusTimer);
        statusTimer = setTimeout(() => {
            statusToast = '';
            statusTimer = null;
        }, 2800);
    }

    // Component refs for scrolling & focusing search hits
    let cardEls = $state<Record<string, HTMLDivElement | null>>({});
    let editorRefs = $state<Record<string, any>>({});
    let searchInputEl: HTMLInputElement | null = $state(null);

    function adjustFontSize(delta: number) {
        const next = Math.max(10, Math.min(22, fontSize + delta));
        fontSize = next;
        try {
            localStorage.setItem(FONT_SIZE_KEY, String(next));
        } catch {}
    }

    function toggleCollapse(uid: string) {
        const next = new Set(collapsedUids);
        if (next.has(uid)) next.delete(uid);
        else next.add(uid);
        collapsedUids = next;
    }

    function setAllCollapsed(collapsed: boolean) {
        if (!collapsed) {
            collapsedUids = new Set();
        } else {
            collapsedUids = new Set(draftMessages.map((m) => m.uid));
        }
    }

    function toggleSelect(uid: string) {
        const next = new Set(selectedUids);
        if (next.has(uid)) next.delete(uid);
        else next.add(uid);
        selectedUids = next;
    }

    function selectAllVisible() {
        const next = new Set(selectedUids);
        for (const item of visibleEntries) {
            next.add(item.msg.uid);
        }
        selectedUids = next;
    }

    function clearSelection() {
        selectedUids = new Set();
    }

    let visibleEntries = $derived.by(() => {
        const out: { idx: number; msg: DraftMessage }[] = [];
        for (let i = 0; i < draftMessages.length; i++) {
            const msg = draftMessages[i];
            if (roleFilter !== 'all' && msg.role !== roleFilter) continue;
            out.push({ idx: i, msg });
        }
        return out;
    });

    interface GlobalMatch {
        msgIndex: number;
        uid: string;
        start: number;
        end: number;
        globalIndex: number;
    }

    let globalSearchResult = $derived.by<{
        all: GlobalMatch[];
        byUid: Record<string, TextMatchRange[]>;
        matchedMsgCount: number;
        error: string;
    }>(() => {
        if (!searchQuery) {
            return { all: [], byUid: {}, matchedMsgCount: 0, error: '' };
        }
        const all: GlobalMatch[] = [];
        const byUid: Record<string, TextMatchRange[]> = {};
        let matchedMsgCount = 0;

        let re: RegExp | null = null;
        if (useRegex) {
            try {
                re = new RegExp(searchQuery, caseSensitive ? 'g' : 'gi');
            } catch (err: any) {
                return { all: [], byUid: {}, matchedMsgCount: 0, error: err?.message ?? '잘못된 정규식' };
            }
        }
        const needle = caseSensitive ? searchQuery : searchQuery.toLowerCase();

        for (let i = 0; i < draftMessages.length; i++) {
            const msg = draftMessages[i];
            if (searchOnlySelected && !selectedUids.has(msg.uid)) continue;
            const text = msg.data ?? '';
            if (!text) continue;
            const localList: TextMatchRange[] = [];

            if (re) {
                re.lastIndex = 0;
                let m: RegExpExecArray | null;
                let guard = 0;
                while ((m = re.exec(text)) !== null && guard < 5000 && all.length < 20000) {
                    guard++;
                    if (m[0].length === 0) {
                        re.lastIndex++;
                        continue;
                    }
                    const gIdx = all.length;
                    const item: GlobalMatch = {
                        msgIndex: i,
                        uid: msg.uid,
                        start: m.index,
                        end: m.index + m[0].length,
                        globalIndex: gIdx,
                    };
                    all.push(item);
                    localList.push({ start: item.start, end: item.end, globalIndex: gIdx });
                }
            } else if (needle.length > 0) {
                const hay = caseSensitive ? text : text.toLowerCase();
                let pos = 0;
                const step = needle.length;
                while (all.length < 20000) {
                    const found = hay.indexOf(needle, pos);
                    if (found === -1) break;
                    const gIdx = all.length;
                    const item: GlobalMatch = {
                        msgIndex: i,
                        uid: msg.uid,
                        start: found,
                        end: found + step,
                        globalIndex: gIdx,
                    };
                    all.push(item);
                    localList.push({ start: item.start, end: item.end, globalIndex: gIdx });
                    pos = found + step;
                }
            }

            if (localList.length > 0) {
                byUid[msg.uid] = localList;
                matchedMsgCount++;
            }
        }

        return { all, byUid, matchedMsgCount, error: '' };
    });

    $effect(() => {
        const len = globalSearchResult.all.length;
        if (len === 0) {
            activeGlobalMatchIdx = -1;
        } else if (activeGlobalMatchIdx < 0 || activeGlobalMatchIdx >= len) {
            activeGlobalMatchIdx = 0;
        }
    });

    async function revealGlobalMatch(idx: number) {
        const list = globalSearchResult.all;
        if (list.length === 0) return;
        const safe = ((idx % list.length) + list.length) % list.length;
        activeGlobalMatchIdx = safe;
        const hit = list[safe];

        // If filtered out by roleFilter, switch to 'all'
        if (roleFilter !== 'all' && draftMessages[hit.msgIndex]?.role !== roleFilter) {
            roleFilter = 'all';
        }
        // Uncollapse if collapsed
        if (collapsedUids.has(hit.uid)) {
            const next = new Set(collapsedUids);
            next.delete(hit.uid);
            collapsedUids = next;
        }
        await tick();
        const card = cardEls[hit.uid];
        if (card) {
            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        const ed = editorRefs[hit.uid];
        if (ed && typeof ed.focusAndRevealRange === 'function') {
            ed.focusAndRevealRange(hit.start, hit.end);
        }
    }

    function replaceCurrentMatch() {
        const list = globalSearchResult.all;
        if (!searchQuery || list.length === 0 || activeGlobalMatchIdx < 0) return;
        const hit = list[activeGlobalMatchIdx];
        const msg = draftMessages[hit.msgIndex];
        if (!msg) return;

        pushUndoSnapshot();
        const rawMatched = msg.data.slice(hit.start, hit.end);
        let replacement = replaceQuery;
        if (useRegex) {
            try {
                const singleRe = new RegExp(searchQuery, caseSensitive ? '' : 'i');
                replacement = rawMatched.replace(singleRe, replaceQuery);
            } catch {
                return;
            }
        }
        msg.data = msg.data.slice(0, hit.start) + replacement + msg.data.slice(hit.end);
        dirty = true;
        showStatusToast(`#${hit.msgIndex + 1} 메시지에서 1건 바꿈`);
        tick().then(() => {
            if (globalSearchResult.all.length > 0) {
                revealGlobalMatch(Math.min(activeGlobalMatchIdx, globalSearchResult.all.length - 1));
            }
        });
    }

    function replaceAllMatches() {
        if (!searchQuery || globalSearchResult.all.length === 0) return;
        const totalCount = globalSearchResult.all.length;
        pushUndoSnapshot();

        let replacedMsgs = 0;
        let replacedHits = 0;

        for (let i = 0; i < draftMessages.length; i++) {
            const msg = draftMessages[i];
            if (searchOnlySelected && !selectedUids.has(msg.uid)) continue;
            const text = msg.data ?? '';
            if (!text) continue;

            if (useRegex) {
                try {
                    const re = new RegExp(searchQuery, caseSensitive ? 'g' : 'gi');
                    let localHits = 0;
                    const nextText = text.replace(re, (...args) => {
                        localHits++;
                        // Support $1, $&, etc. via single-match replace
                        const matchStr = args[0] as string;
                        const singleRe = new RegExp(searchQuery, caseSensitive ? '' : 'i');
                        return matchStr.replace(singleRe, replaceQuery);
                    });
                    if (localHits > 0) {
                        msg.data = nextText;
                        replacedMsgs++;
                        replacedHits += localHits;
                    }
                } catch {
                    return;
                }
            } else {
                const hay = caseSensitive ? text : text.toLowerCase();
                const needle = caseSensitive ? searchQuery : searchQuery.toLowerCase();
                if (!needle) continue;
                let pos = 0;
                let out = '';
                let localHits = 0;
                while (true) {
                    const found = hay.indexOf(needle, pos);
                    if (found === -1) break;
                    out += text.slice(pos, found) + replaceQuery;
                    pos = found + needle.length;
                    localHits++;
                }
                if (localHits > 0) {
                    out += text.slice(pos);
                    msg.data = out;
                    replacedMsgs++;
                    replacedHits += localHits;
                }
            }
        }

        if (replacedHits > 0) {
            dirty = true;
            showStatusToast(`${replacedMsgs}개 메시지에서 총 ${replacedHits}건 변경됨 (실행 취소 가능)`);
        } else {
            showStatusToast(`변경된 항목 없음 (${totalCount}건 확인)`);
        }
    }

    function toggleRole(idx: number) {
        pushUndoSnapshot();
        draftMessages[idx].role = draftMessages[idx].role === 'user' ? 'char' : 'user';
        dirty = true;
    }

    function moveMessage(idx: number, delta: -1 | 1) {
        const target = idx + delta;
        if (target < 0 || target >= draftMessages.length) return;
        pushUndoSnapshot();
        const copy = [...draftMessages];
        const tmp = copy[idx];
        copy[idx] = copy[target];
        copy[target] = tmp;
        draftMessages = copy;
        dirty = true;
    }

    function insertMessageAfter(idx: number, role: 'user' | 'char') {
        pushUndoSnapshot();
        const newId = uuidv4();
        const freshMessage: Message = {
            role,
            data: '',
            chatId: newId,
            time: Date.now(),
        };
        const item: DraftMessage = {
            uid: newId,
            role,
            data: '',
            original: freshMessage,
        };
        const copy = [...draftMessages];
        copy.splice(idx + 1, 0, item);
        draftMessages = copy;
        dirty = true;
        exportRangeEnd = Math.max(exportRangeEnd, copy.length);
        tick().then(() => {
            const card = cardEls[newId];
            card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
    }

    async function deleteMessageAt(idx: number) {
        const ok = await alertConfirm(`#${idx + 1} 메시지를 삭제할까요? (실행 취소 가능)`);
        if (!ok) return;
        pushUndoSnapshot();
        const copy = [...draftMessages];
        const removed = copy.splice(idx, 1)[0];
        draftMessages = copy;
        if (removed && selectedUids.has(removed.uid)) {
            const ns = new Set(selectedUids);
            ns.delete(removed.uid);
            selectedUids = ns;
        }
        dirty = true;
    }

    function openSingleMessageFullscreen(idx: number) {
        const msg = draftMessages[idx];
        if (!msg) return;
        openFullscreenEditor({
            title: `#${idx + 1} (${msg.role === 'user' ? '유저' : '봇'}) 메시지`,
            value: msg.data,
            onSave: (val) => {
                if (val !== msg.data) {
                    pushUndoSnapshot();
                    msg.data = val;
                    dirty = true;
                }
            },
        });
    }

    async function jumpToMessage() {
        const n = parseInt(jumpInput.trim(), 10);
        if (!Number.isFinite(n) || n < 1 || n > draftMessages.length) {
            showStatusToast(`1 ~ ${draftMessages.length} 사이 번호를 입력하세요.`);
            return;
        }
        const msg = draftMessages[n - 1];
        if (roleFilter !== 'all' && msg.role !== roleFilter) {
            roleFilter = 'all';
        }
        if (collapsedUids.has(msg.uid)) {
            const next = new Set(collapsedUids);
            next.delete(msg.uid);
            collapsedUids = next;
        }
        await tick();
        cardEls[msg.uid]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function saveChanges() {
        if (!targetChar || !targetChat) {
            closeDynamicChatEditor();
            return;
        }

        // Write ONLY 100% standard RisuAI Message objects — zero custom schema fields!
        const finalMessages: Message[] = draftMessages.map((d) => {
            const base = { ...d.original };
            base.role = d.role;
            base.data = d.data;
            return base;
        });

        targetChat.message = finalMessages;

        if (includeFirstMsgEdit && targetChar.type !== 'group' && firstMessageText !== initialFirstMessage) {
            const fmIdx = targetChat.fmIndex ?? -1;
            if (fmIdx === -1) {
                targetChar.firstMessage = firstMessageText;
            } else if (targetChar.alternateGreetings && fmIdx < targetChar.alternateGreetings.length) {
                targetChar.alternateGreetings[fmIdx] = firstMessageText;
            }
        }

        $ReloadGUIPointer += 1;
        dirty = false;
        alertNormal('다이나믹 편집 내용이 저장되었습니다.');
        closeDynamicChatEditor();
    }

    async function requestClose() {
        if (dirty || (includeFirstMsgEdit && firstMessageText !== initialFirstMessage)) {
            const discard = await alertConfirm('저장하지 않은 변경 사항이 있습니다. 저장하지 않고 닫을까요?');
            if (!discard) return;
        }
        closeDynamicChatEditor();
    }

    // Build messages list for log export (uses current draft so even unsaved edits can be exported!)
    function collectExportMessages(): LogExportMessageItem[] {
        const out: LogExportMessageItem[] = [];
        if (exportIncludeFirst && targetChar && targetChar.type !== 'group') {
            const fm = firstMessageText;
            if (fm && fm !== '{{none}}' && fm !== '{{blank}}') {
                out.push({
                    index: -1,
                    role: 'char',
                    data: fm,
                    name: targetChar.name,
                });
            }
        }

        if (exportScope === 'all') {
            for (let i = 0; i < draftMessages.length; i++) {
                const m = draftMessages[i];
                out.push({
                    index: i,
                    role: m.role,
                    data: m.data,
                    name: m.original.name,
                    time: m.original.time,
                });
            }
        } else if (exportScope === 'range') {
            const start = Math.max(1, Math.min(draftMessages.length, Number(exportRangeStart) || 1));
            const end = Math.max(start, Math.min(draftMessages.length, Number(exportRangeEnd) || draftMessages.length));
            for (let i = start - 1; i <= end - 1; i++) {
                const m = draftMessages[i];
                if (!m) continue;
                out.push({
                    index: i,
                    role: m.role,
                    data: m.data,
                    name: m.original.name,
                    time: m.original.time,
                });
            }
        } else if (exportScope === 'selected') {
            for (let i = 0; i < draftMessages.length; i++) {
                const m = draftMessages[i];
                if (!selectedUids.has(m.uid)) continue;
                out.push({
                    index: i,
                    role: m.role,
                    data: m.data,
                    name: m.original.name,
                    time: m.original.time,
                });
            }
        }
        return out;
    }

    async function refreshExportPreview() {
        if (!showExportPanel || !targetChar || !targetChat) return;
        const mySeq = ++previewSeq;
        const items = collectExportMessages();
        previewCount = items.length;
        previewError = '';

        if (items.length === 0) {
            previewHtml = '';
            previewText = '';
            previewLoading = false;
            return;
        }

        previewLoading = true;
        const opts: LogExportOptions = {
            char: targetChar,
            chatName: targetChat.name || 'Chat',
            messages: items,
            includeSpeakerNames: exportIncludeSpeaker,
            includeAvatars: exportIncludeAvatars,
            includeCustomCss: exportIncludeCustomCss,
            stripHtmlForText: exportStripHtmlForText,
            imageWidthPx: exportImageWidth,
            pixelRatio: exportPixelRatio,
        };

        try {
            if (exportPreviewTab === 'html') {
                const html = await buildHtmlLogPreview(opts);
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
        if (!showExportPanel) return;
        if (previewDebounceTimer) clearTimeout(previewDebounceTimer);
        previewDebounceTimer = setTimeout(() => {
            previewDebounceTimer = null;
            void refreshExportPreview();
        }, 160);
    }

    $effect(() => {
        if (!showExportPanel) return;
        void exportPreviewTab;
        void exportScope;
        void exportIncludeFirst;
        void exportRangeStart;
        void exportRangeEnd;
        void exportIncludeSpeaker;
        void exportIncludeAvatars;
        void exportIncludeCustomCss;
        void exportStripHtmlForText;
        void exportImageWidth;
        void selectedUids;
        void draftMessages.length;
        schedulePreviewRefresh();
    });

    async function runLogExport(format: 'txt' | 'html' | 'png', mode: 'copy' | 'save') {
        if (exportBusy || !targetChar || !targetChat) return;
        const items = collectExportMessages();
        if (items.length === 0) {
            alertError('추출할 메시지가 없습니다. 범위 또는 선택 항목을 확인해 주세요.');
            return;
        }

        exportBusy = true;
        exportProgress = 5;
        exportProgressLabel = '준비 중...';

        const opts: LogExportOptions = {
            char: targetChar,
            chatName: targetChat.name || 'Chat',
            messages: items,
            includeSpeakerNames: exportIncludeSpeaker,
            includeAvatars: exportIncludeAvatars,
            includeCustomCss: exportIncludeCustomCss,
            stripHtmlForText: exportStripHtmlForText,
            imageWidthPx: exportImageWidth,
            pixelRatio: exportPixelRatio,
            onProgress: (pct, label) => {
                exportProgress = pct;
                exportProgressLabel = label;
            },
        };

        try {
            if (format === 'txt') {
                await exportLogAsText(opts, mode);
                showStatusToast(mode === 'copy' ? '텍스트 로그가 클립보드에 복사되었습니다.' : 'TXT 로그 파일이 저장되었습니다.');
            } else if (format === 'html') {
                await exportLogAsHtml(opts, mode);
                showStatusToast(mode === 'copy' ? '에셋 포함 HTML 로그가 복사되었습니다.' : '에셋 포함 HTML 로그가 저장되었습니다.');
            } else {
                const res = await exportLogAsPng(opts, mode);
                if (mode === 'copy') {
                    showStatusToast('PNG 이미지가 클립보드에 복사되었습니다.');
                } else if (res.partCount > 1) {
                    showStatusToast(`긴 로그가 ${res.partCount}장의 PNG 파일로 분할 저장되었습니다.`);
                } else {
                    showStatusToast('PNG 로그 이미지가 저장되었습니다.');
                }
            }
            exportProgress = 100;
            exportProgressLabel = '완료!';
        } catch (err: any) {
            console.error('[DynamicChatEditor] export failed:', err);
            alertError(`로그 추출 실패: ${err?.message ?? String(err)}`);
        } finally {
            exportBusy = false;
        }
    }

    function handleKeydown(e: KeyboardEvent) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
            e.preventDefault();
            showFindBar = true;
            tick().then(() => searchInputEl?.focus());
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'h') {
            e.preventDefault();
            showFindBar = true;
            showReplaceRow = true;
            tick().then(() => searchInputEl?.focus());
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            saveChanges();
        } else if (e.key === 'Escape' && !exportBusy) {
            if (showExportPanel) {
                showExportPanel = false;
            }
        }
    }

    onMount(() => {
        window.addEventListener('keydown', handleKeydown);
    });

    onDestroy(() => {
        window.removeEventListener('keydown', handleKeydown);
        if (statusTimer) clearTimeout(statusTimer);
        if (previewDebounceTimer) clearTimeout(previewDebounceTimer);
    });
</script>

<div class="fixed inset-0 z-[950] bg-[#0f1115] text-[#e6eaf2] flex flex-col overflow-hidden">
    <!-- Top Header -->
    <header class="shrink-0 bg-[#181b21] border-b border-white/10 px-3 py-2 flex items-center justify-between gap-2">
        <div class="min-w-0 flex items-center gap-2">
            <div class="font-bold text-sm sm:text-base truncate">
                다이나믹 편집
                {#if targetChat?.name}
                    <span class="text-xs font-normal text-[#9aa4b6]">· {targetChat.name}</span>
                {/if}
            </div>
            <span class="shrink-0 text-[11px] px-1.5 py-0.5 rounded bg-white/10 text-[#cbd5e1]">
                {draftMessages.length}개
            </span>
            {#if dirty}
                <span class="shrink-0 text-[11px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-400/30">
                    수정됨
                </span>
            {/if}
        </div>

        <div class="shrink-0 flex items-center gap-1.5">
            {#if undoStack.length > 0}
                <button
                    type="button"
                    class="p-1.5 rounded bg-white/5 hover:bg-white/15 text-[#cbd5e1] transition-colors"
                    title="실행 취소"
                    onclick={performUndo}
                >
                    <Undo2Icon size={16} />
                </button>
            {/if}
            <button
                type="button"
                class={`px-2 py-1.5 rounded text-xs font-medium flex items-center gap-1 transition-colors ${showFindBar ? 'bg-blue-600 text-white' : 'bg-white/5 text-[#cbd5e1]'}`}
                onclick={() => {
                    showFindBar = !showFindBar;
                    if (showFindBar) tick().then(() => searchInputEl?.focus());
                }}
            >
                <SearchIcon size={14} />
                <span class="hidden sm:inline">찾기/바꾸기</span>
            </button>
            <button
                type="button"
                class={`px-2 py-1.5 rounded text-xs font-medium flex items-center gap-1 transition-colors ${showExportPanel ? 'bg-emerald-600 text-white' : 'bg-emerald-500/20 text-emerald-300'}`}
                onclick={() => {
                    showExportPanel = !showExportPanel;
                    exportRangeEnd = Math.max(1, draftMessages.length);
                }}
            >
                <DownloadIcon size={14} />
                <span>로그 추출</span>
            </button>
            <button
                type="button"
                class="px-2.5 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1 transition-colors"
                onclick={saveChanges}
            >
                <CheckIcon size={14} />
                <span>저장</span>
            </button>
            <button
                type="button"
                class="p-1.5 rounded bg-white/5 hover:bg-red-500/30 text-[#cbd5e1] transition-colors"
                title="닫기"
                onclick={requestClose}
            >
                <XIcon size={16} />
            </button>
        </div>
    </header>

    <!-- Find & Replace Bar -->
    {#if showFindBar}
        <div class="shrink-0 bg-[#15181e] border-b border-white/10 px-3 py-2 space-y-1.5">
            <div class="flex flex-wrap items-center gap-1.5">
                <div class="relative flex-1 min-w-[160px] flex items-center">
                    <input
                        bind:this={searchInputEl}
                        type="text"
                        bind:value={searchQuery}
                        placeholder="전체 아웃풋에서 찾기..."
                        class="w-full bg-[#0d0f13] border border-white/15 focus:border-blue-500 rounded px-2.5 py-1.5 text-xs text-[#e6eaf2] outline-none"
                        onkeydown={(e) => {
                            if (e.key === 'Enter') {
                                e.preventDefault();
                                revealGlobalMatch(activeGlobalMatchIdx + (e.shiftKey ? -1 : 1));
                            }
                        }}
                    />
                </div>
                <button
                    type="button"
                    class={`px-2 py-1.5 rounded text-xs font-mono border transition-colors ${caseSensitive ? 'bg-blue-600 border-blue-400 text-white' : 'bg-white/5 border-white/10 text-[#9aa4b6]'}`}
                    title="대소문자 구분"
                    onclick={() => (caseSensitive = !caseSensitive)}
                >
                    Aa
                </button>
                <button
                    type="button"
                    class={`px-2 py-1.5 rounded text-xs font-mono border transition-colors ${useRegex ? 'bg-blue-600 border-blue-400 text-white' : 'bg-white/5 border-white/10 text-[#9aa4b6]'}`}
                    title="정규식 사용"
                    onclick={() => (useRegex = !useRegex)}
                >
                    .*
                </button>
                <button
                    type="button"
                    class={`px-2 py-1.5 rounded text-xs border transition-colors ${searchOnlySelected ? 'bg-purple-600 border-purple-400 text-white' : 'bg-white/5 border-white/10 text-[#9aa4b6]'}`}
                    title="체크한 메시지만 검색/바꾸기"
                    onclick={() => (searchOnlySelected = !searchOnlySelected)}
                >
                    체크만
                </button>
                <span class="text-[11px] text-[#9aa4b6] px-1 min-w-[66px] text-center">
                    {#if globalSearchResult.error}
                        <span class="text-red-400">정규식 오류</span>
                    {:else if globalSearchResult.all.length > 0}
                        {activeGlobalMatchIdx + 1}/{globalSearchResult.all.length}
                    {:else if searchQuery}
                        0/0
                    {:else}
                        -
                    {/if}
                </span>
                <button
                    type="button"
                    class="p-1.5 rounded bg-white/5 hover:bg-white/15 disabled:opacity-35"
                    disabled={globalSearchResult.all.length === 0}
                    title="이전 찾기"
                    onclick={() => revealGlobalMatch(activeGlobalMatchIdx - 1)}
                >
                    <ChevronUpIcon size={14} />
                </button>
                <button
                    type="button"
                    class="p-1.5 rounded bg-white/5 hover:bg-white/15 disabled:opacity-35"
                    disabled={globalSearchResult.all.length === 0}
                    title="다음 찾기"
                    onclick={() => revealGlobalMatch(activeGlobalMatchIdx + 1)}
                >
                    <ChevronDownIcon size={14} />
                </button>
                <button
                    type="button"
                    class={`p-1.5 rounded border transition-colors ${showReplaceRow ? 'bg-blue-600/30 border-blue-400/50' : 'bg-white/5 border-white/10'}`}
                    title="단어 바꾸기 열기/닫기"
                    onclick={() => (showReplaceRow = !showReplaceRow)}
                >
                    <ReplaceIcon size={14} />
                </button>
            </div>

            {#if showReplaceRow}
                <div class="flex flex-wrap items-center gap-1.5">
                    <input
                        type="text"
                        bind:value={replaceQuery}
                        placeholder="바꿀 단어 입력..."
                        class="flex-1 min-w-[160px] bg-[#0d0f13] border border-white/15 focus:border-blue-500 rounded px-2.5 py-1.5 text-xs text-[#e6eaf2] outline-none"
                        onkeydown={(e) => {
                            if (e.key === 'Enter') {
                                e.preventDefault();
                                replaceCurrentMatch();
                            }
                        }}
                    />
                    <button
                        type="button"
                        class="px-2.5 py-1.5 rounded bg-white/10 hover:bg-white/20 disabled:opacity-35 text-xs font-medium"
                        disabled={globalSearchResult.all.length === 0}
                        onclick={replaceCurrentMatch}
                    >
                        바꾸기
                    </button>
                    <button
                        type="button"
                        class="px-2.5 py-1.5 rounded bg-amber-600 hover:bg-amber-500 disabled:opacity-35 text-white text-xs font-medium"
                        disabled={globalSearchResult.all.length === 0}
                        onclick={replaceAllMatches}
                    >
                        모두 바꾸기 ({globalSearchResult.all.length})
                    </button>
                </div>
            {/if}
        </div>
    {/if}

    <!-- Secondary View Toolbar -->
    <div class="shrink-0 bg-[#12151a] border-b border-white/10 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div class="flex flex-wrap items-center gap-1">
            <button
                type="button"
                class={`px-2 py-1 rounded ${roleFilter === 'all' ? 'bg-white/15 text-white' : 'text-[#9aa4b6]'}`}
                onclick={() => (roleFilter = 'all')}
            >
                전체
            </button>
            <button
                type="button"
                class={`px-2 py-1 rounded ${roleFilter === 'char' ? 'bg-emerald-600/30 text-emerald-300' : 'text-[#9aa4b6]'}`}
                onclick={() => (roleFilter = 'char')}
            >
                봇
            </button>
            <button
                type="button"
                class={`px-2 py-1 rounded ${roleFilter === 'user' ? 'bg-blue-600/30 text-blue-300' : 'text-[#9aa4b6]'}`}
                onclick={() => (roleFilter = 'user')}
            >
                유저
            </button>
            <span class="text-white/15 mx-0.5">|</span>
            <button
                type="button"
                class="px-2 py-1 rounded bg-white/5 hover:bg-white/10 text-[#cbd5e1]"
                onclick={selectAllVisible}
            >
                전체 체크
            </button>
            {#if selectedUids.size > 0}
                <button
                    type="button"
                    class="px-2 py-1 rounded bg-white/5 hover:bg-white/10 text-amber-300"
                    onclick={clearSelection}
                >
                    선택 해제 ({selectedUids.size})
                </button>
            {/if}
        </div>

        <div class="flex flex-wrap items-center gap-1.5">
            <div class="flex items-center gap-1">
                <input
                    type="number"
                    min="1"
                    max={Math.max(1, draftMessages.length)}
                    bind:value={jumpInput}
                    placeholder="#이동"
                    class="w-16 bg-[#0d0f13] border border-white/15 rounded px-1.5 py-0.5 text-xs text-[#e6eaf2] outline-none"
                    onkeydown={(e) => {
                        if (e.key === 'Enter') jumpToMessage();
                    }}
                />
                <button
                    type="button"
                    class="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-xs"
                    onclick={jumpToMessage}
                >
                    이동
                </button>
            </div>
            <button
                type="button"
                class="px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 text-[#cbd5e1]"
                onclick={() => setAllCollapsed(collapsedUids.size < draftMessages.length)}
            >
                {collapsedUids.size < draftMessages.length ? '모두 접기' : '모두 펼치기'}
            </button>
            <button
                type="button"
                class={`p-1 rounded border transition-colors ${wordWrap ? 'bg-blue-600/30 border-blue-400/50' : 'bg-white/5 border-white/10'}`}
                title="자동 줄바꿈"
                onclick={() => (wordWrap = !wordWrap)}
            >
                <WrapTextIcon size={13} />
            </button>
            <div class="flex items-center rounded bg-white/5 border border-white/10">
                <button type="button" class="px-1.5 py-0.5 hover:bg-white/10" onclick={() => adjustFontSize(-1)}>
                    <MinusIcon size={12} />
                </button>
                <span class="px-1 text-[11px] text-[#cbd5e1]">{fontSize}</span>
                <button type="button" class="px-1.5 py-0.5 hover:bg-white/10" onclick={() => adjustFontSize(1)}>
                    <PlusIcon size={12} />
                </button>
            </div>
        </div>
    </div>

    <!-- Status Toast Banner -->
    {#if statusToast}
        <div class="shrink-0 bg-blue-600/25 border-b border-blue-400/30 text-blue-200 text-xs px-3 py-1.5 text-center font-medium">
            {statusToast}
        </div>
    {/if}

    <!-- Full-screen Log Export & Live Preview Overlay -->
    {#if showExportPanel}
        <div class="fixed inset-0 z-[970] bg-[#0e1117] text-[#e6eaf2] flex flex-col overflow-hidden">
            <!-- Preview Top Bar -->
            <div class="shrink-0 bg-[#171b24] border-b border-emerald-500/30 px-3 py-2 flex items-center justify-between gap-2">
                <div class="min-w-0 flex items-center gap-2">
                    <EyeIcon size={16} class="text-emerald-400 shrink-0" />
                    <span class="text-sm font-bold text-emerald-300 truncate">로그 추출 미리보기</span>
                    <span class="shrink-0 text-[11px] px-1.5 py-0.5 rounded bg-white/10 text-[#cbd5e1]">
                        {previewCount}개
                    </span>
                </div>
                <div class="shrink-0 flex items-center gap-1.5">
                    <button
                        type="button"
                        class={`px-2 py-1 rounded text-xs border flex items-center gap-1 transition-colors ${showExportOptions ? 'bg-emerald-600/25 border-emerald-400/50 text-emerald-200' : 'bg-white/5 border-white/10 text-[#cbd5e1]'}`}
                        onclick={() => (showExportOptions = !showExportOptions)}
                    >
                        <SlidersHorizontalIcon size={13} />
                        <span>설정</span>
                    </button>
                    <button
                        type="button"
                        class="p-1.5 rounded bg-white/5 hover:bg-white/15 text-[#cbd5e1] disabled:opacity-40"
                        disabled={previewLoading}
                        title="미리보기 새로고침"
                        onclick={() => void refreshExportPreview()}
                    >
                        <RefreshCwIcon size={14} class={previewLoading ? 'animate-spin' : ''} />
                    </button>
                    <button
                        type="button"
                        class="p-1.5 rounded bg-white/5 hover:bg-red-500/30 text-[#cbd5e1]"
                        title="미리보기 닫기"
                        onclick={() => (showExportPanel = false)}
                    >
                        <XIcon size={16} />
                    </button>
                </div>
            </div>

            <!-- Preview Format Tabs -->
            <div class="shrink-0 bg-[#131720] border-b border-white/10 px-3 py-1.5 flex items-center justify-between gap-2">
                <div class="flex items-center gap-1.5">
                    <button
                        type="button"
                        class={`px-3 py-1 rounded text-xs font-medium flex items-center gap-1.5 transition-colors ${exportPreviewTab === 'html' ? 'bg-emerald-600 text-white' : 'bg-white/5 text-[#9aa4b6] hover:text-white'}`}
                        onclick={() => (exportPreviewTab = 'html')}
                    >
                        <ImageIcon size={13} />
                        <span>HTML · PNG 미리보기</span>
                    </button>
                    <button
                        type="button"
                        class={`px-3 py-1 rounded text-xs font-medium flex items-center gap-1.5 transition-colors ${exportPreviewTab === 'txt' ? 'bg-sky-600 text-white' : 'bg-white/5 text-[#9aa4b6] hover:text-white'}`}
                        onclick={() => (exportPreviewTab = 'txt')}
                    >
                        <FileTextIcon size={13} />
                        <span>텍스트 (TXT) 미리보기</span>
                    </button>
                </div>
                {#if previewLoading}
                    <span class="text-[11px] text-emerald-300">렌더링 중...</span>
                {/if}
            </div>

            <!-- Collapsible Export Options -->
            {#if showExportOptions}
                <div class="shrink-0 bg-[#151a23] border-b border-white/10 px-3 py-2.5 space-y-2 max-h-[34vh] overflow-y-auto">
                    <!-- Scope -->
                    <div class="flex flex-wrap items-center gap-1.5 text-xs">
                        <span class="text-[#9aa4b6] font-medium">범위:</span>
                        <button
                            type="button"
                            class={`px-2 py-1 rounded border ${exportScope === 'all' ? 'bg-emerald-600 border-emerald-400 text-white' : 'bg-white/5 border-white/10'}`}
                            onclick={() => (exportScope = 'all')}
                        >
                            전체 ({draftMessages.length})
                        </button>
                        <button
                            type="button"
                            class={`px-2 py-1 rounded border ${exportScope === 'range' ? 'bg-emerald-600 border-emerald-400 text-white' : 'bg-white/5 border-white/10'}`}
                            onclick={() => (exportScope = 'range')}
                        >
                            번호 범위
                        </button>
                        <button
                            type="button"
                            class={`px-2 py-1 rounded border ${exportScope === 'selected' ? 'bg-emerald-600 border-emerald-400 text-white' : 'bg-white/5 border-white/10'}`}
                            onclick={() => (exportScope = 'selected')}
                        >
                            체크 ({selectedUids.size})
                        </button>

                        {#if exportScope === 'range'}
                            <div class="flex items-center gap-1 ml-1">
                                <input
                                    type="number"
                                    min="1"
                                    max={Math.max(1, draftMessages.length)}
                                    bind:value={exportRangeStart}
                                    class="w-16 bg-[#0d0f13] border border-white/15 rounded px-2 py-0.5 text-xs"
                                />
                                <span>~</span>
                                <input
                                    type="number"
                                    min="1"
                                    max={Math.max(1, draftMessages.length)}
                                    bind:value={exportRangeEnd}
                                    class="w-16 bg-[#0d0f13] border border-white/15 rounded px-2 py-0.5 text-xs"
                                />
                            </div>
                        {/if}
                    </div>

                    <!-- Options -->
                    <div class="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-xs text-[#cbd5e1]">
                        {#if targetChar?.type !== 'group'}
                            <label class="inline-flex items-center gap-1.5 cursor-pointer">
                                <input type="checkbox" bind:checked={exportIncludeFirst} />
                                <span>첫 메시지</span>
                            </label>
                        {/if}
                        <label class="inline-flex items-center gap-1.5 cursor-pointer">
                            <input type="checkbox" bind:checked={exportIncludeSpeaker} />
                            <span>화자 이름</span>
                        </label>
                        <label class="inline-flex items-center gap-1.5 cursor-pointer">
                            <input type="checkbox" bind:checked={exportIncludeAvatars} />
                            <span>프로필 아이콘</span>
                        </label>
                        <label class="inline-flex items-center gap-1.5 cursor-pointer">
                            <input type="checkbox" bind:checked={exportIncludeCustomCss} />
                            <span>커스텀 CSS/백그라운드</span>
                        </label>
                        <label class="inline-flex items-center gap-1.5 cursor-pointer">
                            <input type="checkbox" bind:checked={exportStripHtmlForText} />
                            <span>TXT 태그 제거</span>
                        </label>
                        <div class="inline-flex items-center gap-1.5">
                            <span class="text-[#9aa4b6]">PNG 폭:</span>
                            <select
                                bind:value={exportImageWidth}
                                class="bg-[#0d0f13] border border-white/15 rounded px-1.5 py-0.5 text-xs"
                            >
                                <option value={540}>540px</option>
                                <option value={720}>720px</option>
                                <option value={960}>960px</option>
                            </select>
                        </div>
                    </div>
                </div>
            {/if}

            <!-- Status / Export Progress inside preview -->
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

            <!-- Live Preview Viewport -->
            <div class="flex-1 min-h-0 overflow-hidden relative bg-[#0b0d12]">
                {#if previewError}
                    <div class="p-6 text-center text-sm text-red-400">
                        미리보기 생성 오류: {previewError}
                    </div>
                {:else if previewCount === 0}
                    <div class="p-8 text-center text-sm text-[#9aa4b6]">
                        표시할 메시지가 없습니다. 상단 설정에서 범위나 체크 항목을 선택해 주세요.
                    </div>
                {:else if exportPreviewTab === 'html'}
                    <div class="w-full h-full flex justify-center overflow-auto">
                        <iframe
                            title="로그 추출 HTML/PNG 미리보기"
                            srcdoc={previewHtml}
                            sandbox="allow-same-origin"
                            class="w-full h-full border-0 bg-transparent"
                            style:max-width="{exportImageWidth}px"
                        ></iframe>
                    </div>
                {:else}
                    <div class="w-full h-full overflow-auto p-3 sm:p-4">
                        <pre class="m-0 whitespace-pre-wrap break-words text-xs sm:text-sm leading-relaxed text-[#e6eaf2] font-mono">{previewText}</pre>
                    </div>
                {/if}

                {#if previewLoading}
                    <div class="pointer-events-none absolute top-2 right-3 px-2.5 py-1 rounded-full bg-black/70 border border-emerald-400/40 text-[11px] text-emerald-300 flex items-center gap-1.5">
                        <RefreshCwIcon size={12} class="animate-spin" />
                        <span>미리보기 갱신 중...</span>
                    </div>
                {/if}
            </div>

            <!-- Sticky Bottom Export Action Bar (TXT / HTML / PNG × Copy & Save) -->
            <div class="shrink-0 bg-[#171b24] border-t border-white/10 px-2.5 py-2">
                <div class="grid grid-cols-3 gap-1.5 sm:gap-2">
                    <!-- TXT -->
                    <div class="rounded border border-white/10 bg-[#101319] p-1.5 space-y-1">
                        <div class="text-[11px] font-semibold text-sky-300 flex items-center justify-center gap-1">
                            <FileTextIcon size={12} />
                            <span>TXT</span>
                        </div>
                        <div class="flex gap-1">
                            <button
                                type="button"
                                disabled={exportBusy || previewCount === 0}
                                class="flex-1 py-1.5 rounded bg-white/10 hover:bg-white/20 disabled:opacity-40 text-[11px] flex items-center justify-center gap-0.5"
                                onclick={() => runLogExport('txt', 'copy')}
                            >
                                <CopyIcon size={11} />
                                <span>복사</span>
                            </button>
                            <button
                                type="button"
                                disabled={exportBusy || previewCount === 0}
                                class="flex-1 py-1.5 rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white text-[11px] flex items-center justify-center gap-0.5"
                                onclick={() => runLogExport('txt', 'save')}
                            >
                                <DownloadIcon size={11} />
                                <span>저장</span>
                            </button>
                        </div>
                    </div>

                    <!-- HTML -->
                    <div class="rounded border border-white/10 bg-[#101319] p-1.5 space-y-1">
                        <div class="text-[11px] font-semibold text-amber-300 flex items-center justify-center gap-1">
                            <FileCodeIcon size={12} />
                            <span>HTML</span>
                        </div>
                        <div class="flex gap-1">
                            <button
                                type="button"
                                disabled={exportBusy || previewCount === 0}
                                class="flex-1 py-1.5 rounded bg-white/10 hover:bg-white/20 disabled:opacity-40 text-[11px] flex items-center justify-center gap-0.5"
                                onclick={() => runLogExport('html', 'copy')}
                            >
                                <CopyIcon size={11} />
                                <span>복사</span>
                            </button>
                            <button
                                type="button"
                                disabled={exportBusy || previewCount === 0}
                                class="flex-1 py-1.5 rounded bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white text-[11px] flex items-center justify-center gap-0.5"
                                onclick={() => runLogExport('html', 'save')}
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
                                disabled={exportBusy || previewCount === 0}
                                class="flex-1 py-1.5 rounded bg-white/10 hover:bg-white/20 disabled:opacity-40 text-[11px] flex items-center justify-center gap-0.5"
                                onclick={() => runLogExport('png', 'copy')}
                            >
                                <CopyIcon size={11} />
                                <span>복사</span>
                            </button>
                            <button
                                type="button"
                                disabled={exportBusy || previewCount === 0}
                                class="flex-1 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-[11px] flex items-center justify-center gap-0.5"
                                onclick={() => runLogExport('png', 'save')}
                            >
                                <DownloadIcon size={11} />
                                <span>저장</span>
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    {/if}

    <!-- Main Scrollable Message List -->
    <div class="flex-1 overflow-y-auto px-2.5 sm:px-4 py-3 space-y-3">
        <!-- Optional First Message Card -->
        {#if targetChar && targetChar.type !== 'group'}
            <div class="rounded-md border border-white/10 bg-[#171a21]">
                <div class="flex items-center justify-between px-3 py-2 text-xs">
                    <button
                        type="button"
                        class="flex items-center gap-1.5 font-semibold text-[#cbd5e1]"
                        onclick={() => (includeFirstMsgEdit = !includeFirstMsgEdit)}
                    >
                        {#if includeFirstMsgEdit}
                            <ChevronDownIcon size={14} />
                        {:else}
                            <ChevronRightIcon size={14} />
                        {/if}
                        <span class="px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300">#0 첫 메시지</span>
                        <span class="text-[#9aa4b6] font-normal">(펼쳐서 편집 가능)</span>
                    </button>
                    <span class="text-[11px] text-[#6c7587]">{firstMessageText.length}자</span>
                </div>
                {#if includeFirstMsgEdit}
                    <div class="border-t border-white/10">
                        <LineNumberTextArea
                            bind:value={firstMessageText}
                            {fontSize}
                            {wordWrap}
                            placeholder="첫 메시지..."
                        />
                    </div>
                {/if}
            </div>
        {/if}

        {#if visibleEntries.length === 0}
            <div class="py-12 text-center text-sm text-[#9aa4b6]">
                표시할 메시지가 없습니다.
            </div>
        {:else}
            {#each visibleEntries as entry (entry.msg.uid)}
                {@const idx = entry.idx}
                {@const msg = entry.msg}
                {@const isCollapsed = collapsedUids.has(msg.uid)}
                {@const isSelected = selectedUids.has(msg.uid)}
                {@const msgMatches = globalSearchResult.byUid[msg.uid] ?? []}
                {@const hasActiveMatch = msgMatches.some((m) => m.globalIndex === activeGlobalMatchIdx)}

                <div
                    bind:this={cardEls[msg.uid]}
                    class={`rounded-md border transition-colors bg-[#181b21] ${hasActiveMatch ? 'border-orange-400' : isSelected ? 'border-blue-500/50' : 'border-white/10'}`}
                >
                    <!-- Per-message header bar -->
                    <div class="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 border-b border-white/10 bg-[#1d2129] rounded-t-md">
                        <div class="flex items-center gap-1.5 min-w-0">
                            <input
                                type="checkbox"
                                checked={isSelected}
                                onchange={() => toggleSelect(msg.uid)}
                                class="cursor-pointer accent-emerald-500"
                                title="로그 추출/바꾸기 대상 선택"
                            />
                            <button
                                type="button"
                                class="p-0.5 rounded hover:bg-white/10 text-[#9aa4b6]"
                                onclick={() => toggleCollapse(msg.uid)}
                                title={isCollapsed ? '펼치기' : '접기'}
                            >
                                {#if isCollapsed}
                                    <ChevronRightIcon size={15} />
                                {:else}
                                    <ChevronDownIcon size={15} />
                                {/if}
                            </button>
                            <span class="text-xs font-mono font-bold text-[#cbd5e1]">#{idx + 1}</span>
                            <button
                                type="button"
                                class={`text-[11px] font-semibold px-2 py-0.5 rounded cursor-pointer transition-colors ${msg.role === 'user' ? 'bg-blue-500/20 text-blue-300' : 'bg-emerald-500/20 text-emerald-300'}`}
                                title="클릭하여 봇/유저 역할 전환"
                                onclick={() => toggleRole(idx)}
                            >
                                {msg.role === 'user' ? '유저' : (msg.original.name || '봇')}
                            </button>
                            {#if msgMatches.length > 0}
                                <span class="text-[11px] px-1.5 py-0.5 rounded bg-yellow-500/20 text-yellow-300 font-medium">
                                    일치 {msgMatches.length}
                                </span>
                            {/if}
                            <span class="text-[11px] text-[#6c7587] hidden sm:inline">
                                {(msg.data ?? '').split('\n').length}줄 · {(msg.data ?? '').length}자
                            </span>
                        </div>

                        <div class="flex items-center gap-1">
                            <button
                                type="button"
                                class="p-1 rounded hover:bg-white/10 text-[#9aa4b6] disabled:opacity-30"
                                disabled={idx === 0}
                                title="위로 이동"
                                onclick={() => moveMessage(idx, -1)}
                            >
                                <ArrowUpIcon size={13} />
                            </button>
                            <button
                                type="button"
                                class="p-1 rounded hover:bg-white/10 text-[#9aa4b6] disabled:opacity-30"
                                disabled={idx === draftMessages.length - 1}
                                title="아래로 이동"
                                onclick={() => moveMessage(idx, 1)}
                            >
                                <ArrowDownIcon size={13} />
                            </button>
                            <button
                                type="button"
                                class="p-1 rounded hover:bg-white/10 text-[#9aa4b6]"
                                title="아래에 메시지 추가"
                                onclick={() => insertMessageAfter(idx, msg.role === 'user' ? 'char' : 'user')}
                            >
                                <PlusIcon size={13} />
                            </button>
                            <button
                                type="button"
                                class="p-1 rounded hover:bg-white/10 text-[#9aa4b6]"
                                title="단독 전체화면으로 편집"
                                onclick={() => openSingleMessageFullscreen(idx)}
                            >
                                <Maximize2Icon size={13} />
                            </button>
                            <button
                                type="button"
                                class="p-1 rounded hover:bg-red-500/25 text-[#9aa4b6] hover:text-red-300"
                                title="메시지 삭제"
                                onclick={() => deleteMessageAt(idx)}
                            >
                                <Trash2Icon size={13} />
                            </button>
                        </div>
                    </div>

                    {#if isCollapsed}
                        <!-- svelte-ignore a11y_click_events_have_key_events -->
                        <!-- svelte-ignore a11y_no_static_element_interactions -->
                        <div
                            class="px-3 py-2 text-xs text-[#9aa4b6] truncate cursor-pointer hover:bg-white/5"
                            onclick={() => toggleCollapse(msg.uid)}
                        >
                            {(msg.data ?? '').replace(/\s+/g, ' ').slice(0, 140) || '(빈 메시지)'}
                        </div>
                    {:else}
                        <LineNumberTextArea
                            bind:this={editorRefs[msg.uid]}
                            bind:value={draftMessages[idx].data}
                            {fontSize}
                            {wordWrap}
                            matches={msgMatches}
                            activeGlobalMatchIndex={activeGlobalMatchIdx}
                            oninput={() => (dirty = true)}
                        />
                    {/if}
                </div>
            {/each}
        {/if}

        <!-- Bottom quick add message buttons -->
        <div class="flex items-center justify-center gap-2 pt-2 pb-10">
            <button
                type="button"
                class="px-3 py-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 text-xs font-medium flex items-center gap-1"
                onclick={() => insertMessageAfter(draftMessages.length - 1, 'char')}
            >
                <PlusIcon size={14} />
                <span>봇 메시지 추가</span>
            </button>
            <button
                type="button"
                class="px-3 py-2 rounded-md border border-blue-500/30 bg-blue-500/10 hover:bg-blue-500/20 text-blue-300 text-xs font-medium flex items-center gap-1"
                onclick={() => insertMessageAfter(draftMessages.length - 1, 'user')}
            >
                <PlusIcon size={14} />
                <span>유저 메시지 추가</span>
            </button>
        </div>
    </div>
</div>
