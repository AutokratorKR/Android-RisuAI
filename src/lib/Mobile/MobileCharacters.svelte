<script lang="ts">
    import { type character, type groupChat } from "src/ts/storage/database.svelte";
    import { DBState } from 'src/ts/stores.svelte';
    import BarIcon from "../SideBars/BarIcon.svelte";
    import { addCharacter, changeChar, getCharImage } from "src/ts/characters";
    import { MobileSearch } from "src/ts/stores.svelte";
    import { MessageSquareIcon, PlusIcon } from "@lucide/svelte";

    interface Props {
        endGrid?: () => void;
        search?: string;
        hideTrash?: boolean;
    }

    const agoFormatter = new Intl.RelativeTimeFormat(navigator.languages, { style: 'short' });

    let {endGrid = () => {}, search, hideTrash = false}: Props = $props();
    let normalizedSearch = $derived(normalizeSearch(search ?? $MobileSearch));

    function normalizeSearch(value:string){
        return value.replace(/ /g,"").toLocaleLowerCase();
    }

    function makeAgoText(time:number){
        if(time === 0){
            return "Unknown";
        }
        const diff = Date.now() - time;
        if(diff < 3600000){
            const min = Math.floor(diff / 60000);
            return agoFormatter.format(-min, 'minute');
        }
        if(diff < 86400000){
            const hour = Math.floor(diff / 3600000);
            return agoFormatter.format(-hour, 'hour');
        }
        if(diff < 604800000){
            const day = Math.floor(diff / 86400000);
            return agoFormatter.format(-day, 'day');
        }
        if(diff < 2592000000){
            const week = Math.floor(diff / 604800000);
            return agoFormatter.format(-week, 'week');
        }
        if(diff < 31536000000){
            const month = Math.floor(diff / 2592000000);
            return agoFormatter.format(-month, 'month');
        }
        const year = Math.floor(diff / 31536000000);
        return agoFormatter.format(-year, 'year');
    }

    const CHAR_PAGE_SIZE = 40;
    let visibleCount = $state(CHAR_PAGE_SIZE);

    let filteredSortedChars = $derived.by(() => {
        const list = DBState.db.characters ?? [];
        const q = normalizedSearch;
        const result: {
            name: string;
            image: string;
            chats: number;
            i: number;
            interaction: number;
            agoText: string;
        }[] = [];
        for (let i = 0; i < list.length; i++) {
            const c = list[i];
            if (!c || (hideTrash && c.trashTime)) continue;
            const name = c.name || "Unnamed";
            if (q && !normalizeSearch(name).includes(q)) continue;
            result.push({
                name,
                image: c.image,
                chats: c.chats?.length ?? 0,
                i,
                interaction: c.lastInteraction || 0,
                agoText: makeAgoText(c.lastInteraction || 0),
            });
        }
        result.sort((a, b) => {
            if (a.interaction === b.interaction) {
                return a.name.localeCompare(b.name);
            }
            return b.interaction - a.interaction;
        });
        return result;
    });

    let visibleChars = $derived(filteredSortedChars.slice(0, visibleCount));

    $effect(() => {
        normalizedSearch;
        visibleCount = CHAR_PAGE_SIZE;
    });

    function observeLoadMore(node: HTMLElement) {
        if (typeof IntersectionObserver === 'undefined') return {};
        const obs = new IntersectionObserver((entries) => {
            if (entries.some((e) => e.isIntersecting) && visibleCount < filteredSortedChars.length) {
                visibleCount = Math.min(filteredSortedChars.length, visibleCount + CHAR_PAGE_SIZE);
            }
        }, { rootMargin: '240px' });
        obs.observe(node);
        return { destroy() { obs.disconnect(); } };
    }
</script>
<div class="flex flex-col items-center w-full overflow-y-auto h-full">
    {#each visibleChars as char, i (char.i)}
        <button class="flex p-2 border-t-darkborderc gap-2 w-full" class:border-t={i !== 0} onclick={() => {
            changeChar(char.i)
            endGrid()
        }}>
            <BarIcon additionalStyle={getCharImage(char.image, 'css')}></BarIcon>
            <div class="flex flex-1 w-full flex-col justify-start items-start text-start">
                <span>{char.name}</span>
                <div class="text-sm text-textcolor2 flex items-center w-full flex-wrap">
                    <span class="mr-1">{char.chats}</span>
                    <MessageSquareIcon size={14} />
                    <span class="mr-1 ml-1">|</span>
                    <span>{char.agoText}</span>
                </div>
            </div>
        </button>
    {/each}
    {#if visibleCount < filteredSortedChars.length}
        <div use:observeLoadMore class="w-full py-3 flex justify-center">
            <button
                type="button"
                class="px-4 py-1.5 rounded-md border border-darkborderc bg-darkbg text-xs text-textcolor2 hover:text-textcolor"
                onclick={() => { visibleCount = Math.min(filteredSortedChars.length, visibleCount + CHAR_PAGE_SIZE); }}
            >
                더 보기 ({visibleCount} / {filteredSortedChars.length})
            </button>
        </div>
    {/if}
</div>

<button class="p-4 rounded-full absolute bottom-2 right-2 bg-borderc" onclick={() => {
    addCharacter()
}}>
    <PlusIcon size={24} />
</button>
