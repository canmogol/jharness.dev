package dev.jharness.net.forge;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import dev.jharness.net.http.HttpException;
import java.net.URI;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Spec 173, AC-02, AC-04, AC-05, AC-07: Bitbucket Cloud pull requests on a fake {@code api.bitbucket.org}: the request, the
 * bearer token, the answer's number, URL and draft, and refusals. Every fake answer fits {@code contracts/forges/bitbucket}.
 */
class BitbucketCloudForgeTest {

    private static final String TOKEN = "ATATT3xFfGF0-secret-cloud";
    private static final ForgeRepo REPO = new ForgeRepo("bitbucket.org", List.of("acme", "menu"));
    private static final Proposal PR = new Proposal("Move the docs", "Why", "main", "docs-move", false);
    private static final String SOURCE = "the token in BITBUCKET_TOKEN (git.credentials key \"bitbucket.org/acme\")";

    private FakeForge fake;

    @BeforeEach
    void start() throws Exception {
        fake = new FakeForge();
        answer(201, pullRequest(7, "https://bitbucket.org/acme/menu/pull-requests/7", false));
    }

    @AfterEach
    void stop() {
        fake.close();
    }

    private void answer(int status, String body) {
        fake.status = status;
        fake.answer = ForgeContracts.answer("bitbucket", "pullrequests.create", status, body);
    }

    static String pullRequest(int id, String url, boolean draft) {
        ObjectNode pr = ForgeContracts.fixture("bitbucket", "pullrequests-create-201.json");
        pr.put("id", id).put("draft", draft);
        ((ObjectNode) pr.path("links").path("html")).put("href", url);
        return Json.write(pr);
    }

    private ObjectNode open(Proposal p) {
        return fake.client().open(BitbucketCloudForge.INSTANCE, REPO, p, TOKEN, SOURCE, Duration.ofSeconds(10));
    }

