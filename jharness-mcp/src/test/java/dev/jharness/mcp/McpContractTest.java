package dev.jharness.mcp;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpServer;
import dev.jharness.events.Json;
import dev.jharness.net.http.HttpClients;
import dev.jharness.testing.Contracts;
import dev.jharness.testing.McpContract;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.PipedInputStream;
import java.io.PipedOutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;
import org.junit.jupiter.api.Test;

/**
 * Spec 168: the MCP client against {@code contracts/mcp/} (the published schema for {@link McpClient#PROTOCOL}): every
 * message it sends fits, it reads the specification's own example answers, its HTTP requests carry the headers the
 * transport asks for, and the Python server the agent tests start answers as the schema allows.
 */
class McpContractTest {

    static final Duration T = Duration.ofSeconds(10);
    static final McpContract MCP = McpContract.get();

    @Test
    void theContractIsForTheVersionJHarnessDeclares() {
        assertEquals(McpClient.PROTOCOL, MCP.protocol());
        assertTrue(Contracts.path("mcp", "schema-" + McpClient.PROTOCOL + ".json")
                .toFile()
                .isFile());
    }

    @Test
    void theSpecificationsExamplesFitTheSchema() {
        int n = 0;
        for (JsonNode ex : MCP.contract().path("examples")) {
            String answering = ex.path("method").asText(null);
            List<String> e = MCP.errors(ex.get("message"), answering);
            assertTrue(e.isEmpty(), ex.get("source").asText() + ": " + e);
            n++;
        }
        assertTrue(n >= 12, "examples: " + n);
    }

    /** The schema check catches a fake answer that breaks it, as the fakes' initialize answers did before this spec. */
    @Test
    void aFakeOutsideTheContractFails() {
        JsonNode old = Json.parse(
                "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":\"2025-06-18\",\"serverInfo\":{\"name\":\"fake\"}}}");
        String e = MCP.errors(old, "initialize").toString();
        assertTrue(e.contains("no \"capabilities\"") && e.contains("no \"version\""), e);
        assertFalse(MCP.errors(
                        Json.parse("{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"content\":[{\"type\":\"txt\"}]}}"),
                        "tools/call")
                .isEmpty());
        assertFalse(MCP.errors(Json.parse("{\"jsonrpc\":\"1.0\",\"id\":2,\"result\":{}}"), "ping")
                .isEmpty());
        assertFalse(MCP.errors(Json.parse("{\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}"), null)
                .isEmpty());
        assertThrows(AssertionError.class, () -> MCP.requireFromServer(old, "initialize"));
    }

    /** A stdio server that answers each request with {@code answer} (null: no answer) and keeps every line the client sent. */
    record Pipe(McpClient client, List<JsonNode> sent) {}

    private static Pipe stdio(Function<JsonNode, JsonNode> answer, String beforeFirstList) throws IOException {
        PipedOutputStream toClient = new PipedOutputStream();
        PipedInputStream clientIn = new PipedInputStream(toClient, 1 << 16);
        PipedInputStream serverIn = new PipedInputStream(1 << 16);
        PipedOutputStream clientOut = new PipedOutputStream(serverIn);
        List<JsonNode> sent = new CopyOnWriteArrayList<>();
        Thread.ofPlatform().daemon().name("mcp-contract").start(() -> {
            try (BufferedReader r = new BufferedReader(new InputStreamReader(serverIn, StandardCharsets.UTF_8));
                    OutputStream w = toClient) {
                String line;
                boolean first = true;
                while ((line = r.readLine()) != null) {
                    JsonNode m = Json.parse(line);
                    sent.add(m);
                    if (first && m.path("method").asText().equals("tools/list") && beforeFirstList != null) {
                        first = false;
                        w.write(beforeFirstList.getBytes(StandardCharsets.UTF_8));
                        w.flush();
                    }
                    JsonNode a = m.has("id") && m.has("method") ? answer.apply(m) : null;
                    if (a != null) {
                        w.write((Json.write(a) + "\n").getBytes(StandardCharsets.UTF_8));
                        w.flush();
                    }
                }
            } catch (IOException e) {
                // closed
            }
        });
        return new Pipe(McpClient.stdio(clientIn, clientOut, "contract"), sent);
    }

