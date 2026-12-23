package dev.jharness.llm;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.ModelProfile;
import dev.jharness.events.BodyLog;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.net.EgressProxy;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpConnectTimeoutException;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.concurrent.ThreadLocalRandom;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Shared HTTP, event and error handling for both providers. API keys never reach events. */
abstract class HttpProvider implements ModelProvider {

    /** The model the last response said answered it, or null when the provider doesn't say (spec 214). */
    protected String answeredBy() {
        return null;
    }

    final ModelProfile profile;
    final HttpClient http;
    final EventBus bus;
    final Supplier<Origin> origin;
    final Function<String, String> env;
    private volatile InputStream current;
    private volatile boolean cancelled;
    /** Spec 171: a retry wait is under way, and whether a model switch ended it. Guarded by {@link #waitLock}. */
    private boolean pausing;

    private boolean abandoned;
    private final Object waitLock = new Object();
    private final RetryWait waiter;
    /** Spec 206: where this profile's requests and responses are logged, or null when they aren't. */
    final BodyLog bodies;
    /**
     * Spec 183 (D-219): what the retry back-off and a server's retry-after read; set by {@link ModelProviders} before the
     * provider is used, the real clock but in tests.
     */
    volatile dev.jharness.events.HostClock clock = dev.jharness.events.HostClock.SYSTEM;

    @Override
    public int contextWindow() {
        return profile.contextWindow();
    }

    @Override
    public int maxTokens() {
        return profile.maxTokens();
    }

    @Override
    public int summaryTokens() {
        return profile.summaryTokens();
    }

    @Override
    public dev.jharness.config.ModelPrice price() {
        return profile.price();
    }

    @Override
    public double compactAt() {
        return profile.compactAt();
    }

    @Override
    public boolean compactBelowTier() {
        return profile.compactBelowTier();
    }

    @Override
    public String cacheTtl() {
        return profile.cacheTtl();
    }

    /** Spec 205: the TTL this request's cache breakpoints carry, or null when it marks none. */
    String cacheTtl(ChatRequest req) {
        return null;
    }

    /** Spec 205: a parsed reply made whole with what only the request knows; the default changes nothing. */
    ChatReply settle(ChatReply reply, ChatRequest req) {
        return reply.cacheWrite1hTokens() < 0 ? reply.withCacheWrite1h(0) : reply;
    }

    @Override
    public void cancel() {
        cancelled = true;
        synchronized (waitLock) {
            waitLock.notifyAll();
        }
        InputStream in = current;
        if (in != null) {
            try {
                in.close();
            } catch (IOException ignored) {
                // Closing ends the blocked read.
            }
        }
    }

    @Override
    public boolean retrying() {
        synchronized (waitLock) {
            return pausing && !abandoned && !cancelled;
        }
    }

    @Override
    public boolean abandonRetry() {
        synchronized (waitLock) {
            if (!pausing || abandoned || cancelled) {
                return false;
            }
            abandoned = true;
            waitLock.notifyAll();
            return true;
        }
    }

    /** Whether the session is offline (D-055). */
    boolean offline;

    /** Spec 171: the host and port of {@code baseUrl}, which names the server to the user; never the path or a user part. */
    String server() {
        String base = profile.baseUrl();
        if (base == null) {
            return "";
        }
        try {
            URI u = URI.create(base);
            if (u.getHost() == null) {
                return "";
            }
            return u.getHost() + (u.getPort() >= 0 ? ":" + u.getPort() : "");
        } catch (IllegalArgumentException e) {
            return "";
        }
    }

    /** Spec 169: shuts the client down; a call in flight fails, and none should be. */
    @Override
    public void close() {
        http.shutdownNow();
    }

    HttpProvider(
            ModelProfile profile,
            HttpClient http,
            EventBus bus,
            Supplier<Origin> origin,
            Function<String, String> env) {
        this(profile, http, bus, origin, env, null);
    }

    /** @param waiter waits before a retry, or null for the real wait that cancel ends */
    HttpProvider(
            ModelProfile profile,
            HttpClient http,
            EventBus bus,
            Supplier<Origin> origin,
            Function<String, String> env,
            RetryWait waiter) {
        this(profile, http, bus, origin, env, waiter, null);
    }

    /** @param bodies spec 206: the body log for this profile's exchanges, or null for none */
    HttpProvider(
            ModelProfile profile,
            HttpClient http,
            EventBus bus,
            Supplier<Origin> origin,
            Function<String, String> env,
            RetryWait waiter,
            BodyLog bodies) {
        this.bodies = bodies;
        this.waiter = waiter != null ? waiter : this::defaultPause;
        this.profile = profile;
        this.http = http;
        this.bus = bus;
        this.origin = origin;
        this.env = env;
    }

