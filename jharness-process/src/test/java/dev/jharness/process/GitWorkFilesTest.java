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
