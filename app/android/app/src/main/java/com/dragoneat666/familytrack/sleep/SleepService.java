package com.dragoneat666.familytrack.sleep;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.Process;
import android.text.format.DateFormat;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

import com.dragoneat666.familytrack.R;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.MappedByteBuffer;
import java.nio.channels.FileChannel;
import java.util.ArrayList;
import java.util.Date;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Sleep sounds (app/src/sleep): plays the sounds a kid picked, mixed and
 * looping, until the timer ends (or all night), with the screen off. It's a
 * media-playback foreground service with a notification ("Stop" on it), the
 * kind Android lets keep running while the tablet is locked, and it holds a
 * partial wake lock so the CPU keeps feeding the speaker. The sound files
 * are downloaded once and kept (filesDir/sleep/<id>-<version>.wav), so it
 * works with no connection after that.
 *
 * Asked with intents from SleepPlugin: ACTION_PLAY (the whole mix: sounds,
 * volumes, timer; sounds already playing carry on where they are) and
 * ACTION_STOP (also the notification's button).
 */
public class SleepService extends Service {
    private static final String TAG = "FamilySleep";
    static final String ACTION_PLAY = "com.dragoneat666.familytrack.sleep.PLAY";
    static final String ACTION_STOP = "com.dragoneat666.familytrack.sleep.STOP";
    static final String EXTRA_JSON = "json";
    private static final String CHANNEL = "sleep-sounds";
    private static final int NOTIFICATION_ID = 7301;
    private static final int CHUNK = SleepMix.RATE / 20; // 50 ms
    private static final long WAKE_MS = 16L * 60 * 60 * 1000;

    /** Told whenever what's playing changes (SleepPlugin passes it to the app). */
    interface Listener { void changed(JSONObject state); }
    static volatile Listener listener;
    static volatile SleepService running;

    /** One sound asked for. */
    static final class Want {
        String key, url, label;
        long bytes;
        float volume;
    }

    // What's asked for; the mixer thread reads it.
    private volatile List<Want> wanted = new ArrayList<>();
    private volatile Map<String, String> headers = new LinkedHashMap<>();
    private volatile long stopAt;
    private volatile long startedAt;

    private final Map<String, SleepMix.Track> ready = new ConcurrentHashMap<>();
    private final Map<String, String> failed = new ConcurrentHashMap<>();
    private final Map<String, Boolean> loading = new ConcurrentHashMap<>();
    private ExecutorService loader;
    private Thread mixer;
    private volatile boolean quit;
    private PowerManager.WakeLock wake;

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        if (ACTION_STOP.equals(action) || intent == null) {
            // (null: Android started it again after stopping it; with nothing asked for, stop.)
            if (intent == null) toForeground();
            shutDown();
            return START_NOT_STICKY;
        }
        if (ACTION_PLAY.equals(action)) {
            try {
                take(new JSONObject(intent.getStringExtra(EXTRA_JSON)));
            } catch (Exception e) {
                Log.w(TAG, "bad play request", e);
            }
            toForeground();
            if (wanted.isEmpty()) {
                shutDown();
                return START_NOT_STICKY;
            }
            begin();
        }
        return START_NOT_STICKY;
    }

    private void take(JSONObject o) throws Exception {
        JSONArray list = o.getJSONArray("sounds");
        List<Want> w = new ArrayList<>();
        for (int i = 0; i < list.length(); i++) {
            JSONObject s = list.getJSONObject(i);
            Want x = new Want();
            x.key = s.getString("key");
            if (!x.key.matches("[\\w-]{1,60}")) continue;
            x.url = s.getString("url");
            x.label = s.optString("label", "");
            x.bytes = s.optLong("bytes", 0);
            x.volume = (float) Math.max(0, Math.min(1, s.optDouble("volume", 0.7)));
            w.add(x);
        }
        Map<String, String> h = new LinkedHashMap<>();
        JSONObject hs = o.optJSONObject("headers");
        if (hs != null) for (Iterator<String> it = hs.keys(); it.hasNext(); ) {
            String k = it.next();
            h.put(k, hs.getString(k));
        }
        headers = h;
        stopAt = o.optLong("stopAt", 0);
        wanted = w;
        for (Want x : w) failed.remove(x.key);
    }

    private void begin() {
        running = this;
        if (wake == null) {
            wake = ((PowerManager) getSystemService(Context.POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "FamilyTrack:sleep");
            wake.setReferenceCounted(false);
        }
        wake.acquire(WAKE_MS);
        if (loader == null) loader = Executors.newSingleThreadExecutor();
        for (Want w : wanted) {
            if (ready.containsKey(w.key) || loading.containsKey(w.key)) continue;
            loading.put(w.key, true);
            final Want job = w;
            final Map<String, String> h = headers;
            loader.execute(() -> load(job, h));
        }
        if (mixer == null) {
            quit = false;
            startedAt = System.currentTimeMillis();
            mixer = new Thread(this::run, "sleep-mixer");
            mixer.start();
        }
        report();
    }

    // ---------- files ----------

    private void load(Want w, Map<String, String> h) {
        try {
            File dir = new File(getFilesDir(), "sleep");
            dir.mkdirs();
            File file = new File(dir, w.key + ".wav");
            if (!file.exists() || (w.bytes > 0 && file.length() != w.bytes)) download(w, h, file);
            // Older versions of the same sound go.
            String id = w.key.contains("-") ? w.key.substring(0, w.key.indexOf('-') + 1) : null;
            File[] old = dir.listFiles();
            if (id != null && old != null) for (File f : old) {
                if (f.getName().startsWith(id) && !f.getName().equals(file.getName())) f.delete();
            }
            ready.put(w.key, open(w.key, file));
        } catch (Exception e) {
            Log.w(TAG, "couldn't get " + w.key, e);
            failed.put(w.key, e.getMessage() == null ? "Couldn't get the sound" : e.getMessage());
        } finally {
            loading.remove(w.key);
            report();
        }
    }

    private static void download(Want w, Map<String, String> h, File file) throws Exception {
        File part = new File(file.getPath() + ".part");
        HttpURLConnection c = (HttpURLConnection) new URL(w.url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        for (Map.Entry<String, String> e : h.entrySet()) c.setRequestProperty(e.getKey(), e.getValue());
        try {
            if (c.getResponseCode() != 200) throw new Exception("The server said " + c.getResponseCode());
            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(part)) {
                byte[] buf = new byte[64 * 1024];
                for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            }
        } finally {
            c.disconnect();
        }
        if (w.bytes > 0 && part.length() != w.bytes) {
            part.delete();
            throw new Exception("The sound didn't all arrive");
        }
        if (!part.renameTo(file)) throw new Exception("Couldn't keep the sound");
    }

    private static SleepMix.Track open(String key, File file) throws Exception {
        try (RandomAccessFile raf = new RandomAccessFile(file, "r"); FileChannel ch = raf.getChannel()) {
            ByteBuffer head = ByteBuffer.allocate((int) Math.min(4096, ch.size()));
            ch.read(head, 0);
            head.flip();
            long[] data = SleepMix.dataOf(head, ch.size());
            if (data == null) {
                file.delete();
                throw new Exception("Not a sound the app can play");
            }
            // Mapped, not read in: the file stays on disk, the heap stays small.
            MappedByteBuffer m = ch.map(FileChannel.MapMode.READ_ONLY, data[0], data[1]);
            return new SleepMix.Track(key, m.order(ByteOrder.LITTLE_ENDIAN).asShortBuffer());
        }
    }

    // ---------- playing ----------

    private void run() {
        Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO);
        int min = AudioTrack.getMinBufferSize(SleepMix.RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
        AudioTrack track = new AudioTrack.Builder()
            .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
            .setAudioFormat(new AudioFormat.Builder().setSampleRate(SleepMix.RATE).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setBufferSizeInBytes(Math.max(min, SleepMix.RATE)) // half a second
            .setTransferMode(AudioTrack.MODE_STREAM)
            .build();
        short[] out = new short[CHUNK];
        float[] scratch = new float[CHUNK];
        List<SleepMix.Track> playing = new ArrayList<>();
        try {
            track.play();
            long chunkMs = CHUNK * 1000L / SleepMix.RATE;
            while (!quit) {
                long now = System.currentTimeMillis();
                long end = stopAt;
                if (end > 0 && now >= end) break;
                // Line up what's playing with what's asked for: new ones come in
                // at their volume (from silence), dropped ones fade out.
                List<Want> w = wanted;
                for (Want x : w) {
                    SleepMix.Track r = ready.get(x.key);
                    if (r != null && !playing.contains(r)) playing.add(r);
                }
                for (Iterator<SleepMix.Track> it = playing.iterator(); it.hasNext(); ) {
                    SleepMix.Track p = it.next();
                    Want x = find(w, p.key);
                    p.target = x == null ? 0f : x.volume;
                    if (x == null && p.gain <= 0f) {
                        it.remove();
                        ready.remove(p.key);
                    }
                }
                float g0 = SleepMix.master(now, startedAt, end);
                float g1 = SleepMix.master(now + chunkMs, startedAt, end);
                SleepMix.mix(playing, out, CHUNK, g0, g1, scratch);
                if (track.write(out, 0, CHUNK) < 0) break;
            }
        } catch (Exception e) {
            Log.w(TAG, "playing stopped", e);
        } finally {
            try { track.stop(); } catch (Exception ignored) { }
            track.release();
        }
        if (!quit) {
            // The timer ended (or the speaker went away): all done.
            new android.os.Handler(getMainLooper()).post(this::shutDown);
        }
    }

    private static Want find(List<Want> list, String key) {
        for (Want x : list) if (x.key.equals(key)) return x;
        return null;
    }

    private void shutDown() {
        quit = true;
        Thread m = mixer;
        mixer = null;
        if (m != null) {
            try { m.join(1000); } catch (InterruptedException ignored) { }
        }
        if (loader != null) loader.shutdownNow();
        loader = null;
        ready.clear();
        loading.clear();
        wanted = new ArrayList<>();
        if (wake != null && wake.isHeld()) wake.release();
        running = null;
        report();
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        if (running == this) shutDown();
        super.onDestroy();
    }

    // ---------- what the app and the notification show ----------

    static JSONObject state(SleepService s) {
        JSONObject o = new JSONObject();
        try {
            boolean on = s != null && !s.wanted.isEmpty();
            o.put("playing", on);
            JSONArray keys = new JSONArray();
            JSONArray loadingKeys = new JSONArray();
            JSONObject errors = new JSONObject();
            if (on) {
                for (Want w : s.wanted) {
                    keys.put(w.key);
                    if (s.loading.containsKey(w.key)) loadingKeys.put(w.key);
                    if (s.failed.containsKey(w.key)) errors.put(w.key, s.failed.get(w.key));
                }
                o.put("stopAt", s.stopAt);
            }
            o.put("keys", keys);
            o.put("loading", loadingKeys);
            o.put("errors", errors);
        } catch (Exception ignored) { }
        return o;
    }

    private void report() {
        if (running == this) {
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) nm.notify(NOTIFICATION_ID, notification());
        }
        Listener l = listener;
        if (l != null) l.changed(state(running));
    }

    private void toForeground() {
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(),
            Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK : 0);
    }

    private Notification notification() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Sleep sounds", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        StringBuilder what = new StringBuilder();
        for (Want w : wanted) {
            if (what.length() > 0) what.append(" + ");
            what.append(w.label);
        }
        long end = stopAt;
        String when = end > 0 ? "Stops at " + DateFormat.getTimeFormat(this).format(new Date(end)) : "All night";
        PendingIntent stop = PendingIntent.getService(this, 0, new Intent(this, SleepService.class).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_family_track)
            .setOngoing(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setContentTitle("🌙 " + (what.length() > 0 ? what : "Sleep sounds"))
            .setContentText(loading.isEmpty() ? when : "Getting the sounds…")
            .addAction(0, "Stop", stop);
        if (open != null) b.setContentIntent(PendingIntent.getActivity(this, 1, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        return b.build();
    }
}
