package org.androidrisuai.app;

import org.junit.After;
import org.junit.Test;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import static org.junit.Assert.*;

public class AssetRangeAndLocalServerTest {

    private RisuLocalStorageServer server;

    @After
    public void tearDown() {
        if (server != null) {
            server.stop();
            server = null;
        }
    }

    @Test
    public void parseRangeHandlesStandardSuffixAndInvalidCases() {
        AssetRangeHelper.ByteRange r1 = AssetRangeHelper.parseRange("bytes=0-99", 1000);
        assertNotNull(r1);
        assertTrue(r1.satisfiable);
        assertEquals(0, r1.start);
        assertEquals(99, r1.end);
        assertEquals(100, r1.length());

        AssetRangeHelper.ByteRange r2 = AssetRangeHelper.parseRange("bytes=500-", 1000);
        assertNotNull(r2);
        assertTrue(r2.satisfiable);
        assertEquals(500, r2.start);
        assertEquals(999, r2.end);

        AssetRangeHelper.ByteRange r3 = AssetRangeHelper.parseRange("bytes=-250", 1000);
        assertNotNull(r3);
        assertTrue(r3.satisfiable);
        assertEquals(750, r3.start);
        assertEquals(999, r3.end);

        AssetRangeHelper.ByteRange r4 = AssetRangeHelper.parseRange("bytes=900-5000", 1000);
        assertNotNull(r4);
        assertTrue(r4.satisfiable);
        assertEquals(900, r4.start);
        assertEquals(999, r4.end);

        AssetRangeHelper.ByteRange rInvalid = AssetRangeHelper.parseRange("bytes=1000-1200", 1000);
        assertNotNull(rInvalid);
        assertFalse(rInvalid.satisfiable);

        assertNull(AssetRangeHelper.parseRange(null, 1000));
        assertNull(AssetRangeHelper.parseRange("items=0-5", 1000));
    }

    @Test
    public void boundedFileInputStreamReadsExactMiddleSlice() throws IOException {
        File tmp = File.createTempFile("risu_range_test", ".bin");
        tmp.deleteOnExit();
        byte[] content = new byte[256];
        for (int i = 0; i < content.length; i++) content[i] = (byte) i;
        try (FileOutputStream fos = new FileOutputStream(tmp)) {
            fos.write(content);
        }

        ByteArrayOutputStream got = new ByteArrayOutputStream();
        try (InputStream is = new AssetRangeHelper.BoundedFileInputStream(tmp, 100, 40)) {
            byte[] buf = new byte[13];
            int n;
            while ((n = is.read(buf)) != -1) {
                got.write(buf, 0, n);
            }
        }
        assertArrayEquals(Arrays.copyOfRange(content, 100, 140), got.toByteArray());
    }

