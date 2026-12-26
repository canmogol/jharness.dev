package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.agent.Session;
import dev.jharness.config.Settings;
import dev.jharness.events.Json;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.testing.Await;
import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.function.BooleanSupplier;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.ExternalTerminal;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 097: the control link sends messages, answers questions, stops a turn and switches the mode of a live session. */
@org.junit.jupiter.api.Timeout(value = 60, threadMode = org.junit.jupiter.api.Timeout.ThreadMode.SEPARATE_THREAD)
class TuiBrowserControlTest {

    @TempDir
    Path tmp;

    final ByteArrayOutputStream screen = new ByteArrayOutputStream();
    final Tui[] tui = new Tui[1];
    Keys input;
    // Test code talks to the viewer as a browser would; product code has no client here.
    final HttpClient http = HttpClient.newBuilder()
            .proxy(HttpClient.Builder.NO_PROXY)
            .connectTimeout(Duration.ofSeconds(5))
            .build();
    final List<String> replies = new java.util.concurrent.CopyOnWriteArrayList<>();
    volatile Throwable failed;

    @org.junit.jupiter.api.AfterEach
    void keysRanThrough() {
        // A failed browser step first: it is why the keys stopped.
        assertNull(failed, () -> "a browser request failed: " + failed);
        if (input != null) {
            input.check();
        }
    }

    static final String UNTIL_STOPPED = "```js\nconst t = Date.now(); while (Date.now() - t < 20000) {}\n'slept'\n```";

    private Tui live(Object... keys) throws Exception {
        var raw = new org.jline.terminal.Attributes();
        raw.setInputFlag(org.jline.terminal.Attributes.InputFlag.ICRNL, false);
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
    }

    private String screen() {
        return screen.toString(StandardCharsets.UTF_8);
    }

    private BooleanSupplier shows(String text) {
        return () -> screen().contains(text);
    }

    private ReplayProvider[] replay = new ReplayProvider[1];

