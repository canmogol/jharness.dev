package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 228: the temp folder of a session that was killed goes at a later start; a running session's never does. */
class SessionTempTest {

    @TempDir
    Path t;

    Path parent;

    @BeforeEach
    void setUp() throws Exception {
        parent = Files.createDirectories(t.resolve("tmp")).toRealPath();
    }

    /** Another JHarness: makes its folder, says where, and waits to be killed. */
    static final class Other {
        public static void main(String[] args) throws Exception {
            SessionTemp s = SessionTemp.create(Path.of(args[0]));
            Files.createDirectories(s.dir().resolve("tmp/build"));
            Files.writeString(s.dir().resolve("tmp/build/x"), "x");
            System.out.println(s.dir());
            System.in.readAllBytes();
        }
    }

    @Test
    void aKilledSessionsFolderIsRemovedAndARunningOnesIsNot() throws Exception {
        Process p = new ProcessBuilder(
                        System.getProperty("java.home") + "/bin/java",
                        "-cp",
                        System.getProperty("java.class.path"),
                        Other.class.getName(),
                        parent.toString())
                .redirectErrorStream(true)
                .start();
        Path dir;
        try {
            dir = Path.of(
                    new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8)).readLine());
            assertTrue(Files.isDirectory(dir), dir.toString());
            assertEquals(0, SessionTemp.sweep(parent));
            assertTrue(Files.exists(dir.resolve("tmp/build/x")), "it is running");
        } finally {
            p.destroyForcibly().waitFor();
        }
        assertTrue(Files.isDirectory(dir), "killed: nothing cleaned up");
        assertEquals(1, SessionTemp.sweep(parent));
        try (var left = Files.list(parent)) {
            assertEquals(0, left.count());
        }
    }

    @Test
    void sessionsOfThisProcessKeepTheirs() throws Exception {
        try (SessionTemp a = SessionTemp.create(parent)) {
            assertEquals(0, SessionTemp.sweep(parent));
            assertEquals(0, SessionTemp.sweep(parent), "the first sweep didn't let go of the lock");
            assertTrue(Files.isDirectory(a.dir()));
            assertEquals(
                    "rwx------",
                    java.nio.file.attribute.PosixFilePermissions.toString(Files.getPosixFilePermissions(a.dir())));
        }
        try (var left = Files.list(parent)) {
            assertEquals(0, left.count(), "close removes it");
        }
    }

    /** Without the lock file nothing says whether a session still runs (an earlier version's), so the folder stays. */
    @Test
    void whatIsntSurelyALeftoverStays() throws Exception {
        Path old = Files.createDirectories(parent.resolve("jharness-123/tmp"));
        Path keep = Files.createDirectories(t.resolve("keep"));
        Files.writeString(keep.resolve(SessionTemp.LOCK), "");
        Files.writeString(keep.resolve("mine"), "x");
        Files.createSymbolicLink(parent.resolve("jharness-link"), keep);
        Path linkedLock = Files.createDirectories(parent.resolve("jharness-456"));
        Files.createSymbolicLink(linkedLock.resolve(SessionTemp.LOCK), keep.resolve(SessionTemp.LOCK));
        Path other = Files.createDirectories(parent.resolve("other-789"));
        Files.writeString(other.resolve(SessionTemp.LOCK), "");
        assertEquals(0, SessionTemp.sweep(parent));
        assertTrue(Files.isDirectory(old) && Files.isDirectory(linkedLock) && Files.isDirectory(other));
        assertTrue(Files.exists(keep.resolve("mine")));
    }

    @Test
    void anotherUsersFolderStays() throws Exception {
        Path dir = leftover();
        var root = dir.getFileSystem().getUserPrincipalLookupService().lookupPrincipalByName("root");
        assertFalse(SessionTemp.remove(dir, root), "it isn't root's");
        assertTrue(Files.isDirectory(dir));
    }

    @Test
    void aLinkInALeftoverIsntFollowed() throws Exception {
        Path keep = Files.createDirectories(t.resolve("keep"));
        Files.writeString(keep.resolve("mine"), "x");
        Path dir = leftover();
        Files.createSymbolicLink(dir.resolve("tmp/out"), keep);
        assertEquals(1, SessionTemp.sweep(parent));
        assertFalse(Files.exists(dir));
        assertTrue(Files.exists(keep.resolve("mine")));
    }

    private Path leftover() throws Exception {
        Path dir = Files.createDirectories(parent.resolve("jharness-left"));
        Files.createDirectories(dir.resolve("tmp"));
        Files.writeString(dir.resolve(SessionTemp.LOCK), "");
        return dir;
    }
}
