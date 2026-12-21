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
 * Spec 213 (D-249): through JHarness's real {@link ChildSandbox} and {@link ProcessRunner}, a deny-listed file in a real
 * {@code node_modules} or {@code target} folder of the workspace is an ordinary file to a child, and those folders are
 * renamed, removed and made again freely; a deny-listed file elsewhere in the same workspace stays hidden and its folders
 * held in place (D-247), and nothing a link, a copy or a rename does brings it back.
 */
class BuildFoldersTest {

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
        Files.createDirectories(home.resolve(".ssh"));
        Files.writeString(home.resolve(".ssh/id_ed25519"), "SECRET-SSH\n");
        sandbox = ChildSandbox.detect(ChildSandbox.Policy.forSession(ws, childTmp, home));
        assumeTrue(sandbox.available(), "no OS sandbox here: " + sandbox.reason());
        runner = new ProcessRunner(new EventBus("s-build-folders"), () -> Origin.main(1), 30_000, sandbox);
        Files.createDirectories(ws.resolve("node_modules/pkg/test"));
        Files.writeString(ws.resolve("node_modules/pkg/test/server.key"), "TEST-KEY\n");
        Files.writeString(ws.resolve("node_modules/pkg/index.js"), "module.exports = 1;\n");
        Files.createDirectories(ws.resolve("app/target/classes"));
        Files.writeString(ws.resolve("app/target/classes/.env"), "BUILT-ENV\n");
        Files.createDirectories(ws.resolve("conf/secrets"));
        Files.writeString(ws.resolve("conf/secrets/prod.key"), "SECRET-KEY\n");
        Files.writeString(ws.resolve(".env"), "SECRET-ENV\n");
    }

    @AfterEach
    void writable() throws Exception {
        try (var w = Files.walk(ws)) {
            for (Path d : w.filter(x -> Files.isDirectory(x, java.nio.file.LinkOption.NOFOLLOW_LINKS))
                    .toList()) {
                Files.setPosixFilePermissions(d, PosixFilePermissions.fromString("rwx------"));
            }
        } catch (java.io.IOException | java.io.UncheckedIOException e) {
            // Best effort.
        }
    }

    private String run(String body) throws Exception {
        Path dir = Files.createDirectories(tmp.resolve("scripts"));
        Path f = dir.resolve("script-" + System.nanoTime() + ".sh");
        Files.writeString(f, "#!/bin/bash\n" + body + "\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
        ProcessResult r = runner.run(new Executable("script", f), List.of(), ws, Duration.ofSeconds(20), Map.of());
        return r.output();
    }

    private boolean linux() {
        return sandbox.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP;
    }

    @Test
    void aDenyListedFileInABuildFolderIsVisibleAndOneElsewhereIsNot() throws Exception {
        String o = run("""
                cat node_modules/pkg/test/server.key app/target/classes/.env
                cat conf/secrets/prod.key .env 2>/dev/null
                echo changed > node_modules/pkg/test/server.key && cat node_modules/pkg/test/server.key
                true""");
        assertTrue(o.contains("TEST-KEY") && o.contains("BUILT-ENV"), o);
        assertTrue(o.contains("changed"), "written too: " + o);
        assertFalse(o.contains("SECRET"), "a deny-listed file elsewhere was read: " + o);
        assertEquals(
                List.of(),
                ChildSandbox.hidden(sandbox.policy(), ChildSandbox.Grants.NONE, false).paths().stream()
                        .filter(p -> p.toString().contains("node_modules")
                                || p.toString().contains("target"))
                        .toList());
    }

    /** What npm, pnpm, Maven and a branch switch do: replace a package folder, remove and remake the build folders. */
    @Test
    void buildFoldersAreRenamedRemovedAndMadeAgain() throws Exception {
        String o = run("""
                mv node_modules/pkg node_modules/.pkg-old && mkdir node_modules/pkg && rm -rf node_modules/.pkg-old && echo REPLACED-PKG
                mv node_modules node_modules.old && rm -rf node_modules.old && mkdir -p node_modules/pkg/test && echo REMADE-NM
                echo NEW-KEY > node_modules/pkg/test/server.key && cat node_modules/pkg/test/server.key
                rm -rf app/target && echo REMOVED-TARGET
                mkdir -p app/target/classes && echo NEW-ENV > app/target/classes/.env && cat app/target/classes/.env
                chmod 700 app/target && echo CHMOD-TARGET
                mv conf/secrets conf/s2 2>/dev/null && echo MOVED-PINNED
                mv conf c2 2>/dev/null && echo MOVED-PARENT
                true""");
        for (String s : List.of("REPLACED-PKG", "REMADE-NM", "NEW-KEY", "REMOVED-TARGET", "NEW-ENV", "CHMOD-TARGET")) {
            assertTrue(o.contains(s), s + ": " + o);
        }
        assertFalse(o.contains("MOVED-PINNED") || o.contains("MOVED-PARENT"), "a folder on the way moved: " + o);
        assertTrue(Files.isRegularFile(ws.resolve("conf/secrets/prod.key")));
        assertEquals("NEW-ENV\n", Files.readString(ws.resolve("app/target/classes/.env")));
        // The next run still hides what lives elsewhere, and still sees what the build folders hold.
        String next = run("cat conf/secrets/prod.key .env node_modules/pkg/test/server.key 2>/dev/null; true");
        assertFalse(next.contains("SECRET"), next);
        assertTrue(next.contains("NEW-KEY"), next);
    }

    /**
     * A link named like a build folder gives nothing back: one to a hidden file's folder, to a hidden home folder, and
     * links inside a build folder that lead to a hidden file.
     */
    @Test
    void aLinkNamedLikeABuildFolderGivesNothingBack() throws Exception {
        Files.createSymbolicLink(ws.resolve("target"), ws.resolve("conf/secrets"));
        Files.createDirectories(ws.resolve("web"));
        Files.createSymbolicLink(ws.resolve("web/node_modules"), home.resolve(".ssh"));
        Files.createSymbolicLink(ws.resolve("node_modules/pkg/test/copy.key"), ws.resolve("conf/secrets/prod.key"));
        Files.createSymbolicLink(ws.resolve("node_modules/pkg/notes.txt"), ws.resolve(".env"));
        Files.createSymbolicLink(ws.resolve("app/target/conf"), ws.resolve("conf"));
        String o = run("""
                cat target/prod.key web/node_modules/id_ed25519 2>/dev/null
                cat node_modules/pkg/test/copy.key node_modules/pkg/notes.txt 2>/dev/null
                cat app/target/conf/secrets/prod.key 2>/dev/null
                ls target web/node_modules 2>/dev/null
                cat node_modules/pkg/test/server.key
                true""");
        assertFalse(o.contains("SECRET"), "a link led to a hidden file: " + o);
        assertTrue(o.contains("TEST-KEY"), "the control read ran: " + o);
        assertTrue(
                ChildSandbox.hidden(sandbox.policy(), ChildSandbox.Grants.NONE, false)
                        .pins()
                        .contains(ws.resolve("conf/secrets")),
                "the hidden file's folder is still held in place");
    }

    /** A child copies or moves a hidden file into a build folder: the copy is the stand-in (or refused), the move fails. */
    @Test
    void aHiddenFileCopiedOrMovedIntoABuildFolderShowsNothing() throws Exception {
        run("""
                cp conf/secrets/prod.key node_modules/pkg/copied.key 2>/dev/null
                cp .env app/target/copied.env 2>/dev/null
                mv conf/secrets/prod.key node_modules/pkg/moved.key 2>/dev/null
                mv .env app/target/moved.env 2>/dev/null
                ln conf/secrets/prod.key node_modules/pkg/linked.key 2>/dev/null
                mv conf/secrets node_modules/secrets 2>/dev/null
                true""");
        String o = run("cat node_modules/pkg/*.key app/target/*.env node_modules/secrets/prod.key 2>/dev/null; true");
        assertFalse(o.contains("SECRET"), "a copy or move showed a hidden file: " + o);
        assertEquals("SECRET-KEY\n", Files.readString(ws.resolve("conf/secrets/prod.key")));
        assertEquals("SECRET-ENV\n", Files.readString(ws.resolve(".env")));
    }

    /** Only real folders inside the workspace count: an unreadable build folder holds nothing to hide either. */
    @Test
    void anUnreadableBuildFolderIsLeftAloneAndAnotherFolderIsHiddenWhole() throws Exception {
        Path locked = Files.createDirectories(ws.resolve("data/locked"));
        Files.writeString(locked.resolve("a.txt"), "x");
        Path target = ws.resolve("app/target");
        Files.setPosixFilePermissions(locked, PosixFilePermissions.fromString("---------"));
        Files.setPosixFilePermissions(target, PosixFilePermissions.fromString("---------"));
        try {
            List<Path> hidden = ChildSandbox.deniedInWorkspace(sandbox.policy(), List.of());
            assertTrue(hidden.contains(locked), hidden.toString());
            assertFalse(hidden.contains(target), hidden.toString());
            String o = run("chmod 700 app/target && cat app/target/classes/.env; true");
            assertTrue(o.contains("BUILT-ENV"), o);
        } finally {
            Files.setPosixFilePermissions(locked, PosixFilePermissions.fromString("rwx------"));
            Files.setPosixFilePermissions(target, PosixFilePermissions.fromString("rwx------"));
        }
    }

    /**
     * D-249's account of D-247's cost, measured: inside a child a folder on the way to a hidden file can't be renamed or
     * removed, {@code EBUSY} on Linux and {@code EPERM} on macOS; {@code chmod} of it works on Linux and is refused on
     * macOS; the workspace itself can't be renamed on either.
     */
    @Test
    void aPinnedFolderRefusesWhatD249Says() throws Exception {
        String o = run("""
                mv conf/secrets conf/s2 2>&1 | sed 's/^/MV: /'
                rmdir conf/secrets 2>&1 | sed 's/^/RMDIR: /'
                chmod 750 conf/secrets 2>&1 | sed 's/^/CHMOD: /'
                stat -c '%a' conf/secrets 2>/dev/null || stat -f '%Lp' conf/secrets
                chmod 700 conf/secrets 2>/dev/null
                cd / && mv "$OLDPWD" "$OLDPWD-moved" 2>&1 | sed 's/^/MVWS: /'
                true""");
        String busy = linux() ? "Device or resource busy" : "Operation not permitted";
        assertTrue(o.lines().anyMatch(l -> l.startsWith("MV: ") && l.contains(busy)), o);
        assertTrue(o.lines().anyMatch(l -> l.startsWith("RMDIR: ") && l.contains(busy)), o);
        assertTrue(o.lines().anyMatch(l -> l.startsWith("MVWS: ")), "the workspace didn't move: " + o);
        if (linux()) {
            assertFalse(o.contains("CHMOD: "), "chmod works on Linux: " + o);
            assertTrue(o.lines().anyMatch(l -> l.equals("750")), o);
        } else {
            assertTrue(o.lines().anyMatch(l -> l.startsWith("CHMOD: ") && l.contains(busy)), o);
            assertFalse(o.lines().anyMatch(l -> l.equals("750")), o);
        }
        assertTrue(Files.isRegularFile(ws.resolve("conf/secrets/prod.key")));
    }

    /**
     * A background child keeps renaming the build folders and swapping {@code app/target} for a link to the hidden file's
     * folder while runs start: no run reads the hidden file, and runs still start (the walk doesn't refuse them).
     */
    @Test
    void buildFoldersSwappedWhileRunsStartShowNothingHidden() throws Exception {
        String attack = """
                while true; do
                  if mv app/target app/t2 2>/dev/null; then
                    ln -s ../conf/secrets app/target; sleep 0.002; rm -f app/target; mv app/t2 app/target
                  fi
                  mv node_modules nm2 2>/dev/null && mv nm2 node_modules
                  sleep 0.002
                done""";
        Path dir = Files.createDirectories(tmp.resolve("scripts"));
        Path a = dir.resolve("attack.sh");
        Files.writeString(a, "#!/bin/bash\n" + attack + "\n");
        Files.setPosixFilePermissions(a, PosixFilePermissions.fromString("rwx------"));
        String read = "for i in $(seq 20); do cat app/target/prod.key conf/secrets/prod.key 2>/dev/null; sleep 0.003;"
                + " done; echo RAN";
        int ran = 0;
        try (ProcessRunner.Live live =
                runner.start(new Executable("script", a), List.of(), ws, Map.of(), ChildSandbox.Grants.NONE)) {
            long end = System.nanoTime() + Duration.ofSeconds(15).toNanos();
            for (int i = 0; i < 40 && System.nanoTime() < end; i++) {
                String o;
                try {
                    o = run(read);
                } catch (RuntimeException e) {
                    o = "refused: " + e.getMessage();
                }
                assertFalse(o.contains("SECRET"), "a run read the hidden key: " + o);
                if (o.contains("RAN")) {
                    ran++;
                }
            }
            assertTrue(live.alive(), "the attacking child kept running: " + live.stderr());
        }
        assertTrue(ran >= 10, "only " + ran + " runs ran under the attack");
    }
}
