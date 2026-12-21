package dev.jharness.testkit;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.ModelProfile;
import dev.jharness.config.Settings;
import dev.jharness.events.BodyLog;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.llm.ChatMessage;
import dev.jharness.llm.ChatRequest;
import dev.jharness.llm.ModelException;
import dev.jharness.llm.ModelProvider;
import dev.jharness.llm.ModelProviders;
import dev.jharness.testkit.StubModelServer.Reply;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 206 (D-235): replayed Anthropic and OpenAI-compatible exchanges are logged exactly as sent and received, keys
 * redacted in headers, bodies and streams; retries, failures, cancels and lookups each get their lines.
 */
class ModelBodyLogTest {

    static final String KEY = "sk-ant-api03-TESTKEY-0123456789abcdef";

    @TempDir
    Path tmp;

    StubModelServer stub;
    BodyLog log;
    final EventBus bus = new EventBus("s-bodies");
    final List<Event> events = new CopyOnWriteArrayList<>();

    @BeforeEach
    void setUp() throws Exception {
        stub = new StubModelServer();
        log = BodyLog.at(tmp.resolve("home/.jharness/sessions/p/s.bodies.jsonl"), BodyLog.MAX_FILE);
        bus.subscribe(events::add);
    }

    @AfterEach
    void tearDown() {
        stub.close();
        log.close();
    }

    private ModelProfile profile(String provider, boolean logBodies, int retries, String baseUrl) throws Exception {
        Settings s = Settings.parse(
                "{\"models\":{\"p\":{\"provider\":\"" + provider + "\",\"baseUrl\":\"" + baseUrl
                        + "\",\"model\":\"m-1\"," + "\"apiKeyEnv\":\"K\",\"maxTokens\":100,\"retries\":" + retries
                        + ",\"logBodies\":" + logBodies + "}}}",
                "test");
        return s.models().resolve("p");
    }

    private ModelProvider provider(String provider, boolean logBodies, int retries) throws Exception {
        String base = stub.baseUrl() + (provider.equals(ModelProfile.OPENAI_COMPATIBLE) ? "/v1" : "");
        return ModelProviders.create(
                profile(provider, logBodies, retries, base),
                bus,
                () -> Origin.main(1),
                Map.of("K", KEY)::get,
                d -> true,
                log);
    }

    private static ChatRequest req() {
        return new ChatRequest("You write JS.", List.of(ChatMessage.user("my key is " + KEY)), 0);
    }

    private List<JsonNode> lines() throws Exception {
        List<JsonNode> out = new ArrayList<>();
        if (!Files.exists(log.path())) {
            return out;
        }
        for (String l : Files.readAllLines(log.path(), StandardCharsets.UTF_8)) {
            out.add(Json.parse(l));
        }
        return out;
    }

    private List<Event> of(String type) {
        return events.stream().filter(e -> e.type().equals(type)).toList();
    }

    private void assertNoKeyAnywhere() throws Exception {
        assertFalse(Files.readString(log.path()).contains(KEY), "the key reached the body log");
        assertFalse(Files.readString(log.path()).contains("TESTKEY"), "part of the key reached the body log");
        assertTrue(events.stream().noneMatch(e -> e.toJsonLine().contains(KEY)), "the key reached an event");
    }

