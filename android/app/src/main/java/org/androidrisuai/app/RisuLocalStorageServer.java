package org.androidrisuai.app;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Zero-dependency loopback-only (127.0.0.1) binary HTTP server for high-throughput,
 * low-memory writes from the WebView into RisuSqliteStore without Base64/JSON Capacitor bridge churn.
 *
 * Security model:
 *  - Bound strictly to 127.0.0.1 (never exposed to network interfaces).
 *  - Every non-OPTIONS request must include a constant-time-verified 256-bit per-session X-Risu-Token.
 *  - CORS strictly restricts Origin to local Capacitor/localhost origins.
 */
public final class RisuLocalStorageServer {

    public interface StorageSink {
        void putStream(String key, InputStream bodyStream, long contentLength) throws IOException;
        int putBatchFromStream(InputStream bodyStream, int count) throws IOException;
    }

    private static final int MAX_HEADER_BYTES = 32 * 1024;
    private static final int SOCKET_TIMEOUT_MS = 60_000;
    private static final int KEEP_ALIVE_IDLE_TIMEOUT_MS = 15_000;
    private static final int MAX_KEEP_ALIVE_REQUESTS = 256;

    private final StorageSink sink;
    private final String authToken;
    private final byte[] authTokenBytes;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final ExecutorService workerPool;

    private ServerSocket serverSocket;
    private Thread acceptThread;

    public RisuLocalStorageServer(StorageSink sink) {
        this.sink = sink;
        this.authToken = generateRandomToken();
        this.authTokenBytes = this.authToken.getBytes(StandardCharsets.UTF_8);
        ThreadPoolExecutor pool = new ThreadPoolExecutor(
            1,
            6,
            30L,
            TimeUnit.SECONDS,
            new LinkedBlockingQueue<>(64)
        );
        pool.allowCoreThreadTimeOut(true);
        this.workerPool = pool;
    }

