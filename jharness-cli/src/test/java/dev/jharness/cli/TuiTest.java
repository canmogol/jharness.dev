package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.agent.Session;
import dev.jharness.config.Settings;
import dev.jharness.events.Json;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Operation;
import dev.jharness.security.Prompter;
import dev.jharness.testing.Await;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.DumbTerminal;
import org.jline.terminal.impl.ExternalTerminal;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class TuiTest {

    @TempDir
    Path tmp;

    final ByteArrayOutputStream screen = new ByteArrayOutputStream();

    /**
     * In-process terminals, so output reaches {@link #screen} on the writing thread.
     * {@code TerminalBuilder.system(false)} may give a real PTY, whose output is copied to the stream
     * by a background thread, so a test could read the screen before the question reached it.
     */
    private Terminal terminal(String input) throws Exception {
        Terminal t = new DumbTerminal(
                "test",
                "dumb",
                new ByteArrayInputStream(input.getBytes(StandardCharsets.UTF_8)),
                screen,
                StandardCharsets.UTF_8);
        t.setSize(org.jline.terminal.Size.of(200, 50));
        return t;
    }

    /** An xterm in raw mode, as JLine reads a real one: Enter is \r, Ctrl-J is \n. */
    private Terminal xterm(String input) throws Exception {
        return xterm(new ByteArrayInputStream(input.getBytes(StandardCharsets.UTF_8)));
    }

    /** An xterm whose keys come from a stream, such as {@link Keys} (spec 055). */
    private Terminal xterm(java.io.InputStream input) throws Exception {
        var raw = new org.jline.terminal.Attributes();
        raw.setInputFlag(org.jline.terminal.Attributes.InputFlag.ICRNL, false);
        return new ExternalTerminal(
                null,
                "test",
                "xterm-256color",
                input,
                screen,
                StandardCharsets.UTF_8,
                Terminal.SignalHandler.SIG_DFL,
                false,
                raw,
                org.jline.terminal.Size.of(200, 50));
    }

    /** A live TUI on an xterm: each message is sent after the previous turn ended, then /exit (spec 055). */
    private Tui live(String... messages) throws Exception {
        Tui[] h = new Tui[1];
        java.util.List<Object> script = new java.util.ArrayList<>();
        for (String m : messages) {
            script.add(m);
            script.add(Keys.settled(() -> h[0]));
        }
        script.add("/exit\r");
        h[0] = new Tui(xterm(new Keys(script.toArray())), null, java.util.Map.of());
        return h[0];
    }

    private String screen() {
        return screen.toString(StandardCharsets.UTF_8);
    }

    /** Spec 195: the text without its colors, for commands whose output a live xterm paints. */
    private static String colorless(String s) {
        return s.replaceAll("\u001b\\[[0-9;]*m", "");
    }

    @Test
    void sessionWithStepsApprovalsModelsAndHistory() throws Exception {
        Path home = tmp.resolve("home");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Files.writeString(ws.resolve("a.txt"), "old");
        Settings s = Settings.parse(
                "{\"models\":{\"local\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"http://127.0.0.1:1/v1\",\"model\":\"q\"},"
                        + "\"claude\":{\"provider\":\"anthropic\",\"model\":\"c\"}}}",
                "t");
        // Line 1: a task; the approval asks once, gets "maybe" (asked again) then "y". Then /model, /help, /exit.
        Terminal t = terminal("fix a.txt\nmaybe\ny\n/diff\n/undo\n/model\n/help\n/unknown\n/exit\n");
        Path history = home.resolve(".jharness/history");
        Tui tui = new Tui(t, history);
        try (Session session = Session.open(
                home,
                ws,
                s,
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(
                        List.of("Writing it.\n```js\napi.writeFile('a.txt', 'new')\n```", "Done: a.txt says new."),
                        bus,
                        turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("Writing it."), sc);
        assertTrue(sc.contains("▸ step 1: running 1 line"), sc);
        assertFalse(sc.contains("running 1 lines"), sc);
        assertTrue(sc.contains("Allow writeFile: write a.txt"), sc);
        assertTrue(sc.contains("Please answer y, a or n."), sc);
        assertTrue(sc.contains("▸ step 1: ok"), sc);
        assertTrue(sc.contains("Done: a.txt says new."), sc);
        assertTrue(sc.contains("  local  openai-compatible  q") && sc.contains("  claude  anthropic  c"), sc);
        assertTrue(sc.contains("/model NAME"), sc);
        assertTrue(sc.contains("Unknown command /unknown"), sc);
        assertTrue(sc.contains("-old") && sc.contains("+new"), "diff in the approval question and /diff: " + sc);
        assertTrue(sc.contains("Restored a.txt."), sc);
        assertEquals("old", Files.readString(ws.resolve("a.txt")), "/undo restored the file");
        assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(history)));
        assertTrue(Files.readString(history).contains("fix a.txt"), "history saved");
    }

    @Test
    void prompterAnswers() throws Exception {
        Operation op = new Operation("git", Operation.Kind.GIT_WRITE, "git commit", Json.object());
        Tui tui = new Tui(terminal("a\nn\nYES\n"), null);
        TerminalPrompter p = tui.prompter();
        assertEquals(Prompter.Answer.UNATTENDED, p.ask(op), "no turn runs, so no one is asked (spec 027)");
        p.idle = false;
        assertEquals(Prompter.Answer.ALWAYS, p.ask(op));
        assertEquals(Prompter.Answer.DENY, p.ask(op));
        assertEquals(Prompter.Answer.ONCE, p.ask(op));
        assertEquals(Prompter.Answer.DENY, p.ask(op), "end of input denies");
    }

    /** A question whose "always" isn't for this project says what it is for. */
    @Test
    void aQuestionSaysWhatAlwaysCountsFor() throws Exception {
        Tui tui = new Tui(terminal("a\n"), null);
        TerminalPrompter p = tui.prompter();
        p.idle = false;
        assertEquals(
                Prompter.Answer.ALWAYS,
                p.ask(new Operation(
                        "network",
                        Operation.Kind.NETWORK,
                        "connect e.test:443",
                        Json.object().put("always", "for every project"))));
        assertTrue(screen().contains("[a] always for every project  [n] no: "), screen());
        assertFalse(screen().contains("for this project"), screen());
    }

    /** Spec 069 AC-06: a command change shows the whole file and takes only yes or no. */
    @Test
    void aCommandChangeShowsTheFile() throws Exception {
        Operation op = new Operation(
                "saveCommand",
                Operation.Kind.CONFIG,
                "save /c-review (.jharness/commands/review.md)",
                Json.object().put("path", ".jharness/commands/review.md").put("text", "Review $ARGUMENTS.\n"));
        Tui tui = new Tui(terminal("a\ny\n"), null);
        TerminalPrompter p = tui.prompter();
        p.idle = false;
        assertEquals(Prompter.Answer.ONCE, p.ask(op));
        String sc = screen();
        assertTrue(sc.contains("Review $ARGUMENTS."), sc);
        assertTrue(sc.contains("Allow saveCommand: save /c-review (.jharness/commands/review.md)?"), sc);
        assertTrue(sc.contains("[y] yes  [n] no: "), sc);
        assertFalse(sc.contains("always for this project"), sc);
        assertTrue(sc.contains("Please answer y or n."), "a isn't an answer here: " + sc);
    }

    @Test
    void trustQuestion() throws Exception {
        Tui tui = new Tui(terminal("maybe\ny\nn\n"), null);
        assertTrue(tui.askTrust(tmp));
        assertFalse(tui.askTrust(tmp));
        assertFalse(tui.askTrust(tmp), "end of input means no");
        String sc = screen();
        assertTrue(sc.contains("Do you trust " + tmp + "?"), sc);
        assertTrue(sc.contains("loosen JHarness rules") && sc.contains("Please answer y or n."), sc);
    }

    @Test
    void ctrlDQuits() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws2"));
        Tui tui = new Tui(terminal(""), null);
        try (Session session = Session.open(
                tmp.resolve("home2"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui.run(session);
        }
        assertTrue(screen().contains("/help for commands"));
    }

    /** Release test finding F-01 (spec 104): Ctrl-C at an empty prompt keeps JHarness running and says how to quit. */
    @Test
    void ctrlCAtAnEmptyPromptSaysHowToQuit() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-ctrlc"));
        // Spec 123 (F-05): as JLine 4 reads a system terminal: raw mode with ISIG off, so Ctrl-C (VINTR) reaches the
        // prompt as a character (its INT signal is ignored while the prompt reads).
        var tty = new org.jline.terminal.Attributes();
        tty.setInputFlag(org.jline.terminal.Attributes.InputFlag.ICRNL, false);
        tty.setControlChar(org.jline.terminal.Attributes.ControlChar.VINTR, 3);
        Tui[] h = new Tui[1];
        java.util.function.BooleanSupplier atPrompt = Keys.pause(300);
        java.util.function.BooleanSupplier ready = () -> atPrompt.getAsBoolean() && h[0] != null && h[0].reading();
        java.util.function.BooleanSupplier ready2 = () -> h[0] != null && h[0].reading();
        Keys keys =
                new Keys(ready, "\u0003", Keys.pause(300), ready2, "typed\u0003", Keys.pause(300), ready2, "/exit\r");
        Terminal t = new ExternalTerminal(
                null,
                "test",
                "xterm-256color",
                keys,
                screen,
                StandardCharsets.UTF_8,
                Terminal.SignalHandler.SIG_DFL,
                false,
                tty,
                org.jline.terminal.Size.of(200, 50));
        Tui tui = new Tui(t, null);
        h[0] = tui;
        try (Session session = Session.open(
                tmp.resolve("home-ctrlc"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui.run(session);
        }
        keys.check();
        String sc = screen();
        assertEquals(1, sc.split("Ctrl-D or /exit quits", -1).length - 1, "once, for the empty prompt only: " + sc);
    }

    /**
     * Spec 123 (release test F-05): JLine 4's system terminal reads in raw mode with ISIG off, and for Ctrl-C both raises
     * INT (its software signals) and passes the character on. The read took both: the typed line ended twice, the second
     * time empty, which printed the quit hint. Now the character alone ends the read, once. The dropped line is marked
     * with ^C, as in a shell, so it doesn't look like a sent message.
     */
    @Test
    void ctrlCOnATypedLineEndsItOnceAndMarksIt() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-ctrlc2"));
        Tui[] h = new Tui[1];
        java.util.function.BooleanSupplier ready = () -> h[0] != null && h[0].reading();
        // What the system terminal does for Ctrl-C: the INT signal and the character. When the signal ended the read
        // first, the character then ended the next one, empty, which is when the quit hint showed.
        java.util.function.BooleanSupplier signal = () -> {
            h[0].terminal.raise(Terminal.Signal.INT);
            return true;
        };
        Keys keys = new Keys(
                Keys.pause(300),
                ready,
                "draft words",
                Keys.pause(200),
                signal,
                Keys.pause(500),
                "\u0003",
                Keys.pause(500),
                ready,
                "/exit\r");
        var tty = new org.jline.terminal.Attributes();
        tty.setInputFlag(org.jline.terminal.Attributes.InputFlag.ICRNL, false);
        tty.setControlChar(org.jline.terminal.Attributes.ControlChar.VINTR, 3);
        Tui tui = new Tui(
                new ExternalTerminal(
                        null,
                        "test",
                        "xterm-256color",
                        keys,
                        screen,
                        StandardCharsets.UTF_8,
                        Terminal.SignalHandler.SIG_DFL,
                        false,
                        tty,
                        org.jline.terminal.Size.of(200, 50)),
                null);
        h[0] = tui;
        try (Session session = Session.open(
                tmp.resolve("home-ctrlc2"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui.run(session);
        }
        keys.check();
        String sc = screen();
        assertFalse(sc.contains("Ctrl-D or /exit quits"), "one Ctrl-C on a typed line clears it, nothing more: " + sc);
        String shown = sc.replaceAll("\u001b(\\[[0-9;?>]*[a-zA-Z]|[78=>])", "");
        assertTrue(shown.contains("> draft words ^C"), "the dropped line is marked: " + shown);
    }

    private Session replaySession(Path home, Path ws, String settingsJson, Tui tui, String... replies)
            throws Exception {
        return Session.open(
                home,
                ws,
                Settings.parse(settingsJson, "t"),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    @Test
    void stepErrorsAndTheLogPathAreShown() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws3"));
        Tui tui = new Tui(terminal("go\n/events\n/events loud\n/exit\n"), null);
        Path log;
        try (Session session =
                replaySession(tmp.resolve("home3"), ws, "{}", tui, "```js\nconst a = 1;\nnull.x;\n```", "Sorry.")) {
            log = session.logPath();
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("Session log: " + log), sc);
        assertTrue(sc.contains("▸ step 1: error"), sc);
        assertTrue(sc.contains("  line 2: ") && sc.contains("null"), sc);
        // Spec 186: command output wraps at words, so a long log path starts a line of its own.
        assertTrue(
                sc.replaceAll("\\s+", " ").contains("Events: steps (none, steps, details, all). Session log: " + log),
                sc);
        assertTrue(sc.contains("Usage: /events [none|steps|details|all]"), sc);
        assertFalse(sc.contains("\u001b["), "no color on a dumb terminal");
    }

    /** Spec 026: a subagent's start, steps and end say whose they are. */
    @Test
    void subagentLinesNameTheSubagent() throws Exception {
        Tui tui = new Tui(terminal(""), null);
        tui.onEvent(new dev.jharness.events.Event(
                "e1",
                java.time.Instant.now(),
                "s",
                "sub-1",
                1,
                "host",
                "subagent.started",
                Json.object()
                        .put("task", "Find   the\nbug")
                        .put("customAgent", "reviewer")
                        .put("maxSteps", 30)));
        tui.onEvent(new dev.jharness.events.Event(
                "e2",
                java.time.Instant.now(),
                "s",
                "sub-1",
                1,
                "host",
                "loop.code",
                Json.object().put("step", 1).put("lines", 2)));
        tui.onEvent(new dev.jharness.events.Event(
                "e3",
                java.time.Instant.now(),
                "s",
                "sub-1",
                1,
                "host",
                "subagent.completed",
                Json.object().put("stopReason", "done").put("steps", 1).put("durationMs", 5)));
        String sc = screen();
        assertTrue(
                sc.contains("▸ [reviewer] started: Find the bug (/follow sub-1 to watch)"),
                "spec 152: a named one goes by its name: " + sc);
        // Spec 141: the main view shows only main's own output; a foreground subagent's steps and end show when
        // followed.
        assertFalse(sc.contains("step 1: running"), sc);
        assertFalse(sc.contains("done after"), sc);
        tui.following = "sub-1";
        tui.onEvent(new dev.jharness.events.Event(
                "e4",
                java.time.Instant.now(),
                "s",
                "sub-1",
                1,
                "host",
                "loop.code",
                Json.object().put("step", 2).put("lines", 2)));
        tui.onEvent(new dev.jharness.events.Event(
                "e5",
                java.time.Instant.now(),
                "s",
                "sub-1",
                1,
                "host",
                "subagent.completed",
                Json.object().put("stopReason", "done").put("steps", 2).put("durationMs", 5)));
        sc = screen();
        assertTrue(sc.contains("▸ [sub-1] step 2: running 2 lines"), sc);
        assertTrue(sc.contains("▸ [sub-1] done after 2 steps"), sc);
    }

    /** Spec 141, AC-02, AC-03: a subagent's diff prints only when it is followed; main's always does. */
    @Test
    void aSubagentsDiffShowsOnlyWhenFollowed() throws Exception {
        Tui tui = new Tui(terminal(""), null);
        tui.onEvent(new dev.jharness.events.Event(
                "e1",
                java.time.Instant.now(),
                "s",
                "sub-1",
                1,
                "host",
                "file.changed",
                Json.object()
                        .put("path", "a.txt")
                        .put("diff", "--- a.txt\n+++ a.txt\n@@ -0,0 +1 @@\n+from the subagent\n")));
        tui.onEvent(new dev.jharness.events.Event(
                "e2",
                java.time.Instant.now(),
                "s",
                "main",
                1,
                "host",
                "file.changed",
                Json.object().put("path", "b.txt").put("diff", "--- b.txt\n+++ b.txt\n@@ -0,0 +1 @@\n+from main\n")));
        String sc = screen();
        assertFalse(sc.contains("from the subagent"), sc);
        assertTrue(sc.contains("+from main"), sc);
        tui.following = "sub-1";
        tui.onEvent(new dev.jharness.events.Event(
                "e3",
                java.time.Instant.now(),
                "s",
                "sub-1",
                1,
                "host",
                "file.changed",
                Json.object()
                        .put("path", "c.txt")
                        .put("diff", "--- c.txt\n+++ c.txt\n@@ -0,0 +1 @@\n+followed change\n")));
        assertTrue(screen().contains("+followed change"), screen());
    }

    /** Spec 141, AC-04: on the main view a subagent's question, its timeout and a missing git token still show. */
    @Test
    void aSubagentsQuestionsStillShowOnMain() throws Exception {
        Tui tui = new Tui(terminal(""), null);
        tui.onEvent(new dev.jharness.events.Event(
                "e1",
                java.time.Instant.now(),
                "s",
                "sub-1",
                1,
                "host",
                "subagent.started",
                Json.object()
                        .put("task", "Save it")
                        .put("customAgent", "default")
                        .put("maxSteps", 30)));
        tui.onEvent(new dev.jharness.events.Event(
                "e2",
                java.time.Instant.now(),
                "s",
                "sub-1",
                1,
                "host",
                "subagent.waiting",
                Json.object().put("api", "writeFile").put("summary", "write c.txt (5 bytes)")));
        tui.onEvent(new dev.jharness.events.Event(
                "e3",
                java.time.Instant.now(),
                "s",
                "sub-1",
                1,
                "host",
                "subagent.wait_ended",
                Json.object().put("api", "writeFile").put("outcome", "timeout")));
        tui.onEvent(new dev.jharness.events.Event(
                "e4",
                java.time.Instant.now(),
                "s",
                "sub-1",
                1,
                "host",
                "git.credentials_needed",
                Json.object().put("notice", "git push to github.com/acme/x needs a token")));
        tui.onEvent(new dev.jharness.events.Event(
                "e5",
                java.time.Instant.now(),
                "s",
                "sub-1",
                1,
                "host",
                "loop.result",
                Json.object().put("step", 1).put("status", "ok")));
        String sc = screen();
        assertTrue(sc.contains("▸ [sub-1] is waiting for you: write c.txt (5 bytes) (/answer sub-1 to answer)"), sc);
        assertTrue(sc.contains("▸ [sub-1] no one answered in time; that question was denied"), sc);
        assertTrue(sc.contains("▸ [sub-1] git push to github.com/acme/x needs a token"), sc);
        assertFalse(sc.contains("step 1: ok"), sc);
    }

    /** Spec 134, AC-08: a missing git token shows as a notice that says what the user does. */
    @Test
    void aMissingGitTokenShowsANotice() throws Exception {
        Tui tui = new Tui(terminal(""), null);
        tui.onEvent(
                new dev.jharness.events.Event(
                        "e1",
                        java.time.Instant.now(),
                        "s",
                        "main",
                        1,
                        "host",
                        "git.credentials_needed",
                        Json.object()
                                .put("op", "push")
                                .put("target", "github.com/acme/x")
                                .put("refused", false)
                                .put(
                                        "notice",
                                        "git push to github.com/acme/x needs a token: add \"git\": {\"credentials\": {\"github.com/acme/x\": \"GITHUB_TOKEN\"}}"
                                                + " to ~/.jharness/settings.json, put GITHUB_TOKEN in ~/.jharness/secrets (0600) or the environment, and restart JHarness")));
        String sc = screen().replaceAll("\\s+", " ");
        assertTrue(sc.contains("▸ git push to github.com/acme/x needs a token") && sc.contains("restart JHarness"), sc);
    }

    /** Spec 080, AC-06: a follow-up for a subagent says so, in the foreground and in the background. */
    @Test
    void continuedSubagentsSaySo() throws Exception {
        Tui tui = new Tui(terminal(""), null);
        tui.onEvent(new dev.jharness.events.Event(
                "e1",
                java.time.Instant.now(),
                "s",
                "sub-1",
                1,
                "host",
                "subagent.continued",
                Json.object().put("message", "now count   its\nletters").put("background", false)));
        tui.onEvent(new dev.jharness.events.Event(
                "e2",
                java.time.Instant.now(),
                "s",
                "sub-2",
                1,
                "host",
                "subagent.started",
                Json.object()
                        .put("task", "Scan")
                        .put("customAgent", "default")
                        .put("maxSteps", 30)
                        .put("background", true)));
        tui.onEvent(new dev.jharness.events.Event(
                "e3",
                java.time.Instant.now(),
                "s",
                "sub-2",
                2,
                "host",
                "subagent.continued",
                Json.object().put("message", "scan again").put("background", true)));
        String sc = screen();
        assertTrue(sc.contains("▸ [sub-1] continued: now count its letters"), sc);
        assertTrue(sc.contains("▸ [sub-2] continued in the background: scan again"), sc);
    }

    /** Spec 083, AC-03: a correction for code that didn't run shows as a dim line. */
    @Test
    void nudgedLine() throws Exception {
        Tui tui = new Tui(terminal(""), null);
        tui.onEvent(new dev.jharness.events.Event(
                "e1",
                java.time.Instant.now(),
                "s",
                "main",
                1,
                "host",
                "loop.nudged",
                Json.object().put("reason", "code outside a code block")));
        assertTrue(
                screen().contains("▸ that code didn't run (code outside a code block); asking for it in a js block"),
                screen());
    }

    /** Spec 221, AC-06: code run without its opening line, the reminders and a turn that did nothing show. */
    @Test
    void codeWithoutItsOpeningLineAndNoActionShow() throws Exception {
        Path home = tmp.resolve("home");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Files.writeString(ws.resolve("a.txt"), "old");
        String miss = "```\napi.readFile('a.txt')\n```";
        Tui tui = new Tui(terminal("read a.txt\n/exit\n"), null);
        try (Session s =
                replaySession(home, ws, "{}", tui, "const t = api.readFile('a.txt');\nt\n```", miss, miss, miss)) {
            tui.run(s);
        }
        String sc = screen();
        assertTrue(sc.contains("▸ step 1: running 2 lines (the js line before them was missing)"), sc);
        String reason = "▸ that code didn't run (a code block with no js label); asking ";
        assertTrue(sc.contains(reason + "for it in a js block"), sc);
        assertTrue(sc.contains(reason + "again for it in a js block"), sc);
        assertTrue(sc.contains("[no_action: the last reply's code didn't run: a code block with no js label]"), sc);
    }

    /** Spec 027 AC-07, spec 141: a background subagent shows only its start. */
    @Test
    void backgroundSubagentsShowOnlyStartAndEnd() throws Exception {
        Tui tui = new Tui(terminal(""), null);
        tui.onEvent(new dev.jharness.events.Event(
                "e1",
                java.time.Instant.now(),
                "s",
                "sub-2",
                1,
                "host",
                "subagent.started",
                Json.object()
                        .put("task", "Scan")
                        .put("customAgent", "default")
                        .put("maxSteps", 30)
                        .put("background", true)));
        tui.onEvent(new dev.jharness.events.Event(
                "e2",
                java.time.Instant.now(),
                "s",
                "sub-2",
                1,
                "host",
                "loop.code",
                Json.object().put("step", 1).put("lines", 2)));
        tui.onEvent(new dev.jharness.events.Event(
                "e3",
                java.time.Instant.now(),
                "s",
                "sub-2",
                1,
                "host",
                "subagent.completed",
                Json.object().put("stopReason", "stopped").put("steps", 1).put("durationMs", 5)));
        String sc = screen();
        assertTrue(sc.contains("▸ [sub-2] started in the background: Scan"), sc);
        assertFalse(sc.contains("running 2 lines"), sc);
        // Spec 141: the end of one the main agent started stays out of the main view, as in the browser's.
        assertFalse(sc.contains("stopped after"), sc);
    }

    /**
     * Spec 078, AC-01: a background subagent's line, printed from its own thread while the main reply is mid-line, doesn't
     * cut the reply; the reply's line ends whole after it.
     */
    @Test
    void aBackgroundLineDoesNotCutTheMainReply() throws Exception {
        Tui tui = new Tui(terminal(""), null);
        tui.stream("Once sub-4 reports, I can");
        Thread sub = Thread.ofPlatform()
                .start(() -> tui.onEvent(new dev.jharness.events.Event(
                        "e1",
                        java.time.Instant.now(),
                        "s",
                        "sub-4",
                        1,
                        "host",
                        "subagent.started",
                        Json.object()
                                .put("task", "Scan")
                                .put("customAgent", "default")
                                .put("maxSteps", 30)
                                .put("background", true))));
        sub.join();
        tui.stream(" merge the results.\n");
        String sc = screen();
        assertTrue(sc.contains("▸ [sub-4] started in the background: Scan"), sc);
        assertTrue(sc.contains("Once sub-4 reports, I can merge the results."), "the reply's line is whole: " + sc);
    }

    /** A reply that ends without a newline (a closing fence) ends its line, so the next reply starts on its own line. */
    @Test
    void aReplyEndingWithoutANewlineEndsItsLine() throws Exception {
        Tui tui = new Tui(terminal(""), null);
        tui.stream("Checking.\n\n```js\nconst g = 1;\n```");
        assertTrue(tui.flushPending());
        tui.stream("The push worked.\n");
        String sc = screen().replace("\r", "");
        assertTrue(sc.contains("```\nThe push worked."), "the next reply starts on its own line: " + sc);
    }

    /**
     * Regression (spec 113's fix): a reply that ends without a newline is followed by one line end, not a blank line, at
     * the end of a turn and before a step line; at {@code none} the next reply still starts on its own line.
     */
    @Test
    void noBlankLineAfterAReplyWithoutANewline() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-blank"));
        Tui tui = new Tui(terminal("one\ntwo\n/events none\nthree\n/exit\n"), null);
        try (Session session = replaySession(
                tmp.resolve("home-blank"),
                ws,
                "{}",
                tui,
                "The answer is here.",
                "Look:\n\n```js\n1 + 1\n```",
                "Two it is.",
                "```js\n2 + 2\n```",
                "Four.")) {
            tui.run(session);
        }
        String sc = screen().replace("\r", "");
        assertFalse(sc.contains("The answer is here.\n\n"), sc);
        assertTrue(sc.contains("The answer is here.\n"), sc);
        assertFalse(sc.contains("```\n\n▸"), "no blank line before the step line: " + sc);
        assertFalse(sc.contains("Two it is.\n\n"), sc);
        assertFalse(sc.contains("Four.\n\n"), sc);
        assertTrue(sc.contains("Four."), sc);
        assertFalse(sc.contains("```Four."), "the next reply starts on its own line: " + sc);
    }

    /** Spec 078, AC-04: a live terminal starts on a cleared screen with the banner on top; a dumb one isn't cleared. */
    @Test
    void aLiveTerminalStartsOnAClearedScreen() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("clearws"));
        Tui tui = live();
        try (Session session = Session.open(
                tmp.resolve("home-cl"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        int clear = sc.indexOf("\u001b[H\u001b[2J");
        assertTrue(clear >= 0, "the screen was cleared: " + sc);
        assertTrue(clear < sc.indexOf("JHarness in "), "before the banner: " + sc);
        String after = sc.substring(clear + "\u001b[H\u001b[2J".length());
        int banner = after.indexOf("JHarness in ");
        // The status line reserves the last row (a scroll region) on the empty screen, so the reserving scroll can't
        // take
        // the banner's top line; then the banner is the first text, and the session log the next line.
        assertTrue(
                after.substring(0, banner).contains("\u001b[1;49r"),
                "the status line's row was reserved first: " + after);
        assertFalse(
                after.substring(0, banner)
                        .replaceAll("\u001b[78]|\u001b\\[[0-9;?]*[A-Za-z]", "")
                        .replace("\r\n", "")
                        .replaceAll("\\s+$", "")
                        .replaceAll("^\\s+", "")
                        .replaceFirst("^.*· clearws", "")
                        .contains("\n"),
                "no line before the banner: " + after);
        assertTrue(
                after.indexOf("Session log: ") < after.indexOf("\n", after.indexOf("\n", banner) + 1),
                "the session log is the second: " + after);

        screen.reset();
        Tui dumb = new Tui(terminal("/exit\n"), null);
        try (Session session = Session.open(
                tmp.resolve("home-cl2"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(dumb.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            dumb.run(session);
        }
        assertFalse(screen().contains("\u001b[2J"), "a dumb terminal keeps its screen: " + screen());
    }

    /** /diff, /undo and /rewind name a file they can't show or put back, and the session goes on. */
    @Test
    void aFileThatCantBeShownOrPutBackNeverEndsTheSession() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("wsimg"));
        Files.write(ws.resolve("logo.png"), new byte[] {(byte) 0x89, 'P', 'N', 'G', 0, (byte) 0xff});
        Files.writeString(ws.resolve("a.txt"), "old\n");
        Path home = tmp.resolve("homeimg");
        Tui tui = new Tui(terminal("go\n/diff\n/undo\n/undo --force\n/rewind 0\n/model\n/exit\n"), null);
        try (Session session = replaySession(
                home,
                ws,
                "{\"permissions\": {\"mode\": \"auto\"}}",
                tui,
                "```js\napi.deleteFile('logo.png'); api.writeFile('a.txt', 'new\\n')\n```",
                "Done.")) {
            session.bus().subscribe(e -> {
                if (e.type().equals("turn.completed")) {
                    // The copies go: what was saved can't be read back.
                    try (var w = Files.walk(home.resolve(".jharness/checkpoints"))) {
                        for (Path p :
                                w.filter(p -> p.getParent().endsWith("blobs")).toList()) {
                            if (Files.size(p) == 4) {
                                Files.delete(p);
                            }
                        }
                    } catch (java.io.IOException x) {
                        throw new java.io.UncheckedIOException(x);
                    }
                }
            });
            tui.run(session);
        }
        String sc = screen().replaceAll("\\s+", " ");
        assertTrue(sc.contains("logo.png: deleted, not UTF-8 text, no diff"), sc);
        assertTrue(sc.contains("a.txt: its saved copy can't be read, no diff"), sc);
        assertEquals(3, sc.split("Nothing was undone: a.txt, or its saved copy, can't be read", -1).length - 1, sc);
        assertTrue(sc.contains("No model profiles in settings.json."), "the session went on: " + sc);
        assertEquals("new\n", Files.readString(ws.resolve("a.txt")));
    }

    /** Spec 027 AC-06, AC-08: /agents, /agents NAME, /stop, and /undo waiting for a running background subagent. */
    @Test
    void agentsAndStopCommands() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws27"));
        // Main spawns a background subagent and spins 2 s, so the subagent takes its reply (an endless loop) first.
        Tui tui = new Tui(
                terminal(
                        "go\n/agents\n/agents sub-1\n/agents sub-9\n/undo\n/stop sub-9\n/stop all\n/stop all\n/agents\n/exit\n"),
                null);
        try (Session session = replaySession(
                tmp.resolve("home27"),
                ws,
                "{}",
                tui,
                "```js\napi.spawnAgent({task: 'spin   forever', background: true}); const t = Date.now(); while (Date.now() - t < 2000) {} 'running'\n```",
                "```js\nwhile (true) {}\n```",
                "Started it.")) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("▸ [sub-1] started in the background: spin forever"), sc);
        assertTrue(sc.matches("(?s).*NAME +STATUS +OPEN +STEPS +MODE +AGENT +MODEL +TIME +TASK.*"), sc);
        assertTrue(sc.matches("(?s).*sub-1 +running +[01] +ask +default +replay .*spin forever.*"), sc);
        assertTrue(
                sc.contains("events of sub-1 (jharness log --agent sub-1 shows all):")
                        && sc.contains("[sub-1]  subagent.started"),
                sc);
        assertTrue(sc.contains("No subagent sub-9 in this session. Subagents: sub-1."), sc);
        assertTrue(
                sc.contains(
                        "/undo waits for the background subagents to end: sub-1 still running. Stop them with /stop all."),
                sc);
        assertTrue(sc.contains("sub-9 isn't running. Running: sub-1"), sc);
        assertTrue(sc.contains("Stopped sub-1."), sc);
        assertTrue(sc.contains("No subagents are running."), sc);
        assertTrue(sc.matches("(?s).*sub-1 +stopped .*"), sc);
    }

    /** Spec 148 AC-06, AC-07, AC-08: /close NAME and /close idle close idle subagents; /agents marks them closed; Tab offers idle ones. */
    @Test
    void closeCommands() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws148"));
        Tui tui = new Tui(
                terminal("go\n/close\n/close sub-1\n/close sub-1\n/close idle\n/close idle\n/agents\n/help\n/exit\n"),
                null);
        try (Session session = replaySession(
                tmp.resolve("home148"),
                ws,
                "{}",
                tui,
                "```js\nJSON.parse(api.spawnAgent('one')).reply + ' ' + JSON.parse(api.spawnAgent('two')).reply\n```",
                "One done.",
                "Two done.",
                "Both done.")) {
            tui.run(session);
            assertEquals(
                    List.of("idle"),
                    Completion.argChoices("/close", List.of(), session),
                    "nothing idle is left to offer");
        }
        String sc = screen();
        assertTrue(sc.contains("Usage: /close NAME|idle. Idle: sub-1, sub-2"), sc);
        assertTrue(sc.contains("Closed sub-1."), sc);
        assertTrue(sc.contains("sub-1 was already closed"), sc);
        assertTrue(sc.contains("Closed sub-2."), sc);
        assertTrue(sc.contains("No idle subagents to close."), sc);
        assertTrue(sc.matches("(?s).*sub-1 +done\\* +closed .*"), sc);
        assertTrue(sc.contains("/close NAME closes an idle one"), sc);
        assertTrue(sc.contains("/close NAME|idle"), "in /help: " + sc);
        assertFalse(sc.contains("[sub-1] closed"), "no close line on main: " + sc);
    }

    /** Spec 030: /follow shows a running background subagent's reply and steps until it ends. */
    @Test
    void followShowsABackgroundSubagentLive() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws30"));
        // Main starts sub-1 and waits until its first step runs, so sub-1 takes its reply (a 2 s block) before main's
        // next.
        Tui tui = new Tui(terminal("go\n/follow sub-9\n/follow\n/follow sub-1\n/agents\n/exit\n"), null);
        try (Session session = replaySession(
                tmp.resolve("home30"),
                ws,
                "{\"agent\": {\"autoTurns\": 0}}",
                tui,
                "```js\napi.spawnAgent({task: 'count to two', background: true});\n"
                        + "for (let i = 0; i < 200 && JSON.parse(api.agents())[0].steps < 1; i++) { const t = Date.now(); while (Date.now() - t < 50) {} }\n'ok'\n```",
                "```js\nconst t = Date.now(); while (Date.now() - t < 2000) {}\n'slept'\n```",
                "Started it.",
                "Sub says hi.\nAll done.")) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("No subagent sub-9 in this session. Running: sub-1."), sc);
        int follow = sc.indexOf("Following sub-1 (count to two, 1 step so far).");
        assertTrue(follow > 0, sc);
        String watched = sc.substring(follow);
        assertTrue(watched.contains("▸ [sub-1] step 1: ok"), watched);
        assertTrue(watched.contains("Sub says hi.\nAll done."), "its reply streams like the main loop's: " + watched);
        assertTrue(watched.contains("▸ [sub-1] done after 1 step"), sc);
        assertFalse(sc.contains("after 1 steps"), watched);
        assertTrue(watched.contains("sub-1 has ended; /agents sub-1 shows its events."), watched);
        assertTrue(watched.contains("sub-1 isn't running; /agents sub-1 shows its events."), watched);
        assertFalse(sc.substring(0, follow).contains("Sub says hi."), "not shown before /follow");
    }

    /**
     * Spec 141, AC-01, AC-05: a foreground subagent's steps and diff stay off the main view, which shows its start line;
     * /follow watches them while the main turn waits for it.
     */
    @Test
    void followWatchesAForegroundSubagent() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws141"));
        Tui[] ref = new Tui[1];
        Tui tui = new Tui(
                xterm(new Keys(
                        "go\r",
                        (java.util.function.BooleanSupplier) () -> screen().contains("[sub-1] started"),
                        "/follow sub-1\r",
                        Keys.settled(() -> ref[0]),
                        "/exit\r")),
                null,
                java.util.Map.of());
        ref[0] = tui;
        try (Session session = replaySession(
                tmp.resolve("home141"),
                ws,
                "{\"permissions\": {\"mode\": \"accept-edits\"}}",
                tui,
                "```js\napi.spawnAgent({task: 'write a'})\n```",
                "```js\nconst t = Date.now(); while (Date.now() - t < 3000) {}\n'slept'\n```",
                "```js\napi.writeFile('a.txt', 'from sub\\n')\n```",
                "Wrote a.txt.",
                "Sub-1 wrote it.")) {
            tui.run(session);
        }
        String sc = screen().replaceAll("\u001b(\\[[0-9;?>]*[a-zA-Z]|[78=>])", "");
        int follow = sc.indexOf("Following sub-1 (write a");
        assertTrue(follow > 0, sc);
        String before = sc.substring(0, follow);
        assertTrue(before.contains("▸ [sub-1] started: write a (/follow sub-1 to watch)"), before);
        assertFalse(before.contains("[sub-1] step"), before);
        String watched = sc.substring(follow);
        assertTrue(watched.contains("▸ [sub-1] step 2: running"), watched);
        assertTrue(watched.contains("+from sub"), "its diff prints while followed: " + watched);
        assertTrue(watched.contains("sub-1 has ended; /agents sub-1 shows its events."), watched);
        assertEquals("from sub\n", Files.readString(ws.resolve("a.txt")));
    }

    /** Spec 032: /switch talks to a subagent, whose questions come to the user, and /switch main goes back. */
    @Test
    void switchTalksToASubagent() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws32"));
        Tui tui = new Tui(terminal("go\n/switch sub-9\n/switch sub-1\nblue\ny\n/agents\n/switch main\n/exit\n"), null);
        try (Session session = replaySession(
                tmp.resolve("home32"),
                ws,
                "{\"agent\": {\"autoTurns\": 0}}",
                tui,
                "```js\napi.spawnAgent({task: 'pick a color', background: true});\n"
                        + "for (let i = 0; i < 400 && JSON.parse(api.agents())[0].status === 'running'; i++) { const t = Date.now(); while (Date.now() - t < 50) {} }\n'started'\n```",
                "Which color?",
                "It asks which color.",
                "```js\napi.writeFile('c.txt', 'blue')\n```",
                "Saved blue.")) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("No subagent sub-9 in this session. Subagents: sub-1."), sc);
        assertTrue(
                sc.contains("Talking to sub-1 (pick a color). Your messages go to it and its questions come to you"),
                sc);
        assertTrue(sc.contains("sub-1> blue"), "the prompt names the subagent: " + sc);
        assertTrue(sc.contains("Allow writeFile: write c.txt"), "its question was asked: " + sc);
        assertTrue(sc.contains("▸ [sub-1] step 1: ok") && sc.contains("Saved blue."), sc);
        assertEquals("blue", Files.readString(ws.resolve("c.txt")));
        assertTrue(sc.contains("Back to the main agent; sub-1 keeps its conversation (/switch sub-1 to go on)."), sc);
    }

    /** Spec 033: a background question waits, the user sees a notice, and /switch asks it. */
    @Test
    void aHeldQuestionIsAnsweredThroughSwitch() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws33"));
        Tui tui = new Tui(terminal("go\n/agents\n/switch sub-1\ny\n/switch main\n/exit\n"), null);
        try (Session session = Session.open(
                tmp.resolve("home33"),
                ws,
                Settings.parse("{\"agent\": {\"autoTurns\": 0}}", "t"),
                Session.Access.prompter(tui.prompter()).interactive(true),
                (bus, turns) -> ReplayProvider.ofReplies(
                        List.of(
                                "```js\napi.spawnAgent({task: 'save c', background: true});\n"
                                        + "for (let i = 0; i < 400 && JSON.parse(api.agents())[0].status !== 'waiting'; i++) { const t = Date.now(); while (Date.now() - t < 50) {} }\n"
                                        + "JSON.parse(api.agents())[0].status\n```",
                                "```js\napi.writeFile('c.txt', 'saved')\n```",
                                "Started it.",
                                "Saved c.txt."),
                        bus,
                        turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("▸ [sub-1] is waiting for you: write c.txt (5 bytes) (/answer sub-1 to answer)"), sc);
        assertTrue(sc.matches("(?s).*sub-1 +waiting .*"), "/agents shows it waiting: " + sc);
        assertTrue(sc.contains("sub-1 is running; you can type when its turn ends."), sc);
        assertTrue(sc.contains("Allow writeFile: write c.txt (5 bytes)?"), sc);
        assertTrue(sc.contains("Saved c.txt."), sc);
        assertEquals("saved", Files.readString(ws.resolve("c.txt")));
    }

    /** Spec 054 AC-04: /answer asks a held question in place; the user stays in the main chat. */
    @Test
    void answerAsksAHeldQuestionInPlace() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws54a"));
        Tui tui = new Tui(terminal("go\n/answer sub-9\n/answer\ny\n/agents\n/answer\n/exit\n"), null);
        try (Session session = Session.open(
                tmp.resolve("home54a"),
                ws,
                Settings.parse("{\"agent\": {\"autoTurns\": 0}}", "t"),
                Session.Access.prompter(tui.prompter()).interactive(true),
                (bus, turns) -> ReplayProvider.ofReplies(
                        List.of(
                                "```js\napi.spawnAgent({task: 'save c', background: true});\n"
                                        + "for (let i = 0; i < 400 && JSON.parse(api.agents())[0].status !== 'waiting'; i++) { const t = Date.now(); while (Date.now() - t < 50) {} }\n"
                                        + "JSON.parse(api.agents())[0].status\n```",
                                "```js\napi.writeFile('c.txt', 'saved')\n```",
                                "Started it.",
                                "Saved c.txt."),
                        bus,
                        turns))) {
            tui.run(session);
            // The background subagent writes after the answer; its first write opens the file through the folder
            // (review R4 of PR #343), so give it time before the session closes.
            Await.until("the subagent's write of c.txt", () -> Files.exists(ws.resolve("c.txt")));
        }
        String sc = screen();
        assertTrue(sc.contains("▸ [sub-1] is waiting for you: write c.txt (5 bytes) (/answer sub-1 to answer)"), sc);
        assertTrue(sc.contains("sub-9 isn't waiting for an answer. Waiting: sub-1."), sc);
        assertTrue(sc.contains("sub-1 asks:\n") && sc.contains("Allow writeFile: write c.txt (5 bytes)?"), sc);
        assertTrue(sc.contains("Back to the main chat."), sc);
        assertFalse(sc.contains("sub-1> "), "the prompt stays the main one: " + sc);
        assertTrue(sc.contains("No question is waiting for an answer."), sc);
        assertEquals("saved", Files.readString(ws.resolve("c.txt")));
    }

    /** Spec 054 AC-02: a finished background subagent's reply starts a main turn by itself. */
    @Test
    void aFinishedSubagentStartsAMainTurn() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws54b"));
        Tui tui = new Tui(terminal("go\n"), null);
        ReplayProvider[] replay = new ReplayProvider[1];
        try (Session session = Session.open(
                tmp.resolve("home54b"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> replay[0] = ReplayProvider.ofReplies(
                        List.of(
                                "```js\napi.spawnAgent({task: 'count TODOs', background: true});\n"
                                        + "for (let i = 0; i < 400 && JSON.parse(api.agents())[0].status === 'running'; i++) { const t = Date.now(); while (Date.now() - t < 50) {} }\n'started'\n```",
                                "Found 3 TODOs.",
                                "Started it.",
                                "sub-1 found 3 TODOs."),
                        bus,
                        turns))) {
            tui.run(session);
        }
        String sc = screen();
        int notice = sc.indexOf("▸ the main agent goes on with the finished subagents' replies (Esc stops it)");
        assertTrue(notice > sc.indexOf("Started it."), sc);
        assertTrue(sc.indexOf("sub-1 found 3 TODOs.") > notice, sc);
        String last = replay[0].requests().getLast().messages().getLast().content();
        assertTrue(
                last.contains("sub-1 (done after 0 steps): Found 3 TODOs.") && last.endsWith(Session.AUTO_PROMPT),
                last);
    }

    /** Spec 054 AC-02: the user sits at an empty prompt; a subagent that finishes then wakes it and the main agent goes on. */
    @Test
    void aFinishWakesAnIdlePrompt() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws54d"));
        var keys = new java.io.PipedOutputStream();
        var in = new java.io.PipedInputStream(keys);
        Terminal t = new DumbTerminal("test", "dumb", in, screen, StandardCharsets.UTF_8);
        t.setSize(org.jline.terminal.Size.of(200, 50));
        Tui tui = new Tui(t, null);
        try (Session session = Session.open(
                tmp.resolve("home54d"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(
                        List.of(
                                "```js\napi.spawnAgent({task: 'slow job', background: true});\n"
                                        + "for (let i = 0; i < 400 && JSON.parse(api.agents())[0].steps < 1 && JSON.parse(api.agents())[0].status === 'running'; i++) {"
                                        + " const t = Date.now(); while (Date.now() - t < 20) {} }\n'started'\n```",
                                "```js\nconst t = Date.now(); while (Date.now() - t < 1500) {}\n'slept'\n```",
                                "Started it.",
                                "The slow job is done.",
                                "It finished."),
                        bus,
                        turns))) {
            Thread run = new Thread(() -> tui.run(session));
            run.start();
            keys.write("go\n".getBytes(StandardCharsets.UTF_8));
            keys.flush();
            Await.until("\"It finished.\" on the screen", () -> screen().contains("It finished."));
            keys.write("/exit\n".getBytes(StandardCharsets.UTF_8));
            keys.flush();
            run.join(10_000);
            assertFalse(run.isAlive(), "the TUI ended");
        }
        String sc = screen();
        assertTrue(
                sc.indexOf("▸ the main agent goes on with the finished subagents' replies") > sc.indexOf("Started it."),
                sc);
        assertTrue(sc.contains("It finished."), "the woken prompt ran the turn: " + sc);
        assertFalse(sc.contains("[interrupted]"), sc);
    }

    /** Spec 054 AC-03: agent.autoTurns caps the automatic turns in a row; then replies wait for the user's message. */
    @Test
    void automaticTurnsStopAtTheLimit() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws54c"));
        Tui tui = new Tui(terminal("go\nthanks\n"), null);
        String spawn = "```js\napi.spawnAgent({task: 'job', background: true});\n"
                + "for (let i = 0; i < 400 && JSON.parse(api.agents()).some(a => a.status === 'running'); i++) { const t = Date.now(); while (Date.now() - t < 50) {} }\n'started'\n```";
        ReplayProvider[] replay = new ReplayProvider[1];
        try (Session session = Session.open(
                tmp.resolve("home54c"),
                ws,
                Settings.parse("{\"agent\": {\"autoTurns\": 1}}", "t"),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> replay[0] = ReplayProvider.ofReplies(
                        List.of(
                                spawn,
                                "first job done",
                                "Started one.",
                                spawn,
                                "second job done",
                                "Started another.",
                                "Both are done."),
                        bus,
                        turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertEquals(1, sc.split("the main agent goes on with", -1).length - 1, "one automatic turn: " + sc);
        assertTrue(
                sc.contains(
                        "▸ the main agent went on by itself 1 time in a row (agent.autoTurns); the next replies wait for your message"),
                sc);
        assertTrue(sc.contains("Both are done."), sc);
        String last = replay[0].requests().getLast().messages().getLast().content();
        assertTrue(
                last.contains("sub-2 (done after 0 steps): second job done") && last.endsWith("thanks"),
                "it came with the message: " + last);
    }

    /**
     * Spec 058 AC-01, AC-02: the prompt starts on the row above the status line. The terminal says the cursor is on row 5
     * of 50, so it moves down 43 rows to row 48, where the thin line above the input goes (spec 067), with the input on
     * row 49; keys typed before that answer still reach the prompt.
     */
    @Test
    void thePromptStartsAtTheBottom() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws58"));
        Tui tui = new Tui(xterm("he\u001b[5;1Rllo\r"), null, java.util.Map.of());
        Path log;
        try (Session session = replaySession(tmp.resolve("home58"), ws, "{}", tui, "Hi.")) {
            log = session.logPath();
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("\u001b[6n"), "asked where the cursor is: " + sc.replace("\u001b", "<ESC>"));
        String after = sc.substring(sc.indexOf("\u001b[6n") + 4).replace("\r", "");
        int n = 0;
        while (n < after.length() && after.charAt(n) == '\n') {
            n++;
        }
        assertEquals(43, n, "moved to row 48: " + sc.replace("\u001b", "<ESC>"));
        var started = dev.jharness.events.SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("turn.started"))
                .toList();
        assertEquals("hello", started.getFirst().get("prompt").asText(), "keys around the answer were kept");
    }

    /** Spec 058 AC-03: a terminal that never answers holds the start up for at most a moment, and the prompt stays put. */
    @Test
    void aTerminalThatDoesntAnswerIsntWaitedFor() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws58b"));
        var keys = new java.io.PipedOutputStream();
        var raw = new org.jline.terminal.Attributes();
        raw.setInputFlag(org.jline.terminal.Attributes.InputFlag.ICRNL, false);
        Terminal t = new ExternalTerminal(
                null,
                "test",
                "xterm-256color",
                new java.io.PipedInputStream(keys),
                screen,
                StandardCharsets.UTF_8,
                Terminal.SignalHandler.SIG_DFL,
                false,
                raw,
                org.jline.terminal.Size.of(200, 50));
        Tui tui = new Tui(t, null, java.util.Map.of());
        try (Session session = replaySession(tmp.resolve("home58b"), ws, "{}", tui, "unused")) {
            Thread run = new Thread(() -> tui.run(session));
            long start = System.nanoTime();
            run.start();
            Await.until("the prompt", () -> screen().contains("> "));
            assertTrue(System.nanoTime() - start < 3_000_000_000L, "the prompt came without an answer");
            keys.write("/exit\r".getBytes(StandardCharsets.UTF_8));
            keys.flush();
            run.join(10_000);
            assertFalse(run.isAlive());
        }
        assertFalse(screen().contains("\r\n\n\n"), "no move without an answer");
    }

    /** Spec 064: /clear empties the conversation, keeps the files and plan mode, and /undo then has nothing before it. */
    @Test
    void clearEmptiesTheConversation() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws64"));
        Tui tui = new Tui(terminal("write it\n/mode plan\n/clear\n/clear\n/undo\n/exit\n"), null);
        try (Session session = replaySession(
                tmp.resolve("home64"),
                ws,
                "{\"permissions\": {\"mode\": \"auto\"}}",
                tui,
                "```js\napi.writeFile('a.txt', 'kept')\n```",
                "Wrote it.")) {
            tui.run(session);
            assertTrue(session.planMode(), "plan mode stays");
        }
        String sc = screen();
        assertTrue(
                sc.contains(
                        "Cleared 4 messages from the conversation; the model starts fresh. Your files are unchanged,"),
                sc);
        assertTrue(sc.contains("The conversation is already empty."), sc);
        assertTrue(sc.contains("Nothing to undo."), sc);
        assertEquals("kept", Files.readString(ws.resolve("a.txt")));
        assertTrue(Tui.HELP.contains("/clear          empty the conversation"), Tui.HELP);
    }

    /** Spec 060: a shipped tool missing from ~/.jharness/tools/ is named once at the start, with the command that adds it. */
    @Test
    void missingShippedToolsAreNamedOnce() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws60"));
        Path home = tmp.resolve("home60");
        dev.jharness.process.ToolDefinitions.seed(home);
        Files.delete(dev.jharness.process.ToolDefinitions.userFolder(home).resolve("go.json"));
        Path log;
        for (int i = 0; i < 2; i++) {
            screen.reset();
            Tui tui = new Tui(terminal("/exit\n"), null);
            try (Session session = replaySession(home, ws, "{}", tui, "unused")) {
                log = session.logPath();
                tui.run(session);
            }
            String sc = screen();
            boolean shown = sc.contains(
                    "This JHarness ships a tool you don't have in ~/.jharness/tools/: go. Add it with: jharness tools reset go");
            assertEquals(i == 0, shown, "run " + i + ": " + sc);
            if (i == 0) {
                assertTrue(dev.jharness.events.SessionLog.read(log).stream()
                        .anyMatch(e -> e.get("type").asText().equals("tools.updates")
                                && e.get("missing").toString().equals("[\"go\"]")));
            }
        }
    }

    /** Spec 056: a folder delete asks in accept-edits mode, then the TUI says what went. */
    @Test
    void aFolderDeleteAsksAndIsShown() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws56"));
        Files.createDirectories(ws.resolve("build"));
        Files.writeString(ws.resolve("build/out.txt"), "x");
        Tui tui = new Tui(terminal("clean\ny\n/exit\n"), null);
        try (Session session = replaySession(
                tmp.resolve("home56"),
                ws,
                "{\"permissions\": {\"mode\": \"accept-edits\"}}",
                tui,
                "```js\napi.deleteFolder('build')\n```",
                "Cleaned.")) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(
                sc.contains("Allow deleteFolder: delete folder build/ and its 1 file (1 bytes): build/out.txt?"), sc);
        assertTrue(sc.contains("▸ deleted folder build/ (1 file)"), sc);
        assertFalse(Files.exists(ws.resolve("build")));
    }

    /** Spec 035: a user's slash command runs as a turn, and /extensions and /help list it. Spec 069: as /c-NAME. */
    @Test
    void userSlashCommands() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws35"));
        Path home = tmp.resolve("home35");
        Path c = Files.createDirectories(home.resolve(".jharness/commands"));
        Files.writeString(
                c.resolve("greet.md"), "---\ndescription: say hello to someone\n---\nSay hello to $ARGUMENTS.\n");
        Files.writeString(
                c.resolve("count.js"), "function run(args) { return {print: 'count: ' + args.split(' ').length}; }");
        Tui tui = new Tui(
                terminal("/c-greet Bob\n/c-count a b c\n/extensions commands\n/help\n/greet\n/c-nope\n/exit\n"), null);
        ReplayProvider[] replay = new ReplayProvider[1];
        try (Session session = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> replay[0] = ReplayProvider.ofReplies(List.of("Hello Bob!"), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("/c-greet → Say hello to Bob.") && sc.contains("Hello Bob!"), sc);
        assertEquals(
                "Say hello to Bob.",
                replay[0].requests().getFirst().messages().getFirst().content());
        assertTrue(sc.contains("count: 3"), sc);
        assertTrue(sc.matches("(?s).*/c-greet +say hello to someone.*"), sc);
        assertTrue(sc.contains("Commands · type /c-NAME"), sc);
        assertTrue(sc.contains("Your commands:"), sc);
        assertTrue(sc.contains("Unknown command /greet"), "without the prefix it isn't a command: " + sc);
        assertTrue(sc.contains("Unknown command /c-nope"), sc);
    }

    /** Spec 122: /s-NAME ARGS asks the agent to use the skill; /extensions skills and /help list them; the trust question names them. */
    @Test
    void skills() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws122"));
        Path home = tmp.resolve("home122");
        Path k = Files.createDirectories(home.resolve(".jharness/skills/review"));
        Files.writeString(
                k.resolve("SKILL.md"),
                "---\nname: review\ndescription: review the uncommitted changes\n---\nLook for bugs.\n");
        Files.createDirectories(ws.resolve(".jharness/skills/deploy"));
        Files.writeString(ws.resolve(".jharness/skills/deploy/SKILL.md"), "---\ndescription: d\n---\nb\n");
        Tui tui = new Tui(
                terminal(
                        "y\n/s-review src only\n/extensions skills\n/extensions skills review\n/help\n/s-nope\n/exit\n"),
                null);
        assertTrue(tui.askTrust(ws, List.of(), List.of(), dev.jharness.agent.Session.projectSkills(home, ws)));
        ReplayProvider[] replay = new ReplayProvider[1];
        try (Session session = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> replay[0] = ReplayProvider.ofReplies(List.of("Reviewed."), bus, turns))) {
            assertTrue(Completion.argChoices("/extensions", List.of("skills"), session)
                    .contains("review"));
            Session before = Completion.current;
            Completion.current = session;
            List<org.jline.reader.Candidate> tab = new java.util.ArrayList<>();
            Completion.completeCommand(null, new org.jline.reader.impl.DefaultParser().parse("/s-", 3), tab);
            Completion.current = before;
            assertTrue(
                    tab.stream()
                            .anyMatch(c -> c.value().equals("/s-review")
                                    && "review the uncommitted changes".equals(c.descr())),
                    "Tab offers it");
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("project's skills, instructions it may follow (.jharness/skills/): deploy"), sc);
        assertTrue(sc.contains("/s-review → Use the skill \"review\""), sc);
        assertEquals(
                "Use the skill \"review\": call api.skill(\"review\") and follow it.\n\nsrc only",
                replay[0].requests().getFirst().messages().getFirst().content());
        assertTrue(sc.contains("Skills · the agent reads one with api.skill"), sc);
        assertTrue(
                sc.matches(
                        "(?s).*\\| /s-review +\\| review the uncommitted changes +\\| ~/.jharness/skills/review/ +\\|.*"),
                sc);
        assertTrue(sc.contains("Look for bugs."), "one skill in full: " + sc);
        assertTrue(
                sc.contains("Your skills (/s-NAME [ARGS] asks the agent to use one):")
                        && sc.matches("(?s).*/s-review +review the uncommitted changes.*"),
                sc);
        assertTrue(sc.contains("Unknown command /s-nope"), sc);
    }

    /** Spec 036: plan mode (spec 071: /mode plan, no [plan] prompt), a proposed plan approved by the user, and the todo list. */
    @Test
    void planModeAndTodos() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws36"));
        Tui tui = new Tui(terminal("/todos\n/mode plan\nplan the change\ny\n/todos\n/plan\n/exit\n"), null);
        try (Session session = replaySession(
                tmp.resolve("home36"),
                ws,
                "{}",
                tui,
                "```js\napi.todos([{text: 'read the code', status: 'done'}, {text: 'write the plan', status: 'in_progress'}, 'carry it out']);\n"
                        + "JSON.parse(api.proposePlan('1. **Edit** a.txt\\n2. Run the tests')).approved\n```",
                "Approved, carrying it out.")) {
            tui.run(session);
            assertFalse(session.planMode(), "the approved plan turned plan mode off");
        }
        String sc = screen();
        assertTrue(sc.contains("No todo list yet."), sc);
        assertTrue(sc.contains("▸ plan mode on"), sc);
        assertTrue(sc.contains("\n> plan the change"), "spec 071: no [plan] in the prompt: " + sc);
        assertFalse(sc.contains("[plan]"), sc);
        assertTrue(sc.contains("Unknown command /plan"), "spec 071: /plan is gone: " + sc);
        assertTrue(
                sc.contains("▸ todos (1/3 done)")
                        && sc.contains("✓ read the code")
                        && sc.contains("▸ write the plan")
                        && sc.contains("☐ carry it out"),
                sc);
        assertTrue(sc.contains("▸ Plan:") && sc.contains("1. **Edit** a.txt") && sc.contains("2. Run the tests"), sc);
        assertTrue(sc.contains("Leave plan mode and carry out this plan? [y] yes  [n] no, keep planning: y"), sc);
        assertTrue(sc.contains("▸ plan mode off: the plan was approved"), sc);
        assertTrue(sc.contains("Approved, carrying it out."), sc);
    }

    /** Spec 092: /processes lists the background processes and stops them; with none, it says how the agent starts one. */
    @Test
    void processesCommand() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws92"));
        Tui tui = new Tui(
                terminal("/processes\n/processes stop p9\n/processes stop all\n/processes nope\n/exit\n"), null);
        try (Session session = replaySession(tmp.resolve("home92"), ws, "{}", tui)) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(
                sc.contains(
                        "No background processes. The agent starts one with api.tool(NAME, {op, background: true})."),
                sc);
        assertTrue(sc.contains("/processes: no background process p9"), sc);
        assertTrue(sc.contains("No background process is running."), sc);
        assertTrue(sc.contains("Usage: /processes [stop ID|all]"), sc);
        assertEquals(List.of("stop"), Tui.argChoices("/processes", List.of(), null));
    }

    /** Spec 093 AC-05: the start line says where to open a served port. */
    @Test
    void aServedPortShowsItsUrl() throws Exception {
        Tui tui = new Tui(terminal(""), null);
        var body = Json.object()
                .put("executable", "mvn")
                .put("process", "p1")
                .put("background", true)
                .put("serves", 8080);
        body.putArray("args").add("spring-boot:run");
        tui.onEvent(new dev.jharness.events.Event(
                "e1", java.time.Instant.now(), "s", "main", 1, "host", "process.started", body));
        assertTrue(
                screen().contains("▸ started p1 in the background: mvn spring-boot:run · open http://localhost:8080"),
                screen());
    }

    /** Spec 091: /todos adds, finishes and removes items, numbered, for main or a named agent. */
    @Test
    void todosChangeTheList() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws91"));
        Tui tui = new Tui(
                terminal(
                        "/todos add read the code\n/todos main add fix it\n/todos done 1\n/todos remove 9\n/todos sub-9\n/todos\n/exit\n"),
                null);
        try (Session session = replaySession(tmp.resolve("home91"), ws, "{}", tui)) {
            tui.run(session);
            assertEquals(
                    List.of("done read the code", "pending fix it"),
                    session.todos("main").stream().map(i -> i[0] + " " + i[1]).toList());
        }
        String sc = screen();
        assertTrue(sc.contains("Changed main's todo list: added \"read the code\". The agent is told."), sc);
        assertTrue(sc.contains("Changed main's todo list: marked 1 \"read the code\" done."), sc);
        assertTrue(
                sc.contains(
                        "/todos: no item 9; the list has 1 to 2. Usage: /todos [AGENT] [add TEXT | done N | remove N]"),
                sc);
        assertTrue(sc.contains("/todos: no agent sub-9 in this session."), sc);
        assertTrue(sc.matches("(?s).*  1\\.  ✓ read the code\\R  2\\.  ☐ fix it.*"), sc);
    }

    /** Spec 128 AC-08, AC-11: /plugins lists, shows, picks (a send only fills the input) and turns a plugin off. */
    @Test
    void pluginsCommand() throws Exception {
        Path home = tmp.resolve("home128");
        Path ws = Files.createDirectories(tmp.resolve("ws128"));
        Path d = Files.createDirectories(home.resolve(".jharness/plugins/note"));
        Files.writeString(d.resolve("plugin.json"), "{\"description\": \"notes\", \"events\": [\"turn.completed\"]}");
        Files.writeString(d.resolve("plugin.js"), """
                function init() { return {display: {line: 'ready', rows: ['one']}, actions: [{id: 'ask', label: 'Ask', send: 'Summarize the notes'}, {id: 'redo', label: 'Redo'}]}; }
                function onAction(id, state) { return {display: {line: 'ran ' + id}}; }
                """);
        ReplayProvider[] replay = new ReplayProvider[1];
        Tui tui = new Tui(
                terminal(
                        "/plugins\n/plugins note\n/plugins note redo\n/plugins note ask\n\n/plugins off note\n/plugins nope\n/extensions plugins\n/exit\n"),
                null);
        try (Session session = Session.open(
                home,
                ws,
                Settings.parse("{}", "t"),
                Session.Access.prompter(tui.prompter()).plugins(true),
                (bus, turns) -> replay[0] = ReplayProvider.ofReplies(List.of("ok"), bus, turns))) {
            assertTrue(session.awaitPlugins(java.time.Duration.ofSeconds(30)), "init ran");
            tui.run(session);
            assertEquals("off", session.plugins().getFirst().status());
            assertEquals(
                    "Summarize the notes",
                    replay[0].requests().getFirst().messages().getLast().content(),
                    "sent only when the user pressed Enter");
        }
        String sc = screen();
        assertTrue(sc.contains("Plugins: note (/plugins)"), sc);
        assertTrue(sc.contains("note") && sc.contains("on"), sc);
        assertTrue(sc.contains("/plugins note ask   Ask (fills your input)"), sc);
        assertTrue(sc.contains("The action's text is in your input"), sc);
        assertTrue(sc.contains("Summarize the notes"), "the input was filled: " + sc);
        assertTrue(sc.contains("Plugin note runs redo."), sc);
        assertTrue(sc.contains("Plugin note is off."), sc);
        assertTrue(sc.contains("No plugin nope. Known: note."), sc);
        assertTrue(sc.contains("Plugins · react to events"), sc);
    }

    /**
     * Spec 175 (AC-01, AC-02): a plugin copied in while JHarness runs: /plugins NAME, /plugins and /extensions plugins say it
     * was added after start and that /plugins reload loads it; /plugins reload loads it, and /plugins lists it.
     */
    @Test
    void aPluginAddedWhileRunningIsNamedAndReloadLoadsIt() throws Exception {
        Path home = tmp.resolve("home175");
        Path ws = Files.createDirectories(tmp.resolve("ws175"));
        Tui tui = new Tui(
                terminal(
                        "/plugins changes\n/plugins\n/extensions plugins\n/plugins reload\n/plugins\n/plugins reload\n/plugins nope\n/exit\n"),
                null);
        try (Session session = Session.open(
                home,
                ws,
                Settings.parse("{}", "t"),
                Session.Access.prompter(tui.prompter()).trusted(true).plugins(true),
                (bus, turns) -> ReplayProvider.ofReplies(List.of("ok"), bus, turns))) {
            Path d = Files.createDirectories(ws.resolve(".jharness/plugins/changes"));
            Files.writeString(
                    d.resolve("plugin.json"), "{\"description\": \"changed files\", \"events\": [\"file.changed\"]}");
            Files.writeString(
                    d.resolve("plugin.js"),
                    "function init() { return {display: {line: 'ready'}}; }\nfunction onEvents() { return {}; }");
            tui.run(session);
            assertEquals(
                    List.of("changes"),
                    session.plugins().stream().map(Session.Plugin::name).toList());
        }
        String sc = screen();
        String hint = "New plugin changes (project) added after start, not loaded yet; /plugins reload loads it.";
        assertEquals(
                3,
                sc.split(java.util.regex.Pattern.quote(hint), -1).length - 1,
                "/plugins changes, /plugins and /extensions plugins: " + sc);
        assertTrue(sc.contains("No plugins loaded."), sc);
        assertFalse(sc.contains("No plugin changes."), sc);
        assertTrue(sc.contains("▸ new plugin changes (project), loaded"), sc);
        assertTrue(sc.contains("1 plugin runs now: changes."), sc);
        assertTrue(sc.contains("Plugins: nothing changed since they loaded; 1 runs."), sc);
        assertTrue(sc.matches("(?s).*\\| changes +\\| project +\\| on .*"), sc);
        assertTrue(sc.contains("No plugin nope. Known: changes."), sc);
    }

    /** Spec 175 (AC-02): with --no-plugins the messages say so, and /plugins reload loads nothing. */
    @Test
    void withNoPluginsTheMessagesSaySo() throws Exception {
        Path home = tmp.resolve("home175off");
        Path ws = Files.createDirectories(tmp.resolve("ws175off"));
        Path d = Files.createDirectories(home.resolve(".jharness/plugins/changes"));
        Files.writeString(d.resolve("plugin.json"), "{\"description\": \"d\", \"events\": [\"file.changed\"]}");
        Files.writeString(d.resolve("plugin.js"), "function onEvents() { return {}; }");
        Tui tui = new Tui(terminal("/plugins\n/plugins changes\n/plugins reload\n/extensions plugins\n/exit\n"), null);
        try (Session session = Session.open(
                home,
                ws,
                Settings.parse("{}", "t"),
                Session.Access.prompter(tui.prompter()).plugins(false),
                (bus, turns) -> ReplayProvider.ofReplies(List.of("ok"), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("No plugins: plugins are off for this session (--no-plugins, or a -p run)."), sc);
        assertTrue(
                sc.contains(
                        "Plugin changes (~/.jharness/plugins/changes/) isn't loaded: plugins are off for this session"),
                sc);
        assertTrue(sc.contains("Plugins are off for this session (--no-plugins, or a -p run); nothing loads."), sc);
    }

    /** Spec 175 (AC-03): /extensions reload, and the line its reload thread's event prints. */
    @Test
    void extensionsReloadSaysWhatChanged() throws Exception {
        Path home = tmp.resolve("home175x");
        Path ws = Files.createDirectories(tmp.resolve("ws175x"));
        Tui tui = new Tui(terminal("/extensions hooks\n/extensions\n/extensions reload\n/exit\n"), null);
        try (Session session = Session.open(
                home,
                ws,
                Settings.parse("{}", "t"),
                Session.Access.prompter(tui.prompter()).plugins(true),
                (bus, turns) -> ReplayProvider.ofReplies(List.of("ok"), bus, turns))) {
            Path h = Files.createDirectories(home.resolve(".jharness/hooks"));
            Files.writeString(h.resolve("guard.js"), "function preTool(c) { return null; }");
            Files.writeString(ws.resolve("AGENTS.md"), "Be brief.");
            tui.run(session);
        }
        String sc = screen();
        assertTrue(
                sc.contains(
                        "Hook guard (user) changed since start; hooks load only at start, so restart jharness to use it."),
                sc);
        assertTrue(sc.contains("Changed since start"), sc);
        assertTrue(
                sc.contains(
                        "New instruction file AGENTS.md (project) added after start, not loaded yet; /extensions reload loads it."),
                sc);
        assertTrue(
                sc.contains("▸ hook guard (user) changed; hooks load only at start: restart jharness to use it"), sc);
        assertTrue(sc.contains("MCP servers, tools and instruction files: reloading; a line says what changed."), sc);
        var now = java.time.Instant.now();
        var body = dev.jharness.events.Json.object().put("by", "terminal").put("prompt", true);
        body.putArray("changes")
                .addObject()
                .put("kind", "instructions")
                .put("name", "AGENTS.md")
                .put("scope", "project")
                .put("what", "added")
                .put("detail", "");
        tui.onEvent(new dev.jharness.events.Event("e1", now, "s", "main", 1, "host", "extensions.reloaded", body));
        var none = dev.jharness.events.Json.object().put("by", "terminal").put("prompt", false);
        none.putArray("changes");
        tui.onEvent(new dev.jharness.events.Event("e2", now, "s", "main", 1, "host", "extensions.reloaded", none));
        sc = screen();
        assertTrue(sc.contains("▸ new instruction file AGENTS.md (project), loaded"), sc);
        assertTrue(
                sc.contains("▸ the system prompt was built again; the next request misses the prompt cache once"), sc);
        assertTrue(sc.contains("▸ MCP servers, tools and instruction files: nothing changed since they loaded"), sc);
    }

    /** Spec 128: a plugin's steps stay out of the conversation; its failures, turn-offs by the host and limits show. */
    @Test
    void pluginStepsAreQuiet() throws Exception {
        Tui tui = new Tui(terminal(""), null);
        var now = java.time.Instant.now();
        tui.onEvent(new dev.jharness.events.Event(
                "e1",
                now,
                "s",
                "plugin-p",
                1,
                "host",
                "api.call",
                dev.jharness.events.Json.object()
                        .put("api", "readFile")
                        .put("summary", "secret-step")
                        .put("kind", "read")
                        .put("status", "ok")));
        tui.onEvent(new dev.jharness.events.Event(
                "e2",
                now,
                "s",
                "plugin-p",
                1,
                "host",
                "plugins.ran",
                dev.jharness.events.Json.object().put("plugin", "p")));
        tui.onEvent(new dev.jharness.events.Event(
                "e3",
                now,
                "s",
                "plugin-p",
                1,
                "host",
                "plugins.failed",
                dev.jharness.events.Json.object()
                        .put("plugin", "p")
                        .put("entry", "onEvents")
                        .put("reason", "error")
                        .put("error", "boom")));
        tui.onEvent(new dev.jharness.events.Event(
                "e4",
                now,
                "s",
                "plugin-p",
                1,
                "host",
                "plugins.toggled",
                dev.jharness.events.Json.object()
                        .put("plugin", "p")
                        .put("on", false)
                        .put("by", "host")
                        .put("reason", "3 runs failed")));
        tui.onEvent(new dev.jharness.events.Event(
                "e5",
                now,
                "s",
                "plugin-p",
                1,
                "host",
                "plugins.limited",
                dev.jharness.events.Json.object().put("plugin", "p").put("limit", "apiCallsPerRun")));
        String sc = screen();
        assertFalse(sc.contains("secret-step"), sc);
        assertTrue(sc.contains("▸ plugin p failed (onEvents): boom"), sc);
        assertTrue(sc.contains("▸ plugin p is off: 3 runs failed"), sc);
        assertTrue(sc.contains("▸ plugin p reached plugins.apiCallsPerRun"), sc);
    }

    /** Spec 020 AC-06; spec 171: without the waiting line, a line per retry, in words, the first naming the keys. */
    @Test
    void modelRetriesShowAsSteps() throws Exception {
        Tui tui = new Tui(terminal(""), null);
        tui.onEvent(new dev.jharness.events.Event(
                "e1",
                java.time.Instant.now(),
                "s",
                "main",
                1,
                "host",
                "model.retry",
                Json.object()
                        .put("provider", "anthropic")
                        .put("model", "m")
                        .put("profile", "sonnet")
                        .put("server", "api.anthropic.com")
                        .put("attempt", 2)
                        .put("attempts", 5)
                        .put("waitMs", 6500)
                        .put("reason", "HTTP 429")
                        .put("fromServer", true)));
        tui.onEvent(new dev.jharness.events.Event(
                "e2",
                java.time.Instant.now(),
                "s",
                "main",
                1,
                "host",
                "model.retry",
                Json.object()
                        .put("provider", "anthropic")
                        .put("model", "m")
                        .put("profile", "sonnet")
                        .put("server", "api.anthropic.com")
                        .put("attempt", 3)
                        .put("attempts", 5)
                        .put("waitMs", 1200)
                        .put("reason", "HTTP 503")));
        assertTrue(
                screen().contains(
                                "▸ sonnet at api.anthropic.com is rate limiting requests (HTTP 429); trying again in 7 s, as it asks"
                                        + " (attempt 2 of 5) · Esc stops, /model NAME switches"),
                screen());
        assertTrue(
                screen().contains(
                                        "▸ sonnet at api.anthropic.com isn't answering properly (HTTP 503); trying again in 2 s (attempt 3 of 5)\n")
                        || screen().contains("(attempt 3 of 5)\r\n")
                        || screen().contains("(attempt 3 of 5)\u001b"),
                screen());
        assertFalse(screen().contains("from anthropic"), screen());
    }

    @Test
    void eventLevels() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws4"));
        Tui tui = new Tui(terminal("one\n/events none\ntwo\n/exit\n"), null);
        try (Session session = replaySession(
                tmp.resolve("home4"),
                ws,
                "{\"ui\":{\"events\":\"all\"}}",
                tui,
                "```js\nconst shown = 1;\n```",
                "first done",
                "Running it.\n\n```js\nconst hidden = 2;\nthrow new Error('hidden boom');\n```\n",
                "second done\n\n```json\n{\"kept\": true}\n```")) {
            tui.run(session);
            assertEquals(3, tui.codeBlocks(), "hidden blocks are still kept for /copy");
        }
        String sc = screen();
        int split = sc.indexOf("Events: none");
        String all = sc.substring(0, split);
        String none = sc.substring(split);
        assertTrue(all.contains("· [main] turn.started {\"prompt\":\"one\"}"), all);
        assertTrue(all.contains("· [main] loop.result {"), all);
        assertTrue(all.contains("▸ step 1: ok"), all);
        assertFalse(all.contains("model.delta"), all);
        assertFalse(all.contains("model.thinking_delta"), all);
        assertTrue(none.contains("second done"), none);
        assertFalse(none.contains("▸ step"), none);
        assertFalse(none.contains("· "), none);
        // Spec 113: none hides the code the agent runs, and only that.
        assertTrue(all.contains("const shown = 1;"), all);
        assertTrue(none.contains("Running it."), none);
        assertFalse(none.contains("const hidden"), none);
        assertFalse(none.contains("hidden boom"), "the hidden step's error doesn't show: " + none);
        assertFalse(none.contains("```js\n"), none);
        assertFalse(none.contains("code 2 · js"), none);
        assertTrue(none.contains("\"kept\": true"), "other blocks still show: " + none);
        assertFalse(none.contains("Running it.\n\n\n"), "no blank lines pile up: " + none);
    }

    /** Spec 069 AC-02: /mode shows and switches the mode; auto is confirmed first. */
    @Test
    void modeCommand() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws69"));
        Tui tui = new Tui(
                terminal(
                        "/mode\n/mode accept-edits\n/mode accept-edits\n/mode auto\nn\n/mode auto\ny\n/mode x\n/mode\n/exit\n"),
                null);
        try (Session session = replaySession(tmp.resolve("home69"), ws, "{}", tui)) {
            tui.run(session);
            assertEquals("auto", session.permissionMode());
        }
        String sc = screen();
        assertTrue(sc.contains("Mode: ask (ask, accept-edits, plan or auto"), sc);
        assertTrue(sc.contains("▸ mode accept-edits"), sc);
        assertTrue(sc.contains("The mode is already accept-edits."), sc);
        assertTrue(sc.contains("Turn on auto mode? Every change then runs without asking you."), sc);
        assertTrue(sc.contains("The mode stays accept-edits."), sc);
        assertTrue(sc.contains("▸ mode auto"), sc);
        assertTrue(sc.contains("Usage: /mode [ask|accept-edits|plan|auto]"), sc);
        assertTrue(sc.contains("Mode: auto"), sc);
        assertEquals("plan", Tui.nextMode("accept-edits"));
        assertEquals("ask", Tui.nextMode("plan"));
        assertEquals("ask", Tui.nextMode("auto"), "auto isn't in the cycle");
    }

    /** Spec 072: /a-NAME TASK starts a custom agent in the background; its reply shows here, and the main agent never gets it. */
    @Test
    void aSlashAgentStartsACustomAgent() throws Exception {
        Path home = tmp.resolve("home72");
        Path a = Files.createDirectories(home.resolve(".jharness/agents/jack"));
        Files.writeString(a.resolve("agent.json"), "{\"description\":\"checks things\"}");
        Path ws = Files.createDirectories(tmp.resolve("ws72"));
        long[] end = {0};
        java.util.function.BooleanSupplier replied = () -> {
            if (end[0] == 0) {
                end[0] = System.nanoTime() + 10_000_000_000L;
            }
            return screen().contains("everything") || System.nanoTime() > end[0];
        };
        Tui tui = new Tui(
                xterm(new Keys(
                        "/a-jack\r/a-nobody look\r/a-jack check the build\r", replied, "/agents jack\r/help\r/exit\r")),
                null,
                java.util.Map.of());
        ReplayProvider[] replay = new ReplayProvider[1];
        try (Session session = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()).interactive(true),
                (bus, turns) ->
                        replay[0] = ReplayProvider.ofReplies(List.of("Jack checked **everything**."), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("Usage: /a-jack TASK"), sc);
        assertTrue(sc.contains("nobody"), "an unknown agent is named: " + sc);
        assertTrue(
                sc.contains("▸ [jack] started in the background: check the build (/follow sub-1 to watch)"),
                "spec 152: " + sc);
        assertTrue(
                sc.contains("/follow jack watches it, /switch jack talks to it, /stop jack stops it (or use sub-1)"),
                sc);
        assertTrue(sc.contains("events of sub-1"), "/agents jack meant sub-1: " + sc);
        assertTrue(
                sc.matches(
                        "(?s).*▸ \\[jack\\] done after \\d+ steps \\(/agents sub-1 shows its events\\).*Jack checked .*everything.*"),
                "the reply shows here: " + sc);
        assertEquals(1, replay[0].requests().size(), "the main agent took no turn with it");
        assertTrue(
                colorless(sc).contains("Your agents (/a-NAME TASK starts one in the background):")
                        && colorless(sc).matches("(?s).*/a-jack +checks things.*"),
                sc);
    }

    /** Spec 152 AC-06: after /switch, the line about its last reply shows the end of the reply, not the subagent's status. */
    @Test
    void switchShowsTheEndOfTheLastReply() throws Exception {
        Path home = tmp.resolve("home152r");
        Path a = Files.createDirectories(home.resolve(".jharness/agents/tester"));
        Files.writeString(a.resolve("agent.json"), "{\"description\":\"tests things\"}");
        Path ws = Files.createDirectories(tmp.resolve("ws152r"));
        java.util.function.BooleanSupplier one = () -> screen().contains("done after");
        java.util.function.BooleanSupplier two = () -> screen().split("done after", -1).length > 2;
        Tui tui = new Tui(
                xterm(new Keys(
                        "/a-tester Hi\r",
                        one,
                        "/switch tester\r/switch\r/follow all\r/switch main\r/a-tester again\r",
                        two,
                        "/switch sub-2\r/exit\r")),
                null,
                java.util.Map.of());
        try (Session session = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()).interactive(true),
                (bus, turns) -> ReplayProvider.ofReplies(
                        List.of(
                                "Both parts build.\n\nTell me what to run: both parts, or only the backend.\n\n",
                                "```js\n'no reply text'\n```",
                                " "),
                        bus,
                        turns))) {
            tui.run(session);
        }
        String sc = screen().replaceAll("\u001b(\\[[0-9;?>]*[a-zA-Z]|[78=>])", "");
        assertTrue(sc.contains("Its last reply ended with: Tell me what to run: both parts, or only the backend."), sc);
        assertFalse(sc.contains("Its last reply ended with: done"), "its status isn't its reply: " + sc);
        assertTrue(sc.contains("Its last turn ended: done."), "no reply text: its status in words: " + sc);
        // AC-01 to AC-05: the named subagent goes by its name, name first.
        assertTrue(sc.contains("▸ [tester] started in the background: Hi (/follow sub-1 to watch)"), sc);
        assertTrue(sc.contains("▸ [tester] done after 0 steps (/agents sub-1 shows its events)"), sc);
        assertTrue(
                sc.contains(
                        "Talking to tester (sub-1). Your messages go to it and its questions come to you; /switch main goes back."),
                sc);
        assertFalse(sc.contains("Talking to sub-1 (Hi)"), "no task text for a named one: " + sc);
        assertTrue(sc.contains("tester (sub-1)> /switch main"), "the prompt: " + sc);
        // Spec 196: /switch main's line names it as the prompt did; the command to go back takes its sub-N.
        assertTrue(
                sc.contains("Back to the main agent; tester (sub-1) keeps its conversation (/switch sub-1 to go on)."),
                sc);
        // Spec 196 review R2: /switch's usage line and /follow all's refusal name it the same way.
        assertTrue(sc.contains("Usage: /switch NAME or /switch main. Talking to tester (sub-1)."), sc);
        assertTrue(sc.contains("You are talking to tester (sub-1); /switch main first, then /follow all."), sc);
        assertTrue(sc.contains("tester · ask · ws152r"), "the status line: " + sc);
    }

    /** Spec 152 AC-04, AC-06: names are cleaned and capped; the last reply's line keeps its end and fits the terminal. */
    @Test
    void agentNamesAndLastReplyLines() {
        assertEquals("tester", Talking.nameOf("tester"));
        assertNull(Talking.nameOf("default"), "the model's own subagents have no name");
        assertNull(Talking.nameOf(null));
        assertNull(Talking.nameOf("sub-3"), "a name that is another subagent's");
        assertEquals("evil[2Jname", Talking.nameOf("evil\u001b[2J\nname\u202e"), "controls and bidi gone");
        assertEquals("a-very-long-agent-n…", Talking.nameOf("a-very-long-agent-name-for-tests"));
        assertEquals(
                Talking.NAME_CAP,
                Talking.nameOf("a-very-long-agent-name-for-tests").length());
        assertEquals(
                "Its last reply ended with: Tell me what to run.",
                Talking.lastReplyLine("Done.\n\nTell me what to run.\n```\n", "done", 80));
        assertEquals("Its last turn ended: max steps.", Talking.lastReplyLine("  \n", "max_steps", 80));
        assertEquals("Its last turn ended: done.", Talking.lastReplyLine(null, "done", 80));
        String cut = Talking.lastReplyLine("x".repeat(300) + " the end\u001b[0m", "done", 80);
        assertEquals(79, cut.length(), cut);
        assertTrue(cut.startsWith("Its last reply ended with: …") && cut.endsWith("the end [0m"), cut);
    }

    /** Spec 094: Tab offers one name per subagent: its custom agent's when no other subagent ran as it, else sub-N. */
    @Test
    void tabOffersOneNamePerSubagent() {
        var reviewer = new Session.Subagent("sub-1", "t", "code-reviewer", "m", true, "running", 1, 5, true, "ask");
        assertEquals(List.of("code-reviewer"), Tui.subagentChoices(List.of(reviewer)), "not sub-1 too");
        var jack1 = new Session.Subagent("sub-2", "t", "jack", "m", true, "done", 1, 5, true, "ask");
        var jack2 = new Session.Subagent("sub-3", "t", "jack", "m", true, "running", 1, 5, true, "ask");
        var plain = new Session.Subagent("sub-4", "t", "default", "m", true, "running", 1, 5, true, "ask");
        var odd = new Session.Subagent("sub-5", "t", "all", "m", true, "running", 1, 5, true, "ask");
        assertEquals(
                List.of("code-reviewer", "sub-2", "sub-3", "sub-4", "sub-5"),
                Tui.subagentChoices(List.of(reviewer, jack1, jack2, plain, odd)),
                "two jacks, a plain subagent, a name that means something else");
        assertEquals(List.of(), Tui.subagentChoices(List.of()));
        assertEquals(
                "sub-1",
                Tui.subagentFor(List.of(reviewer), "code-reviewer", x -> {}),
                "the offered name still finds it");
    }

    /** Spec 095: /answer and /todos offer the same names, and /todos takes a custom agent's name. */
    @Test
    void answerAndTodosOfferTheSameNames() {
        var reviewer = new Session.Subagent("sub-1", "t", "code-reviewer", "m", true, "waiting", 1, 5, true, "ask");
        var jack1 = new Session.Subagent("sub-2", "t", "jack", "m", true, "waiting", 1, 5, true, "ask");
        var jack2 = new Session.Subagent("sub-3", "t", "jack", "m", true, "running", 1, 5, true, "ask");
        var all = List.of(reviewer, jack1, jack2);
        assertEquals(
                List.of("sub-2", "code-reviewer"), Tui.offered(all, List.of("sub-2", "sub-1")), "held, oldest first");
        assertEquals(List.of("sub-9"), Tui.offered(all, List.of("sub-9")), "an unknown name stays");
    }

    /** Spec 072: a custom agent's name means its subagent; two running at once must be named by sub-N. */
    @Test
    void anAgentsNameMeansItsSubagent() {
        var jack1 = new Session.Subagent("sub-1", "t", "jack", "m", true, "done", 1, 5, true, "ask");
        var jack2 = new Session.Subagent("sub-2", "t", "jack", "m", true, "running", 1, 5, true, "ask");
        var jack3 = new Session.Subagent("sub-3", "t", "jack", "m", true, "waiting", 1, 5, true, "ask");
        var other = new Session.Subagent("sub-4", "t", "default", "m", true, "running", 1, 5, true, "ask");
        List<String> said = new java.util.ArrayList<>();
        assertEquals("sub-2", Tui.subagentFor(List.of(jack1, jack2, other), "jack", said::add), "the running one");
        assertEquals("sub-1", Tui.subagentFor(List.of(jack1, other), "jack", said::add), "else the latest");
        assertNull(Tui.subagentFor(List.of(jack2, jack3), "jack", said::add));
        assertEquals(List.of("jack is running as sub-2 and sub-3; name one of them."), said);
        assertEquals("sub-4", Tui.subagentFor(List.of(jack1), "sub-4", said::add), "sub-N as it is");
        assertEquals(
                "nobody",
                Tui.subagentFor(List.of(jack1), "nobody", said::add),
                "unknown names go on, for the usual message");
    }

    /** Spec 070 AC-01: Alt+Backspace stops at '/': a command loses its argument, its name, then the slash; a path one folder at a time. */
    @Test
    void altBackspaceStopsAtSlash() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws70"));
        String del = "\u001b\u007f";
        // "/mode ask" less "ask" and "mode" is "/", and "mode plan" makes "/mode plan"; the path loses "App.java" and
        // "main/".
        Tui tui = new Tui(
                xterm("/mode ask" + del + del + "mode plan\r@src/main/App.java" + del + del + "x\r/exit\r"),
                null,
                java.util.Map.of());
        Path log;
        try (Session session = replaySession(tmp.resolve("home70"), ws, "{}", tui, "ok")) {
            log = session.logPath();
            tui.run(session);
            assertTrue(session.planMode(), "/mode plan ran: " + screen());
        }
        assertTrue(
                dev.jharness.events.SessionLog.read(log).stream()
                        .anyMatch(e -> e.get("type").asText().equals("turn.started")
                                && e.get("prompt").asText().equals("@src/x")),
                "the path went back one folder at a time");
        // In a session of its own: typed while a turn runs, the Esc of Alt+Backspace would stop the turn instead.
        screen.reset();
        Tui tui2 = new Tui(xterm("/mode ask" + del + del + del + "hello\r/exit\r"), null, java.util.Map.of());
        try (Session session = replaySession(tmp.resolve("home70b"), ws, "{}", tui2, "ok")) {
            log = session.logPath();
            tui2.run(session);
        }
        assertTrue(
                dev.jharness.events.SessionLog.read(log).stream()
                        .anyMatch(e -> e.get("type").asText().equals("turn.started")
                                && e.get("prompt").asText().equals("hello")),
                "a third Alt+Backspace took the slash too: " + screen());
    }

    /** Spec 069 AC-03: Shift+Tab cycles the mode and keeps what is typed. */
    @Test
    void shiftTabCyclesTheMode() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws69b"));
        Tui tui = new Tui(xterm("hel\u001b[Z\u001b[Zlo\r/exit\r"), null, java.util.Map.of());
        Path log;
        try (Session session = replaySession(tmp.resolve("home69b"), ws, "{}", tui, "hi there")) {
            log = session.logPath();
            tui.run(session);
            assertEquals("plan", session.permissionMode(), "ask → accept-edits → plan");
        }
        String sc = screen();
        assertTrue(sc.contains("▸ mode accept-edits"), sc);
        assertTrue(sc.contains("▸ plan mode on"), sc);
        // The turn may still run when /exit stops it, so the sent prompt is read from the log, not the screen.
        assertTrue(
                dev.jharness.events.SessionLog.read(log).stream()
                        .anyMatch(e -> e.get("type").asText().equals("turn.started")
                                && e.get("prompt").asText().equals("hello")),
                "what was typed stayed and was sent");
    }

    /** Spec 068 AC-04: /copy sends OSC 52 with the block or the reply as the model wrote it. */
    @Test
    void copyPutsTextOnTheClipboard() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws68"));
        Tui tui = new Tui(terminal("go\n/copy 1\n/copy code\n/copy\n/copy 9\n/copy x\n/exit\n"), null);
        String reply = "Here:\n```java\nint a = 1;\nint b = 2;\n```\nDone.";
        try (Session session = replaySession(tmp.resolve("home68"), ws, "{}", tui, reply)) {
            tui.run(session);
        }
        String sc = screen();
        String code = java.util.Base64.getEncoder()
                .encodeToString("int a = 1;\nint b = 2;\n".getBytes(StandardCharsets.UTF_8));
        assertTrue(sc.contains("\u001b]52;c;" + code + "\u0007"), sc);
        assertTrue(sc.contains("▸ copied code 1 (2 lines)"), sc);
        String all = java.util.Base64.getEncoder().encodeToString(reply.getBytes(StandardCharsets.UTF_8));
        assertTrue(sc.contains("\u001b]52;c;" + all + "\u0007"), sc);
        assertTrue(sc.contains("▸ copied the last reply (6 lines)"), sc);
        assertTrue(sc.contains("There is no code block 9."), sc);
        assertTrue(sc.contains("Usage: /copy [N|code]"), sc);
        assertEquals(List.of("code", "1"), Tui.argChoices("/copy", List.of(), null));
    }

    /** Spec 068 AC-01: every event line names its agent; a response's thinking shows as its length; chunks never show. */
    @Test
    void eventLinesNameTheAgent() {
        var bus = new dev.jharness.events.EventBus("s");
        var done = bus.publish(
                new dev.jharness.events.Origin("sub-1", 1),
                "model.completed",
                dev.jharness.events.Json.object()
                        .put("provider", "p")
                        .put("model", "m")
                        .put("stopReason", "stop")
                        .put("text", "hi")
                        .put("thinkingChars", 9)
                        .put("thinking", "The user "));
        assertEquals(
                "· [sub-1] model.completed {\"provider\":\"p\",\"model\":\"m\",\"stopReason\":\"stop\",\"text\":\"hi\",\"thinkingChars\":9}",
                Tui.eventLine(done));
        assertTrue(done.body().has("thinking"), "the event itself keeps the text");
        // Spec 073: colored, each part escaped; a failure's type red.
        assertEquals(
                "\u001b[2m·\u001b[0m \u001b[36m[sub-1]\u001b[0m model.completed \u001b[2m{\"provider\":\"p\",\"model\":\"m\",\"stopReason\":\"stop\","
                        + "\"text\":\"hi\",\"thinkingChars\":9}\u001b[0m",
                Tui.eventLine(done, true));
        var denied = bus.publish(
                new dev.jharness.events.Origin("main", 1),
                "api.call",
                dev.jharness.events.Json.object()
                        .put("api", "writeFile")
                        .put("status", "denied")
                        .put("summary", "x\u001b[2J"));
        String line = Tui.eventLine(denied, true);
        assertTrue(line.contains("\u001b[31mapi.call\u001b[0m"), line);
        assertFalse(line.contains("\u001b[2J"), "the body is escaped: " + line);
        assertTrue(Tui.streamed(bus.publish(
                new dev.jharness.events.Origin("sub-1", 1),
                "model.thinking_delta",
                dev.jharness.events.Json.object().put("text", "The"))));
        assertTrue(Tui.streamed(bus.publish(
                new dev.jharness.events.Origin("main", 1),
                "model.delta",
                dev.jharness.events.Json.object().put("text", "a"))));
        assertFalse(Tui.streamed(done));
    }

    @Test
    void altEnterAndCtrlJAddLines() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws5"));
        Tui tui = live("first\u001b\rsecond\nthird\r");
        Path log;
        try (Session session = replaySession(tmp.resolve("home5"), ws, "{}", tui, "Got **three** lines.")) {
            log = session.logPath();
            tui.run(session);
        }
        var started = dev.jharness.events.SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("turn.started"))
                .toList();
        assertEquals(1, started.size(), started + " screen: " + screen().replace("\u001b", "<ESC>"));
        assertEquals("first\nsecond\nthird", started.getFirst().get("prompt").asText());
        assertTrue(screen().contains("\u001b[1mthree\u001b[0m"), "colored reply: " + screen());
    }

    @Test
    void shiftEnterAddsLinesAndTheKeyModeIsOnOnlyWhileThePromptReads() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws14"));
        // Shift+Enter (modifyOtherKeys), Shift+Enter (CSI u), Ctrl+Enter (modifyOtherKeys), then Enter.
        Tui tui = live("a\u001b[27;2;13~b\u001b[13;2uc\u001b[27;5;13~d\r");
        Path log;
        try (Session session = replaySession(tmp.resolve("home14"), ws, "{}", tui, "Four lines.")) {
            log = session.logPath();
            tui.run(session);
        }
        var started = dev.jharness.events.SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("turn.started"))
                .toList();
        assertEquals(1, started.size(), started + " screen: " + screen().replace("\u001b", "<ESC>"));
        assertEquals("a\nb\nc\nd", started.getFirst().get("prompt").asText());
        String sc = screen();
        int on = sc.indexOf(Tui.MODIFY_KEYS_ON);
        int off = sc.indexOf(Tui.MODIFY_KEYS_OFF);
        int reply = sc.indexOf("Four lines.");
        assertTrue(
                on >= 0 && off > on && reply > off,
                "on, then off before the turn runs: " + sc.replace("\u001b", "<ESC>"));
        assertEquals(
                sc.split(java.util.regex.Pattern.quote(Tui.MODIFY_KEYS_ON), -1).length,
                sc.split(java.util.regex.Pattern.quote(Tui.MODIFY_KEYS_OFF), -1).length,
                "every on has an off");
    }

    @Test
    void dumbTerminalsGetNoKeyMode() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws14d"));
        Terminal t = terminal("/exit\n");
        Tui tui = new Tui(t, null, java.util.Map.of());
        try (Session session = replaySession(tmp.resolve("home14d"), ws, "{}", tui, "unused")) {
            tui.run(session);
        }
        assertFalse(screen().contains("\u001b[>4"), screen());
    }

    /** Spec 021 AC-01: --debug starts with every event and the thinking shown. */
    @Test
    void debugShowsEventsAndThinking() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws9"));
        Tui tui = new Tui(terminal("one\n/exit\n"), null);
        tui.debug();
        List<com.fasterxml.jackson.databind.JsonNode> lines =
                List.of(Json.object().put("thinking", "an idea\n").put("reply", "Answer."));
        try (Session session = Session.open(
                tmp.resolve("home9"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> new ReplayProvider(lines, bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("an idea"), sc);
        assertTrue(sc.contains("· [main] turn.started"), sc);
    }

    /** Spec 024 AC-03: every command in the help is completed, each with its description. */
    @Test
    void commandsComeFromTheHelp() {
        assertEquals(
                List.of(
                        "/agents",
                        "/answer",
                        "/checks",
                        "/clear",
                        "/close",
                        "/compact",
                        "/context",
                        "/copy",
                        "/diff",
                        "/events",
                        "/exit",
                        "/extensions",
                        "/follow",
                        "/help",
                        "/hook-from-rule",
                        "/lsp",
                        "/mode",
                        "/model",
                        "/mount",
                        "/network",
                        "/plugins",
                        "/processes",
                        "/reviewer",
                        "/rewind",
                        "/stop",
                        "/switch",
                        "/theme",
                        "/thinking",
                        "/todos",
                        "/undo",
                        "/unmount",
                        "/usage",
                        "/view"),
                List.copyOf(Tui.COMMANDS.keySet()));
        // Spec 046: the help lists the commands in alphabetical order, then the keys.
        assertEquals(Tui.COMMANDS.keySet().stream().sorted().toList(), List.copyOf(Tui.COMMANDS.keySet()));
        assertTrue(
                Tui.HELP.indexOf("Keys:") > Tui.HELP.indexOf("/view")
                        && Tui.HELP.indexOf("@PATH") > Tui.HELP.indexOf("Keys:"),
                Tui.HELP);
        assertEquals("list model profiles", Tui.COMMANDS.get("/model"));
        assertEquals("quit (also /quit, /q, or Ctrl-D)", Tui.COMMANDS.get("/exit"));
    }

    /** Spec 121 AC-04, AC-07, AC-10: /theme lists, switches, saves, logs ui.theme; a broken theme falls back with a notice. */
    @Test
    void themeCommand() throws Exception {
        Path home = tmp.resolve("home121");
        Path ws = Files.createDirectories(tmp.resolve("ws121"));
        Path themes = Files.createDirectories(home.resolve(".jharness/themes"));
        Files.writeString(
                themes.resolve("mine.json"),
                "{\"name\": \"mine\", \"kind\": \"dark\", \"colors\": {\"text\": \"#eeeeee\"}}");
        Files.writeString(
                themes.resolve("faint.json"),
                "{\"name\": \"faint\", \"kind\": \"light\", \"colors\": {\"background\": \"#ffffff\", \"text\": \"#cccccc\"}}");
        Files.writeString(
                themes.resolve("broken.json"),
                "{\"name\": \"broken\", \"kind\": \"dark\", \"colors\": {\"text\": \"red\"}}");
        Settings st = Settings.parse("{\"ui\": {\"theme\": \"broken\"}}", "t");
        Tui tui = new Tui(
                terminal("/theme\n/theme nope\n/theme mine\n/theme faint\n/theme catppuccin-latte\n/exit\n"), null);
        Path log;
        try (Session session = Session.open(
                home,
                ws,
                st,
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            log = session.logPath();
            // Spec 198 AC-04: Tab offers every built-in theme, the added ones too, and the user's.
            List<String> tab = Completion.argChoices("/theme", List.of(), session);
            assertTrue(tab.containsAll(dev.jharness.config.UiSettings.THEMES) && tab.contains("mine"), tab.toString());
            assertTrue(tab.contains("gruvbox-material-light") && tab.contains("synthwave-84"), tab.toString());
            tui.run(session);
        }
        String sc = screen();
        assertTrue(
                sc.contains("Theme broken is unavailable, so the default is used: ")
                        && sc.contains("colors.text must be a color"),
                sc);
        assertTrue(
                sc.contains("* default")
                        && sc.contains("dracula                built-in dark")
                        && sc.contains("mine                   yours    dark"),
                sc);
        assertTrue(
                sc.contains(
                        "faint                  yours    light · text 1.6:1 on its background, under WCAG AA's 4.5:1"),
                sc);
        // Spec 198 AC-04: the added themes are listed, the longest name in its column.
        assertTrue(
                sc.contains("synthwave-84           built-in dark")
                        && sc.contains("poimandres             built-in dark"),
                sc);
        assertTrue(
                sc.contains("gruvbox-material-light built-in light")
                        && sc.contains("firefox-light          built-in light"),
                sc);
        assertTrue(sc.contains("Can't use " + themes.resolve("broken.json")), sc);
        assertTrue(sc.contains("Can't use theme nope: no theme nope"), sc);
        assertTrue(
                sc.contains(
                        "Theme: mine (dark), saved in ~/.jharness/settings.json. The terminal keeps its own background: use a dark one."),
                sc);
        assertTrue(sc.contains("Theme: catppuccin-latte (light), saved in"), sc);
        assertTrue(sc.contains("Colors are off"), "a dumb terminal: " + sc);
        assertEquals("catppuccin-latte", Settings.load(home).ui().theme());
        var events = dev.jharness.events.SessionLog.read(log);
        var started = events.stream()
                .filter(e -> e.get("type").asText().equals("session.started"))
                .findFirst()
                .orElseThrow();
        assertEquals("default", started.get("theme").asText());
        assertFalse(started.has("themeColors"));
        var changes = events.stream()
                .filter(e -> e.get("type").asText().equals("ui.theme"))
                .toList();
        assertEquals(
                List.of("mine", "faint", "catppuccin-latte"),
                changes.stream().map(e -> e.get("theme").asText()).toList());
        assertEquals("default", changes.getFirst().get("before").asText());
        assertEquals("#eeeeee", changes.getFirst().get("colors").get("text").asText());
        assertEquals(
                "#eff1f5", changes.getLast().get("colors").get("background").asText());
    }

    /** Spec 039 AC-02, AC-05: /context shows the count and threshold; /compact summarizes between turns. */
    @Test
    void contextAndCompact() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws39"));
        Tui tui = new Tui(terminal("/context\n/compact\nhello\n/compact\n/context\n/exit\n"), null);
        try (Session session = Session.open(
                tmp.resolve("home39"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of("Hi there.", "They greeted me."), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(
                sc.contains("Context: about ")
                        && sc.contains("of 32,768 tokens")
                        && sc.contains("compacts at about 26,214"),
                sc);
        assertTrue(sc.contains("Nothing to compact yet."), sc);
        assertTrue(sc.contains("Compacted the conversation: about "), sc);
        assertTrue(sc.contains("Turns up to 1 are kept as a summary."), sc);
    }

    /** Spec 144 AC-02, AC-06: a refused file warns at start; /context names the files; /model to another list prints one line. */
    @Test
    void instructionFilesAndTheSwitchLine() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws144"));
        Files.writeString(ws.resolve("AGENTS.md"), "agents");
        Files.writeString(ws.resolve("JHARNESS.md"), "jharness");
        Files.writeString(ws.resolve("CLAUDE.md"), "claude");
        Settings s = Settings.parse(
                "{\"instructions\":[\"AGENTS.md\",\"GONE.md\",\"../up.md\"],\"models\":{"
                        + "\"opus\":{\"provider\":\"anthropic\",\"model\":\"c\",\"instructions\":[\"CLAUDE.md\"]}}}",
                "t");
        Tui tui = new Tui(terminal("/context\n/model opus\n/context\n/exit\n"), null);
        try (Session session = Session.open(
                tmp.resolve("home144"),
                ws,
                s,
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("instruction file ../up.md isn't read: \"..\" isn't allowed"), sc);
        assertTrue(sc.contains("Instructions: AGENTS.md, JHARNESS.md (missing: GONE.md) (not read: ../up.md)"), sc);
        assertTrue(sc.contains("instructions: AGENTS.md, GONE.md, ../up.md → CLAUDE.md"), sc);
        assertTrue(sc.contains("Model: opus"), sc);
        assertTrue(
                sc.contains("Instructions: CLAUDE.md, JHARNESS.md\n")
                        || sc.contains("Instructions: CLAUDE.md, JHARNESS.md\r"),
                sc);
    }

    /** Spec 165 AC-05, AC-06: a subfolder's files print one dim line when they load; /context lists them and the rule. */
    @Test
    void folderInstructionFilesLineAndContext() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws165"));
        Files.createDirectories(ws.resolve("web"));
        Files.writeString(ws.resolve("web/AGENTS.md"), "web notes");
        Files.writeString(ws.resolve("web/a.txt"), "a");
        Tui tui = new Tui(terminal("/context\nread it\n/context\n/exit\n"), null);
        try (Session session = Session.open(
                tmp.resolve("home165"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(
                        List.of("```js\napi.readFile('web/a.txt')\n```", "Read."), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("Folder instructions (main): none yet; a subfolder's AGENTS.md and JHARNESS.md"), sc);
        assertTrue(sc.contains("▸ instructions for web/: web/AGENTS.md (9 chars)"), sc);
        assertTrue(sc.contains("Folder instructions (main): web/AGENTS.md · 9 of 65,536 chars"), sc);
    }

    /** Spec 040 AC-04, AC-06: @path attaches a file and says so; a missing one is named; Tab completes paths. */
    @Test
    void mentionsAttachAndComplete() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws40"));
        Files.writeString(ws.resolve("README.md"), "# Shop\n");
        Tui tui = new Tui(terminal("Explain @README.md and @gone.txt\n/exit\n"), null);
        try (Session session = Session.open(
                tmp.resolve("home40"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of("It is a shop."), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("▸ attached README.md (7 characters)"), sc);
        assertTrue(sc.contains("▸ not attached: @gone.txt: not found"), sc);
        assertTrue(sc.contains("It is a shop."), sc);

        screen.reset();
        Tui tui2 = new Tui(xterm("@REA\t\u0015/exit\r"), null, java.util.Map.of());
        try (Session session = Session.open(
                tmp.resolve("home41"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui2.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui2.run(session);
        }
        // JLine 4 writes only the completed part (DME.md after @REA), so compare what the terminal shows, without
        // escapes.
        String shown = screen().replaceAll("\u001b\\[[0-9;?>=]*[A-Za-z]|\u001b[78=>]|\u001b[()][0-9A-B]", "");
        assertTrue(shown.contains("@README.md"), "Tab completed the path: " + shown);
    }

    /** Spec 089: Tab after /mount offers folders: next to the workspace, then in ~/ or /, going on into the one chosen. */
    @Test
    void mountCompletesFolders() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("p89/ws"));
        Files.createDirectories(tmp.resolve("p89/alpha"));
        Files.createDirectories(tmp.resolve("p89/.hidden"));
        Path home = tmp.resolve("home89");
        Files.createDirectories(home.resolve("My Stuff/inner"));
        Files.createDirectories(home.resolve(".jharness"));
        Tui tui = new Tui(xterm("/mount ~/My\tin\t\r/.\t\u0015/exit\r"), null, java.util.Map.of());
        try (Session session = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui.run(session);
            assertEquals(
                    List.of(home.resolve("My Stuff/inner").toRealPath()),
                    session.mounts().list().stream().map(m -> m.path()).toList(),
                    "Tab wrote the path, and the space in it: " + screen());
        }
        String sc = screen();
        assertFalse(sc.contains("/agents"), "/. matches no command; Tab doesn't guess: " + sc);

        screen.reset();
        Tui tui2 = new Tui(xterm("/mount \t\u0015/exit\r"), null, java.util.Map.of());
        try (Session session = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui2.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui2.run(session);
        }
        sc = screen();
        assertTrue(
                sc.contains(tmp.resolve("p89/alpha") + "/") && sc.contains("~/"),
                "the folders next to the workspace: " + sc);
        assertFalse(sc.contains(".hidden") || sc.contains(ws + "/"), "no hidden folders, and not the workspace: " + sc);
    }

    /** Spec 041 AC-01: /quit and /q leave like /exit; the help lists /exit alone. */
    @Test
    void quitAliases() throws Exception {
        for (String q : List.of("/quit", "/q")) {
            screen.reset();
            Path ws = Files.createDirectories(tmp.resolve("ws-" + q.substring(1)));
            Tui tui = new Tui(terminal(q + "\nhello\n"), null);
            try (Session session = Session.open(
                    tmp.resolve("home-" + q.substring(1)),
                    ws,
                    Settings.defaults(),
                    Session.Access.prompter(tui.prompter()),
                    (bus, turns) -> ReplayProvider.ofReplies(List.of("never sent"), bus, turns))) {
                tui.run(session);
            }
            assertFalse(screen().contains("never sent") || screen().contains("Unknown command"), q + ": " + screen());
        }
        assertFalse(Tui.COMMANDS.containsKey("/quit") || Tui.COMMANDS.containsKey("/q"));
    }

    /** Spec 069 AC-07: a command file may take a built-in's name: it is /c-q, and /q still quits. */
    @Test
    void aCommandFileMayTakeAnAliasName() throws Exception {
        Path home = tmp.resolve("home-clash");
        Files.createDirectories(home.resolve(".jharness/commands"));
        Files.writeString(home.resolve(".jharness/commands/q.md"), "Quick task");
        Path ws = Files.createDirectories(tmp.resolve("ws-clash"));
        Tui tui = new Tui(terminal("/c-q\n/q\nnever typed\n"), null);
        try (Session session = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of("quick done", "never sent"), bus, turns))) {
            tui.run(session);
        }
        assertTrue(screen().contains("/c-q → Quick task") && screen().contains("quick done"), screen());
        assertFalse(screen().contains("is not used"), screen());
        assertFalse(screen().contains("never sent"), "/q quits: " + screen());
    }

    /** Spec 041 AC-03 to AC-05: each command's argument choices. */
    @Test
    void argumentChoices() throws Exception {
        Path home = tmp.resolve("home-args");
        Files.createDirectories(home.resolve(".jharness/commands"));
        Files.writeString(home.resolve(".jharness/network.rules"), "allow example.com\ndeny *.ads.example:443\n");
        Files.writeString(home.resolve(".jharness/commands/ship.md"), "---\nargs: patch, minor\n---\nShip $ARGUMENTS");
        Path ws = Files.createDirectories(tmp.resolve("ws-args"));
        Settings st = Settings.parse(
                "{\"models\":{\"local\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"http://127.0.0.1:1/v1\",\"model\":\"q\"},"
                        + "\"claude\":{\"provider\":\"anthropic\",\"model\":\"c\"}}}",
                "t");
        try (Session s = Session.open(
                home,
                ws,
                st,
                Session.Access.prompter(op -> dev.jharness.security.Prompter.Answer.ONCE),
                (bus, turns) -> ReplayProvider.ofReplies(List.of("one", "two"), bus, turns))) {
            s.turn("a", d -> {});
            s.turn("b", d -> {});
            assertEquals(List.of("none", "steps", "details", "all"), Tui.argChoices("/events", List.of(), s));
            assertEquals(List.of(), Tui.argChoices("/events", List.of("all"), s));
            assertEquals(
                    java.util.Set.of("local", "claude"), java.util.Set.copyOf(Tui.argChoices("/model", List.of(), s)));
            assertEquals(List.of(), Tui.argChoices("/agents", List.of(), s), "no subagents yet");
            assertEquals(List.of("all"), Tui.argChoices("/stop", List.of(), s));
            assertEquals(List.of("main"), Tui.argChoices("/switch", List.of(), s));
            assertEquals(List.of(), Tui.argChoices("/answer", List.of(), s), "no held questions");
            assertEquals(List.of("1", "2"), Tui.argChoices("/rewind", List.of(), s));
            assertEquals(List.of("--force"), Tui.argChoices("/rewind", List.of("1"), s));
            assertEquals(List.of("allow", "deny", "remove", "reload"), Tui.argChoices("/network", List.of(), s));
            assertEquals(List.of("example.com", "*.ads.example:443"), Tui.argChoices("/network", List.of("remove"), s));
            assertEquals(List.of(), Tui.argChoices("/network", List.of("allow"), s), "the host is typed");
            assertEquals(List.of("--project"), Tui.argChoices("/network", List.of("allow", "x.org"), s));
            assertEquals(List.of(), Tui.argChoices("/network", List.of("reload"), s));
            assertEquals(List.of(), Tui.argChoices("/thinking", List.of(), s), "it takes no arguments");
            assertEquals(List.of("patch", "minor"), Tui.argChoices("/c-ship", List.of(), s));
            assertEquals(List.of(), Tui.argChoices("/c-ship", List.of("patch"), s));
            assertEquals(List.of(), Tui.argChoices("/ship", List.of(), s), "spec 069: only /c-NAME");
            assertEquals(List.of("ask", "accept-edits", "plan", "auto"), Tui.argChoices("/mode", List.of(), s));
            assertEquals(
                    List.of("agents", "commands", "functions", "skills", "hooks", "plugins", "mcp", "git", "reload"),
                    Tui.argChoices("/extensions", List.of(), s));
            assertEquals(List.of(), Tui.argChoices("/nope", List.of(), s));
        }
    }

    /** Spec 041 AC-03: Tab after a command lists its choices; Tab again cycles through them. */
    @Test
    void tabCyclesThroughArgumentChoices() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-cycle"));
        Tui tui = new Tui(xterm("/events \t\t\t\r\r/exit\r"), null, java.util.Map.of());
        try (Session session = Session.open(
                tmp.resolve("home-cycle"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("none") && sc.contains("steps") && sc.contains("all"), "listed: " + sc);
        assertTrue(colorless(sc).contains("Events: steps"), "the second Tab in the menu picked steps: " + sc);
    }

    /** Spec 042 AC-01, AC-02: the status line shows on real terminals, follows ui.statusLine, and a script can replace it. */
    @Test
    void statusLineOnRealTerminalsOnly() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("shopws"));
        Tui tui = live("hello\r");
        try (Session session = Session.open(
                tmp.resolve("home-st"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of("Hi."), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("ask · turn 1 · shopws"), "the default line after a turn: " + sc);
        assertTrue(sc.contains("\u001b[r") || sc.contains("\u001b[1;50r"), "a scroll region was set and reset: " + sc);

        screen.reset();
        Tui dumb = new Tui(terminal("hello\n/exit\n"), null);
        try (Session session = Session.open(
                tmp.resolve("home-st2"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(dumb.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of("Hi."), bus, turns))) {
            dumb.run(session);
        }
        assertFalse(screen().contains("· shopws"), "never on a dumb terminal: " + screen());

        screen.reset();
        Tui off = live("hello\r");
        try (Session session = Session.open(
                tmp.resolve("home-st3"),
                ws,
                Settings.parse("{\"ui\":{\"statusLine\":false}}", "t"),
                Session.Access.prompter(off.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of("Hi."), bus, turns))) {
            off.run(session);
        }
        assertFalse(screen().contains("· shopws"), "ui.statusLine false: " + screen());

        screen.reset();
        Path home = tmp.resolve("home-st4");
        Files.createDirectories(home.resolve(".jharness"));
        Path js = Files.writeString(
                home.resolve(".jharness/statusline.js"),
                "function status(s) { return 'custom turn ' + s.turn + ' in ' + s.workspace; }");
        Files.setPosixFilePermissions(js, java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"));
        Tui scripted = live("hello\r");
        try (Session session = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(scripted.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of("Hi."), bus, turns))) {
            scripted.run(session);
        }
        assertTrue(
                screen().contains("custom turn 0 in shopws"),
                "the script's line (JLine redraws only what changes after): " + screen());
    }

    /** Spec 042 AC-03: a broken script falls back to the default line, with an event and one notice. */
    @Test
    void aBrokenStatusScriptFallsBack() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("brokenws"));
        Path home = tmp.resolve("home-sb");
        Files.createDirectories(home.resolve(".jharness"));
        Path js = Files.writeString(
                home.resolve(".jharness/statusline.js"), "function status(s) { return {not: 'a string'}; }");
        Files.setPosixFilePermissions(js, java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"));
        Tui tui = live("hello\r");
        Path log;
        try (Session session = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of("Hi."), bus, turns))) {
            tui.run(session);
            log = session.logPath();
        }
        String sc = screen();
        assertTrue(sc.contains("ask · turn 1 · brokenws"), sc);
        assertEquals(1, sc.split("Status line script failed \\(type\\)", -1).length - 1, "one notice: " + sc);
        assertTrue(dev.jharness.events.SessionLog.read(log).stream()
                .anyMatch(e -> e.get("type").asText().equals("statusline.failed")
                        && e.get("reason").asText().equals("type")));
    }

    /** Spec 043 AC-05: a resumed session says what it continues, and the model gets the earlier turns. */
    @Test
    void resumeShowsWhereItLeftOff() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-res"));
        Path home = tmp.resolve("home-res");
        try (Session s = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(op -> dev.jharness.security.Prompter.Answer.ONCE),
                (bus, turns) -> ReplayProvider.ofReplies(List.of("Planned the shop."), bus, turns))) {
            s.turn("plan the shop", d -> {});
        }
        var saved = dev.jharness.agent.SessionState.find(home, ws, null);
        Tui tui = new Tui(terminal("/rewind 0\n/exit\n"), null);
        try (Session session = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter())
                        .resume(new dev.jharness.agent.SessionState.Resume(saved, false)),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(
                sc.contains("Resumed " + saved.session() + ": 1 turn, 2 messages; it began with \"plan the shop\"."),
                sc);
        assertTrue(sc.contains("Last reply: Planned the shop."), sc);
        assertTrue(sc.contains("before the session was resumed"), sc);
    }

    /** Spec 048 AC-05: /view prints the viewer's address, the same one on a second /view. */
    @Test
    void viewPrintsTheAddress() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-view"));
        Tui tui = new Tui(terminal("/view\n/view\n/exit\n"), null);
        try (Session session = Session.open(
                tmp.resolve("home-view"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        var m = java.util.regex.Pattern.compile("Watch: +(http://127\\.0\\.0\\.1:\\d+/\\?t=[A-Za-z0-9_-]+)")
                .matcher(sc);
        assertTrue(m.find(), sc);
        String first = m.group(1);
        assertTrue(m.find() && m.group(1).equals(first), "one viewer per session: " + sc);
        assertTrue(sc.contains("Read-only, on this machine only"), sc);
        assertFalse(sc.contains("Control:"), "spec 097: a terminal without raw keys has no control link: " + sc);
    }

    /** Spec 049 AC-03: /usage adds up this session's requests by agent, with the cost of a priced profile. */
    @Test
    void usagePrintsTokensAndCost() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-usage"));
        Tui tui = new Tui(terminal("/usage\nhello\n/usage\n/exit\n"), null);
        try (Session session = Session.open(
                tmp.resolve("home-usage"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> new ReplayProvider(
                                List.of(UsageTest.reply("Hi.", 1_000_000, 100_000, 400_000)), bus, turns)
                        .price(UsageTest.PRICE))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("No model requests yet."), sc);
        assertTrue(sc.contains("AGENT  REQUESTS  INPUT      OUTPUT   CACHE-READ  CACHE-WRITE  COST"), sc);
        assertTrue(sc.contains("main   1         1,000,000  100,000  400,000     0            $3.42"), sc);
        assertTrue(sc.contains("INPUT is the whole prompt, cached tokens included."), sc);
    }

    /** Spec 164, AC-09 and AC-10: check lines in the steps, /checks with the last results, and /checks off; none set says how. */
    @Test
    void checksShowTheirLinesAndChecksListsThem() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-checks"));
        Path home = tmp.resolve("home-checks");
        Files.createDirectories(home.resolve(".jharness/tools"));
        Files.writeString(home.resolve(".jharness/tools/gitv.json"), """
                {"description": "git checks", "executable": "git", "proxy": "none",
                 "operations": {"version": {"args": ["--version"]}, "bad": {"args": ["rev-parse", "--verify", "no-such-ref-164"]}}}
                """);
        Tui tui = new Tui(terminal("/checks\ngo\n/checks\n/checks off\n/checks maybe\n/exit\n"), null);
        try (Session session = Session.open(
                home,
                ws,
                Settings.parse("""
                {"permissions": {"mode": "auto"}, "checks": {"afterEdit": [{"tool": "gitv", "op": "version", "paths": ["*.txt"]}],
                 "beforeDone": [{"tool": "gitv", "op": "bad", "label": "bad ref"}], "maxContinues": 0}}
                """, "t"),
                Session.Access.prompter(tui.prompter()).trusted(true),
                (bus, turns) -> ReplayProvider.ofReplies(
                        List.of("```js\napi.writeFile('a.txt', 'new')\n```", "Done."), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("  gitv version (*.txt) · not run yet"), sc);
        assertTrue(sc.contains("▸ check gitv version: running"), sc);
        assertTrue(sc.contains("▸ check gitv version: passed ("), sc);
        assertTrue(sc.contains("▸ check bad ref: failed (exit "), sc);
        assertTrue(
                java.util.regex.Pattern.compile("Done\\.\n\n?▸ check bad ref: running")
                        .matcher(sc)
                        .find(),
                "after the reply, on a line of its own: " + sc);
        assertTrue(sc.contains("  fatal:"), "the first failing line: " + sc);
        assertTrue(sc.contains("▸ checks still fail: bad ref"), sc);
        assertTrue(sc.contains("  bad ref · failed in "), sc);
        assertTrue(sc.contains("Checks are off for this session; /checks on starts them again."), sc);
        assertTrue(sc.contains("Usage: /checks [on|off]"), sc);

        screen.reset();
        Tui none = new Tui(terminal("/checks\n/checks on\n/exit\n"), null);
        try (Session session = replaySession(tmp.resolve("home-checks2"), ws, "{}", none)) {
            none.run(session);
        }
        sc = screen();
        assertEquals(2, sc.split("No checks are set", -1).length - 1, sc);
    }

    /** Spec 143, AC-05: /reviewer with the reviewer off says so and how to turn it on. */
    @Test
    void reviewerOffSaysHowToTurnItOn() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-rev-off"));
        Tui tui = new Tui(terminal("/reviewer\n/exit\n"), null);
        try (Session session = replaySession(tmp.resolve("home-rev-off"), ws, "{}", tui)) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("The action reviewer is off. Turn it on in ~/.jharness/settings.json"), sc);
    }

    /** Spec 143, AC-04 and AC-05: /reviewer names the local reviewer, its state, its settings and this run's failure. */
    @Test
    void reviewerShowsItsStateAndReviews() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-rev"));
        Tui tui = new Tui(terminal("/reviewer\nwrite a\ny\n/reviewer\n/exit\n"), null);
        try (Session session = replaySession(
                tmp.resolve("home-rev"),
                ws,
                "{\"reviewer\": {\"enabled\": true, \"model\": \"local\"}}",
                tui,
                "```js\napi.writeFile('a.txt', 'new')\n```",
                "Done.")) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(
                sc.contains("Action reviewer: Laya on this machine, not downloaded (run jharness models pull laya)"),
                sc);
        assertTrue(sc.contains("asks below 0.60 (0.15 for build, write), denies below 0.02 · rule checks on"), sc);
        assertTrue(sc.contains("  timeoutMs 10000 · onError ask"), sc);
        assertTrue(sc.contains("Reviews: none yet"), sc);
        assertTrue(sc.contains("Reviews: 1 (0 allowed, 0 asked, 0 refused) · 1 failed"), sc);
        assertTrue(sc.contains("Last failure: writeFile: Laya is not downloaded (run jharness models pull laya)"), sc);
        assertTrue(sc.contains("Details: jharness log last --type review. --type reviewer."), sc);
        assertTrue(Files.readString(ws.resolve("a.txt")).equals("new"), "the user said yes");
    }

    /** Spec 024 AC-01, AC-02: "/" then Tab prints the help; "/mo" then Tab completes /model; other text keeps its Tab behavior. */
    @Test
    void slashTabPrintsTheHelpAndCompletesCommands() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws10"));
        Tui tui = new Tui(xterm("/\texit\r"), null, java.util.Map.of());
        try (Session session = Session.open(
                tmp.resolve("home10"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertEquals(1, sc.split("Commands:", -1).length - 1, "the help once, from Tab: " + sc);
        assertTrue(sc.contains("/network reload re-read both rules files"), sc);

        screen.reset();
        Tui tui2 = new Tui(xterm("/mode\tl\t\r/thi\t\r/exit\r"), null, java.util.Map.of());
        try (Session session = Session.open(
                tmp.resolve("home11"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui2.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui2.run(session);
        }
        sc = screen();
        assertTrue(sc.contains("No model profiles in settings.json."), "/model by Tab ran /model: " + sc);
        assertTrue(colorless(sc).contains("Thinking: shown"), "/thi + Tab ran /thinking: " + sc);
        assertFalse(sc.contains("Unknown command"), sc);

        screen.reset();
        Tui tui3 = new Tui(xterm("/e\txit\r"), null, java.util.Map.of());
        try (Session session = Session.open(
                tmp.resolve("home12"),
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui3.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui3.run(session);
        }
        sc = screen();
        assertTrue(
                sc.contains("vents")
                        && sc.contains("(show the event level and the session log file)")
                        && sc.contains("(quit (also /quit, /q, or Ctrl-D))"),
                "both matches listed with descriptions (JLine colors the typed /e): " + sc);
    }

    /** Spec 025: /agent lists the agents; the banner names the running one. */
    @Test
    void agentCommandAndBanner() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws13"));
        Path home = tmp.resolve("home13");
        Path d = Files.createDirectories(home.resolve(".jharness/agents/reviewer"));
        Files.writeString(d.resolve("agent.json"), "{\"description\":\"reviews\"}");
        Path t = Files.createDirectories(home.resolve(".jharness/agents/tester"));
        Files.writeString(t.resolve("agent.json"), "{\"description\":\"runs the tests\", \"model\": \"fast\"}");
        Tui tui = new Tui(terminal("/extensions agents\n/exit\n"), null);
        var reviewer = dev.jharness.agent.AgentDefinition.resolve(home, ws, false, "reviewer");
        try (Session session = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()).agent(reviewer),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("· agent reviewer ·"), sc);
        assertTrue(sc.matches("(?s).*\\| default  \\| the built-in agent +\\| the session's \\| built in .*"), sc);
        assertTrue(sc.matches("(?s).*\\| reviewer \\| reviews +\\| the session's \\| user, running now \\|.*"), sc);
        // Spec 088: the model column, and a blank line before the heading.
        assertTrue(sc.matches("(?s).*\\| Agent    \\| Description +\\| Model +\\| Where +\\|.*"), sc);
        assertTrue(sc.matches("(?s).*\\| tester   \\| runs the tests +\\| fast +\\| user +\\|.*"), sc);
        assertTrue(
                sc.matches(
                        "(?s).*/extensions agents\r?\n\r?\nCustom agents · start one with jharness --agent NAME, or /a-NAME TASK\n\\| Agent .*"),
                sc);
    }

    /** Spec 079, AC-06: /extensions functions lists the agent's functions and the files that didn't load. */
    @Test
    void extensionsListsFunctions() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-fn"));
        Path home = tmp.resolve("home-fn");
        Path d = Files.createDirectories(home.resolve(".jharness/functions"));
        Files.writeString(
                d.resolve("files.js"), "// The files that match a glob.\nfunction files(glob) { return []; }\n");
        Files.writeString(d.resolve("bad.js"), "function bad() {}\n");
        Tui tui = new Tui(terminal("/extensions functions\n/extensions nope\n/exit\n"), null);
        try (Session session = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("Functions · the agent's code calls fn.NAME"), sc);
        assertTrue(
                sc.matches("(?s).*\\| Function       \\| Description +\\| File                           \\|.*"), sc);
        assertTrue(
                sc.matches(
                        "(?s).*\\| fn.files\\(glob\\) \\| The files that match a glob. +\\| ~/.jharness/functions/files.js \\|.*"),
                sc);
        assertTrue(sc.contains("~/.jharness/functions/bad.js: the first line must be a // comment"), sc);
        assertTrue(sc.contains("Usage: /extensions [agents|commands|functions|skills|hooks|plugins|mcp|git]"), sc);
        assertFalse(sc.contains("Hooks ·"), "one kind only: " + sc);
    }

    /** Spec 081: /extensions KIND NAME shows one extension whole, each file as a code block /copy can take; Tab offers the names. */
    @Test
    void extensionsShowsOneInFull() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-one"));
        Path home = tmp.resolve("home-one");
        Path fd = Files.createDirectories(home.resolve(".jharness/functions"));
        String longText =
                "Numbered lines of a file as an array, 80 lines from line 1 by default; the last item says how to continue.";
        Files.writeString(
                fd.resolve("show.js"),
                "// " + longText + "\nfunction show(path, from, to) {\n  return ['```', path];\n}\n");
        Path ad = Files.createDirectories(home.resolve(".jharness/agents/reviewer"));
        Files.writeString(ad.resolve("agent.json"), "{\"description\":\"reviews\"}");
        Files.writeString(ad.resolve("prompt.md"), "Be strict.\n");
        Path cd = Files.createDirectories(home.resolve(".jharness/commands"));
        Files.writeString(cd.resolve("hi.md"), "Say hi to $ARGUMENTS.\n");
        Tui tui = new Tui(
                terminal(
                        "/extensions functions fn.show\n/extensions agents reviewer\n/extensions commands /c-hi\n/extensions functions nope\n/exit\n"),
                null);
        try (Session session = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            assertEquals(List.of("show"), Tui.argChoices("/extensions", List.of("functions"), session));
            assertEquals(List.of("reviewer"), Tui.argChoices("/extensions", List.of("agents"), session));
            tui.run(session);
        }
        String sc = screen();
        assertTrue(
                sc.contains("fn.show(path, from, to)\n" + longText + "\n~/.jharness/functions/show.js"),
                "the whole description: " + sc);
        assertTrue(
                sc.contains("show.js:\n````js\n// " + longText
                        + "\nfunction show(path, from, to) {\n  return ['```', path];\n}\n````"),
                "the file whole, in a fence its own backticks can't close: " + sc);
        assertTrue(
                sc.contains("agent.json:\n```json\n{\"description\":\"reviews\"}\n```")
                        && sc.contains("prompt.md:\n```markdown\nBe strict.\n```"),
                sc);
        assertTrue(sc.contains("/c-hi\n") && sc.contains("Say hi to $ARGUMENTS."), sc);
        assertTrue(sc.contains("No function nope. Known: show."), sc);
        assertEquals(4, tui.codeBlocks(), "each file is a numbered block for /copy");
    }

    /** Spec 082: /mount lists and adds, /unmount removes; Tab offers the mounts; an untrusted project mounts for the session. */
    @Test
    void mountAndUnmount() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-m"));
        Path home = tmp.resolve("home-m");
        Path other = Files.createDirectories(tmp.resolve("lgateway"));
        Tui tui = new Tui(
                terminal("/mount\n/mount " + other + "\n/mount\n/unmount " + other
                        + "\n/mount relative\n/unmount\n/exit\n"),
                null);
        try (Session session = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        String real = other.toRealPath().toString();
        assertTrue(sc.contains("No read-only mounts. /mount PATH adds one"), sc);
        assertTrue(
                sc.contains("Mounted " + real + " read-only for this session.")
                        && sc.contains("This project isn't trusted"),
                sc);
        assertTrue(sc.contains("| Mount") && sc.contains("| " + real) && sc.contains("this session only"), sc);
        assertTrue(sc.contains("Unmounted " + real + "."), sc);
        assertTrue(sc.contains("relative must be an absolute path"), sc);
        assertTrue(sc.contains("Usage: /unmount PATH"), sc);
    }

    @Test
    void thinkingShownDimOrHidden() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws6"));
        Tui tui = new Tui(terminal("one\n/thinking\ntwo\n/exit\n"), null);
        List<com.fasterxml.jackson.databind.JsonNode> lines = List.of(
                Json.object().put("thinking", "first idea\n").put("reply", "Answer one."),
                Json.object().put("thinking", "second idea\n").put("reply", "Answer two."));
        try (Session session = Session.open(
                tmp.resolve("home6"),
                ws,
                Settings.parse("{\"ui\":{\"thinking\":\"show\"}}", "t"),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> new ReplayProvider(lines, bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("first idea"), sc);
        assertTrue(sc.indexOf("first idea") < sc.indexOf("Answer one."), sc);
        assertTrue(sc.contains("Thinking: hidden"), sc);
        assertFalse(sc.contains("second idea"), sc);
        assertTrue(sc.contains("Answer two."), sc);
    }

    @Test
    void networkCommands() throws Exception {
        Path home = tmp.resolve("home7");
        Path ws = Files.createDirectories(tmp.resolve("ws7"));
        Files.createDirectories(home.resolve(".jharness"));
        Files.writeString(Session.generalNetworkRules(home), "default ask\n");
        Tui tui = new Tui(
                terminal(
                        "/network\n/network allow API.example.com:443\n/network deny *.ads.example.com\n/network allow bad!\n"
                                + "/network deny x.example.com --project\n/network remove *.ads.example.com\n/network remove nothing.example.com\n"
                                + "/network reload\n/network list\n/network frob\n/exit\n"),
                null);
        try (Session session = Session.open(
                home,
                ws,
                Settings.parse(
                        "{\"models\":{\"lan\":{\"provider\":\"openai-compatible\","
                                + "\"baseUrl\":\"http://192.168.68.140:1234/v1\",\"model\":\"q\"}}}",
                        "t"),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui.run(session);
            assertEquals(
                    dev.jharness.net.Rule.Action.ALLOW,
                    session.proxy()
                            .rules()
                            .decide("api.example.com", 443, java.net.InetAddress.ofLiteral("93.184.216.34"))
                            .action(),
                    "reloaded after the edit");
        }
        String sc = screen();
        assertTrue(sc.contains("General rules: " + Session.generalNetworkRules(home)), sc);
        assertTrue(sc.contains("  default ask"), sc);
        assertTrue(sc.contains("network.rules (project not trusted: only deny lines count)"), sc);
        assertTrue(sc.contains("Model endpoints, allowed automatically: 192.168.68.140:1234"), sc);
        assertTrue(sc.contains("Built-in denies (unless an allow names the address): 127.0.0.0/8"), sc);
        assertTrue(sc.contains("Added \"allow api.example.com:443\" to"), sc);
        assertTrue(sc.contains("Added \"deny *.ads.example.com\" to"), sc);
        assertTrue(sc.contains("bad host"), sc);
        assertTrue(sc.contains("This project isn't trusted"), sc);
        assertTrue(sc.contains("Removed 1 line(s)"), sc);
        assertTrue(sc.contains("No rule names nothing.example.com"), sc);
        assertTrue(sc.contains("Network rules reloaded."), sc);
        assertTrue(sc.contains("Usage: /network [list|allow X|deny X|remove X|reload] [--project]"), sc);
        assertEquals("default ask\nallow api.example.com:443\n", Files.readString(Session.generalNetworkRules(home)));
    }

    /** {@code /network ... --project} changes no file outside the project: not through a link in it, to add or to remove. */
    @Test
    void networkCommandsDoNotWriteThroughAProjectsLink() throws Exception {
        for (boolean folder : new boolean[] {true, false}) {
            Path home = Files.createDirectories(tmp.resolve("home-linked-" + folder));
            Path general = Session.generalNetworkRules(home);
            Files.createDirectories(general.getParent());
            Files.writeString(general, "allow kept.example.com\n");
            Path project =
                    Files.createDirectories(tmp.resolve("ws-linked-" + folder)).resolve(".jharness");
            if (folder) {
                Files.createSymbolicLink(project, general.getParent());
            } else {
                Files.createDirectories(project);
                Files.createSymbolicLink(project.resolve("network.rules"), general);
            }
            screen.reset();
            Tui tui = new Tui(
                    terminal("/network allow x.example.com --project\n/network remove kept.example.com --project\n"
                            + "/exit\n"),
                    null);
            try (Session session = Session.open(
                    home,
                    project.getParent(),
                    Settings.defaults(),
                    Session.Access.prompter(tui.prompter()).trusted(true),
                    (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
                tui.run(session);
            }
            assertEquals("allow kept.example.com\n", Files.readString(general), screen());
            assertEquals(3, screen().split("is a link", -1).length, screen());
            assertFalse(screen().contains("Added ") || screen().contains("Removed "), screen());
        }
    }

    /** Of a trusted project's rules behind a link only deny lines and a stricter default count, and {@code /network} says why. */
    @Test
    void networkSaysThatTheProjectsRulesAreALink() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home-link"));
        Path ws = Files.createDirectories(tmp.resolve("ws-link/.jharness")).getParent();
        Files.writeString(ws.resolve("shared.rules"), "allow a.example.com\n");
        Files.createSymbolicLink(ws.resolve(".jharness/network.rules"), Path.of("../shared.rules"));
        Tui tui = new Tui(terminal("/network\n/network allow x.example.com --project\n/exit\n"), null);
        try (Session session = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()).trusted(true),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("network.rules (is a link: only deny lines and a stricter default count)"), sc);
        assertTrue(sc.contains("doesn't write through it"), sc);
        assertFalse(sc.contains("trusted"), sc);
        assertEquals("allow a.example.com\n", Files.readString(ws.resolve("shared.rules")));
    }

    @Test
    void networkQuestion() throws Exception {
        Operation op = new Operation(
                "network",
                Operation.Kind.NETWORK,
                "connect api.example.com:443",
                Json.object().put("host", "api.example.com").put("port", 443));
        Tui tui = new Tui(terminal("a\n"), null);
        tui.prompter().idle = false;
        assertEquals(Prompter.Answer.ALWAYS, tui.prompter().ask(op));
        assertTrue(screen().contains("Allow network: connect api.example.com:443?"), screen());
    }

    /** Spec 117 AC-01 (F-08): /help wraps at word boundaries, each continuation indented, and keeps every word whole. */
    @Test
    void helpWrapsAtWordBoundaries() {
        for (int cols : new int[] {30, 50, 60, 100}) {
            String wrapped = Tui.wrapHelp(Tui.HELP, cols);
            for (String line : wrapped.split("\n")) {
                assertTrue(line.length() <= cols - 1, cols + " columns: " + line);
            }
            assertEquals(
                    java.util.Arrays.asList(Tui.HELP.trim().split("\\s+")),
                    java.util.Arrays.asList(wrapped.trim().split("\\s+")),
                    "the same words in the same order at " + cols);
            assertTrue(
                    wrapped.lines().noneMatch(l -> !l.isEmpty() && !l.startsWith(" ") && !l.endsWith(":")),
                    "continuations are indented");
        }
        String at100 = Tui.wrapHelp(Tui.HELP, 100);
        assertTrue(
                at100.contains(
                        "/answer [NAME]  answer a held question (main, or a background subagent's) and stay in the main\n"
                                + "                  chat"),
                at100);
        assertEquals(Tui.HELP, Tui.wrapHelp(Tui.HELP, 0), "a dumb terminal gets it as it is");
        assertEquals(Tui.HELP, Tui.wrapHelp(Tui.HELP, 400));
    }

    /** Spec 123 (release test F-07): prose wraps at word boundaries, keeps its indent, and leaves a long word whole. */
    @Test
    void wrapTextKeepsWordsWhole() {
        String text =
                "Trusting it lets its .jharness/settings.json loosen JHarness rules (permission mode, sandbox limits, mounts, models).";
        for (int cols : new int[] {30, 50, 60, 100}) {
            String wrapped = Tui.wrapText(text, cols);
            wrapped.lines().forEach(l -> assertTrue(l.length() <= cols - 1, cols + " columns: " + l));
            assertEquals(
                    java.util.Arrays.asList(text.split(" ")),
                    java.util.Arrays.asList(wrapped.split("[ \n]")),
                    "the same words at " + cols);
        }
        assertEquals("  line 3: a b\n  c d", Tui.wrapText("  line 3: a b c d", 14), "a continuation keeps the indent");
        String path = "/home/someone/" + "x".repeat(80) + "/s.jsonl";
        assertEquals("Session log:\n" + path, Tui.wrapText("Session log: " + path, 60), "a path stays whole");
        assertEquals(text, Tui.wrapText(text, 0), "a dumb terminal gets it as it is");
    }

    /** Spec 123 (F-07): the trust question at 100 columns, as in the finding, breaks between words. */
    @Test
    void theTrustQuestionWrapsForTheWindow() throws Exception {
        Terminal t = xterm("n\r");
        t.setSize(org.jline.terminal.Size.of(100, 30));
        Tui tui = new Tui(t, null);
        assertFalse(tui.askTrust(tmp));
        String sc = screen();
        // One column is kept free, so the line never reaches the last column (where the terminal cut "mo" / "unts").
        assertTrue(sc.contains("loosen JHarness rules (permission mode, sandbox\nlimits, mounts, models)."), sc);
    }

    /** Spec 123 (F-07): a start-up error after the trust question wraps too, as the TUI's terminal has a width. */
    @Test
    void aStartUpErrorWrapsForTheWindow() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Terminal t = xterm("n\r");
        t.setSize(org.jline.terminal.Size.of(100, 30));
        ByteArrayOutputStream err = new ByteArrayOutputStream();
        Main m = new Main();
        m.out = new java.io.PrintStream(new ByteArrayOutputStream(), true, StandardCharsets.UTF_8);
        m.err = new java.io.PrintStream(err, true, StandardCharsets.UTF_8);
        m.terminal = t;
        assertEquals(2, Main.run(m, "--home", home.toString(), "--cwd", ws.toString()));
        String e = err.toString(StandardCharsets.UTF_8);
        assertTrue(e.contains("jharness: no model selected"), e);
        e.lines().forEach(l -> assertTrue(l.length() <= 99, "longer than the window: " + l));
        assertTrue(e.contains("profiles are\ndefined in"), "cut between words, not in one: " + e);
    }

    /**
     * Spec 123 (release test F-04): closing the window ends the prompt's input, and clearing the status area then fails:
     * the terminal is closed, or writing to it gives an I/O error. That is a normal end, not a crash.
     */
    @Test
    void stoppingTheStatusAfterTheTerminalWentAwayIsQuiet() throws Exception {
        boolean[] broken = {false};
        java.io.OutputStream tty = new java.io.OutputStream() {
            @Override
            public void write(int b) throws java.io.IOException {
                if (broken[0]) {
                    throw new java.io.IOException("Input/output error");
                }
            }
        };
        var raw = new org.jline.terminal.Attributes();
        Terminal t = new ExternalTerminal(
                null,
                "test",
                "xterm-256color",
                new ByteArrayInputStream(new byte[0]),
                tty,
                StandardCharsets.UTF_8,
                Terminal.SignalHandler.SIG_DFL,
                false,
                raw,
                org.jline.terminal.Size.of(80, 24));
        Tui tui = new Tui(t, null);
        tui.screen.status = org.jline.utils.Status.getStatus(t);
        tui.screen.status.update(List.of(new org.jline.utils.AttributedString("status")));
        broken[0] = true;
        assertDoesNotThrow(tui.screen::stopStatus, "an I/O error");
        assertNull(tui.screen.status);
        Terminal closed = xterm("");
        Tui other = new Tui(closed, null);
        other.screen.status = org.jline.utils.Status.getStatus(closed);
        other.screen.status.update(List.of(new org.jline.utils.AttributedString("status")));
        closed.close();
        assertDoesNotThrow(other.screen::stopStatus, "a closed terminal");
        assertTrue(Tui.terminalGone(new java.io.IOError(new java.io.IOException("Input/output error"))));
        assertTrue(Tui.terminalGone(new IllegalStateException("Terminal has been closed")));
        assertFalse(Tui.terminalGone(new java.io.IOError(new java.io.InterruptedIOException())), "an interrupted read");
        assertFalse(Tui.terminalGone(new IllegalStateException("something else")), "a real failure is still reported");
    }

    /**
     * Spec 186 (release test round 3 F-04): slash commands' lines wrap at word boundaries for the window, colors and
     * all, as notices do; at 80 columns none is cut inside a word.
     */
    @Test
    void commandOutputWrapsAtWords() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-wrap"));
        Terminal t = xterm("/mode\r/reviewer\r/checks\r/network\r/exit\r");
        t.setSize(org.jline.terminal.Size.of(80, 30));
        Tui tui = new Tui(t, null);
        try (Session session = replaySession(tmp.resolve("home-wrap"), ws, "{}", tui)) {
            tui.run(session);
        }
        String plain = screen().replaceAll("\u001b\\[[0-9;?]*[a-zA-Z]", "").replace("\r", "");
        String joined = plain.replaceAll("\n +", " ").replace("\n", " ");
        assertTrue(
                joined.contains(
                        "Mode: ask (ask, accept-edits, plan or auto; Shift+Tab cycles ask, accept-edits and plan)"),
                plain);
        assertTrue(joined.contains("such as \"reviewer\": {\"enabled\": true, \"model\": \"local\"}"), plain);
        assertFalse(
                plain.contains("accept-edits a\nnd")
                        || plain.contains("\"re\nviewer\"")
                        || plain.contains("re\nviewer"),
                "cut inside a word: " + plain);
        for (String line : plain.split("\n")) {
            if (line.startsWith("Mode: ") || line.contains("action reviewer") || line.startsWith("Built-in denies")) {
                assertTrue(line.length() <= 79, "wider than the window: " + line);
            }
        }
    }

    /** Release test 4, F-A09: start-up notices wrap at words, commands to copy included. */
    @Test
    void startUpNoticesWrapAtWords() throws Exception {
        for (int columns : new int[] {80, 120}) {
            Path home = tmp.resolve("home-start-" + columns);
            Path tools = Files.createDirectories(home.resolve(".jharness/tools"));
            Files.writeString(tools.resolve("broken.json"), "{\"executable\": \"broken\", \"surprise\": true}");
            screen.reset();
            Terminal t = xterm("/exit\r");
            t.setSize(org.jline.terminal.Size.of(columns, 40));
            Tui tui = new Tui(t, null);
            try (Session session =
                    replaySession(home, Files.createDirectories(tmp.resolve("ws-start-" + columns)), "{}", tui)) {
                tui.run(session);
            }
            String plain = screen().replaceAll("\u001b\\[[0-9;?]*[a-zA-Z]", "").replace("\r", "");
            List<String> notice = plain.lines()
                    .dropWhile(l -> !l.startsWith("This JHarness ships tools"))
                    .limit(3)
                    .toList();
            assertTrue(notice.getFirst().length() < columns, "wider than the window: " + plain);
            assertTrue(String.join(" ", notice).contains("Add one with: jharness tools reset NAME"), plain);
            for (String l : plain.lines()
                    .filter(l -> l.startsWith("Tool broken is unavailable"))
                    .toList()) {
                assertTrue(l.length() < columns, "wider than the window: " + l);
            }
            assertTrue(plain.contains("Tool broken is unavailable"), plain);
        }
    }

    /** Release test 4, F-L11: a notice published while the session opens, before the screen listens, is still shown, once. */
    @Test
    void aNoticeFromTheSessionsOpeningShows() throws Exception {
        String notice = "The OS sandbox can't bind paths by descriptor here";
        Tui tui = new Tui(xterm("/exit\r"), null);
        try (Session session = Session.open(
                tmp.resolve("home-notice"),
                Files.createDirectories(tmp.resolve("ws-notice")),
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> {
                    bus.publish(turns.get(), "session.log_notice", Json.object().put("notice", notice));
                    return ReplayProvider.ofReplies(List.of(), bus, turns);
                })) {
            tui.run(session);
            assertEquals(List.of(), session.takeStartNotices());
        }
        assertEquals(2, screen().split(notice, -1).length, "shown once: " + screen());
    }

    /** A notice published while the screen starts, before it is cleared, is shown under the banner and not wiped. */
    @Test
    void aNoticeFromTheScreensStartIsNotWiped() throws Exception {
        String notice = "The rules file changed while the screen started";
        Tui tui = new Tui(xterm("/exit\r"), null);
        Session[] opened = new Session[1];
        tui.newDictation = host -> {
            opened[0].publish("session.log_notice", Json.object().put("notice", notice));
            return new Dictation(host, () -> null);
        };
        try (Session session = Session.open(
                tmp.resolve("home-start"),
                Files.createDirectories(tmp.resolve("ws-start")),
                Settings.defaults(),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            opened[0] = session;
            tui.run(session);
        }
        String sc = screen();
        assertEquals(2, sc.split(notice, -1).length, "shown once: " + sc);
        assertTrue(sc.indexOf(notice) > sc.lastIndexOf("\u001b[2J"), "after the screen was cleared: " + sc);
    }

    @Test
    void aStyledLineWrapsWithItsColors() {
        String red = "\u001b[31m";
        String line = red + "one two three four five six seven" + "\u001b[0m";
        String w = CommandWrap.wrap(line, 15, null);
        assertEquals("one two three\nfour five six\nseven", w.replaceAll("\u001b\\[[0-9;]*m", ""));
        assertTrue(w.split("\n")[1].contains("\u001b["), "each piece keeps its color: " + w);
        assertEquals("  short", CommandWrap.wrap("  short", 15, null));
        assertEquals("  aaaa bbbb\n  cccc", CommandWrap.wrap("  aaaa bbbb cccc", 12, null), "the indent stays");
        String link = "\u001b]8;;http://x\u001b\\" + "a very long link text over the width" + "\u001b]8;;\u001b\\";
        assertEquals(link, CommandWrap.wrap(link, 10, null), "other escapes are left alone");
    }
}