    /** The specification's example answer for {@code method} (the first that is a result, or an error when asked), with the request's id. */
    private static JsonNode example(JsonNode request, boolean error) {
        for (JsonNode ex : MCP.contract().path("examples")) {
            if (ex.path("from").asText().equals("server")
                    && request.path("method").asText().equals(ex.path("method").asText())
                    && ex.path("error").asBoolean() == error
                    && !ex.get("message").has("method")) {
                ObjectNode m = ex.get("message").deepCopy();
                m.set("id", request.get("id"));
                return m;
            }
        }
        return null;
    }

    @Test
    void everyMessageTheClientSendsFits() throws Exception {
        // Before its first tools/list answer the server asks two things: ping (answered) and sampling (refused).
        Pipe p = stdio(
                m -> example(m, false),
                "{\"jsonrpc\":\"2.0\",\"id\":\"123\",\"method\":\"ping\"}\n"
                        + "{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"sampling/createMessage\",\"params\":{}}\n");
        McpClient c = p.client();
        c.initialize(T);
        c.listTools(T);
        c.callTool("get_weather", Json.parse("{\"location\":\"New York\"}"), T);
        c.callTool("noArguments", null, T);
        c.close();
        dev.jharness.testing.Await.until(
                "the client's answers to the server",
                Duration.ofSeconds(5),
                () -> p.sent().stream().filter(m -> !m.has("method")).count() == 2);
        Map<String, String> asked = Map.of("123", "ping", "7", "sampling/createMessage");
        List<String> methods = new ArrayList<>();
        for (JsonNode m : p.sent()) {
            String answering = m.has("method") ? null : asked.get(m.path("id").asText());
            List<String> e = MCP.errors(m, answering);
            assertTrue(e.isEmpty(), "the client sent " + m + ": " + e);
            methods.add(m.path("method").asText(m.has("error") ? "error" : "result"));
        }
        assertTrue(
                methods.containsAll(List.of(
                        "initialize", "notifications/initialized", "tools/list", "tools/call", "result", "error")),
                methods.toString());
        JsonNode init = p.sent().getFirst();
        assertEquals(
                McpClient.PROTOCOL, init.path("params").path("protocolVersion").asText());
    }

    @Test
    void theClientReadsTheSpecificationsAnswers() throws Exception {
        for (JsonNode ex : MCP.contract().path("examples")) {
            if (!ex.path("from").asText().equals("server") || ex.get("message").has("method")) {
                continue;
            }
            String method = ex.get("method").asText();
            JsonNode answer = ex.get("message");
            Pipe p = stdio(
                    m -> {
                        if (!m.path("method").asText().equals(method)) {
                            return example(m, false);
                        }
                        ObjectNode a = answer.deepCopy();
                        a.set("id", m.get("id"));
                        return a;
                    },
                    null);
            McpClient c = p.client();
            String what = ex.get("source").asText();
            try {
                if (ex.path("error").asBoolean()) {
                    var e = assertThrows(McpClient.McpException.class, () -> run(c, method), what);
                    assertEquals(ex.get("expect").asText(), e.getMessage(), what);
                } else {
                    JsonNode r = run(c, method);
                    switch (method) {
                        case "initialize" ->
                            assertEquals(
                                    "ExampleServer",
                                    r.path("serverInfo").path("name").asText(),
                                    what);
                        case "tools/list" ->
                            assertEquals("get_weather", r.get(0).path("name").asText(), what);
                        default -> assertEquals(List.of(ex.get("expect").asText()), McpClient.texts(r), what);
                    }
                }
            } finally {
                c.close();
            }
        }
    }

    private static JsonNode run(McpClient c, String method) throws McpClient.McpException {
        if (method.equals("initialize")) {
            return c.initialize(T);
        }
        c.initialize(T);
        return method.equals("tools/list")
                ? c.listTools(T)
                : c.callTool("get_weather", Json.parse("{\"location\":\"New York\"}"), T);
    }

