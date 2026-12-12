export interface DynamicChatEditorState {
    open: boolean;
    charIndex: number;
    chatIndex: number;
}

export const dynamicChatEditorStore = $state<DynamicChatEditorState>({
    open: false,
    charIndex: -1,
    chatIndex: -1,
});

export function openDynamicChatEditor(charIndex: number, chatIndex: number) {
    if (charIndex < 0 || chatIndex < 0) return;
    dynamicChatEditorStore.charIndex = charIndex;
    dynamicChatEditorStore.chatIndex = chatIndex;
    dynamicChatEditorStore.open = true;
}

export function closeDynamicChatEditor() {
    dynamicChatEditorStore.open = false;
}
