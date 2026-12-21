package dev.jharness.net.http;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpServer;
import dev.jharness.events.Json;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Spec 114: the pull request request, GitHub's answers in words, and the token kept out of results and errors. */
class GitHubPullsTest {

    private HttpServer server;
    private final List<Map<String, String>> seen = new ArrayList<>();
    private final AtomicReference<String> body = new AtomicReference<>();
    private volatile int status = 201;
    /** Spec 168: a whole pull request, as the contract requires of a 201 (contracts/forges/github). */
    private volatile String answer = ForgeContractTest.pullRequest(7, "https://github.com/o/r/pull/7", false);

    /**
     * Loads {@link HttpClients} first, as a session does when it starts its proxy. Otherwise this class's first request,
     * built before {@code HttpClients::create} runs, makes the JDK read {@code jdk.http.auth.tunneling.disabledSchemes}
     * before {@link HttpClients} clears it, and every later CONNECT in this JVM goes without credentials (spec 155).
     */
    @BeforeAll
    static void clientsFirst() {
        assertNotNull(HttpClients.create());
    }

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress(java.net.InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/", ex -> {
            seen.add(Map.of(
                    "method",
                    ex.getRequestMethod(),
                    "path",
                    ex.getRequestURI().getPath(),
                    "auth",
                    String.valueOf(ex.getRequestHeaders().getFirst("Authorization")),
                    "accept",
                    String.valueOf(ex.getRequestHeaders().getFirst("Accept")),
                    "version",
                    String.valueOf(ex.getRequestHeaders().getFirst("X-GitHub-Api-Version"))));
            body.set(new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            byte[] out = ForgeContractTest.fakeAnswer(status, answer).getBytes(StandardCharsets.UTF_8);
            ex.sendResponseHeaders(status, out.length);
            ex.getResponseBody().write(out);
            ex.close();
        });
        server.start();
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    private GitHubPulls pulls() {
        return new GitHubPulls(
                HttpClients::create,
                URI.create("http://127.0.0.1:" + server.getAddress().getPort()));
    }

    private static final GitHubPulls.Request PR =
            new GitHubPulls.Request("o", "r", "Move the docs", "Why", "main", "docs-move", false);

    @Test
    void opensThePullRequest() {
        ObjectNode r = pulls().create(PR, "tok-123", Duration.ofSeconds(10));
        assertEquals(7, r.get("number").asInt());
        assertEquals("https://github.com/o/r/pull/7", r.get("url").asText());
        assertEquals("o/r", r.get("repository").asText());
        assertFalse(Json.write(r).contains("tok-123"));
        Map<String, String> req = seen.get(0);
        assertEquals("POST", req.get("method"));
        assertEquals("/repos/o/r/pulls", req.get("path"));
        assertEquals("Bearer tok-123", req.get("auth"));
        assertEquals("application/vnd.github+json", req.get("accept"));
        assertEquals(GitHubPulls.API_VERSION, req.get("version"));
        JsonNode sent = Json.parse(body.get());
        assertEquals("Move the docs", sent.get("title").asText());
        assertEquals("Why", sent.get("body").asText());
        assertEquals("main", sent.get("base").asText());
        assertEquals("docs-move", sent.get("head").asText());
        assertFalse(sent.get("draft").asBoolean());
    }

    /** Spec 135 AC-01, AC-02: the result also carries git's exitCode and output, and keeps every field it had. */
    @Test
    void theResultHasGitsShape() {
        ObjectNode r = pulls().create(PR, "tok-123", Duration.ofSeconds(10));
        assertEquals(0, r.get("exitCode").asInt());
        assertEquals(
                "opened pull request #7: https://github.com/o/r/pull/7 (docs-move → main)\n",
                r.get("output").asText());
        assertFalse(r.get("truncated").asBoolean());
        assertFalse(r.get("timedOut").asBoolean());
        assertTrue(r.get("durationMs").canConvertToLong() && r.get("durationMs").asLong() >= 0);
        assertEquals("o/r", r.get("repository").asText());
        assertEquals("main", r.get("base").asText());
        assertEquals("docs-move", r.get("head").asText());
        assertFalse(r.get("draft").asBoolean());
        assertEquals(
                List.of(
                        "number",
                        "url",
                        "repository",
                        "base",
                        "head",
                        "draft",
                        "exitCode",
                        "output",
                        "truncated",
                        "timedOut",
                        "durationMs"),
                iterable(r.fieldNames()));
    }

