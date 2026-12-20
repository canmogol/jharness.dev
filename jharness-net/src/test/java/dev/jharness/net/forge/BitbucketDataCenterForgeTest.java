package dev.jharness.net.forge;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import dev.jharness.net.http.HttpException;
import java.net.URI;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Spec 173, AC-01, AC-03 to AC-05, AC-07: Bitbucket Data Center pull requests on a fake server: {@code /scm/} and port 7999
 * remotes, the request with {@code fromRef} and {@code toRef}, the bearer token, drafts (8.18 and later) and refusals. Every
 * fake answer fits {@code contracts/forges/bitbucket-datacenter}.
 */
class BitbucketDataCenterForgeTest {

    private static final String TOKEN = "BBDC-secret-datacenter";
    private static final Forges HOSTS = Forges.of(
            Map.of("bitbucket.acme.corp", "bitbucket-datacenter", "git.acme.corp:8443", "bitbucket-datacenter"));
    private static final Proposal PR = new Proposal("Move the docs", "Why", "main", "docs-move", false);
    private static final String SOURCE =
            "the token in BITBUCKET_TOKEN (git.credentials key \"bitbucket.acme.corp/plat\")";

    private FakeForge fake;
    private ForgeRepo repo;

    @BeforeEach
    void start() throws Exception {
        fake = new FakeForge();
        repo = HOSTS.find(GitRemote.parse("https://bitbucket.acme.corp/scm/PLAT/api.git"))
                .repo();
        answer(201, pullRequest(5, "https://bitbucket.acme.corp/projects/PLAT/repos/api/pull-requests/5", null));
    }

    @AfterEach
    void stop() {
        fake.close();
    }

    private void answer(int status, String body) {
        fake.status = status;
        fake.answer = ForgeContracts.answer("bitbucket-datacenter", "pull-requests.create", status, body);
    }

    /** The docs' example answer with another id and link; {@code draft} null leaves the field out, as a server before 8.18 does. */
    static String pullRequest(int id, String url, Boolean draft) {
        ObjectNode pr = ForgeContracts.fixture("bitbucket-datacenter", "pull-requests-create-201.json");
        pr.put("id", id);
        if (draft == null) {
            pr.remove("draft");
        } else {
            pr.put("draft", draft);
        }
        ((ObjectNode) pr.path("links").path("self").path(0)).put("href", url);
        return Json.write(pr);
    }

    private ObjectNode open(Proposal p) {
        return fake.client().open(BitbucketDataCenterForge.INSTANCE, repo, p, TOKEN, SOURCE, Duration.ofSeconds(10));
    }

    /** AC-01: the remote forms, all naming the same repository without scm. */
    @Test
    void remoteForms() {
        for (String url : List.of(
                "https://bitbucket.acme.corp/scm/PLAT/api.git",
                "https://bitbucket.acme.corp/scm/PLAT/api",
                "ssh://git@bitbucket.acme.corp:7999/PLAT/api.git",
                "git@bitbucket.acme.corp:PLAT/api.git")) {
            Forges.Found f = HOSTS.find(GitRemote.parse(url));
            assertSame(BitbucketDataCenterForge.INSTANCE, f.forge(), url);
            assertEquals(new ForgeRepo("bitbucket.acme.corp", List.of("PLAT", "api")), f.repo(), url);
            assertEquals(
                    URI.create("https://bitbucket.acme.corp/rest/api/latest"),
                    f.forge().api(f.repo()),
                    url);
        }
        Forges.Found port = HOSTS.find(GitRemote.parse("https://git.acme.corp:8443/scm/~jane.doe/notes.git"));
        assertEquals(
                new ForgeRepo("git.acme.corp:8443", List.of("~jane.doe", "notes")),
                port.repo(),
                "a personal repository, web port kept");
        assertEquals(
                URI.create("https://git.acme.corp:8443/rest/api/latest"),
                port.forge().api(port.repo()));
        for (String bad : List.of(
                "https://bitbucket.acme.corp/PLAT/api.git",
                "https://bitbucket.acme.corp/scm/PLAT",
                "https://bitbucket.acme.corp/bitbucket/scm/PLAT/api.git",
                "https://bitbucket.acme.corp/projects/PLAT/repos/api",
                "ssh://git@bitbucket.acme.corp:7999/scm/PLAT/api.git",
                "git@bitbucket.acme.corp:PLAT/sub/api.git",
                "https://bitbucket.acme.corp/scm/-PLAT/api.git",
                "https://bitbucket.acme.corp/scm/~/api.git")) {
            IllegalArgumentException e =
                    assertThrows(IllegalArgumentException.class, () -> HOSTS.find(GitRemote.parse(bad)), bad);
            assertTrue(
                    e.getMessage().contains("/scm/PROJECT/REPO.git")
                            && e.getMessage().contains(":7999/PROJECT/REPO.git"),
                    e.getMessage());
        }
    }