    /**
     * Streamable HTTP: every POST accepts JSON and an event stream, sends JSON, and after initialize carries the session and
     * the protocol version the server answered. Spec 168 found that the client sent its own version even when the server
     * answered an older one, which the transport says a server may refuse with 400.
     */
    @Test
    void httpRequestsCarryTheNegotiatedVersion() throws Exception {
        HttpServer http = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        List<Map<String, String>> seen = new CopyOnWriteArrayList<>();
        http.createContext("/mcp", x -> {
            Map<String, String> h = new java.util.TreeMap<>();
            x.getRequestHeaders().forEach((k, v) -> h.put(k.toLowerCase(java.util.Locale.ROOT), v.getFirst()));
            h.put(":method", x.getRequestMethod());
            seen.add(h);
            if (x.getRequestMethod().equals("DELETE")) {
                x.sendResponseHeaders(204, -1);
                x.close();
                return;
            }
            JsonNode m = Json.parse(new String(x.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            h.put(":rpc", m.path("method").asText());
            if (!m.has("id")) {
                x.sendResponseHeaders(202, -1);
                x.close();
                return;
            }
            ObjectNode a = (ObjectNode) example(m, false);
            if (m.path("method").asText().equals("initialize")) {
                ((ObjectNode) a.get("result")).put("protocolVersion", "2025-03-26");
                x.getResponseHeaders().add("Mcp-Session-Id", "s-1");
            }
            byte[] body = Json.write(MCP.requireFromServer(a, m.path("method").asText()))
                    .getBytes(StandardCharsets.UTF_8);
            x.getResponseHeaders().add("Content-Type", "application/json");
            x.sendResponseHeaders(200, body.length);
            x.getResponseBody().write(body);
            x.close();
        });
        http.start();
        try {
            McpClient c = McpClient.http(
                    HttpClients.create(),
                    URI.create("http://127.0.0.1:" + http.getAddress().getPort() + "/mcp"),
                    null);
            assertEquals("2025-03-26", c.initialize(T).path("protocolVersion").asText());
            c.listTools(T);
            c.close();
        } finally {
            http.stop(0);
        }
        for (Map<String, String> h : seen) {
            if (h.get(":method").equals("POST")) {
                assertEquals("application/json, text/event-stream", h.get("accept"), h.toString());
                assertEquals("application/json", h.get("content-type"), h.toString());
            }
        }
        assertNull(seen.getFirst().get("mcp-protocol-version"), "initialize goes before any version is agreed");
        assertNull(seen.getFirst().get("mcp-session-id"));
        for (Map<String, String> h : seen.subList(1, seen.size())) {
            assertEquals("2025-03-26", h.get("mcp-protocol-version"), "the version the server answered: " + h);
            assertEquals("s-1", h.get("mcp-session-id"), h.toString());
        }
    }

    /** The stdio server the agent tests and the soak test start (jharness-agent/src/test/resources/fake_mcp_server.py). */
    @Test
    void thePythonMcpServerFitsTheContract() throws Exception {
        String script = Contracts.root()
                .resolve("jharness-agent/src/test/resources/fake_mcp_server.py")
                .toString();
        Process p = new ProcessBuilder("python3", "-I", script).start();
        try (var w = p.getOutputStream();
                var r = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
            String[][] asks = {
                {
                    "initialize",
                    "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-06-18\",\"capabilities\":{},"
                            + "\"clientInfo\":{\"name\":\"jharness\",\"version\":\"0.1\"}}}"
                },
                {null, "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}"},
                {"tools/list", "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\",\"params\":{}}"},
                {
                    "tools/call",
                    "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"add\",\"arguments\":{\"a\":2,\"b\":3}}}"
                },
                {"resources/list", "{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"resources/list\",\"params\":{}}"},
            };
            for (String[] a : asks) {
                assertTrue(MCP.errors(Json.parse(a[1]), null).isEmpty(), a[1]);
                w.write((a[1] + "\n").getBytes(StandardCharsets.UTF_8));
                w.flush();
                if (a[0] == null) {
                    continue;
                }
                String line = r.readLine();
                assertNotNull(line, "fake_mcp_server.py answered " + a[0]);
                MCP.requireFromServer(Json.parse(line), a[0]);
            }
        } finally {
            p.destroyForcibly().waitFor(10, TimeUnit.SECONDS);
        }
    }
}