    @Override
    public String provider() {
        return profile.provider();
    }

    @Override
    public String model() {
        return profile.model();
    }

    String apiKey(boolean required) throws ModelException {
        if (profile.apiKeyEnv() == null) {
            if (required) {
                throw new ModelException("profile " + profile.name() + " needs \"apiKeyEnv\"");
            }
            return null;
        }
        String k = env.apply(profile.apiKeyEnv());
        if (k == null || k.isBlank()) {
            if (required) {
                throw new ModelException(
                        "set the environment variable " + profile.apiKeyEnv() + " for model profile " + profile.name());
            }
            return null;
        }
        return k;
    }

    /** Builds the request; implementations add headers. */
    abstract HttpRequest.Builder request(URI uri, String body) throws ModelException;

    abstract URI endpoint();

    abstract ObjectNode body(ChatRequest req);

    /** Parses the event stream, calling {@code delta} per reply chunk and {@code thinking} per thinking chunk; returns the reply. */
    abstract ChatReply parse(InputStream in, Consumer<String> delta, Consumer<String> thinking)
            throws IOException, ModelException;

    /** The message from an error body, or a cut-down body. */
    abstract String errorMessage(JsonNode body);

    @Override
    public final ChatReply stream(ChatRequest req, Consumer<String> onDelta) throws ModelException {
        cancelled = false;
        synchronized (waitLock) {
            pausing = false;
            abandoned = false;
        }
        int attempts = profile.retries() + 1;
        Failure last = null;
        int tried = 0;
        try {
            for (int n = 1; ; n++) {
                Failure f;
                last = null;
                try {
                    ChatReply reply = attempt(req, onDelta, n);
                    var done = ModelEvents.completed(provider(), model(), reply, profile.price(), cacheTtl(req));
                    // Spec 214: the model that answered, when the response names another one (a safeguard's fallback).
                    String by = answeredBy();
                    if (by != null && !by.isEmpty() && !by.startsWith(model())) {
                        done.put("answeredBy", by);
                    }
                    bus.publish(origin.get(), "model.completed", done);
                    return reply;
                } catch (Failure x) {
                    f = x;
                }
                last = f;
                tried = n;
                if (cancelled) {
                    throw new ModelException("interrupted", f.getCause());
                }
                String gaveUp = n > 1 ? " (gave up after " + n + " attempts)" : "";
                if (!f.retryable || n >= attempts) {
                    throw new ModelException(f.getMessage() + gaveUp, f.getCause());
                }
                Duration wait;
                if (f.retryAfter != null) {
                    if (f.retryAfter.compareTo(profile.retryMaxWait()) > 0) {
                        throw new ModelException(
                                f.getMessage() + "; the server asks to wait " + seconds(f.retryAfter)
                                        + ", longer than retryMaxWait (" + seconds(profile.retryMaxWait()) + ")"
                                        + gaveUp,
                                f.getCause());
                    }
                    wait = f.retryAfter;
                } else {
                    wait = backoff(n, profile.retryMaxWait());
                }
                var retry = Json.object()
                        .put("provider", provider())
                        .put("model", model())
                        .put("profile", profile.name())
                        .put("attempt", n + 1)
                        .put("attempts", attempts)
                        .put("waitMs", wait.toMillis())
                        .put("reason", f.reason)
                        .put("message", f.getMessage())
                        .put("server", server());
                if (f.retryAfter != null) {
                    retry.put("fromServer", true);
                }
                bus.publish(origin.get(), "model.retry", retry);
                boolean waited;
                synchronized (waitLock) {
                    pausing = true;
                }
                try {
                    waited = waiter.pause(wait);
                } finally {
                    synchronized (waitLock) {
                        pausing = false;
                    }
                }
                synchronized (waitLock) {
                    if (abandoned) {
                        // Spec 171: the user switched models; the next attempt goes to the new one.
                        last = null;
                        throw new ModelException(SWITCHED);
                    }
                }
                if (!waited) {
                    throw new ModelException("interrupted");
                }
            }
        } catch (ModelException e) {
            error(e.getMessage(), last, tried);
            throw e;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            error("interrupted", null, 0);
            throw new ModelException("interrupted", e);
        } finally {
            current = null;
        }
    }

    /** Response headers that go on {@code model.response}: none can hold a credential (spec 021 AC-02). */
    static boolean loggedHeader(String name) {
        String n = name.toLowerCase(java.util.Locale.ROOT);
        return n.equals("retry-after")
                || n.equals("retry-after-ms")
                || n.equals("x-should-retry")
                || n.equals("content-type")
                || n.startsWith("anthropic-ratelimit-")
                || n.startsWith("x-ratelimit-");
    }