    @Test
    void anAnthropicExchangeIsLoggedAsSentAndReceived() throws Exception {
        String stream = "event: ping\ndata: {\"type\":\"ping\",\"echo\":\"" + KEY + "\"}\n\n" + Streams.ANTHROPIC_OK;
        stub.enqueue(Reply.sse(stream).with("x-echo", "key " + KEY).with("request-id", "req_9"));
        assertEquals(
                "Hello, world",
                provider(ModelProfile.ANTHROPIC, true, 0).stream(req(), t -> {}).text());

        List<JsonNode> l = lines();
        assertEquals(2, l.size());
        JsonNode rq = l.get(0);
        assertEquals("request", rq.get("kind").asText());
        assertEquals("main", rq.get("agent").asText());
        assertEquals("p", rq.get("profile").asText());
        assertEquals(1, rq.get("attempt").asInt());
        assertEquals("POST", rq.get("method").asText());
        assertEquals(stub.baseUrl() + "/v1/messages", rq.get("url").asText());
        assertEquals(BodyLog.REDACTED, rq.get("headers").get("x-api-key").asText());
        assertEquals("2023-06-01", rq.get("headers").get("anthropic-version").asText());
        assertEquals(
                Json.parse(stub.requests().getFirst().body().replace(KEY, BodyLog.REDACTED)),
                rq.get("body"),
                "the body as sent");

        JsonNode rs = l.get(1);
        assertEquals("response", rs.get("kind").asText());
        assertEquals(rq.get("id"), rs.get("id"));
        assertEquals(200, rs.get("status").asInt());
        assertEquals("complete", rs.get("end").asText());
        assertEquals(
                stream.replace(KEY, BodyLog.REDACTED), rs.get("stream").asText(), "the raw stream, SSE lines and all");
        assertEquals("key [redacted]", rs.get("headers").get("x-echo").asText());
        assertEquals("req_9", rs.get("headers").get("request-id").asText());
        assertTrue(rs.get("durationMs").asLong() >= 0);

        assertEquals(
                rq.get("id").asText(),
                of("model.request").getFirst().body().get("bodyId").asText());
        assertEquals(
                rq.get("id").asText(),
                of("model.response").getFirst().body().get("bodyId").asText());
        assertNoKeyAnywhere();
    }

    @Test
    void anOpenAiCompatibleExchangeIsLoggedAsSentAndReceived() throws Exception {
        String stream =
                Streams.OPENAI_OK.replace("\"role\":\"assistant\"", "\"role\":\"assistant\",\"echo\":\"" + KEY + "\"");
        assertTrue(stream.contains(KEY));
        stub.enqueue(Reply.sse(stream));
        provider(ModelProfile.OPENAI_COMPATIBLE, true, 0).stream(req(), t -> {});
        List<JsonNode> l = lines();
        assertEquals(2, l.size());
        assertEquals(
                stub.baseUrl() + "/v1/chat/completions", l.get(0).get("url").asText());
        assertEquals(
                BodyLog.REDACTED, l.get(0).get("headers").get("authorization").asText());
        assertEquals(
                Json.parse(stub.requests().getFirst().body().replace(KEY, BodyLog.REDACTED)),
                l.get(0).get("body"));
        assertEquals(
                stream.replace(KEY, BodyLog.REDACTED), l.get(1).get("stream").asText());
        assertEquals("Bearer " + KEY, stub.requests().getFirst().header("authorization"), "what was sent is unchanged");
        assertNoKeyAnywhere();
    }

    @Test
    void aRetryIsLoggedAsTwoAttempts() throws Exception {
        stub.enqueue(Reply.json(529, Streams.ANTHROPIC_OVERLOADED));
        stub.enqueue(Reply.sse(Streams.ANTHROPIC_OK));
        provider(ModelProfile.ANTHROPIC, true, 2).stream(req(), t -> {});
        List<JsonNode> l = lines();
        assertEquals(
                List.of("request", "response", "request", "response"),
                l.stream().map(n -> n.get("kind").asText()).toList());
        assertEquals(1, l.get(0).get("attempt").asInt());
        assertEquals(2, l.get(2).get("attempt").asInt());
        assertNotEquals(l.get(0).get("id"), l.get(2).get("id"));
        assertEquals(529, l.get(1).get("status").asInt());
        assertEquals("error", l.get(1).get("end").asText());
        assertTrue(
                l.get(1).get("reason").asText().contains("HTTP 529"), l.get(1).toString());
        assertEquals(Streams.ANTHROPIC_OVERLOADED, l.get(1).get("stream").asText(), "the whole error body");
        assertEquals("complete", l.get(3).get("end").asText());
        assertEquals(
                List.of(l.get(0).get("id").asText(), l.get(2).get("id").asText()),
                of("model.request").stream()
                        .map(e -> e.body().get("bodyId").asText())
                        .toList());
    }

