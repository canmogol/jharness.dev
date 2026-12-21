package dev.jharness.llm;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.ModelProfile;
import dev.jharness.events.Json;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

/**
 * Spec 066: asks an OpenAI-compatible server how much context it loaded the model with. Each server says it its own way;
 * all are asked at once, with one deadline, and the first in the order below that answers wins. Requests go through the
 * same client as chat requests, so through the egress proxy.
 */
final class ContextProbe {

    /** What a server reported: its kind and the context in tokens. */
    record Found(String server, int tokens) {}

    static final Duration DEADLINE = Duration.ofSeconds(2);

    private ContextProbe() {}

    /** The server root: the base URL without a trailing {@code /v1}. */
    static String root(String baseUrl) {
        String b = baseUrl.replaceAll("/+$", "");
        return b.endsWith("/v1") ? b.substring(0, b.length() - 3) : b;
    }

    /** Spec 206: where a lookup's request and response are logged: the body log, the agent and the profile's key. */
    record Log(dev.jharness.events.BodyLog bodies, String agent, String key) {}

    /** Asks every kind of server; null when none answered with a usable number before the deadline. */
    static Found probe(HttpClient http, ModelProfile p, String apiKey, Duration deadline) {
        return probe(http, p, apiKey, deadline, null);
    }

    /** @param log spec 206: where each lookup is logged, or null */
    static Found probe(HttpClient http, ModelProfile p, String apiKey, Duration deadline, Log log) {
        String root = root(p.baseUrl());
        String model = p.model();
        List<CompletableFuture<Found>> asks = new ArrayList<>();
        // vLLM, and hosted servers such as OpenRouter: the model's entry in /v1/models.
        asks.add(get(log, p, http, p.baseUrl() + "/models", apiKey, deadline).thenApply(j -> {
            for (JsonNode m : j.path("data")) {
                if (model.equals(m.path("id").asText())) {
                    int n = firstInt(m, "max_model_len", "context_length");
                    return n > 0 ? new Found(m.has("max_model_len") ? "vLLM" : "the server's model list", n) : null;
                }
            }
            return null;
        }));
        // llama.cpp: /props, the context of one slot.
        asks.add(get(log, p, http, root + "/props", apiKey, deadline).thenApply(j -> {
            int n = j.path("default_generation_settings").path("n_ctx").asInt(0);
            if (n <= 0) {
                n = j.path("n_ctx").asInt(0);
            }
            return n > 0 ? new Found("llama.cpp", n) : null;
        }));
        // LM Studio 0.4 and later: /api/v1/models, the context of a loaded instance.
        asks.add(get(log, p, http, root + "/api/v1/models", apiKey, deadline).thenApply(j -> {
            for (JsonNode m : j.path("models")) {
                if (model.equals(m.path("key").asText())) {
                    for (JsonNode i : m.path("loaded_instances")) {
                        int n = i.path("config").path("context_length").asInt(0);
                        if (n > 0) {
                            return new Found("LM Studio", n);
                        }
                    }
                    return null;
                }
            }
            return null;
        }));
        // Older LM Studio: /api/v0/models, the context it loaded the model with.
        asks.add(get(log, p, http, root + "/api/v0/models", apiKey, deadline).thenApply(j -> {
            for (JsonNode m : j.path("data")) {
                if (model.equals(m.path("id").asText())) {
                    int n = m.path("loaded_context_length").asInt(0);
                    return n > 0 ? new Found("LM Studio", n) : null;
                }
            }
            return null;
        }));
        // Ollama: /api/ps for a loaded model's context, else a num_ctx parameter from /api/show.
        asks.add(get(log, p, http, root + "/api/ps", apiKey, deadline).thenApply(j -> {
            for (JsonNode m : j.path("models")) {
                if (model.equals(m.path("name").asText())
                        || model.equals(m.path("model").asText())) {
                    int n = m.path("context_length").asInt(0);
                    return n > 0 ? new Found("Ollama", n) : null;
                }
            }
            return null;
        }));
        asks.add(post(
                        log,
                        p,
                        http,
                        root + "/api/show",
                        apiKey,
                        Json.write(Json.object().put("model", model)),
                        deadline)
                .thenApply(j -> {
                    String params = j.path("parameters").asText("");
                    for (String line : params.split("\n")) {
                        String[] w = line.strip().split("\\s+");
                        if (w.length == 2 && w[0].equals("num_ctx")) {
                            try {
                                return new Found("Ollama", Integer.parseInt(w[1]));
                            } catch (NumberFormatException e) {
                                return null;
                            }
                        }
                    }
                    return null;
                }));
        long end = System.nanoTime() + deadline.toNanos();
        Found best = null;
        for (CompletableFuture<Found> a : asks) {
            try {
                long left = Math.max(1, end - System.nanoTime());
                Found f = a.get(left, TimeUnit.NANOSECONDS);
                if (f != null
                        && f.tokens() >= ModelProfile.MIN_CONTEXT_WINDOW
                        && f.tokens() <= ModelProfile.MAX_CONTEXT_WINDOW) {
                    best = f;
                    break;
                }
            } catch (InterruptedException e) {
                // Spec 156: the caller was interrupted: stop waiting and keep the interrupt for it.
                Thread.currentThread().interrupt();
                break;
            } catch (java.util.concurrent.ExecutionException
                    | java.util.concurrent.TimeoutException
                    | RuntimeException e) {
                // No answer from this kind of server: try the next.
            }
        }
        asks.forEach(a -> a.cancel(true));
        return best;
    }

