package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.agent.Session;
import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.testing.Await;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.function.BooleanSupplier;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.ExternalTerminal;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 055: on a real terminal the main prompt reads while the main agent works. */
@org.junit.jupiter.api.Timeout(value = 40, threadMode = org.junit.jupiter.api.Timeout.ThreadMode.SEPARATE_THREAD)
class TuiLiveTest {

    @TempDir
    Path tmp;

    final ByteArrayOutputStream screen = new ByteArrayOutputStream();
    final Tui[] tui = new Tui[1];
    Keys input;

    /** Spec 084: a wait in the typed keys that gave up fails the test, naming the step. */
    @org.junit.jupiter.api.AfterEach
    void keysRanThrough() {
        if (input != null) {
            input.check();
        }
    }

    /** A turn that takes about 1.5 s, then its reply. */
    static final String SLOW = "```js\nconst t = Date.now(); while (Date.now() - t < 1500) {}\n'slept'\n```";
    /** A step only Esc ends: JLine takes about 1 s to tell a lone Esc from a key sequence, more on a slow runner. */
    static final String UNTIL_ESC = "```js\nconst t = Date.now(); while (Date.now() - t < 20000) {}\n'slept'\n```";

    private Tui live(Object... keys) {
        var raw = new org.jline.terminal.Attributes();
        raw.setInputFlag(org.jline.terminal.Attributes.InputFlag.ICRNL, false);
        try {
            Terminal t = new ExternalTerminal(
                    null,
                    "test",
                    "xterm-256color",
                    input = new Keys(keys),
                    screen,
                    StandardCharsets.UTF_8,
                    Terminal.SignalHandler.SIG_DFL,
                    false,
                    raw,
                    org.jline.terminal.Size.of(200, 50));
            tui[0] = new Tui(t, null, java.util.Map.of());
            return tui[0];
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }

    private String screen() {
        return screen.toString(StandardCharsets.UTF_8);
    }

    /** The screen without its escape codes. */
    private String plain() {
        return screen().replaceAll("\u001b(\\[[0-9;?>]*[a-zA-Z]|[78=>]|\\(.)", "");
    }

    private BooleanSupplier shows(String text) {
        return () -> screen().contains(text);
    }

    /** Spec 186: the second question of {@code write both} shows its choices, after its own diff. */
    private boolean secondQuestionAsks() {
        String p = plain();
        int at = p.indexOf("write a2.txt");
        return at >= 0 && p.indexOf("[y] once", at) >= 0;
    }

    private BooleanSupplier settled() {
        return Keys.settled(() -> tui[0]);
    }

    // Read as a step among the other steps of live(...), so it stays a method.
    @SuppressWarnings("UnnecessaryLambda")
    private BooleanSupplier running() {
        return () -> tui[0] != null && !tui[0].idle();
    }

    private ReplayProvider[] replay = new ReplayProvider[1];

    private Session open(String name, String settings, String... replies) throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-" + name));
        return Session.open(
                tmp.resolve("home-" + name),
                ws,
                Settings.parse(settings, "t"),
                Session.Access.prompter(tui[0].prompter()),
                (bus, turns) -> replay[0] = ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    /** How many turns {@code agent} started so far; 0 before the log exists. */
    private static int startedCount(Path log, String agent) {
        if (log == null || !Files.exists(log)) {
            return 0;
        }
        try {
            return (int) SessionLog.read(log).stream()
                    .filter(e -> e.get("type").asText().equals("turn.started")
                            && e.get("agent").asText().equals(agent))
                    .count();
        } catch (Exception e) {
            return -1;
        }
    }

    private static List<JsonNode> started(Path log) throws Exception {
        return SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("turn.started")
                        && e.get("agent").asText().equals("main"))
                .toList();
    }

    /** AC-01, AC-02: a message typed during a turn is queued and goes next; the prompt read it while the turn ran. */
    @Test
    void aMessageDuringATurnIsQueued() throws Exception {
        live("first\r", running(), "second\r", "third\r", shows("Second and third done."), settled(), "/exit\r");
        Path log;
        try (Session s = open("queue", "{}", SLOW, "First done.", "Second and third done.")) {
            log = s.logPath();
            tui[0].run(s);
        }
        String sc = screen();
        assertTrue(
                sc.contains("▸ queued: second (it goes to the main agent when this turn ends; Esc stops the turn)"),
                sc);
        assertTrue(sc.contains("▸ queued: third"), sc);
        assertTrue(
                sc.indexOf("▸ queued: second") < sc.indexOf("First done."), "queued while the first turn ran: " + sc);
        var turns = started(log);
        assertEquals(2, turns.size(), turns.toString());
        assertEquals("first", turns.get(0).get("prompt").asText());
        assertEquals("second\n\nthird", turns.get(1).get("prompt").asText(), "the queue went as one message");
        assertTrue(sc.contains("Second and third done."), sc);
    }

    /**
     * Spec 123 (release test F-06): a message queued during a turn doesn't stay in the middle of that turn's output as if
     * sent; only the dim "queued" line shows there. When the turn ends, the message shows ("> second"), with the thin
     * line under it before its reply (D-146).
     */
    @Test
    void aQueuedMessageShowsWhenItGoes() throws Exception {
        live("first\r", running(), "second\r", shows("▸ queued: second"), shows("Second done."), settled(), "/exit\r");
        try (Session s = open("queue-shown", "{}", SLOW, "First done.", "Second done.")) {
            tui[0].run(s);
        }
        String shown = screen().replaceAll("\u001b(\\[[0-9;?>]*[a-zA-Z]|[78=>]|\\(.)", "");
        int first = shown.indexOf("First done.");
        int echo = shown.lastIndexOf("> second");
        int reply = shown.indexOf("Second done.");
        assertTrue(
                first > 0 && echo > first && reply > echo,
                "the queued message shows after the first reply, before its own: " + shown);
    }

    /** AC-03: Esc on the prompt stops the turn, and a queued message goes next. */
    @Test
    void escStopsTheTurnAndTheQueueGoesNext() throws Exception {
        live(
                "go\r",
                shows("running 2 lines"),
                "instead do this\r",
                shows("▸ queued"),
                "\u001b",
                shows("Done instead."),
                settled(),
                "/exit\r");
        Path log;
        try (Session s = open("esc", "{}", UNTIL_ESC, "Done instead.")) {
            log = s.logPath();
            tui[0].run(s);
        }
        String sc = screen();
        // Spec 171: where the turn stood, not "[interrupted]".
        assertTrue(sc.contains("Stopped step 1 while its code ran."), sc);
        assertTrue(sc.contains("No files changed."), sc);
        assertFalse(sc.contains("[interrupted]"), sc);
        assertTrue(sc.indexOf("Done instead.") > sc.indexOf("Stopped step 1"), sc);
        var turns = started(log);
        assertEquals(
                List.of("go", "instead do this"),
                turns.stream().map(t -> t.get("prompt").asText()).toList());
    }

    /**
     * Spec 067 (changes 055 AC-04): on the main chat, the main agent's question takes the prompt at once; what was typed
     * comes back afterwards, and the answer stays out of the history.
     */
    @Test
    void aMainQuestionShowsAtOnceAndTheTypingComesBack() throws Exception {
        // The answer is typed once the question reads it: its "[y] once" prompt is on the screen, not just the
        // question.
        live(
                "write it\r",
                running(),
                "draft",
                shows("Allow writeFile"),
                shows("[y] once"),
                Keys.pause(300),
                "y\r",
                shows("Written."),
                settled(),
                " two\r",
                shows("Second."),
                settled(),
                "/exit\r");
        Path ws;
        Path log;
        try (Session s = open(
                "answer",
                "{}",
                "```js\nconst t = Date.now(); while (Date.now() - t < 800) {}\napi.writeFile('a.txt', 'new')\n```",
                "Written.",
                "Second.")) {
            ws = s.workspace().root();
            log = s.logPath();
            tui[0].run(s);
        }
        String sc = screen();
        assertFalse(sc.contains("/answer main to answer"), "no notice on the main chat: " + sc);
        assertTrue(sc.contains("The main agent asks:"), sc);
        // Release test finding F-07 (spec 104): the user never left the main chat, so nothing says "back".
        assertFalse(sc.contains("Back to the main chat"), sc);
        assertEquals("new", Files.readString(ws.resolve("a.txt")));
        var turns = started(log);
        assertEquals(
                List.of("write it", "draft two"),
                turns.stream().map(t -> t.get("prompt").asText()).toList(),
                "the typing came back");
        assertFalse(tui[0].historyLines().contains("y"), "an answer isn't a message: " + tui[0].historyLines());
        assertTrue(
                tui[0].historyLines().contains("write it"),
                tui[0].historyLines().toString());
        var events = SessionLog.read(log);
        assertTrue(events.stream()
                .anyMatch(e -> e.get("type").asText().equals("question.wait_ended")
                        && e.get("outcome").asText().equals("asked")));
    }

    /**
     * Spec 186 (release test round 3 F-03): a step that asks twice: the second question takes the prompt as soon as the
     * first is answered, and nothing says the main agent still waits for {@code /answer}.
     */
    @Test
    void aSecondQuestionOfTheSameStepFollowsWithoutAStillWaitingLine() throws Exception {
        live(
                "write both\r",
                running(),
                shows("a1.txt"),
                shows("[y] once"),
                Keys.pause(300),
                "y\r",
                (BooleanSupplier) this::secondQuestionAsks,
                Keys.pause(300),
                "y\r",
                shows("Both written."),
                settled(),
                "/exit\r");
        Path ws;
        try (Session s = open(
                "twice",
                "{}",
                "```js\nconst t = Date.now(); while (Date.now() - t < 800) {}\napi.writeFile('a1.txt', 'a'); api.writeFile('a2.txt', 'b')\n```",
                "Both written.")) {
            ws = s.workspace().root();
            tui[0].run(s);
        }
        String sc = plain();
        assertFalse(sc.contains("Still waiting"), sc);
        assertTrue(Files.exists(ws.resolve("a1.txt")) && Files.exists(ws.resolve("a2.txt")), sc);
    }

    /**
     * Spec 154 (D-190): keys typed as the main agent's question takes the prompt, after the prompt stopped reading and
     * before the question reads, come back in the prompt after the answer, in the order typed. Before, the watcher that
     * {@code /answer} starts read them and dropped them: CI lost "draft " this way.
     */
    @Test
    void keysTypedAsAQuestionTakesThePromptComeBack() throws Exception {
        java.util.concurrent.CountDownLatch typed = new java.util.concurrent.CountDownLatch(1);
        BooleanSupplier delivered = () -> {
            typed.countDown();
            return true;
        };
        live(
                "write it\r",
                running(),
                "dr",
                shows("The main agent asks:"),
                "aft",
                delivered,
                shows("[y] once"),
                Keys.pause(300),
                "y\r",
                shows("Written."),
                settled(),
                " two\r",
                shows("Second."),
                settled(),
                "/exit\r");
        // The question starts asking only once "aft" is in the terminal's input: typed after the prompt's read ended.
        tui[0].prompter().beforeAsk = () -> {
            try {
                assertTrue(typed.await(20, java.util.concurrent.TimeUnit.SECONDS), "the keys were typed");
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        };
        Path ws;
        Path log;
        try (Session s = open(
                "ahead",
                "{}",
                "```js\nconst t = Date.now(); while (Date.now() - t < 800) {}\napi.writeFile('a.txt', 'new')\n```",
                "Written.",
                "Second.")) {
            ws = s.workspace().root();
            log = s.logPath();
            tui[0].run(s);
        }
        assertTrue(Files.exists(ws.resolve("a.txt")), "the answer was y, not \"afty\": " + screen());
        assertEquals(
                List.of("write it", "draft two"),
                started(log).stream().map(t -> t.get("prompt").asText()).toList(),
                "the typing came back");
    }

    /**
     * Spec 154 (D-190): keys typed right after the answer, before the next prompt reads, come to that prompt as text,
     * after the restored typing; their Enter doesn't send it. The next Enter does.
     */
    @Test
    void keysTypedRightAfterTheAnswerReachThePrompt() throws Exception {
        Path[] log = new Path[1];
        int[] startedBeforeEnter = {-1};
        BooleanSupplier held = () -> {
            if (!plain().contains(Tui.TYPED_AHEAD) || !plain().contains("> draft two")) {
                return false;
            }
            startedBeforeEnter[0] = startedCount(log[0], "main");
            return true;
        };
        live(
                "write it\r",
                running(),
                "draft",
                shows("[y] once"),
                Keys.pause(300),
                "y\r two\r",
                held,
                Keys.pause(500),
                (BooleanSupplier) () -> {
                    startedBeforeEnter[0] = Math.max(startedBeforeEnter[0], startedCount(log[0], "main"));
                    return true;
                },
                "\r",
                shows("Second."),
                settled(),
                "/exit\r");
        try (Session s = open(
                "after",
                "{}",
                "```js\nconst t = Date.now(); while (Date.now() - t < 800) {}\napi.writeFile('a.txt', 'new')\n```",
                "Written.",
                "Second.")) {
            log[0] = s.logPath();
            tui[0].run(s);
        }
        assertEquals(1, startedBeforeEnter[0], "the typed-ahead Enter sent nothing");
        assertEquals(
                List.of("write it", "draft two"),
                started(log[0]).stream().map(t -> t.get("prompt").asText()).toList(),
                "the typing came back");
    }

    /**
     * Spec 154 (D-190): a message and its Enter typed while a switched-to subagent's turn runs aren't sent; its prompt
     * holds the text, under a dim line saying so, and one Enter then sends it once.
     */
    @Test
    void anEnterTypedAheadDuringASwitchedTurnSendsNothing() throws Exception {
        Path[] log = new Path[1];
        int[] beforeEnter = {-1};
        live(
                "go\r",
                shows("Started it."),
                settled(),
                "/switch sub-1\r",
                shows("[y] once"),
                Keys.pause(300),
                "y\r",
                Keys.pause(300),
                "now fix the tests\r",
                shows("Sub done."),
                (BooleanSupplier) () -> plain().contains(Tui.TYPED_AHEAD) && plain().contains("> now fix the tests"),
                Keys.pause(500),
                (BooleanSupplier) () -> {
                    beforeEnter[0] = startedCount(log[0], "sub-1");
                    return true;
                },
                "\r",
                shows("Fixed."),
                settled(),
                "/switch main\r",
                "/exit\r");
        Path ws = Files.createDirectories(tmp.resolve("ws-ahead-switch"));
        try (Session s = Session.open(
                tmp.resolve("home-ahead-switch"),
                ws,
                Settings.parse("{\"agent\": {\"autoTurns\": 0}}", "t"),
                Session.Access.prompter(tui[0].prompter()).interactive(true),
                (bus, turns) -> replay[0] = ReplayProvider.ofReplies(
                        List.of(
                                "```js\napi.spawnAgent({task: 'save c', background: true});\n"
                                        + "for (let i = 0; i < 400 && JSON.parse(api.agents())[0].status !== 'waiting'; i++) { const t = Date.now(); while (Date.now() - t < 50) {} }\n"
                                        + "JSON.parse(api.agents())[0].status\n```",
                                "```js\napi.writeFile('c.txt', 'saved')\n```",
                                "Started it.",
                                "```js\nconst t = Date.now(); while (Date.now() - t < 1500) {}\n'slept'\n```",
                                "Sub done.",
                                "Fixed."),
                        bus,
                        turns))) {
            log[0] = s.logPath();
            tui[0].run(s);
        }
        assertEquals(1, beforeEnter[0], "the typed-ahead Enter sent nothing to sub-1: " + plain());
        var prompts = SessionLog.read(log[0]).stream()
                .filter(e -> e.get("type").asText().equals("turn.started")
                        && e.get("agent").asText().equals("sub-1"))
                .map(e -> e.get("prompt").asText())
                .toList();
        assertEquals(2, prompts.size(), "sent once: " + prompts);
        assertTrue(prompts.getLast().endsWith("They say:\n\nnow fix the tests"), prompts.toString());
    }

    /** Spec 154: Enter joins typed-ahead text with a space, Backspace edits it, a last Enter adds nothing. */
    @Test
    void typedAheadKeysBecomeOneLineOfText() {
        assertEquals("now fix the tests", Tui.typedAheadText("now fix the tests\r"));
        assertEquals("fix it and then the docs", Tui.typedAheadText("fix it\rand then the docs\r\r"));
        assertEquals("/quit", Tui.typedAheadText("/quit\r"), "a command stays text");
        assertEquals("abd", Tui.typedAheadText("abc\u007fd"));
        assertEquals(" two", Tui.typedAheadText(" two\n"));
        assertEquals("a b", Tui.typedAheadText("a\tb"));
        assertEquals("", Tui.typedAheadText("\r"));
    }

    /**
     * Spec 154 (D-190): after /switch to a running subagent, keys typed while its turn runs, before its question and after
     * the answer, come to its prompt when the turn ends; the question reads only its answer. Before, the watcher
     * dropped them, and it started after the question could already be asking, so the two could read the same keys.
     */
    @Test
    void keysTypedWhileASwitchedSubagentRunsReachItsPrompt() throws Exception {
        java.util.concurrent.CountDownLatch typed = new java.util.concurrent.CountDownLatch(1);
        BooleanSupplier delivered = () -> {
            typed.countDown();
            return true;
        };
        live(
                "go\r",
                shows("Started it."),
                settled(),
                "/switch sub-1\r",
                shows("Talking to sub-1"),
                "hel",
                delivered,
                shows("[y] once"),
                Keys.pause(300),
                "y\rlo",
                shows("Saved c.txt."),
                (BooleanSupplier) () -> plain().contains("sub-1> hello"),
                "\r",
                shows("Hi."),
                settled(),
                "/switch main\r",
                "/exit\r");
        tui[0].prompter().beforeAsk = () -> {
            try {
                assertTrue(typed.await(20, java.util.concurrent.TimeUnit.SECONDS), "the keys were typed");
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        };
        Path ws = Files.createDirectories(tmp.resolve("ws-switch"));
        Path log;
        try (Session s = Session.open(
                tmp.resolve("home-switch"),
                ws,
                Settings.parse("{\"agent\": {\"autoTurns\": 0}}", "t"),
                Session.Access.prompter(tui[0].prompter()).interactive(true),
                (bus, turns) -> replay[0] = ReplayProvider.ofReplies(
                        List.of(
                                "```js\napi.spawnAgent({task: 'save c', background: true});\n"
                                        + "for (let i = 0; i < 400 && JSON.parse(api.agents())[0].status !== 'waiting'; i++) { const t = Date.now(); while (Date.now() - t < 50) {} }\n"
                                        + "JSON.parse(api.agents())[0].status\n```",
                                "```js\napi.writeFile('c.txt', 'saved')\n```",
                                "Started it.",
                                "Saved c.txt.",
                                "Hi."),
                        bus,
                        turns))) {
            log = s.logPath();
            tui[0].run(s);
        }
        assertEquals("saved", Files.readString(ws.resolve("c.txt")), "the answer was y: " + screen());
        var prompts = SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("turn.started")
                        && e.get("agent").asText().equals("sub-1"))
                .map(e -> e.get("prompt").asText())
                .toList();
        assertTrue(
                prompts.getLast().endsWith("They say:\n\nhello"),
                "the keys typed during its turn came to its prompt: " + prompts + " " + plain());
    }

    /**
     * Spec 123 (release test F-02): while the main agent's question waits for the user, the waiting line doesn't show
     * or count; it comes back once the question is answered and the code goes on.
     */
    @Test
    void theWaitingLineHidesWhileAQuestionWaits() throws Exception {
        boolean[] shownWhileAsked = {true};
        BooleanSupplier look = () -> {
            WaitingLine w = tui[0].screen.waiting;
            shownWhileAsked[0] = w == null || w.active();
            return true;
        };
        live("write it\r", shows("[y] once"), Keys.pause(600), look, "y\r", shows("Written."), settled(), "/exit\r");
        try (Session s = open("asked", "{}", "```js\napi.writeFile('a.txt', 'new')\n```", "Written.")) {
            tui[0].run(s);
        }
        assertFalse(shownWhileAsked[0], "the waiting line was on while the question waited: " + screen());
    }

    /**
     * Spec 084: a prompt that starts reading late, as on a slow or busy machine, is still woken for the main agent's
     * question. Before, the question tried for 500 ms and then waited for the user's next Enter.
     */
    @Test
    void aQuestionWakesAPromptThatStartsLate() throws Exception {
        live("write it\r", shows("Allow writeFile"), Keys.pause(300), "y\r", shows("Written."), settled(), "/exit\r");
        int[] reads = {0};
        tui[0].beforeRead = () -> {
            if (++reads[0] != 2) {
                return;
            }
            // The read after "write it": the loop has passed its check, the question is held, and the read starts 1 s
            // later.
            try {
                Await.until("the question to be held", () -> tui[0].prompter().holding());
                Thread.sleep(1000); // real time: the read starting late is what this test is about
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        };
        Path ws;
        try (Session s = open("late", "{}", "```js\napi.writeFile('a.txt', 'new')\n```", "Written.")) {
            ws = s.workspace().root();
            tui[0].run(s);
        }
        assertTrue(screen().contains("The main agent asks:"), screen());
        assertEquals("new", Files.readString(ws.resolve("a.txt")));
    }

    /** Spec 067: n at the question denies it; the turn goes on without the change. */
    @Test
    void noDeniesTheQuestion() throws Exception {
        live(
                "write it\r",
                shows("Allow writeFile"),
                Keys.pause(300),
                "n\r",
                shows("Not written."),
                settled(),
                "/exit\r");
        Path ws;
        try (Session s = open(
                "deny",
                "{}",
                "```js\ntry { api.writeFile('a.txt', 'new') } catch (e) { 'denied' }\n```",
                "Not written.")) {
            ws = s.workspace().root();
            tui[0].run(s);
        }
        assertFalse(Files.exists(ws.resolve("a.txt")));
        assertFalse(tui[0].historyLines().contains("n"), tui[0].historyLines().toString());
    }

    /**
     * Spec 123 (release test F-01): a taller window keeps the conversation. Terminals such as tmux bring scrolled-off
     * lines back into view when the window grows, which moves the old status line down with them; JLine's status
     * resize cleared the rows from the old status line's row down, which now held the last lines of the reply. Only the
     * new status row may be cleared by row number; what is below the prompt is erased from the cursor.
     */
    @Test
    void aTallerWindowClearsNoRowAboveTheNewStatusArea() throws Exception {
        int[] mark = {-1};
        BooleanSupplier grow = () -> {
            mark[0] = screen.size();
            tui[0].terminal.setSize(org.jline.terminal.Size.of(200, 60));
            tui[0].terminal.raise(Terminal.Signal.WINCH);
            return true;
        };
        live("hello\r", shows("Hi there."), settled(), grow, Keys.pause(500), "/exit\r");
        try (Session s = open("grow", "{}", "Hi there.")) {
            tui[0].run(s);
        }
        assertTrue(mark[0] > 0, "the window grew");
        String after = screen();
        String resized = new String(screen.toByteArray(), mark[0], screen.size() - mark[0], StandardCharsets.UTF_8);
        var m = java.util.regex.Pattern.compile("\u001b\\[(\\d+);1H\u001b\\[K").matcher(resized);
        while (m.find()) {
            assertTrue(
                    Integer.parseInt(m.group(1)) >= 60,
                    "a row above the new status line was cleared: row " + m.group(1) + " in " + resized);
        }
        assertTrue(after.contains("Hi there."), after);
    }

    /** AC-05: commands that change the conversation wait; others work; /exit stops the turn and quits. */
    @Test
    void commandsDuringATurn() throws Exception {
        live(
                "go\r",
                running(),
                "/undo\r",
                "/clear\r",
                "/model other\r",
                "/switch sub-1\r",
                "/usage\r",
                shows("/switch can't run"),
                "/exit\r");
        long start = System.nanoTime();
        try (Session s = open(
                "cmds",
                "{}",
                "```js\nconst t = Date.now(); while (Date.now() - t < 20000) {}\n'slept'\n```",
                "unused")) {
            tui[0].run(s);
        }
        assertTrue(System.nanoTime() - start < 15_000_000_000L, "/exit didn't wait for the 20 s turn");
        String sc = screen();
        assertTrue(
                sc.contains(
                        "/undo can't run during the main agent's turn; send it again when the turn ends, or Esc stops the turn now."),
                sc);
        // Spec 171: /model is checked and queued, not refused.
        assertFalse(sc.contains("/model other will apply"), "an unknown profile isn't queued: " + sc);
        assertTrue(sc.contains("/clear can't run during the main agent's turn"), sc);
        assertTrue(sc.contains("/switch can't run during"), sc);
        assertTrue(
                sc.contains("Usage this session:") || sc.contains("No model requests yet."),
                "/usage works meanwhile: " + sc);
        assertTrue(sc.contains("Stopping the main agent's turn."), sc);
    }

    /** AC-01 with spec 054: a finished background subagent starts a main turn while the prompt keeps reading. */
    @Test
    void anAutomaticTurnRunsBehindTheLivePrompt() throws Exception {
        live("go\r", shows("All three done."), settled(), "/exit\r");
        try (Session s = open(
                "auto",
                "{}",
                "```js\napi.spawnAgent({task: 'count TODOs', background: true});\n"
                        + "for (let i = 0; i < 400 && JSON.parse(api.agents())[0].status === 'running'; i++) { const t = Date.now(); while (Date.now() - t < 50) {} }\n'started'\n```",
                "Found 3 TODOs.",
                "Started it.",
                "All three done.")) {
            tui[0].run(s);
        }
        String sc = screen();
        assertTrue(sc.contains("▸ the main agent goes on with the finished subagents' replies (Esc stops it)"), sc);
        assertTrue(sc.contains("All three done."), sc);
    }
}