    private ObjectNode response(HttpResponse<?> resp, int attempt, long ms) {
        ObjectNode o = Json.object()
                .put("provider", provider())
                .put("model", model())
                .put("attempt", attempt)
                .put("status", resp.statusCode())
                .put("durationMs", ms);
        var h = resp.headers();
        h.firstValue("request-id").or(() -> h.firstValue("x-request-id")).ifPresent(id -> o.put("requestId", id));
        ObjectNode logged = Json.object();
        new java.util.TreeMap<>(h.map()).forEach((k, v) -> {
            if (loggedHeader(k) && !v.isEmpty()) {
                logged.put(k.toLowerCase(java.util.Locale.ROOT), String.join(", ", v));
            }
        });
        if (!logged.isEmpty()) {
            o.set("headers", logged);
        }
        return o;
    }

    /** One failed request that may be sent again; {@link #stream} decides. */
    static final class Failure extends Exception {
        final boolean retryable;
        final Duration retryAfter;
        final String reason;

        Failure(String message, Throwable cause, boolean retryable, Duration retryAfter, String reason) {
            super(message, cause);
            this.retryable = retryable;
            this.retryAfter = retryAfter;
            this.reason = reason;
        }
    }

    /** Spec 206: the key this profile sends, for redaction; null when there is none. */
    String keyForRedaction() {
        try {
            return apiKey(false);
        } catch (ModelException e) {
            return null;
        }
    }

    /** Spec 206: logs a request about to be sent, returning its exchange ({@link BodyLog.Exchange#NONE} when not logging). */
    BodyLog.Exchange logRequest(HttpRequest r, String body, int attempt) {
        if (bodies == null) {
            return BodyLog.Exchange.NONE;
        }
        String key = keyForRedaction();
        return bodies.request(
                origin.get().agent(),
                profile.name(),
                attempt,
                r.method(),
                r.uri(),
                r.headers().map(),
                body,
                key == null ? java.util.List.of() : java.util.List.of(key));
    }

    /** Sends the request once. Nothing that was streamed to the user is ever sent again. */
    private ChatReply attempt(ChatRequest req, Consumer<String> onDelta, int n)
            throws ModelException, Failure, InterruptedException {
        var requested = Json.object()
                .put("provider", provider())
                .put("model", model())
                .put("profile", profile.name())
                .put("messages", req.messages().size())
                .put("attempt", n);
        String ttl = cacheTtl(req);
        if (ttl != null) {
            // Spec 205: the TTL both cache breakpoints of this request carry.
            requested.put("cacheTtl", ttl);
        }
        String json = Json.write(body(req));
        HttpRequest r;
        try {
            r = request(endpoint(), json)
                    .timeout(profile.responseTimeout())
                    .header("content-type", "application/json")
                    .header("accept", "text/event-stream")
                    .build();
        } catch (ModelException e) {
            bus.publish(origin.get(), "model.request", requested);
            throw e;
        }
        // Spec 206: the request line is written before the request is sent.
        BodyLog.Exchange ex = logRequest(r, json, n);
        if (ex.logged()) {
            requested.put("bodyId", ex.id());
        }
        bus.publish(origin.get(), "model.request", requested);
        try {
            ChatReply reply = exchange(r, ex, req, onDelta, n);
            ex.ended(BodyLog.COMPLETE, null);
            return reply;
        } catch (ModelException | Failure | RuntimeException | InterruptedException e) {
            ex.ended(
                    cancelled || e instanceof InterruptedException ? BodyLog.CANCELLED : BodyLog.ERROR, e.getMessage());
            throw e;
        }
    }

