package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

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

import com.fasterxml.jackson.databind.JsonNode;

import dev.jharness.agent.Session;
import dev.jharness.config.Settings;
import dev.jharness.events.Json;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;

/** Spec 097: the control link sends messages, answers questions, stops a turn and switches the mode of a live session. */
@org.junit.jupiter.api.Timeout(value = 60, threadMode = org.junit.jupiter.api.Timeout.ThreadMode.SEPARATE_THREAD)
class TuiBrowserControlTest {

    @TempDir
    Path tmp;
    final ByteArrayOutputStream screen = new ByteArrayOutputStream();
    final Tui[] tui = new Tui[1];
    Keys input;
    // Test code talks to the viewer as a browser would; product code has no client here.
    final HttpClient http = HttpClient.newBuilder().proxy(HttpClient.Builder.NO_PROXY).connectTimeout(Duration.ofSeconds(5)).build();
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
        Terminal t = new ExternalTerminal(null, "test", "xterm-256color", input = new Keys(keys), screen, StandardCharsets.UTF_8,
                Terminal.SignalHandler.SIG_DFL, false, raw, new org.jline.terminal.Size(200, 50));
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
        return Session.open(tmp.resolve("home-" + name), ws, Settings.parse("{}", "t"), Session.Access.prompter(tui[0].prompter()).trusted(true),
                (bus, turns) -> replay[0] = ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    private String controlToken() {
        String u = tui[0].viewer().controlUrl();
        return u.substring(u.indexOf("?t=") + 3);
    }

    private HttpResponse<String> post(String path, String json) throws Exception {
        int port = tui[0].viewer().port();
        return http.send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/control/" + path)).timeout(Duration.ofSeconds(10))
                .header("X-JHarness-Token", controlToken()).header("Origin", "http://127.0.0.1:" + port)
                .header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString(json)).build(),
                HttpResponse.BodyHandlers.ofString());
    }

    private JsonNode state() throws Exception {
        int port = tui[0].viewer().port();
        return Json.parse(http.send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/control/state"))
                .header("X-JHarness-Token", controlToken()).build(), HttpResponse.BodyHandlers.ofString()).body());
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

    /** The first waiting question's number, once one waits. */
    private long question() throws Exception {
        long end = System.nanoTime() + 10_000_000_000L;
        while (System.nanoTime() < end) {
            JsonNode q = state().path("questions");
            if (!q.isEmpty()) {
                return q.get(0).get("id").asLong();
            }
            Thread.sleep(50);
        }
        throw new AssertionError("no question waited");
    }

    /** AC-03, AC-04: a message from the browser runs a turn, and the browser answers its question; the terminal says so. */
    @Test
    void theBrowserSendsAMessageAndAnswersTheQuestion() throws Exception {
        live("/view\r", shows("Control: "),
                browser(() -> replies.add(post("send", "{\"text\":\"write the file\"}").body())),
                shows("Allow writeFile"),
                browser(() -> {
                    long id = question();
                    JsonNode st = state();
                    assertEquals("writeFile", st.path("questions").get(0).path("api").asText(), st.toString());
                    assertEquals(List.of("y", "a", "n"), Json.MAPPER.convertValue(st.path("questions").get(0).path("choices"), List.class));
                    replies.add(post("answer", "{\"id\":" + id + ",\"choice\":\"y\"}").body());
                }),
                shows("Written."), Keys.settled(() -> tui[0]), "/exit\r");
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
        assertEquals(List.of("{\"ok\":true,\"message\":\"Sent to the main agent.\"}", "{\"ok\":true,\"message\":\"Answered.\"}"), replies);
        var events = SessionLog.read(log);
        assertTrue(events.stream().anyMatch(e -> e.get("type").asText().equals("turn.started") && e.get("prompt").asText().equals("write the file")));
        assertEquals(List.of("send:started", "answer:once"), events.stream().filter(e -> e.get("type").asText().equals("web.control"))
                .map(e -> e.get("action").asText() + ":" + e.get("outcome").asText()).toList());
    }

    /** AC-05: the browser stops a running turn and switches the mode, but can't turn on auto mode. */
    @Test
    void theBrowserStopsATurnAndSwitchesTheMode() throws Exception {
        live("/view\r", shows("Control: "),
                browser(() -> replies.add(post("send", "{\"text\":\"spin\"}").body())),
                shows("running 2 lines"),
                browser(() -> {
                    replies.add(post("send", "{\"text\":\"and then this\"}").body());
                    replies.add(post("stop", "{}").body());
                }),
                shows("[interrupted]"), Keys.settled(() -> tui[0]),
                browser(() -> {
                    replies.add(post("stop", "{}").body());
                    replies.add(post("mode", "{\"mode\":\"plan\"}").body());
                    replies.add(post("mode", "{\"mode\":\"auto\"}").body());
                    replies.add(post("send", "{\"text\":\"/exit\"}").body());
                    replies.add(state().path("mode").asText());
                }),
                (BooleanSupplier) () -> replies.size() == 8, "/exit\r");
        try (Session s = open("stop", UNTIL_STOPPED, "Never.")) {
            tui[0].run(s);
            assertEquals("plan", s.permissionMode());
        }
        assertEquals(List.of("{\"ok\":true,\"message\":\"Sent to the main agent.\"}",
                "{\"ok\":true,\"message\":\"Queued: it goes to the main agent when this turn ends.\"}",
                "{\"ok\":true,\"message\":\"Stopping the turn.\"}",
                "{\"ok\":false,\"message\":\"No turn is running.\"}",
                "{\"ok\":true,\"message\":\"The mode is plan.\"}",
                "{\"ok\":false,\"message\":\"Auto mode is turned on in the terminal only (/mode auto).\"}",
                "{\"ok\":false,\"message\":\"Commands are typed in the terminal for now; the browser sends messages to the agent.\"}",
                "plan"), replies);
        String sc = screen();
        assertTrue(sc.contains("▸ from the browser: stop the turn"), sc);
        assertTrue(sc.contains("▸ from the browser: mode plan"), sc);
        assertFalse(sc.contains("Never."), "stopping dropped the queued message: " + sc);
    }

    private JsonNode act(String json) throws Exception {
        return Json.parse(post("act", json).body());
    }

    /** Spec 098 AC-02 to AC-05: the panels start a custom agent, change a todo list, and refuse what can't be done. */
    @Test
    void thePanelsStartAnAgentAndChangeTodos() throws Exception {
        Path a = Files.createDirectories(tmp.resolve("home-panels/.jharness/agents/jack"));
        Files.writeString(a.resolve("agent.json"), "{\"description\":\"checks things\"}");
        List<JsonNode> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        live("/view\r", shows("Control: "),
                browser(() -> {
                    JsonNode st = state();
                    assertEquals("jack", st.path("customAgents").get(0).path("name").asText(), st.toString());
                    assertEquals("checks things", st.path("customAgents").get(0).path("description").asText());
                    got.add(act("{\"action\":\"agent.start\",\"agent\":\"jack\",\"task\":\"check the build\"}"));
                    long end = System.nanoTime() + 10_000_000_000L;
                    while (System.nanoTime() < end && !state().path("agents").path(0).path("status").asText().equals("done")) {
                        Thread.sleep(50);
                    }
                    got.add(state().path("agents").get(0));
                    got.add(act("{\"action\":\"todo\",\"agent\":\"main\",\"change\":\"add\",\"value\":\"first item\"}"));
                    got.add(act("{\"action\":\"todo\",\"agent\":\"main\",\"change\":\"add\",\"value\":\"second item\"}"));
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
                    long end2 = System.nanoTime() + 10_000_000_000L;
                    while (System.nanoTime() < end2 && state().path("busy").asBoolean()) {
                        Thread.sleep(50);
                    }
                    got.add(state());
                }),
                (BooleanSupplier) () -> got.size() >= 20, "/exit\r");
        Path log;
        try (Session s = open("panels", "Checked everything.")) {
            log = s.logPath();
            tui[0].run(s);
        }
        assertEquals("{\"ok\":true,\"message\":\"Started jack as sub-1.\"}", got.get(0).toString());
        assertEquals("sub-1", got.get(1).path("name").asText(), got.get(1).toString());
        assertEquals("jack", got.get(1).path("customAgent").asText());
        assertEquals("check the build", got.get(1).path("task").asText());
        for (int i = 2; i <= 5; i++) {
            assertTrue(got.get(i).path("ok").asBoolean(), got.get(i).toString());
        }
        assertEquals("{\"main\":[{\"status\":\"done\",\"text\":\"first item\"}]}", got.get(6).toString());
        assertEquals("{\"ok\":false,\"message\":\"no agent sub-9 in this session\"}", got.get(7).toString());
        assertEquals("{\"ok\":false,\"message\":\"\\\"change\\\" is add, done or remove\"}", got.get(8).toString());
        assertEquals("{\"ok\":false,\"message\":\"No subagent is running.\"}", got.get(9).toString());
        assertEquals("{\"ok\":false,\"message\":\"No background process is running.\"}", got.get(10).toString());
        assertFalse(got.get(11).path("ok").asBoolean(), got.get(11).toString());
        assertEquals("{\"ok\":false,\"message\":\"unknown action rm\"}", got.get(12).toString());
        assertFalse(got.get(13).path("ok").asBoolean(), got.get(13).toString());
        assertEquals("{\"ok\":false,\"message\":\"no background process p-9\"}", got.get(14).toString());
        assertEquals("{\"ok\":true,\"message\":\"No file changes in the last turn.\"}", got.get(15).toString());
        assertTrue(got.get(16).has("ok"), got.get(16).toString());
        assertTrue(got.get(17).path("ok").asBoolean(), got.get(17).toString());
        assertTrue(got.get(18).path("ok").asBoolean(), got.get(18).toString());
        assertFalse(got.get(19).path("busy").asBoolean(), "the compact ended: " + got.get(19));
        assertEquals(20, got.size());
        String sc = screen();
        assertTrue(sc.contains("▸ from the browser: /a-jack check the build (sub-1)"), sc);
        assertTrue(sc.contains("▸ from the browser: /todos main add first item"), sc);
        assertTrue(sc.contains("▸ from the browser: /compact") && sc.contains("Compacting…"), sc);
        var acts = SessionLog.read(log).stream().filter(e -> e.get("type").asText().equals("web.control")).map(e -> e.get("action").asText()).toList();
        assertEquals(List.of("agent.start", "todo", "todo", "todo", "todo", "diff", "undo", "clear", "compact"), acts, "only what was done is logged");
    }
}
