package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.Workspace;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 232: what a git call says and leaves when its time runs out. No test waits for a race: a stand-in git stops at a
 * known point and marks it with a file, and {@link ProcessRunner#waiting} lets the time run out once the file is there.
 */
class GitOutOfTimeTest {

    @TempDir
    Path tmp;

    Path ws;
    String exe;
    /** Made by a stand-in git when it has got to where the time shall run out. */
    Path reached;

    ProcessRunner runner;

    /** Test setup only, outside ProcessRunner. */
    private String sh(String... args) throws Exception {
        List<String> cmd =
                new ArrayList<>(List.of(exe, "-c", "user.name=Test", "-c", "user.email=test@example.invalid"));
        cmd.addAll(List.of(args));
        Process p = new ProcessBuilder(cmd)
                .directory(ws.toFile())
                .redirectErrorStream(true)
                .start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), String.join(" ", args) + ": " + out);
        return out.strip();
    }

    private void commitFile(String path, String text) throws Exception {
        Files.writeString(ws.resolve(path), text);
        sh("add", path);
        sh("commit", "-q", "-m", path);
    }

    /** Branch {@code up} is one commit behind {@code origin/up}, which changes a.txt and z.slow; HEAD is on {@code work}. */
    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("repo")).toRealPath();
        exe = Executables.resolve("git", ws).orElseThrow().path().toString();
        sh("init", "-q", "-b", "work");
        sh("config", "user.name", "Test");
        sh("config", "user.email", "test@example.invalid");
        reached = ws.resolve(".git/reached");
        Files.writeString(ws.resolve(".gitattributes"), "*.slow filter=slow\n");
        sh("add", ".gitattributes");
        Files.writeString(ws.resolve("z.slow"), "old\n");
        sh("add", "z.slow");
        commitFile("a.txt", "old\n");
        sh("branch", "up");
        sh("switch", "-q", "-c", "next");
        Files.writeString(ws.resolve("z.slow"), "new\n");
        sh("add", "z.slow");
        commitFile("a.txt", "new\n");
        sh("config", "remote.origin.url", "https://example.invalid/x.git");
        sh("config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
        sh("update-ref", "refs/remotes/origin/up", "HEAD");
        sh("switch", "-q", "work");
        sh("branch", "-q", "-D", "next");
        sh("config", "branch.up.remote", "origin");
        sh("config", "branch.up.merge", "refs/heads/up");
        runner = new ProcessRunner(new EventBus("s-time"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws));
    }

    private GitOperations git(Executable e) {
        return new GitOperations(runner, e, new Workspace(ws), Duration.ofSeconds(60));
    }

    /**
     * A git whose commands holding {@code command} run {@code instead}, where {@code REAL} is the real git and
     * {@code REACHED} marks the point where the time runs out.
     */
    private GitOperations standIn(String command, String instead) throws Exception {
        String said = instead.replace("REAL", "'" + exe + "'").replace("REACHED", ": > '" + reached + "'");
        runner.waiting(outOfTimeAt(reached, a -> (" " + String.join(" ", a) + " ").contains(" " + command + " ")));
        return git(GitSwitchChecksTest.stub(ws, exe, command, said));
    }

    /** The time of these commands runs out once {@code mark} is there. */
    static ProcessRunner.Waiting outOfTimeAt(Path mark, Predicate<List<String>> which) {
        return (p, args, timeout) -> {
            if (!which.test(args)) {
                return p.waitFor(timeout.toMillis(), TimeUnit.MILLISECONDS);
            }
            long until = System.nanoTime() + Duration.ofSeconds(60).toNanos();
            while (!Files.exists(mark)) {
                if (p.waitFor(5, TimeUnit.MILLISECONDS)) {
                    return true;
                }
                assertTrue(System.nanoTime() < until, "the program never got to " + mark);
            }
            return false;
        };
    }

    /** A checkout that writes a.txt, then hangs on z.slow with the index locked, as a large one is when it is stopped. */
    private static final String STUCK =
            "exec REAL -c \"filter.slow.smudge=REACHED; exec sleep 60\" -c filter.slow.clean=cat -c filter.slow.required=true \"$@\"";
    /** One whose work is done, but that hasn't ended. */
    private static final String DONE = "REAL \"$@\"; REACHED; exec sleep 60";

    private static ProcessResult run(GitOperations g, String json) {
        return g.run(Json.parseObject(json), x -> false);
    }

    private static final String SWITCH = "switch --no-overwrite-ignore";
    private static final String UPDATE = "{\"op\":\"switch\",\"branch\":\"up\",\"update\":true}";

    private boolean locked() {
        return Files.exists(ws.resolve(".git/index.lock"));
    }

    @Test
    void anUpdateStoppedDuringTheCheckoutSaysWhereThingsStand() throws Exception {
        String old = sh("rev-parse", "up");
        ProcessResult r = run(standIn(SWITCH, STUCK), UPDATE);
        assertTrue(r.timedOut(), r.output());
        assertEquals("new\n", Files.readString(ws.resolve("a.txt")), "the checkout had begun");
        assertEquals("ref: refs/heads/work\n", Files.readString(ws.resolve(".git/HEAD")));
        assertEquals(old, sh("rev-parse", "up"), "the branch went back");
        assertFalse(r.output().contains("nothing was switched"), r.output());
        assertTrue(r.output().contains("Time ran out") && r.output().contains("HEAD is on work"), r.output());
        assertTrue(r.output().contains("half changed") && r.output().contains("status"), r.output());
        assertTrue(r.output().contains("up was left at " + old.substring(0, 12)), r.output());
        assertEquals(r.output(), r.full());
        assertFalse(locked(), "git removed its lock");
    }

    @Test
    void anUpdateStoppedOnceHeadHadMovedKeepsTheBranch() throws Exception {
        String to = sh("rev-parse", "origin/up");
        ProcessResult r = run(standIn(SWITCH, DONE), UPDATE);
        assertTrue(r.timedOut(), r.output());
        assertEquals("ref: refs/heads/up\n", Files.readString(ws.resolve(".git/HEAD")));
        assertEquals(to, sh("rev-parse", "up"), "a branch that is checked out doesn't move");
        assertEquals("", sh("status", "--porcelain", "-uno"));
        assertTrue(r.output().contains("HEAD is on up, so the switch was made"), r.output());
        assertFalse(r.output().contains("nothing was switched") || r.output().contains("half changed"), r.output());
        assertTrue(r.output().contains("up is now at " + to.substring(0, 12)), r.output());
    }

    /** Whatever ended git, HEAD tells what it did. */
    @Test
    void anUpdateKilledFromOutsideOnceHeadHadMovedKeepsTheBranch() throws Exception {
        String to = sh("rev-parse", "origin/up");
        ProcessResult r = run(standIn(SWITCH, "REAL \"$@\"; kill -9 $$"), UPDATE);
        assertFalse(r.timedOut());
        assertNotEquals(0, r.exitCode());
        assertEquals(to, sh("rev-parse", "up"));
        assertEquals("", sh("status", "--porcelain", "-uno"));
        assertFalse(r.output().contains("nothing was switched"), r.output());
        assertTrue(r.output().contains("HEAD is on up"), r.output());
    }

    private static final String PLAIN = "{\"op\":\"switch\",\"branch\":\"up\"}";

    /** Esc interrupts the thread that waits for git. */
    @Test
    void aSwitchTheUserStopsLeavesNoLock() throws Exception {
        sh("branch", "-q", "-f", "up", "origin/up");
        GitOperations g = standIn(SWITCH, STUCK);
        // A short time doesn't end the checkout, but Esc does.
        runner.waiting((p, args, timeout) -> p.waitFor(60, TimeUnit.SECONDS));
        java.util.concurrent.atomic.AtomicReference<Throwable> thrown =
                new java.util.concurrent.atomic.AtomicReference<>();
        Thread t = Thread.ofPlatform().start(() -> {
            try {
                run(g, brief(PLAIN));
            } catch (Throwable e) {
                thrown.set(e);
            }
        });
        long until = System.nanoTime() + Duration.ofSeconds(60).toNanos();
        while (!Files.exists(reached)) {
            assertTrue(t.isAlive() && System.nanoTime() < until, "the checkout never began: " + thrown.get());
            Thread.sleep(5); // real time: waits for git to get there
        }
        assertTrue(locked(), "git holds its lock");
        t.interrupt();
        t.join(Duration.ofSeconds(30));
        assertInstanceOf(IllegalStateException.class, thrown.get());
        assertFalse(locked(), "git removed its lock");
    }

    /** Stops a call with an interrupt, as Esc does, once {@code when} is there; what it says it left. */
    private GitOperations.Left stopped(GitOperations g, String json, Path when) throws Exception {
        // Only the interrupt ends it.
        runner.waiting((p, args, timeout) -> p.waitFor(60, TimeUnit.SECONDS));
        List<GitOperations.Left> left = new java.util.concurrent.CopyOnWriteArrayList<>();
        java.util.concurrent.atomic.AtomicReference<Throwable> thrown =
                new java.util.concurrent.atomic.AtomicReference<>();
        boolean[] interrupted = {false};
        Thread t = Thread.ofPlatform().start(() -> {
            try {
                g.run(Json.parseObject(json), x -> false, null, left::add);
            } catch (Throwable e) {
                interrupted[0] = Thread.currentThread().isInterrupted();
                thrown.set(e);
            }
        });
        long until = System.nanoTime() + Duration.ofSeconds(60).toNanos();
        while (!Files.exists(when)) {
            assertTrue(t.isAlive() && System.nanoTime() < until, json + " never got there: " + thrown.get());
            Thread.sleep(5); // real time: waits for git to get there
        }
        t.interrupt();
        t.join(Duration.ofSeconds(30));
        assertInstanceOf(Interrupted.class, thrown.get(), json);
        assertTrue(interrupted[0], "the thread stays interrupted: " + json);
        assertEquals(1, left.size(), json + " told " + left);
        assertTrue(left.getFirst().stopped(), json);
        return left.getFirst();
    }

    private static final String GO_ON = " before you go on.";

    /** Spec 234: a call the user stops says what it left, read once git has ended. */
    @Test
    void aStoppedSwitchSaysWhatItLeft() throws Exception {
        sh("branch", "-q", "-f", "up", "origin/up");
        GitOperations.Left l = stopped(standIn(SWITCH, STUCK), PLAIN, reached);
        assertTrue(l.files());
        assertEquals("HEAD is on work, and files may be half changed: look at git status" + GO_ON, l.user());
        assertEquals(
                "HEAD is on work, and files may be half changed: look at api.git({op: \"status\"})" + GO_ON, l.agent());
        sh("checkout", "-q", "-f", "work");
        Files.delete(reached);
        l = stopped(standIn(SWITCH, DONE), PLAIN, reached);
        assertTrue(l.files());
        assertEquals("HEAD is on up, so the switch was made.", l.user());
        sh("switch", "-q", "work");
        Files.delete(reached);
        l = stopped(standIn(SWITCH, DONE), "{\"op\":\"switch\",\"branch\":\"made\",\"create\":true}", reached);
        assertFalse(l.files(), "a new branch at the same commit changes no file");
        assertEquals("HEAD is on made, so the switch was made.", l.user());
    }

    @Test
    void aStoppedUpdateSaysWhereTheBranchIs() throws Exception {
        String from = sh("rev-parse", "up").substring(0, 12);
        String to = sh("rev-parse", "origin/up").substring(0, 12);
        String moved = "up is now at " + to + " (origin/up); it was at " + from + ".";
        GitOperations.Left l = stopped(standIn(SWITCH, STUCK), UPDATE, reached);
        assertTrue(l.files());
        assertEquals(
                "HEAD is on work, and files may be half changed: look at git status" + GO_ON + " " + moved, l.user());
        sh("checkout", "-q", "-f", "work");
        sh("branch", "-q", "-f", "up", from);
        Files.delete(reached);
        // Once the branch has moved, but before the switch.
        l = stopped(standIn("update-ref", DONE), UPDATE, reached);
        assertFalse(l.files());
        assertEquals(moved, l.user());
    }

    @Test
    void theOtherStoppedWritesSayWhatTheyLeft() throws Exception {
        Files.writeString(ws.resolve("a.txt"), "mine\n");
        GitOperations.Left l = stopped(
                standIn("restore", "REACHED; exec sleep 60"), "{\"op\":\"restore\",\"paths\":[\"a.txt\"]}", reached);
        assertTrue(l.files(), "without copies nobody can tell");
        assertEquals("0 files were restored for certain, and more may be: look at git status" + GO_ON, l.user());
        Files.delete(reached);
        l = stopped(standIn("update-index", DONE), "{\"op\":\"add\",\"paths\":[\"a.txt\"]}", reached);
        assertFalse(l.files());
        assertEquals("0 files were staged for certain, and more may be: look at git status" + GO_ON, l.user());
        Files.delete(reached);
        l = stopped(standIn("commit", DONE), "{\"op\":\"commit\",\"message\":\"m\"}", reached);
        assertFalse(l.files());
        assertEquals("The commit was made: " + sh("rev-parse", "HEAD").substring(0, 12) + ".", l.user());
    }

    /** Before git has started on the files nothing is changed, whatever it was asked for. */
    @Test
    void aCallStoppedBeforeGitBeganLeftNothing() throws Exception {
        sh("branch", "-q", "-f", "up", "origin/up");
        Files.writeString(ws.resolve("z.slow"), "mine\n");
        for (String json : List.of(
                PLAIN,
                "{\"op\":\"restore\",\"paths\":[\"z.slow\"]}",
                "{\"op\":\"commit\",\"message\":\"m\"}",
                "{\"op\":\"add\",\"paths\":[\"z.slow\"]}")) {
            Files.deleteIfExists(reached);
            GitOperations.Left l = stopped(standIn("^filter\\.", "REACHED; exec sleep 60"), json, reached);
            assertFalse(l.files(), json);
            assertEquals("", l.user(), json);
            assertEquals("Nothing was changed.", l.agent(), json);
        }
        assertEquals("mine\n", Files.readString(ws.resolve("z.slow")));
    }

    /**
     * Runs a call with an undo of its own on a runner whose thread is interrupted at a fixed point: at the event
     * {@code when} of the first command that holds {@code of}, its start or, with its answer read, its end.
     */
    private Interrupted interruptedAt(
            String when,
            String of,
            String json,
            GitOperations.Undo undo,
            List<List<String>> started,
            List<GitOperations.Left> left) {
        EventBus bus = new EventBus("s-point");
        boolean[] at = {false, false};
        bus.subscribe(e -> {
            // On the thread that runs git.
            if (e.type().equals("process.started")) {
                List<String> args = new ArrayList<>();
                e.body().get("args").forEach(x -> args.add(x.asText()));
                started.add(args);
                at[0] |= (" " + String.join(" ", args) + " ").contains(" " + of + " ");
            }
            if (e.type().equals(when) && at[0] && !at[1]) {
                at[1] = true;
                Thread.currentThread().interrupt();
            }
        });
        GitOperations g = new GitOperations(
                new ProcessRunner(bus, () -> Origin.main(1), 30_000, TestSandboxes.in(ws)),
                Executables.resolve("git", ws).orElseThrow(),
                new Workspace(ws),
                Duration.ofSeconds(60));
        try {
            return assertThrows(
                    Interrupted.class, () -> g.run(Json.parseObject(json), x -> false, undo, left::add), json);
        } finally {
            assertTrue(at[1], json + " never ran " + of);
            assertTrue(Thread.interrupted(), "the thread stays interrupted: " + json);
        }
    }

    /** An interrupt between the last lookup and git's start keeps git from starting. */
    @Test
    void anInterruptBeforeGitStartsKeepsItFromStarting() throws Exception {
        sh("branch", "-q", "-f", "up", "origin/up");
        List<List<String>> started = new ArrayList<>();
        List<GitOperations.Left> left = new ArrayList<>();
        interruptedAt("process.completed", "^filter\\.", PLAIN, null, started, left);
        assertTrue(started.stream().noneMatch(a -> a.contains("switch")), started.toString());
        assertEquals("ref: refs/heads/work\n", Files.readString(ws.resolve(".git/HEAD")));
        assertEquals(List.of(new GitOperations.Left("switch", true, false, "", "Nothing was changed.")), left);
    }

    /** A stop stays one when noting what git left fails too. */
    @Test
    void aFailureAfterAStopDoesntHideIt() throws Exception {
        Files.writeString(ws.resolve("a.txt"), "mine\n");
        List<GitOperations.Left> left = new ArrayList<>();
        Interrupted e = interruptedAt(
                "process.started",
                "restore",
                "{\"op\":\"restore\",\"paths\":[\"a.txt\"]}",
                new GitOperations.Undo() {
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
                        // Nothing to save here.
                    }

                    @Override
                    public int settle() {
                        throw new java.io.UncheckedIOException(new java.io.IOException("disk full"));
                    }
                },
                new ArrayList<>(),
                left);
        assertEquals(1, e.getSuppressed().length);
        assertTrue(left.getFirst().stopped() && left.getFirst().files(), left.toString());
    }

    /** What a call that ended by itself may have changed. */
    @Test
    void aCallThatEndedSaysWhetherFilesMayHaveChanged() throws Exception {
        sh("branch", "-q", "-f", "up", "origin/up");
        GitOperations g = git(Executables.resolve("git", ws).orElseThrow());
        record Case(String json, boolean files) {}
        for (Case c : List.of(
                new Case(PLAIN, true),
                new Case(PLAIN, false), // it is there already
                new Case("{\"op\":\"switch\",\"branch\":\"work\"}", true),
                new Case("{\"op\":\"switch\",\"branch\":\"new\",\"create\":true}", false),
                new Case("{\"op\":\"switch\",\"branch\":\"new\",\"create\":true}", false), // refused
                new Case("{\"op\":\"status\"}", false))) {
            List<GitOperations.Left> left = new ArrayList<>();
            g.run(Json.parseObject(c.json()), x -> false, null, left::add);
            assertEquals(1, left.size());
            assertEquals(c.files(), left.getFirst().files(), c.toString());
            assertFalse(left.getFirst().stopped());
        }
        // Refused for the user's changes, and one whose time ran out on the way.
        Files.writeString(ws.resolve("a.txt"), "mine\n");
        List<GitOperations.Left> left = new ArrayList<>();
        g.run(Json.parseObject(PLAIN), x -> false, null, left::add);
        assertFalse(left.getFirst().files());
        sh("checkout", "-q", "-f", "work");
        standIn(SWITCH, STUCK).run(Json.parseObject(PLAIN), x -> false, null, left::add);
        assertTrue(left.getLast().files());
    }

    /** The time of the commands holding {@code command} is out at once. */
    private void noTimeFor(String command) {
        runner.waiting((p, args, timeout) -> !(" " + String.join(" ", args) + " ").contains(" " + command + " ")
                && p.waitFor(timeout.toMillis(), TimeUnit.MILLISECONDS));
    }

    private static void ranOutOfTime(String what, org.junit.jupiter.api.function.Executable call) {
        String said = assertThrows(OperationException.class, call, what).getMessage();
        assertTrue(said.contains("ran out of time"), what + ": " + said);
        for (String wrong : List.of(
                "no remote named",
                "failed",
                "no current branch",
                "found no",
                "names no",
                "changed while",
                "upstream",
                "can't be read")) {
            assertFalse(said.contains(wrong), what + ": " + said);
        }
    }

    /** A lookup that runs out of time says nothing about what it looked up. */
    @Test
    void aLookupWithoutAnAnswerIsNeverReadAsOne() throws Exception {
        sh("config", "remote.origin.url", "https://github.com/acme/x.git");
        GitOperations g = new GitOperations(
                runner,
                Executables.resolve("git", ws).orElseThrow(),
                new Workspace(ws),
                Duration.ofSeconds(60),
                Duration.ofMinutes(10),
                false,
                java.util.Map.of("github.com", "token"));
        String pr = "{\"op\":\"pr\",\"title\":\"t\",\"base\":\"main\"}";
        noTimeFor("get-url");
        for (String op : List.of("fetch", "pull", "push", "prList")) {
            ranOutOfTime(op, () -> g.summary(Json.parseObject("{\"op\":\"" + op + "\"}"), x -> false, null));
        }
        ranOutOfTime("prView", () -> g.pullTarget(Json.parseObject("{\"op\":\"prView\",\"number\":1}"), x -> false));
        ranOutOfTime("pr", () -> g.pullRequest(Json.parseObject(pr), x -> false));
        noTimeFor("rev-parse --abbrev-ref HEAD");
        ranOutOfTime("pr head", () -> g.pullRequest(Json.parseObject(pr), x -> false));
        runner.waiting((p, args, timeout) -> p.waitFor(timeout.toMillis(), TimeUnit.MILLISECONDS));
        assertEquals("work", g.pullRequest(Json.parseObject(pr), x -> false).head());
        assertTrue(assertThrows(
                        OperationException.class,
                        () -> g.summary(Json.parseObject("{\"op\":\"fetch\",\"remote\":\"other\"}"), x -> false, null))
                .getMessage()
                .startsWith("no remote named \"other\" (error: No such remote 'other'"));
    }

    @Test
    void norIsOneAboutTheRepository() throws Exception {
        record Case(String command, String json) {}
        String head = sh("rev-parse", "HEAD");
        String up = sh("rev-parse", "up");
        Files.writeString(ws.resolve("a.txt"), "mine\n");
        sh("rm", "-q", "--cached", "z.slow");
        String index = sh("ls-files", "-s");
        for (Case c : List.of(
                new Case("rev-list --count", UPDATE),
                // A repository's filter program could run if this were read as "none".
                new Case("^filter\\.", PLAIN),
                new Case("^filter\\.", "{\"op\":\"commit\",\"message\":\"m\"}"),
                new Case("^filter\\.", "{\"op\":\"add\",\"paths\":[\"a.txt\"]}"),
                new Case("^filter\\.", "{\"op\":\"restore\",\"paths\":[\"a.txt\"]}"),
                new Case("^filter\\.", "{\"op\":\"status\"}"),
                new Case(
                        "rev-parse --verify --quiet HEAD",
                        "{\"op\":\"restore\",\"staged\":true,\"paths\":[\"z.slow\"]}"),
                new Case("rev-parse --show-prefix", "{\"op\":\"add\",\"paths\":[\"a.txt\"]}"),
                new Case("symbolic-ref -q HEAD", "{\"op\":\"branch\"}"),
                new Case("rev-parse --verify --quiet", "{\"op\":\"show\",\"rev\":\"HEAD\"}"),
                new Case("cat-file -t", "{\"op\":\"show\",\"rev\":\"HEAD\"}"),
                new Case("rev-parse --verify --quiet", "{\"op\":\"diff\",\"rev\":\"HEAD\"}"),
                new Case("cat-file -t", "{\"op\":\"show\",\"rev\":\"HEAD:a.txt\"}"))) {
            noTimeFor(c.command());
            ranOutOfTime(
                    c.toString(), () -> run(git(Executables.resolve("git", ws).orElseThrow()), c.json()));
            assertEquals(index, sh("ls-files", "-s"), c.toString());
            assertEquals(head, sh("rev-parse", "work"), c.toString());
            assertEquals(up, sh("rev-parse", "up"), c.toString());
            assertEquals("ref: refs/heads/work\n", Files.readString(ws.resolve(".git/HEAD")), c.toString());
            assertEquals("mine\n", Files.readString(ws.resolve("a.txt")), c.toString());
        }
    }

    /** Whether a detached HEAD is one is asked apart, and its commit too. */
    @Test
    void aBranchListSaysWhenHeadCouldntBeRead() throws Exception {
        sh("switch", "-q", "--detach");
        GitOperations g = git(Executables.resolve("git", ws).orElseThrow());
        assertTrue(run(g, "{\"op\":\"branch\"}").output().startsWith("* (HEAD detached at "));
        noTimeFor("rev-parse --short HEAD");
        ranOutOfTime("commit", () -> run(g, "{\"op\":\"branch\"}"));
    }

    /** Finding the repository without an answer isn't finding none. */
    @Test
    void aRepositoryThatWasntFoundInTimeIsThere() throws Exception {
        noTimeFor("rev-parse --show-toplevel --show-prefix");
        for (String op : List.of("status", "diff")) {
            ProcessResult r = run(git(Executables.resolve("git", ws).orElseThrow()), "{\"op\":\"" + op + "\"}");
            assertTrue(r.timedOut(), op);
            assertTrue(r.output().contains("Time ran out"), op + ": " + r.output());
            assertFalse(r.output().contains("no repository"), op + ": " + r.output());
        }
    }

    @Test
    void aPlainSwitchOutOfTimeSaysWhereHeadIs() throws Exception {
        sh("branch", "-q", "-f", "up", "origin/up");
        ProcessResult r = run(standIn(SWITCH, STUCK), PLAIN);
        assertTrue(
                r.output()
                        .contains("Time ran out (60000 ms), so git was stopped. HEAD is on work, and files may be"
                                + " half changed"),
                r.output());
        sh("checkout", "-q", "-f", "work");
        Files.delete(reached);
        r = run(standIn(SWITCH, DONE), PLAIN);
        assertTrue(r.output().endsWith("HEAD is on up, so the switch was made.\n"), r.output());
        Files.delete(reached);
        r = run(standIn(SWITCH, DONE), "{\"op\":\"switch\",\"branch\":\"made\",\"create\":true}");
        assertTrue(r.output().endsWith("HEAD is on made, so the switch was made.\n"), r.output());
        // A HEAD that is on no branch.
        sh("switch", "-q", "--detach", "work");
        Files.delete(reached);
        r = run(standIn(SWITCH, STUCK), PLAIN);
        String at = sh("rev-parse", "work").substring(0, 12);
        assertTrue(r.output().contains("HEAD is at " + at + ", and files may be half changed"), r.output());
    }

    /** git's refusal of a branch that is there and checked out isn't a switch that was made. */
    @Test
    void aRefusedSwitchClaimsNothing() throws Exception {
        GitOperations g = git(Executables.resolve("git", ws).orElseThrow());
        ProcessResult r = run(g, "{\"op\":\"switch\",\"branch\":\"work\",\"create\":true}");
        assertNotEquals(0, r.exitCode());
        assertFalse(r.output().contains("HEAD is") || r.output().contains("Time ran out"), r.output());
        Files.writeString(ws.resolve("a.txt"), "mine\n");
        String old = sh("rev-parse", "up");
        r = run(g, UPDATE);
        assertTrue(
                r.output().endsWith("up was left at " + old.substring(0, 12) + "; nothing was switched.\n"),
                r.output());
        assertEquals(old, sh("rev-parse", "up"));
    }

    @Test
    void anUpdateOfTheCurrentBranchSaysWhereItIs() throws Exception {
        sh("switch", "-q", "up");
        String old = sh("rev-parse", "up").substring(0, 12);
        String to = sh("rev-parse", "origin/up").substring(0, 12);
        ProcessResult r = run(standIn("merge --ff-only", STUCK), UPDATE);
        assertTrue(r.output().contains("HEAD is on up, and files may be half changed"), r.output());
        assertTrue(r.output().contains("up was left at " + old), r.output());
        sh("checkout", "-q", "-f", "up");
        Files.delete(reached);
        r = run(standIn("merge --ff-only", DONE), UPDATE);
        assertTrue(r.output().contains("up is now at " + to + " (origin/up); it was at " + old), r.output());
        assertFalse(r.output().contains("half changed"), r.output());
    }

    /** Without an answer about HEAD the branch stays, as it may be the one that is checked out. */
    @Test
    void anUpdateThatCantReadHeadMovesNothingBack() throws Exception {
        String to = sh("rev-parse", "origin/up");
        GitOperations g = standIn(SWITCH, DONE);
        ProcessRunner.Waiting before = outOfTimeAt(reached, a -> a.contains("--no-guess"));
        runner.waiting((p, args, timeout) ->
                !(Files.exists(reached) && args.contains("symbolic-ref")) && before.ended(p, args, timeout));
        ProcessResult r = run(g, UPDATE);
        assertEquals(to, sh("rev-parse", "up"));
        assertTrue(r.output().contains("Where HEAD is couldn't be read"), r.output());
        assertTrue(r.output().contains("up is now at " + to.substring(0, 12)), r.output());
        assertFalse(r.output().contains("so the switch"), r.output());
    }

    /** Moving the branch may run out of time too, before or after it was done; then nothing is switched. */
    @Test
    void anUpdateWhoseBranchDoesntMoveInTimeSwitchesNothing() throws Exception {
        String old = sh("rev-parse", "up");
        for (String instead : List.of("REACHED; exec sleep 60", DONE)) {
            Files.deleteIfExists(reached);
            GitOperations g = standIn("update-ref", "case \"$*\" in *failed*) ;; *) " + instead + ";; esac");
            runner.waiting(outOfTimeAt(reached, a -> a.contains("jharness: switch --update to origin/up")));
            String said =
                    assertThrows(OperationException.class, () -> run(g, UPDATE)).getMessage();
            assertTrue(said.contains("ran out of time while moving up"), said);
            assertTrue(said.contains("up was left at " + old.substring(0, 12)), said);
            assertEquals(old, sh("rev-parse", "up"), instead);
            assertEquals("ref: refs/heads/work\n", Files.readString(ws.resolve(".git/HEAD")));
        }
    }

    /** When the lookup right before the switch runs out of time, the branch that was moved for the switch goes back. */
    @Test
    void anUpdateWhoseLastLookupRunsOutOfTimeMovesTheBranchBack() throws Exception {
        String old = sh("rev-parse", "up");
        runner.waiting((p, args, timeout) -> !(args.contains("^filter\\.") && !upHolds(old))
                && p.waitFor(timeout.toMillis(), TimeUnit.MILLISECONDS));
        String said = assertThrows(
                        OperationException.class,
                        () -> run(git(Executables.resolve("git", ws).orElseThrow()), UPDATE))
                .getMessage();
        assertTrue(said.contains("ran out of time") && said.contains("up was left at"), said);
        assertEquals(old, sh("rev-parse", "up"));
    }

    private boolean upHolds(String commit) {
        try {
            return Files.readString(ws.resolve(".git/refs/heads/up")).startsWith(commit);
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }

    private static final String COMMIT = "{\"op\":\"commit\",\"message\":\"mine\"}";

    @Test
    void aCommitOutOfTimeSaysWhetherItWasMade() throws Exception {
        Files.writeString(ws.resolve("a.txt"), "mine\n");
        Files.writeString(ws.resolve("secret.key"), "k\n");
        sh("add", "a.txt", "secret.key");
        String head = sh("rev-parse", "HEAD");
        ProcessResult r = run(standIn("commit --no-verify", "REACHED; exec sleep 60"), COMMIT);
        assertTrue(r.output().endsWith("No commit was made.\n"), r.output());
        assertEquals(head, sh("rev-parse", "HEAD"));
        Files.delete(reached);
        r = standIn("commit --no-verify", DONE).run(Json.parseObject(COMMIT), p -> p.endsWith(".key"));
        String made = sh("rev-parse", "HEAD");
        assertNotEquals(head, made);
        assertTrue(r.output().endsWith("The commit was made: " + made.substring(0, 12) + ".\n"), r.output());
        // What a commit that was made holds is told whether or not git ended in time.
        assertTrue(r.output().contains("1 file in this commit is hidden from the agent"), r.output());
        assertFalse(r.output().contains("secret"), r.output());
    }

    @Test
    void theFirstCommitIsToldFromNone() throws Exception {
        sh("switch", "-q", "--orphan", "first");
        Files.writeString(ws.resolve("n.txt"), "n\n");
        sh("add", "n.txt");
        ProcessResult r = run(standIn("commit --no-verify", "REACHED; exec sleep 60"), COMMIT);
        assertTrue(r.output().endsWith("No commit was made.\n"), r.output());
        Files.delete(reached);
        r = run(standIn("commit --no-verify", DONE), COMMIT);
        assertTrue(r.output().contains("The commit was made: "), r.output());
    }

    /** The first command's files are done for certain; of the one that was stopped nothing is known. */
    @Test
    void filesDoneForCertainAreCounted() throws Exception {
        for (int i = 0; i < 2003; i++) {
            Files.writeString(ws.resolve("f" + i), "1\n");
        }
        // The files go to git in groups of 2,000; the last group is the one that holds f999.
        String last = "f999";
        ProcessResult r = run(standIn(last, "REACHED; exec sleep 60"), "{\"op\":\"add\",\"paths\":[\".\"]}");
        assertTrue(r.timedOut(), r.output());
        assertTrue(r.output().contains("2000 files were staged for certain, and more may be"), r.output());
        assertEquals(2000 + 3, sh("ls-files").lines().count(), "with those that were there");

        sh("add", ".");
        sh("commit", "-q", "-m", "files");
        for (int i = 0; i < 2003; i++) {
            Files.writeString(ws.resolve("f" + i), "2\n");
        }
        Files.delete(reached);
        r = run(standIn(last, "REACHED; exec sleep 60"), "{\"op\":\"restore\",\"paths\":[\".\"]}");
        assertTrue(r.output().contains("2000 files were restored for certain, and more may be"), r.output());
        for (int i = 0; i < 2003; i++) {
            Files.writeString(ws.resolve("f" + i), "3\n");
        }
        sh("add", ".");
        Files.delete(reached);
        r = run(standIn(last, "REACHED; exec sleep 60"), "{\"op\":\"restore\",\"staged\":true,\"paths\":[\".\"]}");
        assertTrue(r.output().contains("2000 files were unstaged for certain, and more may be"), r.output());
    }

    @Test
    void aReadOutOfTimeSaysSo() throws Exception {
        for (String op : List.of("log", "branch")) {
            Files.deleteIfExists(reached);
            ProcessResult r = run(
                    standIn(op.equals("log") ? "log" : "for-each-ref", "echo some; REACHED; exec sleep 60"),
                    "{\"op\":\"" + op + "\"}");
            assertEquals("some\nTime ran out (60000 ms), so git was stopped.\n", r.output(), op);
        }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // a lock that stays

    private static final String LOCKED =
            "index.lock is there: another git is running, or one that was stopped left it.";

    /** The lock may be that of a git of the user's: it is named and left alone, as is the reason git gives. */
    @Test
    void aLockThatIsThereIsNamedAndKept() throws Exception {
        sh("branch", "-q", "-f", "up", "origin/up");
        Files.writeString(ws.resolve("a.txt"), "mine\n");
        Path lock = Files.createFile(ws.resolve(".git/index.lock"));
        GitOperations g = git(Executables.resolve("git", ws).orElseThrow());
        for (String json : List.of(
                "{\"op\":\"add\",\"paths\":[\"a.txt\"]}",
                "{\"op\":\"restore\",\"paths\":[\"a.txt\"]}",
                COMMIT,
                PLAIN)) {
            ProcessResult r = run(g, json);
            assertNotEquals(0, r.exitCode(), json);
            assertTrue(r.output().contains("\n.git/" + LOCKED), json + ": " + r.output());
            assertTrue(Files.exists(lock), json);
        }
        Files.delete(lock);
        assertFalse(run(g, PLAIN).output().contains(LOCKED), "refused for the changed file, with no lock");
    }

    /** One git leaves when it has to be killed. */
    @Test
    void aLockLeftByAKilledGitIsNamed() throws Exception {
        ProcessResult r =
                run(standIn(SWITCH, "trap '' TERM; : > .git/index.lock; REACHED; while :; do sleep 1; done"), PLAIN);
        assertTrue(r.output().contains("Time ran out") && r.output().contains(LOCKED), r.output());
        assertTrue(locked());
    }

    /** A linked worktree has its index, and so its lock, in the main one's folder. */
    @Test
    void theLockOfALinkedWorktreeIsFound() throws Exception {
        Path main = ws;
        Path linked = ws.resolve("linked");
        sh("worktree", "add", "-q", linked.toString(), "up");
        ws = linked;
        Path lock = Files.createFile(main.resolve(".git/worktrees/linked/index.lock"));
        Files.writeString(linked.resolve("a.txt"), "mine\n");
        GitOperations g = new GitOperations(
                new ProcessRunner(new EventBus("s-time"), () -> Origin.main(1), 30_000, TestSandboxes.in(main)),
                Executables.resolve("git", main).orElseThrow(),
                new Workspace(linked),
                Duration.ofSeconds(60));
        ProcessResult r = run(g, "{\"op\":\"add\",\"paths\":[\"a.txt\"]}");
        assertTrue(r.output().contains(lock + " is there"), r.output());
    }

    // ---------------------------------------------------------------------------------------------------------------
    // failures that aren't refusals

    private static final String HALF = "HEAD is on work, and files may be half changed";

    /** Only git's own refusal says that nothing changed: with HEAD locked it fails when all files are changed. */
    @Test
    void anUpdateThatFailsAfterTheCheckoutDoesntSayNothingWasSwitched() throws Exception {
        String old = sh("rev-parse", "up");
        Path lock = Files.createFile(ws.resolve(".git/HEAD.lock"));
        ProcessResult r = run(git(Executables.resolve("git", ws).orElseThrow()), UPDATE);
        assertEquals(128, r.exitCode(), r.output());
        assertEquals("new\n", Files.readString(ws.resolve("a.txt")), "the files are changed");
        assertFalse(r.output().contains("nothing was switched"), r.output());
        assertTrue(r.output().contains(HALF), r.output());
        assertTrue(r.output().contains("up was left at " + old.substring(0, 12)), r.output());
        Files.delete(lock);
        assertEquals(old, sh("rev-parse", "up"));
    }

    @Test
    void aPlainSwitchThatFailsAfterTheCheckoutSaysSo() throws Exception {
        sh("branch", "-q", "-f", "up", "origin/up");
        Files.createFile(ws.resolve(".git/HEAD.lock"));
        ProcessResult r = run(git(Executables.resolve("git", ws).orElseThrow()), PLAIN);
        assertEquals(128, r.exitCode(), r.output());
        assertEquals("new\n", Files.readString(ws.resolve("a.txt")));
        assertTrue(r.output().contains(HALF), r.output());
    }

    @Test
    void aFastForwardThatFailsAfterTheFilesChangedSaysSo() throws Exception {
        sh("switch", "-q", "up");
        String old = sh("rev-parse", "up").substring(0, 12);
        Files.createFile(ws.resolve(".git/HEAD.lock"));
        ProcessResult r = run(git(Executables.resolve("git", ws).orElseThrow()), UPDATE);
        assertEquals(128, r.exitCode(), r.output());
        assertEquals("new\n", Files.readString(ws.resolve("a.txt")));
        assertTrue(r.output().contains("HEAD is on up, and files may be half changed"), r.output());
        assertTrue(r.output().contains("up was left at " + old), r.output());
    }

    /** A merge ends with 1 for a refusal and for a file it couldn't replace alike. */
    @Test
    void aFastForwardThatFailsHalfwayIsToldFromARefusal() throws Exception {
        sh("switch", "-q", "up");
        ProcessResult r = run(standIn("merge --ff-only", "echo half > a.txt; exit 1"), UPDATE);
        assertTrue(r.output().contains("files may be half changed"), r.output());
        r = run(git(Executables.resolve("git", ws).orElseThrow()), UPDATE);
        assertEquals(1, r.exitCode(), r.output());
        assertTrue(r.output().contains("Aborting"), r.output());
        assertFalse(r.output().contains("half changed"), r.output());
    }

    /** git says these before it touches a file. */
    @Test
    void aSwitchThatNeverBeganRaisesNoDoubt() throws Exception {
        sh("worktree", "add", "-q", tmp.resolve("linked").toString(), "up");
        GitOperations g = git(Executables.resolve("git", ws).orElseThrow());
        for (String b : List.of("nope", "up")) {
            ProcessResult r = run(g, PLAIN.replace("up", b));
            assertEquals(128, r.exitCode(), r.output());
            assertFalse(r.output().contains("half changed") || r.output().contains("HEAD is"), r.output());
        }
    }

    /** git ends with 255 for an ordinary error too; the shell and bubblewrap give 128 and the signal's number. */
    @Test
    void onlyASignalsExitCodeIsOne() {
        for (int code : new int[] {0, 1, 128, 129, 193, 255}) {
            assertFalse(GitClosing.killed(new ProcessResult(code, "", false, "", false, false, 1)), "exit " + code);
        }
        for (int code : new int[] {130, 137, 143, 192}) {
            assertTrue(GitClosing.killed(new ProcessResult(code, "", false, "", false, false, 1)), "exit " + code);
        }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // a switch that can't be started

    /** So many settings make more arguments than a process may get. */
    @Test
    void anUpdateWithTooManyArgumentsMovesTheBranchBack() throws Exception {
        String old = sh("rev-parse", "up");
        StringBuilder many = new StringBuilder(Files.readString(ws.resolve(".git/config")));
        for (int i = 0; i < 520; i++) {
            many.append("[filter \"f").append(i).append("\"]\n\tclean = cat\n");
        }
        Files.writeString(ws.resolve(".git/config"), many);
        String said = assertThrows(
                        RuntimeException.class,
                        () -> run(git(Executables.resolve("git", ws).orElseThrow()), UPDATE))
                .getMessage();
        assertTrue(said.contains("too many arguments"), said);
        assertEquals(old, sh("rev-parse", "up"), said);
        assertTrue(said.contains("up was left at " + old.substring(0, 12)), said);
    }

    @Test
    void anUpdateWhoseGitCantBeStartedMovesTheBranchBack() throws Exception {
        String old = sh("rev-parse", "up");
        java.util.concurrent.atomic.AtomicBoolean failed = new java.util.concurrent.atomic.AtomicBoolean();
        runner.beforeStart(() -> {
            if (!upHolds(old) && failed.compareAndSet(false, true)) {
                throw new java.io.UncheckedIOException("cannot start git", new java.io.IOException("no memory"));
            }
        });
        String said = assertThrows(
                        RuntimeException.class,
                        () -> run(git(Executables.resolve("git", ws).orElseThrow()), UPDATE))
                .getMessage();
        assertTrue(failed.get() && said.contains("cannot start git"), said);
        assertEquals(old, sh("rev-parse", "up"), said);
        assertTrue(said.contains("up was left at " + old.substring(0, 12)), said);
    }

    // ---------------------------------------------------------------------------------------------------------------
    // refusals

    /** Test setup that ends in a conflict, so with an exit code of its own. */
    private void conflicting(String... args) throws Exception {
        List<String> cmd = new ArrayList<>(List.of(exe));
        cmd.addAll(List.of(args));
        Process p = new ProcessBuilder(cmd)
                .directory(ws.toFile())
                .redirectErrorStream(true)
                .start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertNotEquals(0, p.waitFor(), out);
        assertTrue(
                sh("status", "--porcelain").contains("AA a.txt")
                        || sh("status", "--porcelain").contains("UU a.txt"),
                out);
    }

    private void refusedAsItWas(GitOperations g, String json, boolean nothingSwitched, String what) throws Exception {
        String status = sh("status", "--porcelain");
        String head = Files.readString(ws.resolve(".git/HEAD"));
        String branches = sh("for-each-ref", "refs/heads");
        String text = Files.readString(ws.resolve("a.txt"));
        ProcessResult r = run(g, json);
        assertNotEquals(0, r.exitCode(), what);
        assertEquals(status, sh("status", "--porcelain"), what);
        assertEquals(head, Files.readString(ws.resolve(".git/HEAD")), what);
        assertEquals(branches, sh("for-each-ref", "refs/heads"), what);
        assertEquals(text, Files.readString(ws.resolve("a.txt")), what);
        assertFalse(r.output().contains("half changed"), what + ": " + r.output());
        assertEquals(nothingSwitched, r.output().contains("; nothing was switched."), what + ": " + r.output());
    }

    /**
     * In the middle of the user's merge git refuses before it touches a file. To say that files may be half changed would
     * send the agent to repair what the user is at.
     */
    @Test
    void aRefusalInTheMiddleOfAnotherCommandRaisesNoDoubt() throws Exception {
        sh("switch", "-q", "-c", "side");
        commitFile("a.txt", "side\n");
        sh("switch", "-q", "work");
        commitFile("a.txt", "work\n");
        // What the current branch would be moved to.
        String ahead = sh("commit-tree", "origin/up^{tree}", "-p", "HEAD", "-m", "ahead");
        sh("update-ref", "refs/remotes/origin/work", ahead);
        sh("config", "branch.work.remote", "origin");
        sh("config", "branch.work.merge", "refs/heads/work");
        GitOperations g = git(Executables.resolve("git", ws).orElseThrow());
        for (List<String> begun :
                List.of(List.of("merge", "side"), List.of("cherry-pick", "side"), List.of("rebase", "side"))) {
            conflicting(begun.toArray(String[]::new));
            for (boolean resolved : new boolean[] {false, true}) {
                if (resolved) {
                    Files.writeString(ws.resolve("a.txt"), "both\n");
                    sh("add", "a.txt");
                }
                String what = begun + (resolved ? " resolved" : "");
                refusedAsItWas(g, PLAIN, false, what + " plain");
                refusedAsItWas(g, UPDATE, true, what + " update");
                // In a rebase HEAD is on no branch, so this is a switch then.
                refusedAsItWas(g, UPDATE.replace("up\"", "work\""), begun.contains("rebase"), what + " current");
            }
            sh(begun.getFirst(), "--abort");
        }
    }

    /** A conflict without a command in the middle, such as a stash leaves. */
    @Test
    void aRefusalForUnmergedFilesRaisesNoDoubt() throws Exception {
        String old = sh("rev-parse", "HEAD:a.txt");
        sh("update-index", "--force-remove", "a.txt");
        Path entries = tmp.resolve("entries");
        Files.writeString(
                entries, "100644 " + old + " 1\ta.txt\n100644 " + old + " 2\ta.txt\n100644 " + old + " 3\ta.txt\n");
        Process p = new ProcessBuilder(exe, "update-index", "--index-info")
                .directory(ws.toFile())
                .redirectInput(entries.toFile())
                .start();
        assertEquals(0, p.waitFor());
        sh("update-ref", "refs/remotes/origin/work", "origin/up");
        sh("config", "branch.work.remote", "origin");
        sh("config", "branch.work.merge", "refs/heads/work");
        GitOperations g = git(Executables.resolve("git", ws).orElseThrow());
        refusedAsItWas(g, PLAIN, false, "plain");
        refusedAsItWas(g, UPDATE, true, "update");
        refusedAsItWas(g, UPDATE.replace("up\"", "work\""), false, "current");
    }

    /** git takes this lock before it changes a file, so with it there nothing was switched. */
    @Test
    void anUpdateRefusedForALockSaysNothingWasSwitched() throws Exception {
        Files.createFile(ws.resolve(".git/index.lock"));
        GitOperations g = git(Executables.resolve("git", ws).orElseThrow());
        refusedAsItWas(g, UPDATE, true, "update");
        assertTrue(run(g, UPDATE).output().contains(LOCKED));
    }

    /** git prints names as they are, so only its first line can be told to be its own. */
    @Test
    void aFileNameCantPassForARefusal() throws Exception {
        sh("switch", "-q", "up");
        Path dir = Files.createDirectories(ws.resolve("d"));
        Path named = dir.resolve("x\nAborting\nfatal: invalid reference: y");
        Files.writeString(named, "old\n");
        sh("add", "d");
        sh("commit", "-q", "-m", "named");
        String at = sh("rev-parse", "HEAD");
        Files.writeString(named, "new\n");
        Files.writeString(ws.resolve("a.txt"), "new\n");
        sh("commit", "-q", "-am", "next");
        sh("update-ref", "refs/remotes/origin/up", "HEAD");
        sh("reset", "-q", "--hard", at);
        var modes = Files.getPosixFilePermissions(dir);
        Files.setPosixFilePermissions(dir, java.nio.file.attribute.PosixFilePermissions.fromString("r-xr-xr-x"));
        try {
            org.junit.jupiter.api.Assumptions.assumeFalse(Files.isWritable(dir), "root may write everywhere");
            ProcessResult r = run(git(Executables.resolve("git", ws).orElseThrow()), UPDATE);
            assertEquals(1, r.exitCode(), r.output());
            assertTrue(r.output().contains("\nAborting\n"), r.output());
            assertEquals("new\n", Files.readString(ws.resolve("a.txt")), "another file is changed");
            assertTrue(r.output().contains("HEAD is on up, and files may be half changed"), r.output());
        } finally {
            Files.setPosixFilePermissions(dir, modes);
        }
    }

    /** What counts is git's first line, after what a merge says it is about to do. */
    @Test
    void onlyTheFirstLineTellsARefusal() {
        GitClosing c = new GitClosing("pull", Duration.ofSeconds(1), null, p -> false);
        c.movesTo("0".repeat(40));
        String merging = "Updating 1a2b3c4..5d6e7f8\n";
        String local =
                "error: Your local changes to the following files would be overwritten by merge:\n\ta\nAborting\n";
        for (String refusal : List.of(
                local,
                merging + local,
                local + merging,
                "error: The following untracked working tree files would be removed by merge:\n\ta\nAborting\n",
                "error: Updating the following directories would lose untracked files in them:\n\ta\n",
                "error: Merging is not possible because you have unmerged files.\n",
                "hint: Diverging branches can't be fast-forwarded, you need to either:\nhint:\n"
                        + "fatal: Not possible to fast-forward, aborting.\n",
                "fatal: You have not concluded your cherry-pick (CHERRY_PICK_HEAD exists).\n",
                "error: Unable to create '/w/.git/index.lock': File exists.\n")) {
            assertFalse(c.inDoubt(failed(refusal)), refusal);
        }
        for (String other : List.of(
                "",
                merging,
                "error: unable to unlink old 'x\n" + local,
                "warning: in the working copy of 'x\n" + local,
                merging + "error: unable to unlink old 'x\nAborting\n",
                "a.txt: needs merge\n" + local,
                "fatal: update_ref failed for ref 'HEAD': cannot lock ref 'HEAD': Unable to create"
                        + " '/w/.git/HEAD.lock': File exists.\n")) {
            assertTrue(c.inDoubt(failed(other)), other);
        }
    }

    private static ProcessResult failed(String said) {
        return new ProcessResult(128, said, false, said, false, false, 1);
    }

    // ---------------------------------------------------------------------------------------------------------------
    // the time a step that changes files gets

    private static String brief(String json) {
        return within(json, 1);
    }

    private static String within(String json, int ms) {
        return json.replaceFirst("}$", ",\"timeoutMs\":" + ms + "}");
    }

    /** Shorter than the default of 60 s, and enough for the lists of files, which share one time that really passes. */
    private static final int HALF_A_MINUTE = 30_000;

    /** What each command was given, in order; every one may end, however short its time. */
    private List<java.util.Map.Entry<String, Duration>> times() {
        List<java.util.Map.Entry<String, Duration>> given = new java.util.concurrent.CopyOnWriteArrayList<>();
        runner.waiting((p, args, timeout) -> {
            given.add(java.util.Map.entry(" " + String.join(" ", args) + " ", timeout));
            return p.waitFor(60, TimeUnit.SECONDS);
        });
        return given;
    }

    private static List<Duration> of(List<java.util.Map.Entry<String, Duration>> given, String command) {
        List<Duration> found = given.stream()
                .filter(e -> e.getKey().contains(" " + command + " "))
                .map(java.util.Map.Entry::getValue)
                .toList();
        assertFalse(found.isEmpty(), command + " never ran");
        return found;
    }

    private static final String SETTINGS = "^filter\\.";

    /** A checkout that is cut short leaves files half changed, so a short timeoutMs is for what comes before it. */
    @Test
    void aShortTimeIsntForTheStepThatChangesFiles() throws Exception {
        GitOperations g = git(Executables.resolve("git", ws).orElseThrow());
        Duration least = Duration.ofSeconds(60);
        Duration asked = Duration.ofMillis(1);
        var given = times();
        assertEquals(0, run(g, brief(UPDATE)).exitCode());
        assertEquals(List.of(least), of(given, SWITCH));
        assertEquals(
                List.of(asked),
                of(given, SETTINGS)
                        .subList(
                                of(given, SETTINGS).size() - 1,
                                of(given, SETTINGS).size()));

        given.clear();
        assertEquals(0, run(g, brief(PLAIN.replace("up", "work"))).exitCode());
        assertEquals(List.of(least), of(given, SWITCH));

        sh("switch", "-q", "up");
        sh("reset", "-q", "--hard", "HEAD~");
        given.clear();
        assertEquals(0, run(g, brief(UPDATE)).exitCode());
        assertEquals(List.of(least), of(given, "merge --ff-only"));

        Files.writeString(ws.resolve("a.txt"), "mine\n");
        given.clear();
        assertEquals(
                0,
                run(g, within("{\"op\":\"restore\",\"paths\":[\"a.txt\"]}", HALF_A_MINUTE))
                        .exitCode());
        assertEquals(List.of(least), of(given, "restore --"));
    }

    @Test
    void whatChangesNoFileKeepsTheCallsTime() throws Exception {
        GitOperations g = git(Executables.resolve("git", ws).orElseThrow());
        List<Duration> asked = List.of(Duration.ofMillis(HALF_A_MINUTE));
        Files.writeString(ws.resolve("a.txt"), "mine\n");
        var given = times();
        String paths = ",\"paths\":[\"a.txt\"]}";
        assertEquals(0, run(g, within("{\"op\":\"add\"" + paths, HALF_A_MINUTE)).exitCode());
        assertEquals(asked, of(given, "update-index --add"));
        assertEquals(
                0,
                run(g, within("{\"op\":\"restore\",\"staged\":true" + paths, HALF_A_MINUTE))
                        .exitCode());
        assertEquals(asked, of(given, "reset -q"));
        sh("add", "a.txt");
        assertEquals(0, run(g, within(COMMIT, HALF_A_MINUTE)).exitCode());
        assertEquals(asked, of(given, "commit --no-verify"));
    }

    @Test
    void aLongerTimeCountsAndTheMaximumHolds() throws Exception {
        GitOperations g = git(Executables.resolve("git", ws).orElseThrow());
        var given = times();
        assertEquals(0, run(g, PLAIN.replace("}", ",\"timeoutMs\":90000}")).exitCode());
        assertEquals(List.of(Duration.ofSeconds(90)), of(given, SWITCH));
        given.clear();
        GitOperations low = new GitOperations(
                runner,
                Executables.resolve("git", ws).orElseThrow(),
                new Workspace(ws),
                Duration.ofSeconds(60),
                Duration.ofSeconds(30));
        assertEquals(0, run(low, brief(PLAIN.replace("up", "work"))).exitCode());
        assertEquals(List.of(Duration.ofSeconds(30)), of(given, SWITCH));
    }

    /** However many commands the files need, they share one time; the first lookup alone may still end the call. */
    @Test
    void allFilesOfARestoreShareTheTime() throws Exception {
        for (int i = 0; i < 2003; i++) {
            Files.writeString(ws.resolve("f" + i), "1\n");
        }
        sh("add", ".");
        sh("commit", "-q", "-m", "files");
        for (int i = 0; i < 2003; i++) {
            Files.writeString(ws.resolve("f" + i), "2\n");
        }
        var given = times();
        assertEquals(
                0,
                run(
                                git(Executables.resolve("git", ws).orElseThrow()),
                                within("{\"op\":\"restore\",\"paths\":[\".\"]}", HALF_A_MINUTE))
                        .exitCode());
        List<Duration> steps = of(given, "restore --");
        assertEquals(2, steps.size());
        Duration least = Duration.ofSeconds(60);
        assertEquals(least, steps.get(0));
        assertTrue(steps.get(1).compareTo(least) < 0, "what the first has left: " + steps);
        List<Duration> lookups = of(given, SETTINGS);
        assertEquals(Duration.ofMillis(HALF_A_MINUTE), lookups.get(lookups.size() - 2), "nothing is changed yet");
        assertNotEquals(Duration.ofMillis(HALF_A_MINUTE), lookups.getLast(), "files are changed");
    }

    /** It has a limit all the same, and the line names the one that applied. */
    @Test
    void theStepStopsAtTheDefaultTime() throws Exception {
        sh("branch", "-q", "-f", "up", "origin/up");
        GitOperations g = standIn(SWITCH, STUCK);
        ProcessRunner.Waiting atMark = outOfTimeAt(reached, a -> a.contains("--no-guess"));
        runner.waiting((p, args, timeout) -> atMark.ended(p, args, Duration.ofSeconds(60)));
        ProcessResult r = run(g, brief(PLAIN));
        assertTrue(r.timedOut());
        assertTrue(r.output().contains("Time ran out (60000 ms), so git was stopped. HEAD is on work"), r.output());
    }

    /** Before it, a short time ends the call, and nothing is changed. */
    @Test
    void aShortTimeStillEndsWhatComesBefore() throws Exception {
        sh("branch", "-q", "-f", "up", "origin/up");
        String branches = sh("for-each-ref", "refs/heads");
        runner.waiting(
                (p, args, timeout) -> timeout.toMillis() > 1 && p.waitFor(timeout.toMillis(), TimeUnit.MILLISECONDS));
        ranOutOfTime("switch", () -> run(git(Executables.resolve("git", ws).orElseThrow()), brief(PLAIN)));
        assertEquals("old\n", Files.readString(ws.resolve("a.txt")));
        assertEquals(branches, sh("for-each-ref", "refs/heads"));
        assertEquals("", sh("status", "--porcelain"));
    }
}
