package dev.jharness.net.forge;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import dev.jharness.net.http.HttpException;
import dev.jharness.net.http.HttpOperations;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Supplier;
import java.util.function.UnaryOperator;
import java.util.regex.Pattern;

/**
 * Spec 172 (D-208): opens a pull request with a {@link Forge} adapter. The request goes through a client from
 * {@code HttpClients} (the session's, so through the egress proxy and its network rules; redirects are never followed), to
 * the adapter's API for the repository's host only. The token never appears in a result or an error.
 */
public final class ForgeClient {

    /** Error bodies are short; anything longer is cut. */
    private static final int ERROR_CHARS = 1_000;

    /** Spec 200: the default cap on an answer, {@code http.maxResponseBytes}'s default. */
    public static final long MAX_BYTES = 10L * 1024 * 1024;
    /**
     * Review F7: a create answer is read up to this, whatever {@code http.maxResponseBytes} is, so a pull request that was
     * opened is never reported as failed for its answer's size.
     */
    static final long OPEN_BYTES = 16L * 1024 * 1024;
    /** Spec 200: the most pull requests one {@code prList} asks for. */
    public static final int MAX_LIST = 50;

    private final Supplier<HttpClient> client;
    private final UnaryOperator<URI> route;
    private final long maxBytes;
    private final boolean ownsClients;

    /**
     * @param client the session's client ({@code HttpOperations}); tests pass a client for a local server
     * @param route sessions pass {@code u -> u}; tests map an adapter's API to a local stand-in, and can record it
     */
    public ForgeClient(Supplier<HttpClient> client, UnaryOperator<URI> route) {
        this(client, route, MAX_BYTES, false);
    }

    /**
     * @param maxBytes spec 200: the most of an answer that is read ({@code http.maxResponseBytes}); a longer one fails
     * @param ownsClients whether each client from {@code client} is built for one call and shut down after it (the session's, spec 169)
     */
    public ForgeClient(Supplier<HttpClient> client, UnaryOperator<URI> route, long maxBytes, boolean ownsClients) {
        this.client = client;
        this.route = route;
        this.maxBytes = maxBytes;
        this.ownsClients = ownsClients;
    }

    /** An answer: its status, its body as read (within the cap) and the body parsed, or an empty object. */
    record Answer(int status, String raw, JsonNode json, String link) {}

    /**
     * Opens the pull request.
     *
     * @param source where the token came from, such as {@code the token in GITLAB_TOKEN (git.credentials key "gitlab.com")},
     *     for the 401 and 403 messages; never the token
     * @return {@code {"number", "url", "repository", "base", "head", "draft"}} and, as every {@code api.git} result has
     *     them (spec 135), {@code exitCode} 0, an {@code output} line, {@code truncated}, {@code timedOut} and {@code durationMs}
     * @throws HttpException with the product's reason, readable, when it refuses; with its status for 401 and 403
     */
    public ObjectNode open(Forge f, ForgeRepo repo, Proposal p, String token, String source, Duration timeout) {
        if (token == null || token.isBlank()) {
            throw new HttpException("no " + f.product() + " token for " + repo.host() + "/" + repo.fullName()
                    + ": the user maps one in git.credentials");
        }
        if (p.draft() && !f.drafts()) {
            throw new HttpException(f.noDrafts());
        }
        URI api = route.apply(f.api(repo));
        HttpRequest req = build(() -> f.request(api, repo, p, token, timeout), f, token);
        if (!sameOrigin(req.uri(), api)) {
            // An adapter bug must never send the token anywhere else.
            throw new IllegalStateException(
                    f.kind() + " built a request for " + req.uri().getHost() + ", not its API " + api.getHost());
        }
        long start = System.nanoTime();
        long deadline = start + timeout.toNanos();
        HttpClient c = client.get();
        Answer res;
        try {
            res = send(c, f, req, token, "opening the " + f.noun(), deadline, timeout, OPEN_BYTES);
        } catch (HttpException e) {
            // Review F2, N2: past the deadline the request may have gone, only its answer missing.
            throw e.pastDeadline()
                    ? HttpException.deadline(e.getMessage() + "; the " + f.noun() + " may have been opened: check with"
                            + " api.git({op: \"prList\"}) before opening it again")
                    : e;
        } finally {
            release(c);
        }
        JsonNode answer = res.json();
        Forge.Opened o = f.opened(res.status(), answer, repo, p);
        if (o != null) {
            if (o.number() <= 0 || o.url() == null || !o.url().startsWith("https://")) {
                throw new HttpException(
                        f.product() + " answered " + res.status() + " without a " + f.noun() + " number or URL");
            }
            String ref = f.reference(o.number());
            return Json.object()
                    .put("number", o.number())
                    .put("url", o.url())
                    .put("repository", repo.fullName())
                    .put("base", p.base())
                    .put("head", p.head())
                    .put("draft", o.draft())
                    .put("exitCode", 0)
                    .put(
                            "output",
                            output(f.noun(), ref, o.url(), p.head(), p.base(), o.draft())
                                    + (p.draft() && !o.draft() ? "(" + f.draftDropped() + ")\n" : ""))
                    .put("truncated", false)
                    .put("timedOut", false)
                    .put("durationMs", (System.nanoTime() - start) / 1_000_000);
        }
        throw new HttpException(
                redact(f.refused(res.status(), answer, res.raw(), repo, p, source), token), res.status());
    }

