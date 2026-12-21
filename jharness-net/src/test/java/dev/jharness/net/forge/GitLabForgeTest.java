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

/** Spec 172, AC-02, AC-05: GitLab merge requests: request shape, PRIVATE-TOKEN, iid and web_url, refusals, drafts. */
class GitLabForgeTest {

    private FakeForge fake;
    private static final ForgeRepo REPO = new ForgeRepo("git.acme.corp", List.of("group", "sub", "project"));
    private static final Proposal MR = new Proposal("Move the docs", "Why", "main", "docs-move", false);
    private static final String SOURCE = "the token in GITLAB_TOKEN (git.credentials key \"git.acme.corp/group\")";

    @BeforeEach
    void start() throws Exception {
        fake = new FakeForge();
        fake.answer =
                "{\"id\": 901, \"iid\": 5, \"web_url\": \"https://git.acme.corp/group/sub/project/-/merge_requests/5\", \"draft\": false}";
    }

    @AfterEach
    void stop() {
        fake.close();
    }

    private ObjectNode open(Proposal p) {
        return fake.client().open(GitLabForge.INSTANCE, REPO, p, "glpat-secret", SOURCE, Duration.ofSeconds(10));
    }

    @Test
    void opensTheMergeRequest() {
        ObjectNode r = open(MR);
        assertEquals(List.of(URI.create("https://git.acme.corp/api/v4")), fake.routed, "the git host's own API");
        FakeForge.Seen req = fake.seen.getFirst();
        assertEquals("POST", req.method());
        assertEquals(
                "/api/v4/projects/group%2Fsub%2Fproject/merge_requests",
                req.rawPath(), "the URL-encoded path is the project id");
        assertEquals("glpat-secret", req.header("PRIVATE-TOKEN"));
        assertNull(req.header("Authorization"));
        assertEquals("application/json", req.header("Content-Type"));
        JsonNode sent = Json.parse(req.body());
        assertEquals("docs-move", sent.get("source_branch").asText());
        assertEquals("main", sent.get("target_branch").asText());
        assertEquals("Move the docs", sent.get("title").asText());
        assertEquals("Why", sent.get("description").asText());
        assertFalse(sent.has("draft"), "GitLab's create has no draft field");
        assertEquals(5, r.get("number").asInt(), "iid, not the global id");
        assertEquals(
                "https://git.acme.corp/group/sub/project/-/merge_requests/5",
                r.get("url").asText());
        assertEquals("group/sub/project", r.get("repository").asText());
        assertEquals(
                "opened merge request !5: https://git.acme.corp/group/sub/project/-/merge_requests/5 (docs-move → main)\n",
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
                "the same shape as GitHub's");
        assertFalse(Json.write(r).contains("glpat-secret"));
    }

    @Test
    void noBodyNoDescription() {
        open(new Proposal("T", null, "main", "x", false));
        assertFalse(Json.parse(fake.seen.getFirst().body()).has("description"));
    }

    /** A draft is GitLab's "Draft:" title prefix, added once; the answer's draft field is what the result says. */
    @Test
    void draftsAreTheTitlePrefix() {
        fake.answer =
                "{\"iid\": 6, \"web_url\": \"https://git.acme.corp/group/sub/project/-/merge_requests/6\", \"draft\": true}";
        ObjectNode r = open(new Proposal("Move the docs", null, "main", "docs-move", true));
        assertEquals(
                "Draft: Move the docs",
                Json.parse(fake.seen.getFirst().body()).get("title").asText());
        assertTrue(r.get("draft").asBoolean());
        assertTrue(
                r.get("output").asText().endsWith(" (draft)\n"), r.get("output").asText());
        for (String already : List.of("Draft: x", "draft: x", "[Draft] x", "(Draft) x")) {
            assertEquals(already, GitLabForge.title(new Proposal(already, null, "main", "h", true)));
        }
        assertEquals(
                "WIP: x",
                GitLabForge.title(new Proposal("WIP: x", null, "main", "h", false)),
                "not a draft: the title as given");
        fake.answer =
                "{\"iid\": 7, \"web_url\": \"https://git.acme.corp/g/p/-/merge_requests/7\", \"work_in_progress\": true}";
        assertTrue(open(MR).get("draft").asBoolean(), "older GitLab answers work_in_progress");
    }