    private static String generateRandomToken() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        StringBuilder sb = new StringBuilder(64);
        for (byte b : bytes) {
            sb.append(Character.forDigit((b >>> 4) & 0xF, 16));
            sb.append(Character.forDigit(b & 0xF, 16));
        }
        return sb.toString();
    }

    public synchronized int start() throws IOException {
        if (running.get() && serverSocket != null && !serverSocket.isClosed()) {
            return serverSocket.getLocalPort();
        }
        serverSocket = new ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"));
        int port = serverSocket.getLocalPort();
        running.set(true);
        acceptThread = new Thread(this::acceptLoop, "RisuLocalStorageServer");
        acceptThread.setDaemon(true);
        acceptThread.start();
        return port;
    }

    public synchronized void stop() {
        running.set(false);
        if (serverSocket != null) {
            try {
                serverSocket.close();
            } catch (IOException ignored) {
            }
            serverSocket = null;
        }
        workerPool.shutdownNow();
    }

    public int getPort() {
        ServerSocket ss = serverSocket;
        return ss != null && !ss.isClosed() ? ss.getLocalPort() : -1;
    }

    public String getAuthToken() {
        return authToken;
    }

    private void acceptLoop() {
        while (running.get()) {
            try {
                ServerSocket ss = serverSocket;
                if (ss == null || ss.isClosed()) break;
                Socket client = ss.accept();
                try {
                    workerPool.execute(() -> handleClient(client));
                } catch (RuntimeException rejected) {
                    try { client.close(); } catch (IOException ignored) {}
                }
            } catch (IOException e) {
                if (!running.get()) break;
            }
        }
    }

    private static String resolveAllowedOrigin(String origin) {
        if (origin == null || origin.isEmpty()) return "https://localhost";
        String lower = origin.toLowerCase(Locale.US);
        if (lower.equals("https://localhost")
            || lower.equals("http://localhost")
            || lower.equals("capacitor://localhost")
            || lower.startsWith("http://localhost:")
            || lower.startsWith("https://localhost:")
            || lower.startsWith("http://127.0.0.1:")) {
            return origin;
        }
        return "https://localhost";
    }

    private static String decodeHexToUtf8(String hex) {
        if (hex == null || (hex.length() % 2) != 0) return null;
        int len = hex.length();
        byte[] out = new byte[len / 2];
        for (int i = 0; i < len; i += 2) {
            int hi = Character.digit(hex.charAt(i), 16);
            int lo = Character.digit(hex.charAt(i + 1), 16);
            if (hi == -1 || lo == -1) return null;
            out[i / 2] = (byte) ((hi << 4) + lo);
        }
        return new String(out, StandardCharsets.UTF_8);
    }

    private boolean isAuthorized(String tokenHeader) {
        if (tokenHeader == null) return false;
        byte[] provided = tokenHeader.trim().getBytes(StandardCharsets.UTF_8);
        return MessageDigest.isEqual(authTokenBytes, provided);
    }

    private static String readHeaderBlock(InputStream in) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream(512);
        int state = 0;
        while (baos.size() < MAX_HEADER_BYTES) {
            int b = in.read();
            if (b == -1) {
                return baos.size() == 0 ? null : baos.toString("ISO-8859-1");
            }
            baos.write(b);
            if (state == 0 && b == '\r') state = 1;
            else if (state == 1 && b == '\n') state = 2;
            else if (state == 2 && b == '\r') state = 3;
            else if (state == 3 && b == '\n') return baos.toString("ISO-8859-1");
            else state = (b == '\r') ? 1 : 0;
        }
        throw new IOException("HTTP headers too large");
    }

    private void handleClient(Socket socket) {
        try {
            socket.setTcpNoDelay(true);
            BufferedInputStream in = new BufferedInputStream(socket.getInputStream(), 65536);
            OutputStream out = socket.getOutputStream();

            int requestsHandled = 0;
            while (running.get() && requestsHandled < MAX_KEEP_ALIVE_REQUESTS) {
                socket.setSoTimeout(requestsHandled == 0 ? SOCKET_TIMEOUT_MS : KEEP_ALIVE_IDLE_TIMEOUT_MS);
                String headerBlock;
                try {
                    headerBlock = readHeaderBlock(in);
                } catch (java.net.SocketTimeoutException idleTimeout) {
                    break;
                }
                if (headerBlock == null || headerBlock.isEmpty()) {
                    break;
                }
                requestsHandled++;

                String[] lines = headerBlock.split("\r\n");
                if (lines.length == 0) {
                    break;
                }
                String[] reqParts = lines[0].split(" ");
                if (reqParts.length < 2) {
                    sendResponse(out, 400, "Bad Request", "https://localhost", "Bad Request", false);
                    break;
                }
                String method = reqParts[0].toUpperCase(Locale.US);
                String fullPath = reqParts[1];
                String httpVersion = reqParts.length >= 3 ? reqParts[2].toUpperCase(Locale.US) : "HTTP/1.1";
                int qIdx = fullPath.indexOf('?');
                String path = qIdx >= 0 ? fullPath.substring(0, qIdx) : fullPath;

                Map<String, String> headers = new HashMap<>();
                for (int i = 1; i < lines.length; i++) {
                    String line = lines[i];
                    if (line.isEmpty()) break;
                    int colon = line.indexOf(':');
                    if (colon > 0) {
                        headers.put(
                            line.substring(0, colon).trim().toLowerCase(Locale.US),
                            line.substring(colon + 1).trim()
                        );
                    }
                }

                String connHeader = headers.get("connection");
                boolean clientWantsClose = (connHeader != null && connHeader.toLowerCase(Locale.US).contains("close"))
                    || ("HTTP/1.0".equals(httpVersion) && (connHeader == null || !connHeader.toLowerCase(Locale.US).contains("keep-alive")));
                boolean keepAlive = !clientWantsClose && requestsHandled < MAX_KEEP_ALIVE_REQUESTS;
                String allowedOrigin = resolveAllowedOrigin(headers.get("origin"));

                // Use full active timeout while streaming potentially large request bodies
                socket.setSoTimeout(SOCKET_TIMEOUT_MS);

                if ("OPTIONS".equals(method)) {
                    sendCorsPreflight(out, allowedOrigin, keepAlive);
                    if (!keepAlive) break;
                    continue;
                }

                if (!isAuthorized(headers.get("x-risu-token"))) {
                    sendResponse(out, 403, "Forbidden", allowedOrigin, "Forbidden", false);
                    break;
                }

                if ("GET".equals(method) && "/ping".equals(path)) {
                    sendResponse(out, 200, "OK", allowedOrigin, "ok", keepAlive);
                    if (!keepAlive) break;
                    continue;
                }

                boolean isChunked = headers.get("transfer-encoding") != null
                    && headers.get("transfer-encoding").toLowerCase(Locale.US).contains("chunked");
                long contentLength = -1L;
                if (!isChunked) {
                    String clHeader = headers.get("content-length");
                    if (clHeader != null) {
                        try {
                            contentLength = Long.parseLong(clHeader);
                        } catch (NumberFormatException ignored) {
                            sendResponse(out, 400, "Bad Request", allowedOrigin, "Invalid Content-Length", false);
                            break;
                        }
                    }
                }

                if ("PUT".equals(method) && path.startsWith("/kv/")) {
                    String hex = path.substring("/kv/".length());
                    String key = decodeHexToUtf8(hex);
                    if (key == null || key.isEmpty()) {
                        sendResponse(out, 400, "Bad Request", allowedOrigin, "Invalid key", false);
                        break;
                    }
                    if (isChunked) {
                        sink.putStream(key, new ChunkedInputStream(in), -1L);
                    } else {
                        if (contentLength < 0) {
                            sendResponse(out, 411, "Length Required", allowedOrigin, "Length Required", false);
                            break;
                        }
                        LimitedInputStream limited = new LimitedInputStream(in, contentLength);
                        sink.putStream(key, limited, contentLength);
                        limited.drainRemaining();
                    }
                    sendResponse(out, 200, "OK", allowedOrigin, "ok", keepAlive);
                    if (!keepAlive) break;
                    continue;
                }

                if ("POST".equals(method) && "/kv-batch".equals(path)) {
                    InputStream bodyStream;
                    LimitedInputStream limited = null;
                    if (isChunked) {
                        bodyStream = new ChunkedInputStream(in);
                    } else {
                        if (contentLength < 4) {
                            sendResponse(out, 400, "Bad Request", allowedOrigin, "Missing batch payload", false);
                            break;
                        }
                        limited = new LimitedInputStream(in, contentLength);
                        bodyStream = limited;
                    }
                    int count = readUint32LE(bodyStream);
                    if (count < 0 || count > 10000) {
                        sendResponse(out, 400, "Bad Request", allowedOrigin, "Invalid batch count", false);
                        break;
                    }
                    int written = sink.putBatchFromStream(bodyStream, count);
                    if (limited != null) {
                        limited.drainRemaining();
                    }
                    sendResponse(out, 200, "OK", allowedOrigin, String.valueOf(written), keepAlive);
                    if (!keepAlive) break;
                    continue;
                }

                sendResponse(out, 404, "Not Found", allowedOrigin, "Not Found", false);
                break;
            }
        } catch (Exception e) {
            try {
                sendResponse(
                    socket.getOutputStream(),
                    500,
                    "Internal Server Error",
                    "https://localhost",
                    e.getMessage() != null ? e.getMessage() : "Server error",
                    false
                );
            } catch (Exception ignored) {
            }
        } finally {
            try {
                socket.close();
            } catch (IOException ignored) {
            }
        }
    }

    private static void sendCorsPreflight(OutputStream out, String origin, boolean keepAlive) throws IOException {
        String conn = keepAlive
            ? "Connection: keep-alive\r\nKeep-Alive: timeout=15, max=" + MAX_KEEP_ALIVE_REQUESTS + "\r\n"
            : "Connection: close\r\n";
        String resp = "HTTP/1.1 204 No Content\r\n"
            + "Access-Control-Allow-Origin: " + origin + "\r\n"
            + "Access-Control-Allow-Methods: GET, PUT, POST, OPTIONS\r\n"
            + "Access-Control-Allow-Headers: X-Risu-Token, Content-Type\r\n"
            + "Access-Control-Max-Age: 86400\r\n"
            + "Content-Length: 0\r\n"
            + conn + "\r\n";
        out.write(resp.getBytes(StandardCharsets.US_ASCII));
        out.flush();
    }

    private static void sendResponse(OutputStream out, int code, String reason, String origin, String body, boolean keepAlive) throws IOException {
        byte[] bodyBytes = body != null ? body.getBytes(StandardCharsets.UTF_8) : new byte[0];
        String conn = keepAlive
            ? "Connection: keep-alive\r\nKeep-Alive: timeout=15, max=" + MAX_KEEP_ALIVE_REQUESTS + "\r\n"
            : "Connection: close\r\n";
        String header = "HTTP/1.1 " + code + " " + reason + "\r\n"
            + "Content-Type: text/plain; charset=utf-8\r\n"
            + "Content-Length: " + bodyBytes.length + "\r\n"
            + "Access-Control-Allow-Origin: " + origin + "\r\n"
            + "Cache-Control: no-store\r\n"
            + conn + "\r\n";
        out.write(header.getBytes(StandardCharsets.US_ASCII));
        if (bodyBytes.length > 0) {
            out.write(bodyBytes);
        }
        out.flush();
    }

    public static int readUint32LE(InputStream in) throws IOException {
        byte[] buf = new byte[4];
        readFully(in, buf, 0, 4);
        long v = (buf[0] & 0xFFL)
            | ((buf[1] & 0xFFL) << 8)
            | ((buf[2] & 0xFFL) << 16)
            | ((buf[3] & 0xFFL) << 24);
        if (v > Integer.MAX_VALUE) {
            throw new IOException("Uint32 exceeds Integer.MAX_VALUE: " + v);
        }
        return (int) v;
    }

    public static void readFully(InputStream in, byte[] dst, int off, int len) throws IOException {
        int pos = 0;
        while (pos < len) {
            int n = in.read(dst, off + pos, len - pos);
            if (n == -1) {
                throw new EOFException("Unexpected EOF while reading " + len + " bytes (got " + pos + ")");
            }
            pos += n;
        }
    }

    public static final class LimitedInputStream extends InputStream {
        private final InputStream delegate;
        private long remaining;

        public LimitedInputStream(InputStream delegate, long limit) {
            this.delegate = delegate;
            this.remaining = Math.max(0L, limit);
        }

        @Override
        public int read() throws IOException {
            if (remaining <= 0) return -1;
            int b = delegate.read();
            if (b != -1) remaining--;
            return b;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (remaining <= 0) return -1;
            int toRead = (int) Math.min(len, remaining);
            int n = delegate.read(b, off, toRead);
            if (n > 0) remaining -= n;
            return n;
        }

        public void drainRemaining() throws IOException {
            if (remaining <= 0) return;
            byte[] discard = new byte[4096];
            while (remaining > 0) {
                int n = read(discard, 0, discard.length);
                if (n == -1) break;
            }
        }
    }

    private static final class ChunkedInputStream extends InputStream {
        private final InputStream in;
        private int chunkRemaining = 0;
        private boolean eof = false;

        ChunkedInputStream(InputStream in) {
            this.in = in;
        }

        private String readLine() throws IOException {
            ByteArrayOutputStream baos = new ByteArrayOutputStream(32);
            int prev = -1;
            while (true) {
                int b = in.read();
                if (b == -1) throw new EOFException("Unexpected EOF in chunked stream");
                if (prev == '\r' && b == '\n') {
                    byte[] arr = baos.toByteArray();
                    return new String(arr, 0, Math.max(0, arr.length - 1), StandardCharsets.US_ASCII);
                }
                baos.write(b);
                prev = b;
            }
        }

        private boolean ensureChunk() throws IOException {
            if (eof) return false;
            if (chunkRemaining > 0) return true;
            String sizeLine = readLine().trim();
            int semi = sizeLine.indexOf(';');
            if (semi >= 0) sizeLine = sizeLine.substring(0, semi).trim();
            chunkRemaining = Integer.parseInt(sizeLine, 16);
            if (chunkRemaining == 0) {
                // Consume trailing CRLF after final 0 chunk
                while (!readLine().isEmpty()) {
                    // skip trailers
                }
                eof = true;
                return false;
            }
            return true;
        }

        private void consumeChunkCrlfIfDone() throws IOException {
            if (chunkRemaining == 0) {
                int r = in.read();
                int n = in.read();
                if (r != '\r' || n != '\n') {
                    throw new IOException("Malformed chunk terminator");
                }
            }
        }

        @Override
        public int read() throws IOException {
            if (!ensureChunk()) return -1;
            int b = in.read();
            if (b == -1) throw new EOFException("Unexpected EOF inside chunk");
            chunkRemaining--;
            consumeChunkCrlfIfDone();
            return b;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (!ensureChunk()) return -1;
            int toRead = Math.min(len, chunkRemaining);
            int n = in.read(b, off, toRead);
            if (n == -1) throw new EOFException("Unexpected EOF inside chunk");
            chunkRemaining -= n;
            consumeChunkCrlfIfDone();
            return n;
        }
    }
}
