package org.androidrisuai.app;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ComponentCallbacks2;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.View;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;

import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

public class MainActivity extends BridgeActivity {

    private static final String TAG = "RisuMainActivity";
    private static final int SYSTEM_BAR_BG = Color.parseColor("#18191c");
    private static final AtomicInteger activeActivityCount = new AtomicInteger(0);
    private static volatile long lastRendererRecoveryAt = 0L;
    private final ExecutorService lifecycleExecutor = Executors.newSingleThreadExecutor();
    private ValueCallback<Uri[]> pendingFilePathCallback;
    private ActivityResultLauncher<Intent> externalFileChooserLauncher;
    private ActivityResultLauncher<Intent> processTextLauncher;
    private boolean launchingDirectProcessText = false;
    private long lastBackPressTime = 0L;
    private int lastPadLeft = -1;
    private int lastPadTop = -1;
    private int lastPadRight = -1;
    private int lastPadBottom = -1;

    private void runOnLifecycleExecutor(Runnable task) {
        if (!lifecycleExecutor.isShutdown()) {
            try {
                lifecycleExecutor.execute(task);
            } catch (RuntimeException ignored) {
            }
        }
    }

    private static String detectAssetMime(File file) {
        byte[] head = new byte[12];
        int read = 0;
        try (FileInputStream fis = new FileInputStream(file)) {
            read = fis.read(head);
        } catch (Exception ignored) {
        }
        return RisuCodecAndMimeHelper.detectMimeFromBytesAndName(head, read, file.getName());
    }

    private static void deleteDirQuietly(File dir) {
        if (dir == null || !dir.exists()) return;
        File[] children = dir.listFiles();
        if (children != null) {
            for (File child : children) {
                if (child.isDirectory()) {
                    deleteDirQuietly(child);
                } else {
                    child.delete();
                }
            }
        }
        dir.delete();
    }

    private static String getHeaderIgnoreCase(Map<String, String> headers, String name) {
        if (headers == null || name == null) return null;
        for (Map.Entry<String, String> e : headers.entrySet()) {
            if (e.getKey() != null && e.getKey().equalsIgnoreCase(name)) {
                return e.getValue();
            }
        }
        return null;
    }