    @Test
    void opensThePullRequestOnTheApiHost() {
        ObjectNode r = open(PR);
        assertEquals(
                List.of(URI.create("https://api.bitbucket.org/2.0")),
                fake.routed,
                "Cloud's API host, not bitbucket.org");
        FakeForge.Seen req = fake.seen.getFirst();
        assertEquals("POST", req.method());
        assertEquals("/2.0/repositories/acme/menu/pullrequests", req.rawPath());
        assertFalse(
                req.rawPath().contains(TOKEN) || req.body().contains(TOKEN),
                "the token is in the Authorization header only, never the URL or body");
        assertEquals("Bearer " + TOKEN, req.header("Authorization"), "Bearer: no account email needed");
        assertEquals("application/json", req.header("Content-Type"));
        JsonNode sent = Json.parse(req.body());
        assertEquals("Move the docs", sent.get("title").asText());
        assertEquals("docs-move", sent.at("/source/branch/name").asText());
        assertEquals("main", sent.at("/destination/branch/name").asText());
        assertEquals("Why", sent.get("description").asText());
        assertFalse(sent.has("draft"), "draft only when asked");
        assertEquals(7, r.get("number").asInt());
        assertEquals(
                "https://bitbucket.org/acme/menu/pull-requests/7",
                r.get("url").asText(),
                "the web link, not the API's self link");
        assertEquals("acme/menu", r.get("repository").asText());
        assertEquals(
                "opened pull request #7: https://bitbucket.org/acme/menu/pull-requests/7 (docs-move → main)\n",
                r.get("output").asText());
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
                names(r),
                "spec 135's shape");
        assertFalse(Json.write(r).contains(TOKEN));
    }

    @Test
    void draftsAreTheDraftField() {
        answer(201, pullRequest(8, "https://bitbucket.org/acme/menu/pull-requests/8", true));
        ObjectNode r = open(new Proposal("WIP", null, "main", "docs-move", true));
        JsonNode sent = Json.parse(fake.seen.getFirst().body());
        assertTrue(sent.get("draft").asBoolean());
        assertEquals("WIP", sent.get("title").asText(), "the title as given");
        assertFalse(sent.has("description"));
        assertTrue(r.get("draft").asBoolean());
        assertTrue(
                r.get("output").asText().endsWith(" (draft)\n"), r.get("output").asText());
    }

    @Test
    void refusalsSayWhy() {
        answer(400, "{\"type\": \"error\", \"error\": {\"message\": \"There are no changes to be pulled\"}}");
        HttpException e = assertThrows(HttpException.class, () -> open(PR));
        assertEquals(400, e.status());
        assertEquals(
                "Bitbucket Cloud refused the pull request (HTTP 400): There are no changes to be pulled (docs-move has no commits that main"
                        + " doesn't have)",
                e.getMessage());
        answer(
                400,
                "{\"type\": \"error\", \"error\": {\"message\": \"Bad request\", \"fields\": {\"source\": [\"Branch not found: docs-move\"]}}}");
        e = assertThrows(HttpException.class, () -> open(PR));
        assertTrue(
                e.getMessage().contains("Bad request; source Branch not found: docs-move")
                        && e.getMessage().contains("push docs-move first"),
                e.getMessage());
        answer(
                400,
                "{\"type\": \"error\", \"error\": {\"message\": \"Invalid\", \"detail\": \"a pull request already exists\"}}");
        assertTrue(assertThrows(HttpException.class, () -> open(PR))
                .getMessage()
                .contains("Invalid: a pull request already exists (a pull"
                        + " request from docs-move to main may be open already)"));
        answer(404, "{\"type\": \"error\", \"error\": {\"message\": \"Repository acme/menu not found\"}}");
        assertTrue(assertThrows(HttpException.class, () -> open(PR))
                .getMessage()
                .contains("no repository acme/menu the token can see on" + " bitbucket.org"));
        answer(500, "<html>oops</html>");
        assertTrue(assertThrows(HttpException.class, () -> open(PR))
                .getMessage()
                .endsWith("(HTTP 500): <html>oops</html>"));
    }

    /** AC-04, AC-07: 401 and 403 name the key and the scopes, never the token, even when the answer repeats it. */
    @Test
    void refusedTokensSayHowToFixThem() {
        answer(401, "{\"type\": \"error\", \"error\": {\"message\": \"Token is invalid: " + TOKEN + "\"}}");
        HttpException e = assertThrows(HttpException.class, () -> open(PR));
        assertEquals(401, e.status());
        assertTrue(
                e.getMessage().contains(SOURCE + " was refused")
                        && e.getMessage().contains("restarts JHarness"),
                e.getMessage());
        assertFalse(e.getMessage().contains(TOKEN), e.getMessage());
        answer(
                403,
                "{\"type\": \"error\", \"error\": {\"message\": \"Your credentials lack one or more required privilege scopes.\"}}");
        e = assertThrows(HttpException.class, () -> open(PR));
        assertEquals(403, e.status());
        assertTrue(
                e.getMessage().contains("write:pullrequest:bitbucket")
                        && e.getMessage().contains("pullrequest:write")
                        && e.getMessage().contains("bitbucket.org/acme"),
                e.getMessage());
    }

    @Test
    void anAnswerWithoutANumberOrHttpsLinkIsAnError() {
        // Faults on purpose, outside the contract.
        fake.answer = pullRequest(9, "http://bitbucket.org/acme/menu/pull-requests/9", false);
        assertThrows(HttpException.class, () -> open(PR), "an http link is not taken");
        fake.answer =
                "{\"type\": \"pullrequest\", \"links\": {\"html\": {\"href\": \"https://bitbucket.org/acme/menu/pull-requests/1\"}}}";
        assertEquals(
                "Bitbucket Cloud answered 201 without a pull request number or URL",
                assertThrows(HttpException.class, () -> open(PR)).getMessage());
    }

    /** AC-07: Bitbucket Cloud's API is fixed; a repository on any other host never gets it. */
    @Test
    void theApiIsBitbucketOrgsOnly() {
        assertEquals(URI.create("https://api.bitbucket.org/2.0"), BitbucketCloudForge.INSTANCE.api(REPO));
        assertThrows(
                IllegalArgumentException.class,
                () -> BitbucketCloudForge.INSTANCE.api(new ForgeRepo("bitbucket.acme.corp", List.of("a", "b"))));
        assertThrows(
                IllegalArgumentException.class,
                () -> BitbucketCloudForge.INSTANCE.repository(GitRemote.parse("https://evil.test/a/b")));
        assertTrue(fake.seen.isEmpty());
    }

    @Test
    void gitOverHttpsUsesTheStaticUser() {
        String h = BitbucketCloudForge.INSTANCE.gitAuthorization("tok");
        assertEquals(
                "Basic "
                        + java.util.Base64.getEncoder()
                                .encodeToString("x-token-auth:tok".getBytes(java.nio.charset.StandardCharsets.UTF_8)),
                h);
        assertEquals(
                "Basic "
                        + java.util.Base64.getEncoder()
                                .encodeToString("x-access-token:tok".getBytes(java.nio.charset.StandardCharsets.UTF_8)),
                GitLabForge.INSTANCE.gitAuthorization("tok"),
                "other hosts as before");
    }

    @Test
    void wordsInEveryShape() {
        assertEquals(
                "m: d; f a b",
                BitbucketCloudForge.words(
                        Json.parse(
                                "{\"error\": {\"message\": \"m\", \"detail\": \"d\", \"fields\": {\"f\": [\"a\", \"b\"]}}}"),
                        ""));
        assertEquals("g x", BitbucketCloudForge.words(Json.parse("{\"error\": {\"fields\": {\"g\": \"x\"}}}"), ""));
        assertEquals("raw text", BitbucketCloudForge.words(Json.object(), " raw \n text "));
    }

    private static List<String> names(ObjectNode n) {
        List<String> l = new java.util.ArrayList<>();
        n.fieldNames().forEachRemaining(l::add);
        return l;
    }
}
