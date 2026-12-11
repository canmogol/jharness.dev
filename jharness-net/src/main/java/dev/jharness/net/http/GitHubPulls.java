package dev.jharness.net.http;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.function.Supplier;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import dev.jharness.events.Json;

/**
 * Spec 114: opens a GitHub pull request through the REST API ({@code POST /repos/OWNER/REPO/pulls}). The request goes
 * through a client from {@link HttpClients}, so through the egress proxy and its network rules, to
 * {@code api.github.com} only. The token is sent as a bearer token and never appears in a result or an error.
 */
public final class GitHubPulls {

    /** The only host this sends to. */
    public static final URI API = URI.create("https://api.github.com");
    static final String API_VERSION = "2022-11-28";
    /** GitHub's error bodies are short; anything longer is cut. */
    private static final int ERROR_CHARS = 1_000;

    private final Supplier<HttpClient> client;
    private final URI base;

    /** The session's client ({@link HttpOperations#github()}); tests pass a local stand-in for {@code api.github.com}. */
    GitHubPulls(Supplier<HttpClient> client, URI base) {
        this.client = client;
        this.base = base;
    }

    /** What to open; names are checked by the caller ({@code GitOperations.pullRequest}). */
    public record Request(String owner, String repo, String title, String body, String base, String head, boolean draft) {}

    /**
     * Opens the pull request.
     *
     * @return {@code {"number": N, "url": "https://github.com/…/pull/N", "repository": "OWNER/REPO", "base": …, "head": …, "draft": …}}
     *     plus, as every other {@code api.git} result has them (spec 135, D-170), {@code "exitCode": 0}, an {@code "output"} line
     *     such as {@code "opened pull request #N: URL (HEAD → BASE)\n"}, {@code "truncated": false}, {@code "timedOut": false}
     *     and {@code "durationMs"}
     * @throws HttpException with GitHub's reason, readable, when it refuses
     */
    public ObjectNode create(Request r, String token, Duration timeout) {
        return create(r, token, "the token mapped to github.com", timeout);
    }

