package dev.jharness.llm;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import dev.jharness.config.ModelProfile;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;

/** Native streaming Anthropic Messages client for Claude (D-013). */
public final class AnthropicProvider extends HttpProvider {

    static final String VERSION = "2023-06-01";

    /** Stream error types that may succeed if the request is sent again (spec 020). */
    static final java.util.Set<String> RETRYABLE_ERRORS = java.util.Set.of("overloaded_error", "rate_limit_error", "api_error");

    public AnthropicProvider(ModelProfile profile, HttpClient http, EventBus bus, Supplier<Origin> origin,
            Function<String, String> env) {
        super(profile, http, bus, origin, env);
    }

    /** @param waiter waits before a retry (spec 020); null for the real wait */
    public AnthropicProvider(ModelProfile profile, HttpClient http, EventBus bus, Supplier<Origin> origin,
            Function<String, String> env, RetryWait waiter) {
        super(profile, http, bus, origin, env, waiter);
    }

    /** Spec 109: what Anthropic's Models API reported, by base URL and model, so subagents and /model don't ask again. */
    private static final java.util.Map<String, ContextProbe.Found> REPORTED = new java.util.concurrent.ConcurrentHashMap<>();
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
            f = ContextProbe.anthropic(http, profile, k, ContextProbe.DEADLINE);
            if (f == null) {
                f = NONE;
            }
            REPORTED.put(key(), f);
        }
        int window = contextWindow();
        String source = f.tokens() > 0 && window == f.tokens() ? "server" : profile.contextWindowSet() ? "profile" : "default";
        var ev = Json.object().put("profile", profile.name()).put("model", profile.model()).put("window", window).put("from", source);
        if (f.tokens() > 0) {
            ev.put("server", f.server()).put("reported", f.tokens());
        }
        if (profile.contextWindowSet()) {
            ev.put("set", profile.contextWindow());
        }
        bus.publish(origin.get(), "model.context_window", ev);
        if (f.tokens() > 0 && profile.contextWindowSet() && f.tokens() < profile.contextWindow()) {
            return String.format("Anthropic reports %,d tokens of context for %s, less than profile %s's contextWindow (%,d); using %,d.",
                    f.tokens(), profile.model(), profile.name(), profile.contextWindow(), f.tokens());
        }
        if (f.tokens() > 0 && !profile.contextWindowSet()) {
            return String.format("Context window: %,d tokens, as Anthropic reports for %s.", f.tokens(), profile.model());
        }
        if (!profile.contextWindowSet()) {
            return String.format("Anthropic didn't say how much context %s has, so JHarness assumes %,d tokens; set \"contextWindow\""
                    + " in profile %s to change it.", profile.model(), window, profile.name());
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
        boolean cache = profile.promptCache() && req.cache();
        if (req.system() != null && !req.system().isEmpty()) {
            if (cache) {
                cached(o.putArray("system").addObject().put("type", "text").put("text", req.system()));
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
                cached(msg.putArray("content").addObject().put("type", "text").put("text", c.content()));
            } else {
                msg.put("content", c.content());
            }
        }
        return o;
    }

    /** Marks a block as the end of a cached prefix (5-minute cache). */
    private static void cached(ObjectNode block) {
        block.putObject("cache_control").put("type", "ephemeral");
    }

    @Override
    ChatReply parse(InputStream in, Consumer<String> delta, Consumer<String> thinkingDelta) throws IOException, ModelException {
        StringBuilder text = new StringBuilder();
        StringBuilder thinking = new StringBuilder();
        String[] stop = {null};
        int[] usage = {0, 0, 0, 0};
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
                    JsonNode u = j.path("message").path("usage");
                    usage[0] = u.path("input_tokens").asInt();
                    usage[2] = u.path("cache_read_input_tokens").asInt();
                    usage[3] = u.path("cache_creation_input_tokens").asInt();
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
                }
                case "message_stop" -> {
                    stopped[0] = true;
                    return false;
                }
                case "error" -> throw new ModelException("Anthropic error: " + errorMessage(j), null,
                        RETRYABLE_ERRORS.contains(j.path("error").path("type").asText("")));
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
        return new ChatReply(text.toString(), thinking.toString(), stop[0] == null ? "end_turn" : stop[0],
                usage[0] + usage[2] + usage[3], usage[1], usage[2], usage[3]);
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
