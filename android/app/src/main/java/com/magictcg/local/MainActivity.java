package com.magictcg.local;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/**
 * Offline Android app for Magic TCG Battle Arena.
 *
 * The built web client (app shell + curated card art) is bundled in assets/www and served
 * through a virtual HTTPS origin so ES modules, localStorage and the in-browser game engine
 * behave exactly like the web build. No server or network connection is required to play.
 *
 * Native polish on top of the WebView:
 *  - branded splash screen that fades out when the game is ready
 *  - immersive full-screen mode (system bars revealed by swiping)
 *  - smart Back handling (closes dialogs first, confirms before leaving a battle,
 *    press Back twice on Home to exit)
 *  - launcher shortcuts / deep links: magictcg://play, builder, collection, shop
 */
public class MainActivity extends Activity {
    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final String APP_URL = "https://" + APP_HOST + "/index.html";
    private static final long SPLASH_MIN_MS = 450;
    private static final long DOUBLE_BACK_MS = 2200;

    private static final String BACK_JS =
            "(function(){"
            + "var hub=document.querySelector('.hub-overlay');if(hub){var hb=hub.querySelector('[aria-label=\"Close Planeswalker Hub\"]');if(hb){hb.click();return 'handled';}}var ins=document.querySelector('.inspector-modal');"
            + "if(ins){var ic=ins.querySelector('button.primary')||ins.querySelector('[aria-label=\"Close\"]');if(ic){ic.click();return 'handled';}}"
            + "var modals=document.querySelectorAll('.modal-backdrop');"
            + "for(var i=modals.length-1;i>=0;i--){var m=modals[i];var r=m.getBoundingClientRect();if(r.width>0&&r.height>0){var b=m.querySelector('[aria-label=\"Close\"]');if(b){b.click();return 'handled';}}}"
            + "if(document.querySelector('.lobby, .board, .overlay-center, .end-summary, .setup, .computer-room-title'))return 'room';"
            + "return 'exit';"
            + "})()";

    private WebView webView;
    private View splash;
    private TextView splashSubtitle;
    private ProgressBar splashProgress;
    private AlertDialog leaveDialog;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private boolean pageLoaded = false;
    private boolean loadError = false;
    private boolean splashHidden = false;
    private boolean splashHideScheduled = false;
    private long createdElapsed = 0;

    private String pendingShortcut = null;
    private int shortcutAttempts = 0;
    private boolean shortcutReloadedForHome = false;

    private long lastBackPress = 0;

    public static class NativeBridge {
        @JavascriptInterface
        public boolean isNative() {
            return true;
        }

        @JavascriptInterface
        public String platform() {
            return "android";
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Manifest uses AppTheme.Splash for the cold-start window; switch to the normal theme.
        setTheme(R.style.AppTheme);
        super.onCreate(savedInstanceState);
        createdElapsed = SystemClock.elapsedRealtime();

        Window window = getWindow();
        window.setStatusBarColor(Color.rgb(11, 18, 36));
        window.setNavigationBarColor(Color.rgb(11, 18, 36));

        setContentView(R.layout.activity_main);
        webView = findViewById(R.id.webview);
        splash = findViewById(R.id.splash);
        splashSubtitle = findViewById(R.id.splash_subtitle);
        splashProgress = findViewById(R.id.splash_progress);

        splash.setOnClickListener(v -> {
            if (loadError && webView != null) {
                loadError = false;
                splashSubtitle.setText(R.string.splash_loading);
                splashProgress.setVisibility(View.VISIBLE);
                webView.loadUrl(APP_URL);
            }
        });

        webView.setBackgroundColor(Color.rgb(11, 18, 36));
        webView.setOverScrollMode(WebView.OVER_SCROLL_NEVER);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setUserAgentString(settings.getUserAgentString() + " MTGCAndroid/1.0");

        // Enables chrome://inspect debugging on test devices.
        WebView.setWebContentsDebuggingEnabled(true);
        webView.addJavascriptInterface(new NativeBridge(), "MTGCAndroid");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (APP_HOST.equals(uri.getHost())) {
                    String path = uri.getPath();
                    if (path == null || path.isEmpty() || "/".equals(path)) path = "/index.html";
                    if (path.startsWith("/")) path = path.substring(1);
                    path = Uri.decode(path);
                    try {
                        InputStream stream = getAssets().open("www/" + path);
                        String mime = guessMime(path);
                        String encoding = needsUtf8(mime) ? "utf-8" : null;
                        Map<String, String> headers = new HashMap<>();
                        headers.put("Cache-Control", "no-cache");
                        return new WebResourceResponse(mime, encoding, 200, "OK", headers, stream);
                    } catch (IOException e) {
                        byte[] body = "Not found".getBytes(StandardCharsets.UTF_8);
                        Map<String, String> headers = new HashMap<>();
                        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers, new ByteArrayInputStream(body));
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (APP_HOST.equals(uri.getHost())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {
                    // No browser available; stay in the app.
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                pageLoaded = true;
                shortcutAttempts = 0;
                if (pendingShortcut != null) dispatchPendingShortcut();
                scheduleHideSplash();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request.isForMainFrame()) {
                    loadError = true;
                    splashHidden = false;
                    splashHideScheduled = false;
                    if (splash != null) {
                        splash.setVisibility(View.VISIBLE);
                        splash.setAlpha(1f);
                        splashSubtitle.setText(R.string.splash_error);
                        splashProgress.setVisibility(View.GONE);
                    }
                }
            }
        });
        webView.setWebChromeClient(new WebChromeClient());

