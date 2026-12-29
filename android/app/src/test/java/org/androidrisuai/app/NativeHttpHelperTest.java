package org.androidrisuai.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.util.LinkedHashMap;
import java.util.Map;

public class NativeHttpHelperTest {

    @Test
    public void prepareRequestHeaders_injectsBrowserUserAgentAndAcceptWhenMissing() {
        Map<String, String> input = new LinkedHashMap<>();
        input.put("Authorization", "Bearer ollama_test_key");

        Map<String, String> prepared = NativeHttpHelper.prepareRequestHeaders(input);

        assertEquals("Bearer ollama_test_key", prepared.get("Authorization"));
        assertEquals(NativeHttpHelper.DEFAULT_USER_AGENT, prepared.get("User-Agent"));
        assertFalse(prepared.get("User-Agent").contains("Dalvik"));
        assertEquals(NativeHttpHelper.DEFAULT_ACCEPT, prepared.get("Accept"));
    }

    @Test
    public void prepareRequestHeaders_preservesExplicitUserAgentAndAcceptCaseInsensitively() {
        Map<String, String> input = new LinkedHashMap<>();
        input.put("user-agent", "opencode/1.2.3");
        input.put("accept", "text/event-stream");
        input.put("Accept-Encoding", "gzip, deflate");

        Map<String, String> prepared = NativeHttpHelper.prepareRequestHeaders(input);

        assertEquals("opencode/1.2.3", prepared.get("user-agent"));
        assertFalse(prepared.containsKey("User-Agent"));
        assertEquals("text/event-stream", prepared.get("accept"));
        assertFalse(prepared.containsKey("Accept"));
        assertFalse(prepared.containsKey("Accept-Encoding"));
    }

    @Test
    public void prepareRequestHeaders_replacesBlankUserAgentAndAcceptWithoutDuplicateKeys() {
        Map<String, String> input = new LinkedHashMap<>();
        input.put("User-Agent", "   ");
        input.put("accept", "   ");

        Map<String, String> prepared = NativeHttpHelper.prepareRequestHeaders(input);

        assertEquals(NativeHttpHelper.DEFAULT_USER_AGENT, prepared.get("User-Agent"));
        assertEquals(NativeHttpHelper.DEFAULT_ACCEPT, prepared.get("Accept"));
        assertFalse(prepared.containsKey("accept"));
    }

    @Test
    public void prepareRequestHeaders_handlesNullInputCleanly() {
        Map<String, String> prepared = NativeHttpHelper.prepareRequestHeaders(null);

        assertNotNull(prepared);
        assertTrue(prepared.containsKey("User-Agent"));
        assertTrue(prepared.containsKey("Accept"));
    }
}
