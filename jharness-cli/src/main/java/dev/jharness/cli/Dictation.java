package dev.jharness.cli;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import dev.jharness.net.models.LocalModel;
import dev.jharness.net.models.LocalModels;
import dev.jharness.process.ChildSandbox;
import dev.jharness.process.Executable;
import dev.jharness.process.ProcessResult;
import dev.jharness.process.ProcessRunner;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Consumer;
import java.util.function.Supplier;

/**
 * Spec 111, D-145: dictation on the prompt. Ctrl+G (or {@code ui.dictationKey}, spec 147) starts recording, the key again
 * stops it, and local whisper.cpp turns the speech into text, which goes into the prompt at the cursor; Esc cancels.
 * Nothing is sent on its own and the audio never leaves the machine. Spec 147: while it records, a {@link LiveTranscriber}
 * fed from the recorder shows the text under dictation's line. Recording and transcribing run on their own threads, so the
 * prompt stays live.
 */
final class Dictation {

    static final String WHISPER = "whisper-cli";
    static final LocalModel MODEL = LocalModels.WHISPER_BASE_EN;
    static final Duration TRANSCRIBE_TIMEOUT = Duration.ofMinutes(3);

    enum State {
        IDLE,
        RECORDING,
        TRANSCRIBING
    }

    /** What dictation needs from the session and the screen; tests give their own. */
    interface Host {
        /** {@code whisper-cli} on {@code PATH}, outside the workspace. */
        Optional<Executable> whisper();

        /** The model file, or empty when it isn't downloaded. */
        Optional<Path> model();

        /** A private folder the sandboxed whisper-cli can read. */
        Path tmp();

        ProcessRunner runner();

        void publish(String type, ObjectNode body);

        /** A line above the prompt. */
        void notice(String text);

        /** Puts text into the prompt at the cursor. */
        void insert(String text);

        /** The status area changed. */
        void redraw();
    }

    /** The TUI's host: the session's runner, model store and temporary folder; the screen's notices and prompt. */
    static Host forTui(Tui tui, dev.jharness.agent.Session session) {
        var store = new dev.jharness.net.models.ModelStore(dev.jharness.net.models.ModelStore.folder(session.home()));
        Path ws = session.workspace().root();
        return new Host() {
            @Override
            public Optional<Executable> whisper() {
                return dev.jharness.process.Executables.resolve(WHISPER, ws);
            }

            @Override
            public Optional<Path> model() {
                return store.present(MODEL) ? Optional.of(store.path(MODEL)) : Optional.empty();
            }

            @Override
            public Path tmp() {
                return session.childTmp();
            }

            @Override
            public ProcessRunner runner() {
                return session.dictationRunner();
            }

            @Override
            public void publish(String type, ObjectNode body) {
                session.bus().publish(new dev.jharness.events.Origin("dictation", 0), type, body);
            }

            @Override
            public void notice(String text) {
                tui.screen.dictationNotice(text);
            }

            @Override
            public void insert(String text) {
                tui.keys.insertDictated(text);
            }

            @Override
            public void redraw() {
                tui.screen.redrawRows();
            }
        };
    }

    private final Host host;
    private final Supplier<Recorder> recorders;
    private volatile State state = State.IDLE;
    private volatile long since;
    private Recorder recorder;
    /** Spec 147: the recording's live text, fed from the recorder as it records. */
    private volatile Feed feed;
    /** The live text shown under dictation's line, or null. */
    private volatile LiveTranscriber.Update preview;
    /** Bumped by every start and cancel, so a cancelled transcription's text is dropped. */
    private long generation;

    java.util.function.LongSupplier clock = System::currentTimeMillis;
    /** Tests run the work on their own thread. */
    Consumer<Runnable> worker =
            r -> Thread.ofPlatform().name("jharness-dictation").daemon(true).start(r);
    /** Spec 147: a live transcriber for a recording, given its listener; tests give canned text. */
    java.util.function.Function<Consumer<LiveTranscriber.Update>, LiveTranscriber> transcribers =
            listener -> new LiveTranscriber(this::whisper, listener);
    /** Spec 147: the key's name in the hints, {@code ui.dictationKey}. */
    volatile String keyName = DictationKey.DEFAULT;

