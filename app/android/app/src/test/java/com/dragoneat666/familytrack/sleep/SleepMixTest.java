package com.dragoneat666.familytrack.sleep;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.ShortBuffer;
import java.util.Arrays;
import java.util.Collections;

/** Sleep sounds' sums: reading WAV files, fades, and mixing loops. */
public class SleepMixTest {
    private static ByteBuffer wav(int channels, int rate, int bits, int dataBytes, boolean extraChunk) {
        ByteBuffer b = ByteBuffer.allocate(44 + (extraChunk ? 12 : 0) + dataBytes).order(ByteOrder.LITTLE_ENDIAN);
        b.put("RIFF".getBytes()).putInt(36 + dataBytes).put("WAVE".getBytes());
        b.put("fmt ".getBytes()).putInt(16).putShort((short) 1).putShort((short) channels).putInt(rate)
            .putInt(rate * channels * bits / 8).putShort((short) (channels * bits / 8)).putShort((short) bits);
        if (extraChunk) b.put("LIST".getBytes()).putInt(4).put("INFO".getBytes());
        b.put("data".getBytes()).putInt(dataBytes);
        b.position(0);
        return b;
    }

    @Test
    public void readsOnlyTheRightKindOfWav() {
        assertArrayEquals(new long[] { 44, 6400 }, SleepMix.dataOf(wav(1, 32000, 16, 6400, false), 44 + 6400));
        // Another chunk before the samples is skipped.
        assertArrayEquals(new long[] { 56, 6400 }, SleepMix.dataOf(wav(1, 32000, 16, 6400, true), 56 + 6400));
        // A file cut short: only what's there.
        assertArrayEquals(new long[] { 44, 1000 }, SleepMix.dataOf(wav(1, 32000, 16, 6400, false), 44 + 1000));
        assertNull("stereo", SleepMix.dataOf(wav(2, 32000, 16, 6400, false), 44 + 6400));
        assertNull("44.1 kHz", SleepMix.dataOf(wav(1, 44100, 16, 6400, false), 44 + 6400));
        assertNull("8-bit", SleepMix.dataOf(wav(1, 32000, 8, 6400, false), 44 + 6400));
        assertNull("not a wav", SleepMix.dataOf(ByteBuffer.wrap(new byte[100]), 100));
    }

    @Test
    public void fadesInThenOutBeforeTheTimer() {
        long start = 1_000_000;
        assertEquals(0f, SleepMix.master(start, start, 0), 1e-6);
        assertEquals(0.5f, SleepMix.master(start + 1500, start, 0), 1e-6);
        assertEquals(1f, SleepMix.master(start + 60_000, start, 0), 1e-6);
        long stop = start + 30 * 60_000;
        assertEquals(1f, SleepMix.master(stop - 120_000, start, stop), 1e-6);
        assertEquals(0.5f, SleepMix.master(stop - 30_000, start, stop), 1e-6);
        assertEquals(0f, SleepMix.master(stop, start, stop), 1e-6);
        assertEquals(0f, SleepMix.master(stop + 5000, start, stop), 1e-6);
    }

    private static SleepMix.Track track(String key, short... samples) {
        return new SleepMix.Track(key, ShortBuffer.wrap(samples));
    }

    @Test
    public void loopsWithoutAGap() {
        SleepMix.Track t = track("a", (short) 100, (short) 200, (short) 300);
        t.gain = 1f;
        t.target = 1f;
        short[] out = new short[7];
        SleepMix.mix(Collections.singletonList(t), out, 7, 1f, 1f, new float[7]);
        assertArrayEquals(new short[] { 100, 200, 300, 100, 200, 300, 100 }, out);
        assertEquals(1, t.pos);
    }

    @Test
    public void volumeEasesTowardTheSlider() {
        SleepMix.Track t = track("a", new short[100]);
        t.target = 1f;
        float[] scratch = new float[10];
        short[] out = new short[10];
        SleepMix.mix(Collections.singletonList(t), out, 10, 1f, 1f, scratch);
        assertEquals(SleepMix.STEP_PER_CHUNK, t.gain, 1e-6);
        for (int i = 0; i < 100; i++) SleepMix.mix(Collections.singletonList(t), out, 10, 1f, 1f, scratch);
        assertEquals(1f, t.gain, 1e-6);
        t.target = 0f;
        for (int i = 0; i < 100; i++) SleepMix.mix(Collections.singletonList(t), out, 10, 1f, 1f, scratch);
        assertEquals(0f, t.gain, 1e-6);
    }

    @Test
    public void loudSoundsTogetherDontWrapAround() {
        short[] loud = new short[50];
        Arrays.fill(loud, (short) 30000);
        SleepMix.Track a = track("a", loud);
        SleepMix.Track b = track("b", loud.clone());
        SleepMix.Track c = track("c", loud.clone());
        for (SleepMix.Track t : new SleepMix.Track[] { a, b, c }) { t.gain = 1f; t.target = 1f; }
        short[] out = new short[50];
        SleepMix.mix(Arrays.asList(a, b, c), out, 50, 1f, 1f, new float[50]);
        for (short s : out) assertTrue("limited, still positive: " + s, s > 30000 && s <= 32767);
        // Quiet ones pass through as they are.
        SleepMix.Track q = track("q", (short) 1000, (short) -1000);
        q.gain = 1f;
        q.target = 1f;
        short[] o2 = new short[2];
        SleepMix.mix(Collections.singletonList(q), o2, 2, 1f, 1f, new float[2]);
        assertArrayEquals(new short[] { 1000, -1000 }, o2);
    }
}
