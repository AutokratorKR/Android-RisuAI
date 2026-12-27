package org.androidrisuai.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class ProcessTextHelperTest {

    @Test
    public void decodeJsStringResult_decodesUnicodeNewlinesQuotesAndEmojis() {
        String raw = "\"안녕하세요\\n\\\"테스트\\\"\\\\경로\\u2026 \\uD83D\\uDE00\"";
        assertEquals("안녕하세요\n\"테스트\"\\경로… 😀", ProcessTextHelper.decodeJsStringResult(raw));
        assertNull(ProcessTextHelper.decodeJsStringResult("null"));
        assertNull(ProcessTextHelper.decodeJsStringResult(null));
        assertEquals("", ProcessTextHelper.decodeJsStringResult("\"\""));
    }

    @Test
    public void parseSelectionPayload_parsesEditableAndReadOnlyPrefixes() {
        ProcessTextHelper.SelectionPayload editable = ProcessTextHelper.parseSelectionPayload("E:## Revenant\nLine 2");
        assertNotNull(editable);
        assertTrue(editable.editable);
        assertEquals("## Revenant\nLine 2", editable.text);

        ProcessTextHelper.SelectionPayload readOnly = ProcessTextHelper.parseSelectionPayload("R:Chat narration\nParagraph 2");
        assertNotNull(readOnly);
        assertFalse(readOnly.editable);
        assertEquals("Chat narration\nParagraph 2", readOnly.text);

        assertNull(ProcessTextHelper.parseSelectionPayload(""));
        assertNull(ProcessTextHelper.parseSelectionPayload("E:"));
    }

    @Test
    public void prepareDirectProcessText_preservesLongTextAndCapsAtMaxLength() {
        StringBuilder medium = new StringBuilder();
        for (int i = 0; i < 150; i++) {
            medium.append("#### History entry ").append(i).append("\n");
        }
        String mediumText = medium.toString(); // > 3,000 chars
        assertTrue(mediumText.length() > 3000);
        assertEquals(mediumText, ProcessTextHelper.prepareDirectProcessText(mediumText));

        StringBuilder huge = new StringBuilder();
        for (int i = 0; i < 6000; i++) {
            huge.append("0123456789");
        }
        String capped = ProcessTextHelper.prepareDirectProcessText(huge.toString());
        assertEquals(ProcessTextHelper.MAX_PROCESS_TEXT_LENGTH, capped.length());
        assertNull(ProcessTextHelper.prepareDirectProcessText(""));
    }

    @Test
    public void encodeJsStringLiteral_roundTripsThroughDecode() {
        String sample = "Line 1\n\"Quoted\" \\ backslash \t tab \u2028 sep";
        String encoded = ProcessTextHelper.encodeJsStringLiteral(sample);
        assertEquals(sample, ProcessTextHelper.decodeJsStringResult(encoded));
    }

    @Test
    public void resolveFullProcessText_restores1000CharChromiumAsciiEllipsisTruncation() {
        StringBuilder full = new StringBuilder();
        for (int i = 0; i < 120; i++) {
            full.append("문장번호").append(i).append(" 테스트 내용입니다.\n");
        }
        String fullText = full.toString();
        String normalized = ProcessTextHelper.normalizeForMatch(fullText);
        String chromiumTruncated = normalized.substring(0, 1000) + "...";

        String resolved = ProcessTextHelper.resolveFullProcessText(chromiumTruncated, fullText);
        assertEquals(fullText, resolved);
    }

    @Test
    public void resolveFullProcessText_restores1000CharChromiumUnicodeEllipsisTruncation() {
        StringBuilder full = new StringBuilder();
        for (int i = 0; i < 120; i++) {
            full.append("Paragraph ").append(i).append(" with multi-line RP narration.\n\n");
        }
        String fullText = full.toString();
        String normalized = ProcessTextHelper.normalizeForMatch(fullText);
        String chromiumTruncated = normalized.substring(0, 1000) + "\u2026";

        String resolved = ProcessTextHelper.resolveFullProcessText(chromiumTruncated, fullText);
        assertEquals(fullText, resolved);
    }

    @Test
    public void resolveFullProcessText_restoresParagraphNewlinesOnShortSelection() {
        String fullText = "첫 번째 문단입니다.\n\n두 번째 문단입니다.";
        String chromiumFlattened = "첫 번째 문단입니다. 두 번째 문단입니다.";

        String resolved = ProcessTextHelper.resolveFullProcessText(chromiumFlattened, fullText);
        assertEquals(fullText, resolved);
    }

    @Test
    public void resolveFullProcessText_keepsOriginalWhenUnrelatedSelectionInBackground() {
        String nativeDialogText = "네이티브 입력창에서 선택한 텍스트";
        String staleWebViewSelection = "웹뷰 뒤에 남아 있던 전혀 다른 채팅 로그 내용입니다. 아주 긴 텍스트...";

        assertNull(ProcessTextHelper.resolveFullProcessText(nativeDialogText, staleWebViewSelection));
    }

    @Test
    public void resolveFullProcessText_keepsOriginalWhenJsSelectionIsEmptyOrShorter() {
        assertNull(ProcessTextHelper.resolveFullProcessText("Hello world from RisuAI", ""));
        assertNull(ProcessTextHelper.resolveFullProcessText("Hello world from RisuAI", null));
        assertNull(ProcessTextHelper.resolveFullProcessText("Hello world from RisuAI", "Hello"));
    }

    @Test
    public void resolveFullProcessText_capsExtremelyLargeSelectionForBinderSafety() {
        StringBuilder huge = new StringBuilder();
        for (int i = 0; i < 6000; i++) {
            huge.append("0123456789");
        }
        String fullText = huge.toString(); // 60,000 chars
        String chromiumTruncated = fullText.substring(0, 1000) + "...";

        String resolved = ProcessTextHelper.resolveFullProcessText(chromiumTruncated, fullText);
        assertEquals(ProcessTextHelper.MAX_PROCESS_TEXT_LENGTH, resolved.length());
        assertEquals(fullText.substring(0, ProcessTextHelper.MAX_PROCESS_TEXT_LENGTH), resolved);
    }
}