    Dictation(Host host, Supplier<Recorder> recorders) {
        this.host = host;
        this.recorders = recorders;
    }

    State state() {
        return state;
    }

    boolean active() {
        return state != State.IDLE;
    }

    /** Spec 147: the live text while dictation is on: final text and the draft tail; null when there is none. */
    LiveTranscriber.Update preview() {
        LiveTranscriber.Update u = preview;
        return state == State.IDLE || u == null || u.text().isEmpty() ? null : u;
    }

    /**
     * Spec 147: feeds the recorder's blocks into the live transcriber while it records. At the stop, whatever the recorder
     * kept that didn't come through as a block goes in too, so the last pass has all of it.
     */
    private static final class Feed {
        final LiveTranscriber live;
        private long fed;
        private boolean open = true;

        Feed(LiveTranscriber live) {
            this.live = live;
        }

        synchronized void accept(byte[] block) {
            if (!open) {
                return;
            }
            try {
                live.append(block);
                fed += block.length;
            } catch (IllegalStateException e) {
                // The transcriber ended (a failure, or Esc); the rest isn't needed.
                open = false;
            }
        }

        synchronized void close(byte[] all) {
            if (open && all.length > fed) {
                try {
                    live.append(java.util.Arrays.copyOfRange(all, (int) fed, all.length));
                } catch (IllegalStateException e) {
                    // As above.
                }
            }
            open = false;
        }
    }

    /** Ctrl+G: start, or stop and transcribe. Returns at once. */
    synchronized void toggle() {
        switch (state) {
            case IDLE -> start();
            case RECORDING -> stopAndTranscribe();
            case TRANSCRIBING -> {
                // Already on its way; Esc cancels.
            }
        }
    }

    /** Esc: true when dictation was on and is now cancelled; false leaves Esc to its other job. */
    synchronized boolean cancel() {
        if (state == State.IDLE) {
            return false;
        }
        generation++;
        Recorder r = recorder;
        recorder = null;
        state = State.IDLE;
        dropLive();
        if (r != null) {
            worker.accept(r::cancel);
        }
        host.publish("dictation.failed", Json.object().put("reason", "cancelled"));
        host.notice("▸ dictation cancelled");
        host.redraw();
        return true;
    }

    /** Ends the live text: a running pass is stopped, and the preview goes. */
    private void dropLive() {
        Feed f = feed;
        feed = null;
        preview = null;
        if (f != null) {
            f.live.cancel();
        }
    }

    private void start() {
        // Checked first, so nothing records that can't be turned into text.
        DictationException missing = missing(host.whisper(), host.model());
        if (missing != null) {
            fail(missing.reason, missing.getMessage());
            return;
        }
        long gen = ++generation;
        Recorder r = recorders.get();
        recorder = r;
        Feed[] mine = new Feed[1];
        Feed f = new Feed(transcribers.apply(u -> onUpdate(mine[0], u)));
        mine[0] = f;
        feed = f;
        preview = null;
        r.listen(f::accept);
        state = State.RECORDING;
        since = clock.getAsLong();
        host.redraw();
        worker.accept(() -> {
            try {
                startSafely(r);
                synchronized (this) {
                    if (gen != generation) {
                        // Esc came while the device was opening.
                        r.cancel();
                        return;
                    }
                }
                host.publish("dictation.started", Json.object());
                worker.accept(() -> watchLimit(r, gen));
            } catch (DictationException e) {
                synchronized (this) {
                    if (gen != generation) {
                        return;
                    }
                    recorder = null;
                    state = State.IDLE;
                    dropLive();
                }
                fail(e.reason, e.getMessage());
            }
        });
    }

    /**
     * Spec 147: a live pass's text, from the transcriber's thread: shown under dictation's line. A pass that failed while
     * recording (whisper-cli broke) ends the dictation with its message, as a failed transcription did before.
     */
    private void onUpdate(Feed f, LiveTranscriber.Update u) {
        if (f == null || feed != f) {
            return;
        }
        if (!u.done()) {
            preview = u;
            host.redraw();
            return;
        }
        if (!u.failed() || u.reason().equals("cancelled")) {
            // The last pass: the stop inserts it.
            return;
        }
        Recorder r;
        synchronized (this) {
            if (feed != f || state != State.RECORDING) {
                return;
            }
            generation++;
            r = recorder;
            recorder = null;
            state = State.IDLE;
            feed = null;
            preview = null;
        }
        if (r != null) {
            worker.accept(r::cancel);
        }
        fail(u.reason(), u.message());
    }

