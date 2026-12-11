package dev.jharness.cli;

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

import com.fasterxml.jackson.databind.node.ObjectNode;

import dev.jharness.events.Json;
import dev.jharness.net.models.LocalModel;
import dev.jharness.net.models.LocalModels;
import dev.jharness.process.ChildSandbox;
import dev.jharness.process.Executable;
import dev.jharness.process.ProcessResult;
import dev.jharness.process.ProcessRunner;

/**
 * Spec 111, D-145: dictation on the prompt. Ctrl+G starts recording, Ctrl+G again stops it, and local whisper.cpp turns
 * the speech into text, which goes into the prompt at the cursor; Esc cancels. Nothing is sent on its own and the audio
 * never leaves the machine. Recording and transcribing run on their own threads, so the prompt stays live.
 */
final class Dictation {

    static final String WHISPER = "whisper-cli";
    static final LocalModel MODEL = LocalModels.WHISPER_BASE_EN;
    static final Duration TRANSCRIBE_TIMEOUT = Duration.ofMinutes(3);

    enum State { IDLE, RECORDING, TRANSCRIBING }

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
    /** Bumped by every start and cancel, so a cancelled transcription's text is dropped. */
    private long generation;
    java.util.function.LongSupplier clock = System::currentTimeMillis;
    /** Tests run the work on their own thread. */
    Consumer<Runnable> worker = r -> Thread.ofPlatform().name("jharness-dictation").daemon(true).start(r);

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
        if (r != null) {
            worker.accept(r::cancel);
        }
        host.publish("dictation.failed", Json.object().put("reason", "cancelled"));
        host.notice("▸ dictation cancelled");
        host.redraw();
        return true;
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
                }
                fail(e.reason, e.getMessage());
            }
        });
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
        long gen = generation;
        state = State.TRANSCRIBING;
        since = clock.getAsLong();
        host.redraw();
        worker.accept(() -> transcribe(r, gen));
    }

    private void transcribe(Recorder r, long gen) {
        long t0 = clock.getAsLong();
        String text;
        double seconds;
        try {
            byte[] pcm = stopSafely(r);
            seconds = Wav.seconds(pcm.length, Recorder.RATE, Recorder.CHANNELS);
            if (seconds < 0.3) {
                throw new DictationException("too-short", "nothing recorded");
            }
            if (silent(pcm)) {
                throw new DictationException("silence", "only silence was recorded; on macOS, check that the terminal may use the microphone"
                        + " (System Settings → Privacy & Security → Microphone)");
            }
            text = whisper(pcm);
            if (text.isEmpty()) {
                throw new DictationException("no-speech", "no speech was heard");
            }
        } catch (DictationException e) {
            synchronized (this) {
                if (gen != generation) {
                    return;
                }
                state = State.IDLE;
            }
            fail(e.reason, e.getMessage());
            return;
        }
        synchronized (this) {
            if (gen != generation) {
                return;
            }
            state = State.IDLE;
        }
        host.insert(text);
        host.publish("dictation.completed", Json.object().put("audioSeconds", Math.round(seconds * 10) / 10.0)
                .put("chars", text.length()).put("durationMs", clock.getAsLong() - t0));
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
    static String transcribe(Optional<Executable> whisper, Optional<Path> model, Path tmp, ProcessRunner runner, byte[] pcm)
            throws DictationException {
        Path dir = null;
        try {
            dir = Files.createTempDirectory(tmp, "dictation-", PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")));
            Path wav = Files.createFile(dir.resolve("speech.wav"), PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
            Files.write(wav, Wav.of(pcm, Recorder.RATE, Recorder.CHANNELS));
            Executable exe = whisper.orElseThrow(() -> new DictationException("no-whisper", WHISPER + " went away"));
            Path m = model.orElseThrow(() -> new DictationException("no-model", MODEL.name() + " went away"));
            ProcessResult res = runner.run(exe, args(m, wav), dir, TRANSCRIBE_TIMEOUT, Map.of(), ChildSandbox.Grants.NONE);
            if (res.exitCode() != 0) {
                throw new DictationException("whisper-failed", WHISPER + " failed (exit " + res.exitCode() + "): " + lastLine(res.output()));
            }
            // Spec 112: the transcript is read from the file whisper-cli writes, never from its output, where its own log
            // lines (and OpenMP's warnings) would land in the prompt.
            Path txt = dir.resolve("speech.txt");
            if (!Files.isRegularFile(txt)) {
                throw new DictationException("whisper-failed", WHISPER + " wrote no transcript: " + lastLine(res.output()));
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
            return new DictationException("no-whisper", "dictation needs whisper.cpp's whisper-cli on PATH: brew install whisper-cpp on macOS; on Linux, build it"
                    + " (github.com/ggml-org/whisper.cpp) and put build/bin/whisper-cli on PATH");
        }
        if (model.isEmpty()) {
            return new DictationException("no-model", "dictation needs the Whisper model: jharness models pull " + MODEL.name() + " (" + MODEL.bytes() / 1_000_000 + " MB)");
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
        return List.of("-m", model.toString(), "-f", wav.toString(), "-l", "en", "-nt", "-np", "-ng", "-otxt", "-of", base);
    }

    /** The transcript from whisper-cli's output: its text lines joined, without markers such as {@code [BLANK_AUDIO]}. */
    static String text(String output) {
        StringBuilder b = new StringBuilder();
        for (String line : output.split("\\R")) {
            String t = line.replaceAll("\\[[A-Z_ ]+\\]|\\((?:[a-z ]+)\\)", "").strip();
            if (t.isEmpty() || line.startsWith("whisper_") || line.startsWith("main:") || line.startsWith("system_info")) {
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
            line = dot + " recording" + sep + time + sep + "Ctrl+G stops" + sep + "Esc cancels";
        } else {
            String[] frames = unicode ? WaitingLine.FRAMES : WaitingLine.ASCII_FRAMES;
            line = frames[(int) Math.floorMod(frame, (long) frames.length)] + " transcribing" + sep + time + sep + "Esc cancels";
        }
        int max = Math.max(1, width - 1);
        return line.length() <= max ? line : line.substring(0, Math.max(0, max - 1)) + (unicode ? "…" : ".");
    }
}