    @Test
    void aFailedStreamEndsInError() throws Exception {
        stub.enqueue(Reply.sse(Streams.ANTHROPIC_CUT));
        assertThrows(ModelException.class, () -> provider(ModelProfile.ANTHROPIC, true, 0).stream(req(), t -> {}));
        JsonNode rs = lines().get(1);
        assertEquals("error", rs.get("end").asText());
        assertTrue(rs.get("reason").asText().contains("ended before message_stop"), rs.toString());
        assertEquals(Streams.ANTHROPIC_CUT, rs.get("stream").asText());
    }

    @Test
    void aCancelledStreamEndsCancelled() throws Exception {
        String head = Streams.ANTHROPIC_OK.substring(0, Streams.ANTHROPIC_OK.indexOf("event: content_block_stop"));
        stub.enqueue(Reply.hanging(head, 10_000));
        ModelProvider p = provider(ModelProfile.ANTHROPIC, true, 0);
        CountDownLatch delta = new CountDownLatch(1);
        Thread t = Thread.ofVirtual().start(() -> {
            try {
                p.stream(req(), x -> delta.countDown());
            } catch (ModelException e) {
                // interrupted
            }
        });
        assertTrue(delta.await(10, TimeUnit.SECONDS));
        p.cancel();
        t.join(10_000);
        JsonNode rs = lines().get(1);
        assertEquals("cancelled", rs.get("end").asText());
        assertTrue(rs.get("stream").asText().contains("Hello"));
    }

    @Test
    void aConnectionThatFailsGetsAResponseLineWithNoStatus() throws Exception {
        String dead = "http://127.0.0.1:" + freePort();
        ModelProvider p = ModelProviders.create(
                profile(ModelProfile.ANTHROPIC, true, 0, dead),
                bus,
                () -> Origin.main(1),
                Map.of("K", KEY)::get,
                d -> true,
                log);
        assertThrows(ModelException.class, () -> p.stream(req(), t -> {}));
        List<JsonNode> l = lines();
        assertEquals(2, l.size());
        assertTrue(l.get(1).get("status").isNull());
        assertEquals("error", l.get(1).get("end").asText());
        assertTrue(
                l.get(1).get("reason").asText().startsWith("cannot reach"),
                l.get(1).toString());
        assertTrue(of("model.response").isEmpty());
    }

    @Test
    void theProvidersLookupsAreLoggedToo() throws Exception {
        ModelProvider p = provider(ModelProfile.OPENAI_COMPATIBLE, true, 0);
        p.discoverContext();
        // Each lookup's response line is written when it comes; wait for all six.
        long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (lines().stream()
                                .filter(n -> n.get("kind").asText().equals("response"))
                                .count()
                        < 6
                && System.nanoTime() < end) {
            Thread.onSpinWait();
        }
        List<JsonNode> l = lines();
        List<String> urls = l.stream()
                .filter(n -> n.get("kind").asText().equals("request"))
                .map(n -> n.get("url").asText())
                .sorted()
                .toList();
        assertEquals(
                List.of(
                        stub.baseUrl() + "/api/ps",
                        stub.baseUrl() + "/api/show",
                        stub.baseUrl() + "/api/v0/models",
                        stub.baseUrl() + "/api/v1/models",
                        stub.baseUrl() + "/props",
                        stub.baseUrl() + "/v1/models"),
                urls);
        assertTrue(
                l.stream()
                        .filter(n -> n.get("kind").asText().equals("response"))
                        .allMatch(n -> n.get("status").asInt() == 404),
                l.toString());
        assertTrue(l.stream()
                .filter(n -> n.get("kind").asText().equals("request"))
                .allMatch(n -> n.get("headers").get("authorization").asText().equals(BodyLog.REDACTED)));
        assertNoKeyAnywhere();
    }

    @Test
    void offByDefault() throws Exception {
        stub.enqueue(Reply.sse(Streams.ANTHROPIC_OK));
        ModelProvider p = provider(ModelProfile.ANTHROPIC, false, 0);
        p.stream(req(), t -> {});
        p.discoverContext();
        assertFalse(Files.exists(log.path()), "a profile without logBodies writes nothing even with a log at hand");
        assertFalse(of("model.request").getFirst().body().has("bodyId"));
        assertFalse(of("model.response").getFirst().body().has("bodyId"));
    }

    private static int freePort() throws Exception {
        try (var s = new java.net.ServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress())) {
            return s.getLocalPort();
        }
    }
}