    /**
     * Spec 134: as {@link #create(Request, String, Duration)}; {@code source} says where the token came from, such as
     * {@code the token in GITHUB_TOKEN (git.credentials key "github.com/acme")}, for the 401 and 403 messages. Never the token.
     */
    public ObjectNode create(Request r, String token, String source, Duration timeout) {
        if (token == null || token.isBlank()) {
            throw new HttpException("no GitHub token for github.com/" + r.owner() + "/" + r.repo() + ": the user maps one in git.credentials");
        }
        ObjectNode body = Json.object().put("title", r.title()).put("head", r.head()).put("base", r.base()).put("draft", r.draft());
        if (r.body() != null) {
            body.put("body", r.body());
        }
        URI uri = base.resolve("/repos/" + r.owner() + "/" + r.repo() + "/pulls");
        HttpRequest req = HttpRequest.newBuilder(uri)
                .timeout(timeout)
                .header("Accept", "application/vnd.github+json")
                .header("X-GitHub-Api-Version", API_VERSION)
                .header("Authorization", "Bearer " + token)
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(Json.write(body), StandardCharsets.UTF_8))
                .build();
        HttpResponse<String> res;
        long start = System.nanoTime();
        try {
            res = client.get().send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        } catch (IOException e) {
            throw new HttpException(redact(unanswered(uri, e), token));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new HttpException("interrupted while opening the pull request");
        }
        JsonNode answer = parse(res.body());
        if (res.statusCode() == 201) {
            String url = answer.path("html_url").asText("");
            int number = answer.path("number").asInt(0);
            if (number <= 0 || !url.startsWith("https://")) {
                throw new HttpException("GitHub answered 201 without a pull request number or URL");
            }
            boolean draft = answer.path("draft").asBoolean(r.draft());
            return Json.object().put("number", number).put("url", url).put("repository", r.owner() + "/" + r.repo())
                    .put("base", r.base()).put("head", r.head()).put("draft", draft)
                    .put("exitCode", 0).put("output", output(number, url, r.head(), r.base(), draft))
                    .put("truncated", false).put("timedOut", false).put("durationMs", (System.nanoTime() - start) / 1_000_000);
        }
        throw new HttpException(redact(reason(res.statusCode(), answer, res.body(), r, source), token), res.statusCode());
    }

    /** Spec 135: the result's one line, like the output of git's own operations. */
    static String output(int number, String url, String head, String base, boolean draft) {
        return "opened pull request #" + number + ": " + url + " (" + head + " → " + base + ")" + (draft ? " (draft)" : "") + "\n";
    }

    /** The proxy's refusal of a CONNECT tunnel, as the JDK reports it (see {@code ProxyWiringTest}). */
    private static final java.util.regex.Pattern REFUSED_TUNNEL = java.util.regex.Pattern.compile(
            "Tunnel failed, got: 403|Proxy returns \"HTTP/1\\.[01] 403");

    /** Spec 124: a refused tunnel is the network rules or the user's answer, not GitHub; say how to allow it. */
    static String unanswered(URI uri, IOException e) {
        String msg = String.valueOf(e.getMessage());
        if (REFUSED_TUNNEL.matcher(msg).find()) {
            String host = uri.getHost();
            return "the proxy refused " + host + ": the network rules don't allow it, or it was denied when asked; allow it with /network allow "
                    + host + " (an allow line in ~/.jharness/network.rules), then try again";
        }
        return "GitHub didn't answer: " + msg;
    }

    /** GitHub's reason in words: its message and each error's message, with a hint for the usual cases. */
    static String reason(int status, JsonNode answer, String raw, Request r) {
        return reason(status, answer, raw, r, "the token mapped to github.com");
    }

    /** As above; {@code source} names the secret and key the token came from (spec 134). */
    static String reason(int status, JsonNode answer, String raw, Request r, String source) {
        StringBuilder why = new StringBuilder();
        String message = answer.path("message").asText("");
        why.append(message.isBlank() ? cut(raw) : message);
        for (JsonNode e : answer.path("errors")) {
            String m = e.path("message").asText((e.path("field").asText("") + " " + e.path("code").asText("")).strip());
            if (!m.isBlank()) {
                why.append("; ").append(m);
            }
        }
        String text = why.toString();
        String hint = switch (status) {
            case 401 -> " (" + source + " was refused: it may have expired or been revoked. The user (not the agent) puts a new token in"
                    + " ~/.jharness/secrets (mode 0600) or the environment, then restarts JHarness, which reads secrets only at start)";
            case 403 -> " (" + source + " can't open pull requests on " + r.owner() + "/" + r.repo() + ": a fine-grained token needs"
                    + " Pull requests: read and write and Contents: read on " + r.owner() + "/" + r.repo() + ", a classic token the repo scope."
                    + " The user (not the agent) changes the token's access on GitHub, or maps another token to github.com/" + r.owner() + "/"
                    + r.repo() + " in git.credentials in ~/.jharness/settings.json and restarts JHarness)";
            case 404 -> " (no repository " + r.owner() + "/" + r.repo() + " the token can see)";
            case 422 -> text.contains("already exists") ? " (a pull request from " + r.head() + " to " + r.base() + " is already open)"
                    : text.contains("No commits between") ? " (" + r.head() + " has no commits that " + r.base() + " lacks)"
                    : text.contains("head") || text.contains("Head") ? " (push " + r.head() + " first: api.git({op: \"push\", ref: \"" + r.head()
                            + "\", setUpstream: true}))"
                    : "";
            default -> "";
        };
        return "GitHub refused the pull request (HTTP " + status + "): " + text + hint;
    }

    private static JsonNode parse(String body) {
        try {
            return body == null || body.isBlank() ? Json.object() : Json.parse(body);
        } catch (RuntimeException e) {
            return Json.object();
        }
    }

    private static String cut(String s) {
        String one = s == null ? "" : s.strip().replaceAll("\\s+", " ");
        return one.length() <= ERROR_CHARS ? one : one.substring(0, ERROR_CHARS) + "…";
    }

    static String redact(String text, String token) {
        return token == null || token.isEmpty() ? text : text.replace(token, "***");
    }
}
