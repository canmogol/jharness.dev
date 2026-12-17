package dev.jharness.net.http;

import static org.junit.jupiter.api.Assertions.*;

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

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpServer;

import dev.jharness.events.Json;
import dev.jharness.net.forge.BitbucketCloudForge;
import dev.jharness.net.forge.BitbucketDataCenterForge;
import dev.jharness.net.forge.Forge;
import dev.jharness.net.forge.ForgeClient;
import dev.jharness.net.forge.ForgeRepo;
import dev.jharness.net.forge.Proposal;
import dev.jharness.testing.Contracts;
import dev.jharness.testing.JsonSchema;

/**
 * Spec 168: each forge's calls against its contract in {@code contracts/forges/FORGE/contract.json}: the request the
 * adapter sends fits the operation's request schema and headers, it reads each of the docs' answers as the fixture says,
 * and the fake the other tests use ({@link #fakeAnswer}) answers only in shapes the contract allows. A new forge adds its
 * folder and an entry in {@link #RUNNERS}; a folder without a runner fails. Spec 173: Bitbucket Cloud and Data Center,
 * whose fakes are checked by {@code dev.jharness.net.forge.ForgeContracts}; an operation's {@code params} fill its path.
 */
class ForgeContractTest {

    /** What one call of an operation sent. */
    record Sent(String method, String path, Map<String, String> headers, String body) {}

    /** Runs one operation of a forge's adapter against {@code base}, returning its result or throwing its error. */
    interface Runner {
        ObjectNode run(URI base);
    }

    static final GitHubPulls.Request PR = new GitHubPulls.Request("octocat", "Hello-World", "Amazing new feature",
            "Please pull these awesome changes in!", "master", "new-topic", false);

    /** Spec 173: the pull request the Bitbucket runners open, from new-topic into main. */
    static final Proposal OPEN = new Proposal("Amazing new feature", "Please pull these awesome changes in!", "main", "new-topic", false);

    /** forge/operation → how to run it. */
    static final Map<String, Runner> RUNNERS = Map.of(
            "github/pulls.create", base -> new GitHubPulls(HttpClients::create, base).create(PR, "tok-123", Duration.ofSeconds(10)),
            "bitbucket/pullrequests.create", base -> open(base, BitbucketCloudForge.INSTANCE,
                    new ForgeRepo("bitbucket.org", List.of("octo-workspace", "hello-world"))),
            "bitbucket-datacenter/pull-requests.create", base -> open(base, BitbucketDataCenterForge.INSTANCE,
                    new ForgeRepo("bitbucket.example.com", List.of("PRJ", "my-repo"))));

    /** Spec 173: opens {@link #OPEN} with an adapter whose API base is routed to {@code base}, so the path sent is the contract's. */
    static ObjectNode open(URI base, Forge f, ForgeRepo repo) {
        return new ForgeClient(HttpClients::create, api -> base).open(f, repo, OPEN, "tok-123", "the token in BB_TOKEN (git.credentials key \""
                + repo.host() + "\")", Duration.ofSeconds(10));
    }

    private HttpServer server;
    private final List<Sent> sent = new CopyOnWriteArrayList<>();
    private volatile int status;
    private volatile String answer;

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
            sent.add(new Sent(ex.getRequestMethod(), ex.getRequestURI().getPath(), h,
                    new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8)));
            byte[] out = answer.getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json; charset=utf-8");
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

    private URI base() {
        return URI.create("http://127.0.0.1:" + server.getAddress().getPort());
    }

    static List<Path> forges() throws IOException {
        try (var s = Files.list(Contracts.path("forges"))) {
            return s.filter(p -> Files.isRegularFile(p.resolve("contract.json"))).sorted().toList();
        }
    }

    /** Every operation of every forge's contract, with its contract and name. */
    static void eachOperation(Consumer<Map.Entry<String, JsonNode[]>> check) throws IOException {
        for (Path f : forges()) {
            JsonNode c = Contracts.json(f.resolve("contract.json"));
            c.path("operations").properties().forEach(op ->
                    check.accept(Map.entry(f.getFileName() + "/" + op.getKey(), new JsonNode[] {c, op.getValue()})));
        }
    }

    @Test
    void everyForgeOperationHasARunner() throws IOException {
        List<String> ops = new java.util.ArrayList<>();
        eachOperation(e -> ops.add(e.getKey()));
        assertTrue(ops.containsAll(List.of("github/pulls.create", "bitbucket/pullrequests.create", "bitbucket-datacenter/pull-requests.create")),
                ops.toString());
        assertEquals(new java.util.TreeSet<>(RUNNERS.keySet()), new java.util.TreeSet<>(ops), "contracts/forges operations and RUNNERS");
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
            RUNNERS.get(e.getKey()).run(base());
            assertEquals(1, sent.size(), e.getKey());
            Sent s = sent.getFirst();
            assertEquals(op.get("method").asText(), s.method(), e.getKey());
            String[] path = {op.get("path").asText()};
            op.path("params").properties().forEach(p -> path[0] = path[0].replace("{" + p.getKey() + "}", p.getValue().asText()));
            assertFalse(path[0].contains("{"), e.getKey() + ": a path parameter without a value in params");
            assertEquals(path[0], s.path(), e.getKey());
            op.path("headers").path("equal").properties().forEach(h -> assertEquals(h.getValue().asText(),
                    String.valueOf(s.headers().get(h.getKey())).replaceAll(";.*", ""), e.getKey() + " header " + h.getKey()));
            assertEquals("Bearer tok-123", s.headers().get(op.path("headers").path("bearer").asText()), e.getKey());
            schema.require(op.get("request").asText(), Json.parse(s.body()), e.getKey() + " request");
        });
    }

    @Test
    void theAdapterReadsTheDocsAnswers() throws IOException {
        eachOperation(e -> {
            JsonSchema schema = JsonSchema.of(e.getValue()[0]);
            for (JsonNode fx : e.getValue()[1].path("fixtures")) {
                status = fx.get("status").asInt();
                answer = body(e.getValue()[0], fx);
                String what = e.getKey() + " " + status + " (" + fx.path("source").asText() + ")";
                schema.require(e.getValue()[1].path("responses").get(String.valueOf(status)).asText(), Json.parse(answer), what);
                JsonNode expect = fx.get("expect");
                if (expect.isObject()) {
                    ObjectNode r = RUNNERS.get(e.getKey()).run(base());
                    expect.properties().forEach(x -> assertEquals(x.getValue(), r.get(x.getKey()), what + ": " + x.getKey()));
                } else {
                    HttpException x = assertThrows(HttpException.class, () -> RUNNERS.get(e.getKey()).run(base()), what);
                    assertTrue(x.getMessage().contains(expect.asText()), what + ": " + x.getMessage());
                    assertFalse(x.getMessage().contains("tok-123"), what);
                }
            }
        });
    }

    /** A fake's answer that breaks the contract is caught: the 201 GitHubPullsTest once sent had none of a pull request's fields. */
    @Test
    void aFakeOutsideTheContractFails() {
        AssertionError e = assertThrows(AssertionError.class, () -> fakeAnswer(201,
                "{\"number\": 7, \"html_url\": \"https://github.com/o/r/pull/7\", \"draft\": false}"));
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
        JsonNode pointer = c.path("operations").path("pulls.create").path("responses").path(String.valueOf(status));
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

    private static String body(JsonNode contract, JsonNode fixture) {
        return fixture.has("file") ? Contracts.text(Contracts.path("forges", contract.path("contract").path("forge").asText(),
                fixture.get("file").asText())) : Json.write(fixture.get("body"));
    }
}
