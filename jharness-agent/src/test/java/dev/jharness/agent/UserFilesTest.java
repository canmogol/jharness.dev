package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 177 AC-05: the check user agents, skills and functions get before they load. */
class UserFilesTest {

    @TempDir
    Path tmp;

    @Test
    void othersWritableOrForeignFilesAreRefused() throws Exception {
        Path dir = Files.createDirectories(tmp.resolve("functions"));
        Path f = Files.writeString(dir.resolve("a.js"), "// A\nfunction a() {}\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-r--r--"));
        Files.setPosixFilePermissions(dir, PosixFilePermissions.fromString("rwxr-xr-x"));
        String me = Files.getOwner(f).getName();
        assertDoesNotThrow(() -> UserFiles.check(me, dir, f));
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-rw-r--"));
        assertDoesNotThrow(() -> UserFiles.check(me, dir, f), "group write is allowed, as for hooks and tools");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-r--rw-"));
        assertEquals("others can write it or its folder; run chmod o-w on them",
                assertThrows(IOException.class, () -> UserFiles.check(me, dir, f)).getMessage());
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-r--r--"));
        Files.setPosixFilePermissions(dir, PosixFilePermissions.fromString("rwxrwxrwx"));
        assertThrows(IOException.class, () -> UserFiles.check(me, dir, f), "the folder counts");
        Files.setPosixFilePermissions(dir, PosixFilePermissions.fromString("rwxr-xr-x"));
        String e = assertThrows(IOException.class, () -> UserFiles.check("someone-else", dir, f)).getMessage();
        assertTrue(e.contains("belongs to " + me + ", not you") && e.contains("chown"), e);
        assertDoesNotThrow(() -> UserFiles.check(me, dir, dir.resolve("missing.js")), "a missing optional file is fine");
        assertNotEquals(UserFiles.mode(f), UserFiles.mode(dir));
    }
}
