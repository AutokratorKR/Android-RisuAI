import Sortable from 'sortablejs';

/**
 * Pure array reorder utility: moves the element at `fromIndex` to `toIndex`.
 * Returns a new array, or `null` if indices are out of bounds or identical.
 */
export function reorderList<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] | null {
    if (!Array.isArray(items) || items.length < 2) return null;
    if (
        !Number.isInteger(fromIndex) ||
        !Number.isInteger(toIndex) ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= items.length ||
        toIndex >= items.length ||
        fromIndex === toIndex
    ) {
        return null;
    }
    const next = [...items];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    return next;
}

export interface LongPressSortableParams {
    enabled: boolean;
    onReorder: (fromIndex: number, toIndex: number) => void;
    onDragStateChange?: (dragging: boolean) => void;
    draggable?: string;
    delay?: number;
}

let lastDragEndedAt = 0;

/**
 * Returns true for a short window right after a drag ends so synthetic click
 * events fired on touch release don't accidentally open/toggle the dropped row.
 */
export function wasJustDragged(windowMs = 260): boolean {
    return Date.now() - lastDragEndedAt < windowMs;
}

/**
 * Svelte action wrapping SortableJS for smooth Android WebView long-press drag reordering.
 * - Uses `forceFallback: true` + `fallbackOnBody: true` so Android touch drag never breaks
 *   on flaky native HTML5 DnD.
 * - Uses `delay: 250` + `delayOnTouchOnly: true` + `touchStartThreshold: 8` so normal
 *   vertical scrolling works naturally while holding for 250ms grabs & moves the item.
 * - Always restores the DOM node back to its pre-drag sibling position before invoking
 *   `onReorder`, keeping Svelte 5 keyed `{#each}` DOM ownership 100% consistent.
 */
export function longPressSortable(node: HTMLElement, params: LongPressSortableParams) {
    let sortable: Sortable | null = null;
    let current = params;
    let startNextNode: Node | null = null;
    let isDragging = false;

    const destroySortable = () => {
        if (isDragging) {
            isDragging = false;
            current.onDragStateChange?.(false);
        }
        if (sortable) {
            try {
                sortable.destroy();
            } catch {}
            sortable = null;
        }
        startNextNode = null;
    };

    const createSortable = () => {
        destroySortable();
        if (!current.enabled) return;

        sortable = Sortable.create(node, {
            draggable: current.draggable ?? '[data-sortable-item]',
            filter: '.no-sort, button, a, input, textarea, select, label',
            preventOnFilter: false,
            delay: current.delay ?? 250,
            delayOnTouchOnly: true,
            touchStartThreshold: 8,
            animation: 150,
            forceFallback: true,
            fallbackOnBody: true,
            fallbackTolerance: 4,
            scroll: true,
            scrollSensitivity: 64,
            scrollSpeed: 12,
            chosenClass: 'risu-reorder-chosen',
            ghostClass: 'risu-reorder-ghost',
            fallbackClass: 'risu-reorder-fallback',
            onStart: (evt) => {
                startNextNode = evt.item.nextSibling;
                isDragging = true;
                current.onDragStateChange?.(true);
                try {
                    navigator.vibrate?.(15);
                } catch {}
            },
            onEnd: (evt) => {
                lastDragEndedAt = Date.now();
                isDragging = false;
                current.onDragStateChange?.(false);

                // Reset any in-flight SortableJS inline transforms and restore DOM order
                // so Svelte remains the single source of truth for child node ordering.
                const fromEl = evt.from;
                for (const child of Array.from(fromEl.children) as HTMLElement[]) {
                    child.style.transform = '';
                    child.style.transition = '';
                }
                if (fromEl && evt.item) {
                    const refNode =
                        startNextNode && startNextNode.parentNode === fromEl
                            ? startNextNode
                            : null;
                    fromEl.insertBefore(evt.item, refNode);
                }
                startNextNode = null;

                const oldIdx = evt.oldDraggableIndex ?? evt.oldIndex;
                const newIdx = evt.newDraggableIndex ?? evt.newIndex;
                if (
                    oldIdx === undefined ||
                    newIdx === undefined ||
                    oldIdx === newIdx
                ) {
                    return;
                }
                current.onReorder(oldIdx, newIdx);
            },
        });
    };

    createSortable();

    return {
        update(nextParams: LongPressSortableParams) {
            const wasEnabled = current.enabled;
            const prevDraggable = current.draggable;
            const prevDelay = current.delay;
            current = nextParams;
            if (
                wasEnabled !== nextParams.enabled ||
                prevDraggable !== nextParams.draggable ||
                prevDelay !== nextParams.delay
            ) {
                createSortable();
            }
        },
        destroy() {
            destroySortable();
        },
    };
}