    // --- Spec 200: reading pull requests ----------------------------------------------------------------

    /**
     * Lists the repository's open pull requests, newest first.
     *
     * @param max 1 to {@link #MAX_LIST}
     * @param token the git host's token, or null to send none
     * @param source where the token came from, for the 401 and 403 hints; never the token
     * @return {@code {"pullRequests": [...], "count", "truncated", "repository", "provider", "host"}} and git's result fields
     * @throws HttpException naming the product, the status and its reason when the host refuses
     */
    public ObjectNode list(Forge f, ForgeRepo repo, int max, String token, String source, Duration timeout) {
        if (max < 1 || max > MAX_LIST) {
            throw new IllegalArgumentException("max must be from 1 to " + MAX_LIST);
        }
        long start = System.nanoTime();
        Deadline d = Deadline.from(start, timeout);
        PullReader r = f.reader();
        URI base = route.apply(readBase(f, r, repo));
        HttpClient c = client.get();
        try {
            Answer a = get(c, f, repo, base, r.list(repo, max), r.headers(token), token, d, f.noun() + "s");
            if (a.status() != 200) {
                throw refusal(f, repo, f.noun() + "s", a, token, source);
            }
            if (!a.json().isArray() && !a.json().path("values").isArray()) {
                throw new HttpException(
                        f.product() + " answered " + a.status() + " without a list of " + f.noun() + "s");
            }
            List<PullView.Listed> all = r.listed(a.json());
            List<PullView.Listed> items = all.subList(0, Math.min(max, all.size()));
            ObjectNode out = Json.object();
            var arr = out.putArray("pullRequests");
            StringBuilder lines = new StringBuilder();
            for (PullView.Listed l : items) {
                arr.add(l.json());
                lines.append(f.reference(l.number()))
                        .append(' ')
                        .append(PullView.line(l.head(), PullView.NAME_CHARS))
                        .append(" → ")
                        .append(PullView.line(l.base(), PullView.NAME_CHARS))
                        .append(": ")
                        .append(PullView.line(l.title(), PullView.TITLE_CHARS))
                        .append(l.draft() ? " (draft)" : "")
                        .append('\n');
            }
            boolean truncated = all.size() >= max;
            if (items.isEmpty()) {
                lines.append("no open ")
                        .append(f.noun())
                        .append("s on ")
                        .append(repo.fullName())
                        .append('\n');
            } else if (truncated) {
                lines.append("(the first ").append(max).append("; there may be more)\n");
            }
            return redacted(
                    out.put("count", items.size())
                            .put("truncated", truncated)
                            .put("repository", repo.fullName())
                            .put("provider", f.kind())
                            .put("host", repo.host())
                            .put("exitCode", 0)
                            .put("output", lines.toString())
                            .put("timedOut", false)
                            .put("durationMs", (System.nanoTime() - start) / 1_000_000),
                    token);
        } finally {
            release(c);
        }
    }

