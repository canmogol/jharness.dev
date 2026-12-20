package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.agent.Session;
import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.process.Executable;
import dev.jharness.process.ProcessRunner;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BooleanSupplier;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.ExternalTerminal;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 147: the terminal's live text on a live TUI. A fake recorder hands on PCM as the test feeds it and canned text
 * stands in for whisper-cli; the preview shows under dictation's line, the stop puts the whole text into the prompt
 * without sending it, Esc clears it, and a resize while recording keeps it going.
 */
@org.junit.jupiter.api.Timeout(value = 60, threadMode = org.junit.jupiter.api.Timeout.ThreadMode.SEPARATE_THREAD)
class TuiDictationTest {

    @TempDir
    Path tmp;

    final ByteArrayOutputStream screen = new ByteArrayOutputStream();
    final Tui[] tui = new Tui[1];
    final DictationLiveTest.StreamingRecorder recorder = new DictationLiveTest.StreamingRecorder();
    final ExecutorService passes = Executors.newSingleThreadExecutor();
    Keys input;
    Terminal terminal;

    @AfterEach
    void after() {
        passes.shutdownNow();
        if (input != null) {
            input.check();
        }
    }

    /** Canned text as in {@link DictationLiveTest}: loud audio is "hello" (then "hello world"), quieter is "again". */
    static String canned(byte[] pcm) {
        int max = 0;
        for (int i = 0; i + 1 < pcm.length; i += 2) {
            max = Math.max(max, Math.abs((short) ((pcm[i] & 0xff) | (pcm[i + 1] << 8))));
        }
        if (max > 6000) {
            return pcm.length >= LiveTranscriber.BYTES_PER_SECOND ? "hello world" : "hello";
        }
        return max > 2500 ? "again" : "";
    }

    private Tui live(int cols, int rows, Object... keys) throws Exception {
        var raw = new org.jline.terminal.Attributes();
        raw.setInputFlag(org.jline.terminal.Attributes.InputFlag.ICRNL, false);
        terminal = new ExternalTerminal(
                null,
                "test",
                "xterm-256color",
                input = new Keys(keys),
                screen,
                StandardCharsets.UTF_8,
                Terminal.SignalHandler.SIG_DFL,
                false,
                raw,
                org.jline.terminal.Size.of(cols, rows));
        Tui t = new Tui(terminal, null, java.util.Map.of());
        t.newDictation = host -> {
            Dictation d = new Dictation(new Present(host), () -> recorder);
            // A fixed clock: a pass is always due, so each fed block gets one however long the redraw took.
            d.transcribers = listener -> new LiveTranscriber(
                    TuiDictationTest::canned,
                    new LiveTranscriber.Tuning(0, 600, 25_000, 1_000),
                    () -> 0L,
                    passes,
                    listener);
            return d;
        };
        tui[0] = t;
        return t;
    }

    /** The TUI's own host, with whisper-cli and the model present. */
    private final class Present implements Dictation.Host {
        private final Dictation.Host host;

        Present(Dictation.Host host) {
            this.host = host;
        }

        @Override
        public Optional<Executable> whisper() {
            return dev.jharness.process.Executables.resolve("true", "/usr/bin:/bin", tmp);
        }

        @Override
        public Optional<Path> model() {
            return Optional.of(tmp.resolve("ggml-base.en.bin"));
        }

        @Override
        public Path tmp() {
            return host.tmp();
        }

        @Override
        public ProcessRunner runner() {
            throw new AssertionError("canned text only");
        }

        @Override
        public void publish(String type, ObjectNode body) {
            host.publish(type, body);
        }

        @Override
        public void notice(String text) {
            host.notice(text);
        }

        @Override
        public void insert(String text) {
            host.insert(text);
        }

        @Override
        public void redraw() {
            host.redraw();
        }
    }

    private String screen() {
        return screen.toString(StandardCharsets.UTF_8);
    }

    private BooleanSupplier shows(String text) {
        return () -> screen().contains(text);
    }

    private BooleanSupplier ready() {
        BooleanSupplier pause = Keys.pause(300);
        return () -> pause.getAsBoolean() && tui[0] != null && tui[0].reading() && tui[0].dictation != null;
    }

    // Read as a step among the keys, so it stays a method.
    @SuppressWarnings("UnnecessaryLambda")
    private BooleanSupplier recording() {
        return () -> tui[0].dictation.state() == Dictation.State.RECORDING;
    }

