import type { character, groupChat } from '../storage/database.svelte';
import type { LogExportMessageItem } from './chatLogExporter';

export interface ChatLogExportModalState {
    open: boolean;
    char: character | groupChat | null;
    chatName: string;
    firstMessage: string;
    messages: LogExportMessageItem[];
    initialSelectedIndices: number[];
}

export const chatLogExportStore = $state<ChatLogExportModalState>({
    open: false,
    char: null,
    chatName: '',
    firstMessage: '',
    messages: [],
    initialSelectedIndices: [],
});

export function openChatLogExportModal(params: {
    char: character | groupChat;
    chatName: string;
    firstMessage?: string;
    messages: LogExportMessageItem[];
    initialSelectedIndices?: number[];
}) {
    chatLogExportStore.char = params.char;
    chatLogExportStore.chatName = params.chatName || 'Chat';
    chatLogExportStore.firstMessage = params.firstMessage ?? '';
    chatLogExportStore.messages = params.messages;
    chatLogExportStore.initialSelectedIndices = params.initialSelectedIndices ?? [];
    chatLogExportStore.open = true;
}

export function closeChatLogExportModal() {
    chatLogExportStore.open = false;
    chatLogExportStore.char = null;
    chatLogExportStore.chatName = '';
    chatLogExportStore.firstMessage = '';
    chatLogExportStore.messages = [];
    chatLogExportStore.initialSelectedIndices = [];
}
