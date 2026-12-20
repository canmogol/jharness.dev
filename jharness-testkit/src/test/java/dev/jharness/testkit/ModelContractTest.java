package dev.jharness.testkit;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.llm.ChatMessage;
import dev.jharness.llm.ChatReply;
import dev.jharness.llm.ChatRequest;
import dev.jharness.llm.ModelException;
import dev.jharness.llm.ModelProvider;
import dev.jharness.llm.ModelProviders;
import dev.jharness.net.http.HttpClients;
import dev.jharness.testing.Contracts;
import dev.jharness.testing.JsonSchema;
import dev.jharness.testkit.StubModelServer.Reply;
import java.io.IOException;
import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 168: each model provider against its contract in {@code contracts/models/}: the request it sends, the docs'
 * example streams and error bodies it reads, and every fake the other tests use (the {@link Streams} replies, the
 * Python model servers, the chaos pass's replies, and every event-stream chunk written in a test's source) answering
 * only in shapes the contract allows.
 */
class ModelContractTest {

    static final String ANTHROPIC = "anthropic-messages";
    static final String OPENAI = "openai-chat";

    StubModelServer stub;
    final EventBus bus = new EventBus("s-contract");

    @TempDir
    Path tmp;

    @BeforeEach
    void setUp() throws IOException {
        stub = new StubModelServer();
    }

    @AfterEach
    void tearDown() {
        stub.close();
    }

    static JsonNode contract(String name) {
        return Contracts.json(Contracts.path("models", name, "contract.json"));
    }

    private ModelProvider provider(String contract, int retries, boolean cache, String key) {
        boolean anthropic = contract.equals(ANTHROPIC);
        String json = "{\"models\":{\"p\":{\"provider\":\"" + (anthropic ? "anthropic" : "openai-compatible")
                + "\",\"baseUrl\":\""
                + stub.baseUrl() + (anthropic ? "" : "/v1") + "\",\"model\":\"m-1\",\"maxTokens\":100,\"retries\":"
                + retries
                + (anthropic ? ",\"promptCache\":" + cache : "") + (key != null ? ",\"apiKeyEnv\":\"K\"" : "") + "}}}";
        try {
            return ModelProviders.create(
                    Settings.parse(json, "test").models().resolve("p"),
                    bus,
                    () -> Origin.main(1),
                    key == null ? Map.<String, String>of()::get : Map.of("K", key)::get,
                    d -> true);
        } catch (dev.jharness.config.ConfigException e) {
            throw new AssertionError(e);
        }
    }

    private static ChatRequest conversation() {
        return new ChatRequest(
                "You write JS.",
                List.of(
                        ChatMessage.user("read a"),
                        ChatMessage.assistant("```js\napi.readFile('a')\n```"),
                        ChatMessage.user("result: ok")),
                0);
    }

    // ---- What JHarness sends ----

    @Test
    void theRequestsFitTheContracts() {
        for (String c : List.of(ANTHROPIC, OPENAI)) {
            for (boolean cache : new boolean[] {true, false}) {
                for (ChatRequest req :
                        List.of(conversation(), new ChatRequest(null, List.of(ChatMessage.user("hi")), 7, cache))) {
                    stub.enqueue(Reply.sse(c.equals(ANTHROPIC) ? Streams.ANTHROPIC_OK : Streams.OPENAI_OK));
                    int before = stub.requests().size();
                    assertDoesNotThrow(() -> provider(c, 0, cache, "sk-test").stream(req, t -> {}));
                    StubModelServer.Request sent = stub.requests().get(before);
                    JsonNode contract = contract(c);
                    String what = c + " request (cache " + cache + ")";
                    JsonSchema.of(contract).require("/definitions/request", Json.parse(sent.body()), what);
                    contract.path("headers")
                            .path("equal")
                            .properties()
                            .forEach(h -> assertEquals(
                                    h.getValue().asText(), sent.header(h.getKey()), what + " header " + h.getKey()));
                    contract.path("headers")
                            .path("present")
                            .forEach(h -> assertNotNull(sent.header(h.asText()), what + " " + h));
                    if (contract.path("headers").has("bearerWhenKey")) {
                        assertEquals(
                                "Bearer sk-test",
                                sent.header(contract.path("headers")
                                        .get("bearerWhenKey")
                                        .asText()),
                                what);
                    }
                    assertEquals("POST", sent.method(), what);
                    String endpoint = contract.path("contract").path("endpoint").asText();
                    assertTrue(
                            endpoint.endsWith(sent.path().replaceFirst("^/v1", "")),
                            what + ": " + sent.path() + " for " + endpoint);
                }
            }
        }
    }

