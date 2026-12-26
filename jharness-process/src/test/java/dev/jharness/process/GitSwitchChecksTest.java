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
        return g.run(Json.parseObject(json), any -> false);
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
                new Case(PLAIN, "ls-files"),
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
        for (String command : List.of("rev-parse --verify", "diff --name-only", "ls-files")) {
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
        assertTrue(git().summary(
                        Json.parseObject("{\"op\":\"restore\",\"paths\":[\"A.java\"],\"timeoutMs\":1}"),
                        p -> false,
                        null)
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

    /** Refused in every spelling on every system, though only some file systems take them for one name. */
    @Test
    void norOneUnderAnotherSpelling() throws Exception {
        Path s = nested("dir/nested");
        sh("add", "dir/nested");
        sh("commit", "-q", "-m", "nested");
        for (String at : List.of("dir/NESTED", "DIR", "DIR/nested")) {
            for (String gone : new String[] {"dir/nested", null}) {
                other(gone, FILE, at);
                refusedToReplace(SWITCH, "dir/nested", s, at + (gone == null ? " beside it" : " in its place"));
            }
        }
    }

    @Test
    void norOneWithAccentsInAnotherSpelling() throws Exception {
        String composed = "caf\u00e9";
        String decomposed = "cafe\u0301";
        Path s = nested("dir/" + composed);
        String c = sh(s, "rev-parse", "HEAD");
        for (String recorded : List.of(composed, decomposed, "CAF\u00c9")) {
            if (!Files.exists(ws.resolve("dir/" + recorded))) {
                continue; // not this folder's name here
            }
            sh("read-tree", "HEAD");
            exactly("update-index", "--add", "--cacheinfo", "160000," + c + ",dir/" + recorded);
            String index = sh("write-tree");
            for (String at : List.of(composed, decomposed, "CAF\u00c9", "CAFE\u0301")) {
                String blob = sh("hash-object", "-w", "A.java");
                exactly("update-index", "--force-remove", "dir/" + recorded);
                exactly("update-index", "--add", "--cacheinfo", FILE + "," + blob + ",dir/" + at);
                sh("branch", "-f", "other", sh("commit-tree", sh("write-tree"), "-p", "HEAD", "-m", "other"));
                sh("read-tree", index);
                for (String precompose : List.of("true", "false")) {
                    sh("config", "core.precomposeunicode", precompose);
                    String what = recorded + " to " + at + " precompose " + precompose;
                    String said = refusal(git(), SWITCH, what);
                    assertTrue(said.contains("repository of its own"), what + ": " + said);
                    kept(s, what);
                }
            }
        }
    }

    /** What the target has below the folder takes the place of what the nested repository has there. */
    @Test
    void norAFolderOfANestedRepository() throws Exception {
        Path s = nested("dir/nested");
        Path deep = Files.writeString(Files.createDirectories(s.resolve("lib")).resolve("deep.txt"), "mine\n");
        sh("add", "dir/nested");
        sh("commit", "-q", "-m", "nested");
        for (String mode : List.of(FILE, LINK)) {
            // Refused whether or not a folder stands there.
            for (String at : List.of("dir/nested/lib", "DIR/nested/LIB", "dir/nested/none/more.txt")) {
                other("dir/nested", mode, at);
                refusedToReplace(SWITCH, "dir/nested", s, mode + " " + at);
                assertEquals("mine\n", Files.readString(deep), at);
            }
        }
    }

    /** The whole repository counts, as a switch changes all of it, wherever in it the workspace is. */
    @Test
    void norOneSeenFromAFolderOfTheRepository() throws Exception {
        Path s = nested("dir/nested");
        sh("add", "dir/nested");
        sh("commit", "-q", "-m", "nested");
        other("dir/nested", FILE, "dir/nested");
        Path top = ws;
        for (String folder : List.of("dir", "sub")) {
            ws = top.resolve(folder);
            GitOperations g = new GitOperations(
                    new ProcessRunner(new EventBus("s-checks"), () -> Origin.main(1), 30_000, TestSandboxes.in(top)),
                    Executables.resolve("git", top).orElseThrow(),
                    new Workspace(ws),
                    Duration.ofSeconds(60));
            String said = refusal(g, SWITCH, folder);
            assertTrue(said.contains("dir/nested") && said.contains("repository of its own"), said);
            kept(s, folder);
        }
        ws = top;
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
        String moved = sh(s, "commit-tree", "HEAD^{tree}", "-m", "moved");
        for (String to : List.of("gone", "unchanged", "moved")) {
            switch (to) {
                case "gone" -> other("nested", null, null);
                case "unchanged" -> other(null, FILE, "nestedToo/more.txt");
                default -> {
                    String index = sh("write-tree");
                    sh("update-index", "--cacheinfo", "160000," + moved + ",nested");
                    sh("branch", "-f", "other", sh("commit-tree", sh("write-tree"), "-p", "HEAD", "-m", "other"));
                    sh("read-tree", index);
                }
            }
            ProcessResult r = run(git(), SWITCH);
            assertEquals(0, r.exitCode(), to + ": " + r.output());
            kept(s, to);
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
        Files.createDirectories(s.resolve("lib/deep"));
        sh("add", "nested");
        sh("commit", "-q", "-m", "nested");
        sh("config", "remote.origin.url", "https://example.invalid/x.git");
        sh("config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
        sh("branch", "behind");
        for (String at : List.of("nested", "nested/lib")) {
            other("nested", FILE, at);
            for (String b : List.of("main", "behind")) {
                sh("update-ref", "refs/remotes/origin/" + b, "other");
                sh("config", "branch." + b + ".remote", "origin");
                sh("config", "branch." + b + ".merge", "refs/heads/" + b);
                refusedToReplace(
                        "{\"op\":\"switch\",\"branch\":\"" + b + "\",\"update\":true}", "nested", s, b + " " + at);
            }
        }
    }

    /** As {@link #sh}, with the names' accents as they are given, on macOS too. */
    private void exactly(String... args) throws Exception {
        List<String> a = new ArrayList<>(List.of("-c", "core.precomposeunicode=false"));
        a.addAll(List.of(args));
        sh(a.toArray(String[]::new));
    }

    /** Adds entries to the index, each "MODE HASH<TAB>path" in ISO-8859-1, so that a name may be any bytes. */
    private void index(List<String> entries) throws Exception {
        Path f = tmp.resolve("entries");
        Files.write(f, (String.join("\0", entries) + "\0").getBytes(StandardCharsets.ISO_8859_1));
        Process p = new ProcessBuilder(exe, "update-index", "-z", "--index-info")
                .directory(ws.toFile())
                .redirectErrorStream(true)
                .redirectInput(f.toFile())
                .start();
        assertEquals(0, p.waitFor());
    }

    private void otherWith(List<String> entries) throws Exception {
        String index = sh("write-tree");
        index(entries);
        sh("branch", "-f", "other", sh("commit-tree", sh("write-tree"), "-p", "HEAD", "-m", "other"));
        sh("read-tree", index);
    }

    /** The names a target adds are read as they come, so their number is no reason to refuse. */
    @Test
    void aSwitchThatAddsVeryManyFilesRuns() throws Exception {
        String blob = sh("hash-object", "-w", "A.java");
        List<String> many = new ArrayList<>();
        for (int i = 0; i < 20_000; i++) {
            many.add(FILE + " " + blob + "\tmodules/module" + i % 40 + "/src/main/java/org/example/File" + i + ".java");
        }
        otherWith(many);
        ProcessResult r = run(git(), SWITCH);
        assertEquals(0, r.exitCode(), r.output());
        assertTrue(Files.isRegularFile(ws.resolve("modules/module39/src/main/java/org/example/File19999.java")));

        // Beside a nested repository too, and one of the last names still counts.
        sh("switch", "-q", "main");
        Path s = nested("nested");
        sh("add", "nested");
        sh("commit", "-q", "-m", "nested");
        otherWith(many);
        assertEquals(0, run(git(), SWITCH).exitCode());
        sh("switch", "-q", "-f", "main");
        List<String> last = new ArrayList<>(many);
        last.add("0 " + "0".repeat(40) + "\tnested");
        last.add(FILE + " " + blob + "\tnested/notes.txt/x");
        otherWith(last);
        refusedToReplace(SWITCH, "nested", s, "after many");
    }

    @Test
    void moreNestedRepositoriesThanCanBeCheckedRefuseTheSwitch() throws Exception {
        sh("branch", "plain");
        String c = sh("rev-parse", "HEAD");
        List<String> many = new ArrayList<>();
        for (int i = 0; i <= NestedRepositories.MAX; i++) {
            many.add("160000 " + c + "\tnested/n" + i);
        }
        index(many);
        String said = refusal(git(), PLAIN, "too many");
        assertTrue(said.contains("too many") && said.contains("ask the user"), said);
        assertEquals("refs/heads/main", sh("symbolic-ref", "HEAD"));
    }

    /** A name that isn't UTF-8 may be any name where it can't be read, and is itself nowhere else. */
    @Test
    void namesThatCantBeReadAreComparedToo() throws Exception {
        Path s = nested("dir/nested");
        sh("add", "dir/nested");
        sh("commit", "-q", "-m", "nested");
        String blob = sh("hash-object", "-w", "A.java");
        String gone = "0 " + "0".repeat(40) + "\tdir/nested";
        for (String at : List.of("dir/n\u00e9sted", "d\u00efr", "d\u00efr/nested/x", "dir/nested/\u00e9")) {
            otherWith(List.of(gone, FILE + " " + blob + "\t" + at));
            refusedToReplace(SWITCH, "dir/nested", s, at);
        }
        otherWith(List.of(FILE + " " + blob + "\tdocs/\u00e9", FILE + " " + blob + "\tdir/other/\u00e9"));
        // Not JHarness's to refuse; macOS has no such names, and git says so.
        run(git(), SWITCH);
        kept(s, "elsewhere");
        sh("switch", "-q", "-f", "main");

        // One recorded under such a name: no path can be made of it, so its folder counts as having files.
        sh("rm", "-q", "--cached", "dir/nested");
        index(List.of("160000 " + sh(s, "rev-parse", "HEAD") + "\tdir/n\u00e9"));
        sh("commit", "-q", "-m", "a name that can't be read");
        otherWith(List.of(FILE + " " + blob + "\tdir/any"));
        assertTrue(refusal(git(), SWITCH, "recorded").contains("repository of its own"));
    }

    /** What is compared with what a nested repository holds is checked as the rest is. */
    @Test
    void aListOfNamesThatFailsOrIsCutRefusesTheCall() throws Exception {
        Path s = nested("nested");
        sh("add", "nested");
        sh("commit", "-q", "-m", "nested");
        sh("branch", "plain");
        for (String command : List.of("ls-files", "rev-parse --show-toplevel", "diff --cached")) {
            for (String instead :
                    List.of("kill -9 $$", "echo broken >&2; exit 1", "printf 'half a name'; exit 0", "exec sleep 60")) {
                String what = command + " " + instead;
                String said = refusal(
                        git(stub(ws, exe, command, instead), Duration.ofSeconds(instead.contains("sleep") ? 5 : 60)),
                        PLAIN,
                        what);
                assertTrue(said.contains(UNCHECKED), what + ": " + said);
                kept(s, what);
                assertEquals("refs/heads/main", sh("symbolic-ref", "HEAD"), what);
            }
        }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // a branch made from a remote one

    /** What git makes the branch from is the ref that was checked, whatever its own search would find. */
    @Test
    void aBranchIsMadeFromTheRemoteOneThatWasChecked() throws Exception {
        changedElsewhere();
        sh("update-ref", "refs/remotes/origin/fine", "plain");
        ProcessResult r = run(git(), "{\"op\":\"switch\",\"branch\":\"fine\"}");
        assertEquals(0, r.exitCode(), r.output());
        assertEquals("refs/heads/fine", sh("symbolic-ref", "HEAD"));
        assertEquals("refs/remotes/origin/fine", sh("for-each-ref", "--format=%(upstream)", "refs/heads/fine"));
        sh("switch", "-q", "main");

        // Checked under refs/remotes/old, while git's search follows origin's own setting to another commit.
        sh("config", "remote.origin.fetch", "+refs/heads/*:refs/kept/*");
        sh("update-ref", "-d", "refs/remotes/origin/far");
        sh("update-ref", "refs/kept/far", "other");
        sh("config", "remote.old.url", "https://example.invalid/y.git");
        sh("update-ref", "refs/remotes/old/far", "plain");
        run(git(), GUESS);
        assertEquals("{}\n", Files.readString(ws.resolve("sub/.jharness/settings.json")));
    }

    @Test
    void aBranchOnSeveralRemotesIsMadeOnlyFromTheDefaultOne() throws Exception {
        changedElsewhere();
        sh("config", "remote.second.url", "https://example.invalid/y.git");
        sh("config", "remote.second.fetch", "+refs/heads/*:refs/remotes/second/*");
        sh("update-ref", "refs/remotes/origin/both", "plain");
        sh("update-ref", "refs/remotes/second/both", "plain");
        String both = "{\"op\":\"switch\",\"branch\":\"both\"}";
        String said;
        try {
            ProcessResult r = run(git(), both);
            assertNotEquals(0, r.exitCode());
            said = r.output();
        } catch (OperationException e) {
            said = e.getMessage();
        }
        assertTrue(said.contains("matched multiple (2) remote tracking branches"), said);
        unchanged("both");
        sh("config", "checkout.defaultRemote", "second");
        assertEquals(0, run(git(), both).exitCode());
        assertEquals("refs/remotes/second/both", sh("for-each-ref", "--format=%(upstream)", "refs/heads/both"));
    }

    // ---------------------------------------------------------------------------------------------------------------
    // hidden names (spec 233)

    /** What the file policy hides here: all of {@code vault}, and files with "secret" in their name. */
    private static boolean hides(String p) {
        return p.equals("vault") || p.startsWith("vault/") || p.contains("secret");
    }

    private String refusalWithoutNames(GitOperations g, String json, String what) {
        String said = assertThrows(
                        OperationException.class, () -> g.run(Json.parseObject(json), GitSwitchChecksTest::hides), what)
                .getMessage();
        assertFalse(said.contains("vault") || said.contains("secret"), what + ": " + said);
        return said;
    }

    @Test
    void aRefusalNamesAProjectFileOnlyWhenTheAgentMaySeeIt() throws Exception {
        int n = 0;
        for (String file : List.of(
                "vault/.jharness/settings.json",
                "sub/.jharness/secret.txt",
                // git ends each name with a NUL: a line of this one alone would look like a file the agent may see.
                "vault/.a\n.jharness/x.json")) {
            commitFile(file, "{}\n");
            sh("switch", "-q", "-c", "other" + n);
            commitFile(file, "{\"other\": 1}\n");
            sh("switch", "-q", "main");
            String json = SWITCH.replace("other", "other" + n++);
            String said = refusalWithoutNames(git(), json, file);
            assertTrue(said.contains("would change .jharness/ (a file hidden from the agent)"), said);
            Files.writeString(ws.resolve(file), "{\"mine\": 1}\n");
            said = refusalWithoutNames(git(), "{\"op\":\"restore\",\"paths\":[\".\"]}", file);
            assertTrue(said.contains("would change .jharness/ (a file hidden from the agent)"), said);
            sh("restore", ".");
        }
        changedElsewhere();
        String said = refusalWithoutNames(git(), SWITCH, "one it may see");
        assertTrue(said.contains("would change .jharness/ (sub/.jharness/settings.json)"), said);
    }

    @Test
    void aRefusalNamesANestedRepositoryOnlyWhenTheAgentMaySeeIt() throws Exception {
        for (String at : List.of("vault/repo", "dir/nested")) {
            Path s = nested(at);
            sh("add", at);
            sh("commit", "-q", "-m", at);
            other(at, FILE, at);
            boolean hides = at.startsWith("vault");
            String said = hides
                    ? refusalWithoutNames(git(), SWITCH, at)
                    : assertThrows(
                                    OperationException.class,
                                    () -> git().run(Json.parseObject(SWITCH), GitSwitchChecksTest::hides))
                            .getMessage();
            assertTrue(
                    said.contains((hides ? "the place of a folder hidden from the agent" : "dir/nested/")
                            + ", a repository of its own"),
                    said);
            kept(s, at);
        }
    }

    /** git's own words about a check that failed may name any file, and the names it had listed come before them. */
    @Test
    void aFailedChecksMessageNamesNoHiddenFile() throws Exception {
        changedElsewhere();
        String fails =
                "printf 'vault/.jharness/x\\000.secret\\000'; echo 'error: open(\"vault/x\"): Permission denied' >&2;"
                        + " echo 'fatal: broken' >&2; exit 1";
        nested("dir/nested");
        sh("add", "dir/nested");
        sh("commit", "-q", "-m", "nested");
        sh("branch", "-f", "plain");
        sh("switch", "-q", "plain");
        commitFile("Plain.java", "class Plain {}\n");
        sh("switch", "-q", "main");
        for (String command :
                List.of("diff --name-only -z --relative", "ls-files -s", "diff --cached", "ls-files -v")) {
            String said =
                    refusalWithoutNames(git(stub(ws, exe, command, fails), Duration.ofSeconds(60)), PLAIN, command);
            assertTrue(said.contains(UNCHECKED) && said.contains("fatal: broken"), command + ": " + said);
        }
        String said = refusalWithoutNames(
                git(stub(ws, exe, "diff --name-only -z --relative", fails), Duration.ofSeconds(60)),
                "{\"op\":\"restore\",\"paths\":[\".\"]}",
                "restore");
        assertTrue(said.contains(UNCHECKED) && said.contains("fatal: broken"), said);
    }

    private static final String RESTORE = "{\"op\":\"restore\",\"paths\":[\".\"]}";

    /** What a call answers, a refusal too, once nothing hidden is in it. */
    private static String answerWithoutNames(GitOperations g, String json, String what) {
        String said;
        try {
            said = g.run(Json.parseObject(json), GitSwitchChecksTest::hides).full();
        } catch (OperationException e) {
            said = e.getMessage();
        }
        assertFalse(said.contains("vault") || said.contains("secret"), what + ": " + said);
        return said;
    }

    /** Whatever JHarness asks git before a call, a failure's words go through the file policy. */
    @Test
    void aFailedLookupsMessageNamesNoHiddenFile() throws Exception {
        changedElsewhere();
        nested("dir/nested");
        sh("add", "dir/nested");
        sh("commit", "-q", "-m", "nested");
        sh("branch", "-f", "plain");
        sh("switch", "-q", "plain");
        commitFile("Plain.java", "class Plain {}\n");
        other("dir/nested", FILE, "dir/nested");
        sh("switch", "-q", "main");
        sh("branch", "behind");
        sh("update-ref", "refs/remotes/origin/behind", "plain");
        sh("config", "branch.behind.remote", "origin");
        sh("config", "branch.behind.merge", "refs/heads/behind");
        String behind = "{\"op\":\"switch\",\"branch\":\"behind\",\"update\":true}";
        record Case(String json, String command) {}
        for (Case c : List.of(
                new Case(PLAIN, "rev-parse --verify"),
                new Case(SWITCH, "rev-parse --show-toplevel"),
                new Case(RESTORE, "rev-parse --git-dir"),
                new Case(PLAIN, "config --show-scope"),
                new Case(GUESS, "remote"),
                new Case(behind, "for-each-ref"),
                new Case(behind, "rev-list --count"),
                new Case(behind, "symbolic-ref --quiet HEAD"),
                new Case(behind, "worktree list --porcelain"),
                new Case(behind, "update-ref"),
                new Case(behind, "config --show-scope"),
                new Case("{\"op\":\"log\"}", "log"),
                new Case("{\"op\":\"branch\"}", "for-each-ref"),
                new Case("{\"op\":\"status\"}", "rev-parse --show-toplevel"),
                new Case("{\"op\":\"prList\"}", "remote get-url"))) {
            for (String file :
                    List.of(".git/../vault/gitconfig", ws + "/vault/gitconfig", ".git/modules/vault/repo/config")) {
                GitOperations g = git(
                        stub(
                                ws,
                                exe,
                                c.command(),
                                "echo 'fatal: bad config line 1 in file " + file
                                        + "' >&2; echo 'fatal: broken' >&2; exit 128"),
                        Duration.ofSeconds(60));
                String what = c + " " + file;
                String said = c.json().contains("prList")
                        ? assertThrows(
                                        OperationException.class,
                                        () -> g.pullTarget(Json.parseObject(c.json()), GitSwitchChecksTest::hides))
                                .getMessage()
                        : answerWithoutNames(g, c.json(), what);
                assertFalse(said.contains("vault"), what + ": " + said);
                assertTrue(
                        said.contains("fatal: broken") && said.contains(GitWorkFiles.HIDDEN_LINE), what + ": " + said);
            }
        }
    }

    /** The settings of a repository may lie in a file of the user's that is hidden. */
    @Test
    void brokenSettingsNameNoHiddenFile() throws Exception {
        sh("branch", "plain");
        Path config = ws.resolve(".git/config");
        String own = Files.readString(config);
        Files.createDirectories(ws.resolve("vault"));
        Files.writeString(ws.resolve("vault/gitconfig"), "[bad\n");
        for (String path : List.of("../vault/gitconfig", ws + "/vault/gitconfig")) {
            Files.writeString(config, own + "[include]\n\tpath = " + path + "\n");
            for (String json : List.of(
                    PLAIN,
                    RESTORE,
                    UPDATE,
                    "{\"op\":\"status\"}",
                    "{\"op\":\"log\"}",
                    "{\"op\":\"branch\"}",
                    "{\"op\":\"diff\"}",
                    "{\"op\":\"commit\",\"message\":\"m\"}",
                    "{\"op\":\"add\",\"paths\":[\"A.java\"]}")) {
                String said = answerWithoutNames(git(), json, json);
                assertTrue(said.contains("hidden from the agent") || said.contains("exit code"), json + ": " + said);
            }
        }
        // The repository's own file is no secret.
        Files.writeString(config, own + "[bad\n");
        for (String json : List.of(PLAIN, RESTORE)) {
            String said = answerWithoutNames(git(), json, json);
            assertTrue(said.contains(".git/config"), said);
        }
    }

    /** git looks into a repository inside this one, and names its folder when that is broken, wherever it is kept. */
    @Test
    void aBrokenHiddenRepositoryIsntNamed() throws Exception {
        sh("branch", "plain");
        Path s = nested("vault/repo");
        sh("add", "vault/repo");
        sh("commit", "-q", "-m", "nested");
        sh("branch", "-f", "plain");
        sh("switch", "-q", "plain");
        commitFile("Plain.java", "class Plain {}\n");
        sh("switch", "-q", "main");
        Path config = s.resolve(".git/config");
        String own = Files.readString(config);
        Files.writeString(config, own + "[bad\n");
        for (String json : List.of(PLAIN, RESTORE, "{\"op\":\"switch\",\"branch\":\"main\"}")) {
            answerWithoutNames(git(), json, "in it: " + json);
        }
        Files.writeString(config, own + "[core]\n\tworktree = ../../../../vault/repo\n[bad\n");
        Path kept = ws.resolve(".git/modules/vault/repo");
        Files.createDirectories(kept.getParent());
        Files.move(s.resolve(".git"), kept);
        Files.writeString(s.resolve(".git"), "gitdir: ../../.git/modules/vault/repo\n");
        for (String json : List.of(PLAIN, RESTORE, "{\"op\":\"switch\",\"branch\":\"main\"}")) {
            answerWithoutNames(git(), json, "in .git/modules: " + json);
        }
    }

    /** Only the end of what git said is repeated, in whole lines, also when what stands for a line is longer than it. */
    @Test
    void aFailuresMessageStaysShort() throws Exception {
        changedElsewhere();
        for (String line : List.of("warning: a line about nothing much", "a.secret")) {
            String said = refusalWithoutNames(
                    git(
                            stub(
                                    ws,
                                    exe,
                                    "diff --name-only -z --relative",
                                    "yes '" + line + "' | head -n 20000 >&2; echo 'fatal: broken' >&2; exit 1"),
                            Duration.ofSeconds(60)),
                    SWITCH,
                    line);
            String words = said.substring(said.indexOf("go on: ") + "go on: ".length());
            assertTrue(words.length() <= GitWorkFiles.MESSAGE_CHARS && words.length() > 20_000, "" + words.length());
            assertTrue(words.endsWith("fatal: broken"), words.substring(words.length() - 100));
            for (String l : words.lines().toList()) {
                assertTrue(
                        l.equals(line)
                                || l.equals(GitWorkFiles.HIDDEN_LINE)
                                || l.equals("fatal: broken")
                                || l.endsWith(NameChecks.NOT_SHOWN + ")"),
                        l);
            }
        }
    }

    /**
     * A step of an add or a restore that fails after git's checks, a warning among a log's lines or the branches, and an
     * add that git refuses in very many words: the same check, and never more than the limit.
     */
    @Test
    void everyStepsWordsAreChecked() throws Exception {
        String words = "echo 'error: vault/../x.cfg is odd' >&2; echo 'fatal: broken' >&2; ";
        record Case(String json, String command, String then) {}
        for (Case c : List.of(
                new Case("{\"op\":\"add\",\"paths\":[\"A.java\"]}", "update-index", "exit 128"),
                new Case("{\"op\":\"add\",\"paths\":[\"A.java\"]}", "add --dry-run", "exit 128"),
                new Case("{\"op\":\"restore\",\"paths\":[\"A.java\"]}", "ls-files --error-unmatch", "exit 128"),
                new Case("{\"op\":\"restore\",\"paths\":[\"A.java\"]}", "restore", "exit 128"),
                new Case("{\"op\":\"restore\",\"paths\":[\"A.java\"],\"staged\":true}", "reset", "exit 128"),
                new Case("{\"op\":\"commit\",\"message\":\"m\"}", "commit", "exit 128"),
                new Case("{\"op\":\"switch\",\"branch\":\"new\",\"create\":true}", "switch", "exit 128"),
                new Case("{\"op\":\"log\"}", "log", ""),
                new Case("{\"op\":\"branch\"}", "for-each-ref", ""))) {
            Files.writeString(ws.resolve("A.java"), "class A { int x; }\n");
            if (c.json().contains("staged")) {
                sh("add", "A.java");
            }
            ProcessResult r = git(stub(ws, exe, c.command(), words + c.then()), Duration.ofSeconds(60))
                    .run(Json.parseObject(c.json()), GitSwitchChecksTest::hides);
            assertEquals(c.then().isEmpty(), r.exitCode() == 0, c + ": " + r.output());
            assertFalse(r.output().contains("vault") || r.full().contains("vault"), c + ": " + r.output());
            assertTrue(
                    r.output().contains("error: " + GitWorkFiles.HIDDEN_LINE + "\nfatal: broken\n"),
                    c + ": " + r.output());
            assertTrue(
                    !c.then().isEmpty()
                            || r.output().contains("main")
                            || r.output().contains("commit "),
                    r.output());
            sh("reset", "-q");
        }
        ProcessResult r = git(
                        stub(ws, exe, "add --dry-run", "yes 'warning: odd' | head -n 90000 >&2; exit 128"),
                        Duration.ofSeconds(60))
                .run(Json.parseObject("{\"op\":\"add\",\"paths\":[\"A.java\"]}"), GitSwitchChecksTest::hides);
        assertTrue(
                r.output().length() < 30_100 && r.output().contains("warning: odd"),
                "" + r.output().length());
    }

    /** A refusal whose words are one line too long to check still says that git failed, and how. */
    @Test
    void aRefusalSaysHowGitEndedWhenItsWordsCantBeShown() throws Exception {
        changedElsewhere();
        String said = refusalWithoutNames(
                git(
                        stub(
                                ws,
                                exe,
                                "diff --name-only -z --relative",
                                "head -c 200000 /dev/zero | tr '\\0' x >&2; exit 7"),
                        Duration.ofSeconds(60)),
                SWITCH,
                "one long line");
        assertTrue(said.contains("git ended with exit code 7") && said.contains("1 line not shown"), said);
        assertTrue(said.length() < 1000, said);
    }
}
