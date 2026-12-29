<script lang="ts">
    import { changeChar, getCharImage, removeChar } from "../../ts/characters";
    import { type Database } from "../../ts/storage/database.svelte";
    import { DBState } from 'src/ts/stores.svelte';
    import { findCharacterIndexbyId } from "../../ts/util";
    import BarIcon from "../SideBars/BarIcon.svelte";
    import { ArrowLeft, User, Users, SquareMousePointer, TrashIcon, Undo2Icon } from "@lucide/svelte";
    import { selectedCharID } from "../../ts/stores.svelte";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import Button from "../UI/GUI/Button.svelte";
    import { language } from "src/lang";
    import { parseMultilangString } from "src/ts/util";
    import { checkCharOrder } from "src/ts/globalApi.svelte";
    import MobileCharacters from "../Mobile/MobileCharacters.svelte";
    interface Props {
        endGrid?: any;
    }

    let { endGrid = () => {} }: Props = $props();
    let search = $state('')
    let selected = $state(3)

    const GRID_PAGE_SIZE = 48;
    let visibleCount = $state(GRID_PAGE_SIZE);

    function formatChars(search:string, db:Database, trash = false){
        let charas:{
            image:string
            index:number
            type:string,
            name:string
            desc:string
            chaId:string
        }[] = []

        const q = search.toLocaleLowerCase().replace(/ /g,"")
        for(let i=0;i<db.characters.length;i++){
            const c = db.characters[i]
            if(!c) continue
            if(c.trashTime && !trash){
                continue
            }
            if(!c.trashTime && trash){
                continue
            }
            if((c.name ?? '').replace(/ /g,"").toLocaleLowerCase().includes(q)){
                charas.push({
                    image: c.image,
                    index: i,
                    type: c.type,
                    name: c.name,
                    desc: c.creatorNotes ?? 'No description',
                    chaId: c.chaId
                })
            }
        }
        return charas
    }

    let activeChars = $derived(formatChars(search, DBState.db, false));
    let trashChars = $derived(selected === 2 ? formatChars(search, DBState.db, true) : []);
    let visibleActiveChars = $derived(activeChars.slice(0, visibleCount));
    let visibleTrashChars = $derived(trashChars.slice(0, visibleCount));

    $effect(() => {
        search;
        selected;
        visibleCount = GRID_PAGE_SIZE;
    });

    function observeGridMore(node: HTMLElement) {
        if (typeof IntersectionObserver === 'undefined') return {};
        const obs = new IntersectionObserver((entries) => {
            const total = selected === 2 ? trashChars.length : activeChars.length;
            if (entries.some((e) => e.isIntersecting) && visibleCount < total) {
                visibleCount = Math.min(total, visibleCount + GRID_PAGE_SIZE);
            }
        }, { rootMargin: '260px' });
        obs.observe(node);
        return { destroy() { obs.disconnect(); } };
    }
</script>