    // ---- What JHarness reads ----

    @Test
    void theDocsStreamsReadAsTheContractSays() throws Exception {
        for (String c : List.of(ANTHROPIC, OPENAI)) {
            for (JsonNode fx : contract(c).path("fixtures")) {
                String file = fx.get("file").asText();
                String stream = Contracts.text(Contracts.path("models", c, file));
                List<String> bad = Shapes.stream(
                        c, stream, fx.path("expect").has("error") ? Shapes.Mode.EVENTS : Shapes.Mode.WHOLE);
                assertTrue(bad.isEmpty(), c + "/" + file + " is a docs example that breaks its own contract: " + bad);
                JsonNode expect = fx.get("expect");
                if (expect.has("error")) {
                    // Retryable errors are sent again: the second answer is a whole reply.
                    stub.enqueue(Reply.sse(stream))
                            .enqueue(Reply.sse(c.equals(ANTHROPIC) ? Streams.ANTHROPIC_OK : Streams.OPENAI_OK));
                    int before = stub.requests().size();
                    ModelProvider p = provider(c, expect.path("retryable").asBoolean() ? 1 : 0, true, "k");
                    if (expect.path("retryable").asBoolean()) {
                        assertDoesNotThrow(() -> p.stream(conversation(), t -> {}), c + "/" + file);
                        assertEquals(before + 2, stub.requests().size(), c + "/" + file + " is sent again");
                    }
                    stub.enqueue(Reply.sse(stream));
                    ModelException e = assertThrows(
                            ModelException.class, () -> provider(c, 0, true, "k").stream(conversation(), t -> {}));
                    assertTrue(
                            e.getMessage().contains(expect.get("error").asText()),
                            c + "/" + file + ": " + e.getMessage());
                    continue;
                }
                stub.enqueue(Reply.sse(stream));
                StringBuilder seen = new StringBuilder();
                ChatReply r = provider(c, 0, true, "k").stream(conversation(), seen::append);
                String what = c + "/" + file;
                assertEquals(expect.get("text").asText(), r.text(), what);
                assertEquals(expect.get("text").asText(), seen.toString(), what + " deltas");
                assertEquals(expect.get("thinking").asText(), r.thinking(), what);
                assertEquals(expect.get("stopReason").asText(), r.stopReason(), what);
                assertEquals(expect.get("inputTokens").asInt(), r.inputTokens(), what + " input tokens");
                assertEquals(expect.get("outputTokens").asInt(), r.outputTokens(), what + " output tokens");
            }
        }
    }

    @Test
    void theDocsErrorBodiesReadAsTheContractSays() {
        for (String c : List.of(ANTHROPIC, OPENAI)) {
            JsonSchema schema = JsonSchema.of(contract(c));
            for (JsonNode e : contract(c).path("errorBodies")) {
                schema.require(
                        "/definitions/errorBody",
                        e.get("body"),
                        c + " " + e.get("source").asText());
                stub.enqueue(Reply.json(e.get("status").asInt(), Json.write(e.get("body"))));
                ModelException x = assertThrows(
                        ModelException.class, () -> provider(c, 0, true, "k").stream(conversation(), t -> {}));
                assertTrue(
                        x.getMessage().contains("HTTP " + e.get("status").asInt())
                                && x.getMessage().contains(e.get("expect").asText()),
                        c + " " + e.get("status") + ": " + x.getMessage());
            }
        }
    }

