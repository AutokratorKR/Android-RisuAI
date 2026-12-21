export type AssetSortMode = 'name-asc' | 'name-desc' | 'ext-asc' | 'reverse';

export interface AssetViewerItem {
    name: string;
    path: string;
    ext: string;
    isVideo: boolean;
    /** Exact index in the original character.additionalAssets array */
    rawIndex: number;
}

export interface AssetViewerCallbacks {
    onRename?: (rawIndex: number, newName: string) => void;
    onReplace?: (rawIndex: number) => Promise<[string, string, string?] | null>;
    onMove?: (fromRawIndex: number, toRawIndex: number) => [string, string, string?][] | void;
    onSort?: (mode: AssetSortMode) => [string, string, string?][] | void;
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

function buildViewerItems(assets?: [string, string, string?][]): AssetViewerItem[] {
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
    return items;
}

export const assetViewerStore = $state({
    open: false,
    title: '',
    items: [] as AssetViewerItem[],
    initialIndex: -1,
    onRename: null as ((rawIndex: number, newName: string) => void) | null,
    onReplace: null as ((rawIndex: number) => Promise<[string, string, string?] | null>) | null,
    onMove: null as ((fromRawIndex: number, toRawIndex: number) => [string, string, string?][] | void) | null,
    onSort: null as ((mode: AssetSortMode) => [string, string, string?][] | void) | null,
});

export function openAssetViewer(
    title: string,
    assets?: [string, string, string?][],
    initialTarget?: string | number,
    callbacksOrOnRename?: AssetViewerCallbacks | ((rawIndex: number, newName: string) => void)
) {
    const items = buildViewerItems(assets);

    let initialIndex = -1;
    if (typeof initialTarget === 'number') {
        initialIndex = items.findIndex((it) => it.rawIndex === initialTarget);
    } else if (typeof initialTarget === 'string' && initialTarget) {
        initialIndex = items.findIndex((it) => it.path === initialTarget);
    }

    const callbacks: AssetViewerCallbacks =
        typeof callbacksOrOnRename === 'function'
            ? { onRename: callbacksOrOnRename }
            : (callbacksOrOnRename ?? {});

    assetViewerStore.items = items;
    assetViewerStore.title = title || '추가 에셋';
    assetViewerStore.initialIndex = initialIndex;
    assetViewerStore.onRename = callbacks.onRename ?? null;
    assetViewerStore.onReplace = callbacks.onReplace ?? null;
    assetViewerStore.onMove = callbacks.onMove ?? null;
    assetViewerStore.onSort = callbacks.onSort ?? null;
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

export async function replaceAssetInViewer(origIndex: number): Promise<AssetViewerItem | null> {
    const item = assetViewerStore.items[origIndex];
    if (!item || !assetViewerStore.onReplace) return null;
    const updated = await assetViewerStore.onReplace(item.rawIndex);
    if (!updated) return null;
    const ext = getAssetExtension(updated);
    item.name = updated[0] || item.name;
    item.path = updated[1] || item.path;
    item.ext = ext;
    item.isVideo = VIDEO_EXTENSIONS.has(ext);
    assetViewerStore.items = [...assetViewerStore.items];
    return item;
}

export function moveAssetInViewer(fromOrigIndex: number, toOrigIndex: number): number {
    const fromItem = assetViewerStore.items[fromOrigIndex];
    const toItem = assetViewerStore.items[toOrigIndex];
    if (!fromItem || !toItem || fromOrigIndex === toOrigIndex || !assetViewerStore.onMove) {
        return fromOrigIndex;
    }
    const targetPath = fromItem.path;
    const targetName = fromItem.name;
    const updatedAssets = assetViewerStore.onMove(fromItem.rawIndex, toItem.rawIndex);
    if (Array.isArray(updatedAssets)) {
        const nextItems = buildViewerItems(updatedAssets);
        assetViewerStore.items = nextItems;
        const foundIdx = nextItems.findIndex((it) => it.path === targetPath && it.name === targetName);
        return foundIdx >= 0 ? foundIdx : Math.max(0, Math.min(toOrigIndex, nextItems.length - 1));
    }
    return toOrigIndex;
}

export function sortAssetsInViewer(mode: AssetSortMode) {
    if (!assetViewerStore.onSort) return;
    const updatedAssets = assetViewerStore.onSort(mode);
    if (Array.isArray(updatedAssets)) {
        assetViewerStore.items = buildViewerItems(updatedAssets);
    }
}

export function closeAssetViewer() {
    assetViewerStore.open = false;
    assetViewerStore.items = [];
    assetViewerStore.title = '';
    assetViewerStore.initialIndex = -1;
    assetViewerStore.onRename = null;
    assetViewerStore.onReplace = null;
    assetViewerStore.onMove = null;
    assetViewerStore.onSort = null;
}
