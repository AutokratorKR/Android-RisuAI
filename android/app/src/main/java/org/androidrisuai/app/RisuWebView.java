package org.androidrisuai.app;

import android.app.Activity;
import android.content.Context;
import android.content.ContextWrapper;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Rect;
import android.os.Build;
import android.os.SystemClock;
import android.util.AttributeSet;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;

import com.getcapacitor.CapacitorWebView;

import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Custom CapacitorWebView that intercepts WebView's text selection ActionMode before
 * Chromium's AwActionModeCallback.processText() truncates selected text at 1,000 chars
 * (ActionModeCallbackHelper.MAX_SEARCH_QUERY_LENGTH).
 *
 * Why ActionMode interception is required:
 * Android WebView launches ACTION_PROCESS_TEXT via View.startActivityForResult(), which calls
 * the hidden 4-arg Activity.startActivityForResult(String who, Intent, int, Bundle) and bypasses
 * public Activity.startActivity / startActivityForResult overrides. Wrapping ActionMode.Callback2
 * in startActionMode() uses only public Android APIs and intercepts the menu click before
 * Chromium truncates the selection.
 */
public class RisuWebView extends CapacitorWebView {

    public interface ProcessTextLauncher {
        void launchProcessText(Intent intent, boolean readOnly, Runnable fallbackToWebView);
    }

    private static final long PROCESS_TEXT_CACHE_TTL_MS = 60_000L;

    private ProcessTextLauncher processTextLauncher;
    private List<ResolveInfo> cachedResolveInfos;
    private Map<String, ResolveInfo> cachedLabelMap;
    private long cachedResolveInfosAtMs = 0L;

    public RisuWebView(Context context) {
        super(context, null);
    }

    public RisuWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    public void setProcessTextLauncher(ProcessTextLauncher launcher) {
        this.processTextLauncher = launcher;
    }

    private boolean isHostActivityDead() {
        Context ctx = getContext();
        while (ctx instanceof ContextWrapper) {
            if (ctx instanceof Activity) {
                Activity act = (Activity) ctx;
                return act.isFinishing() || act.isDestroyed();
            }
            ctx = ((ContextWrapper) ctx).getBaseContext();
        }
        return false;
    }

    private void ensureProcessTextAppsLoaded() {
        long now = SystemClock.elapsedRealtime();
        if (cachedResolveInfos != null && (now - cachedResolveInfosAtMs) < PROCESS_TEXT_CACHE_TTL_MS) {
            return;
        }
        PackageManager pm = getContext() != null ? getContext().getPackageManager() : null;
        if (pm == null) {
            cachedResolveInfos = Collections.emptyList();
            cachedLabelMap = Collections.emptyMap();
            cachedResolveInfosAtMs = now;
            return;
        }
        Intent queryIntent = new Intent(Intent.ACTION_PROCESS_TEXT).setType("text/plain");
        List<ResolveInfo> infos = pm.queryIntentActivities(queryIntent, 0);
        if (infos == null || infos.isEmpty()) {
            cachedResolveInfos = Collections.emptyList();
            cachedLabelMap = Collections.emptyMap();
            cachedResolveInfosAtMs = now;
            return;
        }
        cachedResolveInfos = infos;
        Map<String, ResolveInfo> map = new HashMap<>();
        for (ResolveInfo info : infos) {
            if (info == null || info.activityInfo == null) continue;
            CharSequence label = info.loadLabel(pm);
            if (label != null) {
                String key = label.toString().trim();
                if (!key.isEmpty() && !map.containsKey(key)) {
                    map.put(key, info);
                }
            }
        }
        cachedLabelMap = map;
        cachedResolveInfosAtMs = now;
    }

    @Override
    public ActionMode startActionMode(ActionMode.Callback callback) {
        return super.startActionMode(wrapActionModeCallback(callback));
    }

    @Override
    public ActionMode startActionMode(ActionMode.Callback callback, int type) {
        return super.startActionMode(wrapActionModeCallback(callback), type);
    }

    @Override
    public ActionMode startActionModeForChild(View originalView, ActionMode.Callback callback) {
        return super.startActionModeForChild(originalView, wrapActionModeCallback(callback));
    }

    @Override
    public ActionMode startActionModeForChild(View originalView, ActionMode.Callback callback, int type) {
        return super.startActionModeForChild(originalView, wrapActionModeCallback(callback), type);
    }

    private ActionMode.Callback wrapActionModeCallback(ActionMode.Callback original) {
        if (original == null || original instanceof ProcessTextActionModeCallback) {
            return original;
        }
        return new ProcessTextActionModeCallback(original);
    }

    private static boolean isStandardBuiltInMenuId(int itemId) {
        if (itemId == android.R.id.cut
            || itemId == android.R.id.copy
            || itemId == android.R.id.paste
            || itemId == android.R.id.selectAll
            || itemId == android.R.id.shareText
            || itemId == android.R.id.undo
            || itemId == android.R.id.redo) {
            return true;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && itemId == android.R.id.pasteAsPlainText) {
            return true;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && itemId == android.R.id.autofill) {
            return true;
        }
        return false;
    }

    private final class ProcessTextActionModeCallback extends ActionMode.Callback2 {
        private final ActionMode.Callback delegate;
        private boolean modeDestroyed = false;