    private Session open(String name, String... replies) throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-" + name));
        return Session.open(
                tmp.resolve("home-" + name),
                ws,
                Settings.parse("{}", "t"),
                Session.Access.prompter(tui[0].prompter()).trusted(true).plugins(true),
                (bus, turns) -> replay[0] = ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    private String controlToken() {
        String u = tui[0].viewer().controlUrl();
        return u.substring(u.indexOf("?t=") + 3);
    }

    private HttpResponse<String> post(String path, String json) throws Exception {
        int port = tui[0].viewer().port();
        return http.send(
                HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/control/" + path))
                        .timeout(Duration.ofSeconds(10))
                        .header("X-JHarness-Token", controlToken())
                        .header("Origin", "http://127.0.0.1:" + port)
                        .header("Content-Type", "application/json")
                        .POST(HttpRequest.BodyPublishers.ofString(json))
                        .build(),
                HttpResponse.BodyHandlers.ofString());
    }

    private JsonNode state() throws Exception {
        int port = tui[0].viewer().port();
        return Json.parse(http.send(
                        HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/control/state"))
                                .header("X-JHarness-Token", controlToken())
                                .build(),
                        HttpResponse.BodyHandlers.ofString())
                .body());
    }

    /** A step that runs {@code action} on its own thread, as a browser would, and goes on at once. */
    private BooleanSupplier browser(Action action) {
        return () -> {
            Thread.ofPlatform().daemon().start(() -> {
                try {
                    action.run();
                } catch (Throwable e) {
                    failed = e;
                }
            });
            return true;
        };
    }

    interface Action {
        void run() throws Exception;
    }

    /** {@link #state()} for a condition that can't throw a checked exception. */
    private JsonNode stateNow() {
        try {
            return state();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    /** The first waiting question's number, once one waits. */
    private long question() throws Exception {
        Await.until("a waiting question", () -> !stateNow().path("questions").isEmpty());
        return state().path("questions").get(0).get("id").asLong();
    }

    /** AC-03, AC-04: a message from the browser runs a turn, and the browser answers its question; the terminal says so. */
    @Test
    void theBrowserSendsAMessageAndAnswersTheQuestion() throws Exception {
        live(
                "/view\r",
                shows("Control: "),
                browser(() -> replies.add(
                        post("send", "{\"text\":\"write the file\"}").body())),
                shows("Allow writeFile"),
                browser(() -> {
                    long id = question();
                    JsonNode st = state();
                    assertEquals(
                            "writeFile", st.path("questions").get(0).path("api").asText(), st.toString());
                    assertEquals(
                            List.of("y", "a", "n"),
                            Json.MAPPER.convertValue(st.path("questions").get(0).path("choices"), List.class));
                    replies.add(post("answer", "{\"id\":" + id + ",\"choice\":\"y\"}")
                            .body());
                }),
                shows("Written."),
                Keys.settled(() -> tui[0]),
                "/exit\r");
        Path log;
        Path ws;
        try (Session s = open("send", "```js\napi.writeFile('a.txt', 'hi')\n'ok'\n```", "Written.")) {
            log = s.logPath();
            ws = s.workspace().root();
            tui[0].run(s);
        }
        String sc = screen();
        assertTrue(sc.contains("Watch:   http://127.0.0.1:"), sc);
        assertTrue(sc.contains("Anyone with the control link can approve what the agent does."), sc);
        assertTrue(sc.contains("▸ from the browser: write the file"), sc);
        assertTrue(sc.contains("Answered in the browser: writeFile: yes"), sc);
        assertEquals("hi", Files.readString(ws.resolve("a.txt")));
        assertEquals(
                List.of(
                        "{\"ok\":true,\"message\":\"Sent to the main agent.\"}",
                        "{\"ok\":true,\"message\":\"Answered.\"}"),
                replies);
        var events = SessionLog.read(log);
        assertTrue(events.stream()
                .anyMatch(e -> e.get("type").asText().equals("turn.started")
                        && e.get("prompt").asText().equals("write the file")));
        // Spec 120: permission.decided says who answered.
        assertTrue(
                events.stream()
                        .anyMatch(e -> e.get("type").asText().equals("permission.decided")
                                && e.path("by").asText().equals("browser")),
                events.toString());
        assertEquals(
                List.of("send:started", "answer:once"),
                events.stream()
                        .filter(e -> e.get("type").asText().equals("web.control"))
                        .map(e -> e.get("action").asText() + ":"
                                + e.get("outcome").asText())
                        .toList());
    }

    /** AC-05: the browser stops a running turn and switches the mode; spec 099: auto mode too, said plainly in the terminal. */
    @Test
    void theBrowserStopsATurnAndSwitchesTheMode() throws Exception {
        live(
                "/view\r",
                shows("Control: "),
                browser(() -> replies.add(post("send", "{\"text\":\"spin\"}").body())),
                shows("running 2 lines"),
                browser(() -> {
                    replies.add(post("send", "{\"text\":\"and then this\"}").body());
                    // Spec 171: what can't run during a turn says what to do.
                    replies.add(act("{\"action\":\"clear\"}").toString());
                    replies.add(post("stop", "{}").body());
                }),
                shows("Stopped step 1 while its code ran."),
                shows("Queue done."),
                Keys.settled(() -> tui[0]),
                browser(() -> {
                    replies.add(post("stop", "{}").body());
                    replies.add(post("mode", "{\"mode\":\"plan\"}").body());
                    replies.add(post("mode", "{\"mode\":\"auto\"}").body());
                    replies.add(post("mode", "{\"mode\":\"turbo\"}").body());
                    replies.add(post("send", "{\"text\":\"/exit\"}").body());
                    replies.add(state().path("mode").asText());
                }),
                (BooleanSupplier) () -> replies.size() == 10,
                "/exit\r");
        Path log;
        try (Session s = open("stop", UNTIL_STOPPED, "Queue done.")) {
            log = s.logPath();
            tui[0].run(s);
            assertEquals("auto", s.permissionMode());
        }
        assertEquals(
                List.of(
                        "{\"ok\":true,\"message\":\"Sent to the main agent.\"}",
                        "{\"ok\":true,\"message\":\"Queued: it goes to the main agent when this turn ends.\"}",
                        "{\"ok\":false,\"message\":\"/clear can't run during the main agent's turn; send it again when the turn ends, or stop the turn now.\"}",
                        "{\"ok\":true,\"message\":\"Stopping the turn; the queued message goes next.\"}",
                        "{\"ok\":false,\"message\":\"No turn is running.\"}",
                        "{\"ok\":true,\"message\":\"The mode is plan.\"}",
                        "{\"ok\":true,\"message\":\"The mode is auto.\"}",
                        "{\"ok\":false,\"message\":\"The mode is one of ask, accept-edits, plan, auto.\"}",
                        "{\"ok\":false,\"message\":\"Slash commands aren't messages: run your /c- commands from the Commands panel, the rest in the terminal.\"}",
                        "auto"),
                replies);
        String sc = screen();
        assertTrue(sc.contains("▸ from the browser: stop the turn"), sc);
        assertTrue(sc.contains("▸ from the browser: mode plan"), sc);
        assertTrue(sc.contains("▸ from the browser: mode auto: every change now runs without asking"), sc);
        // Release test 4, F-A05: as with Esc, the queued message goes next.
        assertEquals(List.of("spin", "and then this"), prompts(log));
    }

    private static List<String> prompts(Path log) throws Exception {
        return SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("turn.started"))
                .map(e -> e.get("prompt").asText())
                .toList();
    }

    /** Release test 4, F-A05: Stop in the browser keeps a message queued at the prompt too. */
    @Test
    void theBrowsersStopKeepsAMessageQueuedInTheTerminal() throws Exception {
        live(
                "/view\r",
                shows("Control: "),
                "spin\r",
                shows("running 2 lines"),
                "typed here\r",
                shows("▸ queued: typed here"),
                browser(() -> {
                    replies.add(post("send", "{\"text\":\"sent there\"}").body());
                    replies.add(post("stop", "{}").body());
                }),
                shows("Queue done."),
                Keys.settled(() -> tui[0]),
                "/exit\r");
        Path log;
        try (Session s = open("stop-typed", UNTIL_STOPPED, "Queue done.")) {
            log = s.logPath();
            tui[0].run(s);
        }
        assertEquals(List.of("spin", "typed here\n\nsent there"), prompts(log));
        assertEquals("{\"ok\":true,\"message\":\"Stopping the turn; the 2 queued messages go next.\"}", replies.get(1));
    }

    /** In the home folder a network question says in the browser, too, that "always" counts in every project. */
    @Test
    void aNetworkQuestionNamesEveryProjectInTheHomeFolder() throws Exception {
        live(
                "/view\r",
                shows("Control: "),
                "go\r",
                shows("[a] always for every project"),
                browser(() -> {
                    JsonNode q = state().path("questions").get(0);
                    replies.add(q.path("always").asText());
                    replies.add(post("answer", "{\"id\":" + q.path("id").asLong() + ",\"choice\":\"n\"}")
                            .body());
                }),
                shows("Asked."),
                Keys.settled(() -> tui[0]),
                "/exit\r");
        Path home = Files.createDirectories(tmp.resolve("home-is-ws"));
        try (Session s = Session.open(
                home,
                home,
                Settings.parse("{}", "t"),
                Session.Access.prompter(tui[0].prompter()).trusted(true),
                (bus, turns) -> replay[0] = ReplayProvider.ofReplies(
                        List.of(
                                "```js\ntry { api.http({url: 'http://192.0.2.1:9/'}); } catch (e) { }\n'asked'\n```",
                                "Asked."),
                        bus,
                        turns))) {
            tui[0].run(s);
        }
        assertEquals("for every project", replies.getFirst());
    }

    private static final String SECOND = "```js\nconst t = Date.now(); while (Date.now() - t < 2500) {}\n'second'\n```";

    /** A second Stop right after the first, a double click, doesn't stop the queued message's turn, which starts at once. */
    @Test
    void aSecondStopLeavesTheQueuedMessagesTurn() throws Exception {
        live(
                "/view\r",
                shows("Control: "),
                "spin\r",
                shows("running 2 lines"),
                "the queued one\r",
                shows("▸ queued: the queued one"),
                browser(() -> {
                    replies.add(post("stop", "{}").body());
                    Await.until("the queued turn", () -> screen().contains("> the queued one"));
                    replies.add(post("stop", "{}").body());
                }),
                shows("Queue done."),
                Keys.settled(() -> tui[0]),
                "/exit\r");
        try (Session s = open("stop-twice", UNTIL_STOPPED, SECOND, "Queue done.")) {
            tui[0].run(s);
        }
        assertEquals("{\"ok\":true,\"message\":\"" + Tui.STOPPED_ALREADY + "\"}", replies.get(1), replies.toString());
        assertEquals(2, screen().split("Stopped ", -1).length, "one turn was stopped: " + screen());
    }

    /** The same for Esc pressed twice; a later Esc stops the queued message's turn. */
    @Test
    void aSecondEscLeavesTheQueuedMessagesTurnUntilLater() throws Exception {
        long[] started = new long[1];
        live(
                "spin\r",
                shows("running 2 lines"),
                "the queued one\r",
                shows("▸ queued: the queued one"),
                "\u001b",
                (BooleanSupplier) () -> {
                    started[0] = System.nanoTime();
                    return screen().contains("> the queued one");
                },
                "\u001b",
                shows(Tui.STOPPED_ALREADY),
                (BooleanSupplier) () -> System.nanoTime() - started[0] > 1_500_000_000L,
                "\u001b",
                (BooleanSupplier) () -> screen().split("Stopped ", -1).length == 3,
                Keys.settled(() -> tui[0]),
                "/exit\r");
        try (Session s = open("esc-twice", UNTIL_STOPPED, UNTIL_STOPPED, "Never.")) {
            tui[0].run(s);
        }
        assertFalse(screen().contains("Never."), screen());
    }

    @Test
    void aStopThatComesAsItsTurnEndsLeavesTheQueuedOne() throws Exception {
        stopAsTheTurnEnds(false);
    }

    @Test
    void anEscThatComesAsItsTurnEndsLeavesTheQueuedOne() throws Exception {
        stopAsTheTurnEnds(true);
    }

    /**
     * A Stop, or an Esc, that comes as its turn ends: the queued message's turn, which starts before the stop is sent on,
     * runs. The lock of the held questions keeps the stop back between the two.
     */
    private void stopAsTheTurnEnds(boolean esc) throws Exception {
        GatedModel[] model = new GatedModel[1];
        live(
                "/view\r",
                shows("Control: "),
                "first\r",
                (BooleanSupplier)
                        () -> model[0].calls("main") == 1 && !model[0].waiting().isEmpty(),
                "queued one\r",
                shows("▸ queued: queued one"),
                browser(() -> {
                    Thread stop;
                    synchronized (heldLock(tui[0].prompter())) {
                        stop = Thread.ofPlatform().daemon().start(() -> {
                            if (esc) {
                                tui[0].escStopsMainTurn();
                            } else {
                                try {
                                    post("stop", "{}");
                                } catch (Exception e) {
                                    failed = e;
                                }
                            }
                        });
                        Await.until("the stop to be on its way", TuiBrowserControlTest::stopIsHeldBack);
                        model[0].reply("main", "First done.");
                        Await.until(
                                "the queued turn to ask the model",
                                () -> model[0].calls("main") == 2
                                        && !model[0].waiting().isEmpty());
                    }
                    stop.join();
                    Await.until("the stop to be through", () -> !stopRuns());
                    if (!model[0].waiting().isEmpty()) {
                        model[0].reply("main", "Queue done.");
                    }
                }),
                (BooleanSupplier) () -> screen().contains("Queue done.") || screen().contains("Stopped "),
                Keys.settled(() -> tui[0]),
                "/exit\r");
        Path ws = Files.createDirectories(tmp.resolve("ws-late-" + esc));
        try (Session s = Session.open(
                tmp.resolve("home-late-" + esc),
                ws,
                Settings.parse("{}", "t"),
                Session.Access.prompter(tui[0].prompter()).trusted(true),
                (bus, turns) -> model[0] = new GatedModel(bus, turns))) {
            tui[0].run(s);
        }
        assertTrue(screen().contains("Queue done."), "esc " + esc + ": " + screen());
        assertFalse(screen().contains("Stopped "), "esc " + esc + ": " + screen());
    }

    /** The lock the held questions are under, which {@link TerminalPrompter#cancelHeld} takes; private to the prompter. */
    private static Object heldLock(TerminalPrompter p) throws ReflectiveOperationException {
        var held = TerminalPrompter.class.getDeclaredField("held");
        held.setAccessible(true);
        return held.get(p);
    }

    /** Whether a thread waits in {@link TerminalPrompter#cancelHeld}. */
    private static boolean stopIsHeldBack() {
        return Thread.getAllStackTraces().entrySet().stream()
                .anyMatch(e -> e.getKey().getState() == Thread.State.BLOCKED && in(e.getValue(), "cancelHeld"));
    }

    private static boolean stopRuns() {
        return Thread.getAllStackTraces().entrySet().stream()
                .anyMatch(e -> e.getKey().getName().equals("esc") || in(e.getValue(), "cancelHeld"));
    }

    private static boolean in(StackTraceElement[] stack, String method) {
        return java.util.Arrays.stream(stack).anyMatch(f -> f.getMethodName().equals(method));
    }

    /** Spec 115 AC-04: the state carries the terminal's status items for the page's header, and they follow the mode. */
    @Test
    void theStateCarriesTheStatusItems() throws Exception {
        live(
                "/view\r",
                shows("Control: "),
                browser(() -> {
                    replies.add(state().path("status").asText());
                    post("mode", "{\"mode\":\"plan\"}");
                    replies.add(state().path("status").asText());
                    // Spec 137: the header's branch, and a switch made outside JHarness.
                    replies.add(state().path("branch").asText());
                    Files.writeString(tmp.resolve("ws-status/.git/HEAD"), "ref: refs/heads/feature-y\n");
                    Await.until(
                            "the outside switch in the state",
                            () -> stateNow().path("branch").asText().equals("feature-y"));
                    replies.add(state().path("branch").asText());
                }),
                (BooleanSupplier) () -> replies.size() == 4,
                "/exit\r");
        Files.createDirectories(tmp.resolve("ws-status/.git"));
        Files.writeString(tmp.resolve("ws-status/.git/HEAD"), "ref: refs/heads/master\n");
        try (Session s = open("status", "Never.")) {
            tui[0].run(s);
        }
        assertEquals(List.of("master", "feature-y"), replies.subList(2, 4));
        assertTrue(replies.get(0).contains(" · ask"), replies.get(0));
        assertTrue(replies.get(1).contains(" · plan") && !replies.get(1).contains(" · ask"), replies.get(1));
        assertFalse(replies.get(0).contains("ws-status"), "the workspace is in the header already: " + replies.get(0));
    }

    private JsonNode act(String json) throws Exception {
        return Json.parse(post("act", json).body());
    }

    /** Spec 234: files that git changed aren't in the turn's diff, so /diff says that there may be some, here and there. */
    @Test
    void theDiffSaysWhenGitMayHaveChangedFiles() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-git"));
        for (List<String> c : List.of(
                List.of("init", "-q", "-b", "main"),
                List.of(
                        "-c",
                        "user.name=T",
                        "-c",
                        "user.email=t@example.invalid",
                        "commit",
                        "-q",
                        "--allow-empty",
                        "-m",
                        "x"),
                List.of("branch", "other"))) {
            List<String> cmd = new java.util.ArrayList<>(List.of("git"));
            cmd.addAll(c);
            assertEquals(
                    0, new ProcessBuilder(cmd).directory(ws.toFile()).start().waitFor());
        }
        String note =
                "The agent's git switch may have changed files in the last turn, which /diff doesn't show: look at"
                        + " git status and git log.";
        List<JsonNode> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        live(
                "go\r",
                shows("Switched it."),
                Keys.settled(() -> tui[0]),
                "/diff\r",
                shows("/diff doesn't show"),
                "/view\r",
                shows("Control: "),
                browser(() -> got.add(act("{\"action\":\"diff\"}"))),
                (BooleanSupplier) () -> !got.isEmpty(),
                "/exit\r");
        try (Session s = Session.open(
                tmp.resolve("home-git"),
                ws,
                Settings.parse("{\"permissions\":{\"mode\":\"auto\"}}", "t"),
                Session.Access.prompter(tui[0].prompter()).trusted(true).interactive(true),
                (bus, turns) -> replay[0] = ReplayProvider.ofReplies(
                        List.of("```js\napi.git({op: 'switch', branch: 'other'})\n```", "Switched it."), bus, turns))) {
            tui[0].run(s);
        }
        assertTrue(screen().contains(note), screen());
        assertFalse(screen().contains("No file changes in the last turn."), screen());
        assertEquals(note, got.getFirst().path("message").asText());
    }

    /** Spec 098 AC-02 to AC-05: the panels start a custom agent, change a todo list, and refuse what can't be done. */
    @Test
    void thePanelsStartAnAgentAndChangeTodos() throws Exception {
        Path a = Files.createDirectories(tmp.resolve("home-panels/.jharness/agents/jack"));
        Files.writeString(a.resolve("agent.json"), "{\"description\":\"checks things\"}");
        List<JsonNode> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        live(
                "/view\r",
                shows("Control: "),
                browser(() -> {
                    JsonNode st = state();
                    assertEquals(
                            "jack", st.path("customAgents").get(0).path("name").asText(), st.toString());
                    assertEquals(
                            "checks things",
                            st.path("customAgents").get(0).path("description").asText());
                    got.add(act("{\"action\":\"agent.start\",\"agent\":\"jack\",\"task\":\"check the build\"}"));
                    Await.until(
                            "the agent to be done",
                            () -> stateNow()
                                    .path("agents")
                                    .path(0)
                                    .path("status")
                                    .asText()
                                    .equals("done"));
                    got.add(state().path("agents").get(0));
                    got.add(act(
                            "{\"action\":\"todo\",\"agent\":\"main\",\"change\":\"add\",\"value\":\"first item\"}"));
                    got.add(act(
                            "{\"action\":\"todo\",\"agent\":\"main\",\"change\":\"add\",\"value\":\"second item\"}"));
                    got.add(act("{\"action\":\"todo\",\"agent\":\"main\",\"change\":\"done\",\"value\":\"1\"}"));
                    got.add(act("{\"action\":\"todo\",\"agent\":\"main\",\"change\":\"remove\",\"value\":\"2\"}"));
                    got.add(state().path("todos"));
                    got.add(act("{\"action\":\"todo\",\"agent\":\"sub-9\",\"change\":\"add\",\"value\":\"x\"}"));
                    got.add(act("{\"action\":\"todo\",\"agent\":\"main\",\"change\":\"rename\",\"value\":\"x\"}"));
                    got.add(act("{\"action\":\"agent.stop\",\"name\":\"all\"}"));
                    got.add(act("{\"action\":\"process.stop\",\"id\":\"all\"}"));
                    got.add(act("{\"action\":\"model\",\"name\":\"nope\"}"));
                    got.add(act("{\"action\":\"rm\"}"));
                    got.add(act("{\"action\":\"agent.start\",\"agent\":\"nobody\",\"task\":\"x\"}"));
                    got.add(act("{\"action\":\"process.stop\",\"id\":\"p-9\"}"));
                    got.add(act("{\"action\":\"diff\"}"));
                    got.add(act("{\"action\":\"undo\"}"));
                    got.add(act("{\"action\":\"clear\"}"));
                    got.add(act("{\"action\":\"compact\"}"));
                    Await.until(
                            "the session to be idle",
                            () -> !stateNow().path("busy").asBoolean());
                    got.add(state());
                    // Spec 148: the card's Close.
                    got.add(act("{\"action\":\"agent.close\",\"name\":\"sub-1\"}"));
                    got.add(act("{\"action\":\"agent.close\",\"name\":\"sub-1\"}"));
                    got.add(act("{\"action\":\"agent.close\",\"name\":\"sub-9\"}"));
                    got.add(state().path("agents").get(0));
                }),
                (BooleanSupplier) () -> got.size() >= 24,
                "/exit\r");
        Path log;
        try (Session s = open("panels", "Checked everything.")) {
            log = s.logPath();
            tui[0].run(s);
        }
        assertEquals(
                "{\"ok\":true,\"message\":\"Started jack as sub-1.\"}",
                got.get(0).toString());
        assertEquals("sub-1", got.get(1).path("name").asText(), got.get(1).toString());
        assertEquals("jack", got.get(1).path("customAgent").asText());
        assertEquals("check the build", got.get(1).path("task").asText());
        // Spec 131: a finished agent's card has its reply's first line and no current step; durationMs gives the
        // elapsed time.
        assertEquals(
                "Checked everything.",
                got.get(1).path("reply").asText(),
                got.get(1).toString());
        assertEquals("", got.get(1).path("current").asText());
        assertTrue(got.get(1).path("durationMs").asLong() >= 0, got.get(1).toString());
        // Spec 140: the model it runs, resolved at its start; this session's replay provider has no profile, so its
        // model id.
        assertEquals("replay", got.get(1).path("model").asText(), got.get(1).toString());
        assertEquals("replay", got.get(1).path("modelId").asText(), got.get(1).toString());
        for (int i = 2; i <= 5; i++) {
            assertTrue(got.get(i).path("ok").asBoolean(), got.get(i).toString());
        }
        assertEquals(
                "{\"main\":[{\"status\":\"done\",\"text\":\"first item\"}]}",
                got.get(6).toString());
        assertEquals(
                "{\"ok\":false,\"message\":\"no agent sub-9 in this session\"}",
                got.get(7).toString());
        assertEquals(
                "{\"ok\":false,\"message\":\"\\\"change\\\" is add, done or remove\"}",
                got.get(8).toString());
        assertEquals(
                "{\"ok\":false,\"message\":\"No subagent is running.\"}",
                got.get(9).toString());
        assertEquals(
                "{\"ok\":false,\"message\":\"No background process is running.\"}",
                got.get(10).toString());
        assertFalse(got.get(11).path("ok").asBoolean(), got.get(11).toString());
        assertEquals(
                "{\"ok\":false,\"message\":\"unknown action rm\"}", got.get(12).toString());
        assertFalse(got.get(13).path("ok").asBoolean(), got.get(13).toString());
        assertEquals(
                "{\"ok\":false,\"message\":\"no background process p-9\"}",
                got.get(14).toString());
        assertEquals(
                "{\"ok\":true,\"message\":\"No file changes in the last turn.\"}",
                got.get(15).toString());
        assertTrue(got.get(16).has("ok"), got.get(16).toString());
        assertTrue(got.get(17).path("ok").asBoolean(), got.get(17).toString());
        assertTrue(got.get(18).path("ok").asBoolean(), got.get(18).toString());
        assertFalse(got.get(19).path("busy").asBoolean(), "the compact ended: " + got.get(19));
        assertEquals("{\"ok\":true,\"message\":\"Closed sub-1.\"}", got.get(20).toString());
        assertEquals(
                "{\"ok\":true,\"message\":\"sub-1 was already closed\"}",
                got.get(21).toString());
        assertFalse(got.get(22).path("ok").asBoolean(), got.get(22).toString());
        assertFalse(got.get(23).path("open").asBoolean(), "closed, still listed: " + got.get(23));
        assertEquals("done", got.get(23).path("status").asText());
        assertEquals(24, got.size());
        String sc = screen();
        assertTrue(sc.contains("▸ from the browser: /close sub-1"), sc);
        assertTrue(sc.contains("▸ from the browser: /a-jack check the build (sub-1)"), sc);
        assertTrue(sc.contains("▸ from the browser: /todos main add first item"), sc);
        assertTrue(sc.contains("▸ from the browser: /compact") && sc.contains("Compacting…"), sc);
        var acts = SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("web.control"))
                .map(e -> e.get("action").asText())
                .toList();
        assertEquals(
                List.of(
                        "agent.start",
                        "todo",
                        "todo",
                        "todo",
                        "todo",
                        "diff",
                        "undo",
                        "clear",
                        "compact",
                        "agent.close",
                        "agent.close"),
                acts,
                "only what was done is logged");
    }

