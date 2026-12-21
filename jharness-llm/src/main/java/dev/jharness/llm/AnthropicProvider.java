package dev.jharness.llm;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.ModelProfile;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;

/** Native streaming Anthropic Messages client for Claude (D-013). */
public final class AnthropicProvider extends HttpProvider {

    /** Spec 214: message_start's model, the one that answered the last request. */
    private volatile String answered;

    @Override
    protected String answeredBy() {
        return answered;
    }

    static final String VERSION = "2023-06-01";

    /** Stream error types that may succeed if the request is sent again (spec 020). */
    static final java.util.Set<String> RETRYABLE_ERRORS =
            java.util.Set.of("overloaded_error", "rate_limit_error", "api_error");

    public AnthropicProvider(
            ModelProfile profile,
            HttpClient http,
            EventBus bus,
            Supplier<Origin> origin,
            Function<String, String> env) {
        super(profile, http, bus, origin, env);
    }

    /** @param waiter waits before a retry (spec 020); null for the real wait */
    public AnthropicProvider(
            ModelProfile profile,
            HttpClient http,
            EventBus bus,
            Supplier<Origin> origin,
            Function<String, String> env,
            RetryWait waiter) {
        super(profile, http, bus, origin, env, waiter);
    }

    /** @param bodies spec 206: the body log for this profile's exchanges, or null for none */
    public AnthropicProvider(
            ModelProfile profile,
            HttpClient http,
            EventBus bus,
            Supplier<Origin> origin,
            Function<String, String> env,
            RetryWait waiter,
            dev.jharness.events.BodyLog bodies) {
        super(profile, http, bus, origin, env, waiter, bodies);
    }

    /** Spec 109: what Anthropic's Models API reported, by base URL and model, so subagents and /model don't ask again. */
    private static final java.util.Map<String, ContextProbe.Found> REPORTED =
            new java.util.concurrent.ConcurrentHashMap<>();

    private static final ContextProbe.Found NONE = new ContextProbe.Found("none", 0);

    private String key() {
        return profile.baseUrl() + "\n" + profile.model();
    }

    /** Spec 109: the profile's contextWindow when set (capped by what Anthropic reports), else Anthropic's, else 200,000. */
    @Override
    public int contextWindow() {
        return ContextProbe.window(profile, REPORTED.get(key()));
    }

    @Override
    public String discoverContext() {
        String k;
        try {
            k = apiKey(false);
        } catch (ModelException e) {
            k = null;
        }
        if (k == null) {
            return null; // the first request says the key is missing
        }
        ContextProbe.Found f = REPORTED.get(key());
        if (f == null) {
            f = ContextProbe.anthropic(
                    http,
                    profile,
                    k,
                    ContextProbe.DEADLINE,
                    bodies == null
                            ? null
                            : new ContextProbe.Log(bodies, origin.get().agent(), k));
            if (f == null) {
                f = NONE;
            }
            REPORTED.put(key(), f);
        }
        int window = contextWindow();
        String source =
                f.tokens() > 0 && window == f.tokens() ? "server" : profile.contextWindowSet() ? "profile" : "default";
        var ev = Json.object()
                .put("profile", profile.name())
                .put("model", profile.model())
                .put("window", window)
                .put("from", source);
        if (f.tokens() > 0) {
            ev.put("server", f.server()).put("reported", f.tokens());
        }
        if (profile.contextWindowSet()) {
            ev.put("set", profile.contextWindow());
        }
        bus.publish(origin.get(), "model.context_window", ev);
        if (f.tokens() > 0 && profile.contextWindowSet() && f.tokens() < profile.contextWindow()) {
            return String.format(
                    "Anthropic reports %,d tokens of context for %s, less than profile %s's contextWindow (%,d); using %,d.",
                    f.tokens(), profile.model(), profile.name(), profile.contextWindow(), f.tokens());
        }
        if (f.tokens() > 0 && !profile.contextWindowSet()) {
            return String.format(
                    "Context window: %,d tokens, as Anthropic reports for %s.", f.tokens(), profile.model());
        }
        if (!profile.contextWindowSet()) {
            return String.format(
                    "Anthropic didn't say how much context %s has, so JHarness assumes %,d tokens; set \"contextWindow\""
                            + " in profile %s to change it.",
                    profile.model(), window, profile.name());
        }
        return null;
    }

    /** Tests: forget what Anthropic reported. */
    static void forgetReported() {
        REPORTED.clear();
    }

    @Override
    URI endpoint() {
        return URI.create(profile.baseUrl() + "/v1/messages");
    }

    @Override
    HttpRequest.Builder request(URI uri, String body) throws ModelException {
        return HttpRequest.newBuilder(uri)
                .POST(HttpRequest.BodyPublishers.ofString(body))
                .header("x-api-key", apiKey(true))
                .header("anthropic-version", VERSION);
    }

    @Override
    ObjectNode body(ChatRequest req) {
        ObjectNode o = Json.object();
        o.put("model", profile.model());
        o.put("max_tokens", req.maxTokens() > 0 ? req.maxTokens() : profile.maxTokens());
        o.put("stream", true);
        String ttl = cacheTtl(req);
        boolean cache = ttl != null;
        if (req.system() != null && !req.system().isEmpty()) {
            if (cache) {
                cached(o.putArray("system").addObject().put("type", "text").put("text", req.system()), ttl);
            } else {
                o.put("system", req.system());
            }
        }
        ArrayNode m = o.putArray("messages");
        int last = req.messages().size() - 1;
        for (int i = 0; i <= last; i++) {
            ChatMessage c = req.messages().get(i);
            ObjectNode msg = m.addObject().put("role", c.role());
            if (cache && i == last) {
                // The second breakpoint: the next request reads everything up to here from the cache (spec 040).
                cached(msg.putArray("content").addObject().put("type", "text").put("text", c.content()), ttl);
            } else {
                msg.put("content", c.content());
            }
        }
        return o;
    }

