package org.androidrisuai.app;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.Socket;
import java.net.URL;
import java.net.URLEncoder;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.Security;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SNIHostName;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSession;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

@CapacitorPlugin(name = "RisuNative")
public class RisuNativePlugin extends Plugin {

    private static final String TAG = "RisuNative";
    static {
        try {
            Security.setProperty("networkaddress.cache.negative.ttl", "0");
        } catch (Exception ignored) {
        }
    }

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final ConcurrentHashMap<String, ActiveStream> activeStreams = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, DownloadHandle> downloadHandles = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, CachedDnsEntry> dohCache = new ConcurrentHashMap<>();

    private static class CachedDnsEntry {
        final String ip;
        final long expiresAtMs;

        CachedDnsEntry(String ip, long expiresAtMs) {
            this.ip = ip;
            this.expiresAtMs = expiresAtMs;
        }
    }

    private static class SniOverrideSslSocketFactory extends SSLSocketFactory {
        private final SSLSocketFactory delegate;
        private final String sniHost;

        SniOverrideSslSocketFactory(SSLSocketFactory delegate, String sniHost) {
            this.delegate = delegate;
            this.sniHost = sniHost;
        }

        private Socket applySni(Socket socket) {
            if (socket instanceof SSLSocket && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                try {
                    SSLSocket sslSocket = (SSLSocket) socket;
                    SSLParameters params = sslSocket.getSSLParameters();
                    params.setServerNames(Collections.singletonList(new SNIHostName(sniHost)));
                    sslSocket.setSSLParameters(params);
                } catch (Exception ignored) {
                }
            }
            return socket;
        }

        @Override
        public String[] getDefaultCipherSuites() {
            return delegate.getDefaultCipherSuites();
        }

        @Override
        public String[] getSupportedCipherSuites() {
            return delegate.getSupportedCipherSuites();
        }

        @Override
        public Socket createSocket() throws IOException {
            return applySni(delegate.createSocket());
        }

        @Override
        public Socket createSocket(Socket s, String host, int port, boolean autoClose) throws IOException {
            return applySni(delegate.createSocket(s, sniHost, port, autoClose));
        }

        @Override
        public Socket createSocket(String host, int port) throws IOException {
            return applySni(delegate.createSocket(host, port));
        }

        @Override
        public Socket createSocket(String host, int port, InetAddress localHost, int localPort) throws IOException {
            return applySni(delegate.createSocket(host, port, localHost, localPort));
        }

        @Override
        public Socket createSocket(InetAddress host, int port) throws IOException {
            return applySni(delegate.createSocket(host, port));
        }

        @Override
        public Socket createSocket(InetAddress address, int port, InetAddress localAddress, int localPort) throws IOException {
            return applySni(delegate.createSocket(address, port, localAddress, localPort));
        }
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

