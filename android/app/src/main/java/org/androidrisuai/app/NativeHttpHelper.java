package org.androidrisuai.app;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Prepares outbound HTTP headers for nativeFetch / streamedFetch.
 *
 * Android's HttpURLConnection automatically sends "User-Agent: Dalvik/2.1.0 (...)" whenever
 * User-Agent is absent or blank, which WAFs such as Ollama Cloud (ollama.com) reject with
 * HTTP 403 Forbidden. Providing a standard browser default when the caller did not specify a
 * User-Agent avoids Dalvik blocks while preserving any explicit caller User-Agent verbatim.
 */
final class NativeHttpHelper {

    static final String DEFAULT_USER_AGENT =
        "Mozilla/5.0 (Linux; Android 15; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

    static final String DEFAULT_ACCEPT = "*/*";

    private NativeHttpHelper() {}

    static Map<String, String> prepareRequestHeaders(Map<String, String> inputHeaders) {
        Map<String, String> out = new LinkedHashMap<>();
        boolean hasUserAgent = false;
        boolean hasAccept = false;

        if (inputHeaders != null) {
            for (Map.Entry<String, String> entry : inputHeaders.entrySet()) {
                String key = entry.getKey();
                String value = entry.getValue();
                if (key == null || key.isEmpty() || value == null) {
                    continue;
                }
                // Avoid transparent gzip confusion if caller requests raw/SSE
                if (key.equalsIgnoreCase("accept-encoding")) {
                    continue;
                }
                if (key.equalsIgnoreCase("user-agent")) {
                    if (value.trim().isEmpty()) {
                        // Do not pass blank User-Agent (Android HttpURLConnection falls back to Dalvik/...)
                        continue;
                    }
                    hasUserAgent = true;
                } else if (key.equalsIgnoreCase("accept")) {
                    if (value.trim().isEmpty()) {
                        continue;
                    }
                    hasAccept = true;
                }
                out.put(key, value);
            }
        }

        if (!hasUserAgent) {
            out.put("User-Agent", DEFAULT_USER_AGENT);
        }
        if (!hasAccept) {
            out.put("Accept", DEFAULT_ACCEPT);
        }

        return out;
    }
}