    @Test
    public void localStorageServerAuthPutAndBatchStreamWorkOverLoopback() throws Exception {
        Map<String, byte[]> store = new ConcurrentHashMap<>();
        server = new RisuLocalStorageServer(new RisuLocalStorageServer.StorageSink() {
            @Override
            public void putStream(String key, InputStream bodyStream, long contentLength) throws IOException {
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int n;
                while ((n = bodyStream.read(buf)) != -1) {
                    baos.write(buf, 0, n);
                }
                store.put(key, baos.toByteArray());
            }

            @Override
            public int putBatchFromStream(InputStream bodyStream, int count) throws IOException {
                for (int i = 0; i < count; i++) {
                    int kLen = RisuLocalStorageServer.readUint32LE(bodyStream);
                    byte[] kb = new byte[kLen];
                    RisuLocalStorageServer.readFully(bodyStream, kb, 0, kLen);
                    String key = new String(kb, StandardCharsets.UTF_8);
                    int dLen = RisuLocalStorageServer.readUint32LE(bodyStream);
                    byte[] db = new byte[dLen];
                    if (dLen > 0) RisuLocalStorageServer.readFully(bodyStream, db, 0, dLen);
                    store.put(key, db);
                }
                return count;
            }
        });

        int port = server.start();
        String token = server.getAuthToken();
        assertTrue(port > 0);
        assertEquals(64, token.length());

        // 1. Unauthorized ping -> 403
        HttpURLConnection unauth = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/ping").openConnection();
        unauth.setRequestMethod("GET");
        assertEquals(403, unauth.getResponseCode());
        unauth.disconnect();

        // 2. Authorized ping -> 200
        HttpURLConnection ping = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/ping").openConnection();
        ping.setRequestMethod("GET");
        ping.setRequestProperty("X-Risu-Token", token);
        assertEquals(200, ping.getResponseCode());
        ping.disconnect();

        // 3. Raw binary PUT of 1.5 MB payload (zero Base64)
        String dbKey = "database/database.bin";
        byte[] payload = new byte[1536 * 1024];
        for (int i = 0; i < payload.length; i++) payload[i] = (byte) ((i * 31) & 0xFF);
        HttpURLConnection put = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/kv/" + toHex(dbKey)).openConnection();
        put.setRequestMethod("PUT");
        put.setRequestProperty("X-Risu-Token", token);
        put.setDoOutput(true);
        put.setFixedLengthStreamingMode(payload.length);
        try (OutputStream os = put.getOutputStream()) {
            os.write(payload);
        }
        assertEquals(200, put.getResponseCode());
        put.disconnect();
        assertArrayEquals(payload, store.get(dbKey));

        // 4. Binary-framed POST /kv-batch
        ByteArrayOutputStream batch = new ByteArrayOutputStream();
        writeU32LE(batch, 2);
        byte[] k1 = "assets/a.png".getBytes(StandardCharsets.UTF_8);
        byte[] d1 = new byte[] { 1, 2, 3, 4, 5 };
        writeU32LE(batch, k1.length); batch.write(k1);
        writeU32LE(batch, d1.length); batch.write(d1);
        byte[] k2 = "assets/b.webp".getBytes(StandardCharsets.UTF_8);
        byte[] d2 = new byte[] { 9, 8, 7 };
        writeU32LE(batch, k2.length); batch.write(k2);
        writeU32LE(batch, d2.length); batch.write(d2);
        byte[] batchBytes = batch.toByteArray();

        HttpURLConnection post = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/kv-batch").openConnection();
        post.setRequestMethod("POST");
        post.setRequestProperty("X-Risu-Token", token);
        post.setDoOutput(true);
        post.setFixedLengthStreamingMode(batchBytes.length);
        try (OutputStream os = post.getOutputStream()) {
            os.write(batchBytes);
        }
        assertEquals(200, post.getResponseCode());
        post.disconnect();
        assertArrayEquals(d1, store.get("assets/a.png"));
        assertArrayEquals(d2, store.get("assets/b.webp"));

        // 5. HTTP/1.1 Keep-Alive reuse: send 2 sequential PUT requests on a SINGLE raw TCP socket
        try (java.net.Socket rawSock = new java.net.Socket("127.0.0.1", port)) {
            rawSock.setSoTimeout(5000);
            OutputStream sos = rawSock.getOutputStream();
            InputStream sis = rawSock.getInputStream();

            for (int i = 0; i < 2; i++) {
                String k = "assets/ka_" + i + ".bin";
                byte[] body = ("keepalive-payload-" + i).getBytes(StandardCharsets.UTF_8);
                String req = "PUT /kv/" + toHex(k) + " HTTP/1.1\r\n"
                    + "Host: 127.0.0.1:" + port + "\r\n"
                    + "X-Risu-Token: " + token + "\r\n"
                    + "Content-Length: " + body.length + "\r\n"
                    + "Connection: " + (i == 0 ? "keep-alive" : "close") + "\r\n\r\n";
                sos.write(req.getBytes(StandardCharsets.US_ASCII));
                sos.write(body);
                sos.flush();

                String statusLine = readResponseHeadAndBody(sis);
                assertTrue("Expected 200 OK on keep-alive req " + i + ", got: " + statusLine, statusLine.startsWith("HTTP/1.1 200 "));
                assertArrayEquals(body, store.get(k));
            }
        }

        // 6. Concurrent Keep-Alive sockets must NOT stall behind an idle Keep-Alive socket (regression test for core=1 pool stall)
        try (java.net.Socket idleSock = new java.net.Socket("127.0.0.1", port)) {
            idleSock.setSoTimeout(5000);
            OutputStream ios = idleSock.getOutputStream();
            InputStream iis = idleSock.getInputStream();
            String pingReq = "GET /ping HTTP/1.1\r\nHost: 127.0.0.1:" + port
                + "\r\nX-Risu-Token: " + token + "\r\nConnection: keep-alive\r\n\r\n";
            ios.write(pingReq.getBytes(StandardCharsets.US_ASCII));
            ios.flush();
            assertTrue(readResponseHeadAndBody(iis).startsWith("HTTP/1.1 200 "));

            // While idleSock remains open and idle on the server, a 2nd concurrent socket must complete in < 2s (not 15s!)
            long t0 = System.currentTimeMillis();
            try (java.net.Socket secondSock = new java.net.Socket("127.0.0.1", port)) {
                secondSock.setSoTimeout(3000);
                OutputStream sos2 = secondSock.getOutputStream();
                InputStream sis2 = secondSock.getInputStream();
                String closePing = "GET /ping HTTP/1.1\r\nHost: 127.0.0.1:" + port
                    + "\r\nX-Risu-Token: " + token + "\r\nConnection: close\r\n\r\n";
                sos2.write(closePing.getBytes(StandardCharsets.US_ASCII));
                sos2.flush();
                assertTrue(readResponseHeadAndBody(sis2).startsWith("HTTP/1.1 200 "));
            }
            long elapsed = System.currentTimeMillis() - t0;
            assertTrue("Concurrent socket stalled for " + elapsed + "ms", elapsed < 2000L);
        }

        // 7. Chunked POST /kv-batch over Keep-Alive drains trailing 0\r\n\r\n cleanly so next request succeeds
        try (java.net.Socket chunkSock = new java.net.Socket("127.0.0.1", port)) {
            chunkSock.setSoTimeout(5000);
            OutputStream cos = chunkSock.getOutputStream();
            InputStream cis = chunkSock.getInputStream();
            ByteArrayOutputStream cb = new ByteArrayOutputStream();
            writeU32LE(cb, 1);
            byte[] ck = "assets/chunked_ka.bin".getBytes(StandardCharsets.UTF_8);
            byte[] cd = new byte[] { 42, 43, 44 };
            writeU32LE(cb, ck.length); cb.write(ck);
            writeU32LE(cb, cd.length); cb.write(cd);
            byte[] chunkBody = cb.toByteArray();

            String chunkReq = "POST /kv-batch HTTP/1.1\r\nHost: 127.0.0.1:" + port
                + "\r\nX-Risu-Token: " + token
                + "\r\nTransfer-Encoding: chunked\r\nConnection: keep-alive\r\n\r\n"
                + Integer.toHexString(chunkBody.length) + "\r\n";
            cos.write(chunkReq.getBytes(StandardCharsets.US_ASCII));
            cos.write(chunkBody);
            cos.write("\r\n0\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
            cos.flush();
            assertTrue(readResponseHeadAndBody(cis).startsWith("HTTP/1.1 200 "));
            assertArrayEquals(cd, store.get("assets/chunked_ka.bin"));

            // Second request on the SAME socket proves framing stayed aligned!
            String followUp = "GET /ping HTTP/1.1\r\nHost: 127.0.0.1:" + port
                + "\r\nX-Risu-Token: " + token + "\r\nConnection: close\r\n\r\n";
            cos.write(followUp.getBytes(StandardCharsets.US_ASCII));
            cos.flush();
            assertTrue(readResponseHeadAndBody(cis).startsWith("HTTP/1.1 200 "));
        }
    }

    @Test
    public void originValidationAndCodecHelper_handleEdgeCases() {
        assertEquals("https://localhost", RisuLocalStorageServer.resolveAllowedOrigin("https://localhost"));
        assertEquals("http://localhost:5173", RisuLocalStorageServer.resolveAllowedOrigin("http://localhost:5173"));
        assertEquals("capacitor://localhost", RisuLocalStorageServer.resolveAllowedOrigin("capacitor://localhost"));
        // Reject spoofed userinfo / newline header injection
        assertEquals("https://localhost", RisuLocalStorageServer.resolveAllowedOrigin("http://localhost:80@evil.com"));
        assertEquals("https://localhost", RisuLocalStorageServer.resolveAllowedOrigin("http://localhost:80\nX-Evil: 1"));

        // Surrogate-safe truncation must never leave a dangling high surrogate
        String emojiStr = "ab\uD83D\uDE00cd"; // length 6, surrogate pair at indices 2,3
        assertEquals("ab", RisuCodecAndMimeHelper.safeTruncateSurrogate(emojiStr, 3));
        assertEquals("ab\uD83D\uDE00", RisuCodecAndMimeHelper.safeTruncateSurrogate(emojiStr, 4));

        // Magic sniffing for FLAC and WebM
        byte[] flacHead = new byte[] { 0x66, 0x4C, 0x61, 0x43, 0, 0, 0, 0, 0, 0, 0, 0 };
        assertEquals("audio/flac", RisuCodecAndMimeHelper.detectMimeFromBytesAndName(flacHead, 12, "sound.bin"));
        byte[] webmHead = new byte[] { 0x1A, 0x45, (byte) 0xDF, (byte) 0xA3, 0, 0, 0, 0, 0, 0, 0, 0 };
        assertEquals("video/webm", RisuCodecAndMimeHelper.detectMimeFromBytesAndName(webmHead, 12, "clip.bin"));
    }

    private static String readResponseHeadAndBody(InputStream in) throws IOException {
        ByteArrayOutputStream headBuf = new ByteArrayOutputStream();
        int state = 0;
        while (true) {
            int b = in.read();
            if (b == -1) throw new IOException("Unexpected EOF reading HTTP response headers");
            headBuf.write(b);
            if (state == 0 && b == '\r') state = 1;
            else if (state == 1 && b == '\n') state = 2;
            else if (state == 2 && b == '\r') state = 3;
            else if (state == 3 && b == '\n') break;
            else state = (b == '\r') ? 1 : 0;
        }
        String head = headBuf.toString("ISO-8859-1");
        String[] lines = head.split("\r\n");
        int contentLen = 0;
        for (int i = 1; i < lines.length; i++) {
            if (lines[i].toLowerCase().startsWith("content-length:")) {
                contentLen = Integer.parseInt(lines[i].substring("content-length:".length()).trim());
            }
        }
        if (contentLen > 0) {
            byte[] body = new byte[contentLen];
            RisuLocalStorageServer.readFully(in, body, 0, contentLen);
        }
        return lines[0];
    }

    private static String toHex(String s) {
        byte[] b = s.getBytes(StandardCharsets.UTF_8);
        StringBuilder sb = new StringBuilder(b.length * 2);
        for (byte v : b) {
            sb.append(Character.forDigit((v >>> 4) & 0xF, 16));
            sb.append(Character.forDigit(v & 0xF, 16));
        }
        return sb.toString();
    }

    private static void writeU32LE(OutputStream out, int v) throws IOException {
        out.write(v & 0xFF);
        out.write((v >>> 8) & 0xFF);
        out.write((v >>> 16) & 0xFF);
        out.write((v >>> 24) & 0xFF);
    }
}