    // Read as a step among the keys, so it stays a method.
    @SuppressWarnings("UnnecessaryLambda")
    private BooleanSupplier idle() {
        return () -> tui[0].dictation.state() == Dictation.State.IDLE;
    }

    /** Feeds audio, then waits for the passes it starts to finish. */
    private BooleanSupplier feed(byte[] pcm) {
        boolean[] done = {false};
        return () -> {
            if (!done[0]) {
                recorder.feed(pcm);
                done[0] = true;
            }
            try {
                passes.submit(() -> {}).get();
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
            return true;
        };
    }

    /** The prompt holds this text, not sent. */
    private BooleanSupplier typed(String text) {
        return () -> tui[0].reader.getBuffer().toString().equals(text);
    }

    private BooleanSupplier preview(String draft) {
        return () -> {
            LiveTranscriber.Update u = tui[0].dictation.preview();
            return u != null && u.draft().equals(draft);
        };
    }

    private BooleanSupplier resize(int cols, int rows) {
        return () -> {
            terminal.setSize(org.jline.terminal.Size.of(cols, rows));
            terminal.raise(Terminal.Signal.WINCH);
            return true;
        };
    }

    private Session open(String name, String settings, String... replies) throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-" + name));
        return Session.open(
                tmp.resolve("home-" + name),
                ws,
                Settings.parse(settings, "t"),
                Session.Access.prompter(tui[0].prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    private static List<String> prompts(Path log) throws Exception {
        return SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("turn.started")
                        && e.get("agent").asText().equals("main"))
                .map(e -> e.get("prompt").asText())
                .toList();
    }

    private static List<JsonNode> ofType(Path log, String type) throws Exception {
        return SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals(type))
                .toList();
    }

    @Test
    void liveTextShowsWhileRecordingAndTheStopInsertsItUnsent() throws Exception {
        byte[] loud = DictationLiveTest.tone(0.6, 8000);
        live(
                120,
                30,
                ready(),
                "typed ",
                "\u0007",
                recording(),
                feed(loud),
                preview("hello"),
                shows("hello"),
                feed(loud),
                preview("hello world"),
                feed(new byte[LiveTranscriber.BYTES_PER_SECOND * 8 / 10]),
                feed(DictationLiveTest.tone(1.0, 4000)),
                preview("again"),
                shows("again"),
                "and more",
                "\u0007",
                idle(),
                typed("typed and more hello world again"),
                Keys.pause(300),
                "\r",
                shows("Got it."),
                Keys.pause(300),
                "/exit\r");
        Path log;
        try (Session s = open("live", "{}", "Got it.")) {
            log = s.logPath();
            tui[0].run(s);
        }
        String sc = screen();
        assertTrue(
                sc.matches("(?s).*\u001b\\[[0-9;]*\\b2m(\u001b\\[[0-9;]*m)* ?again.*"), "the draft is dimmed: " + sc);
        assertTrue(sc.contains("Ctrl+G stops"), sc);
        assertEquals(
                List.of("typed and more hello world again"),
                prompts(log),
                "sent only with Enter, the text at the cursor");
        assertEquals(1, ofType(log, "dictation.completed").size());
        assertFalse(ofType(log, "dictation.completed").getFirst().toString().contains("hello"), "no text in the event");
    }

    @Test
    void escClearsThePreviewAndThePromptKeepsWhatWasTyped() throws Exception {
        live(
                120,
                30,
                ready(),
                "\u0007",
                recording(),
                feed(DictationLiveTest.tone(0.6, 8000)),
                preview("hello"),
                "\u001b",
                idle(),
                shows("dictation cancelled"),
                Keys.pause(300),
                "ok\r",
                shows("Fine."),
                Keys.pause(300),
                "/exit\r");
        Path log;
        try (Session s = open("esc", "{}", "Fine.")) {
            log = s.logPath();
            tui[0].run(s);
        }
        assertNull(tui[0].dictation.preview());
        assertEquals(List.of("ok"), prompts(log), "nothing of the preview went into the prompt");
        assertEquals(
                "cancelled",
                ofType(log, "dictation.failed").getLast().get("reason").asText());
    }

    /**
     * Esc's widget runs under JLine's lock, while a live pass or a frame may be drawing the rows, which holds the rows lock
     * and waits for JLine's. Here a draw holds the rows lock while Esc comes: the cancel must not wait for it, so the prompt
     * takes the next key while the lock is still held. Before the fix the prompt hung until the draw let go (in CI, forever).
     */
    @Test
    void escWhileTheRowsAreBeingDrawnNeverBlocksThePrompt() throws Exception {
        java.util.concurrent.CountDownLatch holding = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.atomic.AtomicBoolean held = new java.util.concurrent.atomic.AtomicBoolean();
        boolean[] typedWhileHeld = {false};
        BooleanSupplier holdRows = () -> {
            Thread.ofPlatform().daemon().start(() -> {
                synchronized (tui[0].screen.rowsLock()) {
                    held.set(true);
                    holding.countDown();
                    try {
                        // Bounded, so a regression fails the assertion below instead of hanging the build.
                        boolean _ = release.await(5, java.util.concurrent.TimeUnit.SECONDS);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                    }
                    held.set(false);
                }
            });
            try {
                return holding.await(5, java.util.concurrent.TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return false;
            }
        };
        BooleanSupplier note = () -> {
            typedWhileHeld[0] = held.get();
            release.countDown();
            return true;
        };
        live(
                120,
                30,
                ready(),
                "\u0007",
                recording(),
                feed(DictationLiveTest.tone(0.6, 8000)),
                preview("hello"),
                holdRows,
                "\u001b",
                idle(),
                "x",
                typed("x"),
                note,
                "\u0015",
                Keys.pause(300),
                "/exit\r");
        try (Session s = open("esc-drawing", "{}")) {
            tui[0].run(s);
        }
        assertTrue(typedWhileHeld[0], "the prompt took a key after Esc while a draw held the rows lock");
        assertNull(tui[0].dictation.preview());
    }

    @Test
    void aResizeWhileRecordingKeepsTheLiveText() throws Exception {
        byte[] loud = DictationLiveTest.tone(0.6, 8000);
        live(
                120,
                30,
                ready(),
                "\u0007",
                recording(),
                feed(loud),
                preview("hello"),
                resize(24, 12),
                Keys.pause(300),
                feed(loud),
                preview("hello world"),
                resize(80, 24),
                Keys.pause(300),
                "\u0007",
                idle(),
                typed("hello world"),
                Keys.pause(300),
                "\u0015",
                "/exit\r");
        try (Session s = open("resize", "{}")) {
            tui[0].run(s);
        }
        assertFalse(screen().contains("internal error"), screen());
    }

    @Test
    void theConfiguredKeyDictatesAndHelpNamesIt() throws Exception {
        live(
                120,
                30,
                ready(),
                "/help\r",
                shows("dictate: start"),
                Keys.pause(300),
                "\u0007",
                Keys.pause(300),
                "\u0014",
                recording(),
                shows("Ctrl+T stops"),
                "\u0014",
                idle(),
                Keys.pause(300),
                "/exit\r");
        try (Session s = open("key", "{\"ui\": {\"dictationKey\": \"Ctrl+T\"}}")) {
            tui[0].run(s);
        }
        String shown = screen().replaceAll("\u001b(\\[[0-9;?>]*[a-zA-Z]|[78=>]|\\(.)", "");
        assertTrue(shown.contains("Ctrl+T          dictate"), "/help shows the key: " + shown);
        assertFalse(shown.contains("Ctrl+G          dictate"), shown);
        assertEquals("Ctrl+T", tui[0].dictationKeyName);
    }

    @Test
    void aBadKeyWarnsAtTheStartAndCtrlGStillDictates() throws Exception {
        live(
                200,
                30,
                ready(),
                "\u0007",
                recording(),
                shows("Ctrl+G stops"),
                "\u001b",
                idle(),
                Keys.pause(300),
                "/exit\r");
        try (Session s = open("bad", "{\"ui\": {\"dictationKey\": \"Ctrl+C\"}}")) {
            tui[0].run(s);
        }
        String shown = screen().replaceAll("\u001b(\\[[0-9;?>]*[a-zA-Z]|[78=>]|\\(.)", "")
                .replaceAll("\\s+", " ");
        assertTrue(
                shown.contains(
                        "ui.dictationKey \"Ctrl+C\" can't be used: Ctrl+C is the interrupt key. Allowed: Ctrl+E,"),
                shown);
        assertTrue(shown.contains("Using Ctrl+G."), shown);
    }
}
