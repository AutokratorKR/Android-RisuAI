package org.androidrisuai.app;

import java.nio.charset.StandardCharsets;
import java.util.Locale;

/**
 * Shared package-private codec, MIME sniffing, path sanitization, and UTF-16 truncation utilities
 * used across MainActivity, RisuNativePlugin, RisuSqliteStore, RisuLocalStorageServer, and ProcessTextHelper.
 */
final class RisuCodecAndMimeHelper {

    private RisuCodecAndMimeHelper() {}

    static String decodeHexToUtf8(String hex) {
        if (hex == null || (hex.length() % 2) != 0) {
            return null;
        }
        int len = hex.length();
        byte[] out = new byte[len / 2];
        for (int i = 0; i < len; i += 2) {
            int hi = Character.digit(hex.charAt(i), 16);
            int lo = Character.digit(hex.charAt(i + 1), 16);
            if (hi == -1 || lo == -1) {
                return null;
            }
            out[i / 2] = (byte) ((hi << 4) + lo);
        }
        return new String(out, StandardCharsets.UTF_8);
    }

    static String encodeBytesToHex(byte[] bytes) {
        if (bytes == null || bytes.length == 0) {
            return "";
        }
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(Character.forDigit((b >>> 4) & 0xF, 16));
            sb.append(Character.forDigit(b & 0xF, 16));
        }
        return sb.toString();
    }

    static String extractSafeBasename(String key) {
        if (key == null || key.isEmpty()) {
            return null;
        }
        String norm = key.replace('\\', '/');
        int slash = norm.lastIndexOf('/');
        String base = (slash >= 0 ? norm.substring(slash + 1) : norm).trim();
        if (base.isEmpty() || ".".equals(base) || "..".equals(base) || base.contains("/")) {
            return null;
        }
        return base;
    }

    static String safeTruncateSurrogate(String text, int maxLen) {
        if (text == null || maxLen < 0 || text.length() <= maxLen) {
            return text;
        }
        if (maxLen == 0) {
            return "";
        }
        int end = maxLen;
        if (Character.isHighSurrogate(text.charAt(end - 1))) {
            end--;
        }
        return text.substring(0, end);
    }

    static String detectMimeFromBytesAndName(byte[] head, int read, String name) {
        if (head != null && read >= 4) {
            int b0 = head[0] & 0xFF;
            int b1 = head[1] & 0xFF;
            int b2 = head[2] & 0xFF;
            int b3 = head[3] & 0xFF;

            // PNG: 89 50 4E 47
            if (b0 == 0x89 && b1 == 0x50 && b2 == 0x4E && b3 == 0x47) return "image/png";
            // JPEG: FF D8 FF
            if (b0 == 0xFF && b1 == 0xD8 && b2 == 0xFF) return "image/jpeg";
            // GIF: GIF8
            if (b0 == 0x47 && b1 == 0x49 && b2 == 0x46 && b3 == 0x38) return "image/gif";
            // OGG: OggS
            if (b0 == 0x4F && b1 == 0x67 && b2 == 0x67 && b3 == 0x53) return "audio/ogg";
            // FLAC: fLaC
            if (b0 == 0x66 && b1 == 0x4C && b2 == 0x61 && b3 == 0x43) return "audio/flac";
            // WebM / Matroska EBML: 1A 45 DF A3
            if (b0 == 0x1A && b1 == 0x45 && b2 == 0xDF && b3 == 0xA3) return "video/webm";
            // MP3 ID3 or MPEG sync frame
            if ((b0 == 0x49 && b1 == 0x44 && b2 == 0x33) || (b0 == 0xFF && (b1 & 0xE0) == 0xE0)) {
                return "audio/mpeg";
            }

            if (read >= 12) {
                // RIFF....WEBP or RIFF....WAVE
                if (b0 == 0x52 && b1 == 0x49 && b2 == 0x46 && b3 == 0x46) {
                    if (head[8] == 0x57 && head[9] == 0x45 && head[10] == 0x42 && head[11] == 0x50) {
                        return "image/webp";
                    }
                    if (head[8] == 0x57 && head[9] == 0x41 && head[10] == 0x56 && head[11] == 0x45) {
                        return "audio/wav";
                    }
                }
                // ISO BMFF: ....ftyp
                if (head[4] == 0x66 && head[5] == 0x74 && head[6] == 0x79 && head[7] == 0x70) {
                    if (head[8] == 0x61 && head[9] == 0x76 && head[10] == 0x69) {
                        return "image/avif";
                    }
                    return "video/mp4";
                }
            }
        }
        String lower = name != null ? name.toLowerCase(Locale.ROOT) : "";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".avif")) return "image/avif";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".wav")) return "audio/wav";
        if (lower.endsWith(".ogg")) return "audio/ogg";
        if (lower.endsWith(".flac")) return "audio/flac";
        if (lower.endsWith(".mp4") || lower.endsWith(".m4v")) return "video/mp4";
        if (lower.endsWith(".m4a")) return "audio/mp4";
        if (lower.endsWith(".webm")) return "video/webm";
        return "image/png";
    }

    static String guessDownloadMimeType(String fileName, String fallbackMime) {
        String lower = fileName != null ? fileName.toLowerCase(Locale.ROOT) : "";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".avif")) return "image/avif";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".txt")) return "text/plain";
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".zip")) return "application/zip";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".wav")) return "audio/wav";
        if (lower.endsWith(".flac")) return "audio/flac";
        if (lower.endsWith(".ogg")) return "audio/ogg";
        if (lower.endsWith(".mp4")) return "video/mp4";
        if (lower.endsWith(".webm")) return "video/webm";
        return (fallbackMime != null && !fallbackMime.isEmpty()) ? fallbackMime : "application/octet-stream";
    }
}
