package com.dragoneat666.familytrack.sleep;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.text.format.DateFormat;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

import com.dragoneat666.familytrack.R;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Arrays;
import java.util.Date;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Bedtime stories (app/src/sleep/storyPlayer.js): plays one story with the
 * screen off, with a sleep timer that counts down only while it plays, fades
 * the last 30 seconds out, then stops it where it is. Where each kid got to
 * in each story is kept (SharedPreferences), so it can go on another night.
 * A media-playback foreground service like SleepService (the two run side by
 * side, so a story can play over sleep sounds), with a notification
 * (Pause/Play, Stop). The story files are downloaded once and kept
 * (filesDir/stories/<id>-<version>.m4a, the last KEEP played), so they play
 * with no connection after that.
 *
 * Asked with intents from StoryPlugin. Everything but the download runs on
 * the main thread.
 */
public class StoryService extends Service {
    private static final String TAG = "FamilyStory";
    static final String ACTION_PLAY = "com.dragoneat666.familytrack.story.PLAY";
    static final String ACTION_PAUSE = "com.dragoneat666.familytrack.story.PAUSE";
    static final String ACTION_RESUME = "com.dragoneat666.familytrack.story.RESUME";
    static final String ACTION_SEEK = "com.dragoneat666.familytrack.story.SEEK";
    static final String ACTION_TIMER = "com.dragoneat666.familytrack.story.TIMER";
    static final String ACTION_STOP = "com.dragoneat666.familytrack.story.STOP";
    static final String EXTRA_JSON = "json";
    static final String EXTRA_MS = "ms";
    static final String PREFS = "family-stories";
    private static final String CHANNEL = "stories";
    private static final int NOTIFICATION_ID = 7302;
    private static final long FADE_MS = 30000;
    private static final long PAUSED_FOR_MS = 30L * 60 * 1000; // paused this long: let go
    private static final int KEEP = 6;

    interface Listener { void changed(JSONObject state); }
    static volatile Listener listener;
    static volatile StoryService running;