    private HttpURLConnection openOnActiveNetwork(URL url) throws IOException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && getContext() != null) {
            try {
                ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    Network activeNetwork = cm.getActiveNetwork();
                    if (activeNetwork != null) {
                        return (HttpURLConnection) activeNetwork.openConnection(url);
                    }
                }
            } catch (Exception ignored) {
            }
        }
        return (HttpURLConnection) url.openConnection();
    }

    private static boolean isIpLiteral(String host) {
        if (host == null || host.isEmpty()) return true;
        if (host.contains(":")) return true; // IPv6
        return host.matches("^\\d{1,3}(\\.\\d{1,3}){3}$");
    }

    private String queryDoHEndpoint(String endpointUrl) {
        HttpURLConnection dohConn = null;
        try {
            URL url = new URL(endpointUrl);
            dohConn = openOnActiveNetwork(url);
            dohConn.setConnectTimeout(6000);
            dohConn.setReadTimeout(6000);
            dohConn.setRequestMethod("GET");
            dohConn.setUseCaches(false);
            dohConn.setRequestProperty("Accept", "application/dns-json");
            int status = dohConn.getResponseCode();
            if (status < 200 || status >= 300) {
                return null;
            }
            InputStream is = dohConn.getInputStream();
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            byte[] buf = new byte[2048];
            int n;
            while ((n = is.read(buf)) != -1) {
                baos.write(buf, 0, n);
            }
            is.close();
            JSONObject json = new JSONObject(new String(baos.toByteArray(), StandardCharsets.UTF_8));
            JSONArray answers = json.optJSONArray("Answer");
            if (answers == null) {
                return null;
            }
            for (int i = 0; i < answers.length(); i++) {
                JSONObject ans = answers.optJSONObject(i);
                if (ans != null && ans.optInt("type", -1) == 1) {
                    String ip = ans.optString("data", "").trim();
                    if (isIpLiteral(ip) && !ip.contains(":")) {
                        int ttl = Math.max(30, Math.min(300, ans.optInt("TTL", 120)));
                        return ip + "|" + ttl;
                    }
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "DoH query failed for " + endpointUrl + ": " + e.getMessage());
        } finally {
            if (dohConn != null) {
                try {
                    dohConn.disconnect();
                } catch (Exception ignored) {
                }
            }
        }
        return null;
    }

    private String resolveHostViaDoH(String host) {
        if (host == null || host.isEmpty() || isIpLiteral(host)) {
            return null;
        }
        String key = host.toLowerCase();
        CachedDnsEntry cached = dohCache.get(key);
        long now = System.currentTimeMillis();
        if (cached != null && cached.expiresAtMs > now) {
            return cached.ip;
        }
        try {
            String encoded = URLEncoder.encode(host, "UTF-8");
            String res = queryDoHEndpoint("https://1.1.1.1/dns-query?name=" + encoded + "&type=A");
            if (res == null) {
                res = queryDoHEndpoint("https://8.8.8.8/resolve?name=" + encoded + "&type=A");
            }
            if (res != null) {
                String[] parts = res.split("\\|");
                String ip = parts[0];
                long ttlSecs = parts.length > 1 ? Long.parseLong(parts[1]) : 120L;
                dohCache.put(key, new CachedDnsEntry(ip, now + ttlSecs * 1000L));
                Log.i(TAG, "Resolved " + host + " via DoH -> " + ip + " (TTL " + ttlSecs + "s)");
                return ip;
            }
        } catch (Exception e) {
            Log.w(TAG, "resolveHostViaDoH failed for " + host + ": " + e.getMessage());
        }
        return null;
    }

    private HttpURLConnection openConfiguredConnection(
        String urlStr,
        String method,
        JSObject headersObj,
        byte[] bodyBytes,
        int connectTimeoutMs,
        int readTimeoutMs,
        String directIp,
        String originalHost
    ) throws IOException {
        URL originalUrl = new URL(urlStr);
        URL targetUrl = originalUrl;
        boolean usingDirectIp = directIp != null && !directIp.isEmpty() && originalHost != null && !originalHost.isEmpty();
        if (usingDirectIp) {
            targetUrl = new URL(originalUrl.getProtocol(), directIp, originalUrl.getPort(), originalUrl.getFile());
        }

        HttpURLConnection conn = openOnActiveNetwork(targetUrl);
        if (usingDirectIp && conn instanceof HttpsURLConnection) {
            HttpsURLConnection httpsConn = (HttpsURLConnection) conn;
            SSLSocketFactory defaultFactory = HttpsURLConnection.getDefaultSSLSocketFactory();
            httpsConn.setSSLSocketFactory(new SniOverrideSslSocketFactory(defaultFactory, originalHost));
            final HostnameVerifier defaultVerifier = HttpsURLConnection.getDefaultHostnameVerifier();
            httpsConn.setHostnameVerifier((hostname, session) -> defaultVerifier.verify(originalHost, session));
        }

        conn.setInstanceFollowRedirects(!usingDirectIp);
        conn.setConnectTimeout(Math.max(5000, connectTimeoutMs));
        conn.setReadTimeout(Math.max(10000, readTimeoutMs));
        conn.setRequestMethod(method != null && !method.isEmpty() ? method.toUpperCase() : "POST");
        conn.setUseCaches(false);

        if (usingDirectIp) {
            int port = originalUrl.getPort();
            boolean isDefaultPort = port == -1
                || ("https".equalsIgnoreCase(originalUrl.getProtocol()) && port == 443)
                || ("http".equalsIgnoreCase(originalUrl.getProtocol()) && port == 80);
            conn.setRequestProperty("Host", isDefaultPort ? originalHost : (originalHost + ":" + port));
        }

        if (headersObj != null) {
            Iterator<String> keys = headersObj.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                String value = headersObj.getString(key);
                if (key != null && value != null) {
                    if (usingDirectIp && key.equalsIgnoreCase("host")) {
                        continue;
                    }
                    // Avoid transparent gzip confusion if caller requests raw/SSE
                    if (!key.equalsIgnoreCase("accept-encoding")) {
                        conn.setRequestProperty(key, value);
                    }
                }
            }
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

    private HttpURLConnection openAndConnectWithDnsFallback(
        String urlStr,
        String method,
        JSObject headersObj,
        byte[] bodyBytes,
        int connectTimeoutMs,
        int readTimeoutMs,
        ActiveStream stream
    ) throws IOException {
        String currentUrl = urlStr;
        String currentMethod = method;
        byte[] currentBody = bodyBytes;

        for (int redirectCount = 0; redirectCount < 5; redirectCount++) {
            HttpURLConnection conn = null;
            boolean usedDirectIp = false;
            try {
                conn = openConfiguredConnection(currentUrl, currentMethod, headersObj, currentBody, connectTimeoutMs, readTimeoutMs, null, null);
                if (stream != null) stream.conn = conn;
                conn.getResponseCode();
                return conn;
            } catch (UnknownHostException uhe) {
                if (conn != null) {
                    try { conn.disconnect(); } catch (Exception ignored) {}
                    conn = null;
                }
                if (stream != null && stream.cancelled.get()) {
                    throw uhe;
                }
                URL parsed = new URL(currentUrl);
                String host = parsed.getHost();
                String resolvedIp = resolveHostViaDoH(host);
                if (resolvedIp == null) {
                    throw uhe;
                }
                usedDirectIp = true;
                conn = openConfiguredConnection(currentUrl, currentMethod, headersObj, currentBody, connectTimeoutMs, readTimeoutMs, resolvedIp, host);
                if (stream != null) stream.conn = conn;
                int status = conn.getResponseCode();
                if (usedDirectIp && (status == 301 || status == 302 || status == 303 || status == 307 || status == 308)) {
                    String location = conn.getHeaderField("Location");
                    if (location != null && !location.isEmpty()) {
                        URL nextUrl = new URL(parsed, location);
                        try { conn.disconnect(); } catch (Exception ignored) {}
                        currentUrl = nextUrl.toString();
                        if (status == 303 || ((status == 301 || status == 302) && "POST".equalsIgnoreCase(currentMethod))) {
                            currentMethod = "GET";
                            currentBody = null;
                        }
                        continue;
                    }
                }
                return conn;
            }
        }
        throw new IOException("Too many redirects");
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

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                byte[] bodyBytes = (bodyBase64 != null && !bodyBase64.isEmpty())
                    ? Base64.decode(bodyBase64, Base64.DEFAULT)
                    : null;

                conn = openAndConnectWithDnsFallback(urlStr, method, headersObj, bodyBytes, 30000, timeoutMs, null);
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

        executor.execute(() -> {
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
                conn = openAndConnectWithDnsFallback(urlStr, method, headersObj, bodyBytes, 30000, readTimeoutMs, stream);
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
                    errHeaders.put("x-risu-native-error", "1");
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

            downloadHandles.put(streamId, new DownloadHandle(os, mediaUri, displayPath));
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
        try {
            if (!chunkBase64.isEmpty()) {
                byte[] bytes = Base64.decode(chunkBase64, Base64.DEFAULT);
                handle.outputStream.write(bytes);
            }
            call.resolve();
        } catch (Exception e) {
            Log.e(TAG, "writeDownloadChunk failed", e);
            call.reject("Failed to write chunk: " + e.getMessage());
        }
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
        executor.execute(() -> {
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
        executor.execute(() -> {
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
            executor.execute(() -> {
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
}