    /**
     * Shows one pull request: its state, checks and review status. The pull request is read first; a follow-up call
     * (checks, reviews, mergeability) that fails leaves its part {@code unknown} with a note instead of failing the view.
     *
     * @return {@link PullView}'s fields, {@code repository}, {@code provider}, {@code host} and git's result fields
     * @throws HttpException naming the product, the status and its reason when the host refuses the pull request
     */
    public ObjectNode view(Forge f, ForgeRepo repo, int number, String token, String source, Duration timeout) {
        if (number < 1) {
            throw new IllegalArgumentException("number must be a whole number from 1");
        }
        long start = System.nanoTime();
        Deadline d = Deadline.from(start, timeout);
        PullReader r = f.reader();
        URI base = route.apply(readBase(f, r, repo));
        HttpClient c = client.get();
        try {
            String what = f.noun() + " " + f.reference(number);
            Answer a = get(c, f, repo, base, r.view(repo, number), r.headers(token), token, d, what);
            if (a.status() != 200) {
                throw refusal(f, repo, what, a, token, source);
            }
            if (!a.json().isObject()) {
                throw new HttpException(f.product() + " answered " + a.status() + " without a " + f.noun());
            }
            PullView v = new PullView();
            r.viewed(a.json(), v);
            if (v.number != number) {
                throw new HttpException(f.product() + " answered with " + f.noun() + " " + f.reference(v.number)
                        + ", not " + f.reference(number));
            }
            boolean timedOut = false;
            for (PullReader.Call call : r.more(repo, v)) {
                if (d.left() <= 0) {
                    // Review F2: one deadline for the whole view; a call it leaves no time for isn't made.
                    v.failed(
                            call.name(),
                            "the " + call.name() + " call wasn't made: the view timed out after " + timeout.toMillis()
                                    + " ms");
                    timedOut = true;
                    continue;
                }
                timedOut |= !step(c, f, repo, base, r, call, v, token, d);
            }
            return redacted(
                    v.json()
                            .put("repository", repo.fullName())
                            .put("provider", f.kind())
                            .put("host", repo.host())
                            .put("exitCode", 0)
                            .put("output", v.output(f))
                            .put("truncated", v.checksTruncated)
                            .put("timedOut", timedOut)
                            .put("durationMs", (System.nanoTime() - start) / 1_000_000),
                    token);
        } finally {
            release(c);
        }
    }

    /**
     * Review F5: the whole result with the token redacted, once, after it is built: a host can echo the token in any field.
     * The token is matched as it is written in JSON.
     */
    static ObjectNode redacted(ObjectNode result, String token) {
        if (token == null || token.isEmpty()) {
            return result;
        }
        String quoted = Json.write(com.fasterxml.jackson.databind.node.TextNode.valueOf(token));
        String text = Json.write(result);
        String inJson = quoted.substring(1, quoted.length() - 1);
        return text.contains(inJson) ? (ObjectNode) Json.parse(text.replace(inJson, "***")) : result;
    }

    /**
     * One follow-up call of a view into {@code v}; a refusal or a failure becomes a note. For the contract tests, which
     * check each call on its own; {@link #view} runs them all.
     */
    public void step(Forge f, ForgeRepo repo, PullReader.Call call, PullView v, String token, Duration timeout) {
        PullReader r = f.reader();
        URI base = route.apply(readBase(f, r, repo));
        HttpClient c = client.get();
        try {
            step(c, f, repo, base, r, call, v, token, Deadline.from(System.nanoTime(), timeout));
        } finally {
            release(c);
        }
    }