    private ChatReply exchange(HttpRequest r, BodyLog.Exchange ex, ChatRequest req, Consumer<String> onDelta, int n)
            throws ModelException, Failure, InterruptedException {
        HttpResponse<InputStream> resp;
        long sent = System.nanoTime();
        try {
            resp = http.send(r, HttpResponse.BodyHandlers.ofInputStream());
        } catch (IOException e) {
            if (cancelled) {
                throw new ModelException("interrupted", e);
            }
            if (NO_CHALLENGE.equals(e.getMessage())) {
                // The JDK's client, which holds the proxy's credentials, throws on a 401 without WWW-Authenticate
                // instead of
                // returning it. It is the server's answer: the key is wrong, and sending it again won't help.
                bus.publish(
                        origin.get(),
                        "model.response",
                        Json.object()
                                .put("provider", provider())
                                .put("model", model())
                                .put("attempt", n)
                                .put("status", 401)
                                .put("durationMs", (System.nanoTime() - sent) / 1_000_000));
                throw new Failure(provider() + " returned HTTP 401", e, false, null, "HTTP 401");
            }
            String m = "cannot reach " + provider() + " at " + profile.baseUrl() + ": "
                    + e.getClass().getSimpleName() + (e.getMessage() == null ? "" : " " + e.getMessage());
            Matcher tunnel = TUNNEL.matcher(String.valueOf(e.getMessage()));
            String refused = tunnel.find() ? tunnel.group(1) : "";
            if (offline && refused.equals("403")) {
                throw offlineRefused(e);
            }
            if (refused.equals("502")) {
                // Spec 163: the JDK drops the proxy's reason; say whose failure it is.
                m += " (the egress proxy could not connect to the server)";
            }
            throw new Failure(
                    m, e, retryableIo(e), null, "connection: " + e.getClass().getSimpleName());
        }
        ex.received(resp.statusCode(), resp.headers().map());
        ObjectNode responded = response(resp, n, (System.nanoTime() - sent) / 1_000_000);
        if (ex.logged()) {
            responded.put("bodyId", ex.id());
        }
        bus.publish(origin.get(), "model.response", responded);
        if (offline
                && resp.statusCode() == 403
                && resp.headers().firstValue(EgressProxy.DENIED).orElse("").equals("denied")) {
            throw offlineRefused(null);
        }
        if (resp.statusCode() != 200) {
            String text;
            // Spec 206: when logging, the whole error body is read (to the cap), so a body that stalls is watched too.
            try (InputStream in =
                    ex.logged() ? new IdleWatch(ex.capture(resp.body()), profile.responseTimeout()) : resp.body()) {
                current = in;
                byte[] head = in.readNBytes(4096);
                if (ex.logged()) {
                    in.readNBytes((int) BodyLog.MAX_BODY);
                }
                text = new String(head, StandardCharsets.UTF_8);
            } catch (IOException e) {
                text = "";
            }
            String msg;
            try {
                msg = errorMessage(Json.parse(text));
            } catch (IllegalArgumentException e) {
                msg = text.length() > 300 ? text.substring(0, 300) + "…" : text;
            }
            int code = resp.statusCode();
            var h = resp.headers();
            boolean retry = h.firstValue("x-should-retry")
                    .map(v -> v.equalsIgnoreCase("true"))
                    .orElse(retryableStatus(code));
            throw new Failure(
                    provider() + " returned HTTP " + code + ": " + msg,
                    null,
                    retry,
                    retryAfter(
                            h.firstValue("retry-after-ms").orElse(null),
                            h.firstValue("retry-after").orElse(null),
                            Instant.ofEpochMilli(clock.millis())),
                    code == 502 && h.firstValue("x-jharness-proxy").orElse("").equals("upstream")
                            ? unreachable(text)
                            : "HTTP " + code);
        }
        boolean[] streamed = {false};
        IdleWatch watch = new IdleWatch(ex.capture(resp.body()), profile.responseTimeout());
        try (InputStream in = watch) {
            current = in;
            if (cancelled) {
                throw new ModelException("interrupted");
            }
            ChatReply reply = parse(
                    in,
                    t -> {
                        if (!t.isEmpty()) {
                            streamed[0] = true;
                            bus.publish(
                                    origin.get(), "model.delta", Json.object().put("text", t));
                            onDelta.accept(t);
                        }
                    },
                    t -> {
                        if (!t.isEmpty()) {
                            streamed[0] = true;
                            bus.publish(
                                    origin.get(),
                                    "model.thinking_delta",
                                    Json.object().put("text", t));
                        }
                    });
            if (watch.fired()) {
                throw stalled();
            }
            return settle(reply, req);
        } catch (ModelException e) {
            if (watch.fired() && !cancelled) {
                throw stalled();
            }
            if (e.retryable() && !streamed[0] && !cancelled) {
                throw new Failure(e.getMessage(), e, true, null, "stream error");
            }
            throw e;
        } catch (IOException e) {
            if (cancelled) {
                throw new ModelException("interrupted", e);
            }
            if (watch.fired()) {
                throw stalled();
            }
            String m = "the stream from " + provider() + " broke: "
                    + e.getClass().getSimpleName() + (e.getMessage() == null ? "" : " " + e.getMessage());
            throw new Failure(
                    m, e, !streamed[0], null, "stream: " + e.getClass().getSimpleName());
        } finally {
            current = null;
        }
    }

    /** The egress proxy refused this model in offline mode. */
    private Failure offlineRefused(IOException e) {
        return new Failure(
                "offline mode doesn't allow " + provider() + " at " + profile.baseUrl(), e, false, null, "offline");
    }

