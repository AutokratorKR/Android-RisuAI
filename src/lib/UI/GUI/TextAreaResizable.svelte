<script lang="ts">
    import { onMount } from 'svelte';

    import { DBState } from 'src/ts/stores.svelte';
    import { longpress } from 'src/ts/gui/longtouch';
    import { applyScrollAnchor, captureScrollAnchor, findScrollContainer } from 'src/ts/gui/scrollAnchor';

    let textarea: HTMLTextAreaElement = $state();
    let lastValueLength = 0;
    let lastLineCount = 0;

    interface Props {
        value?: string;
        handleLongPress?: any;
        onInitialResize?: () => void;
    }

    let {
        value = $bindable(''),
        handleLongPress = (e: MouseEvent) => {},
        onInitialResize
    }: Props = $props();

    function countLines(text: string): number {
        let count = 1;
        for (let i = 0; i < text.length; i++) {
            if (text.charCodeAt(i) === 10) count++;
        }
        return count;
    }

    function measureAndSetFullHeight() {
        if (!textarea) return;
        textarea.style.height = '0px';
        textarea.style.height = `calc(${textarea.scrollHeight}px + 1rem)`;
    }

    function handleInput() {
        if (!textarea) return;

        const currentVal = textarea.value;
        const currentLen = currentVal.length;
        const currentLines = countLines(currentVal);
        const needsGrow = textarea.scrollHeight > textarea.clientHeight + 2;
        const maybeShrink =
            !needsGrow &&
            currentLen < lastValueLength &&
            (currentLines < lastLineCount || lastValueLength - currentLen >= 24);

        lastValueLength = currentLen;
        lastLineCount = currentLines;

        if (!needsGrow && !maybeShrink) {
            return;
        }

        const scroller = findScrollContainer(textarea);
        const anchor = scroller ? captureScrollAnchor(textarea, 'top') : null;
        const keepBottomPinned =
            needsGrow &&
            scroller !== null &&
            scroller.scrollTop >= -2 &&
            textarea.getBoundingClientRect().bottom >= scroller.getBoundingClientRect().bottom - 24 &&
            textarea.selectionEnd >= currentLen - 80;

        if (needsGrow) {
            // Grow directly without collapsing to 0px so Android WebView never loses caret scroll state
            textarea.style.height = `calc(${textarea.scrollHeight}px + 1rem)`;
        } else {
            measureAndSetFullHeight();
        }

        if (anchor && !keepBottomPinned) {
            applyScrollAnchor(anchor, textarea, false);
        }
    }

    onMount(() => {
        if (!textarea) return;
        if (textarea.value !== value) {
            textarea.value = value;
        }
        lastValueLength = textarea.value.length;
        lastLineCount = countLines(textarea.value);

        if (onInitialResize) {
            measureAndSetFullHeight();
            onInitialResize();
        } else {
            const anchor = captureScrollAnchor(textarea, 'top');
            measureAndSetFullHeight();
            applyScrollAnchor(anchor, textarea, false);
        }
    });
</script>

<textarea
    bind:this={textarea}
    oninput={handleInput}
    use:longpress={handleLongPress}
    bind:value={value}
    class="rounded-control p-2 text-textcolor bg-transparent resize-none overflow-y-hidden border border-darkborderc w-full message-edit-area"
    style:overflow-anchor="none"
    style:font-size="{0.875 * (DBState.db.zoomsize / 100)}rem"
    style:line-height="{(DBState.db.lineHeight ?? 1.25) * (DBState.db.zoomsize / 100)}rem"
></textarea>