    /**
     * Marks a block as the end of a cached prefix. Spec 205: the 5-minute cache sends no {@code ttl}, so its requests stay
     * byte-for-byte what they were; both breakpoints share one TTL, so a longer one never follows a shorter one.
     */
    private static void cached(ObjectNode block, String ttl) {
        ObjectNode c = block.putObject("cache_control").put("type", "ephemeral");
        if (ModelProfile.TTL_1H.equals(ttl)) {
            c.put("ttl", ttl);
        }
    }

    @Override
    String cacheTtl(ChatRequest req) {
        return req.cache() ? profile.cacheTtl() : null;
    }

    /** Spec 205: writes the reply didn't split by TTL went to the cache this request asked for. */
    @Override
    ChatReply settle(ChatReply reply, ChatRequest req) {
        if (reply.cacheWrite1hTokens() >= 0) {
            return reply;
        }
        return reply.withCacheWrite1h(ModelProfile.TTL_1H.equals(cacheTtl(req)) ? reply.cacheWriteTokens() : 0);
    }

    @Override
    ChatReply parse(InputStream in, Consumer<String> delta, Consumer<String> thinkingDelta)
            throws IOException, ModelException {
        StringBuilder text = new StringBuilder();
        StringBuilder thinking = new StringBuilder();
        String[] stop = {null};
        // input, output, cache read, cache write, 1-hour cache write (-1 until the reply splits writes by TTL)
        int[] usage = {0, 0, 0, 0, -1};
        boolean[] stopped = {false};
        Sse.read(in, (event, data) -> {
            JsonNode j;
            try {
                j = Json.parse(data);
            } catch (IllegalArgumentException e) {
                throw new ModelException("bad stream event from Anthropic: " + e.getMessage());
            }
            String type = j.path("type").asText(event == null ? "" : event);
            switch (type) {
                case "message_start" -> {
                    answered = j.path("message").path("model").asText(null);
                    JsonNode u = j.path("message").path("usage");
                    usage[0] = u.path("input_tokens").asInt();
                    usage[2] = u.path("cache_read_input_tokens").asInt();
                    usage[3] = u.path("cache_creation_input_tokens").asInt();
                    split(u, usage);
                }
                case "content_block_delta" -> {
                    JsonNode d = j.path("delta");
                    if ("text_delta".equals(d.path("type").asText())) {
                        String t = d.path("text").asText("");
                        text.append(t);
                        delta.accept(t);
                    } else if ("thinking_delta".equals(d.path("type").asText())) {
                        String t = d.path("thinking").asText("");
                        thinking.append(t);
                        thinkingDelta.accept(t);
                    }
                }
                case "message_delta" -> {
                    if (j.path("delta").hasNonNull("stop_reason")) {
                        stop[0] = j.path("delta").get("stop_reason").asText();
                    }
                    JsonNode u = j.path("usage");
                    if (u.has("output_tokens")) {
                        usage[1] = u.get("output_tokens").asInt();
                    }
                    // Spec 168: message_delta's counts are cumulative; when it has input or cache counts they replace
                    // message_start's (a request whose server tools ran the model more than once read more input).
                    if (u.hasNonNull("input_tokens")) {
                        usage[0] = u.get("input_tokens").asInt();
                    }
                    if (u.hasNonNull("cache_read_input_tokens")) {
                        usage[2] = u.get("cache_read_input_tokens").asInt();
                    }
                    if (u.hasNonNull("cache_creation_input_tokens")) {
                        usage[3] = u.get("cache_creation_input_tokens").asInt();
                    }
                    split(u, usage);
                }
                case "message_stop" -> {
                    stopped[0] = true;
                    return false;
                }
                case "error" ->
                    throw new ModelException(
                            "Anthropic error: " + errorMessage(j),
                            null,
                            RETRYABLE_ERRORS.contains(
                                    j.path("error").path("type").asText("")));
                default -> {
                    // ping, content_block_start, content_block_stop
                }
            }
            return true;
        });
        if (!stopped[0]) {
            // Spec 163: retryable, so a stream that ended before any text is sent again; text the user saw never is.
            throw new ModelException("the stream from Anthropic ended before message_stop", null, true);
        }
        return new ChatReply(
                text.toString(),
                thinking.toString(),
                stop[0] == null ? "end_turn" : stop[0],
                usage[0] + usage[2] + usage[3],
                usage[1],
                usage[2],
                usage[3],
                usage[4]);
    }

    /** Spec 205: {@code usage.cache_creation}'s per-TTL counts, when the reply has them. */
    private static void split(JsonNode u, int[] usage) {
        JsonNode c = u.path("cache_creation");
        if (c.hasNonNull("ephemeral_1h_input_tokens") || c.hasNonNull("ephemeral_5m_input_tokens")) {
            usage[4] = c.path("ephemeral_1h_input_tokens").asInt(0);
        }
    }

    @Override
    String errorMessage(JsonNode body) {
        JsonNode e = body.path("error");
        String type = e.path("type").asText("");
        String m = e.path("message").asText("");
        if (m.isEmpty()) {
            return Json.write(body);
        }
        return type.isEmpty() ? m : type + ": " + m;
    }
}
