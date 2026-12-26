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
import java.util.Map;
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
        return ops(ws);
    }

    /** With the sandbox's writable folder {@code open}, the workspace or a folder above it. */
    private GitOperations ops(Path open) throws Exception {
        ChildSandbox sandbox = TestSandboxes.in(open, Files.createDirectories(tmp.resolve("home")));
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
        assertTrue(r.output().contains(" M a.txt") && r.output().contains("othing"), r.output());
        // A commit's own line and its message stay, whatever they mention.
        write("b.txt", "b\n");
        host(repo, "add", "b.txt");
        ProcessResult made = ops().run(req("{\"op\":\"commit\",\"message\":\"Read the .env file\"}"), hidden());
        assertEquals(0, made.exitCode(), made.output());
        assertTrue(made.output().contains("Read the .env file"), made.output());
    }

    private static boolean mentions(String line, Predicate<String> h) {
        long later = System.nanoTime() + Duration.ofMinutes(1).toNanos();
        return GitOutputFilter.mentions(line, false, new NameChecks(h, later, NameChecks.MAX_PARTS, p -> false));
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
                "fatal: pathspec 'a b.key' is beyond a symbolic link",
                "fatal: bad config line 1 in file .git/../my.key",
                "fatal: bad config line 1 in file x/.git/.././my.key",
                "fatal: bad config line 1 in file my.key/.git/config",
                "fatal: bad config line 1 in file my.key/.git/modules/x/config",
                "fatal: bad config line 1 in file .git/modules/my.key",
                "fatal: bad config line 1 in file .git/modules/x/modules/my.key",
                "fatal: Unable to create '/w/my.key/.git/index.lock': File exists.")) {
            assertTrue(mentions(line, h), line);
        }
        for (String line : List.of(
                "\tmodified:   a.txt",
                "fatal: not a git repository (or any of the parent directories): .git",
                "fatal: bad config line 1 in file .git/config",
                "fatal: Unable to create '" + repo + "/.git/index.lock': File exists.",
                "error: could not lock config file sub/.git/config: File exists",
                "fatal: bad config line 1 in file .git/modules/lib/config",
                "error: Your local changes to the following files would be overwritten by merge:")) {
            assertFalse(mentions(line, hidden()), line);
        }
        assertTrue(mentions("error: " + "word ".repeat(400) + "'.env'", h), "a long line too");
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

    /**
     * Settings of a repository that change what git prints: colors, columns, prefixes, extra text. The user may have them;
     * what the agent gets doesn't depend on them.
     */
    private static final List<String> OUTPUT_SETTINGS = List.of(
            "color.ui=always",
            "color.status=always",
            "color.diff=always",
            "color.branch=always",
            "color.advice=always",
            "color.decorate.HEAD=red",
            "column.ui=always",
            "column.status=always",
            "commit.verbose=2",
            "status.displayCommentPrefix=true",
            "status.submoduleSummary=true",
            "status.showStash=true",
            "status.short=true",
            "status.branch=true",
            "status.relativePaths=false",
            "status.renames=copies",
            "core.quotePath=false",
            "diff.noprefix=true",
            "diff.mnemonicPrefix=true",
            "diff.srcPrefix=x/",
            "diff.dstPrefix=y/",
            "diff.relative=true",
            "diff.orderFile=order",
            "diff.renames=copies",
            "diff.context=0",
            "diff.interHunkContext=9",
            "diff.colorMoved=zebra",
            "diff.wsErrorHighlight=all",
            "diff.algorithm=patience",
            "diff.indentHeuristic=false",
            "diff.suppressBlankEmpty=true",
            "diff.submodule=diff",
            "diff.statGraphWidth=3",
            "diff.statNameWidth=5",
            "log.date=raw",
            "log.decorate=full",
            "log.abbrevCommit=true",
            "log.showRoot=false",
            "log.follow=true",
            "log.diffMerges=combined",
            "i18n.logOutputEncoding=ISO-8859-1",
            "format.pretty=raw",
            "core.abbrev=30",
            "merge.stat=true",
            "advice.addIgnoredFile=true");

    @Test
    void outputIsTheSameWhateverTheRepositoryIsSetTo() throws Exception {
        write(".env", "SECRET-ONE\n");
        write("a.txt", "one\n\ntwo\nthree\nfour\nfive\n");
        write("clé.txt", "1\n");
        write("dir/moved.txt", "a long enough line to be found again\nand another one\n");
        write("order", "z*\n");
        base();
        host(repo, "branch", "other");
        write(".env", "SECRET-TWO\n");
        write("a.txt", "one\n\ntwo\nTHREE\nfour\nfive\n");
        write("clé.txt", "2\n");
        write("new 1.txt", "n\n");
        write("new2.key", "n\n");
        Map<String, String> plain = outputs();
        for (String c : OUTPUT_SETTINGS) {
            int eq = c.indexOf('=');
            host(repo, "config", c.substring(0, eq), c.substring(eq + 1));
        }
        Map<String, String> set = outputs();
        plain.forEach((op, out) -> assertEquals(out, set.get(op), op));
        for (String out : set.values()) {
            assertFalse(
                    out.contains("SECRET") || out.contains(".env") || out.contains(".key") || out.contains("\u001b"),
                    out);
        }
    }

    /** What each operation says; those that change something are run on a copy of the state git keeps. */
    private Map<String, String> outputs() throws Exception {
        Map<String, String> all = new java.util.TreeMap<>();
        for (String op : List.of(
                "{\"op\":\"commit\",\"message\":\"none\"}",
                "{\"op\":\"status\"}",
                "{\"op\":\"diff\"}",
                "{\"op\":\"diff\",\"stat\":true}",
                "{\"op\":\"log\"}",
                "{\"op\":\"log\",\"oneline\":true}",
                "{\"op\":\"show\",\"rev\":\"HEAD\"}",
                "{\"op\":\"show\",\"rev\":\"HEAD\",\"stat\":true}",
                "{\"op\":\"branch\"}",
                "{\"op\":\"switch\",\"branch\":\"other\"}",
                "{\"op\":\"switch\",\"branch\":\"main\"}",
                ADD,
                UNSTAGE)) {
            all.put(op, ops().run(req(op), hidden()).output());
        }
        return all;
    }

    /** Lines git prints in forms of its own, not only those that begin with "error:", lose a hidden name. */
    @Test
    void aConflictGitRemembersNamesNoHiddenFile() throws Exception {
        host(repo, "config", "rerere.enabled", "true");
        write(".env", "1\n");
        base();
        host(repo, "switch", "-q", "-c", "side");
        write(".env", "2\n");
        base();
        host(repo, "switch", "-q", "main");
        write(".env", "3\n");
        base();
        assertEquals(
                1,
                new ProcessBuilder("git", "merge", "-q", "side")
                        .directory(repo.toFile())
                        .redirectErrorStream(true)
                        .redirectOutput(tmp.resolve("merge.out").toFile())
                        .start()
                        .waitFor());
        write(".env", "4\n");
        host(repo, "add", ".env");
        ProcessResult r = ops().run(req("{\"op\":\"commit\",\"message\":\"Keep the .env file\"}"), hidden());
        assertEquals(0, r.exitCode(), r.output());
        assertTrue(r.output().contains("] Keep the .env file"), r.output());
        assertFalse(r.output().contains("'.env'"), r.output());
    }

    /** A name can hold what looks like another line of git's output; only what is gone from the disk leaves the index. */
    @Test
    void aNameWithALineBreakStandsForNothingElse() throws Exception {
        write("z", "1\n");
        base();
        write("z", "2\n");
        write("a'\nremove 'z", "x\n");
        ProcessResult r = ops().run(req(ADD), hidden());
        assertEquals(0, r.exitCode(), r.output());
        assertEquals("a'\nremove 'z\0z\0", host(repo, "ls-files", "-z"));
        assertEquals("2\n", host(repo, "show", ":z"));
    }

    /** An index entry git doesn't compare with the disk is replaced without a word when a file takes its folder's name. */
    @Test
    void aFileInTheWayOfAHiddenEntryIsLeftOut() throws Exception {
        write("d/.env", "SECRET\n");
        write("vault.key", "SECRET\n");
        write("a.txt", "1\n");
        base();
        host(repo, "update-index", "--skip-worktree", "d/.env", "vault.key");
        Files.delete(repo.resolve("d/.env"));
        Files.delete(repo.resolve("d"));
        Files.delete(repo.resolve("vault.key"));
        write("d", "a file now\n");
        write("vault.key/x", "x\n");
        write("a.txt", "2\n");
        assertTrue(ops().summary(req(ADD), hidden(), null).startsWith("git add . (1 file; "), "the question");
        ProcessResult r = ops().run(req(ADD), hidden());
        assertEquals(0, r.exitCode(), r.output());
        assertEquals("a.txt\nd/.env\nvault.key\n", host(repo, "ls-files"));
        assertTrue(r.output().contains("hidden from the agent"), r.output());
        assertEquals("a.txt\n", host(repo, "diff", "--cached", "--name-only"));
    }

    /** With the workspace a folder of a larger repository, git names paths from the repository's top in some places. */
    @Test
    void aWorkspaceInsideARepository() throws Exception {
        write("ws/a.txt", "1\n");
        write("ws/gone.txt", "1\n");
        write("ws/vault/s.txt", "1\n");
        write("above.txt", "1\n");
        base();
        ws = repo.resolve("ws");
        Predicate<String> h =
                new FilePolicy(new Workspace(ws), List.of(), List.of("vault/"), tmp.resolve("home"))::hidden;
        write("ws/a.txt", "2\n");
        write("ws/n.txt", "2\n");
        write("ws/.env", "SECRET\n");
        write("ws/vault/s.txt", "SECRET\n");
        Files.delete(repo.resolve("ws/gone.txt"));
        write("above.txt", "2\n");
        ProcessResult r = ops(repo).run(req(ADD), h);
        assertEquals(0, r.exitCode(), r.output());
        assertTrue(r.output().contains("2 files hidden"), r.output());
        assertEquals("ws/a.txt\nws/gone.txt\nws/n.txt\n", host(repo, "diff", "--cached", "--name-only"));
        assertEquals("git restore --staged . (3 files)", ops(repo).summary(req(UNSTAGE), h, null));
        assertEquals(0, ops(repo).run(req(UNSTAGE), h).exitCode());
        assertEquals("", host(repo, "diff", "--cached", "--name-only"));

        host(repo, "add", "above.txt", "ws/vault");
        ProcessResult c = ops(repo).run(req(COMMIT), h);
        assertEquals(0, c.exitCode(), c.output());
        assertTrue(c.output().contains("1 file in this commit is hidden"), c.output());
        ProcessResult none = ops(repo).run(req(COMMIT), h);
        assertEquals(1, none.exitCode());
        assertFalse(none.output().contains(".env") || none.output().contains("vault"), none.output());

        write("ws/vault/s.txt", "MINE\n");
        ProcessResult back = ops(repo).run(req(RESTORE), h);
        assertEquals(0, back.exitCode(), back.output());
        assertEquals("1\n", Files.readString(repo.resolve("ws/a.txt")));
        assertEquals("MINE\n", Files.readString(repo.resolve("ws/vault/s.txt")));
        assertTrue(Files.exists(repo.resolve("ws/gone.txt")));
    }

    /** The sandbox lets git change nothing above the workspace (on Linux it doesn't even see it); the call says it failed. */
    @Test
    void theRepositoryAboveTheWorkspaceIsNotChanged() throws Exception {
        write("ws/a.txt", "1\n");
        base();
        ws = repo.resolve("ws");
        write("ws/a.txt", "2\n");
        host(repo, "add", "ws/a.txt");
        write("ws/a.txt", "3\n");
        write("ws/.env", "SECRET\n");
        for (String op : List.of(ADD, UNSTAGE, RESTORE, COMMIT)) {
            ProcessResult r = ops().run(req(op), hidden());
            assertNotEquals(0, r.exitCode(), op + ": " + r.output());
            assertFalse(r.output().contains(".env") || r.output().isBlank(), op + ": " + r.output());
        }
        assertEquals("MM ws/a.txt\n?? ws/.env\n", status());
        assertEquals("3\n", Files.readString(repo.resolve("ws/a.txt")));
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
