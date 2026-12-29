export interface FullscreenEditorOptions {
    title?: string;
    value: string;
    language?: string;
    onApply: (newValue: string) => void;
}

export const fullscreenEditorStore = $state({
    open: false,
    title: '',
    value: '',
    language: 'markdown',
    onApply: null as ((newValue: string) => void) | null,
});

export function openFullscreenEditor(options: FullscreenEditorOptions) {
    fullscreenEditorStore.title = options.title ?? '';
    fullscreenEditorStore.value = options.value ?? '';
    fullscreenEditorStore.language = options.language ?? 'markdown';
    fullscreenEditorStore.onApply = options.onApply;
    fullscreenEditorStore.open = true;
}

export function closeFullscreenEditor() {
    fullscreenEditorStore.open = false;
    fullscreenEditorStore.title = '';
    fullscreenEditorStore.value = '';
    fullscreenEditorStore.onApply = null;
}
