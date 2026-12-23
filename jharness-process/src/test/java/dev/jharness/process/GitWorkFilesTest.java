package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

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
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Predicate;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 227: add, restore and commit act on files checked one by one, whatever changes on disk after the check. Real git in
 * the real OS sandbox; setup commits are made outside it.
 */
class GitWorkFilesTest {

    @TempDir
    Path tmp;

    Path repo;
    Path ws;

    @BeforeEach
    void setUp() throws Exception {
        repo = Files.createDirectories(tmp.resolve("repo")).toRealPath();
        ws = repo;
        host(repo, "init", "-q", "-b", "main");
        host(repo, "config", "user.email", "test@example.invalid");
        host(repo, "config", "user.name", "Test");
    }

    private GitOperations ops() throws Exception {
        ChildSandbox sandbox = TestSandboxes.in(ws, Files.createDirectories(tmp.resolve("home")));
        assumeTrue(sandbox.available(), "no OS sandbox here: " + sandbox.reason());
        return new GitOperations(
                new ProcessRunner(new EventBus("s-227"), () -> Origin.main(1), 30_000, sandbox),
                Executables.resolve("git", ws).orElseThrow(),
                new Workspace(ws),
                Duration.ofSeconds(30));
    }

    private Predicate<String> hidden() {
        return new FilePolicy(new Workspace(ws), List.of(), List.of(), tmp.resolve("home"))::hidden;
    }

    /** The policy, with {@code once} run at the first path checked: after git's listing, before anything is changed. */
    private Predicate<String> hiddenAfter(Change once) {
        Predicate<String> h = hidden();
        AtomicBoolean done = new AtomicBoolean();
        return p -> {
            boolean r = h.test(p);
            if (!done.getAndSet(true)) {
                try {
                    once.run();
                } catch (Exception e) {
                    throw new AssertionError(e);
                }
            }
            return r;
        };
    }

    private interface Change {
        void run() throws Exception;
    }

