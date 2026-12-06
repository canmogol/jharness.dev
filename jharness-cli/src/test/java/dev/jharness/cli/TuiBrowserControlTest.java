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
        if (input != null) {
            input.check();
        }
        assertNull(failed, () -> "a browser request failed: " + failed);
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
        long end = System.nanoTime() + 20_000_000_000L;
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
}
