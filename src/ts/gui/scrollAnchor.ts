export interface ScrollAnchor {
    scroller: HTMLElement;
    edge: 'top' | 'bottom';
    targetY: number;
    prevScrollTop: number;
}

const editLockCounts = new WeakMap<HTMLElement, number>();

export function findScrollContainer(el: HTMLElement | null): HTMLElement | null {
    if (!el) return null;
    const chatScreen = el.closest('.default-chat-screen') as HTMLElement | null;
    if (chatScreen) return chatScreen;
    for (let cur = el.parentElement; cur; cur = cur.parentElement) {
        const style = getComputedStyle(cur);
        if (
            (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
            cur.scrollHeight > cur.clientHeight
        ) {
            return cur;
        }
    }
    return null;
}

export function acquireEditScrollLock(scroller: HTMLElement | null): (() => void) {
    if (!scroller) return () => {};
    const next = (editLockCounts.get(scroller) ?? 0) + 1;
    editLockCounts.set(scroller, next);
    scroller.classList.add('risu-editing-scroll-lock');
    let released = false;
    return () => {
        if (released) return;
        released = true;
        const cur = (editLockCounts.get(scroller) ?? 1) - 1;
        if (cur <= 0) {
            editLockCounts.delete(scroller);
            scroller.classList.remove('risu-editing-scroll-lock');
        } else {
            editLockCounts.set(scroller, cur);
        }
    };
}

export function suppressAutoLoadPages(ms = 350) {
    const until = Date.now() + ms;
    const prev = (window as any).__risuSuppressAutoLoadPagesUntil ?? 0;
    if (until > prev) {
        (window as any).__risuSuppressAutoLoadPagesUntil = until;
    }
}

export function captureScrollAnchor(
    el: HTMLElement | null,
    preferredEdge: 'auto' | 'top' | 'bottom' = 'auto'
): ScrollAnchor | null {
    const scroller = findScrollContainer(el);
    if (!el || !scroller) return null;

    const rect = el.getBoundingClientRect();
    const scRect = scroller.getBoundingClientRect();

    let edge: 'top' | 'bottom' = 'top';
    let targetY = rect.top;

    if (preferredEdge === 'top') {
        edge = 'top';
        targetY = rect.top;
    } else if (preferredEdge === 'bottom') {
        edge = 'bottom';
        targetY = rect.bottom;
    } else {
        const topVisible = rect.top >= scRect.top - 48 && rect.top <= scRect.bottom - 24;
        const bottomVisible = rect.bottom >= scRect.top + 48 && rect.bottom <= scRect.bottom + 48;
        if (topVisible) {
            edge = 'top';
            targetY = rect.top;
        } else if (bottomVisible) {
            edge = 'bottom';
            targetY = rect.bottom;
        } else {
            edge = 'top';
            targetY = rect.top;
        }
    }

    return {
        scroller,
        edge,
        targetY,
        prevScrollTop: scroller.scrollTop,
    };
}

export function applyScrollAnchor(
    anchor: ScrollAnchor | null,
    el: HTMLElement | null,
    allowVisibleClamp = true
) {
    if (!anchor || !el || !el.isConnected || !anchor.scroller.isConnected) return;

    const { scroller, edge } = anchor;
    const scRect = scroller.getBoundingClientRect();
    const rect = el.getBoundingClientRect();

    let desiredY = anchor.targetY;
    if (
        allowVisibleClamp &&
        edge === 'top' &&
        desiredY < scRect.top &&
        desiredY + rect.height < scRect.top + 80
    ) {
        desiredY = scRect.top + 16;
    }

    const currentY = rect[edge];
    const diff = currentY - desiredY;
    if (Math.abs(diff) < 1) return;

    const beforeScrollTop = scroller.scrollTop;
    // In Chromium (both normal flex-col and flex-col-reverse), increasing scrollTop scrolls DOWN,
    // which shifts elements UP (decreasing rect[edge]). Adding +diff moves currentY toward desiredY.
    scroller.scrollTop = beforeScrollTop + diff;

    const afterY = el.getBoundingClientRect()[edge];
    const remaining = afterY - desiredY;

    // Self-verifying direction check: if it moved away from desiredY, invert sign.
    if (Math.abs(remaining) > Math.abs(diff) + 1) {
        scroller.scrollTop = beforeScrollTop - diff;
    } else if (Math.abs(remaining) >= 1 && scroller.scrollTop !== beforeScrollTop) {
        scroller.scrollTop = scroller.scrollTop + remaining;
    }
}

export function maintainScrollAnchorBriefly(
    anchor: ScrollAnchor | null,
    getElement: () => HTMLElement | null,
    durationMs = 280
) {
    if (!anchor || !anchor.scroller.isConnected) return;
    const scroller = anchor.scroller;
    let stopped = false;
    let observer: ResizeObserver | null = null;

    const applyNow = () => {
        if (stopped) return;
        const el = getElement();
        if (el) {
            applyScrollAnchor(anchor, el);
        }
    };

    const stop = () => {
        if (stopped) return;
        stopped = true;
        observer?.disconnect();
        scroller.removeEventListener('touchstart', stop, true);
        scroller.removeEventListener('pointerdown', stop, true);
        scroller.removeEventListener('wheel', stop, true);
    };

    scroller.addEventListener('touchstart', stop, { passive: true, capture: true });
    scroller.addEventListener('pointerdown', stop, { passive: true, capture: true });
    scroller.addEventListener('wheel', stop, { passive: true, capture: true });

    if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(() => {
            applyNow();
        });
        const initialEl = getElement();
        if (initialEl) observer.observe(initialEl);
        const listChild = scroller.children[1] ?? scroller.firstElementChild;
        if (listChild) observer.observe(listChild);
    }

    applyNow();
    requestAnimationFrame(() => applyNow());
    setTimeout(stop, durationMs);
}