    /** Spec 128 AC-08, AC-13: the browser picks a plugin's actions and turns it off; a send action only returns its text. */
    @Test
    void theBrowserPicksAPluginsActionsAndTurnsItOff() throws Exception {
        Path d = Files.createDirectories(tmp.resolve("home-plugins/.jharness/plugins/note"));
        Files.writeString(d.resolve("plugin.json"), "{\"description\": \"notes\", \"events\": [\"turn.completed\"]}");
        Files.writeString(
                d.resolve("plugin.js"),
                "function init() { return {actions: [{id: 'ask', label: 'Ask', send: 'Summarize'}, {id: 'redo', label: 'Redo'}]}; }\n"
                        + "function onAction(id) { return {display: {line: 'ran ' + id}}; }");
        List<JsonNode> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        live(
                "/view\r",
                shows("Control: "),
                browser(() -> {
                    got.add(act("{\"action\":\"plugin.action\",\"plugin\":\"note\",\"id\":\"ask\"}"));
                    got.add(act("{\"action\":\"plugin.action\",\"plugin\":\"note\",\"id\":\"redo\"}"));
                    got.add(act("{\"action\":\"plugin.action\",\"plugin\":\"note\",\"id\":\"nope\"}"));
                    got.add(act("{\"action\":\"plugin.toggle\",\"plugin\":\"note\",\"on\":false}"));
                    got.add(act("{\"action\":\"plugin.toggle\",\"plugin\":\"note\",\"on\":\"yes\"}"));
                    got.add(state());
                }),
                (BooleanSupplier) () -> got.size() >= 6,
                "/exit\r");
        try (Session s = open("plugins")) {
            tui[0].run(s);
            assertEquals("off", s.plugins().getFirst().status());
        }
        assertEquals("{\"ok\":true,\"message\":\"Summarize\"}", got.get(0).toString());
        assertEquals(
                "{\"ok\":true,\"message\":\"Plugin note runs redo.\"}",
                got.get(1).toString());
        assertFalse(got.get(2).path("ok").asBoolean(), got.get(2).toString());
        assertEquals(
                "{\"ok\":true,\"message\":\"Plugin note is off.\"}", got.get(3).toString());
        assertFalse(got.get(4).path("ok").asBoolean(), got.get(4).toString());
        assertFalse(got.get(5).path("busy").asBoolean(), "nothing was sent to the agent");
        assertEquals(
                null,
                replay[0].requests().isEmpty() ? null : replay[0].requests().getFirst(),
                "no model request");
        String sc = screen();
        assertTrue(sc.contains("▸ from the browser: /plugins note ask"), sc);
        assertTrue(sc.contains("▸ from the browser: /plugins off note"), sc);
    }