    /** Spec 135 AC-02: a draft says so at the end of the line. */
    @Test
    void aDraftSaysSo() {
        answer = ForgeContractTest.pullRequest(8, "https://github.com/o/r/pull/8", true);
        ObjectNode r = pulls().create(
                        new GitHubPulls.Request("o", "r", "Move the docs", null, "main", "docs-move", true),
                        "tok-123",
                        Duration.ofSeconds(10));
        assertTrue(r.get("draft").asBoolean());
        assertEquals(0, r.get("exitCode").asInt());
        assertEquals(
                "opened pull request #8: https://github.com/o/r/pull/8 (docs-move → main) (draft)\n",
                r.get("output").asText());
        assertTrue(Json.parse(body.get()).get("draft").asBoolean());
    }

    /** GitHub's 422 with one error, as components.schemas.validation-error has it (spec 168). */
    private static String invalid(String error) {
        return "{\"message\": \"Validation Failed\", \"errors\": [" + error
                + "], \"documentation_url\": \"https://docs.github.com/rest/pulls/pulls#create-a-pull-request\", \"status\": \"422\"}";
    }

    private static List<String> iterable(java.util.Iterator<String> it) {
        List<String> l = new ArrayList<>();
        it.forEachRemaining(l::add);
        return l;
    }

    @Test
    void refusalsSayWhy() {
        status = 422;
        answer = invalid(
                "{\"resource\": \"PullRequest\", \"code\": \"custom\", \"message\": \"A pull request already exists for o:docs-move.\"}");
        HttpException e =
                assertThrows(HttpException.class, () -> pulls().create(PR, "tok-123", Duration.ofSeconds(10)));
        assertTrue(e.getMessage().contains("HTTP 422") && e.getMessage().contains("already open"), e.getMessage());
        answer = invalid(
                "{\"resource\": \"PullRequest\", \"code\": \"custom\", \"message\": \"No commits between main and docs-move\"}");
        e = assertThrows(HttpException.class, () -> pulls().create(PR, "tok-123", Duration.ofSeconds(10)));
        assertTrue(e.getMessage().contains("has no commits that main lacks"), e.getMessage());
        answer = invalid("{\"resource\": \"PullRequest\", \"field\": \"head\", \"code\": \"invalid\"}");
        e = assertThrows(HttpException.class, () -> pulls().create(PR, "tok-123", Duration.ofSeconds(10)));
        assertTrue(e.getMessage().contains("push docs-move first"), e.getMessage());
        status = 401;
        answer = "{\"message\": \"Bad credentials tok-123\"}";
        e = assertThrows(HttpException.class, () -> pulls().create(PR, "tok-123", Duration.ofSeconds(10)));
        assertTrue(e.getMessage().contains("refused") && !e.getMessage().contains("tok-123"), e.getMessage());
        status = 404;
        answer = "not json";
        e = assertThrows(HttpException.class, () -> pulls().create(PR, "tok-123", Duration.ofSeconds(10)));
        assertTrue(e.getMessage().contains("no repository o/r"), e.getMessage());
    }

