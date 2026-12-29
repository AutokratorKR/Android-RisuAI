package org.androidrisuai.app;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "RisuNative")
public class RisuNativePlugin extends Plugin {

    private static final String TAG = "RisuNative";
    private static volatile RisuLocalStorageServer sharedLocalServer;
    private static final Object LOCAL_SERVER_LOCK = new Object();

    private final ExecutorService networkExecutor = createBoundedPool(2, 16, 30L);
    private final ExecutorService ioExecutor = createBoundedPool(1, 4, 30L);
    private final ExecutorService sqliteWriteExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService downloadExecutor = Executors.newSingleThreadExecutor();
    private final ConcurrentHashMap<String, ActiveStream> activeStreams = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, DownloadHandle> downloadHandles = new ConcurrentHashMap<>();

    private static ExecutorService createBoundedPool(int core, int max, long keepAliveSec) {
        ThreadPoolExecutor pool = new ThreadPoolExecutor(
            core,
            max,
            keepAliveSec,
            TimeUnit.SECONDS,
            new LinkedBlockingQueue<>()
        );
        pool.allowCoreThreadTimeOut(true);
        return pool;
    }

    public static RisuLocalStorageServer getOrStartLocalServer(Context context) throws IOException {
        synchronized (LOCAL_SERVER_LOCK) {
            if (sharedLocalServer == null || sharedLocalServer.getPort() <= 0) {
                RisuLocalStorageServer server = new RisuLocalStorageServer(RisuSqliteStore.getInstance(context));
                server.start();
                sharedLocalServer = server;
            }
            return sharedLocalServer;
        }
    }

    public static void stopLocalServer() {
        synchronized (LOCAL_SERVER_LOCK) {
            if (sharedLocalServer != null) {
                sharedLocalServer.stop();
                sharedLocalServer = null;
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        for (String id : activeStreams.keySet()) {
            ActiveStream s = activeStreams.remove(id);
            if (s != null) s.cancel();
        }
        networkExecutor.shutdownNow();
        ioExecutor.shutdownNow();
        sqliteWriteExecutor.shutdown();
        downloadExecutor.shutdown();
    }

    private static class ActiveStream {
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        volatile HttpURLConnection conn;

        void cancel() {
            cancelled.set(true);
            HttpURLConnection c = conn;
            if (c != null) {
                try {
                    c.disconnect();
                } catch (Exception ignored) {
                }
            }
        }
    }

    private static class DownloadHandle {
        final OutputStream outputStream;
        final Uri mediaStoreUri;
        final String displayPath;

        DownloadHandle(OutputStream outputStream, Uri mediaStoreUri, String displayPath) {
            this.outputStream = outputStream;
            this.mediaStoreUri = mediaStoreUri;
            this.displayPath = displayPath;
        }
    }

    private HttpURLConnection openConfiguredConnection(
        String urlStr,
        String method,
        JSObject headersObj,
        byte[] bodyBytes,
        int connectTimeoutMs,
        int readTimeoutMs
    ) throws IOException {
        URL url = new URL(urlStr);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setInstanceFollowRedirects(true);
        conn.setConnectTimeout(Math.max(5000, connectTimeoutMs));
        conn.setReadTimeout(Math.max(10000, readTimeoutMs));
        conn.setRequestMethod(method != null && !method.isEmpty() ? method.toUpperCase() : "POST");
        conn.setUseCaches(false);

        Map<String, String> rawHeaders = new LinkedHashMap<>();
        if (headersObj != null) {
            Iterator<String> keys = headersObj.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                if (key == null || headersObj.isNull(key)) {
                    continue;
                }
                String value = headersObj.getString(key);
                if (value != null) {
                    rawHeaders.put(key, value);
                }
            }
        }
        Map<String, String> preparedHeaders = NativeHttpHelper.prepareRequestHeaders(rawHeaders);
        for (Map.Entry<String, String> entry : preparedHeaders.entrySet()) {
            conn.setRequestProperty(entry.getKey(), entry.getValue());
        }

        boolean allowsBody = !"GET".equalsIgnoreCase(conn.getRequestMethod())
            && !"HEAD".equalsIgnoreCase(conn.getRequestMethod())
            && !"DELETE".equalsIgnoreCase(conn.getRequestMethod());

        if (allowsBody) {
            if (bodyBytes != null && bodyBytes.length > 0) {
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(bodyBytes.length);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bodyBytes);
                    os.flush();
                }
            } else {
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(0);
            }
        }

