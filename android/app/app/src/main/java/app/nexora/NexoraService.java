package app.nexora;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import com.chaquo.python.PyObject;
import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Keeps NEXORA alive in the background: the Python node (UDP discovery, TCP links, live channel) keeps running,
 * so nearby messages and calls still arrive and show as notifications when the app is closed.
 */
public class NexoraService extends Service {
    static final String CH_SERVICE = "nexora_service", CH_MSG = "nexora_messages", CH_CALL = "nexora_calls";
    static volatile boolean nodeReady = false;
    static volatile String nodeError = null;
    private static WifiManager.MulticastLock multicastLock;
    private PowerManager.WakeLock wake;

    static void channels(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CH_SERVICE, "Nexora running", NotificationManager.IMPORTANCE_MIN));
        NotificationChannel msg = new NotificationChannel(CH_MSG, "Messages", NotificationManager.IMPORTANCE_HIGH);
        msg.enableVibration(true);
        nm.createNotificationChannel(msg);
        NotificationChannel call = new NotificationChannel(CH_CALL, "Calls", NotificationManager.IMPORTANCE_HIGH);
        call.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build());
        call.enableVibration(true);
        nm.createNotificationChannel(call);
    }

    static Notification.Builder builder(Context c, String ch) {
        return Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(c, ch) : new Notification.Builder(c);
    }

    static PendingIntent openApp(Context c, int req) {
        Intent i = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, req, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** Message / call / other notification. Calls use a full-screen intent so they ring over the lock screen. */
    static void show(Context c, String kind, String title, String body, String tag) {
        channels(c);
        boolean call = "call".equals(kind);
        Notification.Builder b = builder(c, call ? CH_CALL : CH_MSG)
                .setSmallIcon(android.R.drawable.sym_action_chat)
                .setContentTitle(title)
                .setContentText(body)
                .setAutoCancel(true)
                .setContentIntent(openApp(c, tag.hashCode()));
        if (Build.VERSION.SDK_INT < 26) b.setPriority(Notification.PRIORITY_HIGH);
        if (call) {
            b.setCategory(Notification.CATEGORY_CALL).setOngoing(true).setFullScreenIntent(openApp(c, 7), true);
        } else {
            b.setCategory(Notification.CATEGORY_MESSAGE).setStyle(new Notification.BigTextStyle().bigText(body));
        }
        c.getSystemService(NotificationManager.class).notify(tag, 1, b.build());
    }

    static void cancel(Context c, String tag) {
        c.getSystemService(NotificationManager.class).cancel(tag, 1);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        channels(this);
        Notification n = builder(this, CH_SERVICE)
                .setSmallIcon(android.R.drawable.sym_action_chat)
                .setContentTitle("Nexora is on")
                // honest: alerts are raised by the app screen, which closes if NEXORA is swiped away from recent apps
                .setContentText("Nearby devices can reach you. Keep Nexora in recent apps for message and call alerts")
                .setStyle(new Notification.BigTextStyle().bigText("Nearby devices can reach you. Keep Nexora in recent apps (don't swipe it away) to get message and call alerts."))
                .setOngoing(true)
                .setContentIntent(openApp(this, 1))
                .build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(42, n, android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        else startForeground(42, n);
        if (multicastLock == null) {
            WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            multicastLock = wifi.createMulticastLock("nexora-discovery");
            multicastLock.setReferenceCounted(false);
            multicastLock.acquire();
        }
        if (wake == null) {
            wake = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "nexora:node");
            wake.acquire();
        }
        if (!nodeReady && nodeError == null) new Thread(this::startNode, "nexora-start").start();
        return START_STICKY;
    }

    private void startNode() {
        try {
            File webDir = new File(getFilesDir(), "web");
            copyAssets("web", webDir);
            if (!Python.isStarted()) Python.start(new AndroidPlatform(this));
            PyObject node = Python.getInstance().getModule("android_main");
            node.callAttr("start", getFilesDir().getAbsolutePath(), webDir.getAbsolutePath(), Build.MODEL);
            for (int i = 0; i < 300 && !node.callAttr("ready").toBoolean(); i++) Thread.sleep(100);
            nodeReady = true;
        } catch (Exception e) {
            nodeError = e.toString();
        }
    }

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

    @Override
    public void onDestroy() {
        if (wake != null && wake.isHeld()) wake.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
