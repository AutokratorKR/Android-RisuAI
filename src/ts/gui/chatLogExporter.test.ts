import { describe, expect, it, vi } from 'vitest';

vi.mock('../parser/parser.svelte', () => ({
    getDistance: () => 999,
    ParseMarkdown: async (s: string) => s,
    resetAssetsCache: () => {},
}));

vi.mock('../process/scripts', () => ({
    risuChatParser: (s: string) => s.replaceAll('{{user}}', '민수').replaceAll('{{char}}', '세라'),
}));

vi.mock('../globalApi.svelte', () => ({
    downloadFile: async () => {},
    readImage: async () => null,
}));

vi.mock('../process/files/inlays', () => ({
    getInlayAsset: async () => null,
}));

vi.mock('../process/modules', () => ({
    getModuleAssets: () => [],
}));

vi.mock('../util', () => ({
    getUserIcon: () => '',
    getUserName: () => '민수',
}));

vi.mock('../capacitorBridge', () => ({
    getRisuNativePlugin: () => null,
    uint8ToBase64: () => '',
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
    additionalAssets: [],
    emotionImages: [],
    chats: [],
    chatPage: 0,
} as any;

describe('Minimalist Chat Log Exporter', () => {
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
        expect(cleaned).not.toContain('comment');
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

    it('builds compact editorial HTML well below character limits and strips RPG brackets', async () => {
        const res = await buildHtmlLogPreview({
            char: dummyChar,
            chatName: '비 오는 날의 기록',
            theme: 'paper',
            layout: 'editorial',
            includeImages: false,
            messages: [
                {
                    index: 0,
                    role: 'char',
                    data: `🦶[Status|Spring|5|1282|Afternoon|Library|Rain]\n창밖으로 빗소리가 잔잔하게 들렸다.\n\n“{{user}}, 잠깐만 앉아 있을래?”\n\n'오늘따라 조금 피곤해 보이네.'★■`,
                },
                {
                    index: 1,
                    role: 'user',
                    data: `"응, 고마워. 차 한 잔만 마시고 갈게."`,
                },
            ],
        });

        expect(res.inlineHtml).toContain('비 오는 날의 기록');
        expect(res.inlineHtml).toContain('민수');
        expect(res.inlineHtml).not.toContain('[Status|');
        expect(res.inlineHtml).not.toContain('★■');
        expect(res.inlineHtml).not.toContain('🦶');
        // Minimal overhead: 2 short Korean turns should be well under 1,500 chars total!
        expect(res.charCount).toBeLessThan(1500);
    });

    it('supports GigaTrans auto vs original mode cleanly', async () => {
        const rawMsg = `Hello there.<GigaTrans>안녕하세요.</GigaTrans>`;
        const autoTxt = await buildPlainTextLog({
            char: dummyChar,
            chatName: 'Test',
            includeHeader: false,
            includeSpeakerNames: false,
            textSourceMode: 'auto',
            messages: [{ index: 0, role: 'char', data: rawMsg }],
        });
        const origTxt = await buildPlainTextLog({
            char: dummyChar,
            chatName: 'Test',
            includeHeader: false,
            includeSpeakerNames: false,
            textSourceMode: 'original',
            messages: [{ index: 0, role: 'char', data: rawMsg }],
        });
        expect(autoTxt).toBe('안녕하세요.');
        expect(origTxt).toBe('Hello there.');
    });

    it('auto-splits long logs cleanly under 60,000 character board limit', async () => {
        const longPara = '가나다라마바사아자차카타파하 '.repeat(600); // ~9,000 chars per turn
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
