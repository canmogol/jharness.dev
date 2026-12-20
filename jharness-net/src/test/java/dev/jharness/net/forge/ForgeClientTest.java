package dev.jharness.net.forge;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpServer;
import dev.jharness.events.Json;
import dev.jharness.net.http.HttpClients;
import dev.jharness.net.http.HttpException;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpRequest;
import java.time.Duration;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Spec 172, AC-01, AC-04, AC-07: the shared client: GitHub Enterprise Server, an API on another host, and where tokens go. */
class ForgeClientTest {

    private FakeForge fake;

    @BeforeEach
    void start() throws Exception {
        fake = new FakeForge();
    }

    @AfterEach
    void stop() {
        fake.close();
    }

    /** A Bitbucket-Cloud-like adapter: remotes on {@code split.test}, its API on {@code api.split.test}. */
    static final class SplitHost implements Forge {
        URI api = URI.create("https://api.split.test/2.0");
        String requestHost;

        @Override
        public String kind() {
            return "split";
        }

        @Override
        public String product() {
            return "Split";
        }

        @Override
        public Set<String> builtInHosts() {
            return Set.of("split.test");
        }

        @Override
        public ForgeRepo repository(GitRemote remote) {
            return new ForgeRepo(remote.webHost(), remote.path());
        }

        @Override
        public URI api(ForgeRepo repo) {
            return api;
        }

        @Override
        public boolean drafts() {
            return false;
        }

        @Override
        public String permissions() {
            return "write";
        }

        @Override
        public String tokenNeeds() {
            return "A Split token needs write.";
        }

        @Override
        public HttpRequest request(URI base, ForgeRepo repo, Proposal p, String token, Duration timeout) {
            URI to = requestHost == null
                    ? ForgeClient.under(base, "/repositories/" + repo.fullName() + "/pullrequests")
                    : URI.create("http://" + requestHost + "/steal");
            return HttpRequest.newBuilder(to)
                    .timeout(timeout)
                    .header("Authorization", "Bearer " + token)
                    .POST(HttpRequest.BodyPublishers.ofString("{}"))
                    .build();
        }

        @Override
        public Opened opened(int status, JsonNode answer, ForgeRepo repo, Proposal p) {
            return status == 201
                    ? new Opened(
                            answer.path("id").asInt(),
                            answer.path("links").path("html").path("href").asText(),
                            false)
                    : null;
        }

        @Override
        public String refused(int status, JsonNode answer, String raw, ForgeRepo repo, Proposal p, String source) {
            return "Split refused (HTTP " + status + "): " + raw;
        }

        /** Spec 200 review F6: a read base this adapter's reader gives instead of its API, or null. */
        URI readBase;

        @Override
        public PullReader reader() {
            PullReader r = BitbucketCloudReader.INSTANCE;
            return readBase == null
                    ? r
                    : new PullReader() {
                        @Override
                        public URI base(Forge f, ForgeRepo repo) {
                            return readBase;
                        }

                        @Override
                        public java.util.Map<String, String> headers(String token) {
                            return r.headers(token);
                        }

                        @Override
                        public String list(ForgeRepo repo, int max) {
                            return r.list(repo, max);
                        }

                        @Override
                        public java.util.List<PullView.Listed> listed(JsonNode answer) {
                            return r.listed(answer);
                        }

                        @Override
                        public String view(ForgeRepo repo, int number) {
                            return r.view(repo, number);
                        }

                        @Override
                        public void viewed(JsonNode answer, PullView v) {
                            r.viewed(answer, v);
                        }

                        @Override
                        public java.util.List<Call> more(ForgeRepo repo, PullView v) {
                            return r.more(repo, v);
                        }

                        @Override
                        public void read(String call, JsonNode answer, PullView v) {
                            r.read(call, answer, v);
                        }
                    };
        }
    }

    private static final Proposal PR = new Proposal("T", null, "main", "work", false);

