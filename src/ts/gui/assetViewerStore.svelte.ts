export interface AssetViewerItem {
    name: string;
    path: string;
    ext: string;
    isVideo: boolean;
    /** Exact index in the original character.additionalAssets array */
    rawIndex: number;
}

const IMAGE_EXTENSIONS = new Set(['png', 'webp', 'jpg', 'jpeg', 'gif', 'avif', 'svg']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm']);

export function getAssetExtension(entry: [string, string, string?]): string {
    const ext = (entry[2] || entry[1]?.split('.').pop() || '').toLowerCase();
    return ext;
}

export function isViewableAsset(entry: [string, string, string?]): boolean {
    const ext = getAssetExtension(entry);
    return IMAGE_EXTENSIONS.has(ext) || VIDEO_EXTENSIONS.has(ext);
}

export function hasViewableAssets(assets?: [string, string, string?][]): boolean {
    return !!assets && assets.some(isViewableAsset);
}

export const assetViewerStore = $state({
    open: false,
    title: '',
    items: [] as AssetViewerItem[],
    initialIndex: -1,
    onRename: null as ((rawIndex: number, newName: string) => void) | null,
});

export function openAssetViewer(
    title: string,
    assets?: [string, string, string?][],
    initialTarget?: string | number,
    onRename?: (rawIndex: number, newName: string) => void
) {
    const items: AssetViewerItem[] = [];
    (assets ?? []).forEach((entry, rawIndex) => {
        if (!isViewableAsset(entry)) return;
        const ext = getAssetExtension(entry);
        items.push({
            name: entry[0] || '',
            path: entry[1] || '',
            ext,
            isVideo: VIDEO_EXTENSIONS.has(ext),
            rawIndex,
        });
    });

    let initialIndex = -1;
    if (typeof initialTarget === 'number') {
        initialIndex = items.findIndex((it) => it.rawIndex === initialTarget);
    } else if (typeof initialTarget === 'string' && initialTarget) {
        initialIndex = items.findIndex((it) => it.path === initialTarget);
    }

    assetViewerStore.items = items;
    assetViewerStore.title = title || '추가 에셋';
    assetViewerStore.initialIndex = initialIndex;
    assetViewerStore.onRename = onRename ?? null;
    assetViewerStore.open = true;
}

export function renameAssetInViewer(origIndex: number, newName: string) {
    const item = assetViewerStore.items[origIndex];
    if (!item) return;
    item.name = newName;
    if (assetViewerStore.onRename) {
        assetViewerStore.onRename(item.rawIndex, newName);
    }
}

export function closeAssetViewer() {
    assetViewerStore.open = false;
    assetViewerStore.items = [];
    assetViewerStore.title = '';
    assetViewerStore.initialIndex = -1;
    assetViewerStore.onRename = null;
}