    /** Spec 124 AC-03: a tunnel the proxy refused names the host and how to allow it, not a GitHub outage. */
    @Test
    void aRefusedTunnelSaysHowToAllowApiGithubCom() throws Exception {
        try (java.net.ServerSocket proxy =
                new java.net.ServerSocket(0, 50, java.net.InetAddress.getLoopbackAddress())) {
            Thread.ofVirtual().start(() -> {
                while (!proxy.isClosed()) {
                    try (java.net.Socket s = proxy.accept()) {
                        s.getInputStream().read(new byte[4096]);
                        s.getOutputStream()
                                .write("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n"
                                        .getBytes(StandardCharsets.US_ASCII));
                        s.getOutputStream().flush();
                    } catch (IOException e) {
                        return;
                    }
                }
            });
            var client = java.net.http.HttpClient.newBuilder()
                    .proxy(java.net.ProxySelector.of((InetSocketAddress) proxy.getLocalSocketAddress()))
                    .build();
            HttpException e = assertThrows(
                    HttpException.class,
                    () -> new GitHubPulls(() -> client, GitHubPulls.API).create(PR, "tok-123", Duration.ofSeconds(10)));
            assertEquals(
                    "the proxy refused api.github.com: the network rules don't allow it, or it was denied when asked; allow it with "
                            + "/network allow api.github.com (an allow line in ~/.jharness/network.rules), then try again",
                    e.getMessage());
        }
    }

    /** Spec 134, AC-05: GitHub's 401 and 403 name the secret and key, the permissions and the restart; never the token. */
    @Test
    void refusedTokensSayHowToFixThem() {
        String source = "the token in ACME_TOKEN (git.credentials key \"github.com/o\")";
        status = 401;
        answer = "{\"message\": \"Bad credentials\"}";
        HttpException e =
                assertThrows(HttpException.class, () -> pulls().create(PR, "tok-123", source, Duration.ofSeconds(10)));
        assertEquals(401, e.status());
        assertTrue(
                e.getMessage().contains(source + " was refused")
                        && e.getMessage().contains("~/.jharness/secrets (mode 0600)")
                        && e.getMessage().contains("restarts JHarness"),
                e.getMessage());
        status = 403;
        answer =
                "{\"message\": \"Resource not accessible by personal access token tok-123\", \"documentation_url\": \"https://docs.github.com/rest\", \"status\": \"403\"}";
        e = assertThrows(HttpException.class, () -> pulls().create(PR, "tok-123", source, Duration.ofSeconds(10)));
        assertEquals(403, e.status());
        assertTrue(
                e.getMessage().contains("Pull requests: read and write")
                        && e.getMessage().contains("github.com/o/r")
                        && e.getMessage().contains(source),
                e.getMessage());
        assertFalse(e.getMessage().contains("tok-123"), e.getMessage());
    }

    /** Spec 134, AC-04: a redirect from the API isn't followed, so the token never reaches the place it points to. */
    @Test
    void aRedirectIsNotFollowed() throws IOException {
        HttpServer other = HttpServer.create(new InetSocketAddress(java.net.InetAddress.getLoopbackAddress(), 0), 0);
        List<String> hits = new java.util.concurrent.CopyOnWriteArrayList<>();
        other.createContext("/", ex -> {
            hits.add(String.valueOf(ex.getRequestHeaders().getFirst("Authorization")));
            ex.sendResponseHeaders(201, -1);
            ex.close();
        });
        other.start();
        try {
            server.removeContext("/");
            server.createContext("/", ex -> {
                ex.getResponseHeaders()
                        .add(
                                "Location",
                                "http://127.0.0.1:" + other.getAddress().getPort() + "/repos/o/r/pulls");
                ex.sendResponseHeaders(307, -1);
                ex.close();
            });
            HttpException e =
                    assertThrows(HttpException.class, () -> pulls().create(PR, "tok-123", Duration.ofSeconds(10)));
            assertTrue(e.getMessage().contains("HTTP 307"), e.getMessage());
            assertTrue(hits.isEmpty(), "followed to " + hits);
        } finally {
            other.stop(0);
        }
    }

    @Test
    void noTokenNoRequest() {
        assertThrows(HttpException.class, () -> pulls().create(PR, null, Duration.ofSeconds(10)));
        assertThrows(HttpException.class, () -> pulls().create(PR, " ", Duration.ofSeconds(10)));
        assertTrue(seen.isEmpty());
    }

    @Test
    void onlyApiGithubCom() {
        assertEquals(URI.create("https://api.github.com"), GitHubPulls.API);
        assertEquals(
                "https://api.github.com/repos/o/r/pulls",
                GitHubPulls.API.resolve("/repos/o/r/pulls").toString());
    }
}