    @Test
    void opensThePullRequest() {
        ObjectNode r = open(PR);
        assertEquals(List.of(URI.create("https://bitbucket.acme.corp/rest/api/latest")), fake.routed);
        FakeForge.Seen req = fake.seen.getFirst();
        assertEquals("POST", req.method());
        assertEquals("/rest/api/latest/projects/PLAT/repos/api/pull-requests", req.rawPath());
        assertFalse(
                req.rawPath().contains(TOKEN) || req.body().contains(TOKEN),
                "the token is in the Authorization header only, never the URL or body");
        assertEquals("Bearer " + TOKEN, req.header("Authorization"));
        JsonNode sent = Json.parse(req.body());
        assertEquals("Move the docs", sent.get("title").asText());
        assertEquals("Why", sent.get("description").asText());
        assertEquals("refs/heads/docs-move", sent.at("/fromRef/id").asText());
        assertEquals("refs/heads/main", sent.at("/toRef/id").asText());
        for (String ref : List.of("fromRef", "toRef")) {
            assertEquals("api", sent.at("/" + ref + "/repository/slug").asText());
            assertEquals("PLAT", sent.at("/" + ref + "/repository/project/key").asText());
        }
        assertFalse(sent.has("draft"), "draft only when asked, so servers before 8.18 get the body they know");
        assertEquals(5, r.get("number").asInt());
        assertEquals(
                "https://bitbucket.acme.corp/projects/PLAT/repos/api/pull-requests/5",
                r.get("url").asText());
        assertEquals("PLAT/api", r.get("repository").asText());
        assertFalse(r.get("draft").asBoolean());
        assertEquals(
                "opened pull request #5: https://bitbucket.acme.corp/projects/PLAT/repos/api/pull-requests/5 (docs-move → main)\n",
                r.get("output").asText());
        assertFalse(Json.write(r).contains(TOKEN));
    }

    /** AC-03: a draft is the draft field; a server that ignores it (before 8.18) opens a ready one, and the result says so. */
    @Test
    void drafts() {
        answer(201, pullRequest(6, "https://bitbucket.acme.corp/projects/PLAT/repos/api/pull-requests/6", true));
        Proposal draft = new Proposal("Move the docs", null, "main", "docs-move", true);
        ObjectNode r = open(draft);
        assertTrue(Json.parse(fake.seen.getFirst().body()).get("draft").asBoolean());
        assertTrue(r.get("draft").asBoolean());
        assertTrue(
                r.get("output").asText().endsWith(" (draft)\n"), r.get("output").asText());
        answer(201, pullRequest(7, "https://bitbucket.acme.corp/projects/PLAT/repos/api/pull-requests/7", null));
        r = open(draft);
        assertFalse(r.get("draft").asBoolean());
        assertTrue(
                r.get("output")
                        .asText()
                        .endsWith(
                                "(docs-move → main)\n(Bitbucket Data Center opened it ready for review: draft pull requests"
                                        + " need version 8.18 or later)\n"),
                r.get("output").asText());
        answer(
                400,
                "{\"errors\": [{\"context\": \"draft\", \"message\": \"Unrecognized field draft\", \"exceptionName\": null}]}");
        assertTrue(assertThrows(HttpException.class, () -> open(draft))
                .getMessage()
                .contains("need Bitbucket Data Center 8.18 or later; open it" + " without draft"));
    }