        // Handle a cold-start shortcut / deep link.
        String shortcut = parseShortcut(getIntent());
        if (shortcut != null) {
            pendingShortcut = shortcut;
            shortcutAttempts = 0;
            shortcutReloadedForHome = false;
        }

        webView.loadUrl(APP_URL);
        enterImmersiveMode();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String shortcut = parseShortcut(intent);
        if (shortcut != null) {
            pendingShortcut = shortcut;
            shortcutAttempts = 0;
            shortcutReloadedForHome = false;
            if (pageLoaded) dispatchPendingShortcut();
        }
    }

    private static String parseShortcut(Intent intent) {
        if (intent == null || intent.getData() == null) return null;
        Uri uri = intent.getData();
        if (!"magictcg".equals(uri.getScheme())) return null;
        String host = uri.getHost();
        if ("play".equals(host) || "builder".equals(host) || "collection".equals(host) || "shop".equals(host)) {
            return host;
        }
        return null;
    }

    private static String jsString(String value) {
        return "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'";
    }

    private static String shortcutJs(String shortcut) {
        return "(function(){"
                + "var sc=" + jsString(shortcut) + ";"
                + "var home=document.querySelector('.home');"
                + "if(!home){if(document.querySelector('.trainer-card-home'))return 'wait';return 'not-home';}"
                + "if(sc==='play'){"
                + "var inp=document.querySelector('input[autocomplete=\"nickname\"]');"
                + "if(inp&&!inp.value.trim()){try{var setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;setter.call(inp,'Planeswalker');inp.dispatchEvent(new Event('input',{bubbles:true}));}catch(e){inp.value='Planeswalker';inp.dispatchEvent(new Event('input',{bubbles:true}));}}"
                + "var btn=document.querySelector('button.offline-play');"
                + "if(btn&&!btn.disabled){btn.click();return 'ok';}"
                + "return 'wait';"
                + "}"
                + "var labels={builder:'Deck Builder',collection:'Collection',shop:'Shop & Packs'};"
                + "var label=labels[sc];"
                + "if(!label)return 'noop';"
                + "var buttons=document.querySelectorAll('.tc-actions button');"
                + "for(var i=0;i<buttons.length;i++){if((buttons[i].textContent||'').indexOf(label)>=0){buttons[i].click();return 'ok';}}"
                + "return 'wait';"
                + "})()";
    }

    private void dispatchPendingShortcut() {
        if (pendingShortcut == null || !pageLoaded || loadError || webView == null) return;
        if (shortcutAttempts++ > 30) {
            pendingShortcut = null;
            return;
        }
        final String shortcut = pendingShortcut;
        webView.evaluateJavascript(shortcutJs(shortcut), value -> {
            if (webView == null || pendingShortcut == null || !shortcut.equals(pendingShortcut)) return;
            String result = decodeJsString(value);
            if ("ok".equals(result) || "noop".equals(result)) {
                pendingShortcut = null;
                return;
            }
            if ("not-home".equals(result) && !shortcutReloadedForHome) {
                // A shortcut chosen while a battle/lobby is open starts from the Home screen.
                shortcutReloadedForHome = true;
                pageLoaded = false;
                webView.loadUrl(APP_URL);
                return;
            }
            mainHandler.postDelayed(this::dispatchPendingShortcut, 120);
        });
    }