    /** Spec 175 (AC-01): the pane's Reload reads the plugin folders again, as /plugins reload; the terminal notes it. */
    @Test
    void theBrowserReloadsThePlugins() throws Exception {
        Files.createDirectories(tmp.resolve("home-plugins/.jharness/plugins"));
        List<JsonNode> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        live(
                "/view\r",
                shows("Control: "),
                browser(() -> {
                    // Spec 179: with no plugin loaded the state says plugins may load, so the pane offers Reload
                    // plugins.
                    got.add(state().path("pluginsOn"));
                    Path d = Files.createDirectories(tmp.resolve("home-plugins/.jharness/plugins/late"));
                    Files.writeString(
                            d.resolve("plugin.json"), "{\"description\": \"late\", \"events\": [\"turn.completed\"]}");
                    Files.writeString(
                            d.resolve("plugin.js"),
                            "function init() { return {display: {line: 'here'}}; }\nfunction onEvents() { return {}; }");
                    got.add(act("{\"action\":\"plugins.reload\"}"));
                    got.add(act("{\"action\":\"plugins.reload\"}"));
                }),
                (BooleanSupplier) () -> got.size() >= 3,
                "/exit\r");
        try (Session s = open("plugins")) {
            tui[0].run(s);
            assertEquals(
                    List.of("late"),
                    s.plugins().stream().map(Session.Plugin::name).toList());
        }
        assertEquals("true", got.get(0).toString());
        assertEquals(
                "{\"ok\":true,\"message\":\"new plugin late (user), loaded.\"}",
                got.get(1).toString());
        assertEquals(
                "{\"ok\":true,\"message\":\"Plugins: nothing changed since they loaded.\"}",
                got.get(2).toString());
        String sc = screen();
        assertTrue(sc.contains("▸ from the browser: /plugins reload"), sc);
        assertTrue(sc.contains("▸ from the browser:   new plugin late (user), loaded"), sc);
        assertTrue(sc.contains("▸ from the browser: /plugins reload: nothing changed"), sc);
    }