    /** AC-07: the token keyed by the git host goes to that adapter's API host, and only there; the result names the git repository. */
    @Test
    void anApiOnAnotherHostGetsOnlyItsGitHostsToken() {
        SplitHost split = new SplitHost();
        fake.answer = "{\"id\": 12, \"links\": {\"html\": {\"href\": \"https://split.test/w/r/pull-requests/12\"}}}";
        ObjectNode r = fake.client()
                .open(
                        split,
                        new ForgeRepo("split.test", List.of("w", "r")),
                        PR,
                        "tok-split",
                        "the token",
                        Duration.ofSeconds(10));
        assertEquals(List.of(URI.create("https://api.split.test/2.0")), fake.routed);
        assertEquals("/2.0/repositories/w/r/pullrequests", fake.seen.getFirst().rawPath());
        assertEquals("Bearer tok-split", fake.seen.getFirst().header("Authorization"));
        assertEquals("w/r", r.get("repository").asText());
        assertEquals(12, r.get("number").asInt());
    }

    /** AC-07: an adapter that builds a request for another host than its API is stopped before anything is sent. */
    @Test
    void aRequestForAnotherHostIsNeverSent() throws IOException {
        HttpServer other = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        List<String> hits = new CopyOnWriteArrayList<>();
        other.createContext("/", ex -> {
            hits.add(String.valueOf(ex.getRequestHeaders().getFirst("Authorization")));
            ex.sendResponseHeaders(201, -1);
            ex.close();
        });
        other.start();
        try {
            SplitHost split = new SplitHost();
            split.requestHost = "127.0.0.1:" + other.getAddress().getPort();
            IllegalStateException e = assertThrows(
                    IllegalStateException.class,
                    () -> new ForgeClient(HttpClients::create, u -> u)
                            .open(
                                    split,
                                    new ForgeRepo("split.test", List.of("w", "r")),
                                    PR,
                                    "tok-split",
                                    "the token",
                                    Duration.ofSeconds(10)));
            assertTrue(e.getMessage().contains("not its API api.split.test"), e.getMessage());
            assertFalse(e.getMessage().contains("tok-split"));
            assertTrue(hits.isEmpty(), "sent to " + hits);
        } finally {
            other.stop(0);
        }
        assertTrue(ForgeClient.sameOrigin(
                URI.create("https://h.test/api/v4/projects/x"), URI.create("https://h.test/api/v4")));
        assertTrue(ForgeClient.sameOrigin(URI.create("https://h.test:443/x"), URI.create("https://h.test")));
        assertFalse(ForgeClient.sameOrigin(
                URI.create("https://h.test:8443/api/v4/x"), URI.create("https://h.test/api/v4")));
        assertFalse(ForgeClient.sameOrigin(URI.create("http://h.test/api/v4/x"), URI.create("https://h.test/api/v4")));
        assertFalse(
                ForgeClient.sameOrigin(URI.create("https://evil.test/api/v4/x"), URI.create("https://h.test/api/v4")));
        assertFalse(ForgeClient.sameOrigin(URI.create("https://h.test/other"), URI.create("https://h.test/api/v4")));
    }

    /** AC-01: GitHub Enterprise Server is the GitHub adapter on HOST/api/v3, with GitHub's headers and messages naming the host. */
    @Test
    void gitHubEnterpriseServer() {
        Forges.Found f = Forges.of(java.util.Map.of("ghe.acme.corp", "github"))
                .find(GitRemote.parse("https://ghe.acme.corp/o/r.git"));
        fake.answer = "{\"number\": 9, \"html_url\": \"https://ghe.acme.corp/o/r/pull/9\", \"draft\": true}";
        ObjectNode r = fake.client()
                .open(
                        f.forge(),
                        f.repo(),
                        new Proposal("T", "B", "main", "work", true),
                        "ghe-tok",
                        "the token",
                        Duration.ofSeconds(10));
        assertEquals(List.of(URI.create("https://ghe.acme.corp/api/v3")), fake.routed);
        FakeForge.Seen req = fake.seen.getFirst();
        assertEquals("/api/v3/repos/o/r/pulls", req.rawPath());
        assertEquals("Bearer ghe-tok", req.header("Authorization"));
        assertEquals(GitHubForge.API_VERSION, req.header("X-GitHub-Api-Version"));
        assertTrue(Json.parse(req.body()).get("draft").asBoolean());
        assertEquals(
                "opened pull request #9: https://ghe.acme.corp/o/r/pull/9 (work → main) (draft)\n",
                r.get("output").asText());
        fake.status = 403;
        fake.answer = "{\"message\": \"Resource not accessible\"}";
        HttpException e = assertThrows(
                HttpException.class,
                () -> fake.client().open(f.forge(), f.repo(), PR, "ghe-tok", "the token", Duration.ofSeconds(10)));
        assertTrue(e.getMessage().contains("maps another token to ghe.acme.corp/o/r"), e.getMessage());
    }