    private final Handler main = new Handler(Looper.getMainLooper());
    private ExecutorService loader;
    private MediaPlayer player;
    private String key, label = "", sub = "", posKey;
    private int storyId, profileId;
    private boolean loading, ended;
    private float got;
    private String error;
    private long stopAt, timerLeft, pausedAt, lastSaved, lastReport;
    private int loadJob;

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        toForeground();
        running = this;
        if (intent == null || ACTION_STOP.equals(action)) {
            shutDown();
            return START_NOT_STICKY;
        }
        try {
            if (ACTION_PLAY.equals(action)) play(new JSONObject(intent.getStringExtra(EXTRA_JSON)));
            else if (player == null && !loading) { shutDown(); return START_NOT_STICKY; }
            else if (ACTION_PAUSE.equals(action)) pause();
            else if (ACTION_RESUME.equals(action)) resume();
            else if (ACTION_SEEK.equals(action)) seek(intent.getLongExtra(EXTRA_MS, 0));
            else if (ACTION_TIMER.equals(action)) setTimer(intent.getLongExtra(EXTRA_MS, 0));
        } catch (Exception e) {
            Log.w(TAG, "bad request", e);
        }
        report(true);
        return START_NOT_STICKY;
    }

    // ---------- asked for ----------

    private void play(JSONObject o) throws Exception {
        String k = o.getString("key");
        if (!k.matches("[\\w-]{1,60}")) throw new Exception("bad key");
        String pk = o.optString("posKey", "");
        if (!pk.matches("[\\w-]{1,120}")) pk = null;
        long startAt = Math.max(0, o.optLong("startAt", 0));
        long timerMs = Math.max(0, o.optLong("timerMs", 0));
        if (player != null) savePosition(); // the one playing now keeps its place
        label = o.optString("label", "");
        sub = o.optString("sub", "");
        storyId = o.optInt("storyId", 0);
        profileId = o.optInt("profileId", 0);
        ended = false;
        error = null;
        if (k.equals(key) && player != null) {
            posKey = pk;
            player.seekTo((int) startAt);
            stopAt = 0;
            timerLeft = timerMs;
            resume();
            return;
        }
        release();
        key = k;
        posKey = pk;
        timerLeft = timerMs;
        stopAt = 0;
        loading = true;
        got = 0;
        final int job = ++loadJob;
        final String url = o.getString("url");
        final long bytes = o.optLong("bytes", 0);
        final Map<String, String> headers = new LinkedHashMap<>();
        JSONObject hs = o.optJSONObject("headers");
        if (hs != null) for (Iterator<String> it = hs.keys(); it.hasNext(); ) {
            String h = it.next();
            headers.put(h, hs.getString(h));
        }
        if (loader == null) loader = Executors.newSingleThreadExecutor();
        final String fk = k;
        loader.execute(() -> {
            try {
                File file = fetch(fk, url, bytes, headers, job);
                main.post(() -> { if (job == loadJob) open(file, startAt); });
            } catch (Exception e) {
                Log.w(TAG, "couldn't get " + fk, e);
                String m = e.getMessage() == null ? "Couldn't get the story" : e.getMessage();
                main.post(() -> {
                    if (job != loadJob) return;
                    loading = false;
                    error = m;
                    report(true);
                });
            }
        });
    }

    private void pause() {
        if (player == null || !player.isPlaying()) return;
        player.pause();
        player.setVolume(1f, 1f);
        timerLeft = stopAt > 0 ? Math.max(0, stopAt - System.currentTimeMillis()) : 0;
        stopAt = 0;
        pausedAt = System.currentTimeMillis();
        savePosition();
    }

    private void resume() {
        if (player == null) return;
        if (ended) {
            player.seekTo(0);
            ended = false;
        }
        stopAt = timerLeft > 0 ? System.currentTimeMillis() + timerLeft : 0;
        timerLeft = 0;
        pausedAt = 0;
        player.setVolume(1f, 1f);
        player.start();
        tick();
    }

    private void seek(long ms) {
        if (player == null) return;
        player.seekTo((int) Math.max(0, Math.min(ms, Math.max(0, player.getDuration() - 1000))));
        ended = false;
        savePosition();
    }

    private void setTimer(long ms) {
        ms = Math.max(0, ms);
        if (player != null && player.isPlaying()) {
            stopAt = ms > 0 ? System.currentTimeMillis() + ms : 0;
            timerLeft = 0;
            if (ms == 0) player.setVolume(1f, 1f);
        } else {
            stopAt = 0;
            timerLeft = ms;
        }
    }

    // ---------- the file ----------

    private File fetch(String k, String url, long bytes, Map<String, String> headers, int job) throws Exception {
        File dir = new File(getFilesDir(), "stories");
        dir.mkdirs();
        File file = new File(dir, k + ".m4a");
        if (!file.exists() || (bytes > 0 && file.length() != bytes)) {
            File part = new File(dir, k + ".m4a.part");
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(15000);
            c.setReadTimeout(30000);
            for (Map.Entry<String, String> e : headers.entrySet()) c.setRequestProperty(e.getKey(), e.getValue());
            try {
                if (c.getResponseCode() != 200) throw new Exception("The server said " + c.getResponseCode());
                long total = bytes > 0 ? bytes : c.getContentLengthLong();
                try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(part)) {
                    byte[] buf = new byte[64 * 1024];
                    long have = 0, shown = 0;
                    for (int n; (n = in.read(buf)) > 0; ) {
                        if (job != loadJob) throw new Exception("Another story was picked");
                        out.write(buf, 0, n);
                        have += n;
                        if (total > 0 && have - shown > 512 * 1024) {
                            shown = have;
                            final float g = Math.min(1f, (float) have / total);
                            main.post(() -> { if (job == loadJob) { got = g; report(false); } });
                        }
                    }
                }
            } catch (Exception e) {
                part.delete();
                throw e;
            } finally {
                c.disconnect();
            }
            if (bytes > 0 && part.length() != bytes) {
                part.delete();
                throw new Exception("The story didn't all arrive");
            }
            if (!part.renameTo(file)) throw new Exception("Couldn't keep the story");
        }
        file.setLastModified(System.currentTimeMillis());
        tidy(dir, file, k);
        return file;
    }

    // Older versions of this story go, and all but the last KEEP played.
    private static void tidy(File dir, File keep, String k) {
        File[] all = dir.listFiles((d, n) -> n.endsWith(".m4a") || n.endsWith(".part"));
        if (all == null) return;
        String id = k.substring(0, k.indexOf('-') + 1);
        Arrays.sort(all, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
        int kept = 0;
        for (File f : all) {
            if (f.equals(keep)) { kept++; continue; }
            if (f.getName().endsWith(".part") || f.getName().startsWith(id) || ++kept > KEEP) f.delete();
        }
    }

    private void open(File file, long startAt) {
        try {
            MediaPlayer p = new MediaPlayer();
            p.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
            p.setWakeMode(this, PowerManager.PARTIAL_WAKE_LOCK);
            p.setDataSource(file.getPath());
            p.prepare();
            p.setOnCompletionListener((mp) -> {
                // The end: next time it starts from the beginning.
                ended = true;
                stopAt = 0;
                timerLeft = 0;
                clearPosition();
                report(true);
                main.postDelayed(() -> { if (ended && player == mp) shutDown(); }, 1500);
            });
            p.setOnErrorListener((mp, what, extra) -> {
                Log.w(TAG, "player error " + what + "/" + extra);
                error = "The story stopped";
                main.post(this::shutDown);
                return true;
            });
            player = p;
            loading = false;
            if (startAt > 0 && startAt < p.getDuration() - 1000) p.seekTo((int) startAt);
            resume();
        } catch (Exception e) {
            Log.w(TAG, "couldn't open", e);
            file.delete();
            loading = false;
            error = "Not a story the app can play";
            report(true);
        }
    }

    // ---------- every quarter second ----------

    private final Runnable ticker = this::tick;

    private void tick() {
        main.removeCallbacks(ticker);
        MediaPlayer p = player;
        if (p == null) return;
        long now = System.currentTimeMillis();
        if (p.isPlaying()) {
            if (stopAt > 0) {
                long left = stopAt - now;
                if (left <= 0) {
                    // Sleep time: stop where it is.
                    p.pause();
                    savePosition();
                    shutDown();
                    return;
                }
                float v = Math.min(1f, (float) left / FADE_MS);
                p.setVolume(v, v);
            }
            if (now - lastSaved > 5000) savePosition();
            report(now - lastReport > 1000);
        } else if (pausedAt > 0 && now - pausedAt > PAUSED_FOR_MS) {
            shutDown();
            return;
        }
        main.postDelayed(ticker, 250);
    }

    // ---------- where they got to ----------

    private SharedPreferences prefs() { return getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    private void savePosition() {
        lastSaved = System.currentTimeMillis();
        if (player == null || posKey == null || ended) return;
        try {
            prefs().edit().putLong(posKey, player.getCurrentPosition()).apply();
        } catch (Exception ignored) { }
    }

    private void clearPosition() {
        if (posKey != null) prefs().edit().remove(posKey).apply();
    }

    static long positionOf(Context c, String posKey) {
        StoryService s = running;
        if (s != null && s.player != null && posKey.equals(s.posKey) && !s.ended) {
            try { return s.player.getCurrentPosition(); } catch (Exception ignored) { }
        }
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong(posKey, 0);
    }

    // ---------- letting go ----------

    private void release() {
        loadJob++;
        main.removeCallbacks(ticker);
        if (player != null) {
            try { player.release(); } catch (Exception ignored) { }
        }
        player = null;
        key = null;
        loading = false;
    }

    private void shutDown() {
        if (player != null && !ended) savePosition();
        release();
        if (loader != null) loader.shutdownNow();
        loader = null;
        stopAt = 0;
        timerLeft = 0;
        running = null;
        report(true);
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        if (running == this) shutDown();
        super.onDestroy();
    }

    // ---------- what the app and the notification show ----------

    static JSONObject state(StoryService s) {
        JSONObject o = new JSONObject();
        try {
            boolean on = s != null && (s.player != null || s.loading || s.error != null) && s.key != null;
            o.put("key", on ? s.key : JSONObject.NULL);
            o.put("storyId", on ? s.storyId : JSONObject.NULL);
            o.put("profileId", on ? s.profileId : JSONObject.NULL);
            boolean playing = on && s.player != null && s.player.isPlaying();
            o.put("playing", playing);
            o.put("loading", on && s.loading);
            o.put("got", on ? s.got : 0);
            o.put("position", on && s.player != null ? s.player.getCurrentPosition() : 0);
            o.put("duration", on && s.player != null ? s.player.getDuration() : 0);
            o.put("stopAt", on ? s.stopAt : 0);
            o.put("timerLeft", on ? s.timerLeft : 0);
            o.put("ended", on && s.ended);
            o.put("error", on && s.error != null ? s.error : JSONObject.NULL);
        } catch (Exception ignored) { }
        return o;
    }

    private void report(boolean notify) {
        lastReport = System.currentTimeMillis();
        if (notify && running == this) {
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

    private PendingIntent action(String a, int code) {
        return PendingIntent.getService(this, code, new Intent(this, StoryService.class).setAction(a),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification notification() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Bedtime stories", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        boolean playing = player != null && player.isPlaying();
        String text = loading ? "Getting the story… " + Math.round(got * 100) + "%"
            : error != null ? error
            : !playing ? "Paused"
            : stopAt > 0 ? "Stops at " + DateFormat.getTimeFormat(this).format(new Date(stopAt))
            : sub.isEmpty() ? "Playing" : sub;
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_family_track)
            .setOngoing(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setContentTitle("📖 " + (label.isEmpty() ? "Bedtime story" : label))
            .setContentText(text);
        if (player != null) b.addAction(0, playing ? "Pause" : "Play", action(playing ? ACTION_PAUSE : ACTION_RESUME, 1));
        b.addAction(0, "Stop", action(ACTION_STOP, 2));
        if (open != null) b.setContentIntent(PendingIntent.getActivity(this, 3, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        return b.build();
    }
}