    /** One follow-up call; false when it timed out. */
    private boolean step(
            HttpClient c,
            Forge f,
            ForgeRepo repo,
            URI base,
            PullReader r,
            PullReader.Call call,
            PullView v,
            String token,
            Deadline d) {
        try {
            Answer a = get(c, f, repo, base, call.path(), r.headers(token), token, d, call.name());
            if (a.status() == 200) {
                r.read(call.name(), a.json(), v);
                PullReader.Call then = r.next(call, a.json(), a.link(), repo, v);
                if (then != null) {
                    return d.left() > 0 ? step(c, f, repo, base, r, then, v, token, d) : false;
                }
            } else {
                v.failed(
                        call.name(),
                        redact(
                                f.product() + " refused the " + call.name() + " call (HTTP " + a.status() + "): "
                                        + f.reason(a.json(), a.raw()),
                                token));
            }
            return true;
        } catch (HttpException e) {
            v.failed(call.name(), redact(e.getMessage(), token));
            return !e.pastDeadline();
        }
    }

    /** Review F6: the reader's base, which must be on the adapter's API's scheme, host and port: the token's one destination. */
    private static URI readBase(Forge f, PullReader r, ForgeRepo repo) {
        URI base = r.base(f, repo);
        URI api = f.api(repo);
        if (!base.getScheme().equalsIgnoreCase(api.getScheme())
                || !base.getHost().equalsIgnoreCase(api.getHost())
                || port(base) != port(api)) {
            throw new IllegalStateException(f.kind() + "'s read base " + base.getScheme() + "://" + base.getHost() + ":"
                    + port(base) + " isn't its API's host " + api.getHost());
        }
        return base;
    }

    /**
     * Review F6: a read's path is under the base after normalizing, has no {@code .} or {@code ..} segment, and has no
     * {@code %} but in the reader's one encoded part.
     */
    static boolean under(URI req, URI base, String encoded) {
        if (!req.getScheme().equalsIgnoreCase(base.getScheme())
                || !req.getHost().equalsIgnoreCase(base.getHost())
                || port(req) != port(base)) {
            return false;
        }
        String raw = Objects.requireNonNullElse(req.getRawPath(), "");
        String root =
                Objects.requireNonNullElse(base.normalize().getRawPath(), "").replaceAll("/+$", "") + "/";
        for (String seg : raw.split("/", -1)) {
            if (seg.equals(".") || seg.equals("..")) {
                return false;
            }
        }
        String plain =
                encoded == null ? raw : raw.replaceFirst(java.util.regex.Pattern.quote("/" + encoded + "/"), "/x/");
        if (plain.contains("%")) {
            return false;
        }
        String norm = Objects.requireNonNullElse(req.normalize().getRawPath(), "");
        return norm.equals(raw) && norm.startsWith(root);
    }

    /** Review F2: one deadline for a whole call, every request of it and their bodies. */
    record Deadline(long end, Duration timeout) {
        static Deadline from(long start, Duration timeout) {
            return new Deadline(start + timeout.toNanos(), timeout);
        }

        long left() {
            return end - System.nanoTime();
        }
    }

    /** A GET of {@code path} under {@code base}, checked to stay under it. */
    private Answer get(
            HttpClient c,
            Forge f,
            ForgeRepo repo,
            URI base,
            String path,
            Map<String, String> headers,
            String token,
            Deadline d,
            String what) {
        long left = Math.max(1, d.left());
        HttpRequest req = build(
                () -> {
                    HttpRequest.Builder b = HttpRequest.newBuilder(under(base, path))
                            .timeout(Duration.ofNanos(left))
                            .GET();
                    headers.forEach(b::header);
                    return b.build();
                },
                f,
                token);
        if (!under(req.uri(), base, f.reader().encoded(repo))) {
            // A reader bug must never send the token anywhere else.
            throw new IllegalStateException(f.kind() + " built a read for "
                    + req.uri().getHost() + req.uri().getRawPath() + ", not under " + base);
        }
        return send(c, f, req, token, "reading the " + what, d.end(), d.timeout(), maxBytes);
    }

