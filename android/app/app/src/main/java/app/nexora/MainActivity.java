package app.nexora;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;

/** NEXORA: the background service runs the node; this activity shows the app (WebView) and bridges notifications. */
public class MainActivity extends Activity {
    static volatile boolean foreground = false;
    private WebView web;
    private PermissionRequest pending;
    private final Handler ui = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true); // incoming calls show over the lock screen
            setTurnScreenOn(true);
        }
        TextView splash = new TextView(this);
        splash.setText("Starting Nexora…");
        splash.setTextSize(20);
        splash.setPadding(48, 200, 48, 48);
        splash.setBackgroundColor(0xFF07061A); // Nexora navy (matches the dark theme and the icon)
        splash.setTextColor(0xFFE9E4FF);
        getWindow().setStatusBarColor(0xFF07061A);
        getWindow().setNavigationBarColor(0xFF07061A);
        setContentView(splash);
        askPermissions();
        Intent svc = new Intent(this, NexoraService.class);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(svc); else startService(svc);
        new Thread(() -> {
            for (int i = 0; i < 400 && !NexoraService.nodeReady && NexoraService.nodeError == null; i++) {
                try { Thread.sleep(100); } catch (InterruptedException ignored) { }
            }
            ui.post(() -> {
                if (NexoraService.nodeError != null) splash.setText("Nexora failed to start:\n" + NexoraService.nodeError);
                else showApp();
            });
        }).start();
    }

    /** First run: ask for everything NEXORA uses (each is optional; the app still works without them). */
    private void askPermissions() {
        if (Build.VERSION.SDK_INT < 23) return;
        List<String> want = new ArrayList<>();
        String[] all = Build.VERSION.SDK_INT >= 33
                ? new String[]{Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA, Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.POST_NOTIFICATIONS}
                : new String[]{Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA, Manifest.permission.ACCESS_FINE_LOCATION};
        for (String p : all) if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) want.add(p);
        if (!want.isEmpty()) requestPermissions(want.toArray(new String[0]), 3);
    }

    private void showApp() {
        if (web != null) return;
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setGeolocationEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient());
        web.addJavascriptInterface(new Bridge(), "NexoraAndroid");
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                // ask only for what this request needs: a voice call must not require the camera
                List<String> missing = new ArrayList<>();
                for (String r : request.getResources()) {
                    String p = PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r) ? Manifest.permission.RECORD_AUDIO
                            : PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r) ? Manifest.permission.CAMERA : null;
                    if (p != null && checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED && !missing.contains(p)) missing.add(p);
                }
                if (missing.isEmpty()) { request.grant(request.getResources()); return; }
                if (pending != null) pending.deny();
                pending = request;
                requestPermissions(missing.toArray(new String[0]), 1);
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED)
                    requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION}, 2);
                callback.invoke(origin, true, false);
            }
        });
        web.loadUrl("http://127.0.0.1:8765/");
        setContentView(web);
    }

    /** window.NexoraAndroid — the web app calls this to raise system notifications. */
    class Bridge {
        @JavascriptInterface
        public void notify(String kind, String title, String body, String tag) {
            // in the foreground the app shows its own UI; calls still ring as a notification when the screen is off
            if (foreground && !"call".equals(kind)) return;
            NexoraService.show(MainActivity.this, kind, title, body, tag);
        }

        @JavascriptInterface
        public void cancel(String tag) {
            NexoraService.cancel(MainActivity.this, tag);
        }

        @JavascriptInterface
        public boolean isForeground() {
            return foreground;
        }

        @JavascriptInterface
        public void requestAll() {
            ui.post(MainActivity.this::askPermissions);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        foreground = true;
    }

    @Override
    protected void onPause() {
        super.onPause();
        foreground = false;
        if (web != null) web.resumeTimers(); // keep the web app's sockets/timers alive in the background
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code == 1 && pending != null) {
            // grant exactly the resources whose Android permission is now held
            List<String> ok = new ArrayList<>();
            for (String r : pending.getResources()) {
                String p = PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r) ? Manifest.permission.RECORD_AUDIO
                        : PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r) ? Manifest.permission.CAMERA : null;
                if (p == null || checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED) ok.add(r);
            }
            if (ok.isEmpty()) pending.deny(); else pending.grant(ok.toArray(new String[0]));
            pending = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else moveTaskToBack(true); // NEXORA keeps running in the background service
    }
}
