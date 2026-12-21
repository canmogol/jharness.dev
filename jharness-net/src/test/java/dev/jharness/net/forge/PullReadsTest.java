package dev.jharness.net.forge;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import dev.jharness.net.http.HttpClients;
import dev.jharness.net.http.HttpException;
import dev.jharness.testing.Contracts;
import java.io.IOException;
import java.net.http.HttpClient;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Spec 200: {@code prList} and {@code prView} on every adapter against a fake server whose answers are the contracts'
 * fixtures ({@link ForgeContracts#answer}): the paths, queries and token header sent, the states read, follow-up calls
 * that fail, and the security rules (the token stays on the read base and out of messages; answers are capped; an
 * answer's SHA is checked before it goes into a path).
 */
class PullReadsTest {

    static final String TOKEN = "tok-sEcReT-123";
    static final String SOURCE = "the token in FORGE_TOKEN (git.credentials key \"forge\")";
    static final Duration T = Duration.ofSeconds(10);

    static final ForgeRepo GITHUB = new ForgeRepo("github.com", List.of("octocat", "Hello-World"));
    static final ForgeRepo GHES = new ForgeRepo("ghe.example.com", List.of("octocat", "Hello-World"));
    static final ForgeRepo GITLAB = new ForgeRepo("gitlab.example.com", List.of("my-group", "my-project"));
    static final ForgeRepo GITEA = new ForgeRepo("gitea.example.com", List.of("octo", "demo"));
    static final ForgeRepo CODEBERG = new ForgeRepo("codeberg.org", List.of("octo", "demo"));
    static final ForgeRepo CLOUD = new ForgeRepo("bitbucket.org", List.of("octo-workspace", "hello-world"));
    static final ForgeRepo DC = new ForgeRepo("bitbucket.example.com", List.of("PRJ", "my-repo"));
    static final String SHA = "6dcb09b5b57875f334f61aebed695e2e4193db5e";

    FakeForge fake;

    @BeforeEach
    void start() throws IOException {
        fake = new FakeForge();
        fake.status = 404;
        fake.answer = "{\"message\": \"Not Found\"}";
    }

    @AfterEach
    void stop() {
        fake.close();
    }

    /** A contract operation's fixture body, checked against the contract as every fake's answer is. */
    static String fixture(String forge, String operation, int index) {
        JsonNode c = Contracts.json(Contracts.path("forges", forge, "contract.json"));
        JsonNode fx = c.path("operations").path(operation).path("fixtures").get(index);
        String body = fx.has("file")
                ? Contracts.text(Contracts.path("forges", forge, fx.get("file").asText()))
                : Json.write(fx.get("body"));
        return ForgeContracts.answer(forge, operation, fx.get("status").asInt(), body);
    }

    private void on(String path, String forge, String operation, int index) {
        JsonNode c = Contracts.json(Contracts.path("forges", forge, "contract.json"));
        fake.on(
                path,
                c.path("operations")
                        .path(operation)
                        .path("fixtures")
                        .get(index)
                        .get("status")
                        .asInt(),
                fixture(forge, operation, index));
    }

    private FakeForge.Seen only(String path) {
        List<FakeForge.Seen> s =
                fake.seen.stream().filter(x -> x.rawPath().equals(path)).toList();
        assertEquals(1, s.size(), path + " in " + fake.seen);
        return s.getFirst();
    }

    // --- AC-01: lists ---------------------------------------------------------------------------------

    @Test
    void gitHubListsOpenPullRequestsNewestFirst() {
        on("/repos/octocat/Hello-World/pulls", "github", "pulls.list", 0);
        ObjectNode r = fake.client().list(GitHubForge.INSTANCE, GITHUB, 5, TOKEN, SOURCE, T);
        assertEquals(1, r.get("count").asInt());
        assertFalse(r.get("truncated").asBoolean());
        JsonNode pr = r.at("/pullRequests/0");
        assertEquals(1347, pr.get("number").asInt());
        assertEquals("open", pr.get("state").asText());
        assertEquals(
                "https://github.com/octocat/Hello-World/pull/1347",
                pr.get("url").asText());
        assertEquals(
                "#1347 new-topic → master: Amazing new feature\n",
                r.get("output").asText());
        assertEquals(0, r.get("exitCode").asInt());
        assertEquals("github", r.get("provider").asText());
        FakeForge.Seen s = only("/repos/octocat/Hello-World/pulls");
        assertEquals("GET", s.method());
        assertEquals("state=open&sort=created&direction=desc&per_page=5", s.rawQuery());
        assertEquals("Bearer " + TOKEN, s.header("authorization"));
        assertEquals(List.of(GitHubForge.API), fake.routed);
    }

    @Test
    void enterpriseServerReadsUnderApiV3() {
        on("/api/v3/repos/octocat/Hello-World/pulls", "github", "pulls.list", 0);
        assertEquals(
                1,
                fake.client()
                        .list(GitHubForge.INSTANCE, GHES, 20, TOKEN, SOURCE, T)
                        .get("count")
                        .asInt());
        assertEquals("https://ghe.example.com/api/v3", fake.routed.getFirst().toString());
    }

    @Test
    void gitLabListsMergeRequestsByTheEncodedPath() {
        on("/api/v4/projects/my-group%2Fmy-project/merge_requests", "gitlab", "merge_requests.list", 0);
        ObjectNode r = fake.client().list(GitLabForge.INSTANCE, GITLAB, 20, TOKEN, SOURCE, T);
        assertEquals("!1 test1 → main: test1\n", r.get("output").asText());
        FakeForge.Seen s = only("/api/v4/projects/my-group%2Fmy-project/merge_requests");
        assertEquals(TOKEN, s.header("private-token"));
        assertNull(s.header("authorization"));
    }

    @Test
    void giteaAndForgejoListTheSameWay() {
        for (var f : List.of(GiteaForge.GITEA, GiteaForge.FORGEJO)) {
            fake.seen.clear();
            on("/api/v1/repos/octo/demo/pulls", "gitea", "repoListPullRequests", 0);
            ObjectNode r = fake.client().list(f, f == GiteaForge.GITEA ? GITEA : CODEBERG, 20, TOKEN, SOURCE, T);
            assertEquals(3, r.at("/pullRequests/0/number").asInt(), f.kind());
            assertEquals("token " + TOKEN, only("/api/v1/repos/octo/demo/pulls").header("authorization"));
        }
    }

    @Test
    void bitbucketCloudListsOnItsApiHost() {
        on("/2.0/repositories/octo-workspace/hello-world/pullrequests", "bitbucket", "pullrequests.list", 0);
        ObjectNode r = fake.client().list(BitbucketCloudForge.INSTANCE, CLOUD, 20, TOKEN, SOURCE, T);
        assertEquals(42, r.at("/pullRequests/0/number").asInt());
        assertEquals(
                "state=OPEN&sort=-created_on&pagelen=20",
                only("/2.0/repositories/octo-workspace/hello-world/pullrequests")
                        .rawQuery());
        assertEquals(List.of(BitbucketCloudForge.API), fake.routed);
    }

    @Test
    void bitbucketDataCenterReadsUnderRest() {
        on(
                "/rest/api/latest/projects/PRJ/repos/my-repo/pull-requests",
                "bitbucket-datacenter",
                "pull-requests.list",
                0);
        ObjectNode r = fake.client().list(BitbucketDataCenterForge.INSTANCE, DC, 20, TOKEN, SOURCE, T);
        assertEquals(101, r.at("/pullRequests/0/number").asInt());
        assertEquals(
                "1970-01-16T17:31:15.920Z",
                r.at("/pullRequests/0/updatedAt").asText()); // updatedDate is epoch milliseconds
        assertEquals(
                "https://bitbucket.example.com/rest", fake.routed.getFirst().toString());
    }

    @Test
    void aFullPageIsTruncatedAndAnEmptyOneSaysSo() {
        String one = fixture("github", "pulls.list", 0);
        ArrayNode two = (ArrayNode) Json.parse(one);
        two.add(two.get(0).deepCopy());
        fake.on("/repos/octocat/Hello-World/pulls", 200, Json.write(two));
        ObjectNode r = fake.client().list(GitHubForge.INSTANCE, GITHUB, 2, TOKEN, SOURCE, T);
        assertTrue(r.get("truncated").asBoolean());
        assertTrue(
                r.get("output").asText().endsWith("(the first 2; there may be more)\n"),
                r.get("output").asText());
        fake.on("/repos/octocat/Hello-World/pulls", 200, "[]");
        assertEquals(
                "no open pull requests on octocat/Hello-World\n",
                fake.client()
                        .list(GitHubForge.INSTANCE, GITHUB, 2, TOKEN, SOURCE, T)
                        .get("output")
                        .asText());
        assertThrows(
                IllegalArgumentException.class,
                () -> fake.client().list(GitHubForge.INSTANCE, GITHUB, 51, TOKEN, SOURCE, T));
        assertThrows(
                IllegalArgumentException.class,
                () -> fake.client().list(GitHubForge.INSTANCE, GITHUB, 0, TOKEN, SOURCE, T));
    }

    // --- AC-02: views ---------------------------------------------------------------------------------

    @Test
    void gitHubViewReadsStateChecksAndReviews() {
        String repo = "/repos/octocat/Hello-World";
        on(repo + "/pulls/1347", "github", "pulls.get", 0);
        on(repo + "/commits/" + SHA + "/check-runs", "github", "checks.listForRef", 0);
        on(repo + "/commits/" + SHA + "/status", "github", "repos.getCombinedStatusForRef", 0);
        on(repo + "/pulls/1347/reviews", "github", "pulls.listReviews", 0);
        ObjectNode r = fake.client().view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, T);
        assertEquals("open", r.get("state").asText());
        assertEquals(SHA, r.get("headSha").asText());
        assertTrue(r.get("mergeable").asBoolean());
        assertEquals("failing", r.at("/checks/state").asText());
        assertEquals(4, r.at("/checks/total").asInt());
        assertEquals(2, r.at("/checks/passed").asInt());
        assertEquals(1, r.at("/checks/failed").asInt());
        assertEquals(1, r.at("/checks/pending").asInt());
        assertEquals("approved", r.at("/review/state").asText());
        assertEquals("other_user", r.at("/review/reviewers/0/name").asText());
        assertEquals(0, r.get("notes").size(), r.toString());
        assertEquals("""
                #1347 open: Amazing new feature (new-topic → master)
                https://github.com/octocat/Hello-World/pull/1347
                checks: failing (2 passed, 1 failed, 1 pending)
                review: approved (1 approval)
                """, r.get("output").asText());
        fake.seen.forEach(s -> assertEquals("Bearer " + TOKEN, s.header("authorization"), s.rawPath()));
        assertEquals(4, fake.seen.size());
    }

    @Test
    void gitLabViewReadsThePipelinesJobsAndTheReviewers() {
        String p = "/api/v4/projects/my-group%2Fmy-project";
        on(p + "/merge_requests/1", "gitlab", "merge_requests.get", 0);
        on(p + "/pipelines/33/jobs", "gitlab", "pipelines.jobs", 0);
        on(p + "/merge_requests/1/reviewers", "gitlab", "merge_requests.reviewers", 0);
        ObjectNode r = fake.client().view(GitLabForge.INSTANCE, GITLAB, 1, TOKEN, SOURCE, T);
        assertEquals("failing", r.at("/checks/state").asText());
        assertEquals(1, r.at("/checks/skipped").asInt()); // failed, but allowed to fail
        assertEquals("changes_requested", r.at("/review/state").asText());
        // the merge request's reviewer list comes first; the reviewers call gives each one's state
        assertEquals("kenyatta_oconnell", r.at("/review/reviewers/0/name").asText());
        assertEquals("pending", r.at("/review/reviewers/0/state").asText());
        assertTrue(
                r.get("output").asText().startsWith("!1 open: test1 (test1 → main)\n"),
                r.get("output").asText());
    }

    @Test
    void giteaViewLeavesOutDismissedReviews() {
        String p = "/api/v1/repos/octo/demo";
        on(p + "/pulls/3", "gitea", "repoGetPullRequest", 0);
        on(p + "/commits/a3f6bc94a2b1d8ac2c6e4b2c1a0d7f5e9b8c7d6e/status", "gitea", "repoGetCombinedStatusByRef", 0);
        on(p + "/pulls/3/reviews", "gitea", "repoListPullReviews", 0);
        ObjectNode r = fake.client().view(GiteaForge.FORGEJO, CODEBERG, 3, TOKEN, SOURCE, T);
        assertFalse(r.get("mergeable").asBoolean());
        assertEquals("pending", r.at("/checks/state").asText());
        assertEquals("changes_requested", r.at("/review/state").asText());
        assertEquals(0, r.at("/review/approvals").asInt());
    }

    @Test
    void bitbucketCloudViewReadsParticipantsAndStatuses() {
        String p = "/2.0/repositories/octo-workspace/hello-world/pullrequests/42";
        on(p, "bitbucket", "pullrequests.get", 0);
        on(p + "/statuses", "bitbucket", "pullrequests.statuses", 0);
        ObjectNode r = fake.client().view(BitbucketCloudForge.INSTANCE, CLOUD, 42, TOKEN, SOURCE, T);
        assertTrue(r.get("mergeable").isNull());
        assertEquals("failing", r.at("/checks/state").asText());
        assertEquals("approved", r.at("/review/state").asText());
        assertEquals("hubot", r.at("/review/reviewers/1/name").asText());
    }

    @Test
    void bitbucketDataCenterViewReadsMergeabilityAndBuilds() {
        String p = "/rest/api/latest/projects/PRJ/repos/my-repo/pull-requests/101";
        on(p, "bitbucket-datacenter", "pull-requests.get", 0);
        on(p + "/merge", "bitbucket-datacenter", "pull-requests.merge", 0);
        on(
                "/rest/build-status/latest/commits/babecafebabecafebabecafebabecafebabecafe",
                "bitbucket-datacenter",
                "build-status.commits",
                0);
        ObjectNode r = fake.client().view(BitbucketDataCenterForge.INSTANCE, DC, 101, TOKEN, SOURCE, T);
        assertFalse(r.get("mergeable").asBoolean());
        assertEquals("pending", r.at("/checks/state").asText());
        assertEquals("changes_requested", r.at("/review/state").asText());
        assertEquals(1, r.at("/review/approvals").asInt());
        assertEquals(
                "limit=100",
                only("/rest/build-status/latest/commits/babecafebabecafebabecafebabecafebabecafe")
                        .rawQuery());
    }

    @Test
    void mergedAndClosedStatesAreTheSameWords() {
        ObjectNode pr = (ObjectNode) Json.parse(fixture("github", "pulls.get", 0));
        pr.put("state", "closed").put("merged", true);
        fake.on(
                "/repos/octocat/Hello-World/pulls/1347",
                200,
                ForgeContracts.answer("github", "pulls.get", 200, Json.write(pr)));
        assertEquals(
                "merged",
                fake.client()
                        .view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, T)
                        .get("state")
                        .asText());
        ObjectNode mr = (ObjectNode) Json.parse(fixture("gitlab", "merge_requests.get", 0));
        mr.put("state", "locked");
        fake.on(
                "/api/v4/projects/my-group%2Fmy-project/merge_requests/1",
                200, ForgeContracts.answer("gitlab", "merge_requests.get", 200, Json.write(mr)));
        assertEquals(
                "closed",
                fake.client()
                        .view(GitLabForge.INSTANCE, GITLAB, 1, TOKEN, SOURCE, T)
                        .get("state")
                        .asText());
    }

    @Test
    void aViewOfAnotherNumberIsRefused() {
        on("/repos/octocat/Hello-World/pulls/7", "github", "pulls.get", 0); // answers #1347
        HttpException e = assertThrows(
                HttpException.class, () -> fake.client().view(GitHubForge.INSTANCE, GITHUB, 7, TOKEN, SOURCE, T));
        assertTrue(e.getMessage().contains("#1347, not #7"), e.getMessage());
    }

    // --- AC-03: refusals ---------------------------------------------------------------------------------

    @Test
    void aRefusedFollowUpLeavesTheViewStanding() {
        String repo = "/repos/octocat/Hello-World";
        on(repo + "/pulls/1347", "github", "pulls.get", 0);
        on(repo + "/commits/" + SHA + "/check-runs", "github", "checks.listForRef", 1); // 403
        fake.on(repo + "/commits/" + SHA + "/status", 500, "oops " + TOKEN);
        on(repo + "/pulls/1347/reviews", "github", "pulls.listReviews", 0);
        ObjectNode r = fake.client().view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, T);
        assertEquals("unknown", r.at("/checks/state").asText());
        assertEquals("approved", r.at("/review/state").asText());
        assertEquals(2, r.get("notes").size(), r.toString());
        assertTrue(
                r.at("/notes/0")
                        .asText()
                        .contains("GitHub refused the checks call (HTTP 403): Resource not accessible"),
                r.toString());
        assertFalse(r.toString().contains(TOKEN));
        assertTrue(
                r.get("output").asText().contains("note: GitHub refused the statuses call (HTTP 500): oops ***"),
                r.get("output").asText());
    }

    /** Review F1: one source refused and another passing is unknown, not passing; a refused reviews call isn't pending. */
    @Test
    void oneSourceRefusedIsUnknownNotPassing() {
        String repo = "/repos/octocat/Hello-World";
        on(repo + "/pulls/1347", "github", "pulls.get", 0); // other_user is a requested reviewer
        on(
                repo + "/commits/" + SHA + "/check-runs",
                "github",
                "checks.listForRef",
                1); // 403: a token without Checks read
        ObjectNode ok = (ObjectNode) Json.parse(fixture("github", "repos.getCombinedStatusForRef", 0));
        ArrayNode statuses = (ArrayNode) ok.get("statuses");
        statuses.remove(0); // only the success left
        ok.put("total_count", 1).put("state", "success");
        fake.on(
                repo + "/commits/" + SHA + "/status",
                200,
                ForgeContracts.answer("github", "repos.getCombinedStatusForRef", 200, Json.write(ok)));
        fake.on(
                repo + "/pulls/1347/reviews",
                403,
                "{\"message\": \"Resource not accessible by personal access token\"}");
        ObjectNode r = fake.client().view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, T);
        assertEquals(1, r.at("/checks/passed").asInt());
        assertEquals("unknown", r.at("/checks/state").asText(), r.toString());
        assertEquals("unknown", r.at("/review/state").asText(), r.toString());
        // a failure is known even when another source was refused
        statuses.removeAll();
        ObjectNode failed = (ObjectNode) Json.parse(fixture("github", "repos.getCombinedStatusForRef", 0));
        fake.on(repo + "/commits/" + SHA + "/status", 200, Json.write(failed));
        assertEquals(
                "failing",
                fake.client()
                        .view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, T)
                        .at("/checks/state")
                        .asText());
    }

    /** Review F5: a host that echoes the token in any field of its answer never gets it into the result, for list or view. */
    @Test
    void anEchoedTokenIsRedactedEverywhere() {
        String repo = "/repos/octocat/Hello-World";
        ObjectNode pr = (ObjectNode) Json.parse(fixture("github", "pulls.get", 0));
        pr.put("title", "t " + TOKEN).put("body", "b " + TOKEN);
        ((ObjectNode) pr.get("head")).put("ref", "h-" + TOKEN);
        ((ObjectNode) pr.get("user")).put("login", TOKEN);
        fake.on(
                repo + "/pulls",
                200,
                ForgeContracts.answer(
                        "github", "pulls.list", 200, Json.write(Json.array().add(pr))));
        fake.on(repo + "/pulls/1347", 200, ForgeContracts.answer("github", "pulls.get", 200, Json.write(pr)));
        ObjectNode runs = (ObjectNode) Json.parse(fixture("github", "checks.listForRef", 0));
        ((ObjectNode) runs.get("check_runs").get(0))
                .put("name", TOKEN)
                .put("html_url", "https://ci.example.com/?t=" + TOKEN);
        fake.on(
                repo + "/commits/" + SHA + "/check-runs",
                200,
                ForgeContracts.answer("github", "checks.listForRef", 200, Json.write(runs)));
        ObjectNode l = fake.client().list(GitHubForge.INSTANCE, GITHUB, 20, TOKEN, SOURCE, T);
        ObjectNode v = fake.client().view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, T);
        assertFalse(Json.write(l).contains(TOKEN), Json.write(l));
        assertFalse(Json.write(v).contains(TOKEN), Json.write(v));
        assertEquals("t ***", v.get("title").asText());
        assertEquals("***", v.at("/checks/runs/0/name").asText());
        assertEquals("h-***", l.at("/pullRequests/0/head").asText());
    }

    @Test
    void refusedReadsSayWhatToDoAndNeverCarryTheToken() {
        fake.on("/repos/octocat/Hello-World/pulls", 401, "{\"message\": \"Bad credentials " + TOKEN + "\"}");
        HttpException e = assertThrows(
                HttpException.class, () -> fake.client().list(GitHubForge.INSTANCE, GITHUB, 20, TOKEN, SOURCE, T));
        assertEquals(401, e.status());
        assertFalse(e.getMessage().contains(TOKEN), e.getMessage());
        assertTrue(
                e.getMessage()
                        .startsWith(
                                "GitHub refused reading the pull requests on octocat/Hello-World (HTTP 401): Bad credentials ***"),
                e.getMessage());
        assertTrue(e.getMessage().contains(SOURCE + " was refused"), e.getMessage());
        on("/api/v4/projects/my-group%2Fmy-project/merge_requests/1", "gitlab", "merge_requests.get", 1); // 404
        e = assertThrows(
                HttpException.class, () -> fake.client().view(GitLabForge.INSTANCE, GITLAB, 1, TOKEN, SOURCE, T));
        assertTrue(
                e.getMessage()
                        .contains(
                                "no repository my-group/my-project or merge request !1 the token can see on gitlab.example.com"),
                e.getMessage());
    }

    // --- AC-04: tokens ---------------------------------------------------------------------------------

    @Test
    void withoutATokenNoAuthHeaderIsSent() {
        for (var f : Forges.ADAPTERS) {
            for (String v : f.reader().headers(null).values()) {
                assertFalse(v.startsWith("Bearer") || v.startsWith("token"), f.kind());
            }
            assertFalse(f.reader().headers(null).containsKey("PRIVATE-TOKEN"), f.kind());
            assertTrue(f.reader().headers(TOKEN).values().stream().anyMatch(v -> v.contains(TOKEN)), f.kind());
        }
        fake.on("/repos/octocat/Hello-World/pulls", 404, "{\"message\": \"Not Found\"}");
        HttpException e = assertThrows(
                HttpException.class, () -> fake.client().list(GitHubForge.INSTANCE, GITHUB, 20, null, "no token", T));
        assertNull(fake.seen.getFirst().header("authorization"));
        assertTrue(
                e.getMessage()
                        .contains(
                                "no public repository or pull request there; for a private one the user (not the agent) maps one to"
                                        + " github.com/octocat/Hello-World in git.credentials"),
                e.getMessage());
    }

    /** Review F3: whatever building or sending a request throws is redacted; a bad token never reaches the agent. */
    @Test
    void aTokenTheHeaderRefusesIsRedacted() {
        String bad = TOKEN + "\r\nX-Evil: 1";
        for (var f : Forges.ADAPTERS) {
            ForgeRepo repo = f == BitbucketCloudForge.INSTANCE
                    ? CLOUD
                    : f == BitbucketDataCenterForge.INSTANCE ? DC : f == GitLabForge.INSTANCE ? GITLAB : GITHUB;
            RuntimeException e = assertThrows(
                    RuntimeException.class, () -> fake.client().list(f, repo, 20, bad, SOURCE, T), f.kind());
            assertInstanceOf(HttpException.class, e, f.kind() + ": " + e);
            assertFalse(e.getMessage().contains(TOKEN), e.getMessage());
            e = assertThrows(RuntimeException.class, () -> fake.client().view(f, repo, 1, bad, SOURCE, T), f.kind());
            assertInstanceOf(HttpException.class, e, f.kind() + ": " + e);
            assertFalse(e.getMessage().contains(TOKEN), e.getMessage());
            e = assertThrows(
                    RuntimeException.class,
                    () -> fake.client().open(f, repo, new Proposal("T", null, "main", "work", false), bad, SOURCE, T));
            assertInstanceOf(HttpException.class, e, f.kind() + ": " + e);
            assertFalse(e.getMessage().contains(TOKEN), e.getMessage());
        }
        assertTrue(fake.seen.isEmpty(), "nothing was sent");
    }

    @Test
    void everyRequestStaysOnTheReadBase() {
        // A path that would climb out of the API's base is never sent: the token would go to another path on the host.
        ForgeRepo climb = new ForgeRepo("ghe.example.com", List.of("..", ".."));
        IllegalStateException e = assertThrows(
                IllegalStateException.class,
                () -> fake.client().list(GitHubForge.INSTANCE, climb, 20, TOKEN, SOURCE, T));
        assertTrue(e.getMessage().contains("not under"), e.getMessage());
        assertTrue(fake.seen.isEmpty());
        // Bitbucket Cloud's reads are on api.bitbucket.org only, for bitbucket.org only.
        assertThrows(
                IllegalArgumentException.class,
                () -> fake.client()
                        .list(
                                BitbucketCloudForge.INSTANCE,
                                new ForgeRepo("evil.example.com", List.of("a", "b")),
                                20,
                                TOKEN,
                                SOURCE,
                                T));
        assertTrue(fake.seen.isEmpty());
        // Data Center's read base is its git host's /rest, never another host.
        assertEquals(
                "https://bitbucket.example.com/rest",
                BitbucketDataCenterReader.INSTANCE
                        .base(BitbucketDataCenterForge.INSTANCE, DC)
                        .toString());
    }

    /**
     * Review F6: a reader's base must be on its API's scheme, host and port; a path must stay under the base after
     * normalizing, with no {@code .} or {@code ..} segment and no {@code %} but in GitLab's encoded project id.
     */
    @Test
    void theReadBaseAndPathsAreCheckedStrictly() {
        ForgeClientTest.SplitHost split = new ForgeClientTest.SplitHost();
        ForgeRepo r = new ForgeRepo("split.test", List.of("a", "b"));
        for (String other :
                List.of("https://evil.test/2.0", "http://api.split.test/2.0", "https://api.split.test:8443/2.0")) {
            split.readBase = java.net.URI.create(other);
            assertThrows(
                    IllegalStateException.class,
                    () -> new ForgeClient(HttpClients::create, api -> api).list(split, r, 20, TOKEN, SOURCE, T),
                    other);
        }
        // A sibling of the base path ("/2.0x") isn't under it.
        java.net.URI base = java.net.URI.create("https://api.split.test/2.0");
        assertFalse(ForgeClient.under(java.net.URI.create("https://api.split.test/2.0x/steal"), base, null));
        assertFalse(ForgeClient.under(java.net.URI.create("https://api.split.test/2.0/a/../../steal"), base, null));
        assertFalse(ForgeClient.under(java.net.URI.create("https://api.split.test/2.0/a/%2e%2e/steal"), base, null));
        assertTrue(ForgeClient.under(java.net.URI.create("https://api.split.test/2.0/a/b?x=1"), base, null));
        for (List<String> bad :
                List.of(List.of("octocat", "."), List.of("%2e%2e", "x"), List.of("a%2Fb", "c"), List.of("a", "b%00"))) {
            ForgeRepo repo = new ForgeRepo("github.com", bad);
            assertThrows(
                    IllegalStateException.class,
                    () -> fake.client().list(GitHubForge.INSTANCE, repo, 20, TOKEN, SOURCE, T),
                    bad.toString());
        }
        assertTrue(fake.seen.isEmpty(), fake.seen.toString());
        // GitLab's id is its one encoded part.
        on("/api/v4/projects/my-group%2Fmy-project/merge_requests", "gitlab", "merge_requests.list", 0);
        assertEquals(
                1,
                fake.client()
                        .list(GitLabForge.INSTANCE, GITLAB, 20, TOKEN, SOURCE, T)
                        .get("count")
                        .asInt());
        // GitLab's id is one encoded segment ("g%2F.."), never a path step; any other % is refused.
        assertTrue(ForgeClient.under(
                java.net.URI.create("https://h/api/v4/projects/g%2F../merge_requests"),
                java.net.URI.create("https://h/api/v4"),
                "g%2F.."));
        assertFalse(ForgeClient.under(
                java.net.URI.create("https://h/api/v4/projects/g%2F../x%2F/merge_requests"),
                java.net.URI.create("https://h/api/v4"),
                "g%2F.."));
    }

    // --- AC-05: values from answers -------------------------------------------------------------------

    @Test
    void aShaThatIsntHexIsNotSent() {
        ObjectNode pr = (ObjectNode) Json.parse(fixture("github", "pulls.get", 0));
        ((ObjectNode) pr.get("head")).put("sha", "../../../user/keys?x=");
        fake.on(
                "/repos/octocat/Hello-World/pulls/1347",
                200,
                ForgeContracts.answer("github", "pulls.get", 200, Json.write(pr)));
        ObjectNode r = fake.client().view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, T);
        assertTrue(r.get("headSha").isNull());
        assertEquals("unknown", r.at("/checks/state").asText());
        assertTrue(r.at("/notes/0").asText().contains("no head commit"), r.toString());
        assertEquals(
                List.of("/repos/octocat/Hello-World/pulls/1347", "/repos/octocat/Hello-World/pulls/1347/reviews"),
                fake.seen.stream().map(FakeForge.Seen::rawPath).toList());
        ObjectNode mr = (ObjectNode) Json.parse(fixture("gitlab", "merge_requests.get", 0));
        ((ObjectNode) mr.get("head_pipeline")).put("id", -33);
        fake.on(
                "/api/v4/projects/my-group%2Fmy-project/merge_requests/1",
                200, ForgeContracts.answer("gitlab", "merge_requests.get", 200, Json.write(mr)));
        fake.seen.clear();
        fake.client().view(GitLabForge.INSTANCE, GITLAB, 1, TOKEN, SOURCE, T);
        assertTrue(fake.seen.stream().noneMatch(s -> s.rawPath().contains("pipelines")), fake.seen.toString());
    }

    // --- AC-06: bounds ---------------------------------------------------------------------------------

    @Test
    void anAnswerOverTheCapFails() {
        fake.on("/repos/octocat/Hello-World/pulls", 200, "[" + "{}, ".repeat(5_000) + "{}]");
        ForgeClient small = new ForgeClient(
                HttpClients::create,
                api -> java.net.URI.create(fake.base() + (api.getRawPath() == null ? "" : api.getRawPath())),
                1_000,
                false);
        HttpException e =
                assertThrows(HttpException.class, () -> small.list(GitHubForge.INSTANCE, GITHUB, 20, TOKEN, SOURCE, T));
        assertTrue(e.getMessage().contains("is over http.maxResponseBytes (1000 bytes)"), e.getMessage());
    }

    /**
     * Review F2: the timeout covers the whole call, the body too: a host that trickles its answer is cut off at the deadline,
     * and a view's follow-up calls share the one deadline.
     */
    @Test
    void aSlowBodyIsCutOffAtTheDeadline() {
        on("/repos/octocat/Hello-World/pulls", "github", "pulls.list", 0);
        fake.trickleMs = 20; // a few thousand bytes: over a minute
        long t0 = System.nanoTime();
        HttpException e = assertThrows(
                HttpException.class,
                () -> fake.client().list(GitHubForge.INSTANCE, GITHUB, 20, TOKEN, SOURCE, Duration.ofSeconds(1)));
        long ms = (System.nanoTime() - t0) / 1_000_000;
        assertTrue(ms < 3_000, ms + " ms");
        assertTrue(e.getMessage().contains("timed out after 1000 ms"), e.getMessage());
        on("/repos/octocat/Hello-World/pulls/1347", "github", "pulls.get", 0);
        t0 = System.nanoTime();
        e = assertThrows(
                HttpException.class,
                () -> fake.client().view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, Duration.ofSeconds(1)));
        assertTrue(e.getMessage().contains("timed out"), e.getMessage());
        ms = (System.nanoTime() - t0) / 1_000_000;
        assertTrue(ms < 3_000, ms + " ms");
        fake.trickleMs = 0;
        fake.on("/repos/octocat/Hello-World/pulls", 201, fixture("github", "pulls.create", 0));
        fake.trickleMs = 20;
        t0 = System.nanoTime();
        e = assertThrows(
                HttpException.class,
                () -> fake.client()
                        .open(
                                GitHubForge.INSTANCE,
                                GITHUB,
                                new Proposal("T", null, "master", "new-topic", false),
                                TOKEN,
                                SOURCE,
                                Duration.ofSeconds(1)));
        ms = (System.nanoTime() - t0) / 1_000_000;
        assertTrue(ms < 3_000, ms + " ms");
        assertTrue(e.getMessage().contains("may have been opened"), e.getMessage());
    }

    /** Review F2: follow-up calls share the view's deadline; the ones it leaves no time for are notes, not a longer wait. */
    @Test
    void followUpsShareTheViewsDeadline() {
        String repo = "/repos/octocat/Hello-World";
        on(repo + "/pulls/1347", "github", "pulls.get", 0);
        // each follow-up answers slowly: about 0.8 s of a short body
        fake.on(
                repo + "/commits/" + SHA + "/check-runs",
                200,
                "{\"total_count\": 0, \"check_runs\": []}                                  ");
        fake.on(
                repo + "/commits/" + SHA + "/status",
                200,
                "{\"state\": \"pending\", \"statuses\": [], \"total_count\": 0}                  ");
        fake.on(
                repo + "/pulls/1347/reviews",
                200,
                "[]                                                                   ");
        ForgeClient slow = new ForgeClient(
                HttpClients::create,
                api -> java.net.URI.create(fake.base() + (api.getRawPath() == null ? "" : api.getRawPath())),
                ForgeClient.MAX_BYTES,
                false);
        fake.trickleMs = 0;
        // the pull request itself comes at once; then every follow-up trickles
        fake.slowPrefix = repo + "/commits/";
        fake.slowAlso = repo + "/pulls/1347/reviews";
        fake.trickleMs = 12;
        long t0 = System.nanoTime();
        ObjectNode r = slow.view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, Duration.ofMillis(1_500));
        long ms = (System.nanoTime() - t0) / 1_000_000;
        assertTrue(ms < 2_500, ms + " ms: three follow-ups of about 0.8 s each would take 2.4 s more");
        assertTrue(r.get("timedOut").asBoolean(), r.toString());
        assertEquals("unknown", r.at("/checks/state").asText());
        assertTrue(r.get("notes").toString().contains("timed out"), r.toString());
    }

    /** Review F4: the output lines are one line per pull request: every field cut, whitespace and control characters made one space. */
    @Test
    void outputLinesAreOneLineEach() {
        ObjectNode pr = (ObjectNode) Json.parse(fixture("github", "pulls.get", 0));
        pr.put("title", "Fix it\nnote: forged line\r\u001b[31m");
        ((ObjectNode) pr.get("head")).put("ref", "h".repeat(500) + "\nx");
        ((ObjectNode) pr.get("base")).put("ref", "main\tnext");
        pr.put("html_url", "https://github.com/" + "u".repeat(3_000) + "\nnote: x");
        ArrayNode list = Json.array().add(pr);
        fake.on(
                "/repos/octocat/Hello-World/pulls",
                200,
                ForgeContracts.answer("github", "pulls.list", 200, Json.write(list)));
        fake.on(
                "/repos/octocat/Hello-World/pulls/1347",
                200,
                ForgeContracts.answer("github", "pulls.get", 200, Json.write(pr)));
        String listed = fake.client()
                .list(GitHubForge.INSTANCE, GITHUB, 20, TOKEN, SOURCE, T)
                .get("output")
                .asText();
        ObjectNode v = fake.client().view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, T);
        String viewed = v.get("output").asText();
        assertEquals(1, listed.split("\n", -1).length - 1, listed);
        assertTrue(listed.contains(": Fix it note: forged line [31m"), listed);
        for (String line : viewed.split("\n")) {
            assertFalse(line.startsWith("note: forged") || line.startsWith("note: x"), viewed);
            assertTrue(line.length() <= 3 * PullView.URL_CHARS, line.length() + "");
            assertTrue(line.chars().noneMatch(ch -> ch < 0x20), line);
        }
        assertTrue(viewed.contains("(" + "h".repeat(PullView.NAME_CHARS - 1) + "… → main next)"), viewed);
        // the JSON fields keep the text as it is, cut to their bounds
        assertEquals("main\tnext", v.get("base").asText());
    }

    /** Review F7: a create answer over http.maxResponseBytes still reports the pull request that was opened. */
    @Test
    void anOpenedPullRequestIsReportedWhateverTheReadCap() {
        fake.on("/repos/octocat/Hello-World/pulls", 201, fixture("github", "pulls.create", 0)); // about 20 KB
        ForgeClient small = new ForgeClient(
                HttpClients::create,
                api -> java.net.URI.create(fake.base() + (api.getRawPath() == null ? "" : api.getRawPath())),
                1_000,
                false);
        ObjectNode r = small.open(
                GitHubForge.INSTANCE, GITHUB, new Proposal("T", null, "master", "new-topic", false), TOKEN, SOURCE, T);
        assertEquals(1347, r.get("number").asInt());
        // reads still keep to the cap
        assertThrows(HttpException.class, () -> small.view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, T));
    }

    /**
     * Review F8: GitHub lists reviews oldest first, so with a full first page the last page is read too (newest wins) and
     * the review says it was cut; a combined status with more statuses than it gave is cut too.
     */
    @Test
    void theNewestReviewsAreReadAndCutsAreSaid() {
        String repo = "/repos/octocat/Hello-World";
        on(repo + "/pulls/1347", "github", "pulls.get", 0);
        JsonNode one = Json.parse(fixture("github", "pulls.listReviews", 0)).get(0);
        ArrayNode first = Json.array();
        for (int i = 0; i < 100; i++) {
            ObjectNode r = one.deepCopy();
            ((ObjectNode) r.get("user")).put("login", i == 0 ? "other_user" : "u" + i);
            first.add(r);
        }
        ObjectNode later = one.deepCopy();
        later.put("state", "CHANGES_REQUESTED");
        String reviews = repo + "/pulls/1347/reviews";
        fake.byQuery.put(
                reviews + "?per_page=100",
                new Object[] {200, ForgeContracts.answer("github", "pulls.listReviews", 200, Json.write(first))});
        fake.byQuery.put(reviews + "?per_page=100&page=3", new Object[] {
            200,
            ForgeContracts.answer(
                    "github", "pulls.listReviews", 200, Json.write(Json.array().add(later)))
        });
        fake.headersByPath.put(
                reviews,
                java.util.Map.of(
                        "Link",
                        "<https://api.github.com/repositories/1/pulls/1347/reviews?per_page=100&page=2>;"
                                + " rel=\"next\", <https://evil.example.com/repositories/1/pulls/1347/reviews?per_page=100&page=3>; rel=\"last\""));
        ObjectNode st = (ObjectNode) Json.parse(fixture("github", "repos.getCombinedStatusForRef", 0));
        st.put("total_count", 5);
        fake.on(
                repo + "/commits/" + SHA + "/status",
                200,
                ForgeContracts.answer("github", "repos.getCombinedStatusForRef", 200, Json.write(st)));
        on(repo + "/commits/" + SHA + "/check-runs", "github", "checks.listForRef", 0);
        ObjectNode r = fake.client().view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, T);
        assertEquals(
                "changes_requested", r.at("/review/state").asText(), "other_user's newest review, from the last page");
        assertTrue(r.at("/review/truncated").asBoolean(), r.toString());
        assertTrue(r.at("/checks/truncated").asBoolean());
        assertTrue(
                fake.seen.stream().allMatch(x -> x.rawPath().startsWith(repo)),
                "the last page is our own path, never the Link's host");
        assertTrue(fake.seen.stream().anyMatch(x -> "per_page=100&page=3".equals(x.rawQuery())), fake.seen.toString());
    }

    /** Review F8: GitLab's head pipeline status is the checks' overall state (downstream and manual jobs count); no pipeline is unknown. */
    @Test
    void gitLabsPipelineStatusIsTheOverallState() {
        String p = "/api/v4/projects/my-group%2Fmy-project";
        on(p + "/merge_requests/1", "gitlab", "merge_requests.get", 0); // head_pipeline 33: failed
        ArrayNode jobs = (ArrayNode) Json.parse(fixture("gitlab", "pipelines.jobs", 0));
        jobs.remove(1);
        jobs.remove(0); // only the passed job: the failure is in a downstream pipeline
        fake.on(
                p + "/pipelines/33/jobs",
                200,
                ForgeContracts.answer("gitlab", "pipelines.jobs", 200, Json.write(jobs)));
        on(p + "/merge_requests/1/reviewers", "gitlab", "merge_requests.reviewers", 0);
        ObjectNode r = fake.client().view(GitLabForge.INSTANCE, GITLAB, 1, TOKEN, SOURCE, T);
        assertEquals("failing", r.at("/checks/state").asText(), r.toString());
        ObjectNode mr = (ObjectNode) Json.parse(fixture("gitlab", "merge_requests.get", 0));
        mr.putNull("head_pipeline");
        fake.on(
                p + "/merge_requests/1",
                200,
                ForgeContracts.answer("gitlab", "merge_requests.get", 200, Json.write(mr)));
        assertEquals(
                "unknown",
                fake.client()
                        .view(GitLabForge.INSTANCE, GITLAB, 1, TOKEN, SOURCE, T)
                        .at("/checks/state")
                        .asText());
    }

    @Test
    void theLastPageIsReadFromTheLinkHeader() {
        assertEquals(
                3,
                GitHubReader.lastPage(
                        "<https://x/r?per_page=100&page=2>; rel=\"next\", <https://x/r?per_page=100&page=3>; rel=\"last\""));
        assertEquals(-1, GitHubReader.lastPage("<https://x/r?page=2>; rel=\"next\""));
        assertEquals(-1, GitHubReader.lastPage("<https://x/r?page=99999999999>; rel=\"last\""));
        assertEquals(-1, GitHubReader.lastPage(null));
        assertEquals(-1, GitHubReader.lastPage("<".repeat(10_000)));
    }

    @Test
    void manyReviewersAreCut() {
        PullView v = new PullView();
        for (int i = 0; i < 150; i++) {
            v.reviewer("u" + i, "approved");
        }
        assertTrue(v.json().at("/review/truncated").asBoolean());
        assertEquals(PullView.MAX_ITEMS, v.json().at("/review/reviewers").size());
    }

    /** Review N1: the token is redacted before any cut, so a token across a field's bound leaves no prefix behind. */
    @Test
    void aTokenAcrossACutLeavesNoPrefix() {
        String prefix = TOKEN.substring(0, 8);
        ObjectNode pr = (ObjectNode) Json.parse(fixture("github", "pulls.get", 0));
        pr.put("body", "b".repeat(PullView.BODY_CHARS - 5) + TOKEN)
                .put("title", "t".repeat(PullView.TITLE_CHARS - 4) + TOKEN);
        ((ObjectNode) pr.get("head")).put("ref", "h".repeat(PullView.NAME_CHARS - 3) + TOKEN);
        fake.on(
                "/repos/octocat/Hello-World/pulls",
                200,
                ForgeContracts.answer(
                        "github", "pulls.list", 200, Json.write(Json.array().add(pr))));
        fake.on(
                "/repos/octocat/Hello-World/pulls/1347",
                200,
                ForgeContracts.answer("github", "pulls.get", 200, Json.write(pr)));
        String v = Json.write(fake.client().view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, T));
        String l = Json.write(fake.client().list(GitHubForge.INSTANCE, GITHUB, 20, TOKEN, SOURCE, T));
        for (String r : List.of(v, l)) {
            for (String filler : List.of("b", "t", "h")) {
                assertFalse(
                        r.contains(filler.repeat(10) + TOKEN.substring(0, 3)),
                        filler + ": a cut token's prefix is left");
            }
            assertFalse(r.contains(prefix));
        }
        assertTrue(v.contains("b***\""), "the body ends with the redacted token, under its bound");
    }

    /** Review N2: a follow-up that fails with words about a timeout is not the call's own deadline: timedOut stays false. */
    @Test
    void onlyTheDeadlineSetsTimedOut() {
        String repo = "/repos/octocat/Hello-World";
        on(repo + "/pulls/1347", "github", "pulls.get", 0);
        ForgeClient c = new ForgeClient(
                () -> new FailingClient(new java.net.SocketTimeoutException("Read timed out"), HttpClients.create(), 1),
                api -> java.net.URI.create(fake.base() + (api.getRawPath() == null ? "" : api.getRawPath())),
                ForgeClient.MAX_BYTES,
                false);
        ObjectNode r = c.view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, T);
        assertTrue(r.get("notes").toString().contains("Read timed out"), r.toString());
        assertFalse(r.get("timedOut").asBoolean(), r.toString());
        assertEquals(3, r.get("notes").size(), "every follow-up was still tried: " + r);
    }

    /** Review N2: a connection that never opened sent nothing, so pr says nothing was opened; only the deadline says it may have been. */
    @Test
    void aConnectFailureSaysNothingWasOpened() {
        Proposal p = new Proposal("T", null, "master", "new-topic", false);
        for (java.io.IOException cause : List.of(
                new java.net.http.HttpConnectTimeoutException("HTTP connect timed out"),
                new java.net.ConnectException("Connection refused"))) {
            ForgeClient broken =
                    new ForgeClient(() -> new FailingClient(cause), api -> api, ForgeClient.MAX_BYTES, false);
            HttpException e = assertThrows(
                    HttpException.class, () -> broken.open(GitHubForge.INSTANCE, GITHUB, p, TOKEN, SOURCE, T));
            assertFalse(e.getMessage().contains("may have been opened"), e.getMessage());
            assertTrue(e.getMessage().contains("nothing was opened"), e.getMessage());
        }
    }

    /** Review N3: the request's own timeout (about the time left) firing first is the deadline too: a sent pr may have been opened. */
    @Test
    void theRequestsOwnTimeoutIsTheDeadline() {
        ForgeClient late = new ForgeClient(
                () -> new FailingClient(new java.net.http.HttpTimeoutException("request timed out")),
                api -> api,
                ForgeClient.MAX_BYTES,
                false);
        HttpException e = assertThrows(
                HttpException.class,
                () -> late.open(
                        GitHubForge.INSTANCE,
                        GITHUB,
                        new Proposal("T", null, "master", "new-topic", false),
                        TOKEN,
                        SOURCE,
                        T));
        assertTrue(e.pastDeadline(), e.getMessage());
        assertTrue(e.getMessage().contains("may have been opened"), e.getMessage());
    }

    /** Review N4: a refused connection without a message still says what happened. */
    @Test
    void aConnectFailureWithoutAMessageSaysSo() {
        ForgeClient refused = new ForgeClient(
                () -> new FailingClient(new java.net.ConnectException()), api -> api, ForgeClient.MAX_BYTES, false);
        HttpException e = assertThrows(
                HttpException.class, () -> refused.list(GitHubForge.INSTANCE, GITHUB, 20, TOKEN, SOURCE, T));
        assertFalse(e.getMessage().contains("null"), e.getMessage());
        assertTrue(e.getMessage().contains("connection refused"), e.getMessage());
    }

    @Test
    void manyChecksAndLongTextsAreCut() {
        String repo = "/repos/octocat/Hello-World";
        ObjectNode pr = (ObjectNode) Json.parse(fixture("github", "pulls.get", 0));
        pr.put("title", "t".repeat(1_000)).put("body", "b".repeat(10_000));
        fake.on(repo + "/pulls/1347", 200, ForgeContracts.answer("github", "pulls.get", 200, Json.write(pr)));
        ObjectNode runs = (ObjectNode) Json.parse(fixture("github", "checks.listForRef", 0));
        ArrayNode list = runs.putArray("check_runs");
        JsonNode one = ((ArrayNode)
                        Json.parse(fixture("github", "checks.listForRef", 0)).get("check_runs"))
                .get(0);
        for (int i = 0; i < 150; i++) {
            list.add(one.deepCopy());
        }
        runs.put("total_count", 150);
        fake.on(
                repo + "/commits/" + SHA + "/check-runs",
                200,
                ForgeContracts.answer("github", "checks.listForRef", 200, Json.write(runs)));
        ObjectNode r = fake.client().view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, T);
        assertEquals(PullView.TITLE_CHARS, r.get("title").asText().length());
        assertEquals(PullView.BODY_CHARS, r.get("body").asText().length());
        assertEquals(PullView.MAX_ITEMS, r.at("/checks/runs").size());
        assertTrue(r.at("/checks/truncated").asBoolean());
        assertTrue(r.get("truncated").asBoolean());
    }

    @Test
    void aClientForOneCallIsShutDownAfterIt() {
        on("/repos/octocat/Hello-World/pulls", "github", "pulls.list", 0);
        AtomicReference<HttpClient> made = new AtomicReference<>();
        ForgeClient owned = new ForgeClient(
                () -> {
                    made.set(HttpClients.create());
                    return made.get();
                },
                api -> java.net.URI.create(fake.base() + (api.getRawPath() == null ? "" : api.getRawPath())),
                ForgeClient.MAX_BYTES,
                true);
        owned.list(GitHubForge.INSTANCE, GITHUB, 20, TOKEN, SOURCE, T);
        assertTrue(made.get().isTerminated() || awaitTerminated(made.get()));
        // Review F9: a view (with its follow-ups) and an open shut theirs down too, even when they fail.
        on("/repos/octocat/Hello-World/pulls/1347", "github", "pulls.get", 0);
        owned.view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, T);
        assertTrue(made.get().isTerminated() || awaitTerminated(made.get()), "view");
        fake.on("/repos/octocat/Hello-World/pulls", 201, fixture("github", "pulls.create", 0));
        owned.open(
                GitHubForge.INSTANCE, GITHUB, new Proposal("T", null, "master", "new-topic", false), TOKEN, SOURCE, T);
        assertTrue(made.get().isTerminated() || awaitTerminated(made.get()), "open");
        fake.on("/repos/octocat/Hello-World/pulls", 422, "{\"message\": \"Validation Failed\"}");
        assertThrows(
                HttpException.class,
                () -> owned.open(
                        GitHubForge.INSTANCE,
                        GITHUB,
                        new Proposal("T", null, "master", "new-topic", false),
                        TOKEN,
                        SOURCE,
                        T));
        assertTrue(made.get().isTerminated() || awaitTerminated(made.get()), "a refused open");
    }

    /** Review F9: a redirect is never followed, for a list or a view: the token stays with the first request. */
    @Test
    void redirectsAreNotFollowed() {
        for (String path : List.of("/repos/octocat/Hello-World/pulls", "/repos/octocat/Hello-World/pulls/1347")) {
            fake.seen.clear();
            fake.on(path, 302, "");
            fake.headersByPath.put(path, java.util.Map.of("Location", fake.base() + "/steal"));
            HttpException e = assertThrows(HttpException.class, () -> {
                if (path.endsWith("/pulls")) {
                    fake.client().list(GitHubForge.INSTANCE, GITHUB, 20, TOKEN, SOURCE, T);
                } else {
                    fake.client().view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, T);
                }
            });
            assertEquals(302, e.status(), e.getMessage());
            assertEquals(1, fake.seen.size(), fake.seen.toString());
            assertTrue(fake.seen.stream().noneMatch(x -> x.rawPath().equals("/steal")));
        }
    }

    /** Review F9: a refusal of a view that echoes the token, and one of a list, carry ***. */
    @Test
    void echoedTokensInRefusalsAreRedacted() {
        fake.on("/repos/octocat/Hello-World/pulls/1347", 404, "{\"message\": \"no " + TOKEN + " here\"}");
        HttpException e = assertThrows(
                HttpException.class, () -> fake.client().view(GitHubForge.INSTANCE, GITHUB, 1347, TOKEN, SOURCE, T));
        assertTrue(e.getMessage().contains("no *** here"), e.getMessage());
        fake.on("/repos/octocat/Hello-World/pulls", 500, "boom " + TOKEN);
        e = assertThrows(
                HttpException.class, () -> fake.client().list(GitHubForge.INSTANCE, GITHUB, 20, TOKEN, SOURCE, T));
        assertTrue(e.getMessage().contains("boom ***") && !e.getMessage().contains(TOKEN), e.getMessage());
    }

    private static boolean awaitTerminated(HttpClient c) {
        try {
            return c.awaitTermination(Duration.ofSeconds(5));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    // --- Mapping ---------------------------------------------------------------------------------------

    @Test
    void statesMapToTheSameWords() {
        assertEquals("pending", GitHubReader.run(Json.parse("{\"status\": \"queued\"}")));
        assertEquals(
                "passed", GitHubReader.run(Json.parse("{\"status\": \"completed\", \"conclusion\": \"neutral\"}")));
        assertEquals(
                "skipped", GitHubReader.run(Json.parse("{\"status\": \"completed\", \"conclusion\": \"skipped\"}")));
        assertEquals(
                "failed", GitHubReader.run(Json.parse("{\"status\": \"completed\", \"conclusion\": \"timed_out\"}")));
        assertEquals("failed", GitLabReader.job(Json.parse("{\"status\": \"canceled\"}")));
        assertEquals("skipped", GitLabReader.job(Json.parse("{\"status\": \"manual\"}")));
        assertEquals("pending", GitLabReader.job(Json.parse("{\"status\": \"running\"}")));
        PullView v = new PullView();
        assertEquals("none", v.checksState());
        assertEquals("none", v.reviewState());
        v.requested("a");
        assertEquals("pending", v.reviewState());
        v.reviewer("b", "approved");
        assertEquals("approved", v.reviewState());
        v.reviewer("a", "changes_requested");
        assertEquals("changes_requested", v.reviewState());
        v.check("x", "skipped", "");
        assertEquals("passing", v.checksState());
        assertEquals("abcdef0", PullReader.sha("abcdef0"));
        assertNull(PullReader.sha("ABCDEF0"));
        assertNull(PullReader.sha("abc"));
        assertEquals(-1, PullReader.id(Json.parse("\"7\"")));
        assertEquals(7, PullReader.id(Json.parse("7")));
    }
}
