package dev.jharness.net.http;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpServer;
import dev.jharness.events.Json;
import dev.jharness.net.forge.BitbucketCloudForge;
import dev.jharness.net.forge.BitbucketDataCenterForge;
import dev.jharness.net.forge.Forge;
import dev.jharness.net.forge.ForgeClient;
import dev.jharness.net.forge.ForgeRepo;
import dev.jharness.net.forge.GitHubForge;
import dev.jharness.net.forge.GitLabForge;
import dev.jharness.net.forge.GiteaForge;
import dev.jharness.net.forge.Proposal;
import dev.jharness.net.forge.PullReader;
import dev.jharness.net.forge.PullView;
import dev.jharness.testing.Contracts;
import dev.jharness.testing.JsonSchema;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Consumer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Spec 168: each forge's calls against its contract in {@code contracts/forges/FORGE/contract.json}: the request the
 * adapter sends fits the operation's request schema and headers, it reads each of the docs' answers as the fixture says,
 * and the fake the other tests use ({@link #fakeAnswer}) answers only in shapes the contract allows. A new forge adds its
 * folder and an entry in {@link #RUNNERS}; a folder without a runner fails. Spec 173: Bitbucket Cloud and Data Center,
 * whose fakes are checked by {@code dev.jharness.net.forge.ForgeContracts}; an operation's {@code params} fill its path.
 * Spec 200: GET operations (no body; a {@code query}; the token in {@code bearer} or another {@code auth} header), a
 * view's follow-up calls run on their own ({@code call}), and expectations by JSON pointer ({@code /checks/state}). The
 * fake answers only the operation's own path; a view ({@code more}) makes other calls, which get 404s.
 */
class ForgeContractTest {

    /** What one call of an operation sent. */
    record Sent(String method, String path, String query, Map<String, String> headers, String body) {}

    /** Runs one operation of a forge's adapter against {@code base}, returning its result or throwing its error. */
    interface Runner {
        ObjectNode run(URI base);
    }

    static final GitHubPulls.Request PR = new GitHubPulls.Request(
            "octocat",
            "Hello-World",
            "Amazing new feature",
            "Please pull these awesome changes in!",
            "master",
            "new-topic",
            false);

    /** Spec 173: the pull request the Bitbucket runners open, from new-topic into main. */
    static final Proposal OPEN =
            new Proposal("Amazing new feature", "Please pull these awesome changes in!", "main", "new-topic", false);

    static final ForgeRepo GITHUB = new ForgeRepo("github.com", List.of("octocat", "Hello-World"));
    static final ForgeRepo GITLAB = new ForgeRepo("gitlab.example.com", List.of("my-group", "my-project"));
    static final ForgeRepo GITEA = new ForgeRepo("gitea.example.com", List.of("octo", "demo"));
    static final ForgeRepo CLOUD = new ForgeRepo("bitbucket.org", List.of("octo-workspace", "hello-world"));
    static final ForgeRepo DC = new ForgeRepo("bitbucket.example.com", List.of("PRJ", "my-repo"));

    /** forge/operation → how to run it. */
    static final Map<String, Runner> RUNNERS = Map.ofEntries(
            Map.entry(
                    "github/pulls.create",
                    base -> new GitHubPulls(HttpClients::create, base).create(PR, "tok-123", Duration.ofSeconds(10))),
            Map.entry("bitbucket/pullrequests.create", base -> open(base, BitbucketCloudForge.INSTANCE, CLOUD)),
            Map.entry(
                    "bitbucket-datacenter/pull-requests.create",
                    base -> open(base, BitbucketDataCenterForge.INSTANCE, DC)),
            // Spec 200: reading pull requests.
            Map.entry("github/pulls.list", base -> list(base, GitHubForge.INSTANCE, GITHUB)),
            Map.entry("github/pulls.get", base -> view(base, GitHubForge.INSTANCE, GITHUB, 1347)),
            Map.entry(
                    "github/checks.listForRef",
                    base -> follow(base, GitHubForge.INSTANCE, GITHUB, "github/pulls-create-201.json", "checks")),
            Map.entry(
                    "github/repos.getCombinedStatusForRef",
                    base -> follow(base, GitHubForge.INSTANCE, GITHUB, "github/pulls-create-201.json", "statuses")),
            Map.entry(
                    "github/pulls.listReviews",
                    base -> follow(base, GitHubForge.INSTANCE, GITHUB, "github/pulls-create-201.json", "reviews")),
            Map.entry("gitlab/merge_requests.list", base -> list(base, GitLabForge.INSTANCE, GITLAB)),
            Map.entry("gitlab/merge_requests.get", base -> view(base, GitLabForge.INSTANCE, GITLAB, 1)),
            Map.entry(
                    "gitlab/pipelines.jobs",
                    base -> follow(base, GitLabForge.INSTANCE, GITLAB, "gitlab/merge-request-200.json", "jobs")),
            Map.entry(
                    "gitlab/merge_requests.reviewers",
                    base -> follow(base, GitLabForge.INSTANCE, GITLAB, "gitlab/merge-request-200.json", "reviewers")),
            Map.entry("gitea/repoListPullRequests", base -> list(base, GiteaForge.GITEA, GITEA)),
            Map.entry("gitea/repoGetPullRequest", base -> view(base, GiteaForge.GITEA, GITEA, 3)),
            Map.entry(
                    "gitea/repoGetCombinedStatusByRef",
                    base -> follow(base, GiteaForge.GITEA, GITEA, "gitea/pull-200.json", "statuses")),
            Map.entry(
                    "gitea/repoListPullReviews",
                    base -> follow(base, GiteaForge.GITEA, GITEA, "gitea/pull-200.json", "reviews")),
            Map.entry("bitbucket/pullrequests.list", base -> list(base, BitbucketCloudForge.INSTANCE, CLOUD)),
            Map.entry("bitbucket/pullrequests.get", base -> view(base, BitbucketCloudForge.INSTANCE, CLOUD, 42)),
            Map.entry(
                    "bitbucket/pullrequests.statuses",
                    base -> follow(
                            base,
                            BitbucketCloudForge.INSTANCE,
                            CLOUD,
                            "bitbucket/pullrequests-get-200.json",
                            "statuses")),
            Map.entry(
                    "bitbucket-datacenter/pull-requests.list",
                    base -> list(base, BitbucketDataCenterForge.INSTANCE, DC)),
            Map.entry(
                    "bitbucket-datacenter/pull-requests.get",
                    base -> view(base, BitbucketDataCenterForge.INSTANCE, DC, 101)),
            Map.entry(
                    "bitbucket-datacenter/pull-requests.merge",
                    base -> follow(
                            base,
                            BitbucketDataCenterForge.INSTANCE,
                            DC,
                            "bitbucket-datacenter/pull-requests-get-200.json",
                            "merge")),
            Map.entry(
                    "bitbucket-datacenter/build-status.commits",
                    base -> follow(
                            base,
                            BitbucketDataCenterForge.INSTANCE,
                            DC,
                            "bitbucket-datacenter/pull-requests-get-200.json",
                            "builds")));

    static final String SOURCE = "the token in FORGE_TOKEN (git.credentials key \"forge\")";

    /** Spec 200: a client whose read base (and API) is {@code base}, so the path sent is the contract's. */
    static ForgeClient client(URI base) {
        return new ForgeClient(HttpClients::create, api -> base);
    }

    static ObjectNode list(URI base, Forge f, ForgeRepo repo) {
        return client(base).list(f, repo, 20, "tok-123", SOURCE, Duration.ofSeconds(10));
    }

    static ObjectNode view(URI base, Forge f, ForgeRepo repo, int number) {
        return client(base).view(f, repo, number, "tok-123", SOURCE, Duration.ofSeconds(10));
    }

    /**
     * Spec 200: one follow-up call of a view on its own: the view of {@code seed} (a fixture of the forge's pull request)
     * names the call; a refused call throws with its note, as a view would show it.
     */
    static ObjectNode follow(URI base, Forge f, ForgeRepo repo, String seed, String call) {
        PullView v = new PullView();
        f.reader().viewed(Contracts.json(Contracts.path("forges", seed.split("/")[0], seed.split("/")[1])), v);
        PullReader.Call c = f.reader().more(repo, v).stream()
                .filter(x -> x.name().equals(call))
                .findFirst()
                .orElseThrow(() -> new AssertionError(f.kind() + " makes no " + call + " call for " + seed));
        client(base).step(f, repo, c, v, "tok-123", Duration.ofSeconds(10));
        ObjectNode r = v.json();
        if (!r.path("notes").isEmpty()) {
            throw new HttpException(r.path("notes").toString());
        }
        return r;
    }

    /** Spec 173: opens {@link #OPEN} with an adapter whose API base is routed to {@code base}, so the path sent is the contract's. */
    static ObjectNode open(URI base, Forge f, ForgeRepo repo) {
        return new ForgeClient(HttpClients::create, api -> base)
                .open(
                        f,
                        repo,
                        OPEN,
                        "tok-123",
                        "the token in BB_TOKEN (git.credentials key \"" + repo.host() + "\")",
                        Duration.ofSeconds(10));
    }

    private HttpServer server;
    private final List<Sent> sent = new CopyOnWriteArrayList<>();
    private volatile int status;
    private volatile String answer;
    /** Spec 200: the operation's own path; other paths get a 404. Null answers every path. */
    private volatile String only;

    @BeforeAll
    static void clientsFirst() {
        assertNotNull(HttpClients.create()); // see GitHubPullsTest
    }

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress(java.net.InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/", ex -> {
            Map<String, String> h = new java.util.TreeMap<>();
            ex.getRequestHeaders().forEach((k, v) -> h.put(k.toLowerCase(java.util.Locale.ROOT), v.getFirst()));
            sent.add(new Sent(
                    ex.getRequestMethod(),
                    ex.getRequestURI().getRawPath(),
                    ex.getRequestURI().getRawQuery(),
                    h,
                    new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8)));
            boolean mine = only == null || only.equals(ex.getRequestURI().getRawPath());
            byte[] out = (mine ? answer : "{\"message\": \"Not Found\"}").getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json; charset=utf-8");
            ex.sendResponseHeaders(mine ? status : 404, out.length);
            ex.getResponseBody().write(out);
            ex.close();
        });
        server.start();
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    private URI base() {
        return URI.create("http://127.0.0.1:" + server.getAddress().getPort());
    }

    static List<Path> forges() throws IOException {
        try (var s = Files.list(Contracts.path("forges"))) {
            return s.filter(p -> Files.isRegularFile(p.resolve("contract.json")))
                    .sorted()
                    .toList();
        }
    }

    /** Every operation of every forge's contract, with its contract and name. */
    static void eachOperation(Consumer<Map.Entry<String, JsonNode[]>> check) throws IOException {
        for (Path f : forges()) {
            JsonNode c = Contracts.json(f.resolve("contract.json"));
            c.path("operations")
                    .properties()
                    .forEach(op -> check.accept(
                            Map.entry(f.getFileName() + "/" + op.getKey(), new JsonNode[] {c, op.getValue()})));
        }
    }

    @Test
    void everyForgeOperationHasARunner() throws IOException {
        List<String> ops = new java.util.ArrayList<>();
        eachOperation(e -> ops.add(e.getKey()));
        assertTrue(
                ops.containsAll(List.of(
                        "github/pulls.create",
                        "bitbucket/pullrequests.create",
                        "bitbucket-datacenter/pull-requests.create",
                        "github/pulls.list",
                        "gitlab/merge_requests.get",
                        "gitea/repoListPullReviews",
                        "bitbucket-datacenter/build-status.commits")),
                ops.toString());
        assertEquals(
                new java.util.TreeSet<>(RUNNERS.keySet()),
                new java.util.TreeSet<>(ops),
                "contracts/forges operations and RUNNERS");
    }

    @Test
    void theRequestFitsTheContract() throws IOException {
        eachOperation(e -> {
            JsonNode op = e.getValue()[1];
            JsonSchema schema = JsonSchema.of(e.getValue()[0]);
            JsonNode ok = op.path("fixtures").get(0);
            status = ok.get("status").asInt();
            answer = body(e.getValue()[0], ok);
            sent.clear();
            only = path(op);
            RUNNERS.get(e.getKey()).run(base());
            if (op.path("more").asBoolean(false)) {
                assertFalse(sent.isEmpty(), e.getKey()); // a view: the pull request first, then its follow-up calls
            } else {
                assertEquals(1, sent.size(), e.getKey());
            }
            Sent s = sent.getFirst();
            assertEquals(op.get("method").asText(), s.method(), e.getKey());
            assertEquals(path(op), s.path(), e.getKey());
            Map<String, String> query = new java.util.TreeMap<>();
            if (s.query() != null) {
                for (String kv : s.query().split("&")) {
                    query.put(kv.substring(0, kv.indexOf('=')), kv.substring(kv.indexOf('=') + 1));
                }
            }
            Map<String, String> want = new java.util.TreeMap<>();
            op.path("query")
                    .properties()
                    .forEach(q -> want.put(q.getKey(), q.getValue().asText()));
            assertEquals(want, query, e.getKey() + " query");
            op.path("headers")
                    .path("equal")
                    .properties()
                    .forEach(h -> assertEquals(
                            h.getValue().asText(),
                            String.valueOf(s.headers().get(h.getKey())).replaceAll(";.*", ""),
                            e.getKey() + " header " + h.getKey()));
            JsonNode auth = op.path("headers").path("auth");
            if (auth.isObject()) {
                assertEquals(
                        auth.get("value").asText(),
                        s.headers().get(auth.get("header").asText()),
                        e.getKey());
            } else {
                assertEquals(
                        "Bearer tok-123",
                        s.headers().get(op.path("headers").path("bearer").asText()),
                        e.getKey());
            }
            if (op.has("request")) {
                schema.require(op.get("request").asText(), Json.parse(s.body()), e.getKey() + " request");
            } else {
                assertEquals("", s.body(), e.getKey() + ": a GET has no body");
            }
            // Spec 200: every request of the call carries the token in the same header only, and stays on the fake's
            // host.
            for (Sent x : sent) {
                assertFalse(
                        x.path().contains("tok-123")
                                || String.valueOf(x.query()).contains("tok-123"),
                        e.getKey());
            }
        });
    }

    @Test
    void theAdapterReadsTheDocsAnswers() throws IOException {
        eachOperation(e -> {
            JsonSchema schema = JsonSchema.of(e.getValue()[0]);
            for (JsonNode fx : e.getValue()[1].path("fixtures")) {
                status = fx.get("status").asInt();
                answer = body(e.getValue()[0], fx);
                String what =
                        e.getKey() + " " + status + " (" + fx.path("source").asText() + ")";
                schema.require(
                        e.getValue()[1]
                                .path("responses")
                                .get(String.valueOf(status))
                                .asText(),
                        Json.parse(answer),
                        what);
                JsonNode expect = fx.get("expect");
                only = path(e.getValue()[1]);
                if (expect.isObject()) {
                    ObjectNode r = RUNNERS.get(e.getKey()).run(base());
                    expect.properties()
                            .forEach(x -> assertEquals(
                                    x.getValue(),
                                    x.getKey().startsWith("/") ? r.at(x.getKey()) : r.get(x.getKey()),
                                    what + ": " + x.getKey() + " in " + r));
                } else {
                    HttpException x = assertThrows(
                            HttpException.class, () -> RUNNERS.get(e.getKey()).run(base()), what);
                    assertTrue(x.getMessage().contains(expect.asText()), what + ": " + x.getMessage());
                    assertFalse(x.getMessage().contains("tok-123"), what);
                }
            }
        });
    }

    /** A fake's answer that breaks the contract is caught: the 201 GitHubPullsTest once sent had none of a pull request's fields. */
    @Test
    void aFakeOutsideTheContractFails() {
        AssertionError e = assertThrows(
                AssertionError.class,
                () -> fakeAnswer(
                        201, "{\"number\": 7, \"html_url\": \"https://github.com/o/r/pull/7\", \"draft\": false}"));
        assertTrue(e.getMessage().contains("no \"node_id\""), e.getMessage());
        assertThrows(AssertionError.class, () -> fakeAnswer(422, "{\"message\": \"Validation Failed\"}"));
        fakeAnswer(404, "not json"); // not JSON: a fault on purpose, which the contract doesn't describe
        fakeAnswer(401, "{\"message\": \"Bad credentials\"}"); // a status the operation's contract has no schema for
    }

    /**
     * For fakes of {@code api.github.com}: {@code body} is checked against the {@code pulls.create} response schema for its
     * status (when it is JSON and the contract has one), and returned.
     */
    static String fakeAnswer(int status, String body) {
        JsonNode c = Contracts.json(Contracts.path("forges", "github", "contract.json"));
        JsonNode pointer =
                c.path("operations").path("pulls.create").path("responses").path(String.valueOf(status));
        JsonNode parsed;
        try {
            parsed = Json.parse(body);
        } catch (IllegalArgumentException e) {
            return body;
        }
        if (!pointer.isMissingNode()) {
            JsonSchema.of(c).require(pointer.asText(), parsed, "the fake GitHub's " + status);
        }
        return body;
    }

    /** The docs' example pull request with another number, URL and draft flag, for fakes. */
    static String pullRequest(int number, String url, boolean draft) {
        ObjectNode pr = (ObjectNode) Contracts.json(Contracts.path("forges", "github", "pulls-create-201.json"));
        pr.put("number", number).put("html_url", url).put("draft", draft);
        return Json.write(pr);
    }

    /** An operation's path with its {@code params} filled in. */
    private static String path(JsonNode op) {
        String[] path = {op.get("path").asText()};
        op.path("params")
                .properties()
                .forEach(p -> path[0] =
                        path[0].replace("{" + p.getKey() + "}", p.getValue().asText()));
        assertFalse(path[0].contains("{"), op.get("path") + ": a path parameter without a value in params");
        return path[0];
    }

    private static String body(JsonNode contract, JsonNode fixture) {
        return fixture.has("file")
                ? Contracts.text(Contracts.path(
                        "forges",
                        contract.path("contract").path("forge").asText(),
                        fixture.get("file").asText()))
                : Json.write(fixture.get("body"));
    }
}
