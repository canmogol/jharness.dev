package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executor;
import org.junit.jupiter.api.Test;

/**
 * Spec 145: the live transcriber. A fake whisper names the length of each window it is given ({@code s2.3} for 2.3 s), so
 * the tests see which audio was transcribed: drafts on the interval, a pause making text final, the forced cut near 25 s,
 * the adaptive interval, the last pass and cancel.
 */
class LiveTranscriberTest {

    long now;
    final List<Double> windows = new ArrayList<>();
    final List<LiveTranscriber.Update> updates = new ArrayList<>();
    long passCostMs;
    final List<Runnable> queued = new ArrayList<>();

    final LiveTranscriber.Whisper whisper = pcm -> {
        double s = Math.round(pcm.length * 10.0 / LiveTranscriber.BYTES_PER_SECOND) / 10.0;
        windows.add(s);
        now += passCostMs;
        return "s" + s;
    };

    LiveTranscriber live(Executor worker) {
        return new LiveTranscriber(whisper, LiveTranscriber.Tuning.DEFAULT, () -> now, worker, updates::add);
    }

    LiveTranscriber live() {
        return live(Runnable::run);
    }

    static byte[] tone(double seconds, int amplitude) {
        int n = (int) Math.round(seconds * Recorder.RATE);
        ByteBuffer b = ByteBuffer.allocate(n * 2).order(ByteOrder.LITTLE_ENDIAN);
        for (int i = 0; i < n; i++) {
            b.putShort((short) (amplitude * Math.sin(2 * Math.PI * 300 * i / Recorder.RATE)));
        }
        return b.array();
    }

    static byte[] speech(double seconds) {
        return tone(seconds, 8000);
    }

    static byte[] quiet(double seconds) {
        return tone(seconds, 0);
    }

    /** Appends the audio a second at a time, the clock moving with it, as a page sends it. */
    void feed(LiveTranscriber t, byte[] audio) {
        for (int at = 0; at < audio.length; at += LiveTranscriber.BYTES_PER_SECOND) {
            now = Math.max(now, now + 1000);
            byte[] chunk = java.util.Arrays.copyOfRange(
                    audio, at, Math.min(audio.length, at + LiveTranscriber.BYTES_PER_SECOND));
            t.append(chunk);
        }
    }

