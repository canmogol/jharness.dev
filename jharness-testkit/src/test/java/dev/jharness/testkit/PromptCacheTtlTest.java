package dev.jharness.testkit;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.Settings;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.llm.ChatMessage;
import dev.jharness.llm.ChatReply;
import dev.jharness.llm.ChatRequest;
import dev.jharness.llm.ModelProvider;
import dev.jharness.llm.ModelProviders;
import dev.jharness.testkit.StubModelServer.Reply;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Spec 205 (D-234): the TTL on both cache breakpoints, the per-TTL write counts and their cost (AC-02, AC-04, AC-05, AC-06). */
class PromptCacheTtlTest {

    /**
     * The body a 5-minute profile sent before spec 205, byte for byte: no {@code ttl} key, so caches written by an older
     * JHarness keep hitting.
     */
    static final String STORED_5M_BODY = "{\"model\":\"claude-opus-5-5\",\"max_tokens\":100,\"stream\":true,"
            + "\"system\":[{\"type\":\"text\",\"text\":\"You write JS.\",\"cache_control\":{\"type\":\"ephemeral\"}}],"
            + "\"messages\":[{\"role\":\"user\",\"content\":\"read a\"},{\"role\":\"assistant\",\"content\":\"ok\"},"
            + "{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"result\",\"cache_control\":{\"type\":\"ephemeral\"}}]}]}";

    StubModelServer stub;
    final EventBus bus = new EventBus("s-ttl");
    final List<Event> events = new ArrayList<>();

    @BeforeEach
    void setUp() throws Exception {
        stub = new StubModelServer();
        bus.subscribe(events::add);
    }

    @AfterEach
    void tearDown() {
        stub.close();
    }

    private ModelProvider claude(String more) throws Exception {
        Settings s = Settings.parse(
                "{\"models\":{\"p\":{\"provider\":\"anthropic\",\"baseUrl\":\"" + stub.baseUrl()
                        + "\",\"model\":\"claude-opus-5-5\",\"maxTokens\":100,\"apiKeyEnv\":\"TEST_KEY\"" + more
                        + "}}}",
                "test");
        return ModelProviders.create(s.models().resolve("p"), bus, () -> Origin.main(1), k -> "k", d -> true);
    }

    private static ChatRequest three() {
        return new ChatRequest(
                "You write JS.",
                List.of(ChatMessage.user("read a"), ChatMessage.assistant("ok"), ChatMessage.user("result")),
                0);
    }

    private ObjectNode body(String type) {
        return events.stream()
                .filter(e -> e.type().equals(type))
                .findFirst()
                .orElseThrow()
                .body();
    }

    private static String usage(String u) {
        return Streams.ANTHROPIC_OK.replace(
                "\"usage\":{\"input_tokens\":25,\"output_tokens\":1}", "\"usage\":{" + u + "}");
    }

    @Test
    void fiveMinutesSendsTheStoredBodyUnchanged() throws Exception {
        stub.enqueue(Reply.sse(Streams.ANTHROPIC_OK)).enqueue(Reply.sse(Streams.ANTHROPIC_OK));
        claude("").stream(three(), t -> {});
        assertEquals(STORED_5M_BODY, stub.requests().getFirst().body(), "the default");
        claude(",\"promptCacheTtl\":\"5m\"").stream(three(), t -> {});
        assertEquals(STORED_5M_BODY, stub.requests().get(1).body(), "set to 5m");
        assertEquals("5m", body("model.request").get("cacheTtl").asText());
        assertEquals("5m", body("model.completed").get("cacheTtl").asText());
    }

