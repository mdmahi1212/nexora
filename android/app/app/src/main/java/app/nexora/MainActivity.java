package app.nexora;

import android.app.Activity;
import android.content.Context;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.Manifest;
import android.content.pm.PackageManager;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;

import com.chaquo.python.PyObject;
import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

/** Zero-setup NEXORA: the phone runs its own node (UDP discovery + TCP links) and shows the app in a WebView. */
public class MainActivity extends Activity {
    private static WifiManager.MulticastLock multicastLock;
    private WebView web;
    private final Handler ui = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        TextView splash = new TextView(this);
        splash.setText("Starting NEXORA…");
        splash.setTextSize(20);
        splash.setPadding(48, 200, 48, 48);
        setContentView(splash);

        // Android drops incoming UDP broadcasts unless a multicast lock is held.
        if (multicastLock == null) {
            WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            multicastLock = wifi.createMulticastLock("nexora-discovery");
            multicastLock.setReferenceCounted(false);
            multicastLock.acquire();
        }

        new Thread(() -> {
            try {
                File webDir = new File(getFilesDir(), "web");
                copyAssets("web", webDir);
                if (!Python.isStarted()) Python.start(new AndroidPlatform(this));
                PyObject node = Python.getInstance().getModule("android_main");
                node.callAttr("start", getFilesDir().getAbsolutePath(), webDir.getAbsolutePath(), Build.MODEL);
                for (int i = 0; i < 300 && !node.callAttr("ready").toBoolean(); i++) Thread.sleep(100);
                ui.post(this::showApp);
            } catch (Exception e) {
                ui.post(() -> splash.setText("NEXORA failed to start:\n" + e));
            }
        }).start();
    }

    private void showApp() {
        if (web != null) return;
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        web.setWebViewClient(new WebViewClient());
        s.setGeolocationEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setWebChromeClient(new WebChromeClient() {
            // calls / walkie-talkie / video: ask Android for mic+camera, then grant the page
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                pending = request;
                requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA}, 1);
            }
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION}, 2);
                callback.invoke(origin, true, false);
            }
        });
        web.loadUrl("http://127.0.0.1:8765/");
        setContentView(web);
    }

    private PermissionRequest pending;

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code == 1 && pending != null) {
            boolean ok = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
            if (ok) pending.grant(pending.getResources()); else pending.deny();
            pending = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else moveTaskToBack(true); // keep the node running for nearby delivery
    }

    /** Copies the bundled web app out of the APK so the node can serve it. */
    private void copyAssets(String path, File dest) throws Exception {
        String[] list = getAssets().list(path);
        if (list == null || list.length == 0) {
            dest.getParentFile().mkdirs();
            try (InputStream in = getAssets().open(path); OutputStream out = new FileOutputStream(dest)) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            }
            return;
        }
        dest.mkdirs();
        for (String name : list) copyAssets(path + "/" + name, new File(dest, name));
    }
}