    /**
     * Spec 109: asks Anthropic's Models API ({@code GET /v1/models/{model}}) for the model's {@code max_input_tokens}. Null
     * when it doesn't answer with a usable number before the deadline: no key, an unknown model, an error or a timeout.
     */
    static Found anthropic(HttpClient http, ModelProfile p, String apiKey, Duration deadline) {
        return anthropic(http, p, apiKey, deadline, null);
    }

    /** @param log spec 206: where the lookup is logged, or null */
    static Found anthropic(HttpClient http, ModelProfile p, String apiKey, Duration deadline, Log log) {
        if (apiKey == null) {
            return null;
        }
        String url = p.baseUrl().replaceAll("/+$", "") + "/v1/models/"
                + URLEncoder.encode(p.model(), StandardCharsets.UTF_8);
        HttpRequest r;
        try {
            r = HttpRequest.newBuilder(URI.create(url))
                    .timeout(deadline)
                    .header("accept", "application/json")
                    .header("x-api-key", apiKey)
                    .header("anthropic-version", AnthropicProvider.VERSION)
                    .GET()
                    .build();
        } catch (IllegalArgumentException e) {
            return null;
        }
        CompletableFuture<JsonNode> ask = send(log, p, http, r, null);
        try {
            int n = ask.get(deadline.toNanos(), TimeUnit.NANOSECONDS)
                    .path("max_input_tokens")
                    .asInt(0);
            return n >= ModelProfile.MIN_CONTEXT_WINDOW && n <= ModelProfile.MAX_CONTEXT_WINDOW
                    ? new Found("Anthropic", n)
                    : null;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return null;
        } catch (java.util.concurrent.ExecutionException | java.util.concurrent.TimeoutException e) {
            return null;
        } finally {
            ask.cancel(true);
        }
    }

    /**
     * Spec 066 and 109: the window to use. The profile's contextWindow when set, else what the server reported, else the
     * profile's default. A server reporting less than the profile says wins, since longer requests would fail.
     */
    static int window(ModelProfile p, Found f) {
        int reported = f == null ? 0 : f.tokens();
        if (p.contextWindowSet()) {
            return reported > 0 ? Math.min(reported, p.contextWindow()) : p.contextWindow();
        }
        return reported > 0 ? reported : p.contextWindow();
    }

    private static int firstInt(JsonNode n, String... fields) {
        for (String f : fields) {
            if (n.path(f).canConvertToInt() && n.path(f).asInt() > 0) {
                return n.path(f).asInt();
            }
        }
        return 0;
    }

    private static CompletableFuture<JsonNode> get(
            Log log, ModelProfile p, HttpClient http, String url, String key, Duration timeout) {
        return send(log, p, http, builder(url, key, timeout).GET().build(), null);
    }

    private static CompletableFuture<JsonNode> post(
            Log log, ModelProfile p, HttpClient http, String url, String key, String body, Duration timeout) {
        return send(
                log,
                p,
                http,
                builder(url, key, timeout)
                        .header("content-type", "application/json")
                        .POST(HttpRequest.BodyPublishers.ofString(body))
                        .build(),
                body);
    }

    private static HttpRequest.Builder builder(String url, String key, Duration timeout) {
        HttpRequest.Builder b =
                HttpRequest.newBuilder(URI.create(url)).timeout(timeout).header("accept", "application/json");
        if (key != null) {
            b.header("authorization", "Bearer " + key);
        }
        return b;
    }

    /** Spec 206: logs the lookup's request before it is sent, and its response when it comes or fails. */
    private static CompletableFuture<JsonNode> send(
            Log log, ModelProfile p, HttpClient http, HttpRequest r, String body) {
        dev.jharness.events.BodyLog.Exchange ex = log == null || log.bodies() == null
                ? dev.jharness.events.BodyLog.Exchange.NONE
                : log.bodies()
                        .request(
                                log.agent(),
                                p.name(),
                                1,
                                r.method(),
                                r.uri(),
                                r.headers().map(),
                                body,
                                log.key() == null ? List.of() : List.of(log.key()));
        try {
            return http.sendAsync(r, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8))
                    .whenComplete((resp, err) -> {
                        if (resp != null) {
                            ex.received(resp.statusCode(), resp.headers().map());
                            ex.bytes(resp.body().getBytes(StandardCharsets.UTF_8));
                            ex.ended(dev.jharness.events.BodyLog.COMPLETE, null);
                        } else {
                            ex.ended(
                                    err instanceof java.util.concurrent.CancellationException
                                            ? dev.jharness.events.BodyLog.CANCELLED
                                            : dev.jharness.events.BodyLog.ERROR,
                                    err == null ? null : String.valueOf(err.getMessage()));
                        }
                    })
                    .thenApply(resp -> {
                        if (resp.statusCode() != 200 || resp.body().length() > 4_000_000) {
                            return Json.object();
                        }
                        try {
                            return Json.parse(resp.body());
                        } catch (IllegalArgumentException e) {
                            return Json.object();
                        }
                    });
        } catch (IllegalArgumentException e) {
            ex.ended(dev.jharness.events.BodyLog.ERROR, e.getMessage());
            return CompletableFuture.completedFuture(Json.object());
        }
    }
}
