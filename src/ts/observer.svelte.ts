import { globalFetch } from "./globalApi.svelte";

let bgmElement:HTMLAudioElement|null = null;
let bgmCurrentSrc = '';
const observedCodeNodes = new WeakSet<HTMLElement>();
const handledCtrlAttr = new WeakMap<HTMLElement, string>();

function nodeObserve(node:HTMLElement){
    const hlLang = node.getAttribute('x-hl-lang');
    const ctrlName = node.getAttribute('risu-ctrl');
    if(!hlLang && !ctrlName){
        return
    }

    if(hlLang && !observedCodeNodes.has(node)){
        observedCodeNodes.add(node);
        node.addEventListener('contextmenu', (e)=>{
            e.preventDefault()

            const prevContextMenu = document.getElementById('code-contextmenu')
            if(prevContextMenu){
                prevContextMenu.remove()
            }

            const menu = document.createElement('div')
            menu.id = 'code-contextmenu'
            menu.setAttribute('class', 'fixed z-50 min-w-[160px] py-2 bg-gray-800 rounded-lg border border-gray-700')

            const copyOption = document.createElement('div')
            copyOption.textContent = 'Copy'
            copyOption.setAttribute('class', 'px-4 py-2 text-sm text-gray-300 hover:bg-gray-700 cursor-pointer')
            copyOption.addEventListener('click', ()=>{
                navigator.clipboard.writeText(node.textContent ?? '')
                menu.remove()
            })

            const downloadOption = document.createElement('div');
            downloadOption.textContent = 'Download';
            downloadOption.setAttribute('class', 'px-4 py-2 text-sm text-gray-300 hover:bg-gray-700 cursor-pointer')
            downloadOption.addEventListener('click', ()=>{
                const a = document.createElement('a')
                const url = URL.createObjectURL(new Blob([node.textContent ?? ''], {type: 'text/plain'}))
                a.href = url
                a.download = 'code.' + hlLang
                a.click()
                setTimeout(() => URL.revokeObjectURL(url), 5000)
                menu.remove()
            })

            menu.appendChild(copyOption)
            menu.appendChild(downloadOption)

            menu.style.left = e.clientX + 'px'
            menu.style.top = e.clientY + 'px'

            document.body.appendChild(menu)
            
            document.addEventListener('click', ()=>{
                menu?.remove()
            }, {once: true})
        })
    }

    if(ctrlName && handledCtrlAttr.get(node) !== ctrlName){
        const split = ctrlName.split('___');
        switch(split[0]){
            case 'bgm':{
                const src = split[2] ?? '';
                if (!src) {
                    handledCtrlAttr.set(node, ctrlName);
                    break;
                }
                const volume = split[1] === 'auto' ? 0.5 : parseFloat(split[1]);
                const safeVol = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0.5;
                if (bgmElement && bgmCurrentSrc === src) {
                    bgmElement.volume = safeVol;
                    handledCtrlAttr.set(node, ctrlName);
                    break;
                }
                if (bgmElement) {
                    try {
                        bgmElement.pause();
                        bgmElement.remove();
                    } catch {}
                    bgmElement = null;
                    bgmCurrentSrc = '';
                }
                const audio = new Audio(src);
                audio.volume = safeVol;
                bgmElement = audio;
                bgmCurrentSrc = src;
                handledCtrlAttr.set(node, ctrlName);
                audio.addEventListener('ended', ()=>{
                    audio.remove();
                    if (bgmElement === audio) {
                        bgmElement = null;
                        bgmCurrentSrc = '';
                    }
                });
                void audio.play().catch(() => {});
                break
            }
            default:
                handledCtrlAttr.set(node, ctrlName);
                break
        }
    }
}

let domObserverStarted = false;

function observeSubtree(root: HTMLElement) {
    if (root.hasAttribute('x-hl-lang') || root.hasAttribute('risu-ctrl')) {
        nodeObserve(root);
    }
    const nested = root.querySelectorAll('[x-hl-lang], [risu-ctrl]');
    for (let i = 0; i < nested.length; i++) {
        const el = nested[i];
        if (el instanceof HTMLElement) {
            nodeObserve(el);
        }
    }
}

export async function startObserveDom(){
    if (domObserverStarted || typeof document === 'undefined') {
        return;
    }
    domObserverStarted = true;

    const attach = () => {
        if (!document.body) return;
        observeSubtree(document.body);
        const observer = new MutationObserver((mutations) => {
            for (let i = 0; i < mutations.length; i++) {
                const m = mutations[i];
                if (m.type === 'attributes') {
                    if (m.target instanceof HTMLElement) {
                        nodeObserve(m.target);
                    }
                    continue;
                }
                const added = m.addedNodes;
                for (let j = 0; j < added.length; j++) {
                    const node = added[j];
                    if (node instanceof HTMLElement) {
                        observeSubtree(node);
                    }
                }
            }
        });
        observer.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['x-hl-lang', 'risu-ctrl'],
        });
    };

    if (document.body) {
        attach();
    } else {
        document.addEventListener('DOMContentLoaded', attach, { once: true });
    }
}


let claudeObserverRunning = false;
let lastClaudeObserverLoad = 0;
let lastClaudeRequestTimes = 0;
let lastClaudeObserverPayload:any = null;
let lastClaudeObserverHeaders:any = null;
let lastClaudeObserverURL:any = null;

export function registerClaudeObserver(arg:{
    url:string,
    body:any,
    headers:any,
}) {
    lastClaudeRequestTimes = 0;
    lastClaudeObserverLoad = Date.now();
    lastClaudeObserverPayload = safeStructuredClone(arg.body)
    lastClaudeObserverHeaders = arg.headers;
    lastClaudeObserverURL = arg.url;
    lastClaudeObserverPayload.max_tokens = 10;
    claudeObserver()
}

function claudeObserver(){
    if(claudeObserverRunning){
        return
    }
    claudeObserverRunning = true;

    const fetchIt = async (tries = 0)=>{
        const res = await globalFetch(lastClaudeObserverURL, {
            body: lastClaudeObserverPayload,
            headers: lastClaudeObserverHeaders,
            method: "POST"
        })
        if(res.status >= 400){
            if(tries < 3){
                fetchIt(tries + 1)
            }
        }
    }

    const func = ()=>{       
        //request every 4 minutes and 30 seconds
        if(lastClaudeObserverLoad > Date.now() - 1000 * 60 * 4.5){
            return
        }
        
        if(lastClaudeRequestTimes > 4){
            return
        }
        fetchIt()
        lastClaudeObserverLoad = Date.now();
        lastClaudeRequestTimes += 1;
    }
    
    setInterval(func, 20000)
}