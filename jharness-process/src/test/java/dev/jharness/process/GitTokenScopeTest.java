package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.Workspace;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 134, security tests (AC-03, AC-04, AC-08): a token mapped to {@code HOST/OWNER/REPO} or {@code HOST/OWNER} is sent
 * only for requests to that repository or owner, over a real git, proxy and OS sandbox. Written before the code.
 */
class GitTokenScopeTest {

    static final String TA = "tok_repo_a_x_0123456789";
    static final String TY = "tok_owner_a_0123456789";
    static final String TH = "tok_host_0123456789";

    @TempDir
    Path tmp;

    Path ws;
    GitServer srv;
    EventBus bus;
    final List<Event> events = new CopyOnWriteArrayList<>();

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        bus = new EventBus("s-gittok");
        bus.subscribe(events::add);
        srv = new GitServer(tmp, ws, bus);
        assumeTrue(srv.sandbox.available(), "no OS sandbox here: " + srv.sandbox.reason());
        srv.repoTokens.put("/a/x.git", TA);
        srv.repoTokens.put("/a/y.git", TY);
        srv.repoTokens.put("/b/x.git", TH);
    }

    @AfterEach
    void tearDown() throws Exception {
        if (srv != null) {
            srv.close();
        }
    }

    private GitOperations ops(Path root, Map<String, String> tokens) {
        ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, srv.sandbox);
        Map<String, String> names = new java.util.HashMap<>();
        tokens.keySet()
                .forEach(k -> names.put(
                        k, "TOKEN_FOR_" + k.replaceAll("[^A-Za-z0-9]", "_").toUpperCase(java.util.Locale.ROOT)));
        return new GitOperations(
                runner,
                new Executable("git", srv.git),
                new Workspace(root),
                Duration.ofSeconds(60),
                Duration.ofMinutes(10),
                false,
                tokens,
                srv.caConfig(),
                names);
    }

    private static ObjectNode req(String json) {
        return Json.parseObject(json);
    }

    private String key(String path) {
        return srv.hostKey() + (path.isEmpty() ? "" : "/" + path);
    }

    /** Clones {@code path} (such as {@code a/x.git}) into {@code dir} and commits a file there, ready to push. */
    private Path cloneWithCommit(GitOperations top, String path, String dir) throws Exception {
        ProcessResult c = top.run(req("{\"op\":\"clone\",\"url\":\"" + srv.url(path) + "\",\"dir\":\"" + dir + "\"}"));
        assertEquals(0, c.exitCode(), c.output());
        Path repo = ws.resolve(dir);
        GitServer.sh(repo, srv.git.toString(), "config", "user.name", "Test");
        GitServer.sh(repo, srv.git.toString(), "config", "user.email", "test@example.invalid");
        Files.writeString(repo.resolve(dir + ".txt"), dir + "\n");
        GitServer.sh(repo, srv.git.toString(), "add", dir + ".txt");
        GitServer.sh(repo, srv.git.toString(), "commit", "-q", "-m", "add " + dir);
        return repo;
    }

    private static String basic(String token) {
        return "Basic " + GitOperations.basic(token);
    }

    /** Every request to the prefix carried exactly this Authorization. */
    private void onlySent(String prefix, String auth) {
        List<String> reqs = srv.requestsTo(prefix);
        assertFalse(reqs.isEmpty(), "no request to " + prefix);
        for (String r : reqs) {
            String sent = r.substring(r.indexOf(' ') + 1);
            assertEquals(auth, sent, prefix + " got " + sent + ", expected " + auth + ": " + reqs);
        }
    }

    private void neverSent(String prefix) {
        for (String r : srv.requestsTo(prefix)) {
            assertTrue(r.endsWith(" -"), "a token reached " + r);
        }
    }

    @Test
    void aRepositoryTokenGoesOnlyToThatRepository() throws Exception {
        Map<String, String> tokens = Map.of(key("a/x"), TA);
        GitOperations top = ops(ws, tokens);
        Path ax = cloneWithCommit(top, "a/x.git", "ax");
        Path ay = cloneWithCommit(top, "a/y.git", "ay");
        Path bx = cloneWithCommit(top, "b/x.git", "bx");
        ProcessResult pushAx = ops(ax, tokens).run(req("{\"op\":\"push\",\"ref\":\"main\"}"));
        assertEquals(0, pushAx.exitCode(), pushAx.output());
        assertNotEquals(
                0,
                ops(ay, tokens).run(req("{\"op\":\"push\",\"ref\":\"main\"}")).exitCode(),
                "a/y has no token");
        assertNotEquals(
                0,
                ops(bx, tokens).run(req("{\"op\":\"push\",\"ref\":\"main\"}")).exitCode(),
                "b/x has no token");
        onlySent("/a/x.git/", basic(TA));
        neverSent("/a/y.git/");
        neverSent("/b/x.git/");
        String all = events.toString();
        assertFalse(all.contains(TA) || all.contains(GitOperations.basic(TA)), "the token stays out of events");
    }

    @Test
    void theMostSpecificKeyWins() throws Exception {
        Map<String, String> tokens = Map.of(key("a/x"), TA, key("a"), TY, key(""), TH);
        GitOperations top = ops(ws, tokens);
        for (String[] r : List.of(new String[] {"a/x.git", "ax", TA}, new String[] {"a/y.git", "ay", TY}, new String[] {
            "b/x.git", "bx", TH
        })) {
            Path repo = cloneWithCommit(top, r[0], r[1]);
            ProcessResult push = ops(repo, tokens).run(req("{\"op\":\"push\",\"ref\":\"main\"}"));
            assertEquals(0, push.exitCode(), r[0] + ": " + push.output());
            onlySent("/" + r[0] + "/", basic(r[2]));
        }
    }

    @Test
    void aRemoteWithAUserNameOrPasswordIsRefused() throws Exception {
        Map<String, String> tokens = Map.of(key("a/x"), TA);
        Path ax = cloneWithCommit(ops(ws, tokens), "a/x.git", "ax");
        GitServer.sh(
                ax,
                srv.git.toString(),
                "remote",
                "set-url",
                "origin",
                "https://someone:pw-in-url-123@" + srv.hostKey() + "/a/x.git");
        GitOperations g = ops(ax, tokens);
        int before = srv.requests.size();
        for (String json : List.of("{\"op\":\"fetch\"}", "{\"op\":\"push\",\"ref\":\"main\"}", "{\"op\":\"pull\"}")) {
            OperationException e = assertThrows(OperationException.class, () -> g.run(req(json)), json);
            assertTrue(e.getMessage().contains("user name or password"), e.getMessage());
            assertFalse(e.getMessage().contains("pw-in-url-123"), e.getMessage());
            OperationException s =
                    assertThrows(OperationException.class, () -> g.summary(req(json), x -> false, null), json);
            assertFalse(s.getMessage().contains("pw-in-url-123"), s.getMessage());
        }
        assertEquals(before, srv.requests.size(), "git never connected");
    }

    @Test
    void anEncodedPathMatchesHostKeysOnly() throws Exception {
        Map<String, String> tokens = Map.of(key("a/x"), TA);
        Path ax = cloneWithCommit(ops(ws, tokens), "a/x.git", "ax");
        GitServer.sh(ax, srv.git.toString(), "remote", "set-url", "origin", srv.url("a/%78.git"));
        srv.requests.clear();
        ops(ax, tokens).run(req("{\"op\":\"push\",\"ref\":\"main\"}"));
        neverSent("/a/");
    }

    @Test
    void aRemoteChangedMidSessionUsesItsNewKey() throws Exception {
        Map<String, String> tokens = Map.of(key("a/x"), TA);
        Path ax = cloneWithCommit(ops(ws, tokens), "a/x.git", "ax");
        GitOperations g = ops(ax, tokens);
        assertEquals(0, g.run(req("{\"op\":\"push\",\"ref\":\"main\"}")).exitCode());
        GitServer.sh(ax, srv.git.toString(), "remote", "set-url", "origin", srv.url("b/x.git"));
        assertNotEquals(
                0, g.run(req("{\"op\":\"push\",\"ref\":\"main\"}")).exitCode(), "the same object, the new remote");
        neverSent("/b/x.git/");
    }

    @Test
    void otherRemotesAndSubmodulesGetNoOtherRepositorysToken() throws Exception {
        Map<String, String> tokens = Map.of(key("a/x"), TA);
        Path ax = cloneWithCommit(ops(ws, tokens), "a/x.git", "ax");
        GitServer.sh(ax, srv.git.toString(), "remote", "add", "upstream", srv.url("b/x.git"));
        ProcessResult f = ops(ax, tokens).run(req("{\"op\":\"fetch\",\"remote\":\"upstream\"}"));
        assertEquals(0, f.exitCode(), f.output());
        neverSent("/b/x.git/");

        // A submodule in a/x that points at b/x: a clone of a/x never fetches it, so b/x sees nothing.
        String head = GitServer.sh(ax, srv.git.toString(), "rev-parse", "HEAD").strip();
        Files.writeString(
                ax.resolve(".gitmodules"), "[submodule \"sub\"]\n\tpath = sub\n\turl = " + srv.url("b/x.git") + "\n");
        GitServer.sh(ax, srv.git.toString(), "add", ".gitmodules");
        GitServer.sh(ax, srv.git.toString(), "update-index", "--add", "--cacheinfo", "160000," + head + ",sub");
        GitServer.sh(ax, srv.git.toString(), "commit", "-q", "-m", "submodule");
        assertEquals(
                0,
                ops(ax, tokens).run(req("{\"op\":\"push\",\"ref\":\"main\"}")).exitCode());
        srv.requests.clear();
        assertEquals(
                0,
                ops(ws, tokens)
                        .run(req("{\"op\":\"clone\",\"url\":\"" + srv.url("a/x.git") + "\",\"dir\":\"again\"}"))
                        .exitCode());
        assertTrue(srv.requestsTo("/b/").isEmpty(), srv.requests.toString());
    }

    @Test
    void aRedirectNeverCarriesTheToken() throws Exception {
        Map<String, String> tokens = Map.of(key("moved/x"), TA, key("a/x"), TA);
        Path ax = cloneWithCommit(ops(ws, tokens), "a/x.git", "ax");
        srv.redirects.put("/moved/", "/b/");
        GitServer.sh(ax, srv.git.toString(), "remote", "set-url", "origin", srv.url("moved/x.git"));
        srv.requests.clear();
        assertNotEquals(
                0,
                ops(ax, tokens).run(req("{\"op\":\"push\",\"ref\":\"main\"}")).exitCode());
        assertTrue(srv.requestsTo("/b/").isEmpty(), "the redirect wasn't followed: " + srv.requests);
    }

    /** AC-05: a push with no token mapped says which key to add, where the secret goes, the permissions and the restart. */
    @Test
    void aMissingTokenSaysHowToMapOne() throws Exception {
        Map<String, String> tokens = Map.of(key("b"), TH);
        Path ax = cloneWithCommit(ops(ws, tokens), "a/x.git", "ax");
        GitOperations g = ops(ax, tokens);
        ObjectNode push = req("{\"op\":\"push\",\"ref\":\"main\"}");
        ProcessResult r = g.run(push);
        assertNotEquals(0, r.exitCode());
        assertTrue(r.output().contains("could not read Username"), r.output());
        GitOperations.CredentialHint h = g.credentialHint(push, r);
        assertNotNull(h, r.output());
        assertFalse(h.refused());
        assertNull(h.key());
        assertEquals(key("a/x"), h.target());
        String m = h.message();
        for (String part : List.of(
                "\"git\": {\"credentials\": {\"" + key("a/x") + "\": \"GIT_TOKEN\"}}",
                "~/.jharness/settings.json",
                "\"" + key("a") + "\"",
                "\"" + key("") + "\"",
                "~/.jharness/secrets (mode 0600)",
                "environment",
                "restart JHarness",
                "only at start",
                "Contents: read and write",
                "Pull requests: read and write",
                "not the agent")) {
            assertTrue(m.contains(part), part + " missing from: " + m);
        }
        assertTrue(h.notice().contains(key("a/x")) && h.notice().contains("restart"), h.notice());
        assertFalse((m + h.notice() + r.output()).contains(TH), "no token in the message");
        assertNull(g.credentialHint(req("{\"op\":\"status\"}"), r), "only network ops");
        assertNull(
                g.credentialHint(
                        push,
                        new ProcessResult(
                                1,
                                "error: failed to push some refs (non-fast-forward)",
                                false,
                                "error: failed to push some refs (non-fast-forward)",
                                false,
                                false,
                                5)),
                "other failures have no hint");
    }

    /** AC-05: a refused token names its secret and key, never the token itself. */
    @Test
    void aRefusedTokenNamesItsSecretNeverItsValue() throws Exception {
        String wrong = "tok_wrong_9876543210";
        Map<String, String> tokens = Map.of(key("a"), wrong);
        Path ax = cloneWithCommit(ops(ws, tokens), "a/x.git", "ax");
        GitOperations g = ops(ax, tokens);
        ObjectNode push = req("{\"op\":\"push\",\"ref\":\"main\"}");
        ProcessResult r = g.run(push);
        assertNotEquals(0, r.exitCode());
        GitOperations.CredentialHint h = g.credentialHint(push, r);
        assertNotNull(h, r.output());
        assertTrue(h.refused());
        assertEquals(key("a"), h.key());
        assertTrue(
                h.message().contains("TOKEN_FOR_GIT_TEST_" + srv.port() + "_A")
                        && h.message().contains("key \"" + key("a") + "\""),
                h.message());
        assertTrue(
                h.message().contains("restarts JHarness") && h.message().contains("Contents: read and write"),
                h.message());
        String all = h.message() + h.notice() + r.output() + events;
        assertFalse(all.contains(wrong) || all.contains(GitOperations.basic(wrong)), "the token never shows");
        assertTrue(GitOperations.toJson(r, h.message()).contains("\"hint\""));
        assertFalse(GitOperations.toJson(r).contains("\"hint\""));
    }
}