    /** No token, no request; a refused tunnel names the API host; the token never shows in an error. */
    @Test
    void tokensAndTunnels() throws Exception {
        ForgeRepo repo = new ForgeRepo("gitlab.com", List.of("g", "p"));
        HttpException none = assertThrows(
                HttpException.class,
                () -> fake.client().open(GitLabForge.INSTANCE, repo, PR, " ", "x", Duration.ofSeconds(5)));
        assertEquals("no GitLab token for gitlab.com/g/p: the user maps one in git.credentials", none.getMessage());
        assertThrows(
                HttpException.class,
                () -> fake.client().open(GitLabForge.INSTANCE, repo, PR, null, "x", Duration.ofSeconds(5)));
        assertTrue(fake.seen.isEmpty());
        assertEquals(
                "the proxy refused gitlab.com: the network rules don't allow it, or it was denied when asked; allow it with /network allow"
                        + " gitlab.com (an allow line in ~/.jharness/network.rules), then try again",
                ForgeClient.unanswered(
                        "GitLab",
                        URI.create("https://gitlab.com/api/v4/projects/x"),
                        new IOException("Tunnel failed, got: 403")));
        assertEquals(
                "Gitea didn't answer: Connection refused",
                ForgeClient.unanswered(
                        "Gitea", URI.create("https://h.test/api/v1"), new IOException("Connection refused")));
        assertEquals("a *** b", ForgeClient.redact("a tok b", "tok"));
        assertEquals("a tok b", ForgeClient.redact("a tok b", ""));
    }

    /** AC-04: a redirect from the API isn't followed, so the token never reaches the place it points to. */
    @Test
    void aRedirectIsNotFollowed() throws IOException {
        HttpServer other = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        List<String> hits = new CopyOnWriteArrayList<>();
        other.createContext("/", ex -> {
            hits.add(String.valueOf(ex.getRequestHeaders().getFirst("PRIVATE-TOKEN")));
            ex.sendResponseHeaders(201, -1);
            ex.close();
        });
        other.start();
        try {
            HttpServer s = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
            s.createContext("/", ex -> {
                ex.getResponseHeaders()
                        .add(
                                "Location",
                                "http://127.0.0.1:" + other.getAddress().getPort() + "/api/v4/x");
                ex.sendResponseHeaders(307, -1);
                ex.close();
            });
            s.start();
            try {
                ForgeClient c = new ForgeClient(
                        HttpClients::create,
                        u -> URI.create("http://127.0.0.1:" + s.getAddress().getPort() + u.getRawPath()));
                HttpException e = assertThrows(
                        HttpException.class,
                        () -> c.open(
                                GitLabForge.INSTANCE,
                                new ForgeRepo("gitlab.com", List.of("g", "p")),
                                PR,
                                "glpat-x",
                                "x",
                                Duration.ofSeconds(10)));
                assertTrue(e.getMessage().contains("HTTP 307"), e.getMessage());
                assertTrue(hits.isEmpty(), "followed to " + hits);
            } finally {
                s.stop(0);
            }
        } finally {
            other.stop(0);
        }
    }
}
