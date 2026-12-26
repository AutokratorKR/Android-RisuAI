<script lang="ts">
    import { PlusIcon, TrashIcon, LinkIcon, CodeXmlIcon, PowerIcon, PowerOffIcon, ArrowUpDownIcon, GripVerticalIcon, ArrowUp, ArrowDown } from "@lucide/svelte";
    import { language } from "src/lang";
    import { alertConfirm, alertMd, alertSelect } from "src/ts/alert";
    import { TriangleAlert } from '@lucide/svelte';

    import { DBState, hotReloading } from "src/ts/stores.svelte";
    import { checkPluginUpdate, createBlankPlugin, importPlugin, loadPlugins, updatePlugin } from "src/ts/plugins/plugins.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import CheckInput from "src/lib/UI/GUI/CheckInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import { hotReloadPluginFiles } from "src/ts/plugins/apiV3/developMode";
    import PluginOrderModal from "src/lib/Others/PluginOrderModal.svelte";
    import { longPressSortable, reorderList, wasJustDragged } from "src/ts/gui/longPressReorder";

    // Keyed by plugin name so the open panels stay with their plugins when the order changes.
    let showParams: string[] = $state([])
    let showOrder = $state(false)
    let isDragging = $state(false)

    let canReorder = $derived((DBState.db.plugins?.length ?? 0) > 1)

    function reorderPlugins(fromIndex: number, toIndex: number) {
        const next = reorderList(DBState.db.plugins ?? [], fromIndex, toIndex)
        if (!next) return
        DBState.db.plugins = next
        loadPlugins()
    }
</script>

<h2 class="mb-2 text-2xl font-bold mt-2">{language.plugin}</h2>

<span class="text-draculared text-xs mb-2">{language.pluginWarn}</span>