        return conn;
    }

    private JSObject extractHeaders(HttpURLConnection conn) {
        JSObject headers = new JSObject();
        Map<String, List<String>> headerFields = conn.getHeaderFields();
        if (headerFields != null) {
            for (Map.Entry<String, List<String>> entry : headerFields.entrySet()) {
                String k = entry.getKey();
                List<String> vals = entry.getValue();
                if (k == null || k.isEmpty() || vals == null || vals.isEmpty()) {
                    continue;
                }
                String lower = k.toLowerCase();
                // Strip hop-by-hop and transparent-decompression headers so Fetch Response never chokes
                if (lower.equals("content-encoding")
                    || lower.equals("transfer-encoding")
                    || lower.equals("content-length")
                    || lower.equals("connection")
                    || lower.equals("keep-alive")
                    || lower.startsWith(":")) {
                    continue;
                }
                headers.put(lower, String.join(", ", vals));
            }
        }
        return headers;
    }

    @PluginMethod
    public void nativeFetch(PluginCall call) {
        String urlStr = call.getString("url");
        if (urlStr == null || urlStr.isEmpty()) {
            call.reject("Missing url");
            return;
        }
        String method = call.getString("method", "POST");
        JSObject headersObj = call.getObject("headers", new JSObject());
        String bodyBase64 = call.getString("bodyBase64", "");
        int timeoutMs = call.getInt("timeoutMs", 120000);

        networkExecutor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                byte[] bodyBytes = (bodyBase64 != null && !bodyBase64.isEmpty())
                    ? Base64.decode(bodyBase64, Base64.DEFAULT)
                    : null;

                conn = openConfiguredConnection(urlStr, method, headersObj, bodyBytes, 30000, timeoutMs);
                int status = conn.getResponseCode();
                JSObject resHeaders = extractHeaders(conn);

                InputStream is = (status >= 200 && status < 400) ? conn.getInputStream() : conn.getErrorStream();
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                if (is != null) {
                    byte[] buffer = new byte[8192];
                    int n;
                    while ((n = is.read(buffer)) != -1) {
                        baos.write(buffer, 0, n);
                    }
                    is.close();
                }

                JSObject result = new JSObject();
                result.put("ok", status >= 200 && status < 300);
                result.put("status", status);
                result.put("headers", resHeaders);
                result.put("bodyBase64", Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP));
                call.resolve(result);
            } catch (Exception e) {
                Log.e(TAG, "nativeFetch failed: " + urlStr, e);
                JSObject result = new JSObject();
                result.put("ok", false);
                result.put("status", 0);
                result.put("headers", new JSObject());
                result.put("bodyBase64", "");
                result.put("error", e.getMessage() != null ? e.getMessage() : e.toString());
                call.resolve(result);
            } finally {
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {
                    }
                }
            }
        });
    }

    @PluginMethod
    public void streamedFetch(PluginCall call) {
        String id = call.getString("id");
        String urlStr = call.getString("url");
        if (id == null || urlStr == null) {
            JSObject err = new JSObject();
            err.put("success", false);
            err.put("error", "Missing id or url");
            call.resolve(err);
            return;
        }

        String method = call.getString("method", "POST");
        JSObject headersObj = call.getObject("headers", new JSObject());
        String bodyBase64 = call.getString("bodyBase64", call.getString("body", ""));
        int timeoutSecs = call.getInt("timeoutSecs", 300);

        ActiveStream stream = new ActiveStream();
        activeStreams.put(id, stream);

        // Acknowledge start immediately; actual data arrives via streamed_fetch events
        JSObject okRes = new JSObject();
        okRes.put("success", true);
        okRes.put("error", "");
        call.resolve(okRes);

        networkExecutor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                if (stream.cancelled.get()) {
                    emitEnd(id);
                    return;
                }
                byte[] bodyBytes = (bodyBase64 != null && !bodyBase64.isEmpty())
                    ? Base64.decode(bodyBase64, Base64.DEFAULT)
                    : null;

                int readTimeoutMs = Math.max(30000, timeoutSecs * 1000);
                conn = openConfiguredConnection(urlStr, method, headersObj, bodyBytes, 30000, readTimeoutMs);
                stream.conn = conn;

                int status = conn.getResponseCode();
                JSObject resHeaders = extractHeaders(conn);

                if (stream.cancelled.get()) {
                    emitEnd(id);
                    return;
                }

                JSObject headerEvt = new JSObject();
                headerEvt.put("type", "headers");
                headerEvt.put("id", id);
                headerEvt.put("status", status);
                headerEvt.put("body", resHeaders);
                notifyListeners("streamed_fetch", headerEvt);

                InputStream is = (status >= 200 && status < 400) ? conn.getInputStream() : conn.getErrorStream();
                if (is != null) {
                    byte[] buffer = new byte[4096];
                    int read;
                    while (!stream.cancelled.get() && (read = is.read(buffer)) != -1) {
                        if (read > 0) {
                            String b64 = Base64.encodeToString(buffer, 0, read, Base64.NO_WRAP);
                            JSObject chunkEvt = new JSObject();
                            chunkEvt.put("type", "chunk");
                            chunkEvt.put("id", id);
                            chunkEvt.put("body", b64);
                            notifyListeners("streamed_fetch", chunkEvt);
                        }
                    }
                    try {
                        is.close();
                    } catch (Exception ignored) {
                    }
                }
            } catch (Exception e) {
                if (!stream.cancelled.get()) {
                    Log.e(TAG, "streamedFetch error (" + id + "): " + urlStr, e);
                    String errMsg = e.getMessage() != null ? e.getMessage() : e.toString();
                    JSObject headerEvt = new JSObject();
                    headerEvt.put("type", "headers");
                    headerEvt.put("id", id);
                    headerEvt.put("status", 502);
                    JSObject errHeaders = new JSObject();
                    errHeaders.put("content-type", "text/plain; charset=utf-8");
                    headerEvt.put("body", errHeaders);
                    notifyListeners("streamed_fetch", headerEvt);

                    JSObject chunkEvt = new JSObject();
                    chunkEvt.put("type", "chunk");
                    chunkEvt.put("id", id);
                    chunkEvt.put("body", Base64.encodeToString(errMsg.getBytes(), Base64.NO_WRAP));
                    notifyListeners("streamed_fetch", chunkEvt);
                }
            } finally {
                activeStreams.remove(id);
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {
                    }
                }
                emitEnd(id);
            }
        });
    }

    private void emitEnd(String id) {
        JSObject endEvt = new JSObject();
        endEvt.put("type", "end");
        endEvt.put("id", id);
        notifyListeners("streamed_fetch", endEvt);
    }

    @PluginMethod
    public void cancelStreamedFetch(PluginCall call) {
        String id = call.getString("id");
        if (id != null) {
            ActiveStream s = activeStreams.remove(id);
            if (s != null) {
                s.cancel();
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void cancelAllStreamedFetch(PluginCall call) {
        for (String id : activeStreams.keySet()) {
            ActiveStream s = activeStreams.remove(id);
            if (s != null) {
                s.cancel();
            }
        }
        call.resolve();
    }

    private String sanitizeFileName(String name) {
        if (name == null || name.trim().isEmpty()) {
            return "risuai-file.bin";
        }
        return name.trim().replaceAll("[\\\\/:*?\"<>|]", "_");
    }

    private String guessMimeType(String fileName, String fallbackMime) {
        String lower = fileName.toLowerCase();
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".txt")) return "text/plain";
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".zip")) return "application/zip";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".wav")) return "audio/wav";
        return (fallbackMime != null && !fallbackMime.isEmpty()) ? fallbackMime : "application/octet-stream";
    }

    @PluginMethod
    public void openDownloadStream(PluginCall call) {
        String rawName = call.getString("fileName", "risuai-backup.bin");
        String requestedMime = call.getString("mimeType", "application/octet-stream");
        String fileName = sanitizeFileName(rawName);
        String mimeType = guessMimeType(fileName, requestedMime);
        String streamId = UUID.randomUUID().toString();

        try {
            OutputStream os = null;
            Uri mediaUri = null;
            String displayPath = "";

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = getContext().getContentResolver();
                // Try Download/RisuAI first, then fallback to root Download/ if OEM MediaStore rejects subfolder
                String[] relPaths = new String[] {
                    Environment.DIRECTORY_DOWNLOADS + "/RisuAI",
                    Environment.DIRECTORY_DOWNLOADS
                };
                Exception lastEx = null;
                for (String relPath : relPaths) {
                    try {
                        ContentValues values = new ContentValues();
                        values.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
                        values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
                        values.put(MediaStore.Downloads.RELATIVE_PATH, relPath);
                        values.put(MediaStore.Downloads.IS_PENDING, 1);

                        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                        if (uri != null) {
                            OutputStream candidate = resolver.openOutputStream(uri, "w");
                            if (candidate != null) {
                                mediaUri = uri;
                                os = candidate;
                                displayPath = relPath + "/" + fileName;
                                break;
                            } else {
                                resolver.delete(uri, null, null);
                            }
                        }
                    } catch (Exception ex) {
                        lastEx = ex;
                        Log.w(TAG, "MediaStore insert failed for " + relPath + ", trying fallback", ex);
                    }
                }
                if (os == null) {
                    // Last-resort fallback to app external downloads dir
                    File fallbackDir = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    if (fallbackDir != null) {
                        if (!fallbackDir.exists()) fallbackDir.mkdirs();
                        File outFile = new File(fallbackDir, fileName);
                        os = new FileOutputStream(outFile);
                        displayPath = outFile.getAbsolutePath();
                    } else if (lastEx != null) {
                        throw lastEx;
                    } else {
                        throw new IOException("Failed to create download output stream");
                    }
                }
            } else {
                File dir = new File(
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                    "RisuAI"
                );
                if (!dir.exists() && !dir.mkdirs()) {
                    dir = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    if (dir != null && !dir.exists()) {
                        dir.mkdirs();
                    }
                }
                File outFile = new File(dir, fileName);
                os = new FileOutputStream(outFile);
                displayPath = outFile.getAbsolutePath();
            }

            downloadHandles.put(streamId, new DownloadHandle(new BufferedOutputStream(os, 256 * 1024), mediaUri, displayPath));
            JSObject ret = new JSObject();
            ret.put("streamId", streamId);
            ret.put("path", displayPath);
            call.resolve(ret);
        } catch (Exception e) {
            Log.e(TAG, "openDownloadStream failed", e);
            call.reject("Failed to open download stream: " + e.getMessage());
        }
    }

    @PluginMethod
    public void writeDownloadChunk(PluginCall call) {
        String streamId = call.getString("streamId");
        String chunkBase64 = call.getString("chunkBase64", "");
        if (streamId == null) {
            call.reject("Missing streamId");
            return;
        }
        DownloadHandle handle = downloadHandles.get(streamId);
        if (handle == null) {
            call.reject("Unknown streamId");
            return;
        }
        downloadExecutor.execute(() -> {
            try {
                if (chunkBase64 != null && !chunkBase64.isEmpty()) {
                    byte[] bytes = Base64.decode(chunkBase64, Base64.DEFAULT);
                    handle.outputStream.write(bytes);
                }
                call.resolve();
            } catch (Exception e) {
                Log.e(TAG, "writeDownloadChunk failed", e);
                call.reject("Failed to write chunk: " + e.getMessage());
            }
        });
    }

    private static void writeUint32LE(OutputStream out, long value) throws IOException {
        out.write((int) (value & 0xFF));
        out.write((int) ((value >>> 8) & 0xFF));
        out.write((int) ((value >>> 16) & 0xFF));
        out.write((int) ((value >>> 24) & 0xFF));
    }

    private static String extractBackupBasename(String key) {
        if (key == null) return "";
        String norm = key.replace('\\', '/');
        int slash = norm.lastIndexOf('/');
        return slash >= 0 ? norm.substring(slash + 1) : norm;
    }

    /**
     * Streams a batch of keys directly from native RisuSqliteStore into the active backup download stream
     * in exact RisuAI LocalWriter.writeBackup binary format:
     *   [uint32LE nameLen][utf8 basename][uint32LE dataLen][raw bytes]
     * Eliminates JS HTTP fetch + Base64 encode/decode + Capacitor JSON bridge overhead.
     */
    @PluginMethod
    public void writeBackupKeysBatch(PluginCall call) {
        String streamId = call.getString("streamId");
        com.getcapacitor.JSArray keysArr = call.getArray("keys");
        if (streamId == null || keysArr == null) {
            call.reject("Missing streamId or keys");
            return;
        }
        DownloadHandle handle = downloadHandles.get(streamId);
        if (handle == null) {
            call.reject("Unknown streamId");
            return;
        }
        List<String> keys = new ArrayList<>();
        try {
            for (int i = 0; i < keysArr.length(); i++) {
                String k = keysArr.getString(i);
                if (k != null && !k.isEmpty()) {
                    keys.add(k);
                }
            }
        } catch (Exception e) {
            call.reject("Invalid keys array: " + e.getMessage());
            return;
        }

        downloadExecutor.execute(() -> {
            RisuSqliteStore store = getSqliteStore();
            com.getcapacitor.JSArray missingKeys = new com.getcapacitor.JSArray();
            byte[] copyBuf = new byte[65536];
            long totalBytesWritten = 0L;
            int writtenCount = 0;

            try {
                for (String key : keys) {
                    RisuSqliteStore.ReadResult res = store.openRead(key);
                    if (res == null || res.stream == null) {
                        missingKeys.put(key);
                        continue;
                    }
                    try (InputStream is = res.stream) {
                        long dataLen = res.size;
                        if (dataLen < 0 || dataLen > 0xFFFFFFFFL) {
                            throw new IOException("Backup entry exceeds 4GB limit: " + key);
                        }
                        byte[] nameBytes = extractBackupBasename(key).getBytes(StandardCharsets.UTF_8);
                        writeUint32LE(handle.outputStream, nameBytes.length);
                        handle.outputStream.write(nameBytes);
                        writeUint32LE(handle.outputStream, dataLen);

                        long remaining = dataLen;
                        while (remaining > 0) {
                            int toRead = (int) Math.min(copyBuf.length, remaining);
                            int n = is.read(copyBuf, 0, toRead);
                            if (n == -1) {
                                throw new IOException("Unexpected EOF while reading backup entry: " + key);
                            }
                            handle.outputStream.write(copyBuf, 0, n);
                            remaining -= n;
                        }
                        totalBytesWritten += 8L + nameBytes.length + dataLen;
                        writtenCount += 1;
                    }
                }
                JSObject ret = new JSObject();
                ret.put("writtenCount", writtenCount);
                ret.put("bytesWritten", totalBytesWritten);
                ret.put("missingKeys", missingKeys);
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "writeBackupKeysBatch failed", e);
                call.reject("writeBackupKeysBatch failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void closeDownloadStream(PluginCall call) {
        String streamId = call.getString("streamId");
        if (streamId == null) {
            call.reject("Missing streamId");
            return;
        }
        DownloadHandle handle = downloadHandles.remove(streamId);
        if (handle == null) {
            call.resolve(new JSObject());
            return;
        }
        downloadExecutor.execute(() -> {
            try {
                handle.outputStream.flush();
                handle.outputStream.close();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && handle.mediaStoreUri != null) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.IS_PENDING, 0);
                    getContext().getContentResolver().update(handle.mediaStoreUri, values, null, null);
                }
                JSObject ret = new JSObject();
                ret.put("path", handle.displayPath);
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "closeDownloadStream failed", e);
                call.reject("Failed to close download stream: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("Missing url");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Failed to open url: " + e.getMessage());
        }
    }

    private File getAssetCacheDir() {
        File dir = new File(getContext().getFilesDir(), "risu_assets");
        if (!dir.exists()) {
            dir.mkdirs();
        }
        return dir;
    }

    private String safeAssetBasename(String key) {
        if (key == null || key.isEmpty()) return null;
        String normalized = key.replace("\\", "/");
        int slash = normalized.lastIndexOf('/');
        String name = (slash >= 0) ? normalized.substring(slash + 1) : normalized;
        name = name.trim();
        if (name.isEmpty() || name.equals(".") || name.equals("..") || name.contains("/")) {
            return null;
        }
        return name;
    }

    @PluginMethod
    public void listCachedAssets(PluginCall call) {
        ioExecutor.execute(() -> {
            try {
                File dir = getAssetCacheDir();
                String[] names = dir.list();
                com.getcapacitor.JSArray arr = new com.getcapacitor.JSArray();
                if (names != null) {
                    for (String n : names) {
                        arr.put(n);
                    }
                }
                JSObject ret = new JSObject();
                ret.put("items", arr);
                call.resolve(ret);
            } catch (Exception e) {
                JSObject ret = new JSObject();
                ret.put("items", new com.getcapacitor.JSArray());
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void cacheAsset(PluginCall call) {
        String key = call.getString("key");
        String dataBase64 = call.getString("dataBase64", "");
        String base = safeAssetBasename(key);
        if (base == null || dataBase64 == null || dataBase64.isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            call.resolve(ret);
            return;
        }
        ioExecutor.execute(() -> {
            try {
                File dir = getAssetCacheDir();
                File target = new File(dir, base);
                File tmp = new File(dir, base + ".tmp");
                byte[] bytes = Base64.decode(dataBase64, Base64.DEFAULT);
                try (FileOutputStream fos = new FileOutputStream(tmp)) {
                    fos.write(bytes);
                    fos.flush();
                }
                if (!tmp.renameTo(target)) {
                    try (FileOutputStream fos = new FileOutputStream(target)) {
                        fos.write(bytes);
                        fos.flush();
                    }
                    tmp.delete();
                }
                JSObject ret = new JSObject();
                ret.put("ok", true);
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "cacheAsset failed: " + base, e);
                JSObject ret = new JSObject();
                ret.put("ok", false);
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void deleteCachedAsset(PluginCall call) {
        String key = call.getString("key");
        String base = safeAssetBasename(key);
        if (base != null) {
            ioExecutor.execute(() -> {
                try {
                    File target = new File(getAssetCacheDir(), base);
                    if (target.exists()) {
                        target.delete();
                    }
                } catch (Exception ignored) {
                }
                call.resolve();
            });
        } else {
            call.resolve();
        }
    }

    @PluginMethod
    public void copyTextToClipboard(PluginCall call) {
        String text = call.getString("text");
        String label = call.getString("label", "RisuAI");
        if (text == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("reason", "empty");
            call.resolve(ret);
            return;
        }
        // Android Binder IPC rejects clipboard payloads near ~1MB (UTF-16 = ~500k chars max, safe ~420k)
        final int expectedLen = text.length();
        if (expectedLen > 420_000) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("reason", "too_large");
            ret.put("textLength", expectedLen);
            call.resolve(ret);
            return;
        }
        Context ctx = getContext();
        if (ctx == null || getActivity() == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("reason", "no_context");
            call.resolve(ret);
            return;
        }
        final String safeLabel = (label != null && !label.isEmpty()) ? label : "RisuAI";
        getActivity().runOnUiThread(() -> {
            JSObject ret = new JSObject();
            ret.put("textLength", expectedLen);
            try {
                ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm == null) {
                    ret.put("ok", false);
                    ret.put("reason", "unavailable");
                    call.resolve(ret);
                    return;
                }
                ClipData clip = ClipData.newPlainText(safeLabel, text);
                cm.setPrimaryClip(clip);

                // Verify the clipboard actually stored the full text (catches silent OEM/Binder drops)
                int verifiedLen = expectedLen;
                try {
                    ClipData check = cm.getPrimaryClip();
                    if (check != null && check.getItemCount() > 0) {
                        CharSequence cs = check.getItemAt(0).getText();
                        verifiedLen = cs != null ? cs.length() : 0;
                    } else if (expectedLen > 0) {
                        verifiedLen = 0;
                    }
                } catch (Throwable verifyIgnored) {
                    // Some Android versions restrict getPrimaryClip if window focus momentarily shifted
                }

                ret.put("verifiedLength", verifiedLen);
                if (expectedLen > 0 && verifiedLen == 0) {
                    ret.put("ok", false);
                    ret.put("reason", "too_large");
                } else if (expectedLen > 0 && verifiedLen < expectedLen) {
                    ret.put("ok", false);
                    ret.put("reason", "truncated");
                } else {
                    ret.put("ok", true);
                }
                call.resolve(ret);
            } catch (Throwable t) {
                Log.e(TAG, "copyTextToClipboard failed (len=" + expectedLen + ")", t);
                ret.put("ok", false);
                String msg = t.getClass().getSimpleName() + ": " + (t.getMessage() != null ? t.getMessage() : "");
                boolean isBinderLimit = msg.contains("TransactionTooLarge")
                    || expectedLen > 200_000;
                ret.put("reason", isBinderLimit ? "too_large" : "failed");
                ret.put("error", msg);
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void copyHtmlToClipboard(PluginCall call) {
        String html = call.getString("html");
        String plainText = call.getString("plainText", "RisuAI Log");
        String label = call.getString("label", "RisuAI HTML Log");
        if (html == null || html.isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("reason", "empty");
            call.resolve(ret);
            return;
        }
        // Keep plainText short so maximum Android Binder IPC budget goes strictly to text/html
        String trimmedPlain = (plainText != null && !plainText.isEmpty()) ? plainText : "RisuAI Log";
        if (trimmedPlain.length() > 2000) {
            trimmedPlain = trimmedPlain.substring(0, 2000);
        }
        final String finalPlain = trimmedPlain;
        final int expectedHtmlLen = html.length();
        Context ctx = getContext();
        if (ctx == null || getActivity() == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("reason", "no_context");
            call.resolve(ret);
            return;
        }
        final String safeLabel = (label != null && !label.isEmpty()) ? label : "RisuAI HTML Log";
        getActivity().runOnUiThread(() -> {
            JSObject ret = new JSObject();
            ret.put("textLength", expectedHtmlLen);
            try {
                ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm == null) {
                    ret.put("ok", false);
                    ret.put("reason", "unavailable");
                    call.resolve(ret);
                    return;
                }

                // Always store genuine text/html via ClipData.newHtmlText (NEVER silently downgrade to
                // plainText, which strips rich HTML & breaks Froala/Arca Live automatic image uploads).
                ClipData clip = ClipData.newHtmlText(safeLabel, finalPlain, html);
                try {
                    cm.setPrimaryClip(clip);
                } catch (Throwable firstErr) {
                    // Retry once with minimal 10-char plainText to free extra Binder headroom
                    ClipData tinyPlainClip = ClipData.newHtmlText(safeLabel, "RisuAI Log", html);
                    cm.setPrimaryClip(tinyPlainClip);
                }

                int verifiedLen = expectedHtmlLen;
                try {
                    ClipData check = cm.getPrimaryClip();
                    if (check != null && check.getItemCount() > 0) {
                        String gotHtml = check.getItemAt(0).getHtmlText();
                        verifiedLen = gotHtml != null ? gotHtml.length() : 0;
                    } else {
                        verifiedLen = 0;
                    }
                } catch (Throwable verifyIgnored) {
                }

                ret.put("verifiedLength", verifiedLen);
                if (verifiedLen == 0) {
                    ret.put("ok", false);
                    ret.put("reason", "too_large");
                } else if (verifiedLen < expectedHtmlLen) {
                    ret.put("ok", false);
                    ret.put("reason", "truncated");
                } else {
                    ret.put("ok", true);
                }
                call.resolve(ret);
            } catch (Throwable t) {
                Log.e(TAG, "copyHtmlToClipboard failed (htmlLen=" + expectedHtmlLen + ")", t);
                ret.put("ok", false);
                String msg = t.getClass().getSimpleName() + ": " + (t.getMessage() != null ? t.getMessage() : "");
                boolean isBinderLimit = msg.contains("TransactionTooLarge")
                    || expectedHtmlLen > 180_000;
                ret.put("reason", isBinderLimit ? "too_large" : "failed");
                ret.put("error", msg);
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void copyImageToClipboard(PluginCall call) {
        String dataBase64 = call.getString("dataBase64", "");
        String rawName = call.getString("fileName", "risu_log.png");
        if (dataBase64 == null || dataBase64.isEmpty()) {
            call.reject("Missing image data");
            return;
        }
        String fileName = sanitizeFileName(rawName);
        if (!fileName.toLowerCase().endsWith(".png")) {
            fileName = fileName + ".png";
        }
        final String finalFileName = fileName;
        ioExecutor.execute(() -> {
            try {
                Context ctx = getContext();
                if (ctx == null) {
                    call.reject("No context");
                    return;
                }
                File dir = new File(ctx.getCacheDir(), "clipboard_images");
                if (!dir.exists()) {
                    dir.mkdirs();
                }
                // Keep clipboard cache clean (remove older temp images)
                File[] oldFiles = dir.listFiles();
                if (oldFiles != null && oldFiles.length > 5) {
                    for (File f : oldFiles) {
                        try { f.delete(); } catch (Exception ignored) {}
                    }
                }
                File outFile = new File(dir, System.currentTimeMillis() + "_" + finalFileName);
                byte[] bytes = Base64.decode(dataBase64, Base64.DEFAULT);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(bytes);
                    fos.flush();
                }
                Uri contentUri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", outFile);
                getActivity().runOnUiThread(() -> {
                    try {
                        ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
                        if (cm == null) {
                            call.reject("ClipboardManager unavailable");
                            return;
                        }
                        ClipData clip = ClipData.newUri(ctx.getContentResolver(), "RisuAI Log Image", contentUri);
                        cm.setPrimaryClip(clip);
                        JSObject ret = new JSObject();
                        ret.put("ok", true);
                        call.resolve(ret);
                    } catch (Exception uiErr) {
                        Log.e(TAG, "copyImageToClipboard UI error", uiErr);
                        call.reject("Clipboard copy failed: " + uiErr.getMessage());
                    }
                });
            } catch (Exception e) {
                Log.e(TAG, "copyImageToClipboard failed", e);
                call.reject("Failed to copy image: " + e.getMessage());
            }
        });
    }

    // ==================== Native SQLite WAL Storage Methods ====================

    private RisuSqliteStore getSqliteStore() {
        return RisuSqliteStore.getInstance(getContext());
    }

    @PluginMethod
    public void getLocalServerInfo(PluginCall call) {
        ioExecutor.execute(() -> {
            try {
                RisuLocalStorageServer server = getOrStartLocalServer(getContext());
                JSObject ret = new JSObject();
                ret.put("port", server.getPort());
                ret.put("token", server.getAuthToken());
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "getLocalServerInfo failed", e);
                call.reject("Failed to start local storage server: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void sqliteSet(PluginCall call) {
        String key = call.getString("key");
        String dataBase64 = call.getString("dataBase64", "");
        if (key == null || key.isEmpty()) {
            call.reject("Missing key");
            return;
        }
        sqliteWriteExecutor.execute(() -> {
            try {
                byte[] bytes = (dataBase64 != null && !dataBase64.isEmpty())
                    ? Base64.decode(dataBase64, Base64.DEFAULT)
                    : new byte[0];
                getSqliteStore().putBytes(key, bytes);
                call.resolve();
            } catch (Exception e) {
                Log.e(TAG, "sqliteSet failed for key: " + key, e);
                call.reject("sqliteSet failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void sqliteSetBatch(PluginCall call) {
        final com.getcapacitor.JSArray itemsArr = call.getArray("items");
        if (itemsArr == null) {
            call.reject("Missing items");
            return;
        }
        sqliteWriteExecutor.execute(() -> {
            try {
                int written = getSqliteStore().putBatchStreaming(new RisuSqliteStore.BatchSource() {
                    @Override
                    public int size() {
                        return itemsArr.length();
                    }

                    @Override
                    public String getKey(int index) {
                        org.json.JSONObject obj = itemsArr.optJSONObject(index);
                        return obj != null ? obj.optString("key", "") : "";
                    }

                    @Override
                    public byte[] decodeData(int index) {
                        org.json.JSONObject obj = itemsArr.optJSONObject(index);
                        if (obj == null) return new byte[0];
                        String b64 = obj.optString("dataBase64", "");
                        return (b64 != null && !b64.isEmpty())
                            ? Base64.decode(b64, Base64.DEFAULT)
                            : new byte[0];
                    }
                });
                JSObject ret = new JSObject();
                ret.put("count", written);
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "sqliteSetBatch failed", e);
                call.reject("sqliteSetBatch failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void sqliteCopyKey(PluginCall call) {
        String fromKey = call.getString("fromKey");
        String toKey = call.getString("toKey");
        if (fromKey == null || fromKey.isEmpty() || toKey == null || toKey.isEmpty()) {
            call.reject("Missing fromKey or toKey");
            return;
        }
        sqliteWriteExecutor.execute(() -> {
            try {
                boolean copied = getSqliteStore().copyKey(fromKey, toKey);
                JSObject ret = new JSObject();
                ret.put("copied", copied);
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "sqliteCopyKey failed: " + fromKey + " -> " + toKey, e);
                call.reject("sqliteCopyKey failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void sqliteWriteOpen(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("Missing key");
            return;
        }
        sqliteWriteExecutor.execute(() -> {
            try {
                String streamId = getSqliteStore().openWriteStream(key);
                JSObject ret = new JSObject();
                ret.put("streamId", streamId);
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "sqliteWriteOpen failed for key: " + key, e);
                call.reject("sqliteWriteOpen failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void sqliteWriteChunk(PluginCall call) {
        String streamId = call.getString("streamId");
        String chunkBase64 = call.getString("chunkBase64", "");
        if (streamId == null || streamId.isEmpty()) {
            call.reject("Missing streamId");
            return;
        }
        sqliteWriteExecutor.execute(() -> {
            try {
                if (chunkBase64 != null && !chunkBase64.isEmpty()) {
                    byte[] bytes = Base64.decode(chunkBase64, Base64.DEFAULT);
                    getSqliteStore().appendWriteStream(streamId, bytes);
                }
                call.resolve();
            } catch (Exception e) {
                Log.e(TAG, "sqliteWriteChunk failed: " + streamId, e);
                call.reject("sqliteWriteChunk failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void sqliteWriteCommit(PluginCall call) {
        String streamId = call.getString("streamId");
        if (streamId == null || streamId.isEmpty()) {
            call.reject("Missing streamId");
            return;
        }
        sqliteWriteExecutor.execute(() -> {
            try {
                getSqliteStore().commitWriteStream(streamId);
                call.resolve();
            } catch (Exception e) {
                Log.e(TAG, "sqliteWriteCommit failed: " + streamId, e);
                call.reject("sqliteWriteCommit failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void sqliteWriteAbort(PluginCall call) {
        String streamId = call.getString("streamId");
        if (streamId == null || streamId.isEmpty()) {
            call.resolve();
            return;
        }
        sqliteWriteExecutor.execute(() -> {
            try {
                getSqliteStore().abortWriteStream(streamId);
            } catch (Exception ignored) {
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void sqliteRemove(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.resolve();
            return;
        }
        sqliteWriteExecutor.execute(() -> {
            try {
                getSqliteStore().remove(key);
                call.resolve();
            } catch (Exception e) {
                Log.e(TAG, "sqliteRemove failed for key: " + key, e);
                call.reject("sqliteRemove failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void sqliteHas(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("exists", false);
            call.resolve(ret);
            return;
        }
        ioExecutor.execute(() -> {
            try {
                boolean exists = getSqliteStore().hasKey(key);
                JSObject ret = new JSObject();
                ret.put("exists", exists);
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "sqliteHas failed for key: " + key, e);
                JSObject ret = new JSObject();
                ret.put("exists", false);
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void sqliteKeys(PluginCall call) {
        String prefix = call.getString("prefix", "");
        ioExecutor.execute(() -> {
            try {
                List<String> keys = getSqliteStore().listKeys(prefix);
                com.getcapacitor.JSArray arr = new com.getcapacitor.JSArray();
                for (String k : keys) {
                    arr.put(k);
                }
                JSObject ret = new JSObject();
                ret.put("items", arr);
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "sqliteKeys failed", e);
                call.reject("sqliteKeys failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void sqliteListWithSizes(PluginCall call) {
        String prefix = call.getString("prefix", "");
        ioExecutor.execute(() -> {
            try {
                List<RisuSqliteStore.KeySize> list = getSqliteStore().listKeysWithSizes(prefix);
                com.getcapacitor.JSArray arr = new com.getcapacitor.JSArray();
                for (RisuSqliteStore.KeySize item : list) {
                    JSObject obj = new JSObject();
                    obj.put("key", item.key);
                    obj.put("size", item.size);
                    arr.put(obj);
                }
                JSObject ret = new JSObject();
                ret.put("items", arr);
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "sqliteListWithSizes failed", e);
                call.reject("sqliteListWithSizes failed: " + e.getMessage());
            }
        });
    }
}
