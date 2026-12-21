package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.agent.Session;
import dev.jharness.config.Settings;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.testing.Golden;
import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import org.jline.terminal.Attributes;
import org.jline.terminal.Size;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.ExternalTerminal;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 182 (D-218): the TUI's screen in a few fixed states, as an 80-column xterm shows them ({@link Vt}: text only, no
 * colors), compared to golden files in {@code src/test/resources/dev/jharness/cli/frames/}. One session with recorded
 * model replies: the screen when it is ready, while it asks to write a file, after the turn, and after {@code /help}.
 * Each frame is taken once the screen shows its text and hasn't changed for 500 ms.
 *
 * <p>Ctrl-L clears the screen before the turn and before {@code /help}, and the screen is tall enough that nothing
 * scrolls off. A frame starts at the first line of its own state (rows above it, from before, are sometimes erased by a
 * redraw and sometimes not, depending on which thread writes first) and is made of logical lines (rows autowrap split
 * are joined), so where a temporary folder's long path wrapped doesn't move what follows. Then the run's folders, the
 * session's folder and id and the waiting line's seconds become placeholders, and runs of blank rows become one. The
 * workspace is a folder named {@code ws}, which the status line shows. A change that changes a frame is either a bug or
 * meant: then rerun with {@code -Djharness.golden.update=true} and review the diff.
 */
class TuiFramesGoldenTest {

    static final Path FRAMES = Path.of("src", "test", "resources", "dev", "jharness", "cli", "frames");
    static final int COLS = 80;
    static final int ROWS = 120;
    /** Ctrl-L: JLine clears the screen and draws the prompt at the top, so a frame starts with its own state. */
    static final String CLEAR = "\u000c";

    static final Pattern SESSION_DIR = Pattern.compile("(?<=sessions/)[^/\\s]+(?=/)");
    static final Pattern WORKING = Pattern.compile("working \\d+s");

    @TempDir
    Path tmp;

    final ByteArrayOutputStream out = new ByteArrayOutputStream();
    List<Map.Entry<String, String>> paths = List.of();

    List<String> screen() {
        byte[] b;
        synchronized (out) {
            b = out.toByteArray();
        }
        return Vt.play(COLS, ROWS, b);
    }

    /**
     * True once the screen shows {@code text} and hasn't changed for 500 ms; then the frame, from the line holding
     * {@code from}, is kept as {@code name}.
     */
    BooleanSupplier frame(String name, String text, String from, Map<String, String> frames) {
        long[] since = {0};
        List<List<String>> last = new ArrayList<>(List.of(List.of()));
        return () -> {
            List<String> now = screen();
            if (now.stream().noneMatch(l -> l.contains(text)) || now.stream().noneMatch(l -> l.contains(from))) {
                return false;
            }
            if (!now.equals(last.getFirst())) {
                last.set(0, now);
                since[0] = System.nanoTime();
                return false;
            }
            if (System.nanoTime() - since[0] < 500_000_000L) {
                return false;
            }
            frames.put(name, frameText(from));
            return true;
        };
    }

    /**
     * The screen's logical lines from the first one holding {@code from}, normalised; one blank line for each run of
     * blank ones. What is above {@code from} is left out: the rows at the top of the screen, from before the state the
     * frame is for, are sometimes erased by a redraw and sometimes not, depending on which thread writes first.
     */
    String frameText(String from) {
        byte[] b;
        synchronized (out) {
            b = out.toByteArray();
        }
        StringBuilder text = new StringBuilder();
        boolean blank = false;
        for (String line : Vt.playLogical(COLS, ROWS, b)) {
            String l = WORKING.matcher(
                            SESSION_DIR.matcher(Golden.text(line, paths)).replaceAll("<project>"))
                    .replaceAll("working <n>s");
            if (text.isEmpty() && !l.contains(from)) {
                continue;
            }
            if (l.isEmpty()) {
                blank = true;
                continue;
            }
            if (blank && !text.isEmpty()) {
                text.append('\n');
            }
            blank = false;
            text.append(l).append('\n');
        }
        return text.toString();
    }

    @Test
    void framesMatchTheirGoldenFiles() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Files.writeString(ws.resolve("a.txt"), "one\n");
        paths = Golden.paths(Map.of(ws, "<ws>", home, "<home>", tmp, "<tmp>"));
        Map<String, String> frames = new LinkedHashMap<>();
        Tui[] tui = new Tui[1];
        Supplier<Tui> t = () -> tui[0];
        BooleanSupplier ready = () -> tui[0] != null && tui[0].reading();
        Keys keys = new Keys(
                ready,
                frame("start", "", "JHarness in", frames),
                CLEAR,
                "copy a.txt to b.txt\r",
                frame("question", "Allow writeFile", "> copy a.txt", frames),
                "y\r",
                Keys.settled(t),
                frame("turn", "Copied it", "Copying it.", frames),
                CLEAR,
                "/help\r",
                Keys.settled(t),
                frame("help", "Ctrl+G", "Commands:", frames),
                "/exit\r");
        Attributes raw = new Attributes();
        raw.setInputFlag(Attributes.InputFlag.ICRNL, false);
        // As a terminal's own settings: a line feed goes out as CR LF.
        raw.setOutputFlag(Attributes.OutputFlag.OPOST, true);
        raw.setOutputFlag(Attributes.OutputFlag.ONLCR, true);
        OutputStream screenOut = new OutputStream() {
            @Override
            public void write(int b) {
                synchronized (out) {
                    out.write(b);
                }
            }

            @Override
            public void write(byte[] b, int off, int len) {
                synchronized (out) {
                    out.write(b, off, len);
                }
            }
        };
        Terminal term = new ExternalTerminal(
                null,
                "test",
                "xterm-256color",
                keys,
                screenOut,
                StandardCharsets.UTF_8,
                Terminal.SignalHandler.SIG_DFL,
                false,
                raw,
                Size.of(COLS, ROWS));
        tui[0] = new Tui(term, null, Map.of());
        try (Session s = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui[0].prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(
                        List.of(
                                "Copying it.\n```js\napi.writeFile('b.txt', api.readFile('a.txt'))\n```",
                                "Copied it: b.txt says one."),
                        bus,
                        turns))) {
            tui[0].run(s);
        }
        keys.check();
        assertEquals("one\n", Files.readString(ws.resolve("b.txt")), "the turn ran");
        assertEquals(List.of("start", "question", "turn", "help"), List.copyOf(frames.keySet()));
        for (Map.Entry<String, String> f : frames.entrySet()) {
            Golden.check(FRAMES, f.getKey() + ".txt", f.getValue());
        }
    }
}