    @Test
    void refusalsSayWhy() {
        answer(
                409,
                "{\"errors\": [{\"context\": null, \"message\": \"Only one pull request may be open for a given source and target branch\","
                        + " \"exceptionName\": \"com.atlassian.bitbucket.pull.DuplicatePullRequestException\"}]}");
        HttpException e = assertThrows(HttpException.class, () -> open(PR));
        assertEquals(409, e.status());
        assertTrue(
                e.getMessage()
                                .startsWith(
                                        "Bitbucket Data Center refused the pull request (HTTP 409): Only one pull request")
                        && e.getMessage().endsWith("(a pull request from docs-move to main is already open)"),
                e.getMessage());
        answer(
                409,
                "{\"errors\": [{\"message\": \"main is already up-to-date with docs-move\", \"exceptionName\": "
                        + "\"com.atlassian.bitbucket.pull.EmptyPullRequestException\"}]}");
        assertTrue(assertThrows(HttpException.class, () -> open(PR))
                .getMessage()
                .endsWith("(main already has every commit of docs-move)"));
        answer(409, "{\"errors\": [{\"message\": \"The repository is archived\"}, {\"message\": \"read only\"}]}");
        assertTrue(assertThrows(HttpException.class, () -> open(PR))
                .getMessage()
                .endsWith("The repository is archived; read only (PLAT/api is archived)"));
        answer(404, "{\"errors\": [{\"message\": \"Repository ref 'refs/heads/docs-move' does not exist.\"}]}");
        assertTrue(
                assertThrows(HttpException.class, () -> open(PR)).getMessage().contains("push docs-move first"));
        answer(404, "{\"errors\": [{\"message\": \"Repository PLAT/api does not exist.\"}]}");
        assertTrue(assertThrows(HttpException.class, () -> open(PR))
                .getMessage()
                .contains("no repository PLAT/api the token can see on" + " bitbucket.acme.corp"));
        answer(500, "oops");
        assertTrue(
                assertThrows(HttpException.class, () -> open(PR)).getMessage().endsWith("(HTTP 500): oops"));
    }

    /** AC-04, AC-07: Data Center's 401 is a refused token or a missing permission; the message says both, never the token. */
    @Test
    void refusedTokensSayHowToFixThem() {
        answer(
                401,
                "{\"errors\": [{\"context\": null, \"message\": \"Authentication failed for " + TOKEN
                        + "\", \"exceptionName\": null}]}");
        HttpException e = assertThrows(HttpException.class, () -> open(PR));
        assertEquals(401, e.status());
        assertTrue(
                e.getMessage().contains(SOURCE + " was refused")
                        && e.getMessage().contains("Repository write permission")
                        && e.getMessage().contains("bitbucket.acme.corp/PLAT")
                        && e.getMessage().contains("restarts JHarness"),
                e.getMessage());
        assertFalse(e.getMessage().contains(TOKEN), e.getMessage());
    }

    /** AC-07: the token is the git host's and goes as a bearer token to its own API, for pull requests and for git. */
    @Test
    void theTokenStaysOnTheGitHost() {
        assertEquals(
                List.of("bitbucket.acme.corp/PLAT/api", "bitbucket.acme.corp/PLAT", "bitbucket.acme.corp"),
                repo.target().keys(),
                "keyed by project and repository, never by scm");
        assertEquals("Bearer tok", BitbucketDataCenterForge.INSTANCE.gitAuthorization("tok"));
        assertNull(Forges.builtIn().forHost("bitbucket.acme.corp"), "never guessed: only a git.hosts entry names it");
        assertThrows(
                IllegalArgumentException.class,
                () -> Forges.builtIn().find(GitRemote.parse("https://bitbucket.acme.corp/scm/PLAT/api.git")));
    }

    /** A fake answer outside the contract fails the test that sends it. */
    @Test
    void aFakeOutsideTheContractFails() {
        assertThrows(
                AssertionError.class,
                () -> answer(201, "{\"id\": 1, \"links\": {\"self\": [{\"href\": \"https://h/1\"}]}}"));
        assertThrows(AssertionError.class, () -> answer(409, "{\"message\": \"conflict\"}"));
        assertThrows(
                AssertionError.class,
                () -> ForgeContracts.answer("bitbucket", "pullrequests.create", 201, "{\"id\": 1}"));
    }

    @Test
    void words() {
        assertEquals(
                "a; b",
                BitbucketDataCenterForge.words(
                        Json.parse("{\"errors\": [{\"message\": \"a\"}, {\"context\": \"x\"}, {\"message\": \"b\"}]}"),
                        ""));
        assertEquals("raw", BitbucketDataCenterForge.words(Json.object(), "raw"));
    }
}