    /** The provider ignores an event type it doesn't know, as the versioning policy asks (a new type may appear). */
    @Test
    void anUnknownAnthropicEventIsSkipped() throws Exception {
        String stream = Streams.ANTHROPIC_OK.replace(
                "event: ping\ndata: {\"type\":\"ping\"}",
                "event: future_event\ndata: {\"type\":\"future_event\",\"x\":1}");
        stub.enqueue(Reply.sse(stream));
        assertEquals(
                "Hello, world",
                provider(ANTHROPIC, 0, true, "k").stream(conversation(), t -> {})
                        .text());
    }

    // ---- The fakes ----

    /** Every {@link Streams} reply, by name: whole replies follow the stream rules, the rest only per event. */
    @Test
    void theStubRepliesFitTheContracts() throws Exception {
        int checked = 0;
        for (Field f : Streams.class.getFields()) {
            if (!Modifier.isStatic(f.getModifiers()) || f.getType() != String.class) {
                continue;
            }
            String name = f.getName();
            String value = (String) f.get(null);
            String c = name.startsWith("ANTHROPIC") ? ANTHROPIC : OPENAI;
            List<String> bad;
            if (value.startsWith("{")) {
                bad = JsonSchema.of(contract(c)).errors("/definitions/errorBody", Json.parse(value));
            } else {
                boolean whole = !name.endsWith("_CUT") && !name.contains("ERROR") && !name.contains("OVERLOADED");
                bad = Shapes.stream(c, value, whole);
            }
            assertTrue(bad.isEmpty(), "Streams." + name + ": " + bad);
            checked++;
        }
        assertTrue(checked >= 12, "checked " + checked);
        assertTrue(Shapes.stream(OPENAI, Streams.openAiReply("hi"), true).isEmpty());
    }

    /** A fake chunk without the fields every real chunk has is caught, as the Python servers' chunks were before this spec. */
    @Test
    void aFakeOutsideTheContractFails() {
        List<String> bad = Shapes.stream(
                OPENAI,
                "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"x\"},\"finish_reason\":\"stop\"}]}\n\n"
                        + "data: [DONE]\n\n",
                true);
        assertTrue(bad.toString().contains("no \"id\"") && bad.toString().contains("no \"model\""), bad.toString());
        assertFalse(
                Shapes.stream(
                                ANTHROPIC,
                                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,"
                                        + "\"delta\":{\"type\":\"text_delta\",\"text\":\"x\"}}\n\n",
                                false)
                        .isEmpty(),
                "a stream must start with message_start");
        assertFalse(
                Shapes.stream(ANTHROPIC, "event: ping\ndata: {\"type\":\"message_stop\"}\n\n", false)
                        .isEmpty(),
                "name and type differ");
        assertFalse(Shapes.stream(OPENAI, Streams.chunk("x", null), true).isEmpty(), "a whole stream ends with [DONE]");
    }