    /**
     * Review F3: builds a request; the JDK's refusal of a header value quotes the value, token and all, so any exception
     * here becomes an {@link HttpException} with the token redacted.
     */
    private static HttpRequest build(Supplier<HttpRequest> make, Forge f, String token) {
        try {
            return make.get();
        } catch (HttpException e) {
            throw new HttpException(redact(e.getMessage(), token), e.status());
        } catch (RuntimeException e) {
            throw new HttpException(redact(f.product() + " request couldn't be built: " + e.getMessage(), token));
        }
    }

    /**
     * Sends a request and reads its answer up to {@code cap} bytes, all before {@code deadline} (review F2: the request's own
     * timeout covers only the headers); the token is redacted from any message.
     */
    private Answer send(
            HttpClient c,
            Forge f,
            HttpRequest req,
            String token,
            String doing,
            long deadline,
            Duration timeout,
            long cap) {
        HttpOperations.Capped capped = new HttpOperations.Capped(cap + 1);
        CompletableFuture<HttpResponse<HttpOperations.Capped>> pending;
        try {
            pending = c.sendAsync(req, info -> capped);
        } catch (RuntimeException e) {
            throw new HttpException(
                    redact(f.product() + " request failed while " + doing + ": " + e.getMessage(), token));
        }
        HttpResponse<HttpOperations.Capped> res;
        try {
            long wait = deadline - System.nanoTime();
            if (wait <= 0) {
                throw new TimeoutException();
            }
            res = pending.get(wait, TimeUnit.NANOSECONDS);
        } catch (TimeoutException e) {
            pending.cancel(true);
            throw HttpException.deadline(f.product() + " timed out after " + timeout.toMillis() + " ms while " + doing);
        } catch (InterruptedException e) {
            pending.cancel(true);
            Thread.currentThread().interrupt();
            throw new HttpException("interrupted while " + doing);
        } catch (ExecutionException e) {
            Throwable cause = e.getCause() == null ? e : e.getCause();
            if (cause instanceof java.net.ConnectException
                    || cause instanceof java.net.http.HttpConnectTimeoutException) {
                // Review N2: no connection, so nothing was sent.
                throw new HttpException(redact(unanswered(f.product(), req.uri(), (IOException) cause), token)
                        + " (no connection was made, so" + " nothing was "
                        + (req.method().equals("GET") ? "read" : "sent")
                        + (req.method().equals("POST") ? ": nothing was opened)" : ")"));
            }
            if (cause instanceof java.net.http.HttpTimeoutException) {
                // Review N3: the request's own timeout is about the time left; it firing first is the deadline too.
                throw HttpException.deadline(
                        f.product() + " timed out after " + timeout.toMillis() + " ms while " + doing);
            }
            if (cause instanceof IOException io) {
                throw new HttpException(redact(unanswered(f.product(), req.uri(), io), token));
            }
            throw new HttpException(
                    redact(f.product() + " request failed while " + doing + ": " + cause.getMessage(), token));
        }
        byte[] body = res.body().bytes();
        if (res.body().truncated() || body.length > cap) {
            if (cap == OPEN_BYTES && res.statusCode() / 100 == 2) {
                throw new HttpException(f.product() + " answered " + res.statusCode() + ": the " + f.noun()
                        + " was opened, but its answer is over " + cap
                        + " bytes, so its number and URL weren't read; find it with api.git({op: \"prList\"})");
            }
            throw new HttpException(
                    f.product() + "'s answer while " + doing + " is over http.maxResponseBytes (" + cap + " bytes)");
        }
        // Review N1: the token is redacted before anything is parsed or cut, so a token across a field's bound leaves
        // no prefix.
        String raw = redact(new String(body, StandardCharsets.UTF_8), token);
        return new Answer(
                res.statusCode(),
                raw,
                parse(raw),
                res.headers().firstValue("link").orElse(null));
    }

