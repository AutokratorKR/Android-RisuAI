<script lang="ts">
    import type { character, groupChat, Message, StreamingDisplayOptimizationMode } from 'src/ts/storage/database.svelte';
    import { mount, onDestroy, unmount } from 'svelte';
    import Chat from './Chat.svelte';
    import { getCharImage } from 'src/ts/characters';
    import { createSimpleCharacter, DBState, selectedCharID, ReloadChatPointer } from 'src/ts/stores.svelte';
    import { chatFoldedStateMessageIndex } from 'src/ts/globalApi.svelte';
    import { isCapacitor } from 'src/ts/platform';
    import { get } from 'svelte/store';
    
    const getCurrentChatRoomId = () => {
        const charId = get(selectedCharID);
        if (charId < 0) return null;
        const char = DBState.db.characters[charId];
        if (!char) return null;
        return char.chats?.[char.chatPage]?.id ?? null;
    };

    let {
        messages,
        currentCharacter,
        onReroll,
        unReroll,
        currentUsername,
        userIcon,
        loadPages,
        userIconPortrait,
        hasNewUnreadMessage = $bindable(false)
    }:{
        messages: Message[]
        currentCharacter: character|groupChat
        onReroll: () => void
        unReroll: () => void
        currentUsername: string
        userIcon: string
        loadPages: number
        userIconPortrait?: boolean
        hasNewUnreadMessage?: boolean
    } = $props();

    let chatBody: HTMLDivElement;
    let hashes: Set<number> = new Set();
    type ChatInstance = {
        updateStreamingDisplay?: (state: {
            isOptimizedStreamingMessage: boolean
            streamingOptimizationMode: StreamingDisplayOptimizationMode
            rawStreamingText: string
        }) => void
    }
    let mountInstances: Map<number, ChatInstance> = new Map();
    let elementByHash: Map<number, HTMLElement> = new Map();
    let hydrationSeq = 0;
    let hydrationTimer: ReturnType<typeof setTimeout> | null = null;

    function cancelPendingHydration() {
        hydrationSeq++;
        if (hydrationTimer !== null) {
            clearTimeout(hydrationTimer);
            hydrationTimer = null;
        }
    }

    //Non-cryptographic hash function to generate a unique hash for each message
    function hashCode(str:string):number {
        let hash = 0;
        for (let i = 0, len = str.length; i < len; i++) {
            let chr = str.charCodeAt(i);
            hash = (hash << 5) - hash + chr;
            hash |= 0; // Convert to 32bit integer
        }
        if(hash == 0){
            hash = 1; // Ensure hash is not zero
        }
        return hash;
    }

    const INITIAL_SYNC_MOUNT_COUNT = isCapacitor ? 2 : 4;
    const CHUNK_MOUNT_COUNT = isCapacitor ? 2 : 4;

    const updateChatBody = () => {
        if(!chatBody){
            return
        }

        cancelPendingHydration();

        let prevElement: HTMLElement | null = null;
        let currentHashes: Set<number> = new Set();
        const charImage = getCharImage(currentCharacter.image, 'css')
        const userImage = getCharImage(userIcon, 'css')
        const simpleChar = createSimpleCharacter(currentCharacter);
        let loadStart = messages.length - 1
        let loadEnd = messages.length - loadPages
        const currentChat = currentCharacter.chats?.[currentCharacter.chatPage]
        const configuredPerformanceMode = DBState.db.streamingDisplayOptimizationMode ?? 'off';
        const performanceMode = currentChat?.isStreaming
            ? currentChat.activeStreamingDisplayOptimizationMode ?? configuredPerformanceMode
            : configuredPerformanceMode
        const activeStreamingIndex = performanceMode !== 'off' && currentChat?.isStreaming
            ? messages.length - 1
            : -1

        if(chatFoldedStateMessageIndex.index !== -1){
            loadStart = chatFoldedStateMessageIndex.index
            loadEnd = Math.max(0, chatFoldedStateMessageIndex.index - loadPages)
        }

        const reloadPointerMap = get(ReloadChatPointer);

        interface PlannedRow {
            i: number;
            message: Message;
            messageLargePortrait: boolean;
            isStreaming: boolean;
            activeStreamingMessage: boolean;
            currentHash: number;
            alreadyMounted: boolean;
        }

        const planned: PlannedRow[] = [];
        let newMountCount = 0;

        for(let i = loadStart; i >= loadEnd; i--){
            if(i < 0) break;
            const message = messages[i];
            const messageLargePortrait = message.role === 'user' ? (userIconPortrait ?? false) : ((currentCharacter as character).largePortrait ?? false);
            const reloadPointer = reloadPointerMap[i] ?? 0;
            const isStreaming = currentChat?.isStreaming === true && i === messages.length - 1 && message.role === 'char';
            const activeStreamingMessage = i === activeStreamingIndex && message.role === 'char';
            const hashMessageData = activeStreamingMessage ? '' : message.data;
            const hashd = hashMessageData + (message.chatId ?? '') + i.toString() + messageLargePortrait.toString() + message.disabled?.toString() + reloadPointer.toString() + isStreaming.toString();
            const currentHash = hashCode(hashd);
            currentHashes.add(currentHash);
            const alreadyMounted = hashes.has(currentHash);
            if (!alreadyMounted) newMountCount++;
            planned.push({
                i,
                message,
                messageLargePortrait,
                isStreaming,
                activeStreamingMessage,
                currentHash,
                alreadyMounted,
            });
        }

        // Unmount stale messages from previous character/chat first so old heavy DOM is freed immediately
        //@ts-expect-error Set<T> requires type arg, and Set.difference needs 'esnext' lib (polyfilled by Core-js)
        const toRemove:Set = hashes.difference(currentHashes);
        toRemove.forEach((hash) => {
            const inst = mountInstances.get(hash);
            if(inst){
                unmount(inst);
                mountInstances.delete(hash);
            }
            const element = elementByHash.get(hash) ?? chatBody.querySelector(`[x-hashed="${hash}"]`);
            elementByHash.delete(hash);
            if(element){
                chatBody.removeChild(element);
            }
            hashes.delete(hash);
        });

        const mountOrReuseRow = (row: PlannedRow): HTMLElement | null => {
            if (!hashes.has(row.currentHash)) {
                const b = document.createElement('div');
                b.setAttribute('x-hashed', row.currentHash.toString());
                b.classList.add('chat-message-container');
                const inst = mount(Chat, {
                    target: b,
                    props: {
                        message: row.message.data,
                        isLastMemory: false,
                        idx: row.i,
                        totalLength: messages.length,
                        img: row.message.role === 'user' ? userImage : charImage,
                        onReroll: onReroll,
                        unReroll: unReroll,
                        rerollIcon: 'dynamic',
                        character: simpleChar,
                        largePortrait: row.messageLargePortrait,
                        messageGenerationInfo: row.message.generationInfo,
                        role: row.message.role,
                        isStreaming: row.isStreaming,
                        name: row.message.role === 'user' ? currentUsername : currentCharacter.name,
                        isComment: row.message.isComment ?? false,
                        disabled: row.message.disabled ?? false,
                        isOptimizedStreamingMessage: row.activeStreamingMessage,
                        streamingOptimizationMode: performanceMode,
                        rawStreamingText: row.message.data,
                    },
                });
                mountInstances.set(row.currentHash, inst);
                elementByHash.set(row.currentHash, b);
                hashes.add(row.currentHash);
                if (prevElement && prevElement.parentElement === chatBody) {
                    chatBody.insertBefore(b, prevElement.nextSibling);
                } else {
                    chatBody.prepend(b);
                }
                return b;
            } else {
                mountInstances.get(row.currentHash)?.updateStreamingDisplay?.({
                    isOptimizedStreamingMessage: row.activeStreamingMessage,
                    streamingOptimizationMode: performanceMode,
                    rawStreamingText: row.message.data,
                });
                return elementByHash.get(row.currentHash) ?? chatBody.querySelector(`[x-hashed="${row.currentHash}"]`);
            }
        };

        // Fast synchronous path when adding only a few messages (live chatting / streaming)
        if (newMountCount <= INITIAL_SYNC_MOUNT_COUNT + 1) {
            for (const row of planned) {
                prevElement = mountOrReuseRow(row);
            }
            hashes = currentHashes;
            return;
        }

        // Progressive visible-first mounting on character open / chat switch:
        // Immediately mount the newest 5 messages filling the screen so heavy Lua/regex bots open
        // without blocking, then hydrate off-screen older messages in smooth 4-item animation frames.
        let mountedNewSoFar = 0;
        let nextIdx = 0;
        while (nextIdx < planned.length) {
            const row = planned[nextIdx];
            if (!row.alreadyMounted && mountedNewSoFar >= INITIAL_SYNC_MOUNT_COUNT) {
                break;
            }
            if (!row.alreadyMounted) mountedNewSoFar++;
            prevElement = mountOrReuseRow(row);
            nextIdx++;
        }

        if (nextIdx < planned.length) {
            const seq = hydrationSeq;
            const pump = () => {
                hydrationTimer = null;
                if (seq !== hydrationSeq || !chatBody) return;
                let batch = 0;
                while (nextIdx < planned.length && batch < CHUNK_MOUNT_COUNT) {
                    const row = planned[nextIdx++];
                    prevElement = mountOrReuseRow(row);
                    batch++;
                }
                if (nextIdx < planned.length) {
                    hydrationTimer = setTimeout(pump, isCapacitor ? 20 : 32);
                }
            };
            hydrationTimer = setTimeout(pump, isCapacitor ? 20 : 32);
        }
    };

    onDestroy(() => {
        console.log('Unmounting Chats');
        cancelPendingHydration();
        hashes.clear();
        mountInstances.forEach((inst) => {
            unmount(inst);
        });
        mountInstances.clear();
        elementByHash.clear();
    })

    function checkIfAtBottom() {
        if (!chatBody || !chatBody.parentElement) return true;
        const sc = chatBody.parentElement;
        const lastEl = chatBody.firstElementChild;
        if (!lastEl) return true;
        const rect = lastEl.getBoundingClientRect();
        const scRect = sc.getBoundingClientRect();
        return rect.top <= scRect.bottom + 100;
    }

    export const scrollToLatestMessage = () => {
        if(!chatBody) return;
        hasNewUnreadMessage = false;
        const element = chatBody.firstElementChild;
        if(element){
             element.scrollIntoView({ behavior: 'instant', block: 'start' });
        }
    }

    let previousLength = 0;
    let previousChatRoomId: string | null = null;

    $effect(() => {
        console.log('Updating Chats');
        void $ReloadChatPointer; // Make $effect track ReloadChatPointer changes
        const wasAtBottom = checkIfAtBottom();
        updateChatBody()
        
        const currentChatRoomId = getCurrentChatRoomId();
        const isSameChat = currentChatRoomId === previousChatRoomId;
        
        // Only auto-scroll if it's the same chat and new messages were added
        if(isSameChat && messages.length > previousLength){
            const lastMsg = messages[messages.length - 1];
            if(lastMsg && lastMsg.role === 'char' && DBState.db.autoScrollToNewMessage){
                if(wasAtBottom || DBState.db.alwaysScrollToNewMessage){
                    const element = chatBody.firstElementChild;
                    if(element){
                        setTimeout(() => {
                            element.scrollIntoView({ behavior: 'instant', block: 'start' });
                        }, 700);
                    }
                } else {
                    hasNewUnreadMessage = true;
                }
            }
        }
        previousLength = messages.length;
        previousChatRoomId = currentChatRoomId;
    })

</script>

<div class="flex flex-col-reverse" bind:this={chatBody}></div>