<div class="h-full w-full flex justify-center">
    <div class="h-full p-6 bg-darkbg max-w-full w-2xl flex flex-col overflow-y-auto">
        <div class="mx-4 mb-6 flex flex-col">
            <div class="flex items-center gap-3 mb-2">
                <button 
                    class="flex items-center justify-center p-2 rounded-lg hover:bg-selected transition-colors shrink-0"
                    onclick={() => endGrid()}
                    title="Back"
                >
                    <ArrowLeft size={20} />
                </button>
                <div class="flex-1">
                    <TextInput placeholder="Search" bind:value={search} size="lg" autocomplete="off" fullwidth={true}/>
                </div>
            </div>
            <div class="flex flex-wrap gap-2 mt-2">
                <Button styled={selected === 3 ? 'primary' : 'outlined'} size="sm" onclick={() => {selected = 3}}>
                    {language.simple}
                </Button>
                <Button styled={selected === 0 ? 'primary' : 'outlined'} size="sm" onclick={() => {selected = 0}}>
                    {language.grid}
                </Button>
                <Button styled={selected === 1  ? 'primary' : 'outlined'} size="sm" onclick={() => {selected = 1}}>
                    {language.list}
                </Button>
                <Button styled={selected === 2  ? 'primary' : 'outlined'} size="sm" onclick={() => {selected = 2}}>
                    {language.trash}
                </Button>
                <div class="grow"></div>
                <span class="text-textcolor2 text-sm">
                    {activeChars.length} {language.character}
                </span>
            </div>
        </div>
        {#if selected === 0}
            <div class="w-full flex flex-col items-center">
                <div class="flex flex-wrap gap-2 w-full justify-center">
                    {#each visibleActiveChars as char (char.chaId + ':' + char.index)}
                        <div class="flex items-center text-textcolor">
                            {#if char.image}
                                <BarIcon onClick={() => {changeChar(char.index)}} additionalStyle={getCharImage(char.image, 'css')}></BarIcon>
                            {:else}
                                <BarIcon onClick={() => {changeChar(char.index)}} additionalStyle={char.index === $selectedCharID ? 'background:var(--risu-theme-selected)' : ''}>
                                    {#if char.type === 'group'}
                                        <Users />
                                    {:else}
                                        <User/>
                                    {/if}
                                </BarIcon>
                            {/if}
                        </div>
                    {/each}
                </div>
                {#if visibleCount < activeChars.length}
                    <div use:observeGridMore class="w-full py-3 flex justify-center">
                        <button
                            type="button"
                            class="px-4 py-1.5 rounded-md border border-darkborderc bg-darkbg text-xs text-textcolor2 hover:text-textcolor"
                            onclick={() => { visibleCount = Math.min(activeChars.length, visibleCount + GRID_PAGE_SIZE); }}
                        >
                            더 보기 ({visibleCount} / {activeChars.length})
                        </button>
                    </div>
                {/if}
            </div>
        {:else if selected === 1}
            {#each visibleActiveChars as char (char.chaId + ':' + char.index)}
                <div class="flex p-2 border border-darkborderc rounded-md mb-2">
                    <BarIcon onClick={() => {changeChar(char.index)}} additionalStyle={getCharImage(char.image, 'css')}></BarIcon>
                    <div class="flex-1 flex flex-col ml-2">
                        <h4 class="text-textcolor font-bold text-lg mb-1">{char.name || "Unnamed"}</h4>
                        <span class="text-textcolor2">{parseMultilangString(char.desc)['en'] || parseMultilangString(char.desc)['xx'] || 'No description'}</span>
                        <div class="flex gap-2 justify-end">
                            <button class="hover:text-textcolor text-textcolor2" onclick={() => {
                                changeChar(char.index)
                            }}>
                                <SquareMousePointer />
                            </button>
                            <button class="hover:text-textcolor text-textcolor2" onclick={() => {
                                removeChar(char.chaId, char.name)
                            }}>
                                <TrashIcon />
                            </button>
                        </div>
                    </div>
                </div>
            {/each}
            {#if visibleCount < activeChars.length}
                <div use:observeGridMore class="w-full py-3 flex justify-center">
                    <button
                        type="button"
                        class="px-4 py-1.5 rounded-md border border-darkborderc bg-darkbg text-xs text-textcolor2 hover:text-textcolor"
                        onclick={() => { visibleCount = Math.min(activeChars.length, visibleCount + GRID_PAGE_SIZE); }}
                    >
                        더 보기 ({visibleCount} / {activeChars.length})
                    </button>
                </div>
            {/if}
        {:else if selected === 2}
            <span class="text-textcolor2 text-sm mb-2">{language.trashDesc}</span>
            {#each visibleTrashChars as char (char.chaId + ':' + char.index)}
                <div class="flex p-2 border border-darkborderc rounded-md mb-2">
                    <BarIcon onClick={() => {changeChar(char.index)}} additionalStyle={getCharImage(char.image, 'css')}></BarIcon>
                    <div class="flex-1 flex flex-col ml-2">
                        <h4 class="text-textcolor font-bold text-lg mb-1">{char.name || "Unnamed"}</h4>
                        <span class="text-textcolor2">{parseMultilangString(char.desc)['en'] || parseMultilangString(char.desc)['xx'] || 'No description'}</span>
                        <div class="flex gap-2 justify-end">
                            <button class="hover:text-textcolor text-textcolor2" onclick={() => {
                                const restoreIdx = findCharacterIndexbyId(char.chaId)
                                if (restoreIdx !== -1) {
                                    DBState.db.characters[restoreIdx].trashTime = undefined
                                    checkCharOrder()
                                }
                            }}>
                                <Undo2Icon />
                            </button>
                            <button class="hover:text-textcolor text-textcolor2" onclick={() => {
                                removeChar(char.chaId, char.name, 'permanent')
                            }}>
                                <TrashIcon />
                            </button>
                        </div>
                    </div>
                </div>
            {/each}
            {#if visibleCount < trashChars.length}
                <div use:observeGridMore class="w-full py-3 flex justify-center">
                    <button
                        type="button"
                        class="px-4 py-1.5 rounded-md border border-darkborderc bg-darkbg text-xs text-textcolor2 hover:text-textcolor"
                        onclick={() => { visibleCount = Math.min(trashChars.length, visibleCount + GRID_PAGE_SIZE); }}
                    >
                        더 보기 ({visibleCount} / {trashChars.length})
                    </button>
                </div>
            {/if}
        {:else if selected === 3}
            <MobileCharacters endGrid={endGrid} search={search} hideTrash={true} />
        {/if}
    </div>
</div>
