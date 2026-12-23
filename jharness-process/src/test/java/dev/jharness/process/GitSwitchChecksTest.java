package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.Workspace;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 229: what a switch or restore is checked for before git changes files. A check that gets no answer refuses the call,
 * and a repository nested in this one is never replaced with a file.
 */
class GitSwitchChecksTest {

    private static final String UNCHECKED = "couldn't check that .jharness/ stays as it is";

    @TempDir
    Path tmp;

    Path ws;
    String exe;

    /** Test setup only, outside ProcessRunner. */
    private String sh(Path dir, String... args) throws Exception {
        List<String> cmd = new ArrayList<>(List.of(
                exe,
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "advice.addEmbeddedRepo=false"));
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

    private void commitFile(String path, String text) throws Exception {
        Files.createDirectories(ws.resolve(path).getParent());
        Files.writeString(ws.resolve(path), text);
        sh("add", path);
        sh("commit", "-q", "-m", path);
    }

    private GitOperations git(Executable e, Duration limit) {
        return new GitOperations(
                new ProcessRunner(new EventBus("s-checks"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws)),
                e,
                new Workspace(ws),
                limit);
    }

    private GitOperations git() {
        return git(Executables.resolve("git", ws).orElseThrow(), Duration.ofSeconds(60));
    }

    /** A git that does {@code instead} for commands holding {@code command}, and is the real one for the others. */
    static Executable stub(Path ws, String exe, String command, String instead) throws Exception {
        Path f = ws.resolve(".git/stub-git");
        Files.writeString(
                f,
                "#!/bin/sh\ncase \" $* \" in *\" " + command + " \"*) " + instead + ";; esac\nexec '" + exe
                        + "' \"$@\"\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
        return new Executable("git", f);
    }

    private static ProcessResult run(GitOperations g, String json) {
        return g.run(Json.parseObject(json));
    }

    private static String refusal(GitOperations g, String json, String what) {
        return assertThrows(OperationException.class, () -> run(g, json), what).getMessage();
    }

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("repo")).toRealPath();
        exe = Executables.resolve("git", ws).orElseThrow().path().toString();
        sh("init", "-q", "-b", "main");
        commitFile("A.java", "class A {}\n");
        commitFile("sub/.jharness/settings.json", "{}\n");
    }

