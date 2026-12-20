package dev.jharness.testkit;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.ModelProfile;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import dev.jharness.llm.ChatMessage;
import dev.jharness.llm.ChatRequest;
import dev.jharness.llm.ModelException;
import dev.jharness.llm.ModelProvider;
import dev.jharness.llm.ModelProviders;
import dev.jharness.llm.RetryWait;
import dev.jharness.testing.ChaosServer;
import dev.jharness.testing.ChaosServer.DropAfter;
import dev.jharness.testing.ChaosServer.Flood;
import dev.jharness.testing.ChaosServer.Garbage;
import dev.jharness.testing.ChaosServer.Reset;
import dev.jharness.testing.ChaosServer.Silent;
import dev.jharness.testing.ChaosServer.StallAfter;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Spec 163: the model providers against a server that fails at the socket: resets, stalls, garbage and floods. Each
 * fault ends the call with a clear {@link ModelException} in bounded time, is retried only when nothing reached the
 * user, and publishes one {@code model.error}. HTTP status rules are in {@link ModelRetryTest}.
 */
class ModelChaosTest {

    static final Duration BOUND = Duration.ofSeconds(20);

    ChaosServer server;
    final EventBus bus = new EventBus("s-chaos");
    final List<Event> events = new CopyOnWriteArrayList<>();
    final List<Duration> waited = new CopyOnWriteArrayList<>();

    private final RetryWait record = d -> {
        waited.add(d);
        return true;
    };

    @BeforeEach
    void setUp() throws Exception {
        server = new ChaosServer();
        bus.subscribe(events::add);
    }

    @AfterEach
    void tearDown() {
        server.close();
    }

    private ModelProvider provider(String kind, String baseUrl, int retries, Duration timeout) {
        String url = kind.equals(ModelProfile.ANTHROPIC) ? baseUrl : baseUrl + "/v1";
        ModelProfile p = new ModelProfile(
                "p",
                kind,
                url,
                "m-1",
                kind.equals(ModelProfile.ANTHROPIC) ? "K" : null,
                1024,
                null,
                retries,
                Duration.ofSeconds(30),
                timeout,
                32_768);
        return ModelProviders.create(p, bus, () -> Origin.main(1), k -> "key", record);
    }

    private ModelProvider anthropic(int retries) {
        return provider(ModelProfile.ANTHROPIC, server.baseUrl(), retries, Duration.ofSeconds(10));
    }

    private ModelProvider openAi(int retries) {
        return provider(ModelProfile.OPENAI_COMPATIBLE, server.baseUrl(), retries, Duration.ofSeconds(10));
    }

    private static ChatRequest req() {
        return new ChatRequest("You write JS.", List.of(ChatMessage.user("hi")), 0);
    }

    private List<Event> of(String type) {
        return events.stream().filter(e -> e.type().equals(type)).toList();
    }

    /** Runs the call and fails if it takes longer than {@link #BOUND}: no fault may hang a turn. */
    private ModelException fails(ModelProvider p) {
        long t0 = System.nanoTime();
        ModelException e = assertThrows(ModelException.class, () -> p.stream(req(), t -> {}));
        assertTrue(System.nanoTime() - t0 < BOUND.toNanos(), "took longer than " + BOUND + ": " + e.getMessage());
        assertEquals(1, of("model.error").size(), "one model.error, at the end");
        assertEquals(
                e.getMessage(),
                of("model.error").getFirst().body().get("message").asText());
        return e;
    }

    @Test
    void aRefusedConnectionIsRetriedWithBackoffThenNamed() {
        ModelProvider p = provider(ModelProfile.ANTHROPIC, ChaosServer.refusedUrl(), 2, Duration.ofSeconds(10));
        ModelException e = fails(p);
        assertTrue(e.getMessage().startsWith("cannot reach anthropic at http://127.0.0.1:"), e.getMessage());
        assertTrue(
                e.getMessage().contains("ConnectException") && e.getMessage().contains("gave up after 3 attempts"),
                e.getMessage());
        assertEquals(2, waited.size(), "backed off twice");
        assertTrue(waited.get(0).toMillis() >= 500 && waited.get(0).toMillis() <= 1000, waited.toString());
        assertTrue(waited.get(1).toMillis() >= 1000 && waited.get(1).toMillis() <= 2000, waited.toString());
        assertEquals(
                "connection: ConnectException",
                of("model.retry").getFirst().body().get("reason").asText());
    }

    @Test
    void aResetBeforeAnyResponseIsRetriedAndTheNextAttemptSucceeds() throws Exception {
        server.enqueue(new Reset()).enqueue(ChaosServer.sse(Streams.ANTHROPIC_OK));
        assertEquals("Hello, world", anthropic(2).stream(req(), t -> {}).text());
        assertEquals(1, waited.size());
        assertTrue(of("model.error").isEmpty());
        assertEquals(2, server.requests().size());
    }

