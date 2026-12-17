package dev.jharness.net.forge;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Objects;
import java.util.function.Supplier;
import java.util.function.UnaryOperator;
import java.util.regex.Pattern;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import dev.jharness.events.Json;
import dev.jharness.net.http.HttpException;

/**
 * Spec 172 (D-208): opens a pull request with a {@link Forge} adapter. The request goes through a client from
 * {@code HttpClients} (the session's, so through the egress proxy and its network rules; redirects are never followed), to
 * the adapter's API for the repository's host only. The token never appears in a result or an error.
 */
public final class ForgeClient {

    /** Error bodies are short; anything longer is cut. */
    private static final int ERROR_CHARS = 1_000;

    private final Supplier<HttpClient> client;
    private final UnaryOperator<URI> route;

    /**
     * @param client the session's client ({@code HttpOperations}); tests pass a client for a local server
     * @param route sessions pass {@code u -> u}; tests map an adapter's API to a local stand-in, and can record it
     */
    public ForgeClient(Supplier<HttpClient> client, UnaryOperator<URI> route) {
        this.client = client;
        this.route = route;
    }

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
        HttpRequest req = f.request(api, repo, p, token, timeout);
        if (!sameOrigin(req.uri(), api)) {
            // An adapter bug must never send the token anywhere else.
            throw new IllegalStateException(f.kind() + " built a request for " + req.uri().getHost() + ", not its API " + api.getHost());
        }
        HttpResponse<String> res;
        long start = System.nanoTime();
        try {
            res = client.get().send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        } catch (IOException e) {
            throw new HttpException(redact(unanswered(f.product(), req.uri(), e), token));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new HttpException("interrupted while opening the " + f.noun());
        }
        JsonNode answer = parse(res.body());
        Forge.Opened o = f.opened(res.statusCode(), answer, repo, p);
        if (o != null) {
            if (o.number() <= 0 || o.url() == null || !o.url().startsWith("https://")) {
                throw new HttpException(f.product() + " answered " + res.statusCode() + " without a " + f.noun() + " number or URL");
            }
            String ref = f.reference(o.number());
            return Json.object().put("number", o.number()).put("url", o.url()).put("repository", repo.fullName())
                    .put("base", p.base()).put("head", p.head()).put("draft", o.draft())
                    .put("exitCode", 0).put("output", output(f.noun(), ref, o.url(), p.head(), p.base(), o.draft())
                            + (p.draft() && !o.draft() ? "(" + f.draftDropped() + ")\n" : ""))
                    .put("truncated", false).put("timedOut", false).put("durationMs", (System.nanoTime() - start) / 1_000_000);
        }
        throw new HttpException(redact(f.refused(res.statusCode(), answer, res.body(), repo, p, source), token), res.statusCode());
    }

    static boolean sameOrigin(URI a, URI b) {
        return a.getScheme().equalsIgnoreCase(b.getScheme()) && a.getHost().equalsIgnoreCase(b.getHost()) && port(a) == port(b)
                && Objects.requireNonNullElse(a.getRawPath(), "").startsWith(Objects.requireNonNullElse(b.getRawPath(), ""));
    }

    private static int port(URI u) {
        return u.getPort() != -1 ? u.getPort() : u.getScheme().equalsIgnoreCase("https") ? 443 : 80;
    }

    /** Spec 135: the result's one line, like the output of git's own operations. */
    public static String output(String noun, String ref, String url, String head, String base, boolean draft) {
        return "opened " + noun + " " + ref + ": " + url + " (" + head + " → " + base + ")" + (draft ? " (draft)" : "") + "\n";
    }

    /** The proxy's refusal of a CONNECT tunnel, as the JDK reports it (see {@code ProxyWiringTest}). */
    private static final Pattern REFUSED_TUNNEL = Pattern.compile("Tunnel failed, got: 403|Proxy returns \"HTTP/1\\.[01] 403");

    /** Spec 124: a refused tunnel is the network rules or the user's answer, not the host; say how to allow it. */
    static String unanswered(String product, URI uri, IOException e) {
        String msg = String.valueOf(e.getMessage());
        if (REFUSED_TUNNEL.matcher(msg).find()) {
            String host = uri.getHost();
            return "the proxy refused " + host + ": the network rules don't allow it, or it was denied when asked; allow it with /network allow "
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
