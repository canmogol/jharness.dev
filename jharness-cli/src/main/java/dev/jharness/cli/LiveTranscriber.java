package dev.jharness.cli;

import java.time.Duration;
import java.util.Arrays;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executor;
import java.util.concurrent.TimeoutException;
import java.util.function.Consumer;
import java.util.function.LongSupplier;

/**
 * Spec 145, D-180: live text while the user speaks. Takes 16 kHz mono 16-bit PCM as it is recorded and runs
 * {@code whisper-cli} on the part that isn't final yet, about every two seconds, giving {@link Update}s of final text and a
 * draft tail. At a pause (energy-based: a run of quiet 20 ms frames) the text up to the pause becomes final and is never
 * transcribed again; without pauses the audio is cut at its quietest point once the tail reaches about 25 seconds. One pass
 * runs at a time: a pass that takes longer than the interval makes the next one wait longer, so passes never pile up.
 * {@link #finish} runs one last pass over the tail; {@link #cancel} drops everything.
 *
 * <p>The browser's dictation feeds it (spec 145); the terminal's live text (spec 147) feeds it from the recorder. Thread
 * safe: {@link #append} returns at once and the passes run on the {@link Executor}.
 */
final class LiveTranscriber {

    /** Bytes per second of 16 kHz mono 16-bit audio. */
    static final int BYTES_PER_SECOND = Recorder.RATE * 2;
    /** The analysis frame: 20 ms. */
    static final int FRAME_BYTES = BYTES_PER_SECOND / 50;
    /** A frame below this RMS is quiet whatever the level (about -42 dBFS). */
    static final double QUIET_FLOOR = 260;
    /** ... and below this share of the tail's loudest frame. */
    static final double QUIET_SHARE = 0.12;

    /** Turns PCM into text: {@link Dictation#transcribe} in the product, canned text in tests. */
    interface Whisper {
        String transcribe(byte[] pcm) throws DictationException;
    }

    /**
     * What the user sees: {@code finalText} won't change; {@code draft} is the tail's latest guess and may. {@code done}
     * after {@link #finish} or a failure; a failure has its {@code reason} (as in {@code dictation.failed}) and message.
     */
    record Update(String finalText, String draft, boolean done, String reason, String message) {
        Update {
            finalText = finalText == null ? "" : finalText;
            draft = draft == null ? "" : draft;
        }

        boolean failed() {
            return reason != null;
        }

        /** The whole text so far: final, then the draft. */
        String text() {
            return join(finalText, draft);
        }
    }

    /**
     * @param intervalMs how often a pass runs while audio comes in
     * @param pauseMs the quiet that counts as a pause
     * @param maxSegmentMs the longest tail before a forced cut at its quietest point
     * @param minSegmentMs the shortest audio a pause may make final
     */
    record Tuning(long intervalMs, int pauseMs, int maxSegmentMs, int minSegmentMs) {
        static final Tuning DEFAULT = new Tuning(2_000, 600, 25_000, 1_000);
    }

    private final Whisper whisper;
    private final Tuning tuning;
    private final LongSupplier clock;
    private final Executor worker;
    private final Consumer<Update> listener;
    private final CompletableFuture<Update> ended = new CompletableFuture<>();

    // Guarded by this.
    private byte[] tail = new byte[BYTES_PER_SECOND * 4];
    private int tailLen;
    private long total;
    private final StringBuilder fin = new StringBuilder();
    private String draft = "";
    /** The tail's length the draft was made from, so an unchanged tail isn't transcribed again. */
    private int draftedLen = -1;

    private boolean running;
    private long nextDue;
    private boolean finishing;
    private boolean closed;
    private Thread passThread;
    private int passes;
    private boolean loud;

    LiveTranscriber(Whisper whisper, Tuning tuning, LongSupplier clock, Executor worker, Consumer<Update> listener) {
        this.whisper = whisper;
        this.tuning = tuning;
        this.clock = clock;
        this.worker = worker;
        this.listener = listener;
        this.nextDue = clock.getAsLong() + tuning.intervalMs();
    }

    /** With the default tuning, the system clock and a thread per pass. */
    LiveTranscriber(Whisper whisper, Consumer<Update> listener) {
        this(
                whisper,
                Tuning.DEFAULT,
                System::currentTimeMillis,
                r -> Thread.ofPlatform()
                        .name("jharness-live-dictation")
                        .daemon(true)
                        .start(r),
                listener);
    }

