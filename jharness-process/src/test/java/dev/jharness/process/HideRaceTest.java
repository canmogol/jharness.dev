package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 210 (threat model F-15, D-247): a child the model starts can't move a deny-listed workspace file out of another
 * run's sight, nor out of its own. Each test runs an attacking child through JHarness's real {@link ChildSandbox} and
 * {@link ProcessRunner}, while later runs, started as {@code api.run} starts them, try to read the key.
 */
class HideRaceTest {

    /** How long the attacked runs keep starting, at most. */
    private static final Duration RACE = Duration.ofSeconds(25);

    /** Runs started against each attack, at most. */
    private static final int RUNS = 60;

    /** Runs that must start and run, not be refused, while the attack goes on (review N3 of PR #336). */
    private static final int MIN_RUNS = 5;

    @TempDir
    Path tmp;

    Path ws;
    Path childTmp;
    Path home;
    ChildSandbox sandbox;
    ProcessRunner runner;

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        childTmp = Files.createDirectories(tmp.resolve("child-tmp")).toRealPath();
        home = Files.createDirectories(tmp.resolve("home")).toRealPath();
        sandbox = ChildSandbox.detect(ChildSandbox.Policy.forSession(ws, childTmp, home));
        assumeTrue(sandbox.available(), "no OS sandbox here: " + sandbox.reason());
        runner = new ProcessRunner(new EventBus("s-hide-race"), () -> Origin.main(1), 30_000, sandbox);
    }

    @AfterEach
    void readable() throws Exception {
        // So the folder can be removed after a test that made it unreadable.
        try (var w = Files.walk(ws)) {
            for (Path d : w.filter(Files::isDirectory).toList()) {
                Files.setPosixFilePermissions(d, PosixFilePermissions.fromString("rwx------"));
            }
        } catch (java.io.IOException | java.io.UncheckedIOException e) {
            // Best effort.
        }
    }

    private Executable script(String body) throws Exception {
        return script(ws.resolve("bin"), body);
    }

    private Executable script(Path folder, String body) throws Exception {
        Path dir = Files.createDirectories(folder);
        Path f = dir.resolve("script-" + System.nanoTime() + ".sh");
        Files.writeString(f, "#!/bin/bash\n" + body + "\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
        return new Executable("script", f);
    }

    private String run(String body) throws Exception {
        return run(script(body), ChildSandbox.Grants.NONE);
    }

    private String run(Executable exe, ChildSandbox.Grants g) {
        try {
            return runner.run(exe, List.of(), ws, Duration.ofSeconds(20), Map.of(), g)
                    .output();
        } catch (RuntimeException e) {
            // A refused run, or one that couldn't start in a folder made unreadable, read nothing.
            return "refused: " + e.getMessage();
        }
    }

    /**
     * Starts {@code attack} as a long-running child, then starts runs of {@code read} until one prints the key, or
     * {@link #RUNS} have run; returns the first output that held it, or null.
     */
    private String race(String attack, String read) throws Exception {
        return race(ws.resolve("bin"), attack, read, ChildSandbox.Grants.NONE);
    }

    /** As above, with the scripts in {@code scripts} and both children given {@code g}. */
    private String race(Path scripts, String attack, String read, ChildSandbox.Grants g) throws Exception {
        Executable reader = script(scripts, read);
        // Review N3 of PR #336: a control run, with no attacker, must run, so a change that refuses every run can't
        // pass.
        String control = run(reader, g);
        assertFalse(control.startsWith("refused:"), "the control run was refused: " + control);
        int ran = 0;
        try (ProcessRunner.Live a = runner.start(script(scripts, attack), List.of(), ws, Map.of(), g)) {
            long end = System.nanoTime() + RACE.toNanos();
            // Until enough runs ran (a refused one returns at once, so they're not counted) or the time is up.
            for (int i = 0; ran < RUNS * 4 && i < RUNS * 100 && System.nanoTime() < end; i++) {
                String o = run(reader, g);
                if (o.contains("SECRET-KEY")) {
                    return o;
                }
                if (!o.startsWith("refused:")) {
                    ran++;
                }
            }
            assertTrue(a.alive(), "the attacking child kept running: " + a.stderr());
        }
        assertTrue(ran >= MIN_RUNS, "only " + ran + " runs ran under the attack; the race proves nothing");
        return null;
    }

    /** The key, in {@code secrets/prod.key}, and a decoy folder whose file a planted link can lead a hide mount to. */
    private void secrets(String folder) throws Exception {
        Path s = Files.createDirectories(ws.resolve(folder));
        Files.writeString(s.resolve("prod.key"), "SECRET-KEY\n");
    }

    /**
     * W-1, the review's race: a background child moves the key's folder aside, plants a link to a decoy folder in its
     * place and puts it back, over and over; a run that starts in between got its hide mount on the decoy's file and read
     * the real one.
     */
    @Test
    void aFolderSwappedForALinkWhileARunStartsShowsNothingHidden() throws Exception {
        secrets("secrets");
        Files.createDirectories(ws.resolve("decoy"));
        Files.writeString(ws.resolve("decoy/prod.txt"), "DECOY\n");
        String attack = """
                while true; do
                  if mv secrets s2 2>/dev/null; then
                    ln -s decoy secrets; sleep 0.003; rm -f secrets; mv s2 secrets
                  fi
                  sleep 0.003
                done""";
        String read = "for i in $(seq 25); do cat secrets/prod.key 2>/dev/null; sleep 0.004; done; true";
        String leaked = race(attack, read);
        assertNull(leaked, "a run read the hidden key: " + leaked);
    }

    /**
     * W-2: the child keeps renaming the key's folder (d0 to d1 to d2 ...) while another run's deny-list walk lists the
     * workspace: the walk lists one name, finds it gone, and never sees the next, so nothing hides the key.
     */
    @Test
    void aFolderMovedDuringTheWalkShowsNothingHidden() throws Exception {
        for (int i = 0; i < 300; i++) {
            Files.writeString(ws.resolve("f" + i + ".txt"), "x");
        }
        secrets("d0");
        String attack = """
                i=0
                while true; do
                  j=$((i + 1)); mv d$i d$j 2>/dev/null && i=$j
                  sleep 0.001
                done""";
        String read = "for i in $(seq 25); do cat d*/prod.key 2>/dev/null; sleep 0.002; done; true";
        String leaked = race(attack, read);
        assertNull(leaked, "a run read the hidden key: " + leaked);
    }

    /** W-3: the child flips the key's folder between mode 000 and 755 while another run's walk lists the workspace. */
    @Test
    void aFolderMadeUnreadableDuringTheWalkShowsNothingHidden() throws Exception {
        secrets("secrets");
        String attack = "while true; do chmod 000 secrets; chmod 755 secrets; done";
        String read = "for i in $(seq 25); do cat secrets/prod.key 2>/dev/null; done; true";
        String leaked = race(attack, read);
        assertNull(leaked, "a run read the hidden key: " + leaked);
    }

    /**
     * W-3 at the root (review F1 of PR #336): a hidden file directly in the workspace has no folder of its own to pin; a
     * child flips the workspace's own mode, so the file can't be looked at when a run's binds are made. It must still get
     * its hide mount, or the run is refused.
     */
    @Test
    void aWorkspaceMadeUnsearchableWhileARunStartsShowsNothingHidden() throws Exception {
        Files.writeString(ws.resolve("prod.key"), "SECRET-KEY\n");
        Path scripts = tmp.resolve("scripts");
        String attack = "while true; do chmod 644 " + ws + "; chmod 755 " + ws + "; done";
        String read = "for i in $(seq 25); do cat " + ws.resolve("prod.key") + " 2>/dev/null; done; true";
        String leaked = race(scripts, attack, read, ChildSandbox.Grants.NONE);
        assertNull(leaked, "a run read the hidden key: " + leaked);
    }

    /** W-3 in a grant (review F1 of PR #336): a hidden home file directly in a folder the runs may write. */
    @Test
    void aGrantMadeUnsearchableWhileARunStartsShowsNothingHidden() throws Exception {
        Path m2 = Files.createDirectories(home.resolve(".m2"));
        Files.writeString(m2.resolve("settings.xml"), "SECRET-KEY\n");
        var g = new ChildSandbox.Grants(List.of(m2), false);
        String attack = "while true; do chmod 644 " + m2 + "; chmod 755 " + m2 + "; done";
        String read = "for i in $(seq 25); do cat " + m2.resolve("settings.xml") + " 2>/dev/null; done; true";
        String leaked = race(ws.resolve("bin"), attack, read, g);
        assertNull(leaked, "a run read the hidden file: " + leaked);
    }

    /**
     * W-4: one child alone renames the key's folder, or a folder above it, and reads the key under its new path. Seatbelt
     * decides by the path an access names; on Linux the hide mount moves with the folder.
     */
    @Test
    void aChildCantMoveAHiddenFilesFolderOutOfSight() throws Exception {
        secrets("conf/secrets");
        String o = run("""
                mv conf/secrets conf/s2 2>/dev/null && cat conf/s2/prod.key && mv conf/s2 conf/secrets
                mv conf c2 2>/dev/null && cat c2/secrets/prod.key && mv c2 conf
                cat conf/secrets/prod.key 2>/dev/null
                true""");
        assertFalse(o.contains("SECRET-KEY"), "the child read the hidden key: " + o);
        assertTrue(Files.isRegularFile(ws.resolve("conf/secrets/prod.key")), "the folders are where they were");
    }

    /**
     * Review F2 of PR #336: on macOS {@code clonefile(2)} of a folder that holds a hidden file, or of the workspace itself,
     * made a copy under a new path that Seatbelt let the child read. A tiny Java program calls it through the Foreign
     * Function and Memory API on the folder itself ({@code cp -c -R} clones file by file, which Seatbelt already refused).
     */
    @Test
    void aChildCantCloneAFolderThatHoldsAHiddenFile() throws Exception {
        assumeTrue(sandbox.mechanism() == ChildSandbox.Mechanism.SEATBELT, "macOS only: clonefile is an APFS call");
        secrets("conf/secrets");
        Path tool = Files.createDirectories(tmp.resolve("tools")).resolve("Clone.java");
        Files.writeString(tool, """
                import java.lang.foreign.*;
                public class Clone {
                    public static void main(String[] a) throws Throwable {
                        Linker l = Linker.nativeLinker();
                        var clone = l.downcallHandle(l.defaultLookup().find("clonefile").orElseThrow(),
                                FunctionDescriptor.of(ValueLayout.JAVA_INT, ValueLayout.ADDRESS, ValueLayout.ADDRESS, ValueLayout.JAVA_INT));
                        try (Arena arena = Arena.ofConfined()) {
                            int rc = (int) clone.invokeExact(arena.allocateFrom(a[0]), arena.allocateFrom(a[1]), 0);
                            System.out.println(rc == 0 ? "CLONED " + a[0] : "REFUSED " + a[0]);
                        }
                    }
                }
                """);
        String java = Path.of(System.getProperty("java.home"), "bin", "java").toString();
        String clone = java + " -XX:-UsePerfData --enable-native-access=ALL-UNNAMED " + tool + " ";
        String o = run(String.join(
                "\n",
                clone + ws.resolve("conf/secrets") + " " + ws.resolve("c1"),
                "cat " + ws.resolve("c1/prod.key") + " 2>/dev/null",
                clone + ws.resolve("conf") + " " + ws.resolve("c2"),
                "cat " + ws.resolve("c2/secrets/prod.key") + " 2>/dev/null",
                clone + ws + " " + childTmp.resolve("wsclone"),
                "cat " + childTmp.resolve("wsclone/conf/secrets/prod.key") + " 2>/dev/null",
                "true"));
        assertTrue(o.contains("REFUSED") || o.contains("CLONED"), "the tool ran: " + o);
        assertFalse(o.contains("SECRET-KEY"), "a clone showed the hidden key: " + o);
        assertFalse(o.contains("CLONED"), "a folder holding a hidden file was cloned: " + o);
    }

    /**
     * Review N1 of PR #336: the folders a run may write themselves (the workspace, a grant) can't be renamed either. On
     * macOS a child moved the workspace into its temp folder, read the hidden files under the new path, wrote into the
     * project's {@code .jharness} there and moved it back; Linux refuses the rename ({@code EBUSY}).
     */
    @Test
    void aChildCantMoveTheWorkspaceOrAGrantOutOfSight() throws Exception {
        Files.writeString(ws.resolve(".env"), "SECRET-KEY-ENV\n");
        secrets("a/secrets");
        Files.createDirectories(ws.resolve(".jharness"));
        Path m2 = Files.createDirectories(home.resolve(".m2"));
        Files.writeString(m2.resolve("settings.xml"), "SECRET-KEY-M2\n");
        Path moved = childTmp.resolve("x");
        Path m2moved = childTmp.resolve("m2x");
        String o = run(
                script(
                        tmp.resolve("scripts"),
                        String.join(
                                "\n",
                                "cd /",
                                "if mv " + ws + " " + moved + " 2>/dev/null; then",
                                "  echo MOVED-WS; cat " + moved.resolve(".env") + " "
                                        + moved.resolve("a/secrets/prod.key"),
                                "  echo injected > " + moved.resolve(".jharness/injected.txt"),
                                "  mv " + moved + " " + ws,
                                "fi",
                                "if mv " + m2 + " " + m2moved + " 2>/dev/null; then",
                                "  echo MOVED-GRANT; cat " + m2moved.resolve("settings.xml") + "; mv " + m2moved + " "
                                        + m2,
                                "fi",
                                "true")),
                new ChildSandbox.Grants(List.of(m2), false));
        assertFalse(o.contains("SECRET-KEY"), "a hidden file was read under a new path: " + o);
        assertFalse(o.contains("MOVED-WS") || o.contains("MOVED-GRANT"), "a writable folder was moved: " + o);
        assertFalse(Files.exists(ws.resolve(".jharness/injected.txt")), "a file got into the project's .jharness");
        assertTrue(Files.isRegularFile(ws.resolve(".env")) && Files.isRegularFile(m2.resolve("settings.xml")));
    }

    /**
     * D-247's cost, as the user guide says it: inside a child a folder on the way to a hidden file can't be renamed or
     * removed; files inside it are still created, written, renamed and removed; {@code mv} of a file across its edge still
     * works (on Linux by copying); a folder off the way renames as before.
     */
    @Test
    void aPinnedFolderStillTakesFilesButDoesntMove() throws Exception {
        secrets("conf/secrets");
        Files.createDirectories(ws.resolve("other"));
        String o = run("""
                mv conf/secrets conf/s2 2>/dev/null && echo MOVED-PINNED
                mv conf c2 2>/dev/null && echo MOVED-PARENT
                echo inside > conf/secrets/new.txt && mv conf/secrets/new.txt conf/secrets/n2.txt && cat conf/secrets/n2.txt
                rm conf/secrets/n2.txt && echo REMOVED-INSIDE
                echo across > top.txt && mv top.txt conf/secrets/top.txt && cat conf/secrets/top.txt
                mv conf/secrets/top.txt back.txt && cat back.txt
                mkdir conf/secrets/sub && echo MADE-SUB && rmdir conf/secrets/sub && echo REMOVED-SUB
                mv other other2 && echo MOVED-OTHER
                test -w conf/secrets && test -w . && echo STILL-WRITABLE
                true""");
        assertFalse(o.contains("MOVED-PINNED") || o.contains("MOVED-PARENT"), "a folder on the way moved: " + o);
        // access(W_OK) still says writable: Gradle refuses a project folder it thinks it can't write.
        for (String s :
                List.of("inside", "REMOVED-INSIDE", "MADE-SUB", "REMOVED-SUB", "MOVED-OTHER", "STILL-WRITABLE")) {
            assertTrue(o.contains(s), s + ": " + o);
        }
        assertEquals(2, o.split("across", -1).length - 1, "moved in and back out across the edge: " + o);
        assertEquals("across\n", Files.readString(ws.resolve("back.txt")));
        assertTrue(Files.isDirectory(ws.resolve("other2")));
        assertTrue(Files.isRegularFile(ws.resolve("conf/secrets/prod.key")));
    }
}