{#if canReorder}
    <p class="text-xs text-textcolor2 mb-3">
        플러그인 항목을 꾹 눌러 위아래로 드래그하면 로드 우선순위가 변경됩니다. (위쪽일수록 먼저 로드)
    </p>
{/if}

<div
    class="border-solid border-darkborderc p-2 flex flex-col border-1 risu-panel risu-list risu-plugin-list"
    class:select-none={isDragging}
    use:longPressSortable={{
        enabled: canReorder,
        onReorder: reorderPlugins,
        onDragStateChange: (v) => { isDragging = v },
    }}
>
    {#if !DBState.db.plugins || DBState.db.plugins?.length === 0}
        <span class="text-textcolor2">{language.noPlugins}</span>
    {/if}
    {#each DBState.db.plugins as plugin, i (plugin)}
        <div
            data-sortable-item
            class="border-darkborderc border-solid border-t-1 first:border-t-0 pt-2 pb-2 first:pt-0 last:pb-0 transition-colors"
            style:touch-action="pan-y"
        >
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div
            class="flex items-center gap-2 risu-list-row select-none"
            aria-labelledby="show-params"
            role='button'
            tabindex="0"
            oncontextmenu={(e) => {
                if (canReorder) e.preventDefault()
            }}
            onclick={() => {
                if (wasJustDragged()) return
                if(showParams.includes(plugin.name)){
                    showParams.splice(showParams.indexOf(plugin.name),1)
                }
                else{
                    showParams.push(plugin.name)
                }
            }}
        >
            {#if canReorder}
                <span class="shrink-0 text-textcolor2/70 cursor-grab flex items-center" aria-hidden="true">
                    <GripVerticalIcon size={16} />
                </span>
            {/if}
            <span class="shrink-0 min-w-5 text-center text-xs font-mono text-textcolor2 bg-textcolor/10 rounded px-1 py-0.5">
                {i + 1}
            </span>
            <div class="font-bold grow min-w-0 truncate">
                <span>
                    {plugin.displayName ?? plugin.name}
                </span>
                {#if hotReloading.includes(plugin.name)}
                    <span class="text-sm rounded bg-amber-700 ml-2 px-2 py-1 text-white">
                        Hot
                    </span>
                {/if}
            </div>
            {#if canReorder}
                <button
                    class="no-sort p-1 text-textcolor2 hover:text-textcolor cursor-pointer disabled:opacity-25 disabled:cursor-default shrink-0"
                    disabled={i === 0}
                    aria-label="위로 이동"
                    onclick={(e) => {
                        e.stopPropagation()
                        reorderPlugins(i, i - 1)
                    }}
                >
                    <ArrowUp size={15} />
                </button>
                <button
                    class="no-sort p-1 text-textcolor2 hover:text-textcolor cursor-pointer disabled:opacity-25 disabled:cursor-default shrink-0"
                    disabled={i === DBState.db.plugins.length - 1}
                    aria-label="아래로 이동"
                    onclick={(e) => {
                        e.stopPropagation()
                        reorderPlugins(i, i + 1)
                    }}
                >
                    <ArrowDown size={15} />
                </button>
            {/if}
            {#if plugin.version === 2 || plugin.version === "2.1"}
                <button class="no-sort text-yellow-400 hover:gray-200 cursor-pointer shrink-0" onclick={(e) => {
                    e.stopPropagation()
                    alertMd(language.pluginV2Warning);
                }} >
                    <TriangleAlert />
                </button>
            {/if}

            {#if plugin.customLink}
                {#each plugin.customLink as link}
                    {#if typeof link.link === "string" && (link.link.startsWith("http://") || link.link.startsWith("https://"))}
                        <a
                            href={link.link}
                            target="_blank"
                            rel="nofollow noopener noreferrer"
                            class="no-sort text-textcolor2 hover:text-textcolor cursor-pointer shrink-0"
                            title={link.hoverText}
                            onclick={(e) => e.stopPropagation()}
                        >
                            <LinkIcon></LinkIcon>
                        </a>
                    {/if}
                {/each}
            {/if}

            {#if plugin.updateURL}
                {#await checkPluginUpdate(plugin) then updateInfo}
                    {#if updateInfo}
                        <button
                            class="no-sort text-green-400 hover:gray-200 cursor-pointer shrink-0"
                            onclick={async (e) => {
                                e.stopPropagation()
                                const v = await alertConfirm(
                                    language.pluginUpdateFoundInstallIt
                                );
                                if (v) {
                                    updatePlugin(plugin)
                                }
                            }}
                        >
                            <PlusIcon />
                        </button>
                    {/if}
                {/await}
            {/if}

            <button
                class="no-sort textcolor2 hover:gray-200 cursor-pointer shrink-0"
                onclick={async (e) => {
                    e.stopPropagation()
                    plugin.enabled = !plugin.enabled
                    DBState.db.plugins[i] = plugin
                    loadPlugins()
                    e.preventDefault()
                }}
            >
                {#if plugin.enabled}
                    <PowerIcon />
                {:else}
                    <PowerOffIcon />
                {/if}
            </button>

            <!--Also, remove button.-->
            <button
                class="no-sort textcolor2 hover:gray-200 cursor-pointer shrink-0"
                onclick={async (e) => {
                    e.stopPropagation()
                    const v = await alertConfirm(
                        language.removeConfirm +
                            (plugin.displayName ?? plugin.name),
                    );
                    if (v) {
                        if (DBState.db.currentPluginProvider === plugin.name) {
                            DBState.db.currentPluginProvider = "";
                        }
                        let plugins = DBState.db.plugins ?? [];
                        plugins.splice(i, 1);
                        DBState.db.plugins = plugins;
                        loadPlugins()
                    }
                }}
            >
                <TrashIcon />
            </button>
        </div>
        {#if plugin.version === 1}
            <span class="text-draculared text-xs">
                {language.pluginVersionWarn
                    .replace("{{plugin_version}}", "API V1")
                    .replace("{{required_version}}", "API V3")}
            </span>
            <!--List up args-->
        {:else if Object.keys(plugin.arguments).filter((i) => !i.startsWith("hidden_")).length > 0 && showParams.includes(plugin.name)}
            <div class="no-sort flex flex-col mt-2 bg-dark-900/50 p-3 risu-list-editor">
                {#each Object.keys(plugin.arguments) as arg}
                    {#if !arg.startsWith("hidden_")}
                        {#if typeof(plugin?.argMeta?.[arg]?.divider) === 'string'}
                            {#if plugin?.argMeta?.[arg]?.divider}
                                <div class="flex items-center mt-6">
                                    <div aria-hidden="true" class="w-full border-t border-darkborderc"></div>
                                    <div class="relative flex justify-center">
                                        <span class="px-2 text-sm text-textarea text-nowrap">{plugin?.argMeta?.[arg]?.divider}</span>
                                    </div>
                                    <div aria-hidden="true" class="w-full border-t border-darkborderc"></div>
                                </div>
                            {:else}
                                <div aria-hidden="true" class="w-full border-t border-darkborderc mt-6"></div>
                            {/if}
                        {/if}
                        <span class="mb-2 mt-6">{plugin?.argMeta?.[arg]?.name || arg}</span>
                        {#if plugin?.argMeta?.[arg]?.description}
                            <span class="mb-2 text-sm text-textcolor2">{plugin?.argMeta?.[arg]?.description}</span>
                        {/if}
                        {#if Array.isArray(plugin.arguments[arg])}
                            <SelectInput
                                className="mt-2 mb-4"
                                bind:value={
                                    DBState.db.plugins[i].realArg[arg] as string
                                }
                            >
                                {#each plugin.arguments[arg] as a}
                                    <OptionInput value={a}>a</OptionInput>
                                {/each}
                            </SelectInput>
                        {:else if plugin.arguments[arg] === "string"}

                            {#if plugin?.argMeta?.[arg]?.textarea}
                                <TextAreaInput
                                    bind:value={
                                        DBState.db.plugins[i].realArg[arg] as string
                                    }
                                    placeholder={plugin?.argMeta?.[arg]?.placeholder}
                                />
                            {:else if plugin?.argMeta?.[arg]?.radio}
                                {#each plugin?.argMeta?.[arg]?.radio?.split(",") as radioOption}
                                    <CheckInput
                                        check={DBState.db.plugins[i].realArg[arg] === (radioOption.split('|').at(-1))}
                                        onChange={(e) => {
                                            if(e){
                                                DBState.db.plugins[i].realArg[arg] = (radioOption.split('|').at(-1))
                                            }
                                        }}
                                        margin={false}
                                        name={radioOption.split('|').at(0)}
                                    />
                                {/each}
                            {:else}
                                <TextInput
                                    bind:value={
                                        DBState.db.plugins[i].realArg[arg] as string
                                    }
                                    placeholder={plugin?.argMeta?.[arg]?.placeholder}
                                />
                            {/if}
                        {:else if plugin.arguments[arg] === "int"}
                            {#if plugin?.argMeta?.[arg]?.checkbox}
                                <CheckInput
                                    check={DBState.db.plugins[i].realArg[arg] === '1'}
                                    onChange={(e) => {
                                        DBState.db.plugins[i].realArg[arg] = e ? '1' : '0'
                                    }}
                                    margin={false}
                                    name={
                                        plugin?.argMeta?.[arg]?.checkbox === '1' ? language.enable : plugin?.argMeta?.[arg]?.checkbox
                                    }
                                />
                            {:else if plugin?.argMeta?.[arg]?.radio}
                                {#each plugin?.argMeta?.[arg]?.radio?.split(",") as radioOption}
                                    <CheckInput
                                        check={DBState.db.plugins[i].realArg[arg] === parseInt(radioOption.split('|').at(-1))}
                                        onChange={(e) => {
                                            if(e){
                                                DBState.db.plugins[i].realArg[arg] = parseInt(radioOption.split('|').at(-1))
                                            }
                                        }}
                                        margin={false}
                                        name={radioOption.split('|').at(0)}
                                    />
                                {/each}
                            {:else}
                                <NumberInput
                                    bind:value={
                                        DBState.db.plugins[i].realArg[arg] as number
                                    }
                                    placeholder={plugin?.argMeta?.[arg]?.placeholder}
                                />
                            {/if}
                        {/if}
                    {/if}
                {/each}
            </div>
        {/if}
        </div>
    {/each}
</div>
<div class="text-textcolor2 mt-2 flex gap-2 risu-icon-row">
    <button
        onclick={() => {
            importPlugin()
        }}
        class="hover:text-textcolor cursor-pointer"
    >
        <PlusIcon />
    </button>

    <button
        onclick={async () => {
            const v = parseInt(await alertSelect([
                "Import plugin with hot reload",
                "Download plugin template",
                language.cancel
            ]))
            switch(v){
                case 0:
                    await hotReloadPluginFiles()
                    break;
                case 1:{
                    const a = document.createElement('a');
                    a.href = '/plugin_start.7z';
                    a.download = 'plugin_starter.7z';
                    document.body.appendChild(a);
                }
            }
        }}
        class="hover:text-textcolor cursor-pointer"
    >
        <CodeXmlIcon />
    </button>

    {#if DBState.db.plugins?.filter((p) => p.version === '3.0').length > 1}
        <button
            onclick={() => {
                showOrder = true
            }}
            class="hover:text-textcolor cursor-pointer"
            title={language.pluginLoadOrder}
        >
            <ArrowUpDownIcon />
        </button>
    {/if}
</div>

{#if showOrder}
    <PluginOrderModal onclose={() => { showOrder = false }} />
{/if}

<style>
    :global(.risu-reorder-chosen) {
        background-color: var(--risu-theme-selected) !important;
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
    }

    :global(.risu-reorder-ghost) {
        opacity: 0.35;
        background-color: var(--risu-theme-selected);
    }

    :global(.risu-reorder-fallback) {
        opacity: 0.92 !important;
        background-color: var(--risu-theme-darkbg) !important;
        border: 1px solid var(--risu-theme-borderc) !important;
        border-radius: 0.5rem;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
        z-index: 9999 !important;
    }
</style>