    /** Adds recorded audio (whole 16-bit samples) and starts a pass when one is due. */
    void append(byte[] pcm) {
        synchronized (this) {
            if (closed || finishing) {
                throw new IllegalStateException("this recording has ended");
            }
            int n = pcm.length - pcm.length % 2;
            if (tailLen + n > tail.length) {
                tail = Arrays.copyOf(tail, Math.max(tail.length * 2, tailLen + n));
            }
            System.arraycopy(pcm, 0, tail, tailLen, n);
            tailLen += n;
            total += n;
            if (!loud && n > 0 && speech(pcm, 0, n)) {
                loud = true;
            }
        }
        poll();
    }

    /** Starts a pass if one is due and none runs; {@link #append} calls it, and a caller may call it between chunks. */
    void poll() {
        synchronized (this) {
            if (closed
                    || running
                    || finishing
                    || clock.getAsLong() < nextDue
                    || tailLen == draftedLen
                    || tailLen == 0) {
                return;
            }
            running = true;
        }
        worker.execute(this::pass);
    }

    /** The latest update. */
    synchronized Update latest() {
        return new Update(fin.toString(), draft, closed, null, null);
    }

    /** Seconds of audio so far. */
    synchronized double seconds() {
        return total / (double) BYTES_PER_SECOND;
    }

    /** How many passes have started; for tests. */
    synchronized int passes() {
        return passes;
    }

