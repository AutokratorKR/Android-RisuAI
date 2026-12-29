import { beforeEach, describe, expect, it, vi } from 'vitest';

const makeFakePng = (tag: number) =>
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, tag & 0xff]);

const IMAGE_FIXTURES: Record<string, Uint8Array> = {
    'assets/bot_main_card.png': makeFakePng(1),
    'assets/renee_smoking.webp': makeFakePng(2),
    'assets/monastery_office.webp': makeFakePng(3),
    'assets/sera_smile.png': makeFakePng(4),
    'assets/sera_blush.png': makeFakePng(5),
    'assets/sera_secret.png': makeFakePng(6),
    'assets/emo_happy.png': makeFakePng(7),
    'assets/mod_scene.webp': makeFakePng(8),
};

const toDataUrl = (bytes: Uint8Array) => `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`;

const luaEditHandler = vi.fn(async (_char: any, _mode: string, text: string, _meta?: any) => text);
const triggerDisplayHandler = vi.fn(async (_char: any, _mode: string, arg: any) => ({ displayData: arg?.displayData }));

vi.mock('../stores.svelte', () => ({
    DBState: { db: { presetRegex: [] } },
}));

vi.mock('../storage/database.svelte', () => ({
    getCurrentChat: () => ({ message: [] }),
}));

vi.mock('../parser/parser.svelte', () => ({
    getDistance: () => 999,
    resetAssetsCache: () => {},
}));

vi.mock('../process/scripts', () => ({
    risuChatParser: (s: string) => s.replaceAll('{{user}}', '민수').replaceAll('{{char}}', '세라'),
}));

vi.mock('../process/scriptings', () => ({
    runLuaEditTrigger: (char: any, mode: string, text: string, meta?: any) => luaEditHandler(char, mode, text, meta),
}));

vi.mock('../process/triggers', () => ({
    runTrigger: (char: any, mode: string, arg: any) => triggerDisplayHandler(char, mode, arg),
}));

vi.mock('../globalApi.svelte', () => ({
    downloadFile: async () => {},
    getFileSrc: async () => '',
    readImage: async (path: string) => IMAGE_FIXTURES[path] ?? (path.startsWith('assets/') ? makeFakePng(99) : null),
}));

vi.mock('../process/files/inlays', () => ({
    getInlayAsset: async () => null,
}));

vi.mock('../process/modules', () => ({
    getModuleAssets: () => [['mod_scene.webp', 'assets/mod_scene.webp', 'webp']],
    getModuleRegexScripts: () => [],
    getModuleTriggers: () => [],
}));

vi.mock('../util', () => ({
    getUserIcon: () => '',
    getUserName: () => '민수',
}));

vi.mock('../capacitorBridge', () => ({
    getRisuNativePlugin: () => null,
    uint8ToBase64: (bytes: Uint8Array) => Buffer.from(bytes).toString('base64'),
}));

import {
    buildHtmlLogPreview,
    buildPlainTextLog,
    formatMinimalInlineText,
    MINIMAL_LOG_THEMES,
    minifyInlineHtml,
    prepareHtmlForRichEditorPaste,
    stripExcludedLogBlocks,
} from './chatLogExporter';

const dummyChar = {
    type: 'character',
    chaId: 'char-1',
    name: '세라',
    image: 'assets/bot_main_card.png',
    additionalAssets: [
        ['Renee_Nun_smoking.webp', 'assets/renee_smoking.webp', 'webp'],
        ['Monastery_Office_1.webp', 'assets/monastery_office.webp', 'webp'],
        ['sera_smile.png', 'assets/sera_smile.png', 'png'],
        ['sera_blush.png', 'assets/sera_blush.png', 'png'],
        ['sera_secret.png', 'assets/sera_secret.png', 'png'],
    ],
    emotionImages: [['happy', 'assets/emo_happy.png']],
    customscript: [
        {
            comment: '이미지',
            type: 'editdisplay',
            in: '<img src="(([^_|"\\n]+)(?:_([^|"\\n]+))?)\\|([^|"\\n]+)\\|([^|"\\n]+)">',
            out: `<div style="background-image:url('{{raw::$4.webp}}')"><img src="{{raw::$1.webp}}"></div>`,
            ableFlag: false,
        },
        {
            comment: '커스텀 태그',
            type: 'editdisplay',
            in: '\\[SCENE:([^\\]]+)\\]',
            out: '{{img::$1}}',
            ableFlag: false,
        },
    ],
    triggerscript: [],
    chats: [],
    chatPage: 0,
} as any;

