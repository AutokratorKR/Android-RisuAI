import { describe, expect, it, vi } from 'vitest';

const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

vi.mock('../stores.svelte', () => ({
    DBState: { db: { presetRegex: [] } },
}));

vi.mock('../parser/parser.svelte', () => ({
    getDistance: () => 999,
    resetAssetsCache: () => {},
}));

vi.mock('../process/scripts', () => ({
    risuChatParser: (s: string) => s.replaceAll('{{user}}', '민수').replaceAll('{{char}}', '세라'),
}));

vi.mock('../globalApi.svelte', () => ({
    downloadFile: async () => {},
    readImage: async (path: string) => (path.startsWith('assets/') ? FAKE_PNG : null),
}));

vi.mock('../process/files/inlays', () => ({
    getInlayAsset: async () => null,
}));

vi.mock('../process/modules', () => ({
    getModuleAssets: () => [['mod_scene.webp', 'assets/mod_scene.webp', 'webp']],
    getModuleRegexScripts: () => [],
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
    buildSplitHtmlParts,
    formatMinimalInlineText,
    MINIMAL_LOG_THEMES,
    minifyInlineHtml,
    stripExcludedLogBlocks,
} from './chatLogExporter';

const dummyChar = {
    type: 'character',
    chaId: 'char-1',
    name: '세라',
    additionalAssets: [
        ['Renee_Nun_smoking.webp', 'assets/renee_smoking.webp', 'webp'],
        ['Monastery_Office_1.webp', 'assets/monastery_office.webp', 'webp'],
        ['sera_smile.png', 'assets/sera_smile.png', 'png'],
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
    chats: [],
    chatPage: 0,
} as any;

describe('Minimalist Per-Turn Collapsible Chat Log Exporter', () => {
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

        expect(out).toContain("It's raining, Teresa's coat is wet.");
        expect(out).toContain(`<b style="color:${theme.dialogue};font-weight:600">&quot;Don't worry,&quot;</b>`);
        expect(out).toContain(`<i style="color:${theme.thought}">'정말 괜찮을까?'</i>`);
    });

    it('minifies inline styles, hex colors, whitespace, and empty tags', () => {
        const raw = `<div style="color: #ffffff; margin: 0px 0px 10px;">   <p style="margin: 0px;"></p>  <p style="color: #111111;">안녕</p> </div>`;
        expect(minifyInlineHtml(raw)).toBe(`<div style="color:#fff;margin:0 0 10px"><p style="color:#111">안녕</p></div>`);
    });

    it('omits chat name, wraps every response in collapsible <details>, and resolves all asset images', async () => {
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
        // 2. Each of the 3 responses is separated into its own collapsible <details><summary> block
        expect((res.inlineHtml.match(/<details\b/g) || []).length).toBe(3);
        expect(res.inlineHtml).toContain('01 · 세라');
        expect(res.inlineHtml).toContain('02 · 민수');
        expect(res.inlineHtml).toContain('03 · 세라');
        // 3. All 4 asset images (composite pipe regex, custom [SCENE:] regex, module {{img::}}, {{emotion::}}) resolved!
        expect(res.imageCount).toBe(4);
        expect((res.inlineHtml.match(/<img src="data:image\//g) || []).length).toBe(4);
        // 4. Status brackets stripped cleanly
        expect(res.inlineHtml).not.toContain('[Status|');
        expect(res.inlineHtml).not.toContain('★■');
    });

    it('supports GigaTrans auto vs original mode cleanly without chat name', async () => {
        const rawMsg = `Hello there.<GigaTrans>안녕하세요.</GigaTrans>`;
        const autoTxt = await buildPlainTextLog({
            char: dummyChar,
            chatName: '숨겨야할채팅명',
            includeSpeakerNames: false,
            includeTurnNumber: false,
            textSourceMode: 'auto',
            messages: [{ index: 0, role: 'char', data: rawMsg }],
        });
        const origTxt = await buildPlainTextLog({
            char: dummyChar,
            chatName: '숨겨야할채팅명',
            includeSpeakerNames: false,
            includeTurnNumber: false,
            textSourceMode: 'original',
            messages: [{ index: 0, role: 'char', data: rawMsg }],
        });
        expect(autoTxt).toBe('안녕하세요.');
        expect(origTxt).toBe('Hello there.');
        expect(autoTxt).not.toContain('숨겨야할채팅명');
    });

    it('auto-splits long logs cleanly under 60,000 character board limit', async () => {
        const longPara = '가나다라마바사아자차카타파하 '.repeat(600);
        const messages = Array.from({ length: 10 }, (_, idx) => ({
            index: idx,
            role: (idx % 2 === 0 ? 'char' : 'user') as 'char' | 'user',
            data: longPara,
        }));

        const parts = await buildSplitHtmlParts(
            {
                char: dummyChar,
                chatName: '장문 테스트',
                messages,
                includeImages: false,
            },
            'auto_60k'
        );

        expect(parts.length).toBeGreaterThan(1);
        for (const p of parts) {
            expect(p.charCount).toBeLessThanOrEqual(60000);
        }
    });
});