    private void until(java.util.function.BooleanSupplier ok, String what) throws Exception {
        Await.until(what, ok);
    }

    private JsonNode quietState() {
        try {
            return state();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    /** Spec 099: the browser answers a subagent's held question, talks to it, runs a /c- command and rewinds a turn. */
    @Test
    void theBrowserAnswersAndTalksToSubagentsAndRunsCommands() throws Exception {
        Path home = tmp.resolve("home-more");
        Files.createDirectories(home.resolve(".jharness/agents/jack"));
        Files.writeString(home.resolve(".jharness/agents/jack/agent.json"), "{\"description\":\"writes things\"}");
        Files.createDirectories(home.resolve(".jharness/commands"));
        Files.writeString(home.resolve(".jharness/commands/hello.md"), "Say hello to $ARGUMENTS.");
        Path ws = tmp.resolve("ws-more");
        List<JsonNode> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        live(
                "/view\r",
                shows("Control: "),
                browser(() -> {
                    JsonNode st = state();
                    assertEquals(
                            "hello", st.path("commands").get(0).path("name").asText(), st.toString());
                    got.add(act("{\"action\":\"agent.start\",\"agent\":\"jack\",\"task\":\"write b\"}"));
                    until(() -> quietState().path("questions").size() == 1, "jack's held question");
                    JsonNode q = state().path("questions").get(0);
                    got.add(q);
                    got.add(act("{\"action\":\"agent.answer\",\"name\":\"sub-1\",\"choice\":\"z\"}"));
                    got.add(act("{\"action\":\"agent.answer\",\"name\":\"sub-1\",\"choice\":\"y\"}"));
                    got.add(act("{\"action\":\"agent.answer\",\"name\":\"sub-1\",\"choice\":\"y\"}"));
                    until(
                            () -> quietState()
                                    .path("agents")
                                    .path(0)
                                    .path("status")
                                    .asText()
                                    .equals("done"),
                            "jack to finish");
                    got.add(act("{\"action\":\"agent.talk\",\"name\":\"sub-1\",\"text\":\"hello\"}"));
                    until(
                            () -> !quietState()
                                            .path("agents")
                                            .path(0)
                                            .path("talkedTo")
                                            .asBoolean()
                                    && quietState()
                                            .path("agents")
                                            .path(0)
                                            .path("status")
                                            .asText()
                                            .equals("done"),
                            "the talk turn");
                    got.add(act("{\"action\":\"agent.talk\",\"name\":\"sub-9\",\"text\":\"hello\"}"));
                    got.add(Json.parse(
                            post("mode", "{\"mode\":\"accept-edits\"}").body()));
                    got.add(act("{\"action\":\"command\",\"name\":\"hello\",\"args\":\"world\"}"));
                    until(
                            () -> !quietState().path("busy").asBoolean()
                                    && quietState().path("turns").size() == 1,
                            "the command's turn");
                    got.add(act("{\"action\":\"command\",\"name\":\"nope\"}"));
                    got.add(act("{\"action\":\"rewind\",\"turn\":-1}"));
                    got.add(act("{\"action\":\"rewind\",\"turn\":"
                            + (state().path("turns").get(0).asInt() - 1) + "}"));
                }),
                (BooleanSupplier) () -> got.size() >= 12,
                "/exit\r");
        Files.createDirectories(ws);
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse("{}", "t"),
                Session.Access.prompter(tui[0].prompter()).trusted(true).interactive(true),
                (bus, turns) -> replay[0] = ReplayProvider.ofReplies(
                        List.of(
                                "```js\napi.writeFile('b.txt', 'from jack')\n'ok'\n```",
                                "Jack wrote it.",
                                "Hi from jack.",
                                "```js\napi.writeFile('c.txt', 'x')\n'ok'\n```",
                                "Hello, world."),
                        bus,
                        turns))) {
            tui[0].run(s);
            assertEquals("Hi from jack.", s.subagentReply("sub-1"));
        }
        assertTrue(got.get(0).path("ok").asBoolean(), got.get(0).toString());
        assertEquals("sub-1", got.get(1).path("agent").asText(), got.get(1).toString());
        assertEquals("writeFile", got.get(1).path("api").asText());
        assertTrue(
                got.get(1).path("diff").asText().contains("+from jack"),
                got.get(1).toString());
        assertEquals(
                "{\"ok\":false,\"message\":\"Answer y, a or n.\"}", got.get(2).toString());
        assertEquals("{\"ok\":true,\"message\":\"Answered sub-1.\"}", got.get(3).toString());
        // Spec 120: the late answer is told who answered and how.
        assertEquals(
                "{\"ok\":false,\"message\":\"Already answered in the browser: yes.\"}",
                got.get(4).toString());
        assertEquals("from jack", Files.readString(ws.resolve("b.txt")));
        assertEquals(
                "{\"ok\":true,\"message\":\"Sent to sub-1; its reply shows in the timeline.\"}",
                got.get(5).toString());
        assertFalse(got.get(6).path("ok").asBoolean(), got.get(6).toString());
        assertTrue(got.get(7).path("ok").asBoolean(), got.get(7).toString());
        assertEquals(
                "{\"ok\":true,\"message\":\"Sent /c-hello to the main agent.\"}",
                got.get(8).toString());
        assertEquals(
                "{\"ok\":false,\"message\":\"No command /c-nope.\"}", got.get(9).toString());
        assertEquals(
                "{\"ok\":false,\"message\":\"\\\"turn\\\" must be a turn number\"}",
                got.get(10).toString());
        assertTrue(got.get(11).path("ok").asBoolean(), got.get(11).toString());
        assertFalse(Files.exists(ws.resolve("c.txt")), "the rewind took c.txt back: " + got.get(11));
        String sc = screen();
        for (String n : List.of(
                "▸ from the browser: answered sub-1: writeFile: yes",
                "▸ from the browser: to sub-1: hello",
                "▸ from the browser: /c-hello world",
                "▸ from the browser: /rewind ")) {
            assertTrue(sc.contains(n), n + " in " + sc);
        }
    }