describe('Minimalist Per-Turn Collapsible Chat Log Exporter', () => {
    beforeEach(() => {
        luaEditHandler.mockReset();
        luaEditHandler.mockImplementation(async (_c, _m, text) => text);
        triggerDisplayHandler.mockReset();
        triggerDisplayHandler.mockImplementation(async (_c, _m, arg) => ({ displayData: arg?.displayData }));
    });

    it('strips LBDATA blocks, Thoughts, and HTML comments cleanly', () => {
        const input = [
            '<Thoughts>내부 추론 과정</Thoughts>',
            '창밖에 비가 내렸다.',
            '---',
            '[LBDATA START]',
            'secret=123',
            '[LBDATA END]',
            '---',
            '<!-- comment -->',
            '“우산 챙겼어?”',
        ].join('\n');

        const cleaned = stripExcludedLogBlocks(input);
        expect(cleaned).not.toContain('LBDATA');
        expect(cleaned).not.toContain('secret=123');
        expect(cleaned).not.toContain('내부 추론');
        expect(cleaned).toContain('창밖에 비가 내렸다.');
        expect(cleaned).toContain('“우산 챙겼어?”');
    });

    it('formats dialogue and thoughts without breaking English contractions', () => {
        const theme = MINIMAL_LOG_THEMES.paper;
        const out = formatMinimalInlineText(
            `It's raining, Teresa's coat is wet. "Don't worry," she said. '정말 괜찮을까?'`,
            theme,
            { highlightDialogue: true, highlightThoughts: true }
        );

        expect(out).toContain(`<span style="color:transparent;text-shadow:0 0 0 ${theme.text}">It's raining, Teresa's coat is wet. </span>`);
        expect(out).toContain(`<strong style="color:transparent;text-shadow:0 0 0 ${theme.dialogue};font-weight:600">&quot;Don't worry,&quot;</strong>`);
        expect(out).toContain(`<em style="color:transparent;text-shadow:0 0 0 ${theme.thought};font-style:italic">'정말 괜찮을까?'</em>`);
    });

    it('minifies inline styles, hex colors, whitespace, and empty tags', () => {
        const raw = `<div style="color: #ffffff; margin: 0px 0px 10px;">   <p style="margin: 0px;"></p>  <p style="color: #111111;">안녕</p> </div>`;
        expect(minifyInlineHtml(raw)).toBe(`<div style="color:#fff;margin:0 0 10px"><p style="color:#111">안녕</p></div>`);
    });

    it('renders bot name & bot card main image header (never chat name), per-turn collapsible <details>, and all assets', async () => {
        const res = await buildHtmlLogPreview({
            char: dummyChar,
            chatName: '절대_출력되면_안되는_채팅방이름',
            theme: 'paper',
            foldMode: 'folded',
            includeImages: true,
            messages: [
                {
                    index: 0,
                    role: 'char',
                    data: `🦶[Status|Spring|5|1282|Afternoon|Library|Rain]\n<img src="Renee_Nun_smoking|Monastery_Office_1|None">\n창밖으로 빗소리가 잔잔하게 들렸다.\n\n“{{user}}, 잠깐만 앉아 있을래?”★■`,
                },
                {
                    index: 1,
                    role: 'user',
                    data: `[SCENE:sera_smile]\n“응, 고마워.”`,
                },
                {
                    index: 2,
                    role: 'char',
                    data: `{{img::mod_scene}}\n{{emotion::happy}}\n“같이 차 마시자.”`,
                },
            ],
        });

        // 1. Chat name must NOT appear anywhere in exported HTML
        expect(res.inlineHtml).not.toContain('절대_출력되면_안되는_채팅방이름');
        // 2. Top bot card header renders bot name + bot main card image
        expect(res.inlineHtml).toContain(toDataUrl(IMAGE_FIXTURES['assets/bot_main_card.png']));
        expect(res.inlineHtml).toContain('width="72" height="72" alt="세라"');
        // 3. Each of the 3 responses is separated into its own collapsible <details><summary> block
        expect((res.inlineHtml.match(/<details\b/g) || []).length).toBe(3);
        expect(res.inlineHtml).toContain('01 · 세라');
        expect(res.inlineHtml).toContain('02 · 민수');
        expect(res.inlineHtml).toContain('03 · 세라');
        // 4. All 4 turn asset images resolved (+1 bot header image = 5 <img> tags total)
        expect(res.imageCount).toBe(4);
        expect((res.inlineHtml.match(/<img src="data:image\//g) || []).length).toBe(5);
        expect(res.inlineHtml).toContain('class="fr-fic fr-dii"');
        expect(res.inlineHtml).toContain('class="fr-fic fr-dib"');
        // 5. Arca Live dark-mode color lock (color:transparent;text-shadow:0 0 0 #hex) + background-image lock
        expect(res.inlineHtml).toContain(`color:transparent;text-shadow:0 0 0 ${MINIMAL_LOG_THEMES.paper.text}`);
        expect(res.inlineHtml).toContain(`color:transparent;text-shadow:0 0 0 ${MINIMAL_LOG_THEMES.paper.dialogue}`);
        expect(res.inlineHtml).toContain('background-image:linear-gradient(');
        expect(res.inlineHtml).not.toMatch(/<p style="margin:[^";]+">/);
        expect(res.inlineHtml).not.toContain('<b ');
        expect(res.inlineHtml).not.toContain('<i ');
        // 6. Rich paste preparation opens <details> containing <img> so Froala auto-uploads images
        const pasteReady = prepareHtmlForRichEditorPaste(res.inlineHtml);
        expect((pasteReady.match(/<details open\b/g) || []).length).toBe(3);
        // 7. Status brackets stripped cleanly
        expect(res.inlineHtml).not.toContain('[Status|');
        expect(res.inlineHtml).not.toContain('★■');

        // 6. includeBotHeader: false omits bot card header cleanly
        const noHeader = await buildHtmlLogPreview({
            char: dummyChar,
            chatName: '숨길이름',
            includeBotHeader: false,
            includeImages: false,
            messages: [{ index: 0, role: 'char', data: '안녕' }],
        });
        expect(noHeader.inlineHtml).not.toContain('width="72" height="72"');
    });

    it('reflects display-only regex scripts that swap, style (filter/flip/class CSS), reorder, or hide assets', async () => {
        const displayStyledChar = {
            ...dummyChar,
            customscript: [
                // Order 20: swap asset name on display only
                {
                    comment: '표정 교체',
                    type: 'editdisplay',
                    in: 'sera_smile',
                    out: 'sera_blush',
                    ableFlag: true,
                    flag: 'g<order 20>',
                },
                // Order 10: wrap with CSS class + style that flips and applies sepia filter
                {
                    comment: '연출 필터 적용',
                    type: 'editdisplay',
                    in: '\\{\\{img::(sera_blush)\\}\\}',
                    out: '<style>.cg-flip{transform:scaleX(-1);filter:sepia(60%);border-radius:14px}</style><img class="cg-flip" src="{{raw::$1}}">',
                    ableFlag: true,
                    flag: 'g<order 10>',
                },
                // Order 5: hide specific asset via display:none
                {
                    comment: '숨김 에셋',
                    type: 'editdisplay',
                    in: '\\{\\{img::sera_secret\\}\\}',
                    out: '<img src="{{raw::sera_secret}}" style="display:none">',
                    ableFlag: true,
                    flag: 'g<order 5>',
                },
            ],
        };

        const res = await buildHtmlLogPreview({
            char: displayStyledChar,
            includeBotHeader: false,
            includeImages: true,
            messages: [
                {
                    index: 0,
                    role: 'char',
                    data: '{{img::sera_smile}}\n{{img::sera_secret}}\n“잠깐만 기다려줘.”',
                },
            ],
        });

        // Swapped sera_smile -> sera_blush, hid sera_secret -> only 1 image
        expect(res.imageCount).toBe(1);
        expect(res.inlineHtml).toContain(toDataUrl(IMAGE_FIXTURES['assets/sera_blush.png']));
        expect(res.inlineHtml).not.toContain(toDataUrl(IMAGE_FIXTURES['assets/sera_smile.png']));
        expect(res.inlineHtml).not.toContain(toDataUrl(IMAGE_FIXTURES['assets/sera_secret.png']));
        // Visual CSS display transforms from <style> class rule preserved cleanly without leaking <style> tag
        expect(res.inlineHtml).not.toContain('<style');
        expect(res.inlineHtml).toContain('border-radius:14px');
        expect(res.inlineHtml).toContain('filter:sepia(60%)');
        expect(res.inlineHtml).toContain('transform:scaleX(-1)');
    });

    it('reflects Lua editDisplay scripts that swap, inject, style, or hide assets on display only', async () => {
        luaEditHandler.mockImplementation(async (_char, mode, text) => {
            if (mode !== 'editdisplay') return text;
            // Lua replaces sera_smile -> sera_secret with grayscale filter, hides mod_scene, and injects happy emotion
            return text
                .replace('{{img::sera_smile}}', '<img src="{{raw::sera_secret}}" style="filter:grayscale(100%);opacity:0.8">')
                .replace('{{img::mod_scene}}', '')
                + '\n{{emotion::happy}}';
        });

        const res = await buildHtmlLogPreview({
            char: dummyChar,
            includeBotHeader: false,
            includeImages: true,
            messages: [
                {
                    index: 0,
                    role: 'char',
                    data: '{{img::sera_smile}}\n{{img::mod_scene}}\n“표정이 바뀌었어.”',
                },
            ],
        });

        expect(luaEditHandler).toHaveBeenCalled();
        expect(res.imageCount).toBe(2);
        expect(res.inlineHtml).toContain(toDataUrl(IMAGE_FIXTURES['assets/sera_secret.png']));
        expect(res.inlineHtml).toContain(toDataUrl(IMAGE_FIXTURES['assets/emo_happy.png']));
        expect(res.inlineHtml).not.toContain(toDataUrl(IMAGE_FIXTURES['assets/sera_smile.png']));
        expect(res.inlineHtml).not.toContain(toDataUrl(IMAGE_FIXTURES['assets/mod_scene.webp']));
        expect(res.inlineHtml).toContain('filter:grayscale(100%)');
        expect(res.inlineHtml).toContain('opacity:0.8');
    });

    it('preserves asset tags placed outside <GigaTrans> blocks while selecting translated text', async () => {
        const rawMsg = `{{img::sera_smile}}\nHello there.\n<GigaTrans>안녕하세요.</GigaTrans>`;
        const htmlRes = await buildHtmlLogPreview({
            char: dummyChar,
            includeBotHeader: false,
            includeImages: true,
            textSourceMode: 'auto',
            messages: [{ index: 0, role: 'char', data: rawMsg }],
        });
        expect(htmlRes.imageCount).toBe(1);
        expect(htmlRes.inlineHtml).toContain('안녕하세요.');
        expect(htmlRes.inlineHtml).not.toContain('Hello there.');
        expect(htmlRes.inlineHtml).toContain(toDataUrl(IMAGE_FIXTURES['assets/sera_smile.png']));

        const origTxt = await buildPlainTextLog({
            char: dummyChar,
            chatName: '숨겨야할채팅명',
            includeSpeakerNames: false,
            includeTurnNumber: false,
            textSourceMode: 'original',
            messages: [{ index: 0, role: 'char', data: rawMsg }],
        });
        expect(origTxt).toBe('Hello there.');
        expect(origTxt).not.toContain('숨겨야할채팅명');
    });

    it('exports long logs as one single unsplit HTML document with bot header and all turns', async () => {
        const longPara = '가나다라마바사아자차카타파하 '.repeat(600);
        const messages = Array.from({ length: 10 }, (_, idx) => ({
            index: idx,
            role: (idx % 2 === 0 ? 'char' : 'user') as 'char' | 'user',
            data: longPara,
        }));

        const res = await buildHtmlLogPreview({
            char: dummyChar,
            chatName: '장문 테스트',
            messages,
            includeBotHeader: true,
            includeImages: false,
        });

        expect((res.inlineHtml.match(/<details\b/g) || []).length).toBe(10);
        expect(res.inlineHtml).toContain('width="72" height="72" alt="세라"');
        expect(res.inlineHtml).not.toContain('장문 테스트');
        expect(res.inlineHtml).not.toContain('1/2');
    });
});
