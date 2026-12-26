package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.Operation;
import dev.jharness.security.Workspace;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 136: {@code switch} with {@code update: true} fast-forwards the branch to its upstream, then switches; the
 * {@code .jharness/} check sees the end state. The remote is a local bare repository, set up with plain git; the
 * operation itself reads only local refs.
 */
class GitSwitchUpdateTest {

    @TempDir
    Path tmp;

    Path ws;
    Path up;
    String exe;
    GitOperations git;
    final List<Event> events = new ArrayList<>();

    /** Test setup only, outside ProcessRunner. */
    private String sh(Path dir, String... args) throws Exception {
        List<String> cmd = new ArrayList<>(List.of(exe));
        cmd.addAll(List.of(args));
        Process p = new ProcessBuilder(cmd)
                .directory(dir.toFile())
                .redirectErrorStream(true)
                .start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), String.join(" ", args) + ": " + out);
        return out.strip();
    }

    private String sh(String... args) throws Exception {
        return sh(ws, args);
    }

    private void commitFile(String path, String text, String message) throws Exception {
        Files.createDirectories(ws.resolve(path).getParent());
        Files.writeString(ws.resolve(path), text);
        sh("add", path);
        sh("commit", "-q", "-m", message);
    }

    private String rev(String ref) throws Exception {
        return sh("rev-parse", ref);
    }

    /** A second clone of the remote, as another person pushing. */
    private Path cloneUp() throws Exception {
        Path other = tmp.resolve("other");
        sh(tmp, "clone", "-q", up.toString(), other.toString());
        sh(other, "config", "user.email", "test@example.invalid");
        sh(other, "config", "user.name", "Test");
        return other;
    }

    private static ObjectNode req(String json) {
        return Json.parseObject(json);
    }

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("repo"));
        up = tmp.resolve("up.git");
        exe = Executables.resolve("git", ws).orElseThrow().path().toString();
        sh("init", "-q", "-b", "main");
        sh("config", "user.email", "test@example.invalid");
        sh("config", "user.name", "Test");
        sh(tmp, "init", "-q", "--bare", "-b", "main", up.toString());
        sh("remote", "add", "origin", up.toString());
        EventBus bus = new EventBus("s-switch");
        bus.subscribe(events::add);
        git = new GitOperations(
                new ProcessRunner(bus, () -> Origin.main(1), 30_000, TestSandboxes.in(ws)),
                Executables.resolve("git", ws).orElseThrow(),
                new Workspace(ws),
                Duration.ofSeconds(30));
    }

    /**
     * The user's report: local main is from before .jharness/ existed; a pull request that added it was merged into
     * origin/main and fetched; the agent is on that pull request's branch. Returns local main's commit.
     */
    private String mergedPullRequest() throws Exception {
        commitFile("A.java", "class A {}\n", "first");
        sh("push", "-q", "-u", "origin", "main");
        String old = rev("main");
        sh("switch", "-q", "-c", "feature");
        commitFile(".jharness/agents/tester/agent.json", "{\"name\":\"tester\"}\n", "add the tester agent");
        commitFile("B.java", "class B {}\n", "add B");
        sh("push", "-q", "origin", "feature:main");
        sh("fetch", "-q", "origin");
        return old;
    }

    /** AC-01, AC-02: the user's scenario; switch with update fast-forwards main to origin/main, then switches. */
    @Test
    void updateFastForwardsThenSwitches() throws Exception {
        String old = mergedPullRequest();
        assertEquals(
                "git switch main (fast-forward to origin/main: 2 commits)",
                git.summary(req("{\"op\":\"switch\",\"branch\":\"main\",\"update\":true}"), x -> false, null));
        assertEquals(
                Operation.Kind.GIT_WRITE,
                GitOperations.kind(req("{\"op\":\"switch\",\"branch\":\"main\",\"update\":true}")));
        ProcessResult r = git.run(req("{\"op\":\"switch\",\"branch\":\"main\",\"update\":true}"));
        assertEquals(0, r.exitCode(), r.output());
        assertEquals(rev("origin/main"), rev("main"));
        assertEquals("main", sh("rev-parse", "--abbrev-ref", "HEAD"));
        assertTrue(Files.exists(ws.resolve(".jharness/agents/tester/agent.json")));
        assertTrue(
                r.output()
                        .contains("Fast-forwarded main from " + old.substring(0, 12) + " to "
                                + rev("main").substring(0, 12) + " (2 commits, origin/main)"),
                r.output());
        assertEquals(
                "git switch main (already at origin/main)",
                git.summary(req("{\"op\":\"switch\",\"branch\":\"main\",\"update\":true}"), x -> false, null));
        assertEquals(
                0,
                git.run(req("{\"op\":\"switch\",\"branch\":\"main\",\"update\":true}"))
                        .exitCode(),
                "nothing to move");
    }

    /** AC-04: a plain switch is still refused, and the error points at update when the upstream has this .jharness/. */
    @Test
    void plainSwitchSuggestsUpdateWhenTheUpstreamMatches() throws Exception {
        String old = mergedPullRequest();
        OperationException e =
                assertThrows(OperationException.class, () -> git.run(req("{\"op\":\"switch\",\"branch\":\"main\"}")));
        assertTrue(e.getMessage().contains("ask the user to switch"), e.getMessage());
        assertTrue(
                e.getMessage().contains("main is 2 commits behind origin/main")
                        && e.getMessage().contains("update: true"),
                e.getMessage());
        assertEquals(old, rev("main"));
        assertEquals("feature", sh("rev-parse", "--abbrev-ref", "HEAD"));
    }

    /** AC-03 (security): a final target that changes .jharness/ is refused, and no ref moves. */
    @Test
    void updateNeverChangesProjectConfigurationAndMovesNoRef() throws Exception {
        mergedPullRequest();
        Path other = cloneUp();
        Files.writeString(
                other.resolve(".jharness/agents/tester/agent.json"), "{\"name\":\"tester\",\"mode\":\"auto\"}\n");
        sh(other, "commit", "-q", "-am", "loosen the tester");
        sh(other, "push", "-q", "origin", "main");
        sh("fetch", "-q", "origin");
        String main = rev("main");
        String head = rev("HEAD");
        OperationException e = assertThrows(
                OperationException.class,
                () -> git.run(req("{\"op\":\"switch\",\"branch\":\"main\",\"update\":true}")));
        assertTrue(
                e.getMessage().contains(".jharness/agents/tester/agent.json")
                        && e.getMessage().contains("ask the user"),
                e.getMessage());
        assertEquals(main, rev("main"), "main didn't move");
        assertEquals(head, rev("HEAD"));
        assertEquals("feature", sh("rev-parse", "--abbrev-ref", "HEAD"));
        assertEquals("{\"name\":\"tester\"}\n", Files.readString(ws.resolve(".jharness/agents/tester/agent.json")));
        OperationException plain =
                assertThrows(OperationException.class, () -> git.run(req("{\"op\":\"switch\",\"branch\":\"main\"}")));
        assertFalse(
                plain.getMessage().contains("update"),
                "no hint when the upstream changes .jharness/ too: " + plain.getMessage());
        assertTrue(events.stream().noneMatch(ev -> args(ev).contains("update-ref")), "no ref command ran");
    }

    /** AC-03 (security): a branch with commits its upstream doesn't have is never moved. */
    @Test
    void updateNeverMovesADivergedOrAheadBranch() throws Exception {
        commitFile("A.java", "class A {}\n", "first");
        sh("push", "-q", "-u", "origin", "main");
        commitFile("L.java", "class L {}\n", "local only");
        String ahead = rev("main");
        sh("switch", "-q", "-c", "side");
        OperationException a = assertThrows(
                OperationException.class,
                () -> git.run(req("{\"op\":\"switch\",\"branch\":\"main\",\"update\":true}")));
        assertTrue(
                a.getMessage().contains("1 commit that origin/main doesn't have")
                        && a.getMessage().contains("only fast-forwards"),
                a.getMessage());
        assertEquals(ahead, rev("main"));
        Path other = cloneUp();
        Files.writeString(other.resolve("R.java"), "class R {}\n");
        sh(other, "add", "R.java");
        sh(other, "commit", "-q", "-m", "remote only");
        sh(other, "push", "-q", "origin", "main");
        sh("fetch", "-q", "origin");
        assertThrows(
                OperationException.class,
                () -> git.summary(req("{\"op\":\"switch\",\"branch\":\"main\",\"update\":true}"), x -> false, null),
                "refused before asking");
        OperationException d = assertThrows(
                OperationException.class,
                () -> git.run(req("{\"op\":\"switch\",\"branch\":\"main\",\"update\":true}")));
        assertTrue(d.getMessage().contains("only fast-forwards"), d.getMessage());
        assertEquals(ahead, rev("main"), "a diverged branch never moves");
        assertEquals("side", sh("rev-parse", "--abbrev-ref", "HEAD"));
    }

    /** AC-05: no upstream, an upstream not fetched, create with update, a non-boolean: clear errors, nothing changes. */
    @Test
    void updateNeedsAnUpstreamAndAnExistingBranch() throws Exception {
        commitFile("A.java", "class A {}\n", "first");
        sh("switch", "-q", "-c", "lone");
        sh("switch", "-q", "main");
        OperationException none = assertThrows(
                OperationException.class,
                () -> git.run(req("{\"op\":\"switch\",\"branch\":\"lone\",\"update\":true}")));
        assertTrue(none.getMessage().contains("lone has no upstream"), none.getMessage());
        assertEquals("main", sh("rev-parse", "--abbrev-ref", "HEAD"));
        sh("config", "branch.lone.remote", "origin");
        sh("config", "branch.lone.merge", "refs/heads/lone");
        OperationException unfetched = assertThrows(
                OperationException.class,
                () -> git.run(req("{\"op\":\"switch\",\"branch\":\"lone\",\"update\":true}")));
        assertTrue(
                unfetched.getMessage().contains("origin/lone")
                        && unfetched.getMessage().contains("fetch"),
                unfetched.getMessage());
        sh("config", "branch.lone.remote", ".");
        sh("config", "branch.lone.merge", "refs/heads/main");
        OperationException local = assertThrows(
                OperationException.class,
                () -> git.run(req("{\"op\":\"switch\",\"branch\":\"lone\",\"update\":true}")));
        assertTrue(local.getMessage().contains("not a remote branch"), local.getMessage());
        OperationException create = assertThrows(
                OperationException.class,
                () -> git.args(req("{\"op\":\"switch\",\"branch\":\"x\",\"create\":true,\"update\":true}")));
        assertTrue(create.getMessage().contains("create"), create.getMessage());
        assertThrows(
                OperationException.class,
                () -> git.args(req("{\"op\":\"switch\",\"branch\":\"x\",\"update\":\"yes\"}")));
        assertEquals("main", sh("rev-parse", "--abbrev-ref", "HEAD"));
    }

    /** AC-03 (security): names stay plain branch names with update, and no force flag ever reaches git. */
    @Test
    void forceIsNeverReachable() throws Exception {
        for (String bad : List.of("-f", "--force", "-B", "+main", "main:main", "origin/main..main", "main@{u}", "-")) {
            assertThrows(
                    OperationException.class,
                    () -> git.args(
                            Json.object().put("op", "switch").put("branch", bad).put("update", true)),
                    bad);
        }
        for (String extra : List.of("force", "remote", "upstream", "start")) {
            assertThrows(
                    OperationException.class,
                    () -> git.args(
                            req("{\"op\":\"switch\",\"branch\":\"main\",\"update\":true,\"" + extra + "\":true}")),
                    extra);
        }
        String old = mergedPullRequest();
        assertEquals(
                0,
                git.run(req("{\"op\":\"switch\",\"branch\":\"main\",\"update\":true}"))
                        .exitCode());
        assertNotEquals(old, rev("main"));
        for (Event e : events) {
            List<String> a = args(e);
            for (String flag : List.of(
                    "-f", "--force", "-B", "-C", "--ignore-other-worktrees", "--discard-changes", "-d", "--no-deref")) {
                assertFalse(a.contains(flag), flag + " in " + a);
            }
            assertTrue(a.stream().noneMatch(x -> x.startsWith("+")), "no forced refspec: " + a);
            if (a.contains("update-ref")) {
                List<String> u = a.subList(a.indexOf("update-ref") + 1, a.size());
                u = u.getFirst().equals("-m") ? u.subList(2, u.size()) : u;
                assertEquals(3, u.size(), "ref, new value, old value: " + a);
                assertTrue(
                        u.get(0).startsWith("refs/heads/") && u.get(2).matches("[0-9a-f]{40,64}"),
                        "update-ref checks the old value: " + a);
            }
        }
    }

    /** AC-03: without update, switch runs as before: same argv, same refusals. */
    @Test
    void withoutUpdateNothingChanges() throws Exception {
        assertEquals(
                List.of("switch", "--no-overwrite-ignore", "main"),
                git.args(req("{\"op\":\"switch\",\"branch\":\"main\"}")));
        assertEquals(
                List.of("switch", "--no-overwrite-ignore", "main"),
                git.args(req("{\"op\":\"switch\",\"branch\":\"main\",\"update\":false}")));
        assertEquals(
                List.of("switch", "--no-overwrite-ignore", "-c", "x"),
                git.args(req("{\"op\":\"switch\",\"branch\":\"x\",\"create\":true}")));
        assertEquals("git switch main", git.summary(req("{\"op\":\"switch\",\"branch\":\"main\"}"), x -> false, null));
        mergedPullRequest();
        assertEquals(
                0,
                git.run(req("{\"op\":\"switch\",\"branch\":\"main\",\"update\":true}"))
                        .exitCode());
        assertTrue(events.stream().anyMatch(e -> args(e).contains("update-ref")));
        events.clear();
        sh("switch", "-q", "-c", "same");
        assertEquals(0, git.run(req("{\"op\":\"switch\",\"branch\":\"main\"}")).exitCode());
        assertTrue(events.stream().noneMatch(e -> args(e).contains("update-ref")), "plain switch moves no ref");
    }

    /** AC-03: local changes git would lose stop the switch, and the branch goes back where it was. */
    @Test
    void localChangesStopTheSwitchAndTheBranchGoesBack() throws Exception {
        String old = mergedPullRequest();
        sh("switch", "-q", "-c", "work", "origin/main~1");
        Files.writeString(ws.resolve("B.java"), "class B { /* mine */ }\n");
        ProcessResult r = git.run(req("{\"op\":\"switch\",\"branch\":\"main\",\"update\":true}"));
        assertNotEquals(0, r.exitCode(), r.output());
        assertTrue(r.output().contains("B.java"), r.output());
        assertTrue(r.output().contains("main was left at " + old.substring(0, 12)), r.output());
        assertEquals(old, rev("main"), "the branch went back");
        assertEquals("work", sh("rev-parse", "--abbrev-ref", "HEAD"));
        assertEquals("class B { /* mine */ }\n", Files.readString(ws.resolve("B.java")));
    }

    /** AC-02: update on the current branch fast-forwards it in place; the files follow. */
    @Test
    void updateOnTheCurrentBranchFastForwardsIt() throws Exception {
        commitFile("A.java", "class A {}\n", "first");
        sh("push", "-q", "-u", "origin", "main");
        String old = rev("main");
        Path other = cloneUp();
        Files.writeString(other.resolve("R.java"), "class R {}\n");
        sh(other, "add", "R.java");
        sh(other, "commit", "-q", "-m", "remote only");
        sh(other, "push", "-q", "origin", "main");
        sh("fetch", "-q", "origin");
        assertEquals(
                "git switch main (fast-forward to origin/main: 1 commit)",
                git.summary(req("{\"op\":\"switch\",\"branch\":\"main\",\"update\":true}"), x -> false, null));
        ProcessResult r = git.run(req("{\"op\":\"switch\",\"branch\":\"main\",\"update\":true}"));
        assertEquals(0, r.exitCode(), r.output());
        assertNotEquals(old, rev("main"));
        assertEquals(rev("origin/main"), rev("main"));
        assertEquals("class R {}\n", Files.readString(ws.resolve("R.java")));
        assertEquals("", sh("status", "--porcelain"), "worktree and index follow the branch");
    }

    /** AC-03 (security): a branch checked out in another worktree is never moved under it. */
    @Test
    void aBranchInAnotherWorktreeIsNotMoved() throws Exception {
        String old = mergedPullRequest();
        sh("worktree", "add", "-q", tmp.resolve("wt").toString(), "main");
        OperationException e = assertThrows(
                OperationException.class,
                () -> git.run(req("{\"op\":\"switch\",\"branch\":\"main\",\"update\":true}")));
        assertTrue(e.getMessage().contains("another worktree"), e.getMessage());
        assertEquals(old, rev("main"));
    }

    /**
     * Spec 228: a branch that holds the project's folder in another spelling, which macOS takes for the same one, is the
     * user's to switch to, as with {@code .jharness/} itself.
     */
    @Test
    void anotherSpellingOfTheProjectFolderIsRefusedToo() throws Exception {
        commitFile("A.java", "class A {}\n", "first");
        sh("push", "-q", "-u", "origin", "main");
        int n = 0;
        for (String name : List.of(".JHARNESS", ".jharne\u017fs", "\u200c.jharness")) {
            String branch = "other" + n++;
            // Written into the index only, so the test needs no such folder on disk.
            String blob = blob("{}\n");
            sh("switch", "-q", "-c", branch);
            sh("update-index", "--add", "--cacheinfo", "100644," + blob + "," + name + "/settings.json");
            sh("commit", "-q", "-m", "config");
            sh("push", "-q", "origin", branch);
            sh("reset", "-q", "--hard", "main");
            sh("switch", "-q", "main");
            sh("branch", "-q", "-D", branch);
            sh("fetch", "-q", "origin");
            String js = "{\"op\":\"switch\",\"branch\":\"" + branch + "\"}";
            OperationException e = assertThrows(OperationException.class, () -> git.run(req(js)), name);
            assertTrue(e.getMessage().contains("would change .jharness/"), name + ": " + e.getMessage());
            assertEquals("main", sh("rev-parse", "--abbrev-ref", "HEAD"));
        }
    }

    /** A folder of the repository may be a workspace of its own, so its {@code .jharness/} is the user's to change too. */
    @Test
    void aProjectFolderAtAnyDepthIsTheUsersToChange() throws Exception {
        commitFile("A.java", "class A {}\n", "first");
        commitFile("sub/.jharness/settings.json", "{}\n", "a project in a folder");
        sh("push", "-q", "-u", "origin", "main");
        int n = 0;
        for (String file : List.of(
                "sub/.jharness/settings.json", "sub/.jharness/hooks/h.js", "a/b/.JHARNESS/x", "a/\u200c.jharness/x")) {
            String branch = "deep" + n++;
            String blob = blob("{\"n\": " + n + "}\n");
            // Written into the index only, so the test needs no such folder on disk.
            sh("switch", "-q", "--detach");
            sh("update-index", "--add", "--cacheinfo", "100644," + blob + "," + file);
            sh("commit", "-q", "-m", "config");
            sh("branch", branch);
            sh("reset", "-q", "--hard", "main");
            sh("switch", "-q", "main");
            String js = "{\"op\":\"switch\",\"branch\":\"" + branch + "\"}";
            OperationException e = assertThrows(OperationException.class, () -> git.run(req(js)), file);
            assertTrue(e.getMessage().contains("would change .jharness/"), file + ": " + e.getMessage());
        }
        // A branch that leaves it as it is stays open, as does a restore that names other files.
        sh("switch", "-q", "-c", "same");
        commitFile("sub/B.java", "class B {}\n", "other work");
        sh("switch", "-q", "main");
        assertEquals(0, git.run(req("{\"op\":\"switch\",\"branch\":\"same\"}")).exitCode());
        Files.writeString(ws.resolve("sub/.jharness/settings.json"), "{\"user\": 1}\n");
        Files.writeString(ws.resolve("sub/B.java"), "changed\n");
        for (String p : List.of(".", "sub", "sub/.jharness")) {
            OperationException e = assertThrows(
                    OperationException.class, () -> git.run(req("{\"op\":\"restore\",\"paths\":[\"" + p + "\"]}")), p);
            assertTrue(e.getMessage().contains("would change .jharness/"), p + ": " + e.getMessage());
        }
        assertEquals(
                0,
                git.run(req("{\"op\":\"restore\",\"paths\":[\"sub/B.java\"]}")).exitCode());
        assertEquals("class B {}\n", Files.readString(ws.resolve("sub/B.java")));
        assertEquals("{\"user\": 1}\n", Files.readString(ws.resolve("sub/.jharness/settings.json")));
    }

    /** Before the first commit here, everything a branch holds in such a folder is new. */
    @Test
    void anEmptyBranchTakesNoProjectFolderFromFurtherDown() throws Exception {
        commitFile("A.java", "class A {}\n", "first");
        sh("branch", "plain");
        commitFile("sub/.jharness/settings.json", "{}\n", "a project in a folder");
        sh("branch", "config");
        sh("switch", "-q", "--orphan", "empty");
        OperationException e =
                assertThrows(OperationException.class, () -> git.run(req("{\"op\":\"switch\",\"branch\":\"config\"}")));
        assertTrue(e.getMessage().contains("would change .jharness/"), e.getMessage());
        assertEquals(0, git.run(req("{\"op\":\"switch\",\"branch\":\"plain\"}")).exitCode());
    }

    private String blob(String text) throws Exception {
        Path f = tmp.resolve("blob.txt");
        Files.writeString(f, text);
        return sh("hash-object", "-w", f.toString());
    }

    /** Spec 228: as {@code .jharness/}: a restore of the whole workspace keeps the user's change to it. */
    @Test
    void aRestoreKeepsTheProjectFolderInAnotherSpelling() throws Exception {
        commitFile("A.java", "class A {}\n", "first");
        String blob = blob("{}\n");
        sh("update-index", "--add", "--cacheinfo", "100644," + blob + ",.JHARNESS/settings.json");
        sh("commit", "-q", "-m", "config");
        Files.createDirectories(ws.resolve(".JHARNESS"));
        Files.writeString(ws.resolve(".JHARNESS/settings.json"), "{\"user\": 1}\n");
        for (String p : List.of(".", ".JHARNESS")) {
            OperationException e = assertThrows(
                    OperationException.class, () -> git.run(req("{\"op\":\"restore\",\"paths\":[\"" + p + "\"]}")), p);
            assertTrue(e.getMessage().contains("would change .jharness/"), p + ": " + e.getMessage());
        }
        assertEquals("{\"user\": 1}\n", Files.readString(ws.resolve(".JHARNESS/settings.json")));
    }

    /** The list of files a restore acts on, which the question shows, refuses the folder by itself in every spelling too. */
    @Test
    void theQuestionForARestoreRefusesTheProjectFolderInAnotherSpelling() throws Exception {
        commitFile("A.java", "class A {}\n", "first");
        String blob = blob("{}\n");
        for (String folder : List.of(".jharness", ".JHARNESS", ".jharne\u017fs")) {
            sh("update-index", "--add", "--cacheinfo", "100644," + blob + "," + folder + "/settings.json");
            sh("commit", "-q", "-m", "config");
            OperationException e = assertThrows(
                    OperationException.class,
                    () -> git.summary(req("{\"op\":\"restore\",\"paths\":[\".\"]}"), f -> false, null),
                    folder);
            assertTrue(e.getMessage().contains("/settings.json"), folder + ": " + e.getMessage());
            sh("update-index", "--force-remove", folder + "/settings.json");
            sh("commit", "-q", "-m", "no config");
        }
    }

    /**
     * Security regression (found while specifying 136): a plain switch to a branch that exists only as origin/rules
     * made git create it from the remote branch, and the .jharness/ check, which looked for a local "rules", let it pass.
     */
    @Test
    void plainSwitchChecksTheRemoteBranchGitWouldUse() throws Exception {
        commitFile("A.java", "class A {}\n", "first");
        commitFile(".jharness/network.rules", "default ask\n", "rules");
        sh("push", "-q", "-u", "origin", "main");
        sh("switch", "-q", "-c", "open");
        Files.writeString(ws.resolve(".jharness/network.rules"), "default allow\n");
        sh("commit", "-q", "-am", "open the network");
        sh("push", "-q", "origin", "open");
        sh("switch", "-q", "main");
        sh("branch", "-q", "-D", "open");
        sh("fetch", "-q", "origin");
        OperationException e =
                assertThrows(OperationException.class, () -> git.run(req("{\"op\":\"switch\",\"branch\":\"open\"}")));
        assertTrue(e.getMessage().contains(".jharness/network.rules"), e.getMessage());
        assertEquals("default ask\n", Files.readString(ws.resolve(".jharness/network.rules")));
        assertEquals("main", sh("rev-parse", "--abbrev-ref", "HEAD"));
        OperationException u = assertThrows(
                OperationException.class,
                () -> git.run(req("{\"op\":\"switch\",\"branch\":\"open\",\"update\":true}")));
        assertTrue(
                u.getMessage().contains(".jharness/network.rules"),
                "no local branch: update checks it as a plain switch does: " + u.getMessage());
        assertFalse(sh("branch", "--list", "open").contains("open"), "no branch was made");
        sh("push", "-q", "origin", "main:same");
        sh("fetch", "-q", "origin");
        assertEquals(
                0,
                git.run(req("{\"op\":\"switch\",\"branch\":\"same\"}")).exitCode(),
                "a remote branch with the same .jharness/ still works");
        assertEquals("same", sh("rev-parse", "--abbrev-ref", "HEAD"));
    }

    private static List<String> args(Event e) {
        List<String> a = new ArrayList<>();
        e.body().path("args").forEach(n -> a.add(n.asText()));
        return a;
    }
}