    @Test
    void aStreamDroppedBeforeAnyTextIsRetried() throws Exception {
        server.enqueue(new DropAfter("text/event-stream", "event: ping\ndata: {\"type\":\"ping\"}\n\n"))
                .enqueue(ChaosServer.sse(Streams.ANTHROPIC_OK));
        assertEquals("Hello, world", anthropic(2).stream(req(), t -> {}).text());
        assertEquals(1, waited.size());
        assertTrue(
                of("model.retry").getFirst().body().get("reason").asText().startsWith("stream: "),
                of("model.retry").toString());
    }

    @Test
    void aStreamDroppedMidReplyIsNotSentAgain() {
        server.enqueue(new DropAfter("text/event-stream", Streams.chunk("half a rep", null)));
        List<String> seen = new ArrayList<>();
        ModelProvider p = openAi(3);
        ModelException e = assertThrows(ModelException.class, () -> p.stream(req(), seen::add));
        assertEquals(List.of("half a rep"), seen, "the user saw the text once");
        assertTrue(e.getMessage().contains("broke") || e.getMessage().contains("ended before"), e.getMessage());
        assertTrue(waited.isEmpty(), "text the user saw is never sent again");
        assertEquals(1, server.requests().size());
    }

    @Test
    void aStreamThatEndsCleanlyBeforeAnyTextIsRetried() throws Exception {
        // A 200 with an empty body: the server closed before saying anything, as a restarting server does.
        server.enqueue(ChaosServer.sse("")).enqueue(ChaosServer.sse(Streams.OPENAI_OK));
        assertTrue(openAi(2).stream(req(), t -> {}).text().contains("api.readFile"));
        assertEquals(1, waited.size());
    }

    @Test
    void aMalformedEventEndsTheCallWithoutARetry() {
        server.enqueue(ChaosServer.sse(
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delt\n\n"));
        ModelException e = fails(anthropic(3));
        assertTrue(e.getMessage().startsWith("bad stream event from Anthropic"), e.getMessage());
        assertTrue(waited.isEmpty());
    }

    @Test
    void aTruncatedJsonErrorBodyIsShownCutDown() {
        server.enqueue(ChaosServer.json(400, "{\"error\":{\"message\":\"bad req"));
        ModelException e = fails(openAi(3));
        assertTrue(e.getMessage().contains("HTTP 400") && e.getMessage().contains("bad req"), e.getMessage());
    }

    @Test
    void garbageInsteadOfHttpIsAConnectionFailure() {
        server.enqueue(new Garbage("SSH-2.0-OpenSSH_9.6\r\n\u0000\u00ff"));
        ModelException e = fails(openAi(0));
        assertTrue(e.getMessage().startsWith("cannot reach "), e.getMessage());
    }

    @Test
    void aServerThatAcceptsAndNeverAnswersTimesOut() {
        server.enqueue(new Silent(60_000));
        ModelProvider p = provider(ModelProfile.OPENAI_COMPATIBLE, server.baseUrl(), 3, Duration.ofSeconds(1));
        ModelException e = fails(p);
        assertTrue(e.getMessage().contains("HttpTimeoutException"), e.getMessage());
        assertTrue(waited.isEmpty(), "a timed-out request isn't retried (the user guide says so)");
    }

    @Test
    void aStreamThatStallsMidReplyTimesOut() {
        server.enqueue(new StallAfter("text/event-stream", Streams.chunk("thinking", null), 60_000));
        ModelProvider p = provider(ModelProfile.OPENAI_COMPATIBLE, server.baseUrl(), 3, Duration.ofSeconds(1));
        ModelException e = fails(p);
        assertTrue(e.getMessage().contains("no data") && e.getMessage().contains("1 s"), e.getMessage());
        assertTrue(waited.isEmpty());
    }

    @Test
    void aStreamThatStallsBeforeAnyTextTimesOutToo() {
        server.enqueue(new StallAfter("text/event-stream", ": keep-alive\n\n", 60_000));
        ModelProvider p = provider(ModelProfile.ANTHROPIC, server.baseUrl(), 3, Duration.ofSeconds(1));
        ModelException e = fails(p);
        assertTrue(e.getMessage().contains("no data"), e.getMessage());
    }

    @Test
    void aLineWithoutAnEndIsCutOffNotBuffered() {
        // 64 MiB without a newline: the reader must stop at its limit, not hold it all.
        server.enqueue(new Flood("text/event-stream", 64L << 20, 'x'));
        ModelException e = fails(openAi(3));
        assertTrue(e.getMessage().contains("longer than"), e.getMessage());
        assertTrue(waited.isEmpty());
    }
}
