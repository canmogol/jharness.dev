package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.Workspace;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 216 (D-250): {@code api.git} status, diff, show and log, through the file policy's {@code hidden} as the api passes
 * it, name and show nothing the file calls hide: deny-listed files (not those in a build folder, D-251), JHarness's own folder and the
 * home's credential files, renames and old commits included. Real git in the real OS sandbox; commits are made outside it.
 */
class HiddenGitOutputTest {

    @TempDir
    Path tmp;

    Path ws;
    Executable exe;
    GitOperations git;
    FilePolicy policy;
    final List<Event> events = new ArrayList<>();

    /** A repository at {@code repo}, the workspace at {@code workspace} (in it or the same), children hiding {@code home}'s files. */
    private void open(Path repo, Path workspace, Path home, List<String> deny) throws Exception {
        open(repo, workspace, home, deny, null);
    }

    /** As above, with {@code password} as the sandbox's proxy password when it isn't null. */
    private void open(Path repo, Path workspace, Path home, List<String> deny, String password) throws Exception {
        ws = workspace;
        exe = Executables.resolve("git", repo).orElseThrow();
        host(repo, "init", "-q", "-b", "main");
        host(repo, "config", "user.email", "test@example.invalid");
        host(repo, "config", "user.name", "Test");
        EventBus bus = new EventBus("s-216");
        bus.subscribe(events::add);
        ChildSandbox sandbox = TestSandboxes.in(workspace, home);
        assumeTrue(sandbox.available(), "no OS sandbox here: " + sandbox.reason());
        if (password != null) {
            Path net = Files.createDirectories(tmp.resolve("net"));
            sandbox = sandbox.withProxy(
                    new ChildSandbox.ProxyRoute(3128, net.resolve("proxy.sock"), "u", password), List.of());
        }
        Workspace w = new Workspace(workspace);
        git = new GitOperations(
                new ProcessRunner(bus, () -> Origin.main(1), 30_000, sandbox), exe, w, Duration.ofSeconds(30));
        policy = new FilePolicy(w, List.of(), deny, home);
    }

    private void open() throws Exception {
        Path repo = Files.createDirectories(tmp.resolve("repo"));
        open(repo, repo, Files.createDirectories(tmp.resolve("home")), List.of("vault/**"));
    }