    @Test
    void refusalsSayWhy() {
        fake.status = 409;
        fake.answer = "{\"message\": [\"Another open merge request already exists for this source branch: !4\"]}";
        HttpException e = assertThrows(HttpException.class, () -> open(MR));
        assertEquals(409, e.status());
        assertTrue(
                e.getMessage()
                                .startsWith(
                                        "GitLab refused the merge request (HTTP 409): Another open merge request already exists")
                        && e.getMessage().contains("is already open"),
                e.getMessage());
        fake.status = 422;
        fake.answer = "{\"message\": {\"source_branch\": [\"is invalid\"]}}";
        e = assertThrows(HttpException.class, () -> open(MR));
        assertTrue(
                e.getMessage().contains("source_branch is invalid")
                        && e.getMessage().contains("push docs-move first"),
                e.getMessage());
        fake.status = 400;
        fake.answer = "{\"error\": \"title is missing\"}";
        assertTrue(assertThrows(HttpException.class, () -> open(MR))
                .getMessage()
                .contains("(HTTP 400): title is missing"));
        fake.status = 404;
        fake.answer = "{\"message\": \"404 Project Not Found\"}";
        e = assertThrows(HttpException.class, () -> open(MR));
        assertTrue(
                e.getMessage().contains("no project group/sub/project the token can see on git.acme.corp"),
                e.getMessage());
        fake.status = 500;
        fake.answer = "<html>oops</html>";
        assertTrue(assertThrows(HttpException.class, () -> open(MR))
                .getMessage()
                .endsWith("(HTTP 500): <html>oops</html>"));
    }

    /** 401 and 403 name the token's key and what it needs, never the token, and carry the status. */
    @Test
    void refusedTokensSayHowToFixThem() {
        fake.status = 401;
        fake.answer = "{\"message\": \"401 Unauthorized glpat-secret\"}";
        HttpException e = assertThrows(HttpException.class, () -> open(MR));
        assertEquals(401, e.status());
        assertTrue(
                e.getMessage().contains(SOURCE + " was refused")
                        && e.getMessage().contains("restarts JHarness"),
                e.getMessage());
        assertFalse(e.getMessage().contains("glpat-secret"), e.getMessage());
        fake.status = 403;
        fake.answer = "{\"message\": \"403 Forbidden\"}";
        e = assertThrows(HttpException.class, () -> open(MR));
        assertEquals(403, e.status());
        assertTrue(
                e.getMessage().contains("api scope")
                        && e.getMessage().contains("Developer")
                        && e.getMessage().contains("git.acme.corp/group"),
                e.getMessage());
    }

    @Test
    void anAnswerWithoutANumberIsAnError() {
        fake.answer = "{\"id\": 3}";
        assertEquals(
                "GitLab answered 201 without a merge request number or URL",
                assertThrows(HttpException.class, () -> open(MR)).getMessage());
        fake.answer = "{\"iid\": 3, \"web_url\": \"http://plain.example/x\"}";
        assertThrows(HttpException.class, () -> open(MR), "an http URL is not taken");
    }

    @Test
    void messagesInEveryShape() {
        assertEquals("a; b", GitLabForge.words(Json.parse("{\"message\": [\"a\", \"b\"]}"), ""));
        assertEquals(
                "title can't be blank; base x",
                GitLabForge.words(
                        Json.parse("{\"message\": {\"title\": [\"can't\", \"be blank\"], \"base\": \"x\"}}"), ""));
        assertEquals(
                "invalid_token: Token was revoked",
                GitLabForge.words(
                        Json.parse("{\"error\": \"invalid_token\", \"error_description\": \"Token was revoked\"}"),
                        ""));
        assertEquals("raw text", GitLabForge.words(Json.object(), " raw \n text "));
    }

    private static List<String> names(ObjectNode n) {
        List<String> l = new java.util.ArrayList<>();
        n.fieldNames().forEachRemaining(l::add);
        return l;
    }
}