    static byte[] concat(byte[]... parts) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        for (byte[] p : parts) {
            o.writeBytes(p);
        }
        return o.toByteArray();
    }

    /** AC-02: a draft of the tail about every two seconds while audio comes in; no final text without a pause. */
    @Test
    void draftsComeOnTheInterval() {
        LiveTranscriber t = live();
        feed(t, speech(1));
        assertEquals(0, t.passes(), "not due before two seconds");
        feed(t, speech(1));
        assertEquals(List.of(2.0), windows);
        assertEquals("", updates.getLast().finalText());
        assertEquals("s2.0", updates.getLast().draft());
        feed(t, speech(2));
        assertEquals(List.of(2.0, 4.0), windows, "the whole tail again: nothing is final yet");
        assertEquals("s4.0", t.latest().draft());
    }

    /** AC-02: at a pause the text up to it becomes final and that audio is never transcribed again. */
    @Test
    void aPauseMakesTheTextFinal() {
        LiveTranscriber t = live();
        feed(t, concat(speech(2), quiet(1), speech(1)));
        // At 2 s: a draft of the speech. At 4 s: the pause (from 2.0 s) cut at 2.3 s, then a draft of the rest.
        assertEquals(List.of(2.0, 2.3, 1.7), windows);
        assertEquals("s2.3", updates.getLast().finalText());
        assertEquals("s1.7", updates.getLast().draft());
        feed(t, speech(2));
        assertEquals(3.7, windows.getLast(), "only the tail after the pause");
        assertEquals("s2.3", t.latest().finalText(), "final text doesn't change");
        LiveTranscriber.Update end = t.finish(Duration.ofSeconds(5));
        assertTrue(end.done());
        assertNull(end.reason());
        assertEquals("s2.3 s3.7", end.finalText(), "an unchanged tail keeps its draft");
        assertEquals("", end.draft());
        assertEquals(4, windows.size(), "no last transcription when nothing changed");
    }

    /** AC-02: without pauses the tail is cut near 25 s, at its quietest point. */
    @Test
    void aLongTailIsCutAtItsQuietestPoint() {
        LiveTranscriber t = live();
        // A dip of 200 ms at 18 s: too short to be a pause, the quietest place to cut.
        feed(t, concat(speech(18), quiet(0.2), speech(7.8)));
        assertEquals("s18.1", t.latest().finalText(), "cut in the middle of the dip: " + windows);
        assertEquals("s7.9", t.latest().draft());
        assertTrue(windows.stream().allMatch(w -> w <= 26.0), windows.toString());
    }

    /** AC-02: a pass that takes longer than the interval makes the next one wait as long as it took; one pass at a time. */
    @Test
    void slowPassesWaitLongerInsteadOfPilingUp() {
        passCostMs = 3_000;
        LiveTranscriber t = live();
        feed(t, speech(2));
        assertEquals(1, t.passes());
        // The pass began at 2 s and ended at 5 s: the next is due at 8 s, not 4 s.
        now = 6_000;
        t.append(speech(1));
        now = 7_000;
        t.append(speech(1));
        assertEquals(1, t.passes(), "not due until 8 s");
        now = 8_000;
        t.append(speech(1));
        assertEquals(2, t.passes());

        // One pass at a time: while a pass is queued (running), appends only add audio.
        passCostMs = 0;
        now = 0;
        LiveTranscriber q = live(queued::add);
        feed(q, speech(2));
        feed(q, speech(4));
        assertEquals(1, queued.size(), "one pass, however much audio came");
        queued.removeFirst().run();
        assertEquals(6.0, windows.getLast(), "it takes all the audio there is when it runs");
    }

    /** AC-03: stop runs one last pass over the tail and gives the whole text, all final. */
    @Test
    void finishTranscribesTheRest() {
        LiveTranscriber t = live();
        feed(t, speech(2));
        t.append(speech(0.5));
        LiveTranscriber.Update end = t.finish(Duration.ofSeconds(5));
        assertEquals("s2.5", end.finalText());
        assertTrue(end.done());
        assertTrue(updates.getLast().done());
        assertThrows(IllegalStateException.class, () -> t.append(speech(1)), "no audio after stop");
    }

    /** AC-03: a stop while a pass runs waits for it, then runs the last pass. */
    @Test
    void finishAfterTheRunningPass() throws Exception {
        var entered = new java.util.concurrent.CountDownLatch(1);
        var go = new java.util.concurrent.CountDownLatch(1);
        var work = new java.util.concurrent.LinkedBlockingQueue<Runnable>();
        LiveTranscriber t = new LiveTranscriber(
                pcm -> {
                    entered.countDown();
                    try {
                        go.await();
                    } catch (InterruptedException e) {
                        throw new DictationException("cancelled", "interrupted");
                    }
                    return "s" + pcm.length / LiveTranscriber.BYTES_PER_SECOND;
                },
                LiveTranscriber.Tuning.DEFAULT,
                () -> now,
                work::add,
                updates::add);
        feed(t, speech(2));
        Thread pass = Thread.ofVirtual().start(work.poll());
        assertTrue(entered.await(5, java.util.concurrent.TimeUnit.SECONDS));
        var result = new java.util.concurrent.CompletableFuture<LiveTranscriber.Update>();
        Thread stopper = Thread.ofVirtual().start(() -> result.complete(t.finish(Duration.ofSeconds(10))));
        dev.jharness.testing.Await.until(
                "the stop waits",
                () -> stopper.getState() == Thread.State.WAITING || stopper.getState() == Thread.State.TIMED_WAITING);
        assertTrue(work.isEmpty(), "no second pass while one runs");
        go.countDown();
        pass.join(5_000);
        Runnable last = work.poll(5, java.util.concurrent.TimeUnit.SECONDS);
        assertNotNull(last, "the running pass queues the last one");
        last.run();
        assertEquals(
                "s2",
                result.get(5, java.util.concurrent.TimeUnit.SECONDS).finalText(),
                "the last pass keeps the unchanged draft");
    }

    /** AC-04: cancel drops the audio and the text; a queued pass doesn't run whisper; nothing more is said. */
    @Test
    void cancelDropsEverything() {
        LiveTranscriber t = live(queued::add);
        feed(t, speech(2));
        t.cancel();
        queued.removeFirst().run();
        assertTrue(windows.isEmpty());
        assertTrue(updates.isEmpty());
        assertEquals("cancelled", t.finish(Duration.ofSeconds(1)).reason());
        assertThrows(IllegalStateException.class, () -> t.append(speech(1)));

        // A cancel while whisper runs: its text is dropped.
        LiveTranscriber[] box = new LiveTranscriber[1];
        LiveTranscriber u = new LiveTranscriber(
                pcm -> {
                    box[0].cancel();
                    return "late";
                },
                LiveTranscriber.Tuning.DEFAULT,
                () -> now,
                Runnable::run,
                updates::add);
        box[0] = u;
        feed(u, speech(2));
        assertTrue(updates.isEmpty(), updates.toString());
        assertEquals("", u.latest().text());
    }

    /** AC-05: silence, no speech and whisper's failures end the recording with the reason. */
    @Test
    void failuresAreSaid() {
        LiveTranscriber t = live();
        feed(t, quiet(3));
        assertTrue(windows.isEmpty(), "silence is never sent to whisper");
        LiveTranscriber.Update end = t.finish(Duration.ofSeconds(5));
        assertEquals("silence", end.reason());

        LiveTranscriber f = new LiveTranscriber(
                pcm -> {
                    throw new DictationException("whisper-failed", "whisper-cli failed (exit 1): bad model");
                },
                LiveTranscriber.Tuning.DEFAULT,
                () -> now,
                Runnable::run,
                updates::add);
        feed(f, speech(2));
        assertEquals("whisper-failed", updates.getLast().reason());
        assertTrue(f.closed());
        assertThrows(IllegalStateException.class, () -> f.append(speech(1)));
        assertEquals("whisper-failed", f.finish(Duration.ofSeconds(1)).reason());

        LiveTranscriber e =
                new LiveTranscriber(pcm -> "", LiveTranscriber.Tuning.DEFAULT, () -> now, Runnable::run, updates::add);
        e.append(speech(1));
        assertEquals("no-speech", e.finish(Duration.ofSeconds(1)).reason());
        LiveTranscriber s = live();
        s.append(speech(0.1));
        assertEquals("too-short", s.finish(Duration.ofSeconds(1)).reason());
    }

    /** The pause finder on its own: speech first, at least the pause's length, at least a second in. */
    @Test
    void cutPoints() {
        var tuning = LiveTranscriber.Tuning.DEFAULT;
        assertEquals(-1, LiveTranscriber.cut(speech(3), tuning));
        assertEquals(-1, LiveTranscriber.cut(concat(quiet(1), speech(2)), tuning), "leading silence isn't a pause");
        assertEquals(
                -1, LiveTranscriber.cut(concat(speech(0.5), quiet(1), speech(1)), tuning), "too early: half a second");
        assertEquals(
                -1, LiveTranscriber.cut(concat(speech(2), quiet(0.4), speech(1)), tuning), "too short to be a pause");
        int cut = LiveTranscriber.cut(concat(speech(2), quiet(0.8), speech(1)), tuning);
        assertEquals(2.3, cut / (double) LiveTranscriber.BYTES_PER_SECOND, 0.001);
        int last = LiveTranscriber.cut(concat(speech(2), quiet(0.8), speech(2), quiet(0.8), speech(1)), tuning);
        assertEquals(5.1, last / (double) LiveTranscriber.BYTES_PER_SECOND, 0.001, "the last pause");
        assertTrue(LiveTranscriber.speech(speech(0.1), 0, speech(0.1).length));
        assertFalse(LiveTranscriber.speech(tone(1, 200), 0, tone(1, 200).length), "about -44 dBFS is quiet");
    }
}
