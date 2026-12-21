package dev.jharness.net.review;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.ReviewerSettings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.net.http.HttpClients;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.LongConsumer;
import java.util.function.Supplier;

/**
 * The action reviewer behind a System One server (spec 038, D-031), such as hosted Jev or any server that speaks
 * {@code POST /v1/systemone}. A status other than 200, a timeout, an unreachable server or an answer without a usable
 * {@code noul} is a failure, which follows {@code onError}.
 */
public final class SystemOneReviewer extends DecisionReviewer {

    private final String apiKey;
    private final HttpClient client;
    /** Spec 206: with {@code --log-model-bodies}, where each review's request and response are logged. */
    private volatile dev.jharness.events.BodyLog bodies;

    /**
     * @param apiKey the bearer token, or null for a server without one
     * @param workspace the workspace folder's name, sent as context
     */
    public SystemOneReviewer(
            ReviewerSettings settings, String apiKey, EventBus bus, Supplier<Origin> origin, String workspace) {
        super(settings, bus, origin, workspace);
        this.apiKey = apiKey;
        this.client = HttpClients.create();
    }

    /** Spec 206 (D-235): logs each review's exchange, its key redacted; null for none. */
    public SystemOneReviewer bodies(dev.jharness.events.BodyLog log) {
        this.bodies = log;
        return this;
    }

    @Override
    double send(String body, LongConsumer waitedMs) throws Failure {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(settings.url()))
                .timeout(settings.timeout())
                .header("Content-Type", "application/json")
                .header("Accept", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8));
        if (apiKey != null) {
            b.header("Authorization", "Bearer " + apiKey);
        }
        HttpRequest req = b.build();
        var log = bodies;
        var ex = log == null
                ? dev.jharness.events.BodyLog.Exchange.NONE
                : log.request(
                        origin.get().agent(),
                        "reviewer",
                        1,
                        req.method(),
                        req.uri(),
                        req.headers().map(),
                        body,
                        apiKey == null ? java.util.List.of() : java.util.List.of(apiKey));
        CompletableFuture<HttpResponse<String>> f =
                client.sendAsync(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        HttpResponse<String> r;
        try {
            r = f.get(settings.timeout().toMillis(), TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            f.cancel(true);
            ex.ended(
                    dev.jharness.events.BodyLog.ERROR,
                    "no answer within " + settings.timeout().toMillis() + " ms");
            throw new Failure("no answer within " + settings.timeout().toMillis() + " ms");
        } catch (InterruptedException e) {
            f.cancel(true);
            ex.ended(dev.jharness.events.BodyLog.CANCELLED, "interrupted");
            Thread.currentThread().interrupt();
            throw new Failure("interrupted");
        } catch (ExecutionException e) {
            String why = failure(
                    e.getCause() == null ? e : e.getCause(), settings.timeout().toMillis());
            ex.ended(dev.jharness.events.BodyLog.ERROR, why);
            throw new Failure(why);
        }
        ex.received(r.statusCode(), r.headers().map());
        ex.bytes(r.body().getBytes(StandardCharsets.UTF_8));
        ex.ended(dev.jharness.events.BodyLog.COMPLETE, null);
        if (r.statusCode() != 200) {
            throw new Failure("HTTP " + r.statusCode() + detail(r.body()));
        }
        try {
            return noul(Json.parse(r.body()));
        } catch (IllegalArgumentException e) {
            throw new Failure("its answer is not JSON");
        }
    }

    /** Why a request failed: a timeout (a connect timeout too) says so; anything else names the cause. */
    static String failure(Throwable c, long timeoutMs) {
        return c instanceof HttpTimeoutException
                ? "no answer within " + timeoutMs + " ms"
                : "cannot reach it: " + (c.getMessage() == null ? c.getClass().getSimpleName() : c.getMessage());
    }

    /** The error's {@code detail}, when the body has a short one (TypeSafe documents 400 and 422 that way). */
    private static String detail(String body) {
        try {
            JsonNode d = Json.parse(body).get("detail");
            if (d != null && d.isTextual()) {
                return ": " + cut(d.asText(), 200);
            }
        } catch (IllegalArgumentException ignored) {
            // Not JSON: the status alone says enough.
        }
        return "";
    }
}
