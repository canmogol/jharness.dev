package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import dev.jharness.config.ModelProfile;
import dev.jharness.config.Settings;
import dev.jharness.events.BodyLog;
import dev.jharness.events.Json;
import dev.jharness.events.SessionLog;
import dev.jharness.events.SessionLogs;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.io.PrintStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 206: {@code --log-model-bodies} on a real {@code -p} run, and {@code jharness log --bodies}. */
class LogBodiesTest {

    static final String KEY = "sk-local-0123456789abcdefXYZ";

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    HttpServer server;
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    ByteArrayOutputStream err = new ByteArrayOutputStream();

    @BeforeEach
    void setUp() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        server = HttpServer.create(new InetSocketAddress(java.net.InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/v1/", LogBodiesTest::answer);
        server.start();
        String base = "http://127.0.0.1:" + server.getAddress().getPort() + "/v1";
        Files.createDirectories(home.resolve(".jharness"));
        Files.writeString(
                Settings.userFile(home),
                "{\"model\":\"local\",\"models\":{\"local\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"" + base
                        + "\",\"model\":\"q\",\"apiKeyEnv\":\"LOCAL_KEY\",\"contextWindow\":32768}}}");
        Path secrets = home.resolve(".jharness/secrets");
        Files.writeString(secrets, "LOCAL_KEY=" + KEY + "\n");
        Files.setPosixFilePermissions(secrets, PosixFilePermissions.fromString("rw-------"));
    }

    @AfterEach
    void tearDown() {
        server.stop(0);
    }

    /** A chat reply that echoes the authorization header and carries an escape sequence; 404 for the lookups. */
    private static void answer(HttpExchange x) throws IOException {
        x.getRequestBody().readAllBytes();
        if (!x.getRequestURI().getPath().endsWith("/chat/completions")) {
            x.sendResponseHeaders(404, -1);
            x.close();
            return;
        }
        String auth = String.valueOf(x.getRequestHeaders().getFirst("authorization"));
        x.getResponseHeaders().add("content-type", "text/event-stream");
        x.sendResponseHeaders(200, 0);
        try (OutputStream o = x.getResponseBody()) {
            o.write(
                    ("data: {\"id\":\"c-1\",\"object\":\"chat.completion.chunk\",\"created\":1700000000,\"model\":\"q\","
                                    + "\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Done.\"}}],\"echo\":\"" + auth
                                    + "\"}\n\n"
                                    + ": \u001b[31mred\n"
                                    + "data: {\"id\":\"c-1\",\"object\":\"chat.completion.chunk\",\"created\":1700000000,\"model\":\"q\","
                                    + "\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n"
                                    + "data: [DONE]\n\n")
                            .getBytes(StandardCharsets.UTF_8));
        }
    }

    private int run(String... args) {
        out = new ByteArrayOutputStream();
        err = new ByteArrayOutputStream();
        Main m = new Main();
        m.out = new PrintStream(out, true, StandardCharsets.UTF_8);
        m.err = new PrintStream(err, true, StandardCharsets.UTF_8);
        return Main.run(m, args);
    }

    private String out() {
        return out.toString(StandardCharsets.UTF_8);
    }

    private Path sessionLog() throws Exception {
        return SessionLogs.resolve(home, ws, "last");
    }

    @Test
    void theFlagLogsAPrintRunsBodiesAndLogShowsThem() throws Exception {
        assertEquals(
                0,
                run("--home", home.toString(), "--cwd", ws.toString(), "--log-model-bodies", "-p", "say done"),
                err.toString(StandardCharsets.UTF_8));
        Path bodies = BodyLog.beside(sessionLog());
        assertTrue(Files.isRegularFile(bodies));
        assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(bodies)));
        String text = Files.readString(bodies);
        assertFalse(text.contains(KEY), "the key reached the body log");
        assertTrue(text.contains("Bearer [redacted]"), text);

        List<JsonNode> events = SessionLog.read(sessionLog());
        JsonNode started = events.stream()
                .filter(e -> e.path("type").asText().equals("session.started"))
                .findFirst()
                .orElseThrow();
        assertEquals(bodies.toString(), started.path("bodyLog").asText());
        JsonNode request = events.stream()
                .filter(e -> e.path("type").asText().equals("model.request"))
                .findFirst()
                .orElseThrow();
        assertTrue(request.has("bodyId"));
        assertTrue(Files.readString(sessionLog()).lines().noneMatch(l -> l.contains(KEY)));

        assertEquals(
                0,
                run("log", "--home", home.toString(), "--cwd", ws.toString(), "last", "--bodies"),
                err.toString(StandardCharsets.UTF_8));
        String shown = out();
        assertTrue(shown.contains("Body log " + bodies), shown);
        assertTrue(
                shown.contains("    ▸ request " + request.path("bodyId").asText() + "  POST http://127.0.0.1:"), shown);
        assertTrue(shown.contains("      authorization: [redacted]"), shown);
        assertTrue(shown.contains("    ▸ response " + request.path("bodyId").asText() + "  HTTP 200"), shown);
        assertTrue(shown.contains("\"content\" : \"say done\""), "the body pretty-printed: " + shown);
        assertTrue(shown.contains("\\e[31mred"), "controls escaped: " + shown);
        assertFalse(shown.contains("\u001b"), "no raw escape reaches the terminal");
        assertFalse(shown.contains(KEY));
        assertTrue(shown.indexOf("▸ request") > shown.indexOf("model.request"), "under its event");
        assertTrue(shown.contains("Logged exchanges no event points at"), "the lookups: " + shown);

        assertEquals(0, run("log", "--home", home.toString(), "--cwd", ws.toString()));
        assertTrue(out().contains("  bodies "), out());
    }

    @Test
    void withoutTheFlagNothingIsLogged() throws Exception {
        assertEquals(
                0,
                run("--home", home.toString(), "--cwd", ws.toString(), "-p", "say done"),
                err.toString(StandardCharsets.UTF_8));
        assertFalse(Files.exists(BodyLog.beside(sessionLog())));
        assertFalse(Files.readString(sessionLog()).contains("bodyLog")
                || Files.readString(sessionLog()).contains("bodyId"));
        assertEquals(0, run("log", "--home", home.toString(), "--cwd", ws.toString(), "last", "--bodies"));
        assertTrue(out().contains("No model bodies were logged in this session."), out());
        assertEquals(0, run("log", "--home", home.toString(), "--cwd", ws.toString()));
        assertFalse(out().contains("  bodies "), out());
    }

    @Test
    void helpNamesTheFlagAndTheOption() {
        run("--help");
        assertTrue(out().contains("--log-model-bodies"), out());
        run("log", "--help");
        assertTrue(out().contains("--bodies"), out());
    }

    @Test
    void modelRowAndStartLine() throws Exception {
        ModelProfile p = new ModelProfile(
                        "x", ModelProfile.OPENAI_COMPATIBLE, "http://127.0.0.1:1/v1", "q", null, 10, null)
                .withLogBodies(true);
        assertEquals("  x  openai-compatible  q  bodies logged", CommandRouter.profileLine("x", p, false));
        assertEquals(
                "▸ model request and response bodies are logged to /h/s.bodies.jsonl",
                Tui.bodiesLine(Path.of("/h/s.bodies.jsonl")));
    }

    @Test
    void sizesReadAsPeopleReadThem() {
        assertEquals("12 B", LogCommand.size(12));
        assertEquals("1.5 KiB", LogCommand.size(1536));
        assertEquals("8.0 MiB", LogCommand.size(8L * 1024 * 1024));
        assertEquals("[redacted]", BodyLog.REDACTED);
        assertNotNull(Json.object());
    }
}