    /** A refused read in the product's words, with what to do for the usual statuses. */
    private static HttpException refusal(Forge f, ForgeRepo repo, String what, Answer a, String token, String source) {
        String r = repo.fullName();
        String key = repo.host() + "/" + r;
        String setup = "the user (not the agent) maps one to " + key
                + " in git.credentials in ~/.jharness/settings.json, puts it in"
                + " ~/.jharness/secrets (mode 0600) or the environment, and restarts JHarness";
        String hint = switch (a.status()) {
            case 401 ->
                token == null
                        ? " (" + f.product() + " wants a token: " + setup + ")"
                        : " (" + source + " was refused: it may have expired or been revoked; " + setup + ")";
            case 403 ->
                token == null
                        ? " (" + f.product() + " wants a token: " + setup + ")"
                        : " (" + source + " can't read " + f.noun() + "s on " + r
                                + ": it needs read access to the repository and its " + f.noun() + "s)";
            case 404 ->
                token == null
                        ? " (no public repository or " + f.noun() + " there; for a private one " + setup + ")"
                        : " (no repository " + r + " or " + what + " the token can see on " + repo.host() + ")";
            default -> "";
        };
        return new HttpException(
                redact(
                        f.product() + " refused reading the " + what + " on " + r + " (HTTP " + a.status() + "): "
                                + f.reason(a.json(), a.raw()) + hint,
                        token),
                a.status());
    }

    /** Spec 169: a client built for one call is shut down after it. */
    private void release(HttpClient c) {
        if (ownsClients) {
            c.shutdownNow();
        }
    }

    static boolean sameOrigin(URI a, URI b) {
        return a.getScheme().equalsIgnoreCase(b.getScheme())
                && a.getHost().equalsIgnoreCase(b.getHost())
                && port(a) == port(b)
                && Objects.requireNonNullElse(a.getRawPath(), "")
                        .startsWith(Objects.requireNonNullElse(b.getRawPath(), ""));
    }

    private static int port(URI u) {
        return u.getPort() != -1 ? u.getPort() : u.getScheme().equalsIgnoreCase("https") ? 443 : 80;
    }

    /** Spec 135: the result's one line, like the output of git's own operations. */
    public static String output(String noun, String ref, String url, String head, String base, boolean draft) {
        return "opened " + noun + " " + ref + ": " + url + " (" + head + " → " + base + ")" + (draft ? " (draft)" : "")
                + "\n";
    }

    /** The proxy's refusal of a CONNECT tunnel, as the JDK reports it (see {@code ProxyWiringTest}). */
    private static final Pattern REFUSED_TUNNEL =
            Pattern.compile("Tunnel failed, got: 403|Proxy returns \"HTTP/1\\.[01] 403");

    /** Spec 124: a refused tunnel is the network rules or the user's answer, not the host; say how to allow it. */
    static String unanswered(String product, URI uri, IOException e) {
        // Review N4: a refused connection may carry no message.
        String msg = e.getMessage() != null
                ? e.getMessage()
                : e instanceof java.net.ConnectException
                        ? "connection refused"
                        : e.getClass().getSimpleName();
        if (REFUSED_TUNNEL.matcher(msg).find()) {
            String host = uri.getHost();
            return "the proxy refused " + host
                    + ": the network rules don't allow it, or it was denied when asked; allow it with /network allow "
                    + host + " (an allow line in ~/.jharness/network.rules), then try again";
        }
        return product + " didn't answer: " + msg;
    }

    static JsonNode parse(String body) {
        try {
            return body == null || body.isBlank() ? Json.object() : Json.parse(body);
        } catch (RuntimeException e) {
            return Json.object();
        }
    }

    /** A body on one line, cut to a thousand characters. */
    static String cut(String s) {
        String one = s == null ? "" : s.strip().replaceAll("\\s+", " ");
        return one.length() <= ERROR_CHARS ? one : one.substring(0, ERROR_CHARS) + "…";
    }

    static String redact(String text, String token) {
        return token == null || token.isEmpty() ? text : text.replace(token, "***");
    }

    /** A JSON string for a body, as the adapters send it. */
    static HttpRequest.BodyPublisher json(ObjectNode body) {
        return HttpRequest.BodyPublishers.ofString(Json.write(body), StandardCharsets.UTF_8);
    }

    /** {@code base} and {@code path}, joined with one '/'; {@code path} starts with '/'. */
    static URI under(URI base, String path) {
        return URI.create(base.toString().replaceAll("/+$", "") + path);
    }
}