    /** Stops by itself after {@link Recorder#MAX_SECONDS}, or when the device goes. */
    private void watchLimit(Recorder r, long gen) {
        while (true) {
            synchronized (this) {
                if (gen != generation || state != State.RECORDING) {
                    return;
                }
                if (r.ended() || clock.getAsLong() - since >= Recorder.MAX_SECONDS * 1000L) {
                    stopAndTranscribe();
                    return;
                }
            }
            try {
                // real time: polls the recording's length while it lasts
                Thread.sleep(200);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
    }

    private void stopAndTranscribe() {
        Recorder r = recorder;
        recorder = null;
        Feed f = feed;
        long gen = generation;
        state = State.TRANSCRIBING;
        since = clock.getAsLong();
        host.redraw();
        worker.accept(() -> transcribe(r, f, gen));
    }

    /**
     * After the stop: the rest of the audio goes to the live transcriber, whose last pass gives the whole text (spec 147);
     * an unchanged tail keeps its draft. The text replaces the preview at the prompt's cursor.
     */
    private void transcribe(Recorder r, Feed f, long gen) {
        long t0 = clock.getAsLong();
        String text;
        double seconds;
        try {
            byte[] pcm = stopSafely(r);
            f.close(pcm);
            seconds = Wav.seconds(pcm.length, Recorder.RATE, Recorder.CHANNELS);
            if (seconds < 0.3) {
                throw new DictationException("too-short", "nothing recorded");
            }
            if (silent(pcm)) {
                throw new DictationException(
                        "silence",
                        "only silence was recorded; on macOS, check that the terminal may use the microphone"
                                + " (System Settings → Privacy & Security → Microphone)");
            }
            LiveTranscriber.Update u = f.live.finish(TRANSCRIBE_TIMEOUT);
            if (u.failed()) {
                if (u.reason().equals("cancelled")) {
                    return;
                }
                throw switch (u.reason()) {
                    case "silence", "no-speech" -> new DictationException("no-speech", "no speech was heard");
                    case "too-short" -> new DictationException("too-short", "nothing recorded");
                    default -> new DictationException(u.reason(), u.message());
                };
            }
            text = u.finalText();
            if (text.isEmpty()) {
                throw new DictationException("no-speech", "no speech was heard");
            }
        } catch (DictationException e) {
            synchronized (this) {
                if (gen != generation) {
                    return;
                }
                state = State.IDLE;
                dropLive();
            }
            fail(e.reason, e.getMessage());
            return;
        }
        synchronized (this) {
            if (gen != generation) {
                return;
            }
            state = State.IDLE;
            feed = null;
            preview = null;
        }
        host.insert(text);
        host.publish(
                "dictation.completed",
                Json.object()
                        .put("audioSeconds", Math.round(seconds * 10) / 10.0)
                        .put("chars", text.length())
                        .put("durationMs", clock.getAsLong() - t0));
        host.redraw();
    }

    /** A recorder's unexpected failure, such as a missing native feature, is a notice rather than a crash. */
    private static void startSafely(Recorder r) throws DictationException {
        try {
            r.start();
        } catch (RuntimeException e) {
            throw new DictationException("no-device", "recording failed: " + e);
        } catch (Error e) {
            if (e instanceof VirtualMachineError) {
                throw e;
            }
            throw new DictationException("no-device", "recording failed: " + e);
        }
    }

    private static byte[] stopSafely(Recorder r) throws DictationException {
        try {
            return r.stop();
        } catch (RuntimeException e) {
            throw new DictationException("device-lost", "recording failed: " + e);
        }
    }

    private String whisper(byte[] pcm) throws DictationException {
        return transcribe(host.whisper(), host.model(), host.tmp(), host.runner(), pcm);
    }

    /**
     * Runs {@code whisper-cli} once on 16 kHz mono 16-bit PCM and returns its transcript (spec 111; spec 145's live passes
     * use it too). The audio goes into a WAV file (0600) in a private folder (0700) under {@code tmp}, deleted afterwards.
     */
    static String transcribe(
            Optional<Executable> whisper, Optional<Path> model, Path tmp, ProcessRunner runner, byte[] pcm)
            throws DictationException {
        Path dir = null;
        try {
            dir = Files.createTempDirectory(
                    tmp,
                    "dictation-",
                    PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")));
            Path wav = Files.createFile(
                    dir.resolve("speech.wav"),
                    PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
            Files.write(wav, Wav.of(pcm, Recorder.RATE, Recorder.CHANNELS));
            Executable exe = whisper.orElseThrow(() -> new DictationException("no-whisper", WHISPER + " went away"));
            Path m = model.orElseThrow(() -> new DictationException("no-model", MODEL.name() + " went away"));
            ProcessResult res =
                    runner.run(exe, args(m, wav), dir, TRANSCRIBE_TIMEOUT, Map.of(), ChildSandbox.Grants.NONE);
            if (res.exitCode() != 0) {
                throw new DictationException(
                        "whisper-failed", WHISPER + " failed (exit " + res.exitCode() + "): " + lastLine(res.output()));
            }
            // Spec 112: the transcript is read from the file whisper-cli writes, never from its output, where its own
            // log
            // lines (and OpenMP's warnings) would land in the prompt.
            Path txt = dir.resolve("speech.txt");
            if (!Files.isRegularFile(txt)) {
                throw new DictationException(
                        "whisper-failed", WHISPER + " wrote no transcript: " + lastLine(res.output()));
            }
            return text(Files.readString(txt));
        } catch (IOException | RuntimeException e) {
            throw new DictationException("whisper-failed", WHISPER + " couldn't run: " + e.getMessage());
        } finally {
            if (dir != null) {
                deleteQuietly(dir);
            }
        }
    }

    /** The reason and message when whisper-cli or the model is missing, or null when both are there (spec 111, AC-05). */
    static DictationException missing(Optional<Executable> whisper, Optional<Path> model) {
        if (whisper.isEmpty()) {
            return new DictationException(
                    "no-whisper",
                    "dictation needs whisper.cpp's whisper-cli on PATH: brew install whisper-cpp on macOS; on Linux, build it"
                            + " (github.com/ggml-org/whisper.cpp) and put build/bin/whisper-cli on PATH");
        }
        if (model.isEmpty()) {
            return new DictationException(
                    "no-model",
                    "dictation needs the Whisper model: jharness models pull " + MODEL.name() + " ("
                            + MODEL.bytes() / 1_000_000 + " MB)");
        }
        return null;
    }

    /**
     * whisper-cli's arguments: the model, the audio, English, plain text without timestamps or progress, on the CPU (the
     * GPU needs services the sandbox doesn't open, and base.en is fast enough without it), and the transcript written to
     * a text file next to the audio ({@code speech.txt} for {@code speech.wav}).
     */
    static List<String> args(Path model, Path wav) {
        String base = wav.toString().replaceFirst("\\.wav$", "");
        return List.of(
                "-m", model.toString(), "-f", wav.toString(), "-l", "en", "-nt", "-np", "-ng", "-otxt", "-of", base);
    }

    /** The transcript from whisper-cli's output: its text lines joined, without markers such as {@code [BLANK_AUDIO]}. */
    static String text(String output) {
        StringBuilder b = new StringBuilder();
        for (String line : output.split("\\R")) {
            String t = line.replaceAll("\\[[A-Z_ ]+\\]|\\((?:[a-z ]+)\\)", "").strip();
            if (t.isEmpty()
                    || line.startsWith("whisper_")
                    || line.startsWith("main:")
                    || line.startsWith("system_info")) {
                continue;
            }
            b.append(b.isEmpty() ? "" : " ").append(t);
        }
        return b.toString().replaceAll("\\s+", " ").strip();
    }

    /** Whether the loudest sample is below about -60 dBFS: what macOS gives when the terminal may not use the microphone. */
    static boolean silent(byte[] pcm) {
        int max = 0;
        for (int i = 0; i + 1 < pcm.length; i += 2) {
            int s = (short) ((pcm[i] & 0xff) | (pcm[i + 1] << 8));
            max = Math.max(max, Math.abs(s));
        }
        return max < 33;
    }

    private static String lastLine(String output) {
        String[] lines = output.strip().split("\\R");
        return lines.length == 0 ? "" : lines[lines.length - 1];
    }

    private static void deleteQuietly(Path dir) {
        try (var files = Files.walk(dir)) {
            files.sorted(java.util.Comparator.reverseOrder()).forEach(p -> {
                try {
                    Files.deleteIfExists(p);
                } catch (IOException e) {
                    // The session's temporary folder goes with the session.
                }
            });
        } catch (IOException e) {
            // As above.
        }
    }

    private void fail(String reason, String message) {
        host.publish("dictation.failed", Json.object().put("reason", reason));
        host.notice("▸ dictation: " + message);
        host.redraw();
    }

    /** Spec 147: one row of live text; {@code text} up to {@code split} is final, the rest is the draft, shown dimmed. */
    record PreviewRow(String text, int split) {}

    /** Spec 147: how many rows the live text may take in a window this many rows high: 3, 1 under 16 rows, none under 8. */
    static int previewRoom(int rows) {
        return rows < 8 ? 0 : rows < 16 ? 1 : 3;
    }

    /**
     * Spec 147: the live text as rows of at most {@code width - 1} characters, wrapped at spaces, the last {@code room}
     * of them. When earlier rows don't fit, the first shown row starts with an ellipsis. Empty when there is no text.
     */
    static List<PreviewRow> previewRows(String fin, String draft, int width, int room, boolean unicode) {
        String f = fin.strip().replaceAll("\\s+", " ");
        String d = draft.strip().replaceAll("\\s+", " ");
        String text = LiveTranscriber.join(f, d);
        if (text.isEmpty() || room <= 0) {
            return List.of();
        }
        int split = f.length();
        int max = Math.max(1, width - 1);
        List<int[]> spans = new java.util.ArrayList<>();
        int at = 0;
        while (at < text.length()) {
            int end = Math.min(text.length(), at + max);
            if (end < text.length()) {
                int space = text.lastIndexOf(' ', end);
                if (space > at) {
                    end = space;
                }
            }
            spans.add(new int[] {at, end});
            at = end;
            while (at < text.length() && text.charAt(at) == ' ') {
                at++;
            }
        }
        boolean cut = spans.size() > room;
        List<int[]> shown = cut ? spans.subList(spans.size() - room, spans.size()) : spans;
        List<PreviewRow> out = new java.util.ArrayList<>();
        String more = unicode ? "…" : "...";
        for (int i = 0; i < shown.size(); i++) {
            int a = shown.get(i)[0];
            int b = shown.get(i)[1];
            String row = text.substring(a, b);
            int sp = Math.clamp(split - a, 0, row.length());
            if (i == 0 && cut) {
                int drop = Math.min(row.length(), Math.max(0, more.length() + row.length() - max));
                row = more + row.substring(drop);
                sp = Math.clamp(sp - drop, 0, row.length() - more.length()) + more.length();
                if (split <= a + drop) {
                    // The row is all draft: the ellipsis goes with it.
                    sp = 0;
                }
            }
            out.add(new PreviewRow(row, sp));
        }
        return out;
    }

    /**
     * The status-area line while dictation is on, or null: {@code ● recording · 4s · Ctrl+G stops · Esc cancels}, then
     * {@code ⠹ transcribing · 2s · Esc cancels}.
     */
    String render(long frame, boolean unicode, int width) {
        State s = state;
        if (s == State.IDLE) {
            return null;
        }
        String sep = unicode ? " · " : " - ";
        String time = StatusState.elapsed(Math.max(0, (clock.getAsLong() - since) / 1000));
        String line;
        if (s == State.RECORDING) {
            // The dot blinks: on for four frames, off for four.
            String dot = Math.floorMod(frame, 8L) < 4 ? (unicode ? "●" : "*") : " ";
            line = dot + " recording" + sep + time + sep + keyName + " stops" + sep + "Esc cancels";
        } else {
            String[] frames = unicode ? WaitingLine.FRAMES : WaitingLine.ASCII_FRAMES;
            line = frames[(int) Math.floorMod(frame, (long) frames.length)] + " transcribing" + sep + time + sep
                    + "Esc cancels";
        }
        int max = Math.max(1, width - 1);
        return line.length() <= max ? line : line.substring(0, Math.max(0, max - 1)) + (unicode ? "…" : ".");
    }
}