    /** What the JDK's client says of a 401 without a challenge header. */
    private static final String NO_CHALLENGE = "WWW-Authenticate header missing for response code 401";

    /** Spec 163: a stream that sent nothing for the response timeout; not retried, as a timed-out request isn't. */
    private Failure stalled() {
        return new Failure(
                "no data from " + provider() + " at " + profile.baseUrl() + " for " + seconds(profile.responseTimeout())
                        + " (responseTimeout); the stream stalled",
                null,
                false,
                null,
                "stalled");
    }

    /**
     * Spec 163: the egress proxy's 502 when it couldn't reach the server ({@code jharness egress proxy: cannot reach HOST:PORT:
     * REASON}) is a connection failure, not the server's answer: {@code unreachable: REASON}.
     */
    static String unreachable(String body) {
        int at = body.indexOf("cannot reach ");
        int colon = at < 0 ? -1 : body.indexOf(": ", at);
        return "unreachable: "
                + (colon < 0 ? "connection failed" : body.substring(colon + 2).strip());
    }

    /** Statuses worth sending again, as the official SDKs do: 408, 409, 429 and every 5xx (529 is Anthropic's "overloaded"). */
    static boolean retryableStatus(int code) {
        return code == 408 || code == 409 || code == 429 || code >= 500;
    }

    /** The proxy's answer to CONNECT, as the JDK reports it. */
    private static final Pattern TUNNEL =
            Pattern.compile("(?:Tunnel failed, got: |Proxy returns \"HTTP/1\\.[01] )([0-9]{3})");

    /**
     * Connection failures are worth a retry, except a response timeout (the profile's patience ran out)
     * and a proxy that refused the tunnel (the network rules, which won't change on their own).
     */
    static boolean retryableIo(IOException e) {
        if (e instanceof HttpTimeoutException && !(e instanceof HttpConnectTimeoutException)) {
            return false;
        }
        Matcher m = TUNNEL.matcher(String.valueOf(e.getMessage()));
        if (m.find()) {
            return m.group(1).startsWith("5");
        }
        return true;
    }

    /** {@code retry-after-ms}, else {@code retry-after} in seconds or as an HTTP date; null when neither is usable. */
    static Duration retryAfter(String ms, String header, Instant now) {
        try {
            if (ms != null) {
                return Duration.ofMillis(Math.max(0, Math.round(Double.parseDouble(ms.strip()))));
            }
            if (header == null) {
                return null;
            }
            String v = header.strip();
            if (v.matches("[0-9]+(\\.[0-9]+)?")) {
                return Duration.ofMillis(Math.round(Double.parseDouble(v) * 1000));
            }
            Instant at =
                    ZonedDateTime.parse(v, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant();
            Duration d = Duration.between(now, at);
            return d.isNegative() ? Duration.ZERO : d;
        } catch (RuntimeException e) {
            return null;
        }
    }

    /** 1 s, 2 s, 4 s ... capped at {@code max}, each cut to a random 50–100% so clients don't retry in step. */
    static Duration backoff(int failedAttempt, Duration max) {
        long full = Math.min(max.toMillis(), 1000L << Math.min(failedAttempt - 1, 20));
        return Duration.ofMillis(full / 2 + ThreadLocalRandom.current().nextLong(full / 2 + 1));
    }

    private static String seconds(Duration d) {
        long s = (d.toMillis() + 999) / 1000;
        return s + " s";
    }

    /** Waits on {@link #waitLock}, so {@link #cancel} ends the wait at once. */
    private boolean defaultPause(Duration d) throws InterruptedException {
        dev.jharness.events.HostClock c = clock;
        long end = c.nanoTime() + d.toNanos();
        synchronized (waitLock) {
            while (!cancelled && !abandoned) {
                long left = end - c.nanoTime();
                if (left <= 0) {
                    return true;
                }
                c.waitOn(waitLock, Math.max(1, left / 1_000_000) * 1_000_000L);
            }
        }
        return false;
    }

    /** The message a retry wait ends with when the user switched models (spec 171). */
    static final String SWITCHED = "stopped waiting to retry: switched to another model";

    /** Spec 171: with the last failed request's reason and how many attempts were made, so the user reads what failed. */
    private void error(String message, Failure last, int tried) {
        var o = Json.object()
                .put("provider", provider())
                .put("message", message)
                .put("profile", profile.name())
                .put("server", server());
        if (last != null && last.reason != null) {
            o.put("reason", last.reason).put("attempts", tried);
        }
        bus.publish(origin.get(), "model.error", o);
    }
}
