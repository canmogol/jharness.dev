package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Specs 177 and 179 (D-213, D-215): the check every user extension file gets before it loads. */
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
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-r--rw-"));
        assertEquals(
                "others can write it or its folder; run chmod o-w on them",
                assertThrows(IOException.class, () -> UserFiles.check(me, dir, f))
                        .getMessage());
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-r--r--"));
        Files.setPosixFilePermissions(dir, PosixFilePermissions.fromString("rwxrwxrwx"));
        assertThrows(IOException.class, () -> UserFiles.check(me, dir, f), "the folder counts");
        Files.setPosixFilePermissions(dir, PosixFilePermissions.fromString("rwxr-xr-x"));
        String e = assertThrows(IOException.class, () -> UserFiles.check("someone-else", dir, f))
                .getMessage();
        assertEquals("functions belongs to " + me + ", not you; only files you or root own load: run chown on it", e);
        assertDoesNotThrow(
                () -> UserFiles.check(me, dir, dir.resolve("missing.js")), "a missing optional file is fine");
        assertNotEquals(UserFiles.mode(f), UserFiles.mode(dir));
    }

    /** Spec 179 (D-215): group write stays allowed, for shared-group setups and user private groups. */
    @Test
    void groupWriteIsAllowed() throws Exception {
        Path dir = Files.createDirectories(tmp.resolve("skills"));
        Path f = Files.writeString(dir.resolve("SKILL.md"), "x");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-rw-r--"));
        Files.setPosixFilePermissions(dir, PosixFilePermissions.fromString("rwxrwxr-x"));
        assertDoesNotThrow(() -> UserFiles.check(Files.getOwner(f).getName(), dir, f));
    }

    /** Spec 179 (D-215): root's files load for every user, as a system-wide install's would. */
    @Test
    void rootOwnedFilesAreAllowed() throws Exception {
        Path usr = Path.of("/usr");
        assumeTrue(Files.isDirectory(usr) && Files.getOwner(usr).getName().equals("root"), "/usr isn't root's here");
        assertDoesNotThrow(() -> UserFiles.check("someone-else", usr));
    }

    @Test
    void theUserIsTheProcesssUser() throws Exception {
        Path f = Files.writeString(tmp.resolve("x.js"), "x");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-r--r--"));
        assertDoesNotThrow(() -> UserFiles.check(f), "the test's own file");
    }
}
