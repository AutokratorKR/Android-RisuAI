export interface AssetViewerItem {
    name: string;
    path: string;
    ext: string;
    isVideo: boolean;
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
});

export function openAssetViewer(
    title: string,
    assets?: [string, string, string?][],
    initialPath?: string
) {
    const items: AssetViewerItem[] = (assets ?? [])
        .filter(isViewableAsset)
        .map((entry) => {
            const ext = getAssetExtension(entry);
            return {
                name: entry[0] || '',
                path: entry[1] || '',
                ext,
                isVideo: VIDEO_EXTENSIONS.has(ext),
            };
        });

    let initialIndex = -1;
    if (initialPath) {
        initialIndex = items.findIndex((it) => it.path === initialPath);
    }

    assetViewerStore.items = items;
    assetViewerStore.title = title || '추가 에셋';
    assetViewerStore.initialIndex = initialIndex;
    assetViewerStore.open = true;
}

export function closeAssetViewer() {
    assetViewerStore.open = false;
    assetViewerStore.items = [];
    assetViewerStore.title = '';
    assetViewerStore.initialIndex = -1;
}