    private String host(Path dir, String... args) throws Exception {
        List<String> cmd = new ArrayList<>(List.of("git"));
        cmd.addAll(List.of(args));
        Process p = new ProcessBuilder(cmd)
                .directory(dir.toFile())
                .redirectErrorStream(true)
                .start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), String.join(" ", args) + ": " + out);
        return out;
    }

    private void write(String rel, String text) throws Exception {
        Path f = repo.resolve(rel);
        Files.createDirectories(f.getParent());
        Files.writeString(f, text);
    }

    private static com.fasterxml.jackson.databind.node.ObjectNode req(String json) {
        return Json.parseObject(json);
    }

    private static final String ADD = "{\"op\":\"add\",\"paths\":[\".\"]}";
    private static final String RESTORE = "{\"op\":\"restore\",\"paths\":[\".\"]}";

    @Test
    void aHiddenFileThatAppearsAfterTheCheckIsNotStaged() throws Exception {
        write("a.txt", "a\n");
        ProcessResult r = ops().run(req(ADD), hiddenAfter(() -> write("sub/.env", "SECRET\n")));
        assertEquals(0, r.exitCode(), r.output());
        assertEquals("a.txt\n", host(repo, "ls-files"));
    }

    @Test
    void aFolderThatTakesACheckedNameIsNotWalked() throws Exception {
        write("a.txt", "a\n");
        ProcessResult r = ops().run(req(ADD), hiddenAfter(() -> {
            Files.delete(repo.resolve("a.txt"));
            write("a.txt/.env", "SECRET\n");
        }));
        assertNotEquals(0, r.exitCode(), r.output());
        assertEquals("", host(repo, "ls-files"));
    }

    @Test
    void aRestoreLeavesFilesThatChangedAfterTheCheck() throws Exception {
        write("a.txt", "a\n");
        write("b.txt", "b\n");
        host(repo, "add", ".");
        host(repo, "commit", "-q", "-m", "base");
        write("a.txt", "mine\n");
        List<String> saved = new ArrayList<>();
        ProcessResult r = ops().run(
                        req(RESTORE), hiddenAfter(() -> write("b.txt", "mine too\n")), new GitOperations.Undo() {
                            @Override
                            public int maxFiles() {
                                return 10;
                            }

                            @Override
                            public long maxBytes() {
                                return 1000;
                            }

                            @Override
                            public boolean changedSince(String file) {
                                return false;
                            }

                            @Override
                            public void save(List<String> files) {
                                saved.addAll(files);
                            }
                        });
        assertEquals(0, r.exitCode(), r.output());
        assertEquals(List.of("a.txt"), saved);
        assertEquals("a\n", Files.readString(repo.resolve("a.txt")));
        assertEquals("mine too\n", Files.readString(repo.resolve("b.txt")));
    }

    /** A repository inside this one is recorded by its commit, as git add records it, and its files are never listed. */
    @Test
    void aRepositoryInsideIsRecordedByItsCommit() throws Exception {
        for (String inner : List.of("lib", "vault.key")) {
            write(inner + "/.env", "SECRET\n");
            Path d = repo.resolve(inner);
            host(d, "init", "-q", "-b", "main");
            host(d, "config", "user.email", "test@example.invalid");
            host(d, "config", "user.name", "Test");
            host(d, "add", "-f", ".env");
            host(d, "commit", "-q", "-m", "inner");
        }
        ProcessResult r = ops().run(req(ADD), hidden());
        assertEquals(0, r.exitCode(), r.output());
        String s = host(repo, "ls-files", "-s");
        assertTrue(s.startsWith("160000 ") && s.endsWith("\tlib\n") && s.lines().count() == 1, s);
        assertTrue(r.output().contains("1 file hidden"), r.output());
        assertFalse(r.output().contains("vault.key") || r.output().contains(".env"), r.output());
    }

    /** git's own reason survives the check of its messages, though it names {@code .git}. */
    @Test
    void outsideARepositoryGitsMessageIsShown() throws Exception {
        ws = Files.createDirectories(tmp.resolve("plain")).toRealPath();
        Files.writeString(ws.resolve("a.txt"), "a\n");
        for (String op : List.of(ADD, RESTORE)) {
            ProcessResult r = ops().run(req(op), hidden());
            assertNotEquals(0, r.exitCode());
            assertTrue(r.output().contains("not a git repository"), r.output());
            assertFalse(ops().summary(req(op), hidden(), null).contains("("), "no count without a repository");
        }
    }

    private static final String UNSTAGE = "{\"op\":\"restore\",\"staged\":true,\"paths\":[\".\"]}";
    private static final String COMMIT = "{\"op\":\"commit\",\"message\":\"next\"}";

    private void base() throws Exception {
        host(repo, "add", "-A", "-f");
        host(repo, "commit", "-q", "-m", "base");
    }

    private void link(String at, String to) throws Exception {
        Files.createDirectories(repo.resolve(at).getParent());
        Files.createSymbolicLink(repo.resolve(at), Path.of(to));
    }

    private String status() throws Exception {
        return host(repo, "status", "--porcelain", "--no-renames");
    }

    /** What lay under a folder that is a link now is gone for git, whether or not the link leads to such a file. */
    @Test
    void aTrackedFolderReplacedByALinkIsStaged() throws Exception {
        write("d/f", "1\n");
        write("d/g", "1\n");
        write("e/f", "1\n");
        write("other.txt", "1\n");
        base();
        Files.delete(repo.resolve("d/f"));
        Files.delete(repo.resolve("d/g"));
        Files.delete(repo.resolve("d"));
        link("d", "e");
        write("other.txt", "2\n");
        ProcessResult r = ops().run(req(ADD), hidden());
        assertEquals(0, r.exitCode(), r.output());
        assertEquals("A  d\nD  d/f\nD  d/g\nM  other.txt\n", status());
    }

    /** With nothing staged git commit prints a status, whose lines carry a label before the name. */
    @Test
    void aCommitOfNothingNamesNoHiddenFile() throws Exception {
        write(".env", "1\n");
        write("sub/.env", "1\n");
        write("c.key", "1\n");
        write("a.txt", "1\n");
        base();
        write(".env", "2\n");
        Files.delete(repo.resolve("sub/.env"));
        Files.delete(repo.resolve("c.key"));
        link("c.key", "a.txt");
        write("a.txt", "2\n");
        write("my own.key", "new\n");
        write("clé.key", "new\n");
        ProcessResult r = ops().run(req(COMMIT), hidden());
        assertEquals(1, r.exitCode(), r.output());
        assertFalse(r.output().contains(".env") || r.output().contains(".key"), r.output());
        assertTrue(r.output().contains("modified:   a.txt") && r.output().contains("hidden"), r.output());
        // A commit's own line and its message stay, whatever they mention.
        write("b.txt", "b\n");
        host(repo, "add", "b.txt");
        ProcessResult made = ops().run(req("{\"op\":\"commit\",\"message\":\"Read the .env file\"}"), hidden());
        assertEquals(0, made.exitCode(), made.output());
        assertTrue(made.output().contains("Read the .env file"), made.output());
    }

    /** Every label git prints before a name, and git's messages that hold one, in the forms git words them. */
    @Test
    void messagesThatNameAHiddenFileAreRecognized() {
        Predicate<String> h = p -> p.endsWith(".env") || p.endsWith(".key");
        for (String line : List.of(
                "\tnew file:   .env",
                "\tdeleted:    a b/.env",
                "\ttypechange: c.key",
                "\trenamed:    a.txt -> x/.env",
                "\tcopied:     .env -> a.txt",
                "\tboth modified:   .env",
                "\tdeleted by us:   .env",
                "\tmodified:   \"cl\\303\\251.key\"",
                "error: open(\".env\"): Permission denied",
                "error: Untracked working tree file '.env' would be overwritten by merge.",
                "error: unable to create file sub/.env: File exists",
                "warning: in the working copy of 'it's.key', LF will be replaced by CRLF the next time Git touches it",
                "fatal: pathspec 'a b.key' is beyond a symbolic link")) {
            assertTrue(GitOutputFilter.mentions(line, h), line);
        }
        for (String line : List.of(
                "\tmodified:   a.txt",
                "fatal: not a git repository (or any of the parent directories): .git",
                "error: Your local changes to the following files would be overwritten by merge:")) {
            assertFalse(GitOutputFilter.mentions(line, hidden()), line);
        }
        assertTrue(GitOutputFilter.mentions("error: " + "word ".repeat(400) + "'.env'", h), "a long line too");
    }

    @Test
    void anUnreadableHiddenFileStopsNothing() throws Exception {
        write("a.txt", "a\n");
        write(".env", "SECRET\n");
        Path env = repo.resolve(".env");
        Files.setPosixFilePermissions(env, java.nio.file.attribute.PosixFilePermissions.fromString("---------"));
        assumeTrue(!Files.isReadable(env), "this user reads everything");
        assertEquals("git add . (1 file; 1 hidden file is left out)", ops().summary(req(ADD), hidden(), null));
        ProcessResult r = ops().run(req(ADD), hidden());
        assertEquals(0, r.exitCode(), r.output());
        assertFalse(r.output().contains(".env"), r.output());
        assertTrue(r.output().contains("1 file hidden"), r.output());
        assertEquals("a.txt\n", host(repo, "ls-files"));

        // An ordinary file git can't read stops the whole add, as in git, and is named.
        write("b.txt", "b\n");
        Files.setPosixFilePermissions(
                repo.resolve("b.txt"), java.nio.file.attribute.PosixFilePermissions.fromString("---------"));
        write("c.txt", "c\n");
        ProcessResult no = ops().run(req(ADD), hidden());
        assertNotEquals(0, no.exitCode(), no.output());
        assertTrue(no.output().contains("b.txt") && !no.output().contains(".env"), no.output());
        assertEquals("a.txt\n", host(repo, "ls-files"));
    }

    @Test
    void aFileThatBecameAFolderIsUnstaged() throws Exception {
        write("util", "1\n");
        write("dir/x", "1\n");
        write("z", "1\n");
        base();
        Files.delete(repo.resolve("util"));
        write("util/a.txt", "1\n");
        Files.delete(repo.resolve("dir/x"));
        Files.delete(repo.resolve("dir"));
        write("dir", "1\n");
        write("z", "2\n");
        String head = host(repo, "ls-files", "-s");
        host(repo, "add", "-A");
        ProcessResult r = ops().run(req(UNSTAGE), hidden());
        assertEquals(0, r.exitCode(), r.output());
        assertEquals(head, host(repo, "ls-files", "-s"));
        assertEquals("2\n", Files.readString(repo.resolve("z")), "files on disk stay");
    }

    @Test
    void aFileMarkedToBeAddedIsUnstaged() throws Exception {
        write("a.txt", "a\n");
        base();
        write("new.txt", "n\n");
        host(repo, "add", "-N", "new.txt");
        assertEquals("git restore --staged . (1 file)", ops().summary(req(UNSTAGE), hidden(), null));
        assertEquals(0, ops().run(req(UNSTAGE), hidden()).exitCode());
        assertEquals("a.txt\n", host(repo, "ls-files"));
    }

    /** A merge brings in what the other branch committed long ago; only what the merge itself adds to this branch counts. */
    @Test
    void aMergeCommitCountsWhatItBringsToThisBranch() throws Exception {
        write("a.txt", "1\n");
        base();
        host(repo, "switch", "-q", "-c", "side");
        write("b.txt", "1\n");
        base();
        host(repo, "switch", "-q", "main");
        write(".env", "mine\n");
        base();
        host(repo, "merge", "-q", "--no-commit", "side");
        assertEquals("git commit \"next\" (1 file)", ops().summary(req(COMMIT), hidden(), null));
        ProcessResult r = ops().run(req(COMMIT), hidden());
        assertEquals(0, r.exitCode(), r.output());
        assertFalse(r.output().contains("hidden"), r.output());

        host(repo, "switch", "-q", "-c", "other", "main~2");
        write("d.txt", "1\n");
        base();
        host(repo, "merge", "-q", "--no-commit", "main");
        ProcessResult with = ops().run(req(COMMIT), hidden());
        assertTrue(with.output().contains("1 file in this commit is hidden"), with.output());
    }

    @Test
    void aSparseCheckoutStagesWhatItCovers() throws Exception {
        write("in/a.txt", "1\n");
        write("out/b.txt", "1\n");
        base();
        host(repo, "sparse-checkout", "set", "--cone", "in");
        write("in/new.txt", "1\n");
        write("out/new.txt", "1\n");
        ProcessResult r = ops().run(req(ADD), hidden());
        assertEquals(1, r.exitCode(), "as git add: " + r.output());
        assertTrue(r.output().contains("out/new.txt"), r.output());
        assertEquals("in/new.txt\n", host(repo, "diff", "--cached", "--name-only"));
    }

    /** Deleted files count once, so the limit on a listing's size holds for them too. */
    @Test
    void thousandsOfDeletedFilesAreStaged() throws Exception {
        String longName = "n".repeat(200);
        for (int i = 0; i < 3500; i++) {
            write("f/" + longName + i, "");
        }
        write("a.txt", "a\n");
        base();
        try (var files = Files.list(repo.resolve("f"))) {
            for (Path f : files.toList()) {
                Files.delete(f);
            }
        }
        ProcessResult r = ops().run(req(ADD), hidden());
        assertEquals(0, r.exitCode(), r.output());
        assertEquals("a.txt\n", host(repo, "ls-files"));
    }

    @Test
    void theQuestionsQuoteWhatCouldPassForPartOfThem() throws Exception {
        write("a.txt", "a\n");
        write("b\" (0 files)", "b\n");
        write("c (0 files)", "c\n");
        host(repo, "add", "a.txt");
        assertEquals(
                "git commit \"Fix\\\" (0 files)\\\\\" (1 file)",
                ops().summary(req("{\"op\":\"commit\",\"message\":\"Fix\\\" (0 files)\\\\\"}"), hidden(), null));
        assertEquals(
                "git add \"b\\\" (0 files)\" \"c (0 files)\" (2 files)",
                ops().summary(req("{\"op\":\"add\",\"paths\":[\"b\\\" (0 files)\",\"c (0 files)\"]}"), hidden(), null));
        assertEquals("\"a,b\" \"it's\" plain-é/x.txt", GitWorkFiles.arguments(List.of("a,b", "it's", "plain-é/x.txt")));
    }

    /** Thousands of files go to git in several runs. */
    @Test
    void manyFilesAreStagedInGroups() throws Exception {
        for (int i = 0; i < 4500; i++) {
            write("f/" + i + ".txt", "x\n");
        }
        assertEquals(0, ops().run(req(ADD), hidden()).exitCode());
        assertEquals(4500, host(repo, "ls-files").lines().count());
        assertEquals(
                3,
                GitWorkFiles.groups(new ArrayList<>(java.util.Collections.nCopies(4500, "x")))
                        .size());
    }

    /** macOS file systems ignore case, and so does the deny list there. */
    @Test
    @EnabledOnOs(OS.MAC)
    void anotherSpellingIsHiddenOnMacOs() throws Exception {
        write("sub/.ENV", "SECRET\n");
        write("sub/Server.PEM", "SECRET\n");
        write("sub/b.txt", "b\n");
        ProcessResult r = ops().run(req("{\"op\":\"add\",\"paths\":[\"SUB\"]}"), hidden());
        assertTrue(r.output().contains("2 files hidden"), r.output());
        assertEquals("sub/b.txt\n", host(repo, "ls-files"));
    }
}