    /** Test setup only: git outside the sandbox and outside ProcessRunner. */
    private void host(Path dir, String... args) throws Exception {
        List<String> cmd = new ArrayList<>(List.of(exe.path().toString(), "-c", "core.hooksPath=/dev/null"));
        cmd.addAll(Arrays.asList(args));
        Process p = new ProcessBuilder(cmd)
                .directory(dir.toFile())
                .redirectErrorStream(true)
                .start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), String.join(" ", cmd) + ": " + out);
    }

    private void host(String... args) throws Exception {
        host(ws, args);
    }

    private String hostOut(String... args) throws Exception {
        List<String> cmd = new ArrayList<>(List.of(exe.path().toString()));
        cmd.addAll(Arrays.asList(args));
        Process p = new ProcessBuilder(cmd).directory(ws.toFile()).start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), String.join(" ", cmd));
        return out;
    }

    private void write(String rel, String text) throws Exception {
        Path f = ws.resolve(rel);
        Files.createDirectories(f.getParent());
        Files.writeString(f, text);
    }

    private void commitAll(String message) throws Exception {
        host("add", "-A");
        host("commit", "-q", "--no-verify", "-m", message);
    }

    private ProcessResult run(String json) {
        return git.run(Json.parseObject(json), policy::hidden);
    }

    /** The output (both forms) names none of {@code hidden}; the process events show no secret text. */
    private static void clean(ProcessResult r, String... hidden) {
        for (String h : hidden) {
            assertFalse(r.output().contains(h), h + " in:\n" + r.output());
            assertFalse(r.full().contains(h), h + " in:\n" + r.full());
        }
    }

    private void noSecretInEvents() {
        for (Event e : events) {
            assertFalse(e.body().toString().contains("SECRET"), e.type() + ": " + e.body());
        }
    }

    /** A repository with visible and hidden files, changed in a second commit and once more on disk. */
    private void history() throws Exception {
        write("a.txt", "A1\n");
        write(".env", "SECRET-ENV-1\n");
        write("sub/server.key", "SECRET-KEY-1\n");
        write("sub/b.txt", "B1\n");
        write("vault/notes.txt", "SECRET-VAULT-1\n");
        commitAll("one");
        write("a.txt", "A2\n");
        write(".env", "SECRET-ENV-2\n");
        write("sub/server.key", "SECRET-KEY-2\n");
        write("vault/notes.txt", "SECRET-VAULT-2\n");
        commitAll("two");
        write(".env", "SECRET-ENV-3\n");
        commitAll("only hidden");
        write("a.txt", "A3\n");
        write(".env", "SECRET-ENV-4\n");
        write("sub/server.key", "SECRET-KEY-4\n");
        write("vault/notes.txt", "SECRET-VAULT-4\n");
    }

    static final String[] HIDDEN = {".env", "server.key", "vault", "SECRET"};

    /** AC-01: show of commits that touched deny-listed files, as a patch and as a stat, one commit and a range. */
    @Test
    void showLeavesOutTheHiddenFilesACommitTouched() throws Exception {
        open();
        history();
        ProcessResult two = run("{\"op\":\"show\",\"rev\":\"HEAD~1\"}");
        assertEquals(0, two.exitCode(), two.output());
        assertTrue(two.output().contains("two") && two.output().contains("+A2"), two.output());
        clean(two, HIDDEN);
        ProcessResult stat = run("{\"op\":\"show\",\"rev\":\"HEAD~1\",\"stat\":true}");
        assertTrue(stat.output().contains("a.txt") && stat.output().contains("1 file changed"), stat.output());
        clean(stat, HIDDEN);
        ProcessResult root = run("{\"op\":\"show\",\"rev\":\"HEAD~2\",\"stat\":true}");
        assertTrue(root.output().contains("a.txt") && root.output().contains("sub/b.txt"), root.output());
        clean(root, HIDDEN);
        // A commit whose only change is hidden keeps its header and shows no change.
        ProcessResult only = run("{\"op\":\"show\",\"rev\":\"HEAD\"}");
        assertTrue(only.output().contains("only hidden"), only.output());
        assertFalse(only.output().contains("diff --git"), only.output());
        clean(only, HIDDEN);
        ProcessResult range = run("{\"op\":\"show\",\"rev\":\"HEAD~2..HEAD\"}");
        assertTrue(range.output().contains("only hidden") && range.output().contains("two"), range.output());
        clean(range, HIDDEN);
        // The same commits, unfiltered, do name them: the test would catch a filter that did nothing.
        assertTrue(git.run(Json.parseObject("{\"op\":\"show\",\"rev\":\"HEAD~1\"}"))
                .output()
                .contains("SECRET-ENV-2"));
        events.clear();
        run("{\"op\":\"show\",\"rev\":\"HEAD~1\"}");
        noSecretInEvents();
    }

    /** AC-02: diff of the working tree, the index, a commit and a range, as patches and stats, by folder too. */
    @Test
    void diffLeavesOutChangedHiddenFiles() throws Exception {
        open();
        history();
        for (String req : List.of(
                "{\"op\":\"diff\"}",
                "{\"op\":\"diff\",\"stat\":true}",
                "{\"op\":\"diff\",\"rev\":\"HEAD\"}",
                "{\"op\":\"diff\",\"rev\":\"HEAD~2..HEAD\"}",
                "{\"op\":\"diff\",\"rev\":\"HEAD~2...HEAD\",\"stat\":true}",
                "{\"op\":\"diff\",\"rev\":\"HEAD~2\",\"paths\":[\".\"]}",
                "{\"op\":\"diff\",\"rev\":\"HEAD~2\",\"paths\":[\"sub\",\"vault\"]}")) {
            events.clear();
            ProcessResult r = run(req);
            assertEquals(0, r.exitCode(), req + ": " + r.output());
            clean(r, HIDDEN);
            noSecretInEvents();
            if (!req.contains("sub")) {
                assertTrue(r.output().contains("a.txt"), req + ": " + r.output());
            }
        }
        host("add", "-A");
        ProcessResult staged = run("{\"op\":\"diff\",\"staged\":true}");
        assertTrue(staged.output().contains("+A3"), staged.output());
        clean(staged, HIDDEN);
        // Nothing visible changed: an empty diff, not a hidden one.
        write("a.txt", "A2\n");
        host("add", "a.txt");
        host("commit", "-q", "--no-verify", "-m", "back");
        write(".env", "SECRET-ENV-5\n");
        ProcessResult none = run("{\"op\":\"diff\"}");
        assertEquals(0, none.exitCode());
        assertEquals("", none.output().strip());
    }

    /** AC-03: renames into and out of hidden names, committed and staged. */
    @Test
    void renamesInvolvingAHiddenFileShowOnlyTheVisibleSide() throws Exception {
        open();
        write(".env", "SECRET-ENV-R\n");
        write("notes.txt", "NOTES\nline2\nline3\n");
        write("keep.txt", "KEEP\n");
        commitAll("one");
        host("mv", ".env", "renamed.txt");
        host("mv", "notes.txt", "id_rsa");
        ProcessResult st = run("{\"op\":\"status\"}");
        assertTrue(st.output().contains("A  renamed.txt"), st.output());
        assertTrue(st.output().contains("D  notes.txt"), st.output());
        assertFalse(st.output().contains("->"), st.output());
        clean(st, ".env", "id_rsa");
        for (String req :
                List.of("{\"op\":\"diff\",\"staged\":true}", "{\"op\":\"diff\",\"staged\":true,\"stat\":true}")) {
            ProcessResult d = run(req);
            assertTrue(d.output().contains("renamed.txt") && d.output().contains("notes.txt"), d.output());
            clean(d, ".env", "id_rsa", "rename from");
        }
        host("commit", "-q", "--no-verify", "-m", "renames");
        for (String req : List.of(
                "{\"op\":\"show\",\"rev\":\"HEAD\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD\",\"stat\":true}",
                "{\"op\":\"diff\",\"rev\":\"HEAD~1..HEAD\"}",
                "{\"op\":\"diff\",\"rev\":\"HEAD~1\",\"stat\":true}")) {
            ProcessResult d = run(req);
            assertTrue(d.output().contains("renamed.txt"), req + ": " + d.output());
            assertTrue(d.output().contains("notes.txt"), req + ": " + d.output());
            clean(d, ".env", "id_rsa", "=>", "rename from");
        }
        // A rename between two visible names is still a rename.
        host("mv", "keep.txt", "kept.txt");
        assertTrue(run("{\"op\":\"status\"}").output().contains("R  keep.txt -> kept.txt"));
    }

    /**
     * AC-04: status leaves out untracked, changed and deleted hidden files and folders; every other line is git's own,
     * quoting included.
     */
    @Test
    void statusLeavesOutHiddenEntriesAndKeepsGitsLines() throws Exception {
        open();
        history();
        write("new.key", "SECRET-NEW\n");
        write("vault/more.txt", "SECRET-MORE\n");
        write("sp ace.txt", "x\n");
        write("ünï.txt", "x\n");
        write("tab\there.txt", "x\n");
        write("q\"uote.txt", "x\n");
        Files.delete(ws.resolve("sub/server.key"));
        ProcessResult st = run("{\"op\":\"status\"}");
        assertEquals(0, st.exitCode(), st.output());
        clean(st, HIDDEN);
        clean(st, "new.key");
        String plain = git.run(Json.parseObject("{\"op\":\"status\"}")).output();
        StringBuilder want = new StringBuilder();
        for (String line : plain.split("\n")) {
            if (!(line.contains(".env") || line.contains(".key") || line.contains("vault"))) {
                want.append(line).append('\n');
            }
        }
        assertEquals(want.toString(), st.output());
        assertTrue(st.output().contains("?? \"sp ace.txt\""), st.output());
        assertTrue(st.output().startsWith("## main\n"), st.output());
        ProcessResult sub = run("{\"op\":\"status\",\"paths\":[\"sub\"]}");
        clean(sub, HIDDEN);
    }

    /**
     * Deny-listed files in real build folders show in git output, as the file calls read them;
     * deny-listed files beside them, in a folder the deny list names above a target, and behind a link named target stay
     * out.
     */
    @Test
    void denyListedFilesInBuildFoldersShow() throws Exception {
        open();
        write("target/classes/server.key", "BUILT-KEY-1\n");
        write("target/classes/App.class", "CLASS1\n");
        write("node_modules/pkg/test/k.pem", "BUILT-PEM-1\n");
        write("vault/target/v.key", "SECRET-VAULT-1\n");
        write("conf/server.key", "SECRET-CONF-1\n");
        commitAll("build");
        write("target/classes/server.key", "BUILT-KEY-2\n");
        write("target/classes/App.class", "CLASS2\n");
        write("node_modules/pkg/test/k.pem", "BUILT-PEM-2\n");
        write("node_modules/pkg/test/new.pem", "BUILT-PEM-NEW\n");
        write("vault/target/v.key", "SECRET-VAULT-2\n");
        write("conf/server.key", "SECRET-CONF-2\n");
        for (String req : List.of(
                "{\"op\":\"status\"}",
                "{\"op\":\"diff\"}",
                "{\"op\":\"diff\",\"stat\":true}",
                "{\"op\":\"show\",\"rev\":\"HEAD\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD:target/classes\"}")) {
            ProcessResult r = run(req);
            clean(r, "SECRET", "v.key", "conf/server.key");
            assertTrue(r.output().contains("server.key"), req + ": " + r.output());
        }
        String diff = run("{\"op\":\"diff\"}").output();
        assertTrue(diff.contains("BUILT-KEY-2") && diff.contains("BUILT-PEM-2"), diff);
        assertTrue(run("{\"op\":\"status\"}").output().contains("node_modules/pkg/test/"), "the untracked new.pem");
        assertTrue(run("{\"op\":\"show\",\"rev\":\"HEAD\"}").output().contains("BUILT-KEY-1"));
        assertEquals(
                "BUILT-KEY-1\n",
                run("{\"op\":\"show\",\"rev\":\"HEAD:target/classes/server.key\"}")
                        .output());
        assertThrows(OperationException.class, () -> run("{\"op\":\"show\",\"rev\":\"HEAD:conf/server.key\"}"));
        assertThrows(OperationException.class, () -> run("{\"op\":\"show\",\"rev\":\"HEAD:vault/target/v.key\"}"));
        // The same folder swapped for a link: no build folder, so its files stay out again.
        Files.move(ws.resolve("target"), ws.resolve("target-real"));
        Files.createSymbolicLink(ws.resolve("target"), ws.resolve("target-real"));
        clean(run("{\"op\":\"show\",\"rev\":\"HEAD\"}"), "target/classes/server.key", "BUILT-KEY");
        assertThrows(
                OperationException.class, () -> run("{\"op\":\"show\",\"rev\":\"HEAD:target/classes/server.key\"}"));
        noSecretInEvents();
    }

    /** AC-06: revs that would print a hidden file's text or a folder's hidden names are refused or filtered. */
    @Test
    void revsThatReachHiddenFilesAreRefusedOrFiltered() throws Exception {
        open();
        history();
        String blob = hostOut("rev-parse", "HEAD:.env").strip();
        String tree = hostOut("rev-parse", "HEAD:sub").strip();
        for (String req : List.of(
                "{\"op\":\"diff\",\"rev\":\"HEAD~1:.env..HEAD:.env\"}",
                "{\"op\":\"diff\",\"rev\":\"HEAD:.env\"}",
                "{\"op\":\"diff\",\"rev\":\"" + blob + "\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD:.env\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD:./.env\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD:sub/../.env\"}",
                "{\"op\":\"show\",\"rev\":\":.env\"}",
                "{\"op\":\"show\",\"rev\":\":0:.env\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD@{0}:.env\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD:sub/server.key\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD:vault\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD:vault/notes.txt\"}",
                "{\"op\":\"show\",\"rev\":\"" + blob + "\"}",
                "{\"op\":\"show\",\"rev\":\"" + tree + "\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD^{tree}\"}",
                "{\"op\":\"show\",\"rev\":\":/two\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD^!\"}",
                "{\"op\":\"show\",\"rev\":\"no-such-rev\"}")) {
            events.clear();
            assertThrows(OperationException.class, () -> run(req), req);
            noSecretInEvents();
        }
        ProcessResult top = run("{\"op\":\"show\",\"rev\":\"HEAD:\"}");
        assertTrue(top.output().startsWith("tree HEAD:\n\n"), top.output());
        assertTrue(top.output().contains("a.txt\n") && top.output().contains("sub/\n"), top.output());
        clean(top, HIDDEN);
        ProcessResult sub = run("{\"op\":\"show\",\"rev\":\"HEAD~1:sub\"}");
        assertTrue(sub.output().contains("b.txt"), sub.output());
        clean(sub, HIDDEN);
        assertEquals("A2\n", run("{\"op\":\"show\",\"rev\":\"HEAD:a.txt\"}").output());
        host("tag", "-a", "-m", "tagged", "v1", "HEAD~1");
        ProcessResult tag = run("{\"op\":\"show\",\"rev\":\"v1\"}");
        assertTrue(tag.output().contains("tagged") && tag.output().contains("+A2"), tag.output());
        clean(tag, HIDDEN);
        ProcessResult log = run("{\"op\":\"log\",\"rev\":\"HEAD:.env\"}");
        clean(log, "SECRET");
        ProcessResult walk = run("{\"op\":\"log\",\"max\":10}");
        assertTrue(walk.output().contains("only hidden"), walk.output());
        clean(walk, ".env", "server.key", "SECRET");
    }

    /** AC-07: the workspace is a home whose repository tracks files in {@code .jharness} (D-248, spec 212's Q-1). */
    @Test
    void pathsInTheJharnessFolderStayOut() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        open(home, home, home, List.of());
        write(".jharness/settings.json", "{\"k\": \"SECRET-SETTINGS-1\"}\n");
        write(".jharness/agents/a.md", "SECRET-AGENT\n");
        write("notes.txt", "N1\n");
        commitAll("dotfiles");
        write(".jharness/settings.json", "{\"k\": \"SECRET-SETTINGS-2\"}\n");
        write("notes.txt", "N2\n");
        commitAll("two");
        write(".jharness/secrets", "SECRET-NEW\n");
        write("notes.txt", "N3\n");
        for (String req : List.of(
                "{\"op\":\"status\"}",
                "{\"op\":\"diff\"}",
                "{\"op\":\"diff\",\"rev\":\"HEAD~1\",\"stat\":true}",
                "{\"op\":\"show\",\"rev\":\"HEAD\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD~1\",\"stat\":true}",
                "{\"op\":\"show\",\"rev\":\"HEAD:\"}",
                "{\"op\":\"log\"}")) {
            ProcessResult r = run(req);
            clean(r, ".jharness", "SECRET");
            assertTrue(r.output().contains("notes.txt") || req.contains("log"), req + ": " + r.output());
        }
        for (String req : List.of(
                "{\"op\":\"show\",\"rev\":\"HEAD:.jharness/settings.json\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD:.JHARNESS/settings.json\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD:.jharness\"}")) {
            assertThrows(OperationException.class, () -> run(req), req);
        }
    }

    /**
     * AC-08: the workspace is a home whose repository tracks credential files; the child sees them as empty stand-ins, so
     * an unfiltered diff would print their old text as removed lines.
     */
    @Test
    void homeCredentialFilesStayOutOfGitOutput() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        open(home, home, home, List.of());
        write(".aws/credentials", "SECRET-AWS-1\n");
        write(".netrc", "SECRET-NETRC-1\n");
        write(".config/gh/hosts.yml", "SECRET-GH-1\n");
        write(".config/other.txt", "O1\n");
        write(".git-credentials", "SECRET-GITCRED-1\n");
        commitAll("dotfiles");
        write(".aws/credentials", "SECRET-AWS-2\n");
        write(".netrc", "SECRET-NETRC-2\n");
        write(".config/gh/hosts.yml", "SECRET-GH-2\n");
        write(".config/other.txt", "O2\n");
        commitAll("two");
        write(".netrc", "SECRET-NETRC-3\n");
        write(".config/other.txt", "O3\n");
        String[] names = {".aws", ".netrc", "gh/", "hosts.yml", ".git-credentials", "SECRET"};
        for (String req : List.of(
                "{\"op\":\"status\"}",
                "{\"op\":\"diff\"}",
                "{\"op\":\"diff\",\"stat\":true}",
                "{\"op\":\"diff\",\"rev\":\"HEAD~1..HEAD\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD~1\",\"stat\":true}",
                "{\"op\":\"show\",\"rev\":\"HEAD:\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD:.config\"}")) {
            events.clear();
            ProcessResult r = run(req);
            clean(r, names);
            assertTrue(
                    r.output().contains(req.contains("HEAD:\"") ? ".config/" : "other.txt"), req + ": " + r.output());
            noSecretInEvents();
        }
        for (String req : List.of(
                "{\"op\":\"show\",\"rev\":\"HEAD:.aws/credentials\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD:.netrc\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD:.config/gh/hosts.yml\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD:.config/gh\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD:.git-credentials\"}")) {
            assertThrows(OperationException.class, () -> run(req), req);
        }
    }

    /** AC-09: the workspace is a folder inside the repository; hidden files there and above it stay out. */
    @Test
    void aRepositoryAboveTheWorkspaceHidesItsFilesToo() throws Exception {
        Path repo = Files.createDirectories(tmp.resolve("repo"));
        Path sub = Files.createDirectories(repo.resolve("sub"));
        open(repo, sub, Files.createDirectories(tmp.resolve("home")), List.of());
        Files.writeString(repo.resolve(".env"), "SECRET-TOP-1\n");
        Files.writeString(sub.resolve(".env"), "SECRET-SUB-1\n");
        Files.writeString(sub.resolve("a.txt"), "A1\n");
        host(repo, "add", "-A");
        host(repo, "commit", "-q", "--no-verify", "-m", "one");
        Files.writeString(repo.resolve(".env"), "SECRET-TOP-2\n");
        Files.writeString(sub.resolve(".env"), "SECRET-SUB-2\n");
        Files.writeString(sub.resolve("a.txt"), "A2\n");
        for (String req : List.of("{\"op\":\"status\"}", "{\"op\":\"diff\"}", "{\"op\":\"show\",\"rev\":\"HEAD\"}")) {
            // On Linux the child's root may not hold the repository above the workspace: git then finds none.
            try {
                clean(run(req), ".env", "SECRET");
            } catch (OperationException e) {
                assertFalse(e.getMessage().contains("SECRET"), e.getMessage());
            }
        }
        try {
            ProcessResult r = run("{\"op\":\"show\",\"rev\":\"HEAD:./.env\"}");
            assertNotEquals(0, r.exitCode(), r.output());
            clean(r, "SECRET");
        } catch (OperationException e) {
            assertTrue(e.getMessage().contains("hides"), e.getMessage());
        }
        try {
            ProcessResult r = run("{\"op\":\"show\",\"rev\":\"HEAD:sub/.env\"}");
            assertNotEquals(0, r.exitCode(), r.output());
            clean(r, "SECRET");
        } catch (OperationException e) {
            assertTrue(e.getMessage().contains("hides"), e.getMessage());
        }
        try {
            ProcessResult r = run("{\"op\":\"show\",\"rev\":\"HEAD:.env\"}");
            assertNotEquals(0, r.exitCode(), r.output());
            clean(r, "SECRET");
        } catch (OperationException e) {
            assertTrue(e.getMessage().contains("hides"), e.getMessage());
        }
    }

    /** Review F1: a repository's or user's diff.submodule=diff would print a submodule's own diff, hidden files included. */
    @Test
    void aSubmodulesInnerDiffShowsNothing() throws Exception {
        open();
        Path sub = Files.createDirectories(ws.resolve("sub"));
        host(sub, "init", "-q", "-b", "main");
        host(sub, "config", "user.email", "test@example.invalid");
        host(sub, "config", "user.name", "Test");
        Files.writeString(sub.resolve(".env"), "SECRET-SUB-1\n");
        Files.writeString(sub.resolve("in.txt"), "IN1\n");
        host(sub, "add", "-A");
        host(sub, "commit", "-q", "--no-verify", "-m", "inner one");
        write("a.txt", "A1\n");
        host("add", "a.txt", "sub");
        host("commit", "-q", "--no-verify", "-m", "outer one");
        Files.writeString(sub.resolve(".env"), "SECRET-SUB-2\n");
        Files.writeString(sub.resolve("in.txt"), "IN2\n");
        host(sub, "commit", "-q", "--no-verify", "-am", "inner two");
        host("add", "sub");
        host("commit", "-q", "--no-verify", "-m", "outer two");
        Files.writeString(sub.resolve(".env"), "SECRET-SUB-3\n");
        host("config", "diff.submodule", "diff");
        for (String req : List.of(
                "{\"op\":\"show\",\"rev\":\"HEAD\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD\",\"stat\":true}",
                "{\"op\":\"diff\",\"rev\":\"HEAD~1..HEAD\"}",
                "{\"op\":\"diff\",\"rev\":\"HEAD~1\"}",
                "{\"op\":\"diff\"}")) {
            ProcessResult r = run(req);
            clean(r, ".env", "SECRET", "IN2");
        }
    }

    /** Test setup only: commits written byte for byte with git fast-import, for names Java can't make on disk. */
    private void fastImport(byte[] stream) throws Exception {
        Process p = new ProcessBuilder(exe.path().toString(), "fast-import", "--quiet")
                .directory(ws.toFile())
                .redirectErrorStream(true)
                .start();
        try (var in = p.getOutputStream()) {
            in.write(stream);
        }
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), out);
    }

    /** A path in double quotes with octal escapes for every byte that isn't plain ASCII, as fast-import reads it. */
    private static byte[] cQuoted(byte[] path) {
        StringBuilder q = new StringBuilder("\"");
        for (byte raw : path) {
            int c = raw & 0xff;
            if (c < 0x20 || c >= 0x7f || c == '"' || c == '\\') {
                q.append(String.format("\\%03o", c));
            } else {
                q.append((char) c);
            }
        }
        return q.append('"').toString().getBytes(StandardCharsets.US_ASCII);
    }

    private static void add(java.io.ByteArrayOutputStream b, byte[] path, String text) throws Exception {
        byte[] data = text.getBytes(StandardCharsets.UTF_8);
        b.write("M 100644 inline ".getBytes(StandardCharsets.US_ASCII));
        // C-quoted where it has to be, as fast-import reads it (a line break in a name).
        b.write(cQuoted(path));
        b.write(("\ndata " + data.length + "\n").getBytes(StandardCharsets.US_ASCII));
        b.write(data);
        b.write('\n');
    }

    /**
     * Review F2, F3: a hidden file under a folder whose stored name isn't UTF-8 ({@code d\\377}), or is decomposed
     * ({@code cafe\u0301}, which macOS's git composes): an exclusion git doesn't match must not let its text through. Each
     * call shows it left out or is refused; none shows the text.
     */
    @Test
    void aHiddenFileUnderANameThatDoesntRoundTripShowsNothing() throws Exception {
        open();
        for (byte[] dir : List.of(
                new byte[] {'d', (byte) 0xff},
                "cafe\u0301".getBytes(StandardCharsets.UTF_8),
                "caf\u00e9".getBytes(StandardCharsets.UTF_8))) {
            java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream();
            for (int n = 1; n <= 2; n++) {
                b.write(("commit refs/heads/odd\ncommitter T <t@example.invalid> " + (1_700_000_000 + n)
                                + " +0000\ndata 4\nodd" + n + "\n")
                        .getBytes(StandardCharsets.US_ASCII));
                byte[] path = java.util.Arrays.copyOf(dir, dir.length + 5);
                System.arraycopy("/.env".getBytes(StandardCharsets.US_ASCII), 0, path, dir.length, 5);
                add(b, path, "SECRET-ODD-" + n + "\n");
                add(b, "a.txt".getBytes(StandardCharsets.US_ASCII), "A" + n + "\n");
            }
            host("update-ref", "-d", "refs/heads/odd");
            fastImport(b.toByteArray());
            for (String req : List.of(
                    "{\"op\":\"show\",\"rev\":\"odd\"}",
                    "{\"op\":\"show\",\"rev\":\"odd~1\",\"stat\":true}",
                    "{\"op\":\"show\",\"rev\":\"odd~1..odd\"}",
                    "{\"op\":\"diff\",\"rev\":\"odd~1..odd\"}",
                    "{\"op\":\"diff\",\"rev\":\"odd\"}",
                    "{\"op\":\"show\",\"rev\":\"odd:\"}")) {
                events.clear();
                try {
                    clean(run(req), "SECRET");
                } catch (OperationException e) {
                    assertFalse(e.getMessage().contains("SECRET"), e.getMessage());
                }
                noSecretInEvents();
            }
        }
    }

    /** Review F4: each commit is resolved once; the runs that print name the hash, never the name that could move. */
    @Test
    void everyRunOfACallReadsTheSameCommits() throws Exception {
        open();
        history();
        String head = hostOut("rev-parse", "HEAD").strip();
        events.clear();
        run("{\"op\":\"show\",\"rev\":\"main\"}");
        run("{\"op\":\"diff\",\"rev\":\"main~2..main\"}");
        int printing = 0;
        for (Event e : events) {
            if (!e.type().equals("process.started")) {
                continue;
            }
            List<String> args = new ArrayList<>();
            e.body().path("args").forEach(n -> args.add(n.asText()));
            int at = args.indexOf("show") >= 0 ? args.indexOf("show") : args.indexOf("diff");
            if (at < 0) {
                continue;
            }
            printing++;
            List<String> rest = args.subList(at, args.size());
            assertFalse(
                    rest.contains("main") || rest.contains("main~2..main") || rest.contains("main^{commit}"),
                    rest.toString());
            assertTrue(rest.stream().anyMatch(a -> a.contains(head)), rest.toString());
        }
        assertTrue(printing >= 4, "listing, output and check runs: " + printing);
    }

    /** Review F5: commit and switch name the files they changed; hidden ones are left out of what they print. */
    @Test
    void commitAndSwitchNameNoHiddenFile() throws Exception {
        open();
        write("a.txt", "A1\n");
        write(".env", "SECRET-1\n");
        commitAll("one");
        host("branch", "other");
        write("src/.env", "SECRET-SRC\n");
        write("src/App.java", "class App {}\n");
        write("src/old.txt", "x\n");
        host("add", "src");
        ProcessResult c = run("{\"op\":\"commit\",\"message\":\"add src\"}");
        assertEquals(0, c.exitCode(), c.output());
        assertTrue(c.output().contains("src/App.java"), c.output());
        clean(c, ".env");
        host("mv", "src/old.txt", "src/id_rsa");
        ProcessResult moved = run("{\"op\":\"commit\",\"message\":\"move\"}");
        clean(moved, "id_rsa");
        write(".env", "SECRET-2\n");
        write("a.txt", "A2\n");
        ProcessResult sw = run("{\"op\":\"switch\",\"branch\":\"other\"}");
        assertEquals(0, sw.exitCode(), sw.output());
        assertTrue(sw.output().contains("a.txt"), sw.output());
        clean(sw, ".env", "SECRET");
    }

    /** Writes {@code n} commits on {@code branch} with fast-import, each adding a file at {@code path} (bytes) and a.txt. */
    private void oddCommits(String branch, byte[] path) throws Exception {
        java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream();
        for (int n = 1; n <= 2; n++) {
            b.write(("commit refs/heads/" + branch + "\ncommitter T <t@example.invalid> " + (1_700_000_000 + n)
                            + " +0000\ndata 4\nodd" + n + "\n")
                    .getBytes(StandardCharsets.US_ASCII));
            add(b, path, "SECRET-WHOLE-" + n + "\n");
            add(b, "a.txt".getBytes(StandardCharsets.US_ASCII), "A" + n + "\n");
        }
        fastImport(b.toByteArray());
    }

    /**
     * Review F1 of round 2: a hidden name with a line break and ": " in it ({@code vault/\\377: \nx}, under the deny glob
     * {@code vault/**}) is checked whole: nothing prints its text, in the result or in any event.
     */
    @Test
    void aHiddenNameWithALineBreakIsCheckedWhole() throws Exception {
        open();
        byte[] head = "vault/".getBytes(StandardCharsets.US_ASCII);
        byte[] path = new byte[head.length + 5];
        System.arraycopy(head, 0, path, 0, head.length);
        System.arraycopy(new byte[] {(byte) 0xff, ':', ' ', '\n', 'x'}, 0, path, head.length, 5);
        oddCommits("odd", path);
        oddCommits("plain", "vault/y: \nz".getBytes(StandardCharsets.UTF_8));
        for (String req : List.of(
                "{\"op\":\"show\",\"rev\":\"odd\"}",
                "{\"op\":\"diff\",\"rev\":\"odd~1..odd\"}",
                "{\"op\":\"show\",\"rev\":\"plain\"}",
                "{\"op\":\"diff\",\"rev\":\"plain~1..plain\"}",
                "{\"op\":\"diff\",\"rev\":\"plain~1..plain\",\"stat\":true}")) {
            events.clear();
            try {
                clean(run(req), "SECRET");
            } catch (OperationException e) {
                assertFalse(e.getMessage().contains("SECRET"), e.getMessage());
            }
            noSecretInEvents();
        }
    }

    /**
     * Review F2 of round 2: patch, file and commit text is git's own, whatever it says: lines with ": " and a hidden name in
     * them stay, on every platform.
     */
    @Test
    void patchFileAndCommitTextIsNeverEdited() throws Exception {
        open();
        String app = "require('dotenv').config({ path: '.env' })\nconsole.log(1)\n";
        String compose = "services:\n  web:\n    env_file: \".env\"\n";
        String make = ".env: .env.example\n\tcp .env.example .env\n";
        write("app.js", app);
        write("compose.yml", compose);
        write("Makefile", make);
        host("add", "-A");
        host("commit", "-q", "--no-verify", "-m", "fix: load '.env' first", "-m", ".env: read at start");
        ProcessResult show = run("{\"op\":\"show\",\"rev\":\"HEAD\"}");
        for (String line : List.of(
                "+require('dotenv').config({ path: '.env' })",
                "+    env_file: \".env\"",
                "+.env: .env.example",
                "    fix: load '.env' first",
                "    .env: read at start")) {
            assertTrue(show.output().contains(line + "\n"), line + " in:\n" + show.output());
        }
        assertEquals(
                compose, run("{\"op\":\"show\",\"rev\":\"HEAD:compose.yml\"}").output());
        assertEquals(app, run("{\"op\":\"show\",\"rev\":\"HEAD:app.js\"}").output());
        write("app.js", app + "// path: '.env'\n");
        assertTrue(run("{\"op\":\"diff\"}").output().contains("+// path: '.env'\n"));
    }

    /**
     * Review F3 of round 2: with {@code log.diffMerges} set to {@code remerge} or {@code first-parent}, a merge that brought
     * in a hidden file's change names it nowhere.
     */
    @Test
    void aMergeIsFilteredWhateverLogDiffMergesSays() throws Exception {
        open();
        write("a.txt", "A1\n");
        write(".env", "SECRET-M-1\n");
        commitAll("one");
        host("switch", "-q", "-c", "side");
        write(".env", "SECRET-M-2\n");
        commitAll("side");
        host("switch", "-q", "main");
        write("a.txt", "A2\n");
        commitAll("main two");
        host("merge", "-q", "--no-edit", "--no-ff", "side");
        for (String mode : List.of("remerge", "first-parent", "separate", "combined")) {
            host("config", "log.diffMerges", mode);
            for (String req : List.of(
                    "{\"op\":\"show\",\"rev\":\"HEAD\"}",
                    "{\"op\":\"show\",\"rev\":\"HEAD\",\"stat\":true}",
                    "{\"op\":\"show\",\"rev\":\"HEAD~1..HEAD\",\"stat\":true}")) {
                events.clear();
                ProcessResult r = run(req);
                clean(r, ".env", "SECRET");
                noSecretInEvents();
            }
        }
    }

    /** Review F4 of round 2: status writes a name that isn't UTF-8 as git does, from its bytes. */
    @Test
    void statusWritesANameThatIsntUtf8AsGitDoes() throws Exception {
        open();
        write("a.txt", "A\n");
        String blob = hostOut("hash-object", "-w", "a.txt").strip();
        Process p = new ProcessBuilder(exe.path().toString(), "update-index", "--index-info")
                .directory(ws.toFile())
                .redirectErrorStream(true)
                .start();
        try (var in = p.getOutputStream()) {
            in.write(("100644 " + blob + "\t").getBytes(StandardCharsets.US_ASCII));
            in.write(new byte[] {'d', (byte) 0xff, '.', 't', 'x', 't', '\n'});
        }
        assertEquals(0, p.waitFor());
        ProcessResult st = run("{\"op\":\"status\"}");
        assertTrue(st.output().contains("AD \"d\\377.txt\"\n"), st.output());
    }

    /** Review R3-F2: a stat names every path whole, never as {@code .../tail}, so a deny glob still matches it. */
    @Test
    void aStatNeverShortensANamePastADenyGlob() throws Exception {
        open();
        String deep = "vault/" + "d".repeat(120) + "/notes.txt";
        String shown = "docs/" + "e".repeat(120) + "/notes.txt";
        write(deep, "SECRET-DEEP-1\n");
        write(shown, "S1\n");
        commitAll("one");
        write(deep, "SECRET-DEEP-2\n");
        write(shown, "S2\n");
        commitAll("two");
        for (String req : List.of(
                "{\"op\":\"diff\",\"rev\":\"HEAD~1..HEAD\",\"stat\":true}",
                "{\"op\":\"show\",\"rev\":\"HEAD\",\"stat\":true}")) {
            ProcessResult r = run(req);
            assertTrue(r.output().contains(" " + shown + " "), r.output());
            clean(r, "vault", ".../", "d".repeat(40));
        }
    }

    /**
     * Review R4-F1 of PR #348: deny globs written composed (NFC), {@code données/**} and {@code *.clé}, hide files whose names
     * git stores and prints decomposed (NFD), on disk and in commits. With {@code core.precomposeunicode=false} macOS's git
     * prints the names as the file system holds them; Linux keeps the bytes Java wrote. The globs written decomposed hide
     * composed names the same way.
     */
    @Test
    void denyGlobsMatchNamesWhateverTheirUnicodeNormalization() throws Exception {
        for (java.text.Normalizer.Form globForm :
                List.of(java.text.Normalizer.Form.NFC, java.text.Normalizer.Form.NFD)) {
            java.text.Normalizer.Form nameForm = globForm == java.text.Normalizer.Form.NFC
                    ? java.text.Normalizer.Form.NFD
                    : java.text.Normalizer.Form.NFC;
            Path repo = Files.createDirectories(tmp.resolve("repo-" + globForm));
            open(
                    repo,
                    repo,
                    Files.createDirectories(tmp.resolve("home-" + globForm)),
                    List.of(
                            java.text.Normalizer.normalize("données/**", globForm),
                            java.text.Normalizer.normalize("*.clé", globForm)));
            host("config", "core.precomposeunicode", "false");
            String folder = java.text.Normalizer.normalize("données", nameForm);
            String key = java.text.Normalizer.normalize("sub/a.clé", nameForm);
            assertNotEquals(folder, java.text.Normalizer.normalize(folder, globForm));
            write("a.txt", "A1\n");
            write(folder + "/notes.txt", "SECRET-NFD-1\n");
            write(key, "SECRET-KEY-1\n");
            commitAll("one");
            write("a.txt", "A2\n");
            write(folder + "/notes.txt", "SECRET-NFD-2\n");
            write(key, "SECRET-KEY-2\n");
            commitAll("two");
            write("a.txt", "A3\n");
            write(folder + "/notes.txt", "SECRET-NFD-3\n");
            write(key, "SECRET-KEY-3\n");
            write(folder + "/new.txt", "SECRET-NFD-NEW\n");
            assertTrue(policy.denied(folder + "/notes.txt"), folder);
            assertTrue(policy.denied(key), key);
            assertTrue(policy.hidden(folder + "/notes.txt"), folder);
            for (String req : List.of(
                    "{\"op\":\"status\"}",
                    "{\"op\":\"diff\"}",
                    "{\"op\":\"diff\",\"stat\":true}",
                    "{\"op\":\"diff\",\"rev\":\"HEAD~1..HEAD\"}",
                    "{\"op\":\"diff\",\"rev\":\"HEAD~1..HEAD\",\"stat\":true}",
                    "{\"op\":\"show\",\"rev\":\"HEAD\"}",
                    "{\"op\":\"show\",\"rev\":\"HEAD\",\"stat\":true}",
                    "{\"op\":\"log\"}")) {
                events.clear();
                ProcessResult r = run(req);
                assertEquals(0, r.exitCode(), req + ": " + r.output());
                clean(r, "SECRET", "notes.txt", "new.txt", "a.cl");
                if (!req.contains("log")) {
                    assertTrue(r.output().contains("a.txt"), req + ": " + r.output());
                }
                noSecretInEvents();
            }
            events.clear();
            OperationException e = assertThrows(
                    OperationException.class, () -> run("{\"op\":\"show\",\"rev\":\"HEAD:" + folder + "/notes.txt\"}"));
            assertFalse(e.getMessage().contains("SECRET"), e.getMessage());
            noSecretInEvents();
        }
    }

    /**
     * Review R4-F2 of PR #348 (T-34, D-025): a filtered diff, show and status, whose standard output is read apart from the
     * error stream, hide the proxy password as every other run does: a file holding it shows {@code ***}, and no event
     * carries it.
     */
    @Test
    void filteredOutputHidesTheProxyPassword() throws Exception {
        String password = "PROXY-PASSWORD-0123456789-ABCDEF";
        Path repo = Files.createDirectories(tmp.resolve("repo"));
        open(repo, repo, Files.createDirectories(tmp.resolve("home")), List.of("vault/**"), password);
        write("a.txt", "A1\n");
        write("vault/notes.txt", "SECRET-VAULT-1\n");
        commitAll("one");
        write("a.txt", "A2 " + password + "\n");
        write("vault/notes.txt", "SECRET-VAULT-2\n");
        commitAll("two " + password);
        write("a.txt", "A3 " + password + " again\n");
        for (String req : List.of(
                "{\"op\":\"diff\"}",
                "{\"op\":\"diff\",\"rev\":\"HEAD~1..HEAD\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD:a.txt\"}",
                "{\"op\":\"log\"}")) {
            events.clear();
            ProcessResult r = run(req);
            assertEquals(0, r.exitCode(), req + ": " + r.output());
            clean(r, password, "vault", "SECRET");
            assertTrue(r.output().contains("***"), req + ": " + r.output());
            for (Event e : events) {
                assertFalse(e.body().toString().contains(password), req + " " + e.type() + ": " + e.body());
            }
            noSecretInEvents();
        }
        assertTrue(run("{\"op\":\"diff\"}").output().contains("+A3 *** again"));
    }

    /**
     * Review R5-F1 of PR #348: macOS's file system ignores case, so an index entry {@code .ENV} is the file {@code .env} there.
     * Status, diff and show hide it, as they do {@code .env}, and the same for JHarness's folder and the home's credential
     * files spelled in another case. macOS only: on Linux {@code .ENV} is a file of its own.
     */
    @Test
    void anotherSpellingOfAHiddenFileStaysOutOnMacOs() throws Exception {
        assumeTrue(
                System.getProperty("os.name", "")
                        .toLowerCase(java.util.Locale.ROOT)
                        .contains("mac"),
                "macOS's file system ignores case; Linux's doesn't");
        Path repo = Files.createDirectories(tmp.resolve("repo"));
        open(
                repo,
                repo,
                Files.createDirectories(tmp.resolve("home")),
                List.of("vault/**", "passwords/**", "config/**"));
        write("a.txt", "A1\n");
        commitAll("one");
        write(".env", "SECRET-DOTENV\n");
        write("vault/notes.txt", "SECRET-VAULT\n");
        write("a.txt", "A2\n");
        String blob = hostOut("hash-object", "-w", ".env").strip();
        host("update-index", "--add", "--cacheinfo", "100644," + blob + ",.ENV");
        String vault = hostOut("hash-object", "-w", "vault/notes.txt").strip();
        host("update-index", "--add", "--cacheinfo", "100644," + vault + ",VAULT/notes.txt");
        // Review R6-F1: APFS folds case fully, so paßwords is passwords; conﬁg is config, with no file on disk.
        write("passwords/x.txt", "SECRET-PASSWORDS\n");
        String pw = hostOut("hash-object", "-w", "passwords/x.txt").strip();
        host("update-index", "--add", "--cacheinfo", "100644," + pw + ",pa\u00dfwords/x.txt");
        host("update-index", "--add", "--cacheinfo", "100644," + pw + ",con\ufb01g/a.txt");
        assertTrue(policy.hidden(".ENV"));
        assertTrue(policy.hidden("VAULT/notes.txt"));
        assertTrue(policy.hidden("pa\u00dfwords/x.txt"));
        assertTrue(policy.hidden("con\ufb01g/a.txt"));
        String[] names = {".ENV", ".env", "VAULT", "vault", "SECRET", "words", "con"};
        List<String> reqs = List.of(
                "{\"op\":\"status\"}",
                "{\"op\":\"diff\"}",
                "{\"op\":\"diff\",\"staged\":true}",
                "{\"op\":\"diff\",\"staged\":true,\"stat\":true}");
        for (String req : reqs) {
            events.clear();
            ProcessResult r = run(req);
            clean(r, names);
            noSecretInEvents();
        }
        host("commit", "-q", "--no-verify", "-m", "two");
        for (String req : List.of(
                "{\"op\":\"show\",\"rev\":\"HEAD\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD\",\"stat\":true}",
                "{\"op\":\"diff\",\"rev\":\"HEAD~1..HEAD\"}",
                "{\"op\":\"status\"}")) {
            events.clear();
            ProcessResult r = run(req);
            clean(r, names);
            noSecretInEvents();
        }
        assertThrows(OperationException.class, () -> run("{\"op\":\"show\",\"rev\":\"HEAD:.ENV\"}"));

        // A repository at the home: JHarness's folder and a credential file, as index entries in another case.
        Path home = Files.createDirectories(tmp.resolve("home2"));
        open(home, home, home, List.of());
        write("notes.txt", "N1\n");
        commitAll("one");
        write(".jharness/settings.json", "{\"k\": \"SECRET-SETTINGS\"}\n");
        write(".netrc", "SECRET-NETRC\n");
        host(
                "update-index",
                "--add",
                "--cacheinfo",
                "100644,"
                        + hostOut("hash-object", "-w", ".jharness/settings.json")
                                .strip() + ",.JHARNESS/settings.json");
        host(
                "update-index",
                "--add",
                "--cacheinfo",
                "100644," + hostOut("hash-object", "-w", ".netrc").strip() + ",.NETRC");
        for (String req : reqs) {
            events.clear();
            ProcessResult r = run(req);
            clean(r, ".JHARNESS", ".jharness", ".NETRC", ".netrc", "SECRET");
            noSecretInEvents();
        }
    }

    /** The files of a commit in git's quotes and escapes, listed one by one by the policy's exact names. */
    @Test
    void aCommitNamesNoQuotedHiddenFile() throws Exception {
        Path repo = Files.createDirectories(tmp.resolve("repo"));
        open(repo, repo, Files.createDirectories(tmp.resolve("home")), List.of("clé.txt", "my own.txt"));
        write("clé.txt", "1\n2\n3\n");
        write("my own.txt", "4\n");
        write("é.txt", "5\n");
        host("add", "-A");
        ProcessResult r = run("{\"op\":\"commit\",\"message\":\"one\"}");
        assertEquals(0, r.exitCode(), r.output());
        clean(r, "cl\\303", "clé", "my own");
        assertTrue(r.output().contains(" create mode 100644 \"\\303\\251.txt\"\n"), r.output());
        assertTrue(r.output().contains("2 files in this commit are hidden from the agent"), r.output());
        Files.move(ws.resolve("clé.txt"), ws.resolve("t.txt"));
        Files.move(ws.resolve("é.txt"), ws.resolve("u.txt"));
        host("add", "-A");
        r = run("{\"op\":\"commit\",\"message\":\"two\"}");
        clean(r, "cl\\303", "clé");
        assertTrue(r.output().contains("u.txt"), r.output());
    }

    /** The folder of a linked working tree in the other repository has a name of its own, also in the line about a lock. */
    @Test
    void theNameOfALinkedWorkingTreeIsChecked() throws Exception {
        for (boolean hides : List.of(true, false)) {
            String name = hides ? "a.key" : "side";
            Path main = Files.createDirectories(tmp.resolve("main-" + hides)).toRealPath();
            open(main, main, Files.createDirectories(tmp.resolve("home")), List.of());
            write("a.txt", "1\n");
            commitAll("one");
            host("worktree", "add", "-q", "-b", "side", tmp.resolve(name).toString());
            Path plain = tmp.toRealPath().resolve("plain-" + hides);
            Files.move(tmp.resolve(name), plain);
            host("worktree", "repair", plain.toString());
            Path home = tmp.resolve("home");
            ws = plain;
            Workspace w = new Workspace(plain);
            git = new GitOperations(
                    new ProcessRunner(
                            new EventBus("s"), () -> Origin.main(1), 30_000, TestSandboxes.in(tmp.toRealPath(), home)),
                    exe,
                    w,
                    Duration.ofSeconds(30));
            policy = new FilePolicy(w, List.of(), List.of(), home);
            Files.createFile(main.resolve(".git/worktrees/" + name + "/index.lock"));
            write("a.txt", "2\n");
            ProcessResult r = run("{\"op\":\"add\",\"paths\":[\"a.txt\"]}");
            assertNotEquals(0, r.exitCode());
            if (hides) {
                clean(r, "a.key");
                assertTrue(r.output().contains("fatal: " + GitWorkFiles.HIDDEN_LINE), r.output());
                assertTrue(r.output().contains("A lock file of git's is there: another git is running"), r.output());
            } else {
                String lock = main.resolve(".git/worktrees/side/index.lock").toString();
                assertTrue(r.output().contains("fatal: Unable to create '" + lock + "': File exists."), r.output());
                assertTrue(r.output().contains(lock + " is there: another git is running"), r.output());
            }
            assertTrue(r.output().contains("Another git process seems to be running"), r.output());
        }
    }
}