    /**
     * Spec 180 review I3: the browser's undo never forces, so over a file changed since the agent wrote it, it says to
     * resolve it or use --force in the terminal, never just "Use --force"; the file is left as it is.
     */
    @Test
    void theBrowsersUndoOverAChangedFileSendsForceToTheTerminal() throws Exception {
        Path home = tmp.resolve("home-undoconflict");
        Files.createDirectories(home.resolve(".jharness/commands"));
        Files.writeString(home.resolve(".jharness/commands/w.md"), "Write c.txt.");
        Path ws = tmp.resolve("ws-undoconflict");
        List<JsonNode> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        live(
                "/view\r",
                shows("Control: "),
                browser(() -> {
                    got.add(Json.parse(
                            post("mode", "{\"mode\":\"accept-edits\"}").body()));
                    got.add(act("{\"action\":\"command\",\"name\":\"w\"}"));
                    until(
                            () -> !quietState().path("busy").asBoolean()
                                    && quietState().path("turns").size() == 1,
                            "the command's turn");
                    Files.writeString(ws.resolve("c.txt"), "mine");
                    got.add(act("{\"action\":\"undo\"}"));
                }),
                (BooleanSupplier) () -> got.size() >= 3,
                "/exit\r");
        Files.createDirectories(ws);
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse("{}", "t"),
                Session.Access.prompter(tui[0].prompter()).trusted(true).interactive(true),
                (bus, turns) -> replay[0] = ReplayProvider.ofReplies(
                        List.of("```js\napi.writeFile('c.txt', 'x')\n'ok'\n```", "Wrote it."), bus, turns))) {
            tui[0].run(s);
        }
        String said = got.get(2).path("message").asText();
        assertTrue(
                said.contains("c.txt")
                        && said.contains("Resolve them, or run the same command with --force in the terminal"),
                got.get(2).toString());
        assertFalse(said.contains("Use --force"), said);
        assertEquals("mine", Files.readString(ws.resolve("c.txt")));
    }

    /** Spec 100: with web.hosts, /view prints the remote links, a pairing link with its QR code and the tailscale command. */
    @Test
    void viewPrintsRemoteLinksAndPairs() throws Exception {
        List<Integer> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        live(
                "/view\r",
                shows("tailscale serve --bg"),
                browser(() -> {
                    String sc = screen();
                    var m = java.util.regex.Pattern.compile("pair\\?c=([2-9A-Z]{4}-[2-9A-Z]{4})")
                            .matcher(sc);
                    assertTrue(m.find(), sc);
                    int port = tui[0].viewer().port();
                    got.add(http.send(
                                    HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/pair?c=2222-2222"))
                                            .build(),
                                    HttpResponse.BodyHandlers.ofString())
                            .statusCode());
                    got.add(http.send(
                                    HttpRequest.newBuilder(
                                                    URI.create("http://127.0.0.1:" + port + "/pair?c=" + m.group(1)))
                                            .build(),
                                    HttpResponse.BodyHandlers.ofString())
                            .statusCode());
                }),
                (BooleanSupplier) () -> got.size() == 2,
                shows("a browser paired through 127.0.0.1"),
                "/exit\r");
        Path ws = Files.createDirectories(tmp.resolve("My Website"));
        Path log;
        try (Session s = Session.open(
                tmp.resolve("home-remote"),
                ws,
                Settings.parse("{\"web\":{\"hosts\":[\"mac-mini.tail1a2b3.ts.net\"]}}", "t"),
                Session.Access.prompter(tui[0].prompter()).trusted(true),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
            log = s.logPath();
            tui[0].run(s);
        }
        assertEquals(List.of(403, 303), got);
        String sc = screen();
        assertTrue(
                sc.contains("Remote watch:   https://mac-mini.tail1a2b3.ts.net/my-website/?t="),
                "the path comes from the folder's name: " + sc);
        assertTrue(sc.contains("Remote control: https://mac-mini.tail1a2b3.ts.net/my-website/?t="), sc);
        assertTrue(
                sc.contains("Pair a phone or another computer")
                        && sc.contains("https://mac-mini.tail1a2b3.ts.net/my-website/pair?c="),
                sc);
        assertTrue(sc.contains("▀") || sc.contains("▄"), "a QR code in half blocks: " + sc);
        assertTrue(sc.matches("(?s).*tailscale serve --bg --set-path /my-website http://127\\.0\\.0\\.1:[0-9]+.*"), sc);
        assertTrue(sc.contains("set web.port"), "a random port is called out: " + sc);
        assertTrue(sc.contains("▸ from the browser: a wrong pairing code from 127.0.0.1"), sc);
        var acts = SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("web.control"))
                .map(e -> e.get("action").asText() + ":" + e.get("outcome").asText())
                .toList();
        assertEquals(List.of("pair:refused", "pair:paired"), acts);
    }

    /** Spec 100: a fixed web.port that is taken says so, and the session goes on. */
    @Test
    void aTakenWebPortIsReported() throws Exception {
        try (var taken = new java.net.ServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress())) {
            int port = taken.getLocalPort();
            live("/view\r", shows("is in use"), "/exit\r");
            try (Session s = Session.open(
                    tmp.resolve("home-port"),
                    Files.createDirectories(tmp.resolve("ws-port")),
                    Settings.parse("{\"web\":{\"port\":" + port + "}}", "t"),
                    Session.Access.prompter(tui[0].prompter()).trusted(true),
                    (bus, turns) -> ReplayProvider.ofReplies(List.of(), bus, turns))) {
                tui[0].run(s);
            }
            assertTrue(screen().contains("port " + port + " (web.port) is in use"), screen());
            assertNull(tui[0].viewer());
        }
    }
}