    @Test
    void oneHourMarksBothBreakpoints() throws Exception {
        stub.enqueue(Reply.sse(Streams.ANTHROPIC_OK));
        ModelProvider p = claude(",\"promptCacheTtl\":\"1h\"");
        assertEquals("1h", p.cacheTtl());
        p.stream(three(), t -> {});
        String sent = stub.requests().getFirst().body();
        assertEquals(
                STORED_5M_BODY.replace("{\"type\":\"ephemeral\"}", "{\"type\":\"ephemeral\",\"ttl\":\"1h\"}"), sent);
        var b = Json.parse(sent);
        assertEquals(
                "1h", b.get("system").get(0).get("cache_control").get("ttl").asText());
        assertEquals(
                "1h",
                b.get("messages")
                        .get(2)
                        .get("content")
                        .get(0)
                        .get("cache_control")
                        .get("ttl")
                        .asText());
        assertEquals("1h", body("model.request").get("cacheTtl").asText());
    }

    @Test
    void noTtlWhenNothingIsMarked() throws Exception {
        stub.enqueue(Reply.sse(Streams.ANTHROPIC_OK)).enqueue(Reply.sse(Streams.ANTHROPIC_OK));
        ModelProvider off = claude(",\"promptCache\":false,\"promptCacheTtl\":\"1h\"");
        assertNull(off.cacheTtl());
        off.stream(three(), t -> {});
        assertFalse(stub.requests().getFirst().body().contains("cache_control"));
        assertFalse(body("model.request").has("cacheTtl"));
        events.clear();
        claude(",\"promptCacheTtl\":\"1h\"").stream(
                new ChatRequest("S", List.of(ChatMessage.user("x")), 10, false), t -> {});
        assertFalse(stub.requests().get(1).body().contains("ttl"), "a one-off request isn't cached");
        assertFalse(body("model.request").has("cacheTtl"));
        assertFalse(body("model.completed").has("cacheTtl"));
    }

    @Test
    void perTtlCountsArePricedAtTheirOwnWritePrice() throws Exception {
        // A setting changed to 1h while a 5-minute entry was still being written: the reply splits the writes.
        stub.enqueue(
                Reply.sse(
                        usage(
                                "\"input_tokens\":100,\"cache_read_input_tokens\":5000,\"cache_creation_input_tokens\":1000,"
                                        + "\"cache_creation\":{\"ephemeral_5m_input_tokens\":300,\"ephemeral_1h_input_tokens\":700},\"output_tokens\":1")));
        ChatReply r =
                claude(",\"promptCacheTtl\":\"1h\",\"price\":{\"input\":4,\"output\":20}").stream(three(), t -> {});
        assertEquals(1000, r.cacheWriteTokens());
        assertEquals(700, r.cacheWrite1hTokens());
        var done = body("model.completed");
        assertEquals(700, done.get("cacheWrite1hTokens").asInt());
        assertEquals(
                (100 * 4 + 5000 * 0.2 + 300 * 5 + 700 * 8 + 4 * 20) / 1e6,
                done.get("costUsd").asDouble(),
                1e-9);
    }

    @Test
    void writesWithoutASplitGoToTheRequestsTtl() throws Exception {
        String unsplit = usage("\"input_tokens\":100,\"cache_creation_input_tokens\":1000,\"output_tokens\":1");
        stub.enqueue(Reply.sse(unsplit)).enqueue(Reply.sse(unsplit));
        ChatReply hour =
                claude(",\"promptCacheTtl\":\"1h\",\"price\":{\"input\":4,\"output\":20}").stream(three(), t -> {});
        assertEquals(1000, hour.cacheWrite1hTokens());
        assertEquals(
                (100 * 4 + 1000 * 8 + 4 * 20) / 1e6,
                body("model.completed").get("costUsd").asDouble(),
                1e-9);
        events.clear();
        ChatReply five = claude(",\"price\":{\"input\":4,\"output\":20}").stream(three(), t -> {});
        assertEquals(0, five.cacheWrite1hTokens());
        var done = body("model.completed");
        assertFalse(done.has("cacheWrite1hTokens"));
        assertEquals((100 * 4 + 1000 * 5 + 4 * 20) / 1e6, done.get("costUsd").asDouble(), 1e-9);
    }
}