    /** Branch {@code other} changes the folder's project configuration, and so does main's upstream; {@code plain} doesn't. */
    private void changedElsewhere() throws Exception {
        sh("branch", "plain");
        sh("switch", "-q", "-c", "other");
        commitFile("sub/.jharness/settings.json", "{\"other\": 1}\n");
        sh("config", "remote.origin.url", "https://example.invalid/x.git");
        sh("config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
        sh("update-ref", "refs/remotes/origin/main", "HEAD");
        sh("update-ref", "refs/remotes/origin/far", "HEAD");
        sh("switch", "-q", "main");
        sh("config", "branch.main.remote", "origin");
        sh("config", "branch.main.merge", "refs/heads/main");
    }

    private void unchanged(String what) throws Exception {
        assertEquals("{}\n", Files.readString(ws.resolve("sub/.jharness/settings.json")), what);
        assertEquals("refs/heads/main", sh("symbolic-ref", "HEAD"), what);
    }

    private static final String SWITCH = "{\"op\":\"switch\",\"branch\":\"other\"}";
    private static final String PLAIN = "{\"op\":\"switch\",\"branch\":\"plain\"}";
    private static final String GUESS = "{\"op\":\"switch\",\"branch\":\"far\"}";
    private static final String UPDATE = "{\"op\":\"switch\",\"branch\":\"main\",\"update\":true}";

    @Test
    void aCheckThatFailsRefusesTheCall() throws Exception {
        changedElsewhere();
        record Case(String json, String command) {}
        for (Case c : List.of(
                new Case(SWITCH, "rev-parse --verify --quiet refs/heads/other^{commit}"),
                new Case(SWITCH, "rev-parse --verify --quiet HEAD^{commit}"),
                new Case(SWITCH, "diff --name-only"),
                new Case(PLAIN, "diff --cached"),
                new Case(GUESS, "rev-parse --verify --quiet refs/heads/far^{commit}"),
                new Case(GUESS, "remote"),
                new Case(GUESS, "rev-parse --verify --quiet refs/remotes/origin/far^{commit}"),
                new Case(UPDATE, "rev-parse --verify --quiet refs/heads/main^{commit}"),
                new Case(UPDATE, "for-each-ref"),
                new Case(UPDATE, "rev-parse --verify --quiet refs/remotes/origin/main^{commit}"),
                new Case(UPDATE, "diff --name-only"))) {
            for (String instead : List.of("kill -9 $$", "echo broken >&2; exit 1", "echo broken >&2; exit 128")) {
                String what = c + " " + instead;
                String said = refusal(git(stub(ws, exe, c.command(), instead), Duration.ofSeconds(60)), c.json(), what);
                assertTrue(said.contains(UNCHECKED), what + ": " + said);
                assertEquals(instead.contains("broken"), said.contains("broken"), what + ": " + said);
                unchanged(what);
            }
        }
    }

    /** Where the branch being moved stands decides how it may move. */
    @Test
    void anUpdateThatCantTellWhereItStandsMovesNothing() throws Exception {
        sh("branch", "behind");
        commitFile("B.java", "class B {}\n");
        sh("config", "remote.origin.url", "https://example.invalid/x.git");
        sh("config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
        sh("update-ref", "refs/remotes/origin/behind", "HEAD");
        sh("config", "branch.behind.remote", "origin");
        sh("config", "branch.behind.merge", "refs/heads/behind");
        String at = sh("rev-parse", "behind");
        for (String command : List.of("symbolic-ref --quiet HEAD", "worktree list --porcelain")) {
            refusal(
                    git(stub(ws, exe, command, "echo broken >&2; exit 1"), Duration.ofSeconds(60)),
                    "{\"op\":\"switch\",\"branch\":\"behind\",\"update\":true}",
                    command);
            assertEquals(at, sh("rev-parse", "behind"), command);
        }
    }

    @Test
    void aCheckThatRunsOutOfTimeRefusesTheCall() throws Exception {
        changedElsewhere();
        for (String command : List.of("rev-parse --verify", "diff --name-only", "diff --cached")) {
            String said = refusal(git(stub(ws, exe, command, "exec sleep 60"), Duration.ofSeconds(5)), PLAIN, command);
            assertTrue(said.contains(UNCHECKED) && said.contains("time"), command + ": " + said);
            unchanged(command);
        }
    }

    /** The call's own {@code timeoutMs} is for git's work; the checks before it have JHarness's limit. */
    @Test
    void theCallsTimeoutIsntTheChecks() throws Exception {
        changedElsewhere();
        for (String json : List.of(SWITCH, GUESS, UPDATE)) {
            String said = refusal(git(), json.replace("}", ",\"timeoutMs\":1}"), json);
            assertTrue(said.contains("would change .jharness/ (sub/.jharness/settings.json)"), said);
            unchanged(json);
        }
        Files.writeString(ws.resolve("A.java"), "class A { }\n");
        assertTrue(git().summary(Json.parseObject("{\"op\":\"restore\",\"paths\":[\"A.java\"],\"timeoutMs\":1}"))
                .contains("discards the changes in 1 file: A.java"));
    }

    @Test
    void aRestoreThatCantBeCheckedIsRefused() throws Exception {
        Files.writeString(ws.resolve("sub/.jharness/settings.json"), "{\"mine\": 1}\n");
        for (String instead : List.of("kill -9 $$", "echo broken >&2; exit 1")) {
            String said = refusal(
                    git(stub(ws, exe, "diff --name-only", instead), Duration.ofSeconds(60)),
                    "{\"op\":\"restore\",\"paths\":[\".\"]}",
                    instead);
            assertTrue(said.contains(UNCHECKED), said);
        }
        assertEquals("{\"mine\": 1}\n", Files.readString(ws.resolve("sub/.jharness/settings.json")));
    }

    /** Without a commit the target is compared with an empty tree, but only once git has said that there is none. */
    @Test
    void aBranchWithoutACommitIsCheckedToo() throws Exception {
        changedElsewhere();
        sh("switch", "-q", "--orphan", "new");
        assertFalse(Files.exists(ws.resolve("sub")));
        assertTrue(refusal(git(), SWITCH, "no commit").contains("sub/.jharness/settings.json"));
        for (String command : List.of("hash-object", "diff --name-only")) {
            String said = refusal(
                    git(stub(ws, exe, command, "echo broken >&2; exit 1"), Duration.ofSeconds(60)), SWITCH, command);
            assertTrue(said.contains(UNCHECKED), command + ": " + said);
        }
        assertFalse(Files.exists(ws.resolve("sub")));
    }

    @Test
    void gitStillAnswersForABranchItDoesntKnow() throws Exception {
        ProcessResult r = run(git(), "{\"op\":\"switch\",\"branch\":\"nope\"}");
        assertNotEquals(0, r.exitCode());
        assertTrue(r.output().contains("invalid reference: nope"), r.output());
    }

    /** A branch no check found isn't one git may look for elsewhere. */
    @Test
    void gitDoesntGuessABranchThatWasntChecked() throws Exception {
        changedElsewhere();
        sh("config", "remote.origin.fetch", "+refs/heads/*:refs/kept/*");
        sh("update-ref", "refs/kept/far", "other");
        sh("update-ref", "-d", "refs/remotes/origin/far");
        assertNotEquals(0, run(git(), GUESS).exitCode());
        unchanged("far");
    }

    // ---------------------------------------------------------------------------------------------------------------
    // a repository nested in this one

    private Path nested(String at) throws Exception {
        Path s = Files.createDirectories(ws.resolve(at));
        sh(s, "init", "-q", "-b", "main");
        Files.createDirectories(s.resolve(".jharness"));
        Files.writeString(s.resolve(".jharness/settings.json"), "{}\n");
        sh(s, "add", ".");
        sh(s, "commit", "-q", "-m", "nested");
        Files.writeString(s.resolve("notes.txt"), "not committed\n");
        return s;
    }

    /** Makes branch {@code other}: the current commit without {@code gone}, with an entry of this mode at {@code at}. */
    private void other(String gone, String mode, String at) throws Exception {
        String index = sh("write-tree");
        String blob = sh("hash-object", "-w", "A.java");
        if (gone != null) {
            sh("update-index", "--force-remove", gone);
        }
        if (mode != null) {
            sh("update-index", "--add", "--cacheinfo", mode + "," + blob + "," + at);
        }
        sh("branch", "-f", "other", sh("commit-tree", sh("write-tree"), "-p", "HEAD", "-m", "other"));
        sh("read-tree", index);
    }

    private static final String FILE = "100644";
    private static final String LINK = "120000";

    private void kept(Path s, String what) throws Exception {
        assertEquals("{}\n", Files.readString(s.resolve(".jharness/settings.json")), what);
        assertEquals("not committed\n", Files.readString(s.resolve("notes.txt")), what);
    }

    private void refusedToReplace(String json, String named, Path s, String what) throws Exception {
        String head = sh("rev-parse", "HEAD");
        String said = refusal(git(), json, what);
        assertTrue(
                said.contains(named) && said.contains("repository of its own") && said.contains("ask the user"),
                what + ": " + said);
        kept(s, what);
        assertEquals(head, sh("rev-parse", "HEAD"), what);
    }

    @Test
    void aSwitchDoesntReplaceANestedRepository() throws Exception {
        Path s = nested("dir/nested");
        record To(String gone, String mode, String at) {}
        for (boolean committed : new boolean[] {false, true}) {
            sh("add", "dir/nested");
            if (committed) {
                sh("commit", "-q", "-m", "nested");
            }
            for (To to : List.of(
                    new To("dir/nested", FILE, "dir/nested"),
                    new To("dir/nested", LINK, "dir/nested"),
                    new To("dir/nested", FILE, "dir"),
                    new To("dir/nested", LINK, "dir"))) {
                other(to.gone(), to.mode(), to.at());
                String what = to + (committed ? " committed" : " staged");
                if (!committed && to.at().equals("dir/nested")) {
                    // JHarness or git: a file where something else is staged is refused either way.
                    try {
                        assertNotEquals(0, run(git(), SWITCH).exitCode(), what);
                    } catch (OperationException e) {
                        assertTrue(e.getMessage().contains("repository of its own"), e.getMessage());
                    }
                    kept(s, what);
                } else {
                    refusedToReplace(SWITCH, "dir/nested", s, what);
                }
            }
        }
    }

    /** One name to macOS; where the file system tells the two apart, git leaves the folder as it is. */
    @Test
    void norOneUnderAnotherSpelling() throws Exception {
        Path s = nested("dir/nested");
        sh("add", "dir/nested");
        sh("commit", "-q", "-m", "nested");
        boolean same = Files.exists(ws.resolve("DIR"));
        for (String at : List.of("dir/NESTED", "DIR", "DIR/nested")) {
            for (String gone : new String[] {"dir/nested", null}) {
                sh("switch", "-q", "main");
                other(gone, FILE, at);
                String what = at + (gone == null ? " beside it" : " in its place");
                if (same) {
                    refusedToReplace(SWITCH, "dir/nested", s, what);
                } else {
                    assertEquals(0, run(git(), SWITCH).exitCode(), what);
                    kept(s, what);
                }
            }
        }
    }

    /** With its data in the outer repository, or without its {@code .git}, the folder holds what git can't bring back. */
    @Test
    void norOneWithoutItsOwnGitFolder() throws Exception {
        Path s = nested("nested");
        Files.writeString(
                ws.resolve(".gitmodules"), "[submodule \"n\"]\n\tpath = nested\n\turl = ./n\n\tignore = all\n");
        sh("add", "nested", ".gitmodules");
        sh("commit", "-q", "-m", "nested");
        sh("config", "submodule.n.url", "n");
        sh("submodule", "absorbgitdirs");
        assertTrue(Files.isRegularFile(s.resolve(".git")));
        other("nested", FILE, "nested");
        refusedToReplace(SWITCH, "nested", s, "absorbed");
        Files.delete(s.resolve(".git"));
        refusedToReplace(SWITCH, "nested", s, "without .git");
    }

    /** What git does without losing anything stays allowed. */
    @Test
    void aNestedRepositoryThatIsOnlyForgottenStays() throws Exception {
        Path s = nested("nested");
        sh("add", "nested");
        sh("commit", "-q", "-m", "nested");
        for (String at : new String[] {null, "nested/more.txt"}) {
            other("nested", at == null ? null : FILE, at);
            ProcessResult r = run(git(), SWITCH);
            assertEquals(0, r.exitCode(), r.output());
            kept(s, "to " + at);
            Files.deleteIfExists(s.resolve("more.txt"));
            sh("switch", "-q", "-f", "main");
        }
        // Nothing in the folder: a submodule that was never fetched.
        sh("rm", "-q", "-r", "-f", "--cached", "nested");
        String c = sh(s, "rev-parse", "HEAD");
        sh("update-index", "--add", "--cacheinfo", "160000," + c + ",empty");
        sh("commit", "-q", "-m", "empty");
        Files.createDirectories(ws.resolve("empty"));
        other("empty", FILE, "empty");
        assertEquals(0, run(git(), SWITCH).exitCode());
        assertTrue(Files.isRegularFile(ws.resolve("empty")));
    }

    @Test
    void anUpdateDoesntReplaceANestedRepository() throws Exception {
        Path s = nested("nested");
        sh("add", "nested");
        sh("commit", "-q", "-m", "nested");
        other("nested", FILE, "nested");
        sh("config", "remote.origin.url", "https://example.invalid/x.git");
        sh("config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
        sh("branch", "behind");
        for (String b : List.of("main", "behind")) {
            sh("update-ref", "refs/remotes/origin/" + b, "other");
            sh("config", "branch." + b + ".remote", "origin");
            sh("config", "branch." + b + ".merge", "refs/heads/" + b);
            refusedToReplace("{\"op\":\"switch\",\"branch\":\"" + b + "\",\"update\":true}", "nested", s, b);
        }
    }
}