        ProcessTextActionModeCallback(ActionMode.Callback delegate) {
            this.delegate = delegate;
        }

        @Override
        public boolean onCreateActionMode(ActionMode mode, Menu menu) {
            modeDestroyed = false;
            boolean created = delegate.onCreateActionMode(mode, menu);
            if (created) {
                hookProcessTextMenuItems(mode, menu);
            }
            return created;
        }

        @Override
        public boolean onPrepareActionMode(ActionMode mode, Menu menu) {
            boolean prepared = delegate.onPrepareActionMode(mode, menu);
            hookProcessTextMenuItems(mode, menu);
            return prepared;
        }

        @Override
        public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
            Intent targetIntent = resolveProcessTextIntent(item);
            if (targetIntent != null) {
                handleProcessTextClick(mode, item, targetIntent);
                return true;
            }
            return delegate.onActionItemClicked(mode, item);
        }

        @Override
        public void onDestroyActionMode(ActionMode mode) {
            modeDestroyed = true;
            delegate.onDestroyActionMode(mode);
        }

        @Override
        public void onGetContentRect(ActionMode mode, View view, Rect outRect) {
            if (delegate instanceof ActionMode.Callback2) {
                ((ActionMode.Callback2) delegate).onGetContentRect(mode, view, outRect);
            } else {
                super.onGetContentRect(mode, view, outRect);
            }
        }

        private void hookProcessTextMenuItems(ActionMode mode, Menu menu) {
            if (menu == null) {
                return;
            }
            int size = menu.size();
            for (int i = 0; i < size; i++) {
                MenuItem item = menu.getItem(i);
                Intent targetIntent = resolveProcessTextIntent(item);
                if (targetIntent != null) {
                    final Intent capturedIntent = targetIntent;
                    item.setOnMenuItemClickListener(clickedItem -> {
                        handleProcessTextClick(mode, clickedItem, capturedIntent);
                        return true;
                    });
                }
            }
        }

        private Intent resolveProcessTextIntent(MenuItem item) {
            if (item == null) {
                return null;
            }
            Intent itemIntent = item.getIntent();
            if (itemIntent != null && Intent.ACTION_PROCESS_TEXT.equals(itemIntent.getAction())) {
                return new Intent(itemIntent);
            }
            int itemId = item.getItemId();
            if (isStandardBuiltInMenuId(itemId)) {
                return null;
            }
            CharSequence titleCs = item.getTitle();
            if (titleCs == null) {
                return null;
            }
            String title = titleCs.toString().trim();
            if (title.isEmpty()) {
                return null;
            }

            ensureProcessTextAppsLoaded();
            ResolveInfo match = cachedLabelMap != null ? cachedLabelMap.get(title) : null;

            // Also match Android TextClassifier smart-assist "Translate" / "번역" chip
            if (match == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && itemId == android.R.id.textAssist) {
                String lower = title.toLowerCase(Locale.ROOT);
                if (lower.contains("번역") || lower.contains("translate")) {
                    for (ResolveInfo info : cachedResolveInfos) {
                        if (info != null && info.activityInfo != null
                            && "com.google.android.apps.translate".equals(info.activityInfo.packageName)) {
                            match = info;
                            break;
                        }
                    }
                }
            }

            if (match == null || match.activityInfo == null) {
                return null;
            }
            Intent built = new Intent(Intent.ACTION_PROCESS_TEXT);
            built.setType("text/plain");
            built.setClassName(match.activityInfo.packageName, match.activityInfo.name);
            return built;
        }

        private void handleProcessTextClick(ActionMode mode, MenuItem item, Intent baseIntent) {
            Runnable fallback = () -> {
                if (!modeDestroyed && !isHostActivityDead()) {
                    delegate.onActionItemClicked(mode, item);
                }
            };
            ProcessTextLauncher launcher = processTextLauncher;
            if (launcher == null || modeDestroyed || isHostActivityDead()) {
                fallback.run();
                return;
            }
            try {
                RisuWebView.this.evaluateJavascript(ProcessTextHelper.GET_SELECTION_PAYLOAD_JS, rawValue -> {
                    if (modeDestroyed || isHostActivityDead()) {
                        return;
                    }
                    String decoded = ProcessTextHelper.decodeJsStringResult(rawValue);
                    ProcessTextHelper.SelectionPayload payload = ProcessTextHelper.parseSelectionPayload(decoded);
                    String fullText = payload != null ? ProcessTextHelper.prepareDirectProcessText(payload.text) : null;
                    if (fullText == null || fullText.isEmpty()) {
                        fallback.run();
                        return;
                    }
                    Intent launchIntent = new Intent(baseIntent);
                    launchIntent.putExtra(Intent.EXTRA_PROCESS_TEXT, fullText);
                    boolean readOnly;
                    if (launchIntent.hasExtra(Intent.EXTRA_PROCESS_TEXT_READONLY)) {
                        readOnly = launchIntent.getBooleanExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true);
                    } else {
                        readOnly = !payload.editable;
                        launchIntent.putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, readOnly);
                    }
                    launcher.launchProcessText(launchIntent, readOnly, fallback);
                });
            } catch (RuntimeException e) {
                fallback.run();
            }
        }
    }
}
