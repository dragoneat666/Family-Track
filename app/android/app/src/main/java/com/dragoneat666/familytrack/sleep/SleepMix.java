package com.dragoneat666.familytrack.sleep;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.ShortBuffer;

/**
 * The sums behind sleep sounds (SleepService), kept apart so they can be
 * tested: reading a sound's WAV file, how loud everything is at a moment
 * (a soft start, and a slow fade before the timer ends), and mixing a
 * chunk of several looping sounds into one.
 */
public final class SleepMix {
    private SleepMix() {}

    /** Sample rate every sound has (the server checks the ones it takes). */
    public static final int RATE = 32000;
    public static final long FADE_IN_MS = 3000;
    /** The last minute before the timer ends gets quieter and quieter. */
    public static final long FADE_OUT_MS = 60_000;

    /** Where a WAV file's samples are: { byte offset, byte length }, or null if it isn't 16-bit mono at RATE. */
    public static long[] dataOf(ByteBuffer head, long fileLength) {
        ByteBuffer b = head.duplicate().order(ByteOrder.LITTLE_ENDIAN);
        if (b.limit() < 44 || b.getInt(0) != 0x46464952 /* RIFF */ || b.getInt(8) != 0x45564157 /* WAVE */) return null;
        int at = 12;
        boolean fmtOk = false;
        while (at + 8 <= b.limit()) {
            int id = b.getInt(at);
            long size = b.getInt(at + 4) & 0xffffffffL;
            if (id == 0x20746d66 /* fmt  */ && at + 24 <= b.limit()) {
                fmtOk = b.getShort(at + 8) == 1 && b.getShort(at + 10) == 1 && b.getInt(at + 12) == RATE && b.getShort(at + 22) == 16;
            } else if (id == 0x61746164 /* data */) {
                long length = Math.min(size, fileLength - (at + 8));
                if (!fmtOk || length < 4) return null;
                return new long[] { at + 8, length - (length % 2) };
            }
            at += 8 + (int) size + (int) (size % 2);
        }
        return null;
    }

    /** How loud everything is at `now`: rises over FADE_IN_MS from `start`, falls over the last FADE_OUT_MS before `stopAt` (0 = all night). */
    public static float master(long now, long start, long stopAt) {
        float g = Math.min(1f, Math.max(0f, (now - start) / (float) FADE_IN_MS));
        if (stopAt > 0) g *= Math.min(1f, Math.max(0f, (stopAt - now) / (float) FADE_OUT_MS));
        return g;
    }

    /** A playing sound: its samples, where it's up to, and its loudness (now and where it's heading). */
    public static final class Track {
        public final String key;
        final ShortBuffer samples;
        final int length;
        int pos;
        public float gain;
        public float target;

        public Track(String key, ShortBuffer samples) {
            this.key = key;
            this.samples = samples;
            this.length = samples.limit();
        }
    }

    /** How fast a sound's loudness follows its slider (a whole change in about a second). */
    static final float STEP_PER_CHUNK = 0.06f;

    /**
     * Mixes n samples of the tracks into out, each looping, its loudness
     * eased toward its target, and all of it eased from master g0 to g1. A
     * soft limit keeps several loud sounds together from crackling.
     */
    public static void mix(Iterable<Track> tracks, short[] out, int n, float g0, float g1, float[] scratch) {
        for (int i = 0; i < n; i++) scratch[i] = 0f;
        for (Track t : tracks) {
            float from = t.gain;
            float to = t.target > from ? Math.min(t.target, from + STEP_PER_CHUNK) : Math.max(t.target, from - STEP_PER_CHUNK);
            t.gain = to;
            if (from <= 0f && to <= 0f) {
                t.pos = (t.pos + n) % t.length;
                continue;
            }
            int pos = t.pos;
            for (int i = 0; i < n; i++) {
                float g = from + (to - from) * i / n;
                scratch[i] += t.samples.get(pos) * g;
                if (++pos >= t.length) pos = 0;
            }
            t.pos = pos;
        }
        for (int i = 0; i < n; i++) {
            float x = scratch[i] / 32768f * (g0 + (g1 - g0) * i / n);
            // Soft limit: straight up to 0.6, then bending toward 1.
            float a = Math.abs(x);
            if (a > 0.6f) a = 0.6f + 0.4f * (float) Math.tanh((a - 0.6f) / 0.4f);
            out[i] = (short) Math.round(Math.copySign(a, x) * 32767f);
        }
    }
}
