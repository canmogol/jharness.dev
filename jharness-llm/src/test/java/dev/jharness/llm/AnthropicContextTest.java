package dev.jharness.llm;

import static org.junit.jupiter.api.Assertions.*;

import com.sun.net.httpserver.HttpServer;
import dev.jharness.config.ModelProfile;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Spec 109: an Anthropic profile takes its context window from Anthropic's Models API, capped by the profile. */
class AnthropicContextTest {

    HttpServer server;
    final List<String> asked = new java.util.concurrent.CopyOnWriteArrayList<>();
    final HttpClient http =
            HttpClient.newBuilder().proxy(java.net.ProxySelector.of(null)).build();
    final EventBus bus = new EventBus("s-test");

    @BeforeEach
    void forget() {
        AnthropicProvider.forgetReported();
    }

    @AfterEach
    void stop() {
        if (server != null) {
            server.stop(0);
        }
    }

    /** A fake API answering the given paths with JSON and recording each request's path and headers; else a 404. */
    private String serve(Map<String, String> answers) throws Exception {
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/", ex -> {
            String path = ex.getRequestURI().getPath();
            asked.add(ex.getRequestMethod() + " " + path + " key="
                    + ex.getRequestHeaders().getFirst("x-api-key") + " version="
                    + ex.getRequestHeaders().getFirst("anthropic-version"));
            String body = answers.get(path);
            byte[] b = (body == null ? "{\"type\":\"error\"}" : body).getBytes(StandardCharsets.UTF_8);
            ex.sendResponseHeaders(body == null ? 404 : 200, b.length);
            ex.getResponseBody().write(b);
            ex.close();
        });
        server.start();
        return "http://127.0.0.1:" + server.getAddress().getPort();
    }

    private static ModelProfile profile(String baseUrl, Integer window) {
        return new ModelProfile(
                "opus",
                ModelProfile.ANTHROPIC,
                baseUrl,
                "claude-x",
                "TEST_KEY",
                8192,
                null,
                0,
                Duration.ofSeconds(1),
                Duration.ofSeconds(5),
                window == null ? ModelProfile.ANTHROPIC_CONTEXT_WINDOW : window,
                true,
                null,
                ModelProfile.DEFAULT_SUMMARY_TOKENS,
                window != null);
    }

    private AnthropicProvider provider(ModelProfile p, String key) {
        return new AnthropicProvider(p, http, bus, () -> Origin.main(0), k -> "TEST_KEY".equals(k) ? key : null);
    }

    @Test
    void theModelsApiIsAskedWithTheKeyAndVersion() throws Exception {
        String base = serve(Map.of(
                "/v1/models/claude-x", "{\"id\":\"claude-x\",\"max_input_tokens\":1000000,\"max_tokens\":128000}"));
        assertEquals(
                new ContextProbe.Found("Anthropic", 1_000_000),
                ContextProbe.anthropic(http, profile(base, null), "k-1", ContextProbe.DEADLINE));
        assertEquals(List.of("GET /v1/models/claude-x key=k-1 version=" + AnthropicProvider.VERSION), asked);
    }

    @Test
    void theWindowRules() throws Exception {
        String base = serve(Map.of("/v1/models/claude-x", "{\"max_input_tokens\":1000000}"));
        var reported = provider(profile(base, null), "k");
        assertEquals(ModelProfile.ANTHROPIC_CONTEXT_WINDOW, reported.contextWindow(), "before asking: the default");
        assertEquals(
                "Context window: 1,000,000 tokens, as Anthropic reports for claude-x.", reported.discoverContext());
        assertEquals(1_000_000, reported.contextWindow(), "no contextWindow: Anthropic's");

        var smaller = provider(profile(base, 300_000), "k");
        assertNull(smaller.discoverContext());
        assertEquals(300_000, smaller.contextWindow(), "a profile under Anthropic's window wins: it caps the cost");

        var bigger = provider(profile(base, 2_000_000), "k");
        String warn = bigger.discoverContext();
        assertEquals(
                1_000_000,
                bigger.contextWindow(),
                "a profile over Anthropic's window: Anthropic's, since longer requests fail");
        assertEquals(
                "Anthropic reports 1,000,000 tokens of context for claude-x, less than profile opus's contextWindow"
                        + " (2,000,000); using 1,000,000.",
                warn);
        assertEquals(1, asked.size(), "asked once per base URL and model");
    }

    @Test
    void noAnswerMeansTheDefaultAndSaysSo() throws Exception {
        String base = serve(Map.of());
        var p = provider(profile(base, null), "k");
        String n = p.discoverContext();
        assertEquals(ModelProfile.ANTHROPIC_CONTEXT_WINDOW, p.contextWindow());
        assertTrue(n.contains("so JHarness assumes 200,000 tokens; set \"contextWindow\" in profile opus"), n);
        AnthropicProvider.forgetReported();
        var set = provider(profile(base, 500_000), "k");
        assertNull(set.discoverContext(), "a set window with nothing reported says nothing");
        assertEquals(500_000, set.contextWindow());
    }

    @Test
    void numbersOutOfRangeAreIgnored() throws Exception {
        String base = serve(Map.of("/v1/models/claude-x", "{\"max_input_tokens\":12}"));
        assertNull(ContextProbe.anthropic(http, profile(base, null), "k", ContextProbe.DEADLINE));
    }

    @Test
    void withoutAKeyNothingIsAskedOrSaid() throws Exception {
        String base = serve(Map.of("/v1/models/claude-x", "{\"max_input_tokens\":1000000}"));
        var p = provider(profile(base, null), null);
        assertNull(p.discoverContext());
        assertEquals(ModelProfile.ANTHROPIC_CONTEXT_WINDOW, p.contextWindow());
        assertTrue(asked.isEmpty(), asked.toString());
    }

    @Test
    void anApiThatHangsIsGivenUpOnAtTheDeadline() throws Exception {
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.setExecutor(java.util.concurrent.Executors.newCachedThreadPool());
        server.createContext("/", ex -> {
            try {
                Thread.sleep(10_000); // real time: an API that hangs
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            ex.close();
        });
        server.start();
        String base = "http://127.0.0.1:" + server.getAddress().getPort();
        long t0 = System.nanoTime();
        assertNull(ContextProbe.anthropic(http, profile(base, null), "k", Duration.ofMillis(300)));
        assertTrue(System.nanoTime() - t0 < Duration.ofSeconds(3).toNanos(), "gave up at the deadline");
    }

    @Test
    void theEventSaysWhereTheWindowCameFrom() throws Exception {
        String base = serve(Map.of("/v1/models/claude-x", "{\"max_input_tokens\":1000000}"));
        List<String> events = new java.util.concurrent.CopyOnWriteArrayList<>();
        bus.subscribe(e -> {
            if (e.type().equals("model.context_window")) {
                events.add(e.body().toString());
            }
        });
        provider(profile(base, null), "k").discoverContext();
        assertEquals(1, events.size());
        assertTrue(
                events.get(0).contains("\"window\":1000000")
                        && events.get(0).contains("\"from\":\"server\"")
                        && events.get(0).contains("\"server\":\"Anthropic\""),
                events.get(0));
    }
}
