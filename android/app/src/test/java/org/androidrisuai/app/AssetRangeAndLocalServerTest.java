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