    /**
     * Stops taking audio, runs one last pass over the tail (after the one running, if any) and waits for the whole text.
     *
     * @return the last update: done, with all the text final and no draft, or a failure
     */
    Update finish(Duration timeout) {
        boolean start;
        synchronized (this) {
            if (!closed && !finishing) {
                finishing = true;
            }
            start = !closed && !running;
            if (start) {
                running = true;
            }
        }
        if (start) {
            worker.execute(this::pass);
        }
        try {
            return ended.get(timeout.toMillis(), java.util.concurrent.TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            cancel();
            return failure("timeout", "transcribing took longer than " + timeout.toSeconds() + "s");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            cancel();
            return failure("cancelled", "cancelled");
        } catch (ExecutionException e) {
            return failure("whisper-failed", String.valueOf(e.getCause()));
        }
    }

    /** Drops the audio and the text; a running pass is interrupted (its whisper-cli stopped) and its text dropped. */
    void cancel() {
        Thread t;
        synchronized (this) {
            if (closed) {
                return;
            }
            closed = true;
            tail = new byte[0];
            tailLen = 0;
            t = passThread;
        }
        if (t != null && t != Thread.currentThread()) {
            t.interrupt();
        }
        ended.complete(failure("cancelled", "cancelled"));
    }

    synchronized boolean closed() {
        return closed;
    }

    private Update failure(String reason, String message) {
        synchronized (this) {
            return new Update(fin.toString(), draft, true, reason, message);
        }
    }

    /** One pass, on the worker: a final cut if there is a pause (or the tail is too long), then a draft of the rest. */
    private void pass() {
        long t0 = clock.getAsLong();
        byte[] snap;
        boolean last;
        synchronized (this) {
            if (closed) {
                running = false;
                return;
            }
            passThread = Thread.currentThread();
            passes++;
            last = finishing;
            snap = Arrays.copyOf(tail, tailLen);
        }
        try {
            if (last) {
                lastPass(snap);
                return;
            }
            int cut = cut(snap, tuning);
            String finalPart = null;
            if (cut > 0) {
                finalPart = speech(snap, 0, cut) ? whisper.transcribe(Arrays.copyOf(snap, cut)) : "";
            }
            int from = Math.max(cut, 0);
            int restLen = snap.length - from;
            String guess = restLen >= BYTES_PER_SECOND / 2 && speech(snap, from, snap.length)
                    ? whisper.transcribe(Arrays.copyOfRange(snap, from, snap.length))
                    : "";
            Update u;
            synchronized (this) {
                if (closed) {
                    return;
                }
                if (finalPart != null) {
                    fin.replace(0, fin.length(), join(fin.toString(), finalPart));
                    System.arraycopy(tail, cut, tail, 0, tailLen - cut);
                    tailLen -= cut;
                }
                draft = guess;
                draftedLen = restLen;
                u = new Update(fin.toString(), draft, false, null, null);
            }
            listener.accept(u);
        } catch (DictationException e) {
            fail(e.reason, e.getMessage());
            return;
        } finally {
            boolean again;
            synchronized (this) {
                passThread = null;
                long now = clock.getAsLong();
                long took = now - t0;
                // Adaptive: a pass shorter than the interval keeps the rhythm; a longer one waits as long as it took.
                nextDue = now + Math.max(tuning.intervalMs() - took, took);
                again = !closed && finishing && !last;
                running = again;
            }
            // Thread.interrupted(): a cancel's interrupt ends with this pass, not on the worker's next job.
            Thread.interrupted();
            if (again) {
                worker.execute(this::pass);
            }
        }
    }

    private void lastPass(byte[] snap) throws DictationException {
        String text;
        boolean anyLoud;
        synchronized (this) {
            // An unchanged tail keeps its draft rather than being transcribed again.
            text = snap.length == draftedLen && !draft.isEmpty() ? draft : null;
            anyLoud = loud;
        }
        if (text == null) {
            text = snap.length >= BYTES_PER_SECOND * 3 / 10 && speech(snap, 0, snap.length)
                    ? whisper.transcribe(snap)
                    : "";
        }
        Update u;
        synchronized (this) {
            if (closed) {
                return;
            }
            fin.replace(0, fin.length(), join(fin.toString(), text));
            draft = "";
            closed = true;
            tailLen = 0;
            if (fin.isEmpty()) {
                u = total < BYTES_PER_SECOND * 3 / 10
                        ? new Update("", "", true, "too-short", "nothing recorded")
                        : !anyLoud
                                ? new Update(
                                        "",
                                        "",
                                        true,
                                        "silence",
                                        "only silence was recorded; check that the microphone may be used")
                                : new Update("", "", true, "no-speech", "no speech was heard");
            } else {
                u = new Update(fin.toString(), "", true, null, null);
            }
        }
        listener.accept(u);
        ended.complete(u);
    }

    private void fail(String reason, String message) {
        Update u;
        synchronized (this) {
            if (closed) {
                return;
            }
            closed = true;
            u = new Update(fin.toString(), draft, true, reason, message);
        }
        listener.accept(u);
        ended.complete(u);
    }

    static String join(String a, String b) {
        if (a.isEmpty()) {
            return b;
        }
        return b.isEmpty() ? a : a + " " + b;
    }

    /** The RMS of each 20 ms frame. */
    static double[] frames(byte[] pcm, int from, int to) {
        int n = (to - from) / FRAME_BYTES;
        double[] rms = new double[n];
        for (int f = 0; f < n; f++) {
            long sum = 0;
            int at = from + f * FRAME_BYTES;
            for (int i = at; i + 1 < at + FRAME_BYTES; i += 2) {
                int s = (short) ((pcm[i] & 0xff) | (pcm[i + 1] << 8));
                sum += (long) s * s;
            }
            rms[f] = Math.sqrt(sum / (FRAME_BYTES / 2.0));
        }
        return rms;
    }

    /** Whether the audio has speech: at least three frames (60 ms) above the quiet floor. */
    static boolean speech(byte[] pcm, int from, int to) {
        int loudFrames = 0;
        for (double r : frames(pcm, from, to)) {
            if (r >= QUIET_FLOOR && ++loudFrames >= 3) {
                return true;
            }
        }
        return false;
    }

    /**
     * Where to cut the tail into final text, in bytes, or -1: the middle of the last pause (a run of quiet frames at least
     * {@code pauseMs} long, after speech, at least {@code minSegmentMs} in); else, once the tail reaches
     * {@code maxSegmentMs}, the middle of its quietest 200 ms after the first 40%.
     */
    static int cut(byte[] pcm, Tuning t) {
        double[] rms = frames(pcm, 0, pcm.length);
        if (rms.length == 0) {
            return -1;
        }
        double peak = 0;
        for (double r : rms) {
            peak = Math.max(peak, r);
        }
        double quiet = Math.max(QUIET_FLOOR, peak * QUIET_SHARE);
        int pauseFrames = Math.max(1, t.pauseMs() / 20);
        int minFrames = t.minSegmentMs() / 20;
        int best = -1;
        boolean spoke = false;
        int runStart = -1;
        for (int f = 0; f <= rms.length; f++) {
            boolean q = f < rms.length && rms[f] < quiet;
            if (q) {
                if (runStart < 0) {
                    runStart = f;
                }
                continue;
            }
            if (runStart >= 0 && spoke && f - runStart >= pauseFrames) {
                int mid = runStart + pauseFrames / 2;
                if (mid >= minFrames) {
                    best = mid;
                }
            }
            runStart = -1;
            if (f < rms.length) {
                spoke = true;
            }
        }
        if (best > 0) {
            return best * FRAME_BYTES;
        }
        int maxFrames = t.maxSegmentMs() / 20;
        if (rms.length < maxFrames) {
            return -1;
        }
        int win = 10;
        int from = rms.length * 2 / 5;
        int quietest = -1;
        double low = Double.MAX_VALUE;
        for (int f = from; f + win <= rms.length; f++) {
            double sum = 0;
            for (int i = f; i < f + win; i++) {
                sum += rms[i];
            }
            if (sum < low) {
                low = sum;
                quietest = f;
            }
        }
        return quietest < 0 ? -1 : (quietest + win / 2) * FRAME_BYTES;
    }
}
