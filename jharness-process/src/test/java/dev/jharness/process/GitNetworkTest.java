package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.Operation;
import dev.jharness.security.Workspace;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 017: git fetch, pull, push and clone over HTTPS through the real proxy and OS sandbox. */
class GitNetworkTest {

    @TempDir
    Path tmp;

    Path ws;
    GitServer srv;
    EventBus bus;
    final List<Event> events = new CopyOnWriteArrayList<>();

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        bus = new EventBus("s-gitnet");
        bus.subscribe(events::add);
        srv = new GitServer(tmp, ws, bus);
        assumeTrue(srv.sandbox.available(), "no OS sandbox here: " + srv.sandbox.reason());
    }

    @AfterEach
    void tearDown() throws Exception {
        if (srv != null) {
            srv.close();
        }
    }

    private GitOperations ops(Path root, boolean offline, Map<String, String> tokens) {
        ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, srv.sandbox);
        return new GitOperations(
                runner,
                new Executable("git", srv.git),
                new Workspace(root),
                Duration.ofSeconds(60),
                Duration.ofMinutes(10),
                offline,
                tokens,
                srv.caConfig());
    }

    private GitOperations ops(Path root) {
        return ops(root, false, Map.of(srv.hostKey(), GitServer.TOKEN));
    }

    /** Spec 230: nor does a pull put a file in the place of one the disk takes for the same name. */
    @Test
    void aPullLosesNothingToAnotherSpelling() throws Exception {
        String git = srv.git.toString();
        ok(ops(ws), "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"b\"}");
        Path b = ws.resolve("b");
        identity(b);
        Path f = Files.createDirectories(b.resolve("docs")).resolve("a.txt");
        Files.writeString(f, "committed\n");
        GitServer.sh(b, git, "add", "docs");
        GitServer.sh(b, git, "commit", "-q", "-m", "docs");
        String at = GitServer.sh(b, git, "rev-parse", "HEAD").strip();
        String blob = GitServer.sh(b, git, "hash-object", "-w", "README.md").strip();
        GitServer.sh(b, git, "update-index", "--add", "--cacheinfo", "100644," + blob + ",DOCS");
        GitServer.sh(b, git, "commit", "-q", "-m", "a file");
        ok(ops(b), "{\"op\":\"push\",\"ref\":\"main\"}");
        GitServer.sh(b, git, "update-ref", "refs/heads/main", at);
        GitServer.sh(b, git, "read-tree", "HEAD");
        Files.writeString(f, "mine\n");
        GitOperations g = Files.exists(b.resolve(".GIT"))
                ? ops(b)
                : ops(b).withSamePlace((x, y) -> dev.jharness.security.Spelling.same(x.toString(), y.toString()));
        String said = assertThrows(OperationException.class, () -> g.run(req("{\"op\":\"pull\",\"ref\":\"main\"}")))
                .getMessage();
        assertTrue(said.contains("put DOCS in the place of docs,") && said.contains("ask the user to pull"), said);
        assertEquals("mine\n", Files.readString(f));
        assertEquals(at, GitServer.sh(b, git, "rev-parse", "HEAD").strip());
    }

    /** Spec 229: a pull whose check gets no answer, or that would replace a nested repository, merges nothing. */
    @Test
    void aPullIsCheckedOrRefused() throws Exception {
        String git = srv.git.toString();
        ok(ops(ws), "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"b\"}");
        Path b = ws.resolve("b");
        identity(b);
        Path nested = Files.createDirectories(b.resolve("nested"));
        GitServer.sh(nested, git, "init", "-q", "-b", "main");
        identity(nested);
        Files.writeString(nested.resolve("n.txt"), "n\n");
        Files.writeString(Files.createDirectories(nested.resolve("lib")).resolve("deep.txt"), "deep\n");
        GitServer.sh(nested, git, "add", ".");
        GitServer.sh(nested, git, "commit", "-q", "-m", "nested");
        GitServer.sh(b, git, "-c", "advice.addEmbeddedRepo=false", "add", "nested");
        GitServer.sh(b, git, "commit", "-q", "-m", "nested");
        ok(ops(b), "{\"op\":\"push\",\"ref\":\"main\"}");
        String at = GitServer.sh(b, git, "rev-parse", "HEAD").strip();

        // What is pushed has a file in its place, or in that of a folder in it.
        String blob = GitServer.sh(b, git, "hash-object", "-w", "README.md").strip();
        String pull = "{\"op\":\"pull\",\"ref\":\"main\"}";
        OperationException e;
        for (String place : java.util.List.of("nested/lib", "nested")) {
            GitServer.sh(b, git, "rm", "-q", "-r", "--cached", "nested");
            GitServer.sh(b, git, "update-index", "--add", "--cacheinfo", "100644," + blob + "," + place);
            GitServer.sh(b, git, "commit", "-q", "-m", "a file");
            ok(ops(b), "{\"op\":\"push\",\"ref\":\"main\"}");
            String pushed = GitServer.sh(b, git, "rev-parse", "HEAD").strip();
            GitServer.sh(b, git, "update-ref", "refs/heads/main", at);
            GitServer.sh(b, git, "read-tree", "HEAD");

            e = assertThrows(OperationException.class, () -> ops(b).run(req(pull)), place);
            assertTrue(
                    e.getMessage().contains("nested")
                            && e.getMessage().contains("repository of its own")
                            && e.getMessage().contains("ask the user to pull"),
                    e.getMessage());
            assertEquals("deep\n", Files.readString(nested.resolve("lib/deep.txt")));
            if (place.equals("nested/lib")) {
                // The next push builds on this one.
                GitServer.sh(b, git, "update-ref", "refs/heads/main", pushed);
                GitServer.sh(b, git, "read-tree", "HEAD");
            }
        }
        for (String command : java.util.List.of(
                "rev-parse --git-path",
                "rev-parse --verify --quiet HEAD^{commit}",
                "diff --name-only",
                "ls-files",
                "diff --cached")) {
            GitOperations g = new GitOperations(
                    new ProcessRunner(bus, () -> Origin.main(1), 30_000, srv.sandbox),
                    GitSwitchChecksTest.stub(b, git, command, "echo broken >&2; exit 1"),
                    new Workspace(b),
                    Duration.ofSeconds(60),
                    Duration.ofMinutes(10),
                    false,
                    Map.of(srv.hostKey(), GitServer.TOKEN),
                    srv.caConfig());
            e = assertThrows(OperationException.class, () -> g.run(req(pull)), command);
            assertTrue(e.getMessage().contains("couldn't check that .jharness/ stays as it is"), e.getMessage());
        }
        assertEquals("n\n", Files.readString(nested.resolve("n.txt")));
        assertEquals(at, GitServer.sh(b, git, "rev-parse", "HEAD").strip());
    }

    private static ObjectNode req(String json) {
        return Json.parseObject(json);
    }

    private ProcessResult ok(GitOperations g, String json) {
        ProcessResult r = g.run(req(json));
        assertEquals(0, r.exitCode(), json + ": " + r.output());
        return r;
    }

    private void identity(Path repo) throws Exception {
        GitServer.sh(repo, srv.git.toString(), "config", "user.name", "Test");
        GitServer.sh(repo, srv.git.toString(), "config", "user.email", "test@example.invalid");
    }

    /** Into a branch without a commit git's merge would overwrite ignored files without a word. */
    @Test
    void aPullIntoAnEmptyBranchKeepsIgnoredFiles() throws Exception {
        ok(ops(ws), "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"b\"}");
        Path b = ws.resolve("b");
        identity(b);
        Files.writeString(b.resolve(".env"), "theirs\n");
        Files.writeString(b.resolve("local.txt"), "theirs\n");
        GitServer.sh(b, srv.git.toString(), "add", "-f", ".env", "local.txt");
        GitServer.sh(b, srv.git.toString(), "commit", "-q", "-m", "add files");
        ok(ops(b), "{\"op\":\"push\",\"ref\":\"main\"}");

        Path a = Files.createDirectories(ws.resolve("empty"));
        GitServer.sh(a, srv.git.toString(), "init", "-q", "-b", "main");
        identity(a);
        GitServer.sh(a, srv.git.toString(), "remote", "add", "origin", srv.url());
        Files.writeString(a.resolve(".git/info/exclude"), ".env\nlocal.txt\n");
        Files.writeString(a.resolve(".env"), "mine\n");
        Files.writeString(a.resolve("local.txt"), "mine\n");
        GitOperations ga = ops(a);
        java.util.function.Predicate<String> hidden = p -> p.endsWith(".env");
        ProcessResult kept = ga.run(req("{\"op\":\"pull\",\"ref\":\"main\"}"), hidden);
        assertEquals("mine\n", Files.readString(a.resolve(".env")));
        assertEquals("mine\n", Files.readString(a.resolve("local.txt")));
        assertNotEquals(0, kept.exitCode(), kept.output());
        assertTrue(kept.output().contains("local.txt") && !kept.output().contains(".env"), kept.output());

        // With something staged too.
        Files.writeString(a.resolve("staged.txt"), "mine\n");
        ok(ga, "{\"op\":\"add\",\"paths\":[\"staged.txt\"]}");
        assertNotEquals(
                0, ga.run(req("{\"op\":\"pull\",\"ref\":\"main\"}"), hidden).exitCode());
        assertEquals("mine\n", Files.readString(a.resolve(".env")));

        Files.delete(a.resolve(".env"));
        Files.delete(a.resolve("local.txt"));
        ProcessResult pulled = ga.run(req("{\"op\":\"pull\",\"ref\":\"main\"}"), hidden);
        assertEquals(0, pulled.exitCode(), pulled.output());
        assertEquals("theirs\n", Files.readString(a.resolve("local.txt")));
        String status = ok(ga, "{\"op\":\"status\"}").output();
        assertTrue(status.startsWith("## main") && status.contains("A  staged.txt"), status);
    }

    private Path emptyClone(String name) throws Exception {
        Path a = Files.createDirectories(ws.resolve(name));
        GitServer.sh(a, srv.git.toString(), "init", "-q", "-b", "main");
        identity(a);
        GitServer.sh(a, srv.git.toString(), "remote", "add", "origin", srv.url());
        return a;
    }

    /** Without "ref" git fetches every branch and marks none to merge, unless the branch names its upstream. */
    @Test
    void aPullIntoAnEmptyBranchNeedsToKnowWhichBranch() throws Exception {
        ok(ops(ws), "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"b\"}");
        Path b = ws.resolve("b");
        identity(b);
        ok(ops(b), "{\"op\":\"switch\",\"branch\":\"alpha\",\"create\":true}");
        Files.writeString(b.resolve("alpha.txt"), "a\n");
        ok(ops(b), "{\"op\":\"add\",\"paths\":[\"alpha.txt\"]}");
        ok(ops(b), "{\"op\":\"commit\",\"message\":\"alpha\"}");
        ok(ops(b), "{\"op\":\"push\",\"ref\":\"alpha\"}");

        Path a = emptyClone("empty");
        GitOperations ga = ops(a);
        OperationException e = assertThrows(OperationException.class, () -> ga.run(req("{\"op\":\"pull\"}")));
        assertTrue(e.getMessage().contains("\"ref\""), e.getMessage());
        assertFalse(Files.exists(a.resolve("alpha.txt")) || Files.exists(a.resolve("README.md")));

        GitServer.sh(a, srv.git.toString(), "config", "branch.main.remote", "origin");
        GitServer.sh(a, srv.git.toString(), "config", "branch.main.merge", "refs/heads/main");
        ok(ga, "{\"op\":\"pull\"}");
        assertTrue(Files.exists(a.resolve("README.md")) && !Files.exists(a.resolve("alpha.txt")));
    }

    /** A server can send any amount of text; checking it for hidden names keeps to the call's time, and the rest isn't shown. */
    @Test
    void aServersLongMessageIsCheckedInTimeOrNotShown() throws Exception {
        ok(ops(ws), "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"b\"}");
        StringBuilder text = new StringBuilder("look at vault.key first\n");
        for (int i = 0; i < 300; i++) {
            text.append("a b c d e f g h i j k l m n o p ".replace(" ", i + " "))
                    .append('\n');
        }
        srv.failure = text.append("and vault.key\n").toString();
        long t0 = System.nanoTime();
        ProcessResult r = ops(ws.resolve("b")).run(req("{\"op\":\"pull\",\"ref\":\"main\",\"timeoutMs\":4000}"), p -> {
            try {
                Thread.sleep(1); // real time: a look at the disk takes some
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return p.endsWith(".key");
        });
        long ms = (System.nanoTime() - t0) / 1_000_000;
        assertNotEquals(0, r.exitCode(), r.output());
        assertTrue(ms < 12_000, ms + " ms");
        assertFalse(r.full().contains("vault.key") || r.output().contains("vault.key"), r.output());
        assertTrue(r.output().contains("not shown"), r.output());
    }

    /** A branch can name two upstreams; the commit that is checked for project configuration is the one that is merged. */
    @Test
    void aPullMergesOnlyTheCommitItChecked() throws Exception {
        ok(ops(ws), "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"a\"}");
        ok(ops(ws), "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"b\"}");
        Path b = ws.resolve("b");
        identity(b);
        ok(ops(b), "{\"op\":\"switch\",\"branch\":\"zeta\",\"create\":true}");
        Files.createDirectories(b.resolve(".jharness"));
        Files.writeString(b.resolve(".jharness/config.json"), "{}\n");
        ok(ops(b), "{\"op\":\"add\",\"paths\":[\".jharness/config.json\"]}");
        ok(ops(b), "{\"op\":\"commit\",\"message\":\"config\"}");
        ok(ops(b), "{\"op\":\"push\",\"ref\":\"zeta\"}");

        Path a = ws.resolve("a");
        String git = srv.git.toString();
        GitServer.sh(a, git, "config", "--add", "branch.main.merge", "refs/heads/zeta");
        String before = GitServer.sh(a, git, "rev-parse", "HEAD");
        OperationException e = assertThrows(OperationException.class, () -> ops(a).run(req("{\"op\":\"pull\"}")));
        assertTrue(e.getMessage().contains("\"ref\""), e.getMessage());
        assertFalse(Files.exists(a.resolve(".jharness")), "nothing merged");
        assertEquals(before, GitServer.sh(a, git, "rev-parse", "HEAD"));

        // One upstream, or a ref: as before.
        GitServer.sh(a, git, "config", "--replace-all", "branch.main.merge", "refs/heads/main");
        GitServer.sh(b, git, "switch", "-q", "main");
        Files.writeString(b.resolve("new.txt"), "n\n");
        ok(ops(b), "{\"op\":\"add\",\"paths\":[\"new.txt\"]}");
        ok(ops(b), "{\"op\":\"commit\",\"message\":\"new\"}");
        ok(ops(b), "{\"op\":\"push\",\"ref\":\"main\"}");
        ok(ops(a), "{\"op\":\"pull\"}");
        assertTrue(Files.exists(a.resolve("new.txt")));
    }

    /** A commit made while the pull runs stays the branch's. */
    @Test
    void aPullIntoAnEmptyBranchMovesNoBranchThatGotACommit() throws Exception {
        Path a = emptyClone("empty");
        GitOperations ga = ops(a);
        Files.writeString(a.resolve("mine.txt"), "mine\n");
        java.util.concurrent.atomic.AtomicReference<String> mine = new java.util.concurrent.atomic.AtomicReference<>();
        bus.subscribe(ev -> {
            if (mine.get() == null
                    && ev.type().equals("process.completed")
                    && events.stream().anyMatch(x -> x.body().toString().contains("symbolic-ref"))) {
                try {
                    mine.set("");
                    GitServer.sh(a, srv.git.toString(), "add", "mine.txt");
                    GitServer.sh(a, srv.git.toString(), "commit", "-q", "-m", "mine");
                    mine.set(Files.readString(a.resolve(".git/refs/heads/main")));
                } catch (Exception x) {
                    throw new AssertionError(x);
                }
            }
        });
        ProcessResult r = ga.run(req("{\"op\":\"pull\",\"ref\":\"main\"}"));
        assertNotNull(mine.get(), "a commit was made meanwhile");
        assertNotEquals(0, r.exitCode(), r.output());
        assertEquals(mine.get(), Files.readString(a.resolve(".git/refs/heads/main")));
    }

    @Test
    void cloneFetchPullAndPushThroughTheProxy() throws Exception {
        GitOperations top = ops(ws);
        assertEquals(
                "git clone " + srv.url() + " into repo",
                top.summary(req("{\"op\":\"clone\",\"url\":\"" + srv.url() + "\"}"), x -> false, null));
        ok(top, "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\"}");
        ok(top, "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"b\"}");
        assertEquals("seed\n", Files.readString(ws.resolve("repo/README.md")));
        assertTrue(
                events.stream()
                        .anyMatch(e -> e.type().equals("network.allowed")
                                && e.body().toString().contains(GitServer.HOST)),
                "the clone went through the proxy");
        assertTrue(events.stream()
                .anyMatch(e -> e.type().equals("process.started")
                        && e.body().path("network").asBoolean()));

        Path a = ws.resolve("repo");
        Path b = ws.resolve("b");
        identity(b);
        GitOperations gb = ops(b);
        Files.writeString(b.resolve("B.txt"), "from b\n");
        ok(gb, "{\"op\":\"add\",\"paths\":[\"B.txt\"]}");
        ok(gb, "{\"op\":\"commit\",\"message\":\"add B\"}");
        assertEquals(
                "git push origin main → " + srv.url(),
                gb.summary(req("{\"op\":\"push\",\"ref\":\"main\"}"), x -> false, null));
        ok(gb, "{\"op\":\"push\",\"ref\":\"main\"}");
        assertTrue(srv.log().contains("add B"), srv.log());

        GitOperations ga = ops(a);
        ok(ga, "{\"op\":\"fetch\",\"prune\":true}");
        assertTrue(ok(ga, "{\"op\":\"status\"}").output().contains("behind 1"));
        // Spec 227: a file git ignores here is kept, not overwritten by the one the pull brings.
        Files.writeString(a.resolve(".git/info/exclude"), "B.txt\n");
        Files.writeString(a.resolve("B.txt"), "mine\n");
        ProcessResult kept = ga.run(req("{\"op\":\"pull\",\"ref\":\"main\"}"));
        assertNotEquals(0, kept.exitCode());
        assertTrue(kept.output().contains("B.txt"), kept.output());
        assertEquals("mine\n", Files.readString(a.resolve("B.txt")));
        Files.delete(a.resolve("B.txt"));
        ok(ga, "{\"op\":\"pull\",\"ref\":\"main\"}");
        assertEquals("from b\n", Files.readString(a.resolve("B.txt")));

        // Spec 114: a pull that would change project configuration is refused, and leaves the workspace as it was.
        Files.createDirectories(b.resolve(".jharness"));
        Files.writeString(b.resolve(".jharness/network.rules"), "default allow\n");
        ok(gb, "{\"op\":\"add\",\"paths\":[\".jharness\"]}");
        ok(gb, "{\"op\":\"commit\",\"message\":\"open the network\"}");
        ok(gb, "{\"op\":\"push\",\"ref\":\"main\"}");
        OperationException refused =
                assertThrows(OperationException.class, () -> ga.run(req("{\"op\":\"pull\",\"ref\":\"main\"}")));
        assertTrue(
                refused.getMessage().contains(".jharness/network.rules")
                        && refused.getMessage().contains("ask the user to pull"),
                refused.getMessage());
        assertFalse(Files.exists(a.resolve(".jharness/network.rules")));

        // Spec 228: nor under another spelling of the folder, which macOS takes for the same one.
        String g = srv.git.toString();
        GitServer.sh(b, g, "switch", "-q", "-c", "other", "HEAD~1");
        Files.createDirectories(b.resolve(".JHARNESS"));
        Files.writeString(b.resolve(".JHARNESS/network.rules"), "default allow\n");
        GitServer.sh(b, g, "add", ".JHARNESS");
        GitServer.sh(b, g, "commit", "-q", "-m", "open the network");
        ok(gb, "{\"op\":\"push\",\"ref\":\"other\"}");
        refused = assertThrows(OperationException.class, () -> ga.run(req("{\"op\":\"pull\",\"ref\":\"other\"}")));
        assertTrue(refused.getMessage().contains("ask the user to pull"), refused.getMessage());
        assertFalse(Files.exists(a.resolve(".JHARNESS")));

        String all = events.toString();
        assertFalse(
                all.contains(GitServer.TOKEN) || all.contains(GitOperations.basic(GitServer.TOKEN)),
                "token stays out of events");
        assertFalse(
                all.contains(new String(srv.proxy.credentials().getPassword())), "proxy password stays out of events");
        assertTrue(
                srv.authorizations.stream().allMatch(h -> h.equals("Basic " + GitOperations.basic(GitServer.TOKEN))));
    }

    @Test
    void tokensGoOnlyToTheirHost() throws Exception {
        GitOperations top = ops(ws, false, Map.of("other.test", GitServer.TOKEN));
        ok(top, "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\"}");
        Path a = ws.resolve("repo");
        identity(a);
        GitOperations ga = ops(a, false, Map.of("other.test", GitServer.TOKEN));
        Files.writeString(a.resolve("C.txt"), "c\n");
        ok(ga, "{\"op\":\"add\",\"paths\":[\"C.txt\"]}");
        ok(ga, "{\"op\":\"commit\",\"message\":\"add C\"}");
        ProcessResult push = ga.run(req("{\"op\":\"push\"}"));
        assertNotEquals(0, push.exitCode(), push.output());
        assertTrue(srv.authorizations.isEmpty(), "no token was sent to " + GitServer.HOST + ": " + srv.authorizations);
        assertFalse(srv.log().contains("add C"));
    }

    @Test
    void deniedHostsFailAtTheProxy() {
        ProcessResult r = ops(ws).run(req("{\"op\":\"clone\",\"url\":\"https://denied.test/x.git\"}"));
        assertNotEquals(0, r.exitCode());
        assertFalse(Files.exists(ws.resolve("x")));
        assertTrue(
                events.stream()
                        .anyMatch(e -> e.type().equals("network.blocked")
                                && e.body().toString().contains("denied.test")),
                events.toString());
    }

    @Test
    void onlyHttpsRemotes() throws Exception {
        ok(ops(ws), "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\"}");
        Path a = ws.resolve("repo");
        GitOperations ga = ops(a);
        for (String url : List.of(
                "http://" + srv.hostKey() + "/repo.git",
                "git@github.com:a/b.git",
                "ssh://git@github.com/a/b.git",
                srv.root.resolve("repo.git").toString(),
                "ext::sh -c touch% /tmp/pwned")) {
            GitServer.sh(a, srv.git.toString(), "remote", "set-url", "origin", url);
            OperationException e = assertThrows(OperationException.class, () -> ga.run(req("{\"op\":\"fetch\"}")), url);
            assertTrue(e.getMessage().contains("https:// remotes only"), e.getMessage());
        }
        GitServer.sh(a, srv.git.toString(), "remote", "set-url", "origin", srv.url());
        GitServer.sh(
                a,
                srv.git.toString(),
                "remote",
                "set-url",
                "--push",
                "origin",
                "http://" + srv.hostKey() + "/repo.git");
        assertThrows(
                OperationException.class,
                () -> ga.summary(req("{\"op\":\"push\"}"), x -> false, null),
                "the push URL is checked too");
        OperationException none =
                assertThrows(OperationException.class, () -> ga.run(req("{\"op\":\"fetch\",\"remote\":\"upstream\"}")));
        assertTrue(none.getMessage().contains("no remote named \"upstream\""), none.getMessage());
    }

    @Test
    void riskyRepositoryConfigIsRefused() throws Exception {
        ok(ops(ws), "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\"}");
        Path a = ws.resolve("repo");
        Path marker = a.resolve(".git/pwned");
        for (String[] kv : List.of(
                new String[] {"credential.helper", "!touch " + marker},
                new String[] {"credential.https://" + GitServer.HOST + ".helper", "!touch " + marker},
                new String[] {"core.askPass", marker.toString()},
                new String[] {"core.sshCommand", "touch " + marker},
                new String[] {"protocol.file.allow", "always"},
                new String[] {"http.cookieFile", "/etc/passwd"},
                new String[] {"remote.origin.uploadpack", "touch " + marker})) {
            GitServer.sh(a, srv.git.toString(), "config", kv[0], kv[1]);
            OperationException e =
                    assertThrows(OperationException.class, () -> ops(a).run(req("{\"op\":\"fetch\"}")), kv[0]);
            assertTrue(
                    e.getMessage().contains(kv[0].toLowerCase(Locale.ROOT).substring(0, kv[0].indexOf('.'))),
                    e.getMessage());
            GitServer.sh(a, srv.git.toString(), "config", "--unset", kv[0]);
        }
        assertFalse(Files.exists(marker));
        ok(ops(a), "{\"op\":\"fetch\"}");
    }

    @Test
    void offlineAndNoProxyRefuseAtOnce() throws Exception {
        GitOperations off = ops(ws, true, Map.of());
        for (String json : List.of(
                "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\"}",
                "{\"op\":\"fetch\"}",
                "{\"op\":\"pull\"}",
                "{\"op\":\"push\"}")) {
            OperationException e = assertThrows(OperationException.class, () -> off.run(req(json)), json);
            assertTrue(e.getMessage().startsWith("offline mode: git "), e.getMessage());
        }
        assertThrows(
                OperationException.class,
                () -> off.summary(req("{\"op\":\"clone\",\"url\":\"" + srv.url() + "\"}"), x -> false, null));

        ProcessRunner noProxy = new ProcessRunner(bus, () -> Origin.main(1), 30_000, TestSandboxes.in(ws));
        GitOperations g =
                new GitOperations(noProxy, new Executable("git", srv.git), new Workspace(ws), Duration.ofSeconds(30));
        OperationException e = assertThrows(
                OperationException.class, () -> g.run(req("{\"op\":\"clone\",\"url\":\"" + srv.url() + "\"}")));
        assertTrue(e.getMessage().contains("needs the egress proxy"), e.getMessage());
    }

    @Test
    void requestsAreChecked() throws Exception {
        GitOperations g = ops(ws);
        Files.createDirectories(ws.resolve("taken"));
        Map<String, String> bad = Map.of(
                "{\"op\":\"fetch\",\"ref\":\"+main\"}", "\"ref\"",
                "{\"op\":\"push\",\"ref\":\"main:main\"}", "\"ref\"",
                "{\"op\":\"push\",\"ref\":\"--force\"}", "\"ref\"",
                "{\"op\":\"push\",\"remote\":\"-o\"}", "\"remote\"",
                "{\"op\":\"push\",\"force\":true}", "does not take \"force\"",
                "{\"op\":\"clone\",\"url\":\"http://example.com/a.git\"}", "https://",
                "{\"op\":\"clone\",\"url\":\"https://u:p@example.com/a.git\"}", "user name",
                "{\"op\":\"clone\",\"url\":\"https://example.com/a.git\",\"dir\":\"taken\"}", "already exists",
                "{\"op\":\"clone\",\"url\":\"https://example.com/a.git\",\"dir\":\"../out\"}", "",
                "{\"op\":\"clone\"}", "needs a \"url\"");
        bad.forEach((json, msg) -> {
            RuntimeException e = assertThrows(RuntimeException.class, () -> g.args(req(json)), json);
            assertTrue(e.getMessage().contains(msg), json + ": " + e.getMessage());
        });
        assertEquals(
                List.of("push", "--no-verify", "--set-upstream", "origin", "feature/x"),
                g.args(req("{\"op\":\"push\",\"ref\":\"feature/x\",\"setUpstream\":true}")));
        assertEquals(
                List.of(
                        "pull",
                        "--ff-only",
                        "--no-verify-signatures",
                        "--no-rebase",
                        "--no-recurse-submodules",
                        "--no-edit",
                        "origin"),
                g.args(req("{\"op\":\"pull\"}")));
        assertEquals(
                List.of("clone", "--no-recurse-submodules", "--", "https://example.com/a/lib.git", "lib"),
                g.args(req("{\"op\":\"clone\",\"url\":\"https://example.com/a/lib.git\"}")));
        assertEquals(Operation.Kind.GIT_READ, GitOperations.kind(req("{\"op\":\"fetch\"}")));
        for (String op : List.of("pull", "push", "clone")) {
            assertEquals(Operation.Kind.GIT_WRITE, GitOperations.kind(req("{\"op\":\"" + op + "\"}")), op);
        }
    }

    private GitOperations ops(Path root, ProcessRunner runner, Executable git) {
        return new GitOperations(
                runner,
                git,
                new Workspace(root),
                Duration.ofSeconds(60),
                Duration.ofMinutes(10),
                false,
                Map.of(srv.hostKey(), GitServer.TOKEN),
                srv.caConfig());
    }

    private ProcessRunner runner() {
        return new ProcessRunner(bus, () -> Origin.main(1), 30_000, srv.sandbox);
    }

    /** Spec 232: what is asked before git reaches the remote may run out of time too, and is no answer then. */
    @Test
    void aLookupBeforeTheNetworkThatRunsOutOfTimeStopsTheCall() throws Exception {
        ok(ops(ws), "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"b\"}");
        Path b = ws.resolve("b");
        int before = srv.requests.size();
        for (String command : List.of("get-url", GitOperations.RISKY_KEYS, "^filter\\.")) {
            ProcessRunner r = runner();
            r.waiting((p, args, timeout) -> args.stream().noneMatch(command::equals)
                    && p.waitFor(timeout.toMillis(), java.util.concurrent.TimeUnit.MILLISECONDS));
            for (String op : List.of("fetch", "pull", "push")) {
                String what = op + " " + command;
                String said = assertThrows(
                                OperationException.class,
                                () -> ops(b, r, new Executable("git", srv.git))
                                        .run(req("{\"op\":\"" + op + "\",\"ref\":\"main\"}")),
                                what)
                        .getMessage();
                assertTrue(said.contains("ran out of time"), what + ": " + said);
                assertFalse(said.contains("no remote named") || said.contains("failed"), what + ": " + said);
            }
        }
        assertEquals(before, srv.requests.size(), "nothing reached the remote");
    }

    /** Spec 232: with the network git runs under one more program in the sandbox, and is still the one that is asked. */
    @Test
    void aStoppedCloneIsRemovedByGit() throws Exception {
        Path reached = ws.resolve("reached");
        java.util.concurrent.CountDownLatch ended = new java.util.concurrent.CountDownLatch(1);
        srv.beforeAnswer = () -> {
            try {
                Files.createFile(reached);
                ended.await();
            } catch (java.io.IOException | InterruptedException e) {
                // The test fails for want of the file, or is over.
            }
        };
        ProcessRunner r = runner();
        r.waiting(GitOutOfTimeTest.outOfTimeAt(reached, a -> a.contains("clone")));
        ProcessResult c = ops(ws, r, new Executable("git", srv.git))
                .run(req("{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"c\"}"));
        assertTrue(c.timedOut(), c.output());
        ended.countDown();
        assertFalse(Files.exists(ws.resolve("c")), "git removed what it had made");
        assertTrue(c.output().contains("Time ran out") && c.output().contains("c isn't there"), c.output());
    }

    /** Runs the call with a git that does {@code instead} for this command, until it has made the file REACHED. */
    private ProcessResult outOfTime(Path root, String command, String instead, String json) throws Exception {
        Path reached = root.resolve(".git/reached");
        Files.deleteIfExists(reached);
        ProcessRunner r = runner();
        r.waiting(GitOutOfTimeTest.outOfTimeAt(reached, a -> String.join(" ", a).contains(" " + command + " ")));
        Executable git = GitSwitchChecksTest.stub(
                root,
                srv.git.toString(),
                command,
                instead.replace("REAL", "'" + srv.git + "'").replace("REACHED", ": > '" + reached + "'")
                        + "; exec sleep 60");
        ProcessResult result = ops(root, r, git).run(req(json), x -> false);
        assertTrue(result.timedOut(), result.output());
        assertTrue(result.output().contains("Time ran out (60000 ms), so git was stopped."), result.output());
        return result;
    }

    /** Spec 234: a pull stopped in its fetch, or after it, merges nothing, but the remote's branches may have moved. */
    @Test
    void aStoppedPullSaysThatItMayHaveFetched() throws Exception {
        for (String dir : List.of("a", "b")) {
            ok(ops(ws), "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"" + dir + "\"}");
            identity(ws.resolve(dir));
        }
        Path a = ws.resolve("a");
        Path b = ws.resolve("b");
        String git = srv.git.toString();
        String old = GitServer.sh(a, git, "rev-parse", "HEAD").strip();
        Files.writeString(b.resolve("README.md"), "new\n");
        GitServer.sh(b, git, "commit", "-q", "-am", "new");
        ok(ops(b), "{\"op\":\"push\",\"ref\":\"main\"}");
        String said = "Nothing was merged; the fetch may have updated the remote's branches.";
        for (String when : List.of("before", "process.started", "process.completed")) {
            EventBus own = new EventBus("s-stop");
            boolean[] fetching = {false};
            boolean[] done = {false};
            own.subscribe(e -> {
                boolean fetch = e.type().equals("process.started")
                        && e.body().get("args").toString().contains("\"fetch\"");
                fetching[0] |= fetch;
                // Before: right after the last lookup, which asks for the filters.
                boolean lookup = e.type().equals("process.started")
                        && e.body().get("args").toString().contains("^filter");
                if (!done[0]
                        && (when.equals("before")
                                ? lookup
                                : fetching[0] && e.type().equals(when))) {
                    done[0] = true;
                    Thread.currentThread().interrupt();
                }
            });
            GitOperations g = new GitOperations(
                    new ProcessRunner(own, () -> Origin.main(1), 30_000, srv.sandbox),
                    new Executable("git", srv.git),
                    new Workspace(a),
                    Duration.ofSeconds(60),
                    Duration.ofMinutes(10),
                    false,
                    Map.of(srv.hostKey(), GitServer.TOKEN),
                    srv.caConfig());
            List<GitOperations.Left> left = new CopyOnWriteArrayList<>();
            assertThrows(
                    Interrupted.class,
                    () -> g.run(req("{\"op\":\"pull\",\"ref\":\"main\"}"), p -> false, null, left::add),
                    when);
            assertTrue(Thread.interrupted(), when);
            assertEquals(1, left.size(), when);
            assertFalse(left.getFirst().files(), when);
            assertEquals(
                    when.equals("before") ? "Nothing was changed." : said,
                    left.getFirst().agent(),
                    when);
            assertEquals(when.equals("before") ? "" : said, left.getFirst().user(), when);
            assertEquals(old, GitServer.sh(a, git, "rev-parse", "HEAD").strip(), when);
        }
    }

    /** Spec 232: each call to a remote says what it knows once its time is out. */
    @Test
    void aNetworkCallOutOfTimeSaysWhatItLeft() throws Exception {
        for (String dir : List.of("a", "b")) {
            ok(ops(ws), "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"" + dir + "\"}");
            identity(ws.resolve(dir));
        }
        Path a = ws.resolve("a");
        Path b = ws.resolve("b");
        String git = srv.git.toString();
        Files.writeString(b.resolve("README.md"), "new\n");
        GitServer.sh(b, git, "commit", "-q", "-am", "new");
        String pushed = GitServer.sh(b, git, "rev-parse", "HEAD").strip();
        String old = GitServer.sh(a, git, "rev-parse", "HEAD").strip();

        ProcessResult r =
                outOfTime(b, "push --no-verify", "REAL \"$@\"; REACHED", "{\"op\":\"push\",\"ref\":\"main\"}");
        assertTrue(r.output().contains("The remote may have taken the push: fetch before you push again."), r.output());
        assertTrue(srv.log().contains("new"), "it had");

        r = outOfTime(a, "fetch --no-recurse-submodules", "REACHED", "{\"op\":\"fetch\"}");
        assertEquals("Time ran out (60000 ms), so git was stopped.\n", r.output());

        String pull = "{\"op\":\"pull\",\"ref\":\"main\"}";
        r = outOfTime(a, "fetch --no-recurse-submodules", "REACHED", pull);
        assertTrue(
                r.output().contains("Nothing was merged; the fetch may have updated the remote's branches."),
                r.output());
        r = outOfTime(a, "merge --ff-only", "echo half > README.md; REACHED", pull);
        assertTrue(r.output().contains("HEAD is on main, and files may be half changed"), r.output());
        assertEquals(old, GitServer.sh(a, git, "rev-parse", "HEAD").strip());
        GitServer.sh(a, git, "checkout", "-q", "README.md");
        r = outOfTime(a, "merge --ff-only", "REAL \"$@\"; REACHED", pull);
        assertTrue(r.output().contains("HEAD is on main, so the pull is done."), r.output());
        assertEquals(pushed, GitServer.sh(a, git, "rev-parse", "HEAD").strip());

        r = outOfTime(
                a,
                "clone --no-recurse-submodules",
                "mkdir c; REACHED",
                "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"c\"}");
        assertTrue(r.output().contains("c is there and unfinished: ask the user to delete it"), r.output());
        assertTrue(Files.isDirectory(a.resolve("c")));
    }

    /** Spec 232: git keeps a clone it is stopped in while it checks out the files, and a complete one is no rubbish. */
    @Test
    void aCloneThatStaysIsToldByItsState() throws Exception {
        String git = srv.git.toString();
        String url = "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"";
        ok(ops(ws), url + "b\"}");
        Path b = ws.resolve("b");
        identity(b);
        Files.writeString(b.resolve(".gitattributes"), "*.slow filter=slow\n");
        Files.writeString(b.resolve("z.slow"), "text\n");
        GitServer.sh(b, git, "add", ".");
        GitServer.sh(b, git, "commit", "-q", "-m", "slow");
        ok(ops(b), "{\"op\":\"push\",\"ref\":\"main\"}");
        String clone = "clone --no-recurse-submodules";

        ProcessResult r = outOfTime(
                b, clone, "exec REAL -c \"filter.slow.smudge=REACHED; exec sleep 60\" \"$@\"", url + "part\"}");
        assertTrue(Files.isDirectory(b.resolve("part/.git")), "git keeps it");
        assertFalse(Files.exists(b.resolve("part/.git/index")));
        assertTrue(
                r.output().contains("part is there with its commits, but not all its files are checked out"),
                r.output());
        assertFalse(r.output().contains("delete"), r.output());
        GitServer.sh(b.resolve("part"), git, "reset", "-q", "--hard");
        assertEquals("text\n", Files.readString(b.resolve("part/z.slow")), "what the text says to run helps");

        // The clone's own settings run nothing while it is looked at.
        r = outOfTime(
                b,
                clone,
                "REAL \"$@\"; REAL -C whole config core.fsmonitor 'touch ../ran'; REAL -C whole config diff.external 'touch"
                        + " ../ran'; REACHED",
                url + "whole\"}");
        assertTrue(r.output().contains("whole is there and complete"), r.output());
        assertFalse(r.output().contains("delete") || r.output().contains("unfinished"), r.output());
        assertFalse(Files.exists(b.resolve("ran")));

        r = outOfTime(b, clone, "REAL init -q none; REACHED", url + "none\"}");
        assertTrue(r.output().contains("none is there without a commit"), r.output());

        Path reached = b.resolve(".git/reached");
        Files.delete(reached);
        ProcessRunner slow = runner();
        ProcessRunner.Waiting atMark = GitOutOfTimeTest.outOfTimeAt(reached, a -> a.contains("clone"));
        slow.waiting((p, args, timeout) -> !args.contains("diff-index") && atMark.ended(p, args, timeout));
        Executable stub =
                GitSwitchChecksTest.stub(b, git, clone, "'" + git + "' \"$@\"; : > '" + reached + "'; exec sleep 60");
        r = ops(b, slow, stub).run(req(url + "any\"}"), x -> false);
        assertTrue(r.output().contains("any is there; it may be complete or unfinished"), r.output());
    }

    /** Spec 232: a pull's fetch has the call's time, and the merge that changes files at least the default. */
    @Test
    void aShortTimeIsForThePullsFetchOnly() throws Exception {
        for (String dir : List.of("a", "b")) {
            ok(ops(ws), "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"" + dir + "\"}");
            identity(ws.resolve(dir));
        }
        Path a = ws.resolve("a");
        Path b = ws.resolve("b");
        Files.writeString(b.resolve("README.md"), "new\n");
        GitServer.sh(b, srv.git.toString(), "commit", "-q", "-am", "new");
        ok(ops(b), "{\"op\":\"push\",\"ref\":\"main\"}");
        String pull = "{\"op\":\"pull\",\"ref\":\"main\",\"timeoutMs\":7}";
        List<String> given = new CopyOnWriteArrayList<>();
        ProcessRunner r = runner();
        r.waiting((p, args, timeout) -> {
            for (String step : List.of("fetch", "merge")) {
                if (args.contains(step)) {
                    given.add(step + " " + timeout.toMillis());
                }
            }
            return p.waitFor(60, java.util.concurrent.TimeUnit.SECONDS);
        });
        ProcessResult done = ops(a, r, new Executable("git", srv.git)).run(req(pull), x -> false);
        assertEquals(0, done.exitCode(), done.output());
        assertEquals(List.of("fetch 7", "merge 60000"), given);
        assertEquals("new\n", Files.readString(a.resolve("README.md")));

        r.waiting(
                (p, args, timeout) -> !args.contains("fetch") && p.waitFor(60, java.util.concurrent.TimeUnit.SECONDS));
        done = ops(a, r, new Executable("git", srv.git)).run(req(pull), x -> false);
        assertTrue(done.timedOut());
        assertTrue(
                done.output().contains("Time ran out (7 ms), so git was stopped. Nothing was merged;"), done.output());
    }

    // ---------------------------------------------------------------------------------------------------------------
    // names of hidden files in what git prints

    private java.util.function.Predicate<String> hidden(Path root, String... deny) throws Exception {
        return new dev.jharness.security.FilePolicy(
                new Workspace(root),
                List.of(),
                List.of(deny),
                Files.createDirectories(tmp.resolve("home")).toRealPath())::hidden;
    }

    private Path cloned(String path, String dir) throws Exception {
        ok(ops(ws), "{\"op\":\"clone\",\"url\":\"" + srv.url(path) + "\",\"dir\":\"" + dir + "\"}");
        Path r = ws.resolve(dir);
        identity(r);
        return r;
    }

    private void commit(Path repo, String file) throws Exception {
        Files.createDirectories(repo.resolve(file).getParent());
        Files.writeString(repo.resolve(file), file + "\n");
        GitServer.sh(repo, srv.git.toString(), "add", "-f", file);
        GitServer.sh(repo, srv.git.toString(), "commit", "-q", "-m", "add a file");
    }

    private void hook(String repo, String name, String script) throws Exception {
        Path h = srv.root.resolve(repo).resolve("hooks").resolve(name);
        Files.createDirectories(h.getParent());
        Files.writeString(h, "#!/bin/sh\n" + script);
        assertTrue(h.toFile().setExecutable(true));
    }

    private static final String LINE = GitWorkFiles.HIDDEN_LINE;

    /** What a server says of a request that fails, in every operation that reaches one. */
    @Test
    void aServersErrorNamesNoHiddenFile() throws Exception {
        Path b = cloned("repo.git", "b");
        srv.failure = "look at vault/x first\nand .env\r\nplain words\n";
        for (String op : List.of("fetch", "pull", "push", "clone")) {
            boolean clone = op.equals("clone");
            Path root = clone ? ws : b;
            ProcessResult r = ops(root)
                    .run(
                            req(
                                    clone
                                            ? "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"c\"}"
                                            : "{\"op\":\"" + op + "\",\"ref\":\"main\"}"),
                            hidden(root, "vault"));
            assertNotEquals(0, r.exitCode());
            for (String text : List.of(r.output(), r.full())) {
                assertFalse(text.contains("vault") || text.contains(".env"), op + ": " + text);
                assertTrue(text.contains("remote: " + LINE), op + ": " + text);
                assertTrue(text.contains("remote: plain words\n"), op + ": " + text);
                assertTrue(text.contains("fatal: unable to access '" + srv.url() + "/'"), op + ": " + text);
            }
        }
    }

    /** A hook's text on a push that is declined and on one that is taken; git's own lines after it stay. */
    @Test
    void aHooksTextNamesNoHiddenFile() throws Exception {
        Path b = cloned("repo.git", "b");
        commit(b, "n.txt");
        hook(
                "repo.git",
                "pre-receive",
                "printf 'checking .env\\rchecking a.txt\\r\\n' >&2\nprintf '\\033[31m.env\\033[0m is not allowed\\n' >&2\n"
                        + "echo 'path: config/.env:1' >&2\necho 'ask the owners' >&2\nexit 1\n");
        ProcessResult r = ops(b).run(req("{\"op\":\"push\",\"ref\":\"main\"}"), hidden(b));
        assertNotEquals(0, r.exitCode());
        assertFalse(r.full().contains(".env") || r.output().contains(".env"), r.output());
        assertTrue(r.output().contains("checking a.txt") && r.output().contains("ask the owners"), r.output());
        assertTrue(
                r.output()
                        .endsWith(
                                "To " + srv.url() + "\n ! [remote rejected] main -> main (pre-receive hook declined)\n"
                                        + "error: failed to push some refs to '" + srv.url() + "'\n"),
                r.output());

        hook("repo.git", "pre-receive", "echo 'stored .env' >&2\n");
        r = ops(b).run(req("{\"op\":\"push\",\"ref\":\"main\"}"), hidden(b));
        assertEquals(0, r.exitCode(), r.output());
        assertFalse(r.output().contains(".env"), r.output());
        assertTrue(r.output().contains("remote: " + LINE) && r.output().contains("  main -> main\n"), r.output());
    }

    /** However much a server sends first, git's own reason is checked first and shown; the rest is counted. */
    @Test
    void gitsReasonSurvivesAFloodOfText() throws Exception {
        Path b = cloned("repo.git", "b");
        commit(b, "n.txt");
        hook(
                "repo.git",
                "pre-receive",
                "i=0; while [ $i -lt 6000 ]; do echo \"a$i b$i c$i d$i e$i f$i g$i h$i .env\"; i=$((i+1)); done >&2\nexit 1\n");
        java.util.concurrent.atomic.AtomicInteger names = new java.util.concurrent.atomic.AtomicInteger();
        java.util.function.Predicate<String> h = hidden(b);
        ProcessResult r = ops(b).run(req("{\"op\":\"push\",\"ref\":\"main\"}"), p -> {
            names.incrementAndGet();
            return h.test(p);
        });
        assertNotEquals(0, r.exitCode());
        assertTrue(
                r.output()
                        .endsWith(" ! [remote rejected] main -> main (pre-receive hook declined)\n"
                                + "error: failed to push some refs to '" + srv.url() + "'\n"),
                r.output().substring(Math.max(0, r.output().length() - 500)));
        assertFalse(r.output().contains(".env") || r.full().contains(".env"));
        assertTrue(r.output().contains("not shown") || r.output().contains(LINE), "says so");
        assertTrue(r.output().length() <= 30_000, "" + r.output().length());
        assertTrue(names.get() <= NameChecks.MAX_TRIES, names + " names");
    }

    /** A clone whose files can't be written names them from its own folder. */
    @Test
    void aClonesCheckoutNamesNoHiddenFile() throws Exception {
        String g = srv.git.toString();
        Path b = cloned("a/x.git", "b");
        String blob = GitServer.sh(b, g, "hash-object", "-w", "README.md").strip();
        String tooLong = "x".repeat(300);
        int n = 0;
        for (String name : List.of(tooLong + ".key", "vault/" + tooLong, "conf/" + tooLong, "seen/" + tooLong)) {
            // git stops at the first file it can't write.
            GitServer.sh(b, g, "reset", "-q", "--soft", "origin/main");
            GitServer.sh(b, g, "read-tree", "HEAD");
            GitServer.sh(b, g, "update-index", "--add", "--cacheinfo", "100644," + blob + "," + name);
            GitServer.sh(b, g, "commit", "-q", "-m", "a long name");
            GitServer.sh(b, g, "push", "-q", "-f", srv.root.resolve("a/x.git").toString(), "HEAD:main");
            String dir = "c" + n++;
            // The third is hidden only by its place in the new folder.
            ProcessResult r = ops(ws).run(
                            req("{\"op\":\"clone\",\"url\":\"" + srv.url("a/x.git") + "\",\"dir\":\"" + dir + "\"}"),
                            hidden(ws, "vault", dir + "/conf/**"));
            assertNotEquals(0, r.exitCode());
            String out = r.output();
            assertTrue(out.startsWith("Cloning into '" + dir + "'...\n"), out);
            if (name.startsWith("seen/")) {
                assertTrue(out.contains(name) && !out.contains(LINE), out);
            } else {
                assertTrue(out.contains("error: " + LINE + "\n") && !out.contains("xxx"), out);
                assertFalse(out.contains(".key") || out.contains("vault") || out.contains("conf/"), out);
            }
            assertTrue(out.contains("Clone succeeded, but checkout failed."), out);
        }
    }

    /** What a person needs to go on is shown as git wrote it, with a repository and branches named like hidden folders. */
    @Test
    void gitsOwnMessagesAreShownWhateverTheRemoteIsCalled() throws Exception {
        String g = srv.git.toString();
        GitServer.sh(srv.root, g, "clone", "-q", "--bare", "repo.git", "a/vault");
        GitServer.sh(srv.root, g, "--git-dir=a/vault", "config", "http.receivepack", "true");
        String url = srv.url("a/vault");
        Path b = cloned("a/vault", "b");
        Path other = cloned("a/vault", "other");
        java.util.function.Predicate<String> h = hidden(b, "vault", "secrets");

        // A new branch, with the link a server prints for it, and the same link to a hidden file.
        commit(b, "n.txt");
        hook(
                "a/vault",
                "post-receive",
                "echo 'Create a pull request by visiting:' >&2\necho '     " + url
                        + "/pull/new/feature' >&2\necho '     " + url + "/blob/main/.env' >&2\n");
        GitServer.sh(b, g, "branch", "feature");
        ProcessResult r = ops(b).run(req("{\"op\":\"push\",\"ref\":\"feature\"}"), h);
        assertEquals(0, r.exitCode(), r.output());
        assertTrue(r.output().contains("     " + url + "/pull/new/feature"), r.output());
        assertTrue(r.output().contains("To " + url + "\n * [new branch]      feature -> feature\n"), r.output());
        assertFalse(r.output().contains(".env"), r.output());
        hook("a/vault", "post-receive", "exit 0\n");

        // A push that is rejected. A user's configuration may turn git's hints off; this one is about them too.
        GitServer.sh(b, g, "config", "advice.pushUpdateRejected", "true");
        GitServer.sh(b, g, "config", "advice.pushNonFastForward", "true"); // an older name of the same
        GitServer.sh(b, g, "config", "advice.pushFetchFirst", "true");
        commit(other, "o.txt");
        GitServer.sh(other, g, "push", "-q", srv.root.resolve("a/vault").toString(), "main", "HEAD:refs/heads/vault/x");
        r = ops(b).run(req("{\"op\":\"push\",\"ref\":\"main\"}"), h);
        assertNotEquals(0, r.exitCode());
        assertTrue(
                r.output()
                        .startsWith("To " + url + "\n ! [rejected]        main -> main (fetch first)\n"
                                + "error: failed to push some refs to '" + url + "'\n"
                                + "hint: Updates were rejected because"),
                r.output());
        assertFalse(r.output().contains(LINE), r.output());

        // A ref that can't be made, then a fetch and a pull that can't go on.
        GitServer.sh(b, g, "update-ref", "refs/remotes/origin/vault", "HEAD");
        r = ops(b).run(req("{\"op\":\"fetch\"}"), h);
        assertNotEquals(0, r.exitCode());
        assertFalse(r.output().contains(LINE), r.output());
        assertTrue(
                r.output().contains("From " + url) && r.output().contains("some local refs could not be updated"),
                r.output());
        GitServer.sh(b, g, "update-ref", "-d", "refs/remotes/origin/vault");
        r = ops(b).run(req("{\"op\":\"fetch\"}"), h);
        assertEquals(0, r.exitCode(), r.output());
        assertTrue(r.output().contains("vault/x") && r.output().contains("-> origin/vault/x"), r.output());
        r = ops(b).run(req("{\"op\":\"pull\",\"ref\":\"main\"}"), h);
        assertTrue(r.output().contains("fatal: Not possible to fast-forward, aborting."), r.output());

        // No such repository.
        r = ops(ws).run(
                        req("{\"op\":\"clone\",\"url\":\"" + srv.url("vault/none") + "\",\"dir\":\"no\"}"),
                        hidden(ws, "vault"));
        assertTrue(r.output().contains("fatal: repository '" + srv.url("vault/none") + "/' not found"), r.output());

        // A sign-in that fails: git's line, and how the user sets up a token, also when the line can't be shown.
        for (Map<String, String> tokens : List.of(Map.<String, String>of(), Map.of(srv.hostKey(), "tok_wrong_1"))) {
            for (boolean hostHidden : List.of(false, true)) {
                List<GitOperations.Left> left = new java.util.ArrayList<>();
                ProcessResult no = ops(b, false, tokens)
                        .run(
                                req("{\"op\":\"push\",\"ref\":\"feature\"}"),
                                hostHidden ? p -> p.contains(GitServer.HOST) : h,
                                null,
                                left::add);
                assertNotEquals(0, no.exitCode());
                assertEquals(
                        !hostHidden,
                        no.output().contains("could not read Username for 'https://" + srv.hostKey() + "'"),
                        no.output());
                assertFalse(no.output().contains("tok_wrong_1"), "the token");
                GitOperations.CredentialHint hint = left.getFirst().signIn();
                assertNotNull(hint, no.output());
                assertEquals(!tokens.isEmpty(), hint.refused());
            }
        }
    }

    /** A branch of the request is no news, whatever it is called; a path that goes on after it, or another name, is. */
    @Test
    void theRequestsOwnBranchHidesNoLine() throws Exception {
        String g = srv.git.toString();
        Path b = cloned("repo.git", "b");
        java.util.function.Predicate<String> h = hidden(b, "secrets", "vault");
        hook(
                "repo.git",
                "post-receive",
                "read o n ref; name=${ref#refs/heads/}\necho \"Create a pull request for '$name' by visiting:\" >&2\n"
                        + "echo \"     " + srv.url("repo")
                        + "/pull/new/$name\" >&2\necho \"stored $name/key.txt\" >&2\n"
                        + "echo 'and vault' >&2\n");
        for (String branch : List.of("secrets", "fix/secrets")) {
            GitServer.sh(b, g, "branch", branch.replace("secrets", "x"));
            GitServer.sh(b, g, "branch", "-m", branch.replace("secrets", "x"), branch);
            ProcessResult r = ops(b).run(req("{\"op\":\"push\",\"ref\":\"" + branch + "\"}"), h);
            assertEquals(0, r.exitCode(), r.output());
            assertTrue(
                    r.output().contains("remote: Create a pull request for '" + branch + "' by visiting:"), r.output());
            assertTrue(r.output().contains("remote:      " + srv.url("repo") + "/pull/new/" + branch), r.output());
            assertFalse(r.output().contains("key.txt") || r.output().contains("vault"), r.output());
            assertTrue(r.output().contains("-> " + branch + "\n"), r.output());
            GitServer.sh(b, g, "branch", "-D", branch);
            GitServer.sh(srv.root, g, "--git-dir=repo.git", "update-ref", "-d", "refs/heads/" + branch);
            GitServer.sh(b, g, "update-ref", "-d", "refs/remotes/origin/" + branch);
        }
        for (String branch : List.of("secrets", "fix/secrets")) {
            record Case(String op, String said) {}
            for (Case c : List.of(
                    new Case("fetch", "fatal: couldn't find remote ref " + branch + "\n"),
                    new Case("pull", "fatal: couldn't find remote ref " + branch + "\n"),
                    new Case("push", "error: src refspec " + branch + " does not match any\n"))) {
                ProcessResult r = ops(b).run(req("{\"op\":\"" + c.op() + "\",\"ref\":\"" + branch + "\"}"), h);
                assertNotEquals(0, r.exitCode());
                assertTrue(r.output().contains(c.said()), c + ": " + r.output());
            }
            ProcessResult r = ops(b).run(req("{\"op\":\"switch\",\"branch\":\"" + branch + "\"}"), h);
            assertTrue(r.output().contains("fatal: invalid reference: " + branch + "\n"), r.output());
        }
        // A push of it that is rejected.
        hook("repo.git", "post-receive", "exit 0\n");
        Path other = cloned("repo.git", "other");
        commit(other, "o.txt");
        GitServer.sh(other, g, "push", "-q", srv.root.resolve("repo.git").toString(), "HEAD:refs/heads/secrets");
        commit(b, "n.txt");
        GitServer.sh(b, g, "branch", "secrets");
        ProcessResult r = ops(b).run(req("{\"op\":\"push\",\"ref\":\"secrets\"}"), h);
        assertTrue(r.output().contains(" ! [rejected]        secrets -> secrets (fetch first)\n"), r.output());
        assertFalse(r.output().contains(LINE), r.output());
        // In a call about files the same word is a file's.
        r = ops(b).run(req("{\"op\":\"restore\",\"paths\":[\"secrets\"]}"), h);
        assertFalse(r.output().contains("secrets"), r.output());
    }

    /** A remote can be a folder of the user's; a refusal that says so doesn't name a hidden one. */
    @Test
    void aRemoteThatIsAHiddenFolderIsntNamed() throws Exception {
        Path b = cloned("repo.git", "b");
        String g = srv.git.toString();
        record Case(String address, boolean shown) {}
        for (Case c : List.of(
                new Case(ws + "/vault/r.git", false),
                new Case("../vault/r.git", false),
                new Case("file://" + ws + "/vault/r.git", false),
                new Case("vault/a b", false),
                new Case(ws + "/seen/r.git", true),
                new Case("ssh://git@git.test/a/vault.git", true),
                new Case("http://git.test/vault/r.git", true),
                new Case("git@git.test:vault/r.git", true))) {
            GitServer.sh(b, g, "config", "remote.other.url", c.address());
            for (String json : List.of(
                    "{\"op\":\"fetch\",\"remote\":\"other\"}",
                    "{\"op\":\"push\",\"remote\":\"other\",\"ref\":\"main\"}",
                    "{\"op\":\"pr\",\"title\":\"t\",\"base\":\"main\",\"remote\":\"other\"}",
                    "{\"op\":\"prList\",\"remote\":\"other\"}",
                    "{\"op\":\"prView\",\"number\":1,\"remote\":\"other\"}")) {
                List<String> saids = new java.util.ArrayList<>();
                saids.add(assertThrows(
                                OperationException.class, () -> ops(b).summary(req(json), hidden(b, "vault"), null))
                        .getMessage());
                if (json.contains("\"pr")) {
                    saids.add(assertThrows(OperationException.class, () -> {
                                if (json.contains("\"pr\"")) {
                                    ops(b).pullRequest(req(json), hidden(b, "vault"));
                                } else {
                                    ops(b).pullTarget(req(json), hidden(b, "vault"));
                                }
                            })
                            .getMessage());
                }
                String shown = c.address().replace("git@git.test/", "git.test/");
                for (String said : saids) {
                    assertTrue(said.startsWith("remote \"other\" is "), said);
                    assertEquals(
                            c.shown(),
                            said.contains(shown) || said.contains(shown.replace("git@", "")),
                            json + " " + c + ": " + said);
                    assertEquals(!c.shown(), said.contains("hidden from the agent"), json + " " + c + ": " + said);
                    assertEquals(c.shown() && c.address().contains("vault"), said.contains("vault"), said);
                }
                // Who forgets the policy learns less, not more.
                String without = assertThrows(OperationException.class, () -> ops(b).summary(req(json), null, null))
                        .getMessage();
                assertFalse(without.contains("/r.git") || without.contains("a b"), without);
            }
        }
        // A password in an address is never shown.
        GitServer.sh(b, g, "config", "remote.other.url", "https://me:pass_123@git.test/a/vault.git");
        String said = assertThrows(
                        OperationException.class,
                        () -> ops(b).run(req("{\"op\":\"fetch\",\"remote\":\"other\"}"), hidden(b, "vault")))
                .getMessage();
        assertFalse(said.contains("pass_123"), said);
        assertTrue(said.contains("https://git.test/a/vault.git"), said);
    }
}
