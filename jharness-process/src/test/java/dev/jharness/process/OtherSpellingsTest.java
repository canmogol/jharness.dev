package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeFalse;

import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.Spelling;
import dev.jharness.security.Workspace;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 230: on a disk that takes two spellings for one name, a name that a branch adds may take the place of a file or
 * folder with another. On a disk that tells them apart JHarness is told that they are one, so the checks run everywhere; what
 * git itself does is seen only where they are.
 */
class OtherSpellingsTest {

    private static final String FILE = "100644";
    private static final String LINK = "120000";
    private static final String SWITCH = "{\"op\":\"switch\",\"branch\":\"other\"}";

    @TempDir
    Path tmp;

    Path ws;
    String exe;
    boolean oneName;

    /** Test setup only, outside ProcessRunner. */
    private String sh(String... args) throws Exception {
        List<String> cmd = new ArrayList<>(List.of(
                exe,
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "core.precomposeunicode=false"));
        cmd.addAll(List.of(args));
        Process p = new ProcessBuilder(cmd)
                .directory(ws.toFile())
                .redirectErrorStream(true)
                .start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), String.join(" ", args) + ": " + out);
        return out.strip();
    }

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("repo")).toRealPath();
        exe = Executables.resolve("git", ws).orElseThrow().path().toString();
        sh("init", "-q", "-b", "main");
        for (String f : List.of("sub/s.txt", "sub/deep/d.txt", "conf/.jharness/settings.json", "a.txt", ".env")) {
            Files.createDirectories(ws.resolve(f).getParent());
            Files.writeString(ws.resolve(f), "committed\n");
        }
        sh("add", "-f", ".");
        sh("commit", "-q", "-m", "first");
        oneName = Files.exists(ws.resolve(".GIT"));
    }

    /** JHarness as on a disk where spellings are one name. */
    private GitOperations git() {
        GitOperations g = asHere();
        if (!oneName) {
            g.samePlace = (a, b) -> Spelling.same(a.toString(), b.toString());
        }
        return g;
    }

    private GitOperations asHere() {
        return new GitOperations(
                new ProcessRunner(new EventBus("s-spell"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws)),
                Executables.resolve("git", ws).orElseThrow(),
                new Workspace(ws),
                Duration.ofSeconds(60));
    }

    /** Branch {@code other}: the current commit with one more entry at {@code at}. */
    private void other(String mode, String at) throws Exception {
        String index = sh("write-tree");
        String blob = sh("hash-object", "-w", "a.txt");
        sh("read-tree", "HEAD");
        sh("update-index", "--add", "--cacheinfo", mode + "," + blob + "," + at);
        sh("branch", "-f", "other", sh("commit-tree", sh("write-tree"), "-p", "HEAD", "-m", "other"));
        sh("read-tree", index);
        sh("update-index", "-q", "--refresh");
    }

    private String refused(String json, Predicate<String> hidden, String what) throws Exception {
        String head = sh("rev-parse", "HEAD");
        String said = assertThrows(
                        OperationException.class, () -> git().run(Json.parseObject(json), hidden, null), what)
                .getMessage();
        assertTrue(said.contains("the same name on this disk") && said.contains("ask the user"), what + ": " + said);
        assertEquals(head, sh("rev-parse", "HEAD"), what);
        assertEquals("refs/heads/main", sh("symbolic-ref", "HEAD"), what);
        return said;
    }

    private static ProcessResult run(GitOperations g, String json) {
        ProcessResult r = g.run(Json.parseObject(json));
        assertEquals(0, r.exitCode(), r.output());
        return r;
    }

    private void text(String path, String text, String what) throws Exception {
        assertEquals(text, Files.readString(ws.resolve(path)), what);
    }

    @Test
    void aProjectFolderIsNeverReplaced() throws Exception {
        for (String mode : List.of(FILE, LINK)) {
            for (String at : List.of("CONF", "Conf")) {
                other(mode, at);
                String said = refused(SWITCH, null, mode + " " + at);
                assertTrue(
                        said.contains("would put " + at + " in the place of conf,")
                                && said.contains("delete conf/.jharness/settings.json"),
                        said);
                text("conf/.jharness/settings.json", "committed\n", at);
            }
        }
    }

    @Test
    void uncommittedChangesArentLost() throws Exception {
        record Case(String changed, String at, String place, String by) {}
        for (Case c : List.of(
                new Case("sub/s.txt", "SUB", "sub", "SUB"),
                new Case("sub/deep/d.txt", "SUB", "sub", "SUB"),
                new Case("sub/deep/d.txt", "sub/DEEP", "sub/deep", "sub/DEEP"),
                new Case("sub/s.txt", "SUB/S.TXT", "sub/s.txt", "SUB/S.TXT"),
                new Case("a.txt", "A.TXT", "a.txt", "A.TXT"),
                new Case("a.txt", "A.TXT/x", "a.txt", "A.TXT"))) {
            for (String how : List.of("changed", "staged", "assume-unchanged", "skip-worktree")) {
                String what = c + " " + how;
                other(FILE, c.at());
                Files.writeString(ws.resolve(c.changed()), "mine\n");
                switch (how) {
                    case "staged" -> sh("add", c.changed());
                    case "changed" -> {}
                    default -> sh("update-index", "--" + how, c.changed());
                }
                String said = refused(SWITCH, null, what);
                assertTrue(
                        said.contains("would put " + c.by() + " in the place of " + c.place() + ",")
                                && said.contains("lose the uncommitted changes in " + c.changed()),
                        what + ": " + said);
                text(c.changed(), "mine\n", what);
                if (!how.equals("changed") && !how.equals("staged")) {
                    sh("update-index", "--no-" + how, c.changed());
                }
                sh("reset", "-q", "--hard");
            }
        }
        // A file that is only marked to be added.
        other(FILE, "SUB");
        Files.writeString(ws.resolve("sub/new.txt"), "mine\n");
        sh("add", "-N", "sub/new.txt");
        assertTrue(refused(SWITCH, null, "add -N").contains("changes in sub/new.txt"));
        text("sub/new.txt", "mine\n", "add -N");
    }

    @Test
    void otherLettersThatAreOneNameCountToo() throws Exception {
        String composed = "\u00e9t\u00e9";
        String decomposed = "e\u0301te\u0301";
        Files.createDirectories(ws.resolve(composed));
        Files.writeString(ws.resolve(composed + "/x.txt"), "committed\n");
        sh("add", composed);
        sh("commit", "-q", "-m", "accents");
        Files.writeString(ws.resolve(composed + "/x.txt"), "mine\n");
        for (String at : List.of(decomposed, "\u00c9T\u00c9")) {
            other(FILE, at);
            refused(SWITCH, null, at);
            text(composed + "/x.txt", "mine\n", at);
        }
    }

    @Test
    void anUpdateIsCheckedToo() throws Exception {
        sh("config", "remote.origin.url", "https://example.invalid/x.git");
        sh("config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
        sh("branch", "behind");
        for (String at : List.of("CONF", "SUB")) {
            other(FILE, at);
            Files.writeString(ws.resolve("sub/s.txt"), "mine\n");
            for (String b : List.of("main", "behind")) {
                sh("update-ref", "refs/remotes/origin/" + b, "other");
                sh("config", "branch." + b + ".remote", "origin");
                sh("config", "branch." + b + ".merge", "refs/heads/" + b);
                String was = sh("rev-parse", b);
                refused("{\"op\":\"switch\",\"branch\":\"" + b + "\",\"update\":true}", null, b + " " + at);
                assertEquals(was, sh("rev-parse", b));
                text("sub/s.txt", "mine\n", at);
                text("conf/.jharness/settings.json", "committed\n", at);
            }
        }
    }

    /** From a folder of the repository the whole of it counts, as a switch changes all of it. */
    @Test
    void theWholeRepositoryCounts() throws Exception {
        other(FILE, "SUB");
        Files.writeString(ws.resolve("sub/s.txt"), "mine\n");
        GitOperations g = new GitOperations(
                new ProcessRunner(new EventBus("s-spell"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws)),
                Executables.resolve("git", ws).orElseThrow(),
                new Workspace(ws.resolve("conf")),
                Duration.ofSeconds(60));
        if (!oneName) {
            g.samePlace = (a, b) -> Spelling.same(a.toString(), b.toString());
        }
        String said =
                assertThrows(OperationException.class, () -> run(g, SWITCH)).getMessage();
        assertTrue(said.contains("uncommitted changes in sub/s.txt"), said);
        text("sub/s.txt", "mine\n", "from conf");
    }

    @Test
    void aHiddenFileIsntNamed() throws Exception {
        other(FILE, ".ENV");
        Files.writeString(ws.resolve(".env"), "mine\n");
        String said = refused(SWITCH, p -> p.equalsIgnoreCase(".env"), ".ENV");
        assertFalse(said.toLowerCase(java.util.Locale.ROOT).contains(".env"), said);
        text(".env", "mine\n", ".ENV");
    }

    /** Nothing uncommitted, or nothing in the way: the switch is git's. */
    @Test
    void whatLosesNothingRuns() throws Exception {
        other(FILE, "SUB");
        run(git(), SWITCH);
        // Back, and there again: what isn't on the disk can't be lost.
        run(git(), "{\"op\":\"switch\",\"branch\":\"main\"}");
        run(git(), SWITCH);
        sh("switch", "-q", "-f", "main");
        sh("reset", "-q", "--hard");

        other(FILE, "SUB/new.txt");
        Files.writeString(ws.resolve("sub/s.txt"), "mine\n");
        run(git(), SWITCH);
        text("sub/s.txt", "mine\n", "beside it");
        assertTrue(Files.exists(ws.resolve("SUB/new.txt")));
        sh("switch", "-q", "main");

        other(FILE, "CONF/x.txt");
        run(git(), SWITCH);
        text("conf/.jharness/settings.json", "committed\n", "beside it");
    }

    @Test
    void whereSpellingsAreTwoNamesBothMayStand() throws Exception {
        assumeFalse(oneName, "this disk takes them for one");
        for (String at : List.of("SUB", "CONF", "A.TXT", "SUB/S.TXT")) {
            other(FILE, at);
            Files.writeString(ws.resolve("sub/s.txt"), "mine\n");
            Files.writeString(ws.resolve("a.txt"), "mine\n");
            run(asHere(), SWITCH);
            assertTrue(Files.isRegularFile(ws.resolve(at), LinkOption.NOFOLLOW_LINKS), at);
            text("sub/s.txt", "mine\n", at);
            text("a.txt", "mine\n", at);
            text("conf/.jharness/settings.json", "committed\n", at);
            sh("switch", "-q", "-f", "main");
        }
    }

    @Test
    void aCheckThatGetsNoAnswerRefuses() throws Exception {
        other(FILE, "SUB");
        Files.writeString(ws.resolve("sub/s.txt"), "mine\n");
        for (String command : List.of("diff --cached", "ls-files -v", "diff --name-only -z --no-renames")) {
            for (String instead : List.of("echo broken >&2; exit 1", "printf 'half a name'; exit 0")) {
                GitOperations g = new GitOperations(
                        new ProcessRunner(new EventBus("s-spell"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws)),
                        GitSwitchChecksTest.stub(ws, exe, command, instead),
                        new Workspace(ws),
                        Duration.ofSeconds(60));
                String said = assertThrows(OperationException.class, () -> run(g, SWITCH), command)
                        .getMessage();
                assertTrue(said.contains("couldn't check"), command + ": " + said);
                text("sub/s.txt", "mine\n", command);
            }
        }
    }

    /** A restore leaves a file out when a folder stands at its place under another spelling. */
    @Test
    void aRestoreTakesNoOtherSpellingsPlace() throws Exception {
        String blob = sh("hash-object", "-w", "a.txt");
        for (String at : List.of("SUB", "CONF")) {
            sh("update-index", "--add", "--cacheinfo", FILE + "," + blob + "," + at);
        }
        Files.writeString(ws.resolve("sub/s.txt"), "mine\n");
        asHere().run(Json.parseObject("{\"op\":\"restore\",\"paths\":[\".\"]}"), p -> false, null);
        text("sub/s.txt", "committed\n", "restored, as asked");
        text("sub/deep/d.txt", "committed\n", "beside SUB");
        text("conf/.jharness/settings.json", "committed\n", "beside CONF");
        assertEquals(!oneName, Files.isRegularFile(ws.resolve("SUB")));
    }
}