    private static WebResourceResponse serveAssetFile(File assetFile, WebResourceRequest request) throws Exception {
        long fileSize = assetFile.length();
        String rangeHeader = request != null ? getHeaderIgnoreCase(request.getRequestHeaders(), "Range") : null;
        AssetRangeHelper.ByteRange range = AssetRangeHelper.parseRange(rangeHeader, fileSize);

        if (range != null) {
            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Accept-Ranges", "bytes");
            headers.put("Cache-Control", "no-store");
            if (!range.satisfiable) {
                headers.put("Content-Range", "bytes */" + fileSize);
                headers.put("Content-Length", "0");
                return new WebResourceResponse(
                    "text/plain",
                    "utf-8",
                    416,
                    "Range Not Satisfiable",
                    headers,
                    new ByteArrayInputStream(new byte[0])
                );
            }
            String mime = detectAssetMime(assetFile);
            long partLen = range.length();
            headers.put("Content-Range", "bytes " + range.start + "-" + range.end + "/" + fileSize);
            headers.put("Content-Length", String.valueOf(partLen));
            return new WebResourceResponse(
                mime,
                null,
                206,
                "Partial Content",
                headers,
                new AssetRangeHelper.BoundedFileInputStream(assetFile, range.start, partLen)
            );
        }

        // Single-open fast path for full asset reads: sniff 12-byte magic header and stream from the same fd
        FileInputStream fis = new FileInputStream(assetFile);
        long exactSize;
        try {
            exactSize = fis.getChannel().size();
        } catch (IOException e) {
            try { fis.close(); } catch (IOException ignored) {}
            throw e;
        }
        BufferedInputStream bis = new BufferedInputStream(fis, 65536);
        try {
            bis.mark(16);
            byte[] head = new byte[12];
            int read = bis.read(head);
            bis.reset();
            String mime = RisuCodecAndMimeHelper.detectMimeFromBytesAndName(head, read, assetFile.getName());
            boolean isLargeOrMedia = exactSize > (2L * 1024L * 1024L)
                || mime.startsWith("video/")
                || mime.startsWith("audio/");

            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Accept-Ranges", "bytes");
            // Never duplicate huge >2 MB files or video/audio into WebView's HTTP disk/RAM cache
            headers.put("Cache-Control", isLargeOrMedia ? "no-store" : "private, max-age=300");
            headers.put("Content-Length", String.valueOf(exactSize));
            return new WebResourceResponse(
                mime,
                null,
                200,
                "OK",
                headers,
                bis
            );
        } catch (Exception e) {
            try { bis.close(); } catch (Exception ignored) {}
            throw e;
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        activeActivityCount.incrementAndGet();
        // Disable Chromium WebView remote debugging overhead on release builds
        WebView.setWebContentsDebuggingEnabled(
            (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0
        );
        // Register custom RisuNative plugin before super.onCreate initializes the bridge
        registerPlugin(RisuNativePlugin.class);

        // Register ActivityResultLauncher for external file explorer picker
        // (supports Samsung My Files, Ziper/7Zipper/ZArchiver, Solid Explorer, Files, etc.)
        externalFileChooserLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> {
                ValueCallback<Uri[]> callback = pendingFilePathCallback;
                pendingFilePathCallback = null;
                if (callback == null) {
                    return;
                }

                Uri[] results = null;
                if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
                    Intent data = result.getData();
                    List<Uri> uriList = new ArrayList<>();

                    ClipData clipData = data.getClipData();
                    if (clipData != null && clipData.getItemCount() > 0) {
                        for (int i = 0; i < clipData.getItemCount(); i++) {
                            Uri uri = clipData.getItemAt(i).getUri();
                            if (uri != null) {
                                uriList.add(uri);
                            }
                        }
                    } else if (data.getData() != null) {
                        uriList.add(data.getData());
                    }

                    if (!uriList.isEmpty()) {
                        results = uriList.toArray(new Uri[0]);
                    }
                }

                callback.onReceiveValue(results);
            }
        );

        // Launcher for editable ACTION_PROCESS_TEXT intents so external apps (e.g. Google Translate)
        // receive the full untruncated text and can optionally return replacement text
        processTextLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> {
                if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
                    return;
                }
                CharSequence replacement = result.getData().getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT);
                if (replacement == null || this.bridge == null || this.bridge.getWebView() == null) {
                    return;
                }
                this.bridge.getWebView().evaluateJavascript(
                    ProcessTextHelper.buildReplaceSelectionJs(replacement.toString()),
                    null
                );
            }
        );

        super.onCreate(savedInstanceState);

        // Fix Android 15 edge-to-edge overlap with status bar, camera cutout, nav bar, and IME keyboard
        Window window = getWindow();
        if (window != null) {
            WindowCompat.setDecorFitsSystemWindows(window, false);
            window.setStatusBarColor(SYSTEM_BAR_BG);
            window.setNavigationBarColor(SYSTEM_BAR_BG);
            WindowInsetsControllerCompat insetsController =
                WindowCompat.getInsetsController(window, window.getDecorView());
            if (insetsController != null) {
                insetsController.setAppearanceLightStatusBars(false);
                insetsController.setAppearanceLightNavigationBars(false);
            }
        }

        View contentView = findViewById(android.R.id.content);
        if (contentView != null) {
            contentView.setBackgroundColor(SYSTEM_BAR_BG);
            ViewCompat.setOnApplyWindowInsetsListener(contentView, (v, windowInsets) -> {
                Insets systemBars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
                Insets cutout = windowInsets.getInsets(WindowInsetsCompat.Type.displayCutout());
                Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());

                int top = Math.max(systemBars.top, cutout.top);
                int bottom = Math.max(systemBars.bottom, ime.bottom);
                int left = Math.max(systemBars.left, cutout.left);
                int right = Math.max(systemBars.right, cutout.right);

                // Avoid redundant relayouts when soft keyboard dispatches identical insets while typing
                if (left != lastPadLeft || top != lastPadTop || right != lastPadRight || bottom != lastPadBottom) {
                    lastPadLeft = left;
                    lastPadTop = top;
                    lastPadRight = right;
                    lastPadBottom = bottom;
                    v.setPadding(left, top, right, bottom);
                }
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(contentView);
        }

        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            if (webView instanceof RisuWebView) {
                ((RisuWebView) webView).setProcessTextLauncher((intent, readOnly, fallback) -> {
                    launchingDirectProcessText = true;
                    try {
                        if (readOnly || processTextLauncher == null) {
                            MainActivity.this.startActivity(intent);
                        } else {
                            processTextLauncher.launch(intent);
                        }
                    } catch (ActivityNotFoundException ignored) {
                        // Silently ignore if target activity cannot be launched
                    } catch (RuntimeException e) {
                        if (fallback != null) {
                            fallback.run();
                        }
                    } finally {
                        launchingDirectProcessText = false;
                    }
                });
            }
            WebSettings settings = webView.getSettings();
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
            settings.setAllowFileAccess(true);
            settings.setAllowContentAccess(true);
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setJavaScriptCanOpenWindowsAutomatically(true);
            settings.setCacheMode(WebSettings.LOAD_DEFAULT);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                // Keep renderer bound even when opening external file pickers or Google Translate
                // so Android lmkd doesn't prematurely kill the WebView renderer process.
                webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
            }
            CookieManager.getInstance().setAcceptCookie(true);
            CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);

            // Clean up any legacy thumbnail disk cache from older builds in the background
            runOnLifecycleExecutor(() -> deleteDirQuietly(new File(getCacheDir(), "risu_thumbs")));

            // Enable two-finger pinch-to-zoom without floating +/- buttons
            settings.setSupportZoom(true);
            settings.setBuiltInZoomControls(true);
            settings.setDisplayZoomControls(false);
            settings.setUseWideViewPort(true);

            // Fast native streaming for /api/asset/<hex> and /__risu_sqlite__/get/<hex>
            // (eliminates slow base64 encoding & huge data: URIs while remaining 100% compatible with Clean Log & plugins)
            File assetCacheDir = new File(getFilesDir(), "risu_assets");
            RisuSqliteStore sqliteStore = RisuSqliteStore.getInstance(MainActivity.this);
            webView.setWebViewClient(new BridgeWebViewClient(this.bridge) {
                @Override
                public void onPageFinished(WebView view, String url) {
                    super.onPageFinished(view, url);
                    if (view != null) {
                        view.evaluateJavascript(ProcessTextHelper.INSTALL_SELECTION_TRACKER_JS, null);
                    }
                }

                @Override
                public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    Uri reqUri = request != null ? request.getUrl() : null;
                    String path = reqUri != null ? reqUri.getPath() : null;
                    String host = reqUri != null ? reqUri.getHost() : null;
                    boolean isLocalHost = "localhost".equalsIgnoreCase(host) || "127.0.0.1".equals(host);

                    if (isLocalHost && path != null && path.startsWith("/__risu_sqlite__/get/")) {
                        String hex = path.substring("/__risu_sqlite__/get/".length());
                        String decodedKey = RisuCodecAndMimeHelper.decodeHexToUtf8(hex);
                        String originHeader = getHeaderIgnoreCase(request.getRequestHeaders(), "Origin");
                        Map<String, String> headers = new HashMap<>();
                        headers.put("Cache-Control", "no-store, no-cache, must-revalidate");
                        headers.put("Pragma", "no-cache");
                        // Strictly restrict CORS on raw SQLite reads to local WebView origins (no wildcard *)
                        headers.put("Access-Control-Allow-Origin", RisuLocalStorageServer.resolveAllowedOrigin(originHeader));
                        if (decodedKey != null && !decodedKey.isEmpty()) {
                            try {
                                RisuSqliteStore.ReadResult res = sqliteStore.openRead(decodedKey);
                                if (res != null && res.stream != null) {
                                    headers.put("Content-Length", String.valueOf(res.size));
                                    return new WebResourceResponse(
                                        "application/octet-stream",
                                        null,
                                        200,
                                        "OK",
                                        headers,
                                        res.stream
                                    );
                                }
                            } catch (IOException readErr) {
                                // Return 500 on I/O or SQLite read failure so bootstrap.ts NEVER mistakes
                                // a transient error for a missing database (404) and wipes user data.
                                Log.e(TAG, "SQLite read failed for " + decodedKey, readErr);
                                return new WebResourceResponse(
                                    "text/plain",
                                    "utf-8",
                                    500,
                                    "Internal Server Error",
                                    headers,
                                    new ByteArrayInputStream(new byte[0])
                                );
                            }
                        }
                        return new WebResourceResponse(
                            "text/plain",
                            "utf-8",
                            404,
                            "Not Found",
                            headers,
                            new ByteArrayInputStream(new byte[0])
                        );
                    }

                    if (isLocalHost && path != null && path.startsWith("/api/asset/")) {
                        String hex = path.substring("/api/asset/".length());
                        String decoded = RisuCodecAndMimeHelper.decodeHexToUtf8(hex);
                        if (decoded != null && !decoded.isEmpty()) {
                            String norm = decoded.replace("\\", "/");
                            String base = RisuCodecAndMimeHelper.extractSafeBasename(norm);
                            if (base != null) {
                                File assetFile = new File(assetCacheDir, base);
                                if (assetFile.exists() && assetFile.isFile()) {
                                    try {
                                        return serveAssetFile(assetFile, request);
                                    } catch (Exception ignored) {
                                    }
                                }
                            }
                            // Fallback to SQLite store strictly scoped to assets/* keys (never expose database/*)
                            if (norm.startsWith("assets/")) {
                                try {
                                    RisuSqliteStore.ReadResult res = sqliteStore.openRead(norm);
                                    if (res != null && res.stream != null) {
                                        try {
                                            BufferedInputStream bis = new BufferedInputStream(res.stream, 16384);
                                            bis.mark(16);
                                            byte[] head = new byte[12];
                                            int read = bis.read(head);
                                            bis.reset();
                                            String mime = RisuCodecAndMimeHelper.detectMimeFromBytesAndName(head, read, norm);
                                            boolean isLargeOrMedia = res.size > (2L * 1024L * 1024L)
                                                || mime.startsWith("video/")
                                                || mime.startsWith("audio/");
                                            Map<String, String> headers = new HashMap<>();
                                            headers.put("Cache-Control", isLargeOrMedia ? "no-store" : "private, max-age=300");
                                            headers.put("Access-Control-Allow-Origin", "*");
                                            if (res.size >= 0) {
                                                headers.put("Content-Length", String.valueOf(res.size));
                                            }
                                            return new WebResourceResponse(
                                                mime,
                                                null,
                                                200,
                                                "OK",
                                                headers,
                                                bis
                                            );
                                        } catch (Exception ignored) {
                                            try { res.stream.close(); } catch (Exception ignoreClose) {}
                                        }
                                    }
                                } catch (IOException ignored) {
                                }
                            }
                        }
                    }
                    WebResourceResponse resp = super.shouldInterceptRequest(view, request);
                    if (resp != null && path != null && path.endsWith(".wasm")) {
                        // Android WebView automatically builds the Content-Type HTTP header from
                        // resp.getMimeType() (and appends charset if encoding is non-null).
                        // Putting "Content-Type" in responseHeaders too causes Chromium to emit a
                        // duplicate "application/wasm, application/wasm" header, which fails
                        // WebAssembly.compileStreaming / instantiateStreaming MIME validation.
                        resp.setMimeType("application/wasm");
                        resp.setEncoding(null);
                        Map<String, String> existing = resp.getResponseHeaders();
                        if (existing != null) {
                            Map<String, String> cleaned = new HashMap<>();
                            for (Map.Entry<String, String> entry : existing.entrySet()) {
                                if (entry.getKey() != null && !"content-type".equalsIgnoreCase(entry.getKey())) {
                                    cleaned.put(entry.getKey(), entry.getValue());
                                }
                            }
                            resp.setResponseHeaders(cleaned);
                        }
                    }
                    return resp;
                }

                @Override
                public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    boolean didCrash = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                        && detail != null
                        && detail.didCrash();
                    Log.e(TAG, "WebView render process gone (didCrash=" + didCrash + "); recovering cleanly");
                    runOnLifecycleExecutor(() -> RisuSqliteStore.getInstance(MainActivity.this).releaseMemory());
                    long now = SystemClock.elapsedRealtime();
                    if (!isFinishing() && !isDestroyed() && (now - lastRendererRecoveryAt > 4000L)) {
                        lastRendererRecoveryAt = now;
                        runOnUiThread(() -> {
                            if (isFinishing() || isDestroyed()) return;
                            Toast.makeText(
                                MainActivity.this,
                                "메모리 부족으로 화면을 안전하게 복구합니다...",
                                Toast.LENGTH_SHORT
                            ).show();
                            recreate();
                        });
                        return true;
                    }
                    // Repeated crash within cooldown: return false so the OS restarts cleanly instead of freezing blank
                    return false;
                }
            });

            // Handle direct HTTP/HTTPS downloads with Android DownloadManager (shows system progress bar)
            webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
                if (url == null || (!url.startsWith("http://") && !url.startsWith("https://"))) {
                    return;
                }
                try {
                    DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
                    String fileName = URLUtil.guessFileName(url, contentDisposition, mimeType);
                    request.setMimeType(mimeType);
                    String cookies = CookieManager.getInstance().getCookie(url);
                    if (cookies != null) {
                        request.addRequestHeader("cookie", cookies);
                    }
                    if (userAgent != null) {
                        request.addRequestHeader("User-Agent", userAgent);
                    }
                    request.setTitle(fileName);
                    request.setDescription("RisuAI 다운로드 중...");
                    request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "RisuAI/" + fileName);
                    DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                    if (dm != null) {
                        dm.enqueue(request);
                        Toast.makeText(MainActivity.this, "다운로드를 시작했습니다: " + fileName, Toast.LENGTH_SHORT).show();
                    }
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "다운로드 실패: " + e.getMessage(), Toast.LENGTH_SHORT).show();
                }
            });

            // Custom BridgeWebChromeClient: uses ACTION_GET_CONTENT + Intent.createChooser
            // instead of ACTION_OPEN_DOCUMENT so Samsung My Files, Ziper, ZArchiver, etc.
            // are always selectable in the chooser, with full multi-file support.
            webView.setWebChromeClient(new BridgeWebChromeClient(this.bridge) {
                @Override
                public boolean onShowFileChooser(
                    WebView view,
                    ValueCallback<Uri[]> filePathCallback,
                    FileChooserParams fileChooserParams
                ) {
                    if (pendingFilePathCallback != null) {
                        pendingFilePathCallback.onReceiveValue(null);
                        pendingFilePathCallback = null;
                    }
                    pendingFilePathCallback = filePathCallback;

                    boolean allowMultiple = fileChooserParams != null
                        && fileChooserParams.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;

                    Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    if (allowMultiple) {
                        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    }

                    Intent chooser = Intent.createChooser(
                        intent,
                        allowMultiple ? "파일 여러 개 선택 (탐색기 선택)" : "파일 선택 (탐색기 선택)"
                    );

                    try {
                        externalFileChooserLauncher.launch(chooser);
                        return true;
                    } catch (Exception e) {
                        pendingFilePathCallback = null;
                        filePathCallback.onReceiveValue(null);
                        Toast.makeText(
                            MainActivity.this,
                            "파일 탐색기를 열 수 없습니다: " + e.getMessage(),
                            Toast.LENGTH_SHORT
                        ).show();
                        // Contract: returning true because filePathCallback was already invoked above
                        return true;
                    }
                }
            });
        }

        // Friendly double-back to exit so accidental back swipe doesn't close RisuAI
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = bridge != null ? bridge.getWebView() : null;
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                    return;
                }
                long now = System.currentTimeMillis();
                if (now - lastBackPressTime < 2000L) {
                    finish();
                } else {
                    lastBackPressTime = now;
                    Toast.makeText(MainActivity.this, "한 번 더 누르면 앱이 종료됩니다.", Toast.LENGTH_SHORT).show();
                }
            }
        });
    }

    @SuppressWarnings("deprecation")
    @Override
    public void startActivityForResult(Intent intent, int requestCode, Bundle options) {
        if (!launchingDirectProcessText
            && intent != null
            && Intent.ACTION_PROCESS_TEXT.equals(intent.getAction())
            && this.bridge != null
            && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            CharSequence originalText = intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT);
            Intent patchedIntent = new Intent(intent);
            Bundle safeOptions = options != null ? new Bundle(options) : null;
            AtomicBoolean launched = new AtomicBoolean(false);
            Handler mainHandler = new Handler(Looper.getMainLooper());

            Runnable fallbackLaunch = () -> {
                if (launched.compareAndSet(false, true) && !isFinishing() && !isDestroyed()) {
                    launchProcessTextSuper(patchedIntent, requestCode, safeOptions);
                }
            };
            mainHandler.postDelayed(fallbackLaunch, 250L);

            try {
                webView.evaluateJavascript(ProcessTextHelper.GET_SELECTION_JS, rawValue -> {
                    mainHandler.removeCallbacks(fallbackLaunch);
                    if (!launched.compareAndSet(false, true) || isFinishing() || isDestroyed()) {
                        return;
                    }
                    String jsSelected = ProcessTextHelper.decodeJsStringResult(rawValue);
                    String fullText = ProcessTextHelper.resolveFullProcessText(originalText, jsSelected);
                    if (fullText != null) {
                        patchedIntent.putExtra(Intent.EXTRA_PROCESS_TEXT, fullText);
                    }
                    try {
                        launchProcessTextSuper(patchedIntent, requestCode, safeOptions);
                    } catch (RuntimeException e) {
                        if (fullText != null) {
                            launchProcessTextSuper(new Intent(intent), requestCode, safeOptions);
                        }
                    }
                });
                return;
            } catch (RuntimeException ignored) {
                mainHandler.removeCallbacks(fallbackLaunch);
                if (!launched.compareAndSet(false, true)) {
                    return;
                }
            }
        }
        super.startActivityForResult(intent, requestCode, options);
    }

    @SuppressWarnings("deprecation")
    private void launchProcessTextSuper(Intent intent, int requestCode, Bundle options) {
        try {
            super.startActivityForResult(intent, requestCode, options);
        } catch (ActivityNotFoundException ignored) {
            // Match AwActionModeCallback: silently ignore if no handler activity exists
        }
    }

    private void dispatchMemoryTrim(int level) {
        if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW
            || level == ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) {
            runOnLifecycleExecutor(() -> RisuSqliteStore.getInstance(MainActivity.this).releaseMemory());
            WebView webView = this.bridge != null ? this.bridge.getWebView() : null;
            if (webView != null && !isFinishing() && !isDestroyed()) {
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('risu:trim-memory',{detail:{level:" + level + "}}));",
                    null
                );
                // TRIM_MEMORY_UI_HIDDEN is 20 (> RUNNING_CRITICAL=15)! Never wipe WebView cache on simple app switch.
                boolean isCriticalMemoryPressure = level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL
                    || level >= ComponentCallbacks2.TRIM_MEMORY_MODERATE;
                if (isCriticalMemoryPressure) {
                    try {
                        webView.clearCache(false);
                    } catch (Exception ignored) {
                    }
                }
            }
        }
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        dispatchMemoryTrim(level);
    }

    @Override
    public void onLowMemory() {
        super.onLowMemory();
        dispatchMemoryTrim(ComponentCallbacks2.TRIM_MEMORY_COMPLETE);
    }

    @Override
    public void onStop() {
        super.onStop();
        // Flush SQLite WAL frames cleanly when the app goes to background
        runOnLifecycleExecutor(() -> RisuSqliteStore.getInstance(MainActivity.this).checkpointPassive());
    }

    @Override
    public void onDestroy() {
        if (activeActivityCount.decrementAndGet() <= 0) {
            activeActivityCount.set(0);
            RisuNativePlugin.stopLocalServer();
        }
        lifecycleExecutor.shutdown();
        super.onDestroy();
    }
}