    // ---------------------------------------------------------------------
    // Splash screen
    // ---------------------------------------------------------------------

    private void scheduleHideSplash() {
        if (splash == null || splashHidden || splashHideScheduled || loadError) return;
        splashHideScheduled = true;
        long delay = Math.max(0, SPLASH_MIN_MS - (SystemClock.elapsedRealtime() - createdElapsed));
        mainHandler.postDelayed(() -> {
            splashHideScheduled = false;
            if (splash == null || splashHidden || loadError || !pageLoaded) return;
            splash.animate()
                    .alpha(0f)
                    .setDuration(280)
                    .withEndAction(() -> {
                        if (splash != null) {
                            splash.setVisibility(View.GONE);
                            splashHidden = true;
                        }
                    })
                    .start();
        }, delay);
    }

    // ---------------------------------------------------------------------
    // Immersive full-screen mode
    // ---------------------------------------------------------------------

    @SuppressWarnings("deprecation")
    private void enterImmersiveMode() {
        Window window = getWindow();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            window.getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) enterImmersiveMode();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
        enterImmersiveMode();
    }

    @Override
    protected void onPause() {
        if (webView != null) webView.onPause();
        super.onPause();
    }

    // ---------------------------------------------------------------------
    // Back button: close dialogs, confirm leaving a battle, double-back to exit
    // ---------------------------------------------------------------------

    @Override
    public void onBackPressed() {
        if (leaveDialog != null && leaveDialog.isShowing()) {
            leaveDialog.dismiss();
            return;
        }
        if (webView == null || !pageLoaded || loadError) {
            handleExitBack();
            return;
        }
        webView.evaluateJavascript(BACK_JS, value -> {
            String result = decodeJsString(value);
            if ("handled".equals(result)) return;
            if ("room".equals(result)) {
                showLeaveDialog();
                return;
            }
            handleExitBack();
        });
    }

    private void showLeaveDialog() {
        if (leaveDialog != null && leaveDialog.isShowing()) return;
        leaveDialog = new AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                .setTitle("Leave current game?")
                .setMessage("Your current battle will be lost. Your Planeswalker Card, collection and saved decks are kept.")
                .setNegativeButton("Stay", (dialog, which) -> {
                    dialog.dismiss();
                    enterImmersiveMode();
                })
                .setPositiveButton("Leave", (dialog, which) -> {
                    dialog.dismiss();
                    pendingShortcut = null;
                    pageLoaded = false;
                    if (webView != null) webView.loadUrl(APP_URL);
                })
                .setOnCancelListener(dialog -> enterImmersiveMode())
                .show();
    }

    private void handleExitBack() {
        long now = SystemClock.elapsedRealtime();
        if (now - lastBackPress < DOUBLE_BACK_MS) {
            finish();
            return;
        }
        lastBackPress = now;
        Toast.makeText(this, "Press back again to exit", Toast.LENGTH_SHORT).show();
    }

    private static String decodeJsString(String json) {
        if (json == null) return "";
        try {
            return new JSONArray("[" + json + "]").getString(0);
        } catch (Exception e) {
            return json.replace("\"", "");
        }
    }

    // ---------------------------------------------------------------------
    // Asset serving helpers
    // ---------------------------------------------------------------------

    private static boolean needsUtf8(String mime) {
        return mime.startsWith("text/")
                || "application/javascript".equals(mime)
                || "application/json".equals(mime)
                || "application/manifest+json".equals(mime)
                || "image/svg+xml".equals(mime);
    }

    private static String guessMime(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json") || p.endsWith(".map")) return "application/json";
        if (p.endsWith(".webmanifest")) return "application/manifest+json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".ico")) return "image/x-icon";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".woff")) return "font/woff";
        if (p.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }

    @Override
    protected void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        if (leaveDialog != null && leaveDialog.isShowing()) leaveDialog.dismiss();
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
