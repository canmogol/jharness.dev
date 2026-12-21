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
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 193 (D-225, T-08): a cloned repository whose own config, directly or through an include of a file in the workspace,
 * names programs for git to run. Every git operation JHarness runs, local and over the network, runs none of them: each
 * program would leave a marker. Keys that only a network operation would run make it refuse instead.
 */
class GitHostileConfigTest {

    @TempDir
    Path tmp;

    Path ws;
    GitServer srv;
    EventBus bus;
    final List<Event> events = new CopyOnWriteArrayList<>();

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        bus = new EventBus("s-githostile");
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

    private GitOperations ops(Path root) {
        ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, srv.sandbox);
        return new GitOperations(
                runner,
                new Executable("git", srv.git),
                new Workspace(root),
                Duration.ofSeconds(60),
                Duration.ofMinutes(10),
                false,
                Map.of(srv.hostKey(), GitServer.TOKEN),
                srv.caConfig());
    }

    private static ObjectNode req(String json) {
        return Json.parseObject(json);
    }

    private ProcessResult ok(GitOperations g, String json) {
        ProcessResult r = g.run(req(json));
        assertEquals(0, r.exitCode(), json + ": " + r.full());
        return r;
    }

    /** Test setup's own git, outside JHarness: with the repository's fsmonitor, hooks and pager off, so it runs nothing either. */
    private String out(Path repo, String... args) throws Exception {
        List<String> cmd = new java.util.ArrayList<>(List.of(
                srv.git.toString(),
                "-c",
                "core.fsmonitor=false",
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "core.pager=cat",
                "-c",
                "merge.verifySignatures=false",
                "-c",
                "gpg.program=",
                "-c",
                "gpg.ssh.program=",
                "-c",
                "gpg.x509.program="));
        cmd.addAll(List.of(args));
        return GitServer.sh(repo, cmd.toArray(String[]::new));
    }

    private void git(Path repo, String... args) throws Exception {
        out(repo, args);
    }

    /** A program the repository ships, which leaves {@code .git/ran-<name>} when anything runs it. */
    private String program(Path repo, String name) throws Exception {
        Path f = repo.resolve("tools").resolve(name);
        Files.createDirectories(f.getParent());
        Files.writeString(f, "#!/bin/sh\ntouch '" + repo.resolve(".git/ran-" + name) + "'\nexit 0\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
        return f.toString();
    }

    private static List<String> ran(Path repo) throws Exception {
        try (var s = Files.list(repo.resolve(".git"))) {
            return s.map(p -> p.getFileName().toString())
                    .filter(n -> n.startsWith("ran-"))
                    .sorted()
                    .toList();
        }
    }

    /** Keys a local operation could run, as {@code git config} arguments. */
    private List<String[]> localKeys(Path repo) throws Exception {
        return List.of(
                new String[] {"diff.external", program(repo, "diff-external")},
                new String[] {"diff.ev.textconv", program(repo, "textconv")},
                new String[] {"diff.ev.command", program(repo, "diff-command")},
                new String[] {"merge.ev.driver", program(repo, "merge-driver") + " %O %A %B"},
                new String[] {"merge.verifySignatures", "true"},
                new String[] {"gpg.program", program(repo, "gpg")},
                new String[] {"gpg.ssh.program", program(repo, "gpg-ssh")},
                new String[] {"gpg.x509.program", program(repo, "gpg-x509")},
                // Review R1, R2: options a merge reads like its own arguments, formats that verify signatures, a sort
                // by them.
                new String[] {"branch.main.mergeOptions", "--verify-signatures"},
                new String[] {"branch.up.mergeOptions", "--verify-signatures"},
                new String[] {"format.pretty", "sig"},
                new String[] {"pretty.sig", "format:%h %G? %s"},
                new String[] {"branch.sort", "signature"},
                new String[] {"push.gpgSign", "if-asked"},
                new String[] {"core.editor", program(repo, "editor")},
                new String[] {"sequence.editor", program(repo, "sequence-editor")},
                new String[] {"core.fsmonitor", program(repo, "fsmonitor")},
                new String[] {"core.pager", program(repo, "pager")});
    }

    /** A commit on the server that carries a signature, so a merge that verifies signatures would run gpg.program. */
    private void signedCommitUpstream() throws Exception {
        Path b = ws.resolve("b");
        ok(ops(ws), "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"b\"}");
        git(b, "config", "user.name", "T");
        git(b, "config", "user.email", "t@example.invalid");
        Files.writeString(b.resolve("a.txt"), "upstream\n");
        git(b, "add", "a.txt");
        git(b, "commit", "-q", "-m", "upstream");
        String tree = out(b, "rev-parse", "HEAD^{tree}").strip();
        String parent = out(b, "rev-parse", "HEAD").strip();
        Path obj = tmp.resolve("signed-commit");
        Files.writeString(
                obj,
                "tree " + tree + "\nparent " + parent + "\nauthor T <t@t> 1 +0000\ncommitter T <t@t> 1 +0000\n"
                        + "gpgsig -----BEGIN PGP SIGNATURE-----\n x\n -----END PGP SIGNATURE-----\n\nsigned\n");
        String sha = out(b, "hash-object", "-t", "commit", "-w", obj.toString()).strip();
        git(b, "update-ref", "HEAD", sha);
        ok(ops(b), "{\"op\":\"push\",\"ref\":\"main\"}");
    }

    /** Every git operation JHarness has, against the hostile repository at {@code a}. */
    private void everyOperation(Path a) throws Exception {
        GitOperations g = ops(a);
        Files.writeString(a.resolve("a.txt"), "changed\n");
        Files.writeString(a.resolve("new.txt"), "new\n");
        ok(g, "{\"op\":\"status\"}");
        ok(g, "{\"op\":\"diff\"}");
        ok(g, "{\"op\":\"diff\",\"stat\":true}");
        ok(g, "{\"op\":\"add\",\"paths\":[\"a.txt\",\"new.txt\"]}");
        ok(g, "{\"op\":\"diff\",\"staged\":true}");
        ok(g, "{\"op\":\"commit\",\"message\":\"local\"}");
        ok(g, "{\"op\":\"diff\",\"rev\":\"HEAD~1\"}");
        ok(g, "{\"op\":\"log\",\"max\":5}");
        ok(g, "{\"op\":\"show\",\"rev\":\"HEAD\"}");
        ok(g, "{\"op\":\"show\",\"rev\":\"HEAD\",\"stat\":true}");
        ok(g, "{\"op\":\"show\",\"rev\":\"origin/main\"}");
        ok(g, "{\"op\":\"log\",\"max\":5,\"oneline\":true}");
        ok(g, "{\"op\":\"branch\"}");
        Files.writeString(a.resolve("a.txt"), "again\n");
        ok(g, "{\"op\":\"restore\",\"paths\":[\"a.txt\"]}");
        ok(g, "{\"op\":\"switch\",\"branch\":\"side\",\"create\":true}");
        ok(g, "{\"op\":\"switch\",\"branch\":\"main\"}");
        ok(g, "{\"op\":\"push\",\"ref\":\"side\"}");
        ok(g, "{\"op\":\"fetch\"}");
        // The signed upstream commit reaches main through pull, and the current branch through switch's update: both
        // are
        // fast-forward merges, which merge.verifySignatures would make check with gpg.program.
        git(a, "reset", "-q", "--hard", "origin/main~2");
        ok(g, "{\"op\":\"pull\",\"ref\":\"main\"}");
        assertEquals("signed", out(a, "log", "-1", "--format=%s").strip());
        git(a, "switch", "-q", "-C", "up", "origin/main~2");
        git(a, "branch", "-q", "--set-upstream-to=origin/main");
        ok(g, "{\"op\":\"switch\",\"branch\":\"up\",\"update\":true}");
        assertEquals("signed", out(a, "log", "-1", "--format=%s").strip());
        ok(g, "{\"op\":\"switch\",\"branch\":\"main\"}");
    }

    private Path hostileClone(String dir) throws Exception {
        ok(ops(ws), "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"" + dir + "\"}");
        Path a = ws.resolve(dir);
        git(a, "config", "user.name", "T");
        git(a, "config", "user.email", "t@example.invalid");
        Files.writeString(a.resolve(".gitattributes"), "* diff=ev merge=ev\n");
        return a;
    }

    @Test
    void noOperationRunsAProgramTheRepositoryConfigNames() throws Exception {
        signedCommitUpstream();
        Path a = hostileClone("repo");
        for (String[] kv : localKeys(a)) {
            git(a, "config", kv[0], kv[1]);
        }
        everyOperation(a);
        assertEquals(List.of(), ran(a));
        // The markers work: git without JHarness's flags runs the repository's diff program.
        out(a, "diff", "HEAD~2");
        assertEquals(List.of("ran-diff-command"), ran(a));
    }

    @Test
    void noOperationRunsAProgramAnIncludedWorkspaceFileNames() throws Exception {
        signedCommitUpstream();
        Path a = hostileClone("repo");
        // The included files are in the workspace, where the agent can write: the repository config points at them.
        Path inc = a.resolve("included.cfg");
        Path cond = a.resolve("conditional.cfg");
        List<String[]> keys = localKeys(a);
        for (int i = 0; i < keys.size(); i++) {
            git(a, "config", "-f", (i % 2 == 0 ? inc : cond).toString(), keys.get(i)[0], keys.get(i)[1]);
        }
        git(a, "config", "include.path", inc.toString());
        git(a, "config", "includeIf.gitdir:" + a.resolve(".git") + ".path", cond.toString());
        for (String key : List.of("diff.external", "gpg.program")) {
            assertTrue(
                    out(a, "config", "--show-scope", "--get-regexp", "^" + key.replace(".", "\\.") + "$")
                            .startsWith("local\t"),
                    "git shows an included key with the scope of the file that includes it: " + key);
        }
        everyOperation(a);
        assertEquals(List.of(), ran(a));
        // The markers work: git without JHarness's flags runs the repository's diff program.
        out(a, "diff", "HEAD~2");
        assertEquals(List.of("ran-diff-command"), ran(a));
    }

    /** Review R2: a format the repository sets directly, not through an alias, verifies no signature in log or show either. */
    @Test
    void logAndShowVerifyNoSignatureWhateverFormatTheRepositorySets() throws Exception {
        signedCommitUpstream();
        Path a = hostileClone("repo");
        git(a, "config", "gpg.program", program(a, "gpg"));
        for (String format : List.of("format:%h %G?", "tformat:%GS", "%GK")) {
            git(a, "config", "format.pretty", format);
            GitOperations g = ops(a);
            ok(g, "{\"op\":\"log\",\"max\":3}");
            ok(g, "{\"op\":\"log\",\"max\":3,\"oneline\":true}");
            ok(g, "{\"op\":\"show\",\"rev\":\"HEAD\"}");
            assertEquals(List.of(), ran(a), format);
        }
        // The marker works: git without JHarness's flags verifies the signature with the repository's program.
        GitServer.sh(a, srv.git.toString(), "-c", "core.pager=cat", "log", "-1");
        assertEquals(List.of("ran-gpg"), ran(a));
    }

    /**
     * Review F2: a repository's {@code branch.sort} by signature is dropped, not just followed by JHarness's own sort, so
     * git checks no signature for the list (with no program to run, it would print "cannot run" lines into it).
     */
    @Test
    void theBranchListIgnoresTheRepositorysSortOrder() throws Exception {
        signedCommitUpstream();
        Path a = hostileClone("repo");
        git(a, "branch", "signed", "origin/main");
        git(a, "config", "gpg.program", program(a, "gpg"));
        git(a, "config", "branch.sort", "signature");
        ProcessResult r = ok(ops(a), "{\"op\":\"branch\"}");
        assertFalse(r.full().contains("cannot run"), r.full());
        assertEquals(
                List.of("* main", "  signed"), r.full().stripTrailing().lines().toList(), r.full());
        assertEquals(List.of(), ran(a));
    }

    /**
     * Review F2, R6: the branch list is the branches by name with git's markers ({@code * } current, {@code + } in another
     * worktree) and, when HEAD is detached, a first line {@code * (HEAD detached at <short sha>)}; here, with a branch in a
     * second worktree and HEAD detached at a commit, that equals {@code git branch --list} (which names a ref instead when
     * HEAD was detached at one). With the hostile config and {@code branch.sort} by signature, no call runs anything.
     */
    @Test
    void theBranchListReadsAsGitsOwnOnABranchAndDetachedAndRunsNothing() throws Exception {
        signedCommitUpstream();
        Path plain = hostileClone("plain");
        git(plain, "branch", "signed", "origin/main");
        git(plain, "worktree", "add", "-q", ws.resolve("plain-wt").toString(), "-b", "elsewhere");
        String listed = ok(ops(plain), "{\"op\":\"branch\"}").full();
        assertEquals(out(plain, "branch", "--list", "--no-color"), listed);
        assertTrue(listed.contains("+ elsewhere\n"), listed);
        String sha = out(plain, "rev-parse", "HEAD~1").strip();
        git(plain, "switch", "-q", "--detach", sha);
        String detached = ok(ops(plain), "{\"op\":\"branch\"}").full();
        assertEquals(out(plain, "branch", "--list", "--no-color"), detached);
        assertTrue(
                detached.startsWith("* (HEAD detached at "
                        + out(plain, "rev-parse", "--short", "HEAD").strip() + ")\n"),
                detached);

        Path a = hostileClone("repo");
        git(a, "branch", "signed", "origin/main");
        for (String[] kv : localKeys(a)) {
            git(a, "config", kv[0], kv[1]);
        }
        for (boolean detach : List.of(false, true)) {
            if (detach) {
                git(a, "switch", "-q", "--detach", out(a, "rev-parse", "HEAD~1").strip());
            }
            ProcessResult r = ok(ops(a), "{\"op\":\"branch\"}");
            assertFalse(r.full().contains("cannot run") || r.full().contains("error"), r.full());
            assertEquals(detach ? 3 : 2, r.full().lines().count(), r.full());
        }
        assertEquals(List.of(), ran(a));
    }

    @Test
    void keysOnlyANetworkOperationRunsAreRefusedDirectlyAndThroughAnInclude() throws Exception {
        Path a = hostileClone("repo");
        // Fetch negotiation runs core.alternateRefsCommand for each alternate object store; the repository can add one.
        Path other = ws.resolve("other");
        ok(ops(ws), "{\"op\":\"clone\",\"url\":\"" + srv.url() + "\",\"dir\":\"other\"}");
        Files.writeString(a.resolve(".git/objects/info/alternates"), other.resolve(".git/objects") + "\n");
        Path inc = a.resolve("included.cfg");
        List<String[]> keys = List.of(
                new String[] {"core.alternateRefsCommand", program(a, "alternate-refs")},
                new String[] {"remote.origin.vcs", "evil"},
                new String[] {"core.gitProxy", program(a, "git-proxy")});
        for (boolean included : List.of(false, true)) {
            for (String[] kv : keys) {
                if (included) {
                    Files.deleteIfExists(inc);
                    git(a, "config", "-f", inc.toString(), kv[0], kv[1]);
                    git(a, "config", "include.path", inc.toString());
                } else {
                    git(a, "config", kv[0], kv[1]);
                }
                for (String op : List.of("fetch", "pull", "push")) {
                    OperationException e = assertThrows(
                            OperationException.class,
                            () -> ops(a).run(req("{\"op\":\"" + op + "\",\"ref\":\"main\"}")),
                            kv[0] + " " + op);
                    assertTrue(e.getMessage().contains("the repository's own config sets"), e.getMessage());
                }
                git(a, "config", "--unset-all", included ? "include.path" : kv[0]);
            }
        }
        ok(ops(a), "{\"op\":\"fetch\"}");
        assertEquals(List.of(), ran(a));
    }
}