    /** The Python model servers the TUI tests start answer whole replies that fit the Chat Completions contract. */
    @Test
    void thePythonModelServersFitTheContract() throws Exception {
        Path res = Contracts.root().resolve("jharness-cli/src/test/resources");
        record Server(String script, List<String> args, String path) {}
        for (Server s : List.of(
                new Server("slow_model_server.py", List.of("0"), "/v1/chat/completions"),
                new Server("failing_model_server.py", List.of(), "/good/v1/chat/completions"))) {
            Path portFile = tmp.resolve(s.script() + ".port");
            List<String> cmd = new ArrayList<>(
                    List.of("python3", "-I", res.resolve(s.script()).toString(), portFile.toString()));
            cmd.addAll(s.args());
            Path log = tmp.resolve(s.script() + ".log");
            Process p = new ProcessBuilder(cmd)
                    .redirectErrorStream(true)
                    .redirectOutput(log.toFile())
                    .start();
            try {
                try {
                    // A loaded CI runner can take long to start Python; a server that died says why.
                    dev.jharness.testing.Await.until(
                            s.script() + " to listen",
                            Duration.ofSeconds(60),
                            () -> !p.isAlive()
                                    || Files.exists(portFile)
                                            && !Contracts.text(portFile).isBlank());
                } catch (AssertionError e) {
                    throw new AssertionError(e.getMessage() + "; its output: " + Files.readString(log), e);
                }
                if (!p.isAlive()) {
                    fail(s.script() + " exited " + p.exitValue() + ": " + Files.readString(log));
                }
                HttpClient http = HttpClients.create();
                HttpResponse<String> r = http.send(
                        HttpRequest.newBuilder(URI.create("http://127.0.0.1:"
                                        + Contracts.text(portFile).strip() + s.path()))
                                .timeout(Duration.ofSeconds(20))
                                .header("content-type", "application/json")
                                .POST(HttpRequest.BodyPublishers.ofString(
                                        "{\"model\":\"m\",\"stream\":true,\"messages\":[]}"))
                                .build(),
                        HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
                assertEquals(200, r.statusCode(), s.script());
                List<String> bad = Shapes.stream(OPENAI, r.body(), true);
                assertTrue(bad.isEmpty(), s.script() + ": " + bad);
            } finally {
                p.destroyForcibly().waitFor(10, TimeUnit.SECONDS);
            }
        }
    }

    /** The native chaos pass's whole replies (scripts/chaos-check.py, read without running its main). */
    @Test
    void theChaosPassRepliesFitTheContract() throws Exception {
        Path script = Contracts.root().resolve("scripts/chaos-check.py");
        Process p = new ProcessBuilder(
                        "python3",
                        "-I",
                        "-c",
                        "import runpy, sys, json; m = runpy.run_path(sys.argv[1], run_name='contract');"
                                + " print(json.dumps({'OK': m['OK'], 'HALF': m['HALF']}))",
                        script.toString())
                .redirectErrorStream(true)
                .start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertTrue(p.waitFor(30, TimeUnit.SECONDS) && p.exitValue() == 0, out);
        JsonNode m = Json.parse(out.strip());
        assertEquals(List.of(), Shapes.stream(OPENAI, m.get("OK").asText(), true), "chaos-check.py OK");
        assertEquals(List.of(), Shapes.stream(OPENAI, m.get("HALF").asText(), false), "chaos-check.py HALF");
    }

    /**
     * Every event-stream chunk written out in a test's source (Java and Python, all modules, and the scripts): each
     * {@code data: {...}} that is JSON fits its provider's event contract. Chunks that aren't JSON are faults on purpose.
     */
    @Test
    void everyChunkInATestSourceFitsTheContract() throws IOException {
        List<String> bad = new ArrayList<>();
        int[] checked = {0};
        Path root = Contracts.root();
        List<Path> files = new ArrayList<>();
        try (var s = Files.walk(root, 8)) {
            s.filter(Files::isRegularFile)
                    // This test and Shapes hold broken chunks on purpose.
                    .filter(f -> !f.endsWith("ModelContractTest.java") && !f.endsWith("Shapes.java"))
                    .filter(f -> !f.toString().contains("/target/")
                            && !f.toString().contains("/spike/")
                            && !f.toString().contains("/.git/"))
                    .filter(f -> {
                        String r = root.relativize(f).toString();
                        return (r.contains("/src/test/")
                                        || r.startsWith("jharness-testkit/src/main/")
                                        || r.startsWith("scripts/"))
                                && (r.endsWith(".java") || r.endsWith(".py"));
                    })
                    .forEach(files::add);
        }
        for (Path f : files) {
            for (Shapes.Found c : Shapes.chunksIn(Files.readString(f))) {
                String kind = c.json().has("choices")
                                || c.json().path("object").asText().equals("chat.completion.chunk")
                        ? OPENAI
                        : c.json().has("type")
                                        && Shapes.ANTHROPIC_TYPES.contains(
                                                c.json().path("type").asText())
                                ? ANTHROPIC
                                : null;
                if (kind == null) {
                    continue; // not a model chunk: an MCP or JHarness event, checked by their own contracts
                }
                checked[0]++;
                List<String> e = JsonSchema.of(contract(kind)).errors(Shapes.definition(kind, c.json()), c.json());
                if (!e.isEmpty()) {
                    bad.add(root.relativize(f) + ":" + c.line() + " " + e);
                }
            }
        }
        assertTrue(checked[0] >= 20, "found " + checked[0] + " chunks");
        assertTrue(bad.isEmpty(), String.join("\n", bad));
    }
}
