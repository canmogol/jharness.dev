package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 167's hook writer: the file's mode from the start, and the folders it refuses. */
class WriteHookTest {

    @TempDir
    Path tmp;

    private static String mode(Path p) throws IOException {
        return PosixFilePermissions.toString(Files.getPosixFilePermissions(p, LinkOption.NOFOLLOW_LINKS));
    }

    @Test
    void aUserHookIsOnlyTheUsers() throws IOException {
        assumeTrue(Files.getFileStore(tmp).supportsFileAttributeView("posix"));
        Path file = tmp.resolve(".jharness").resolve("hooks").resolve("no-push.js");
        Session.writeHook(file, "export default {};\n", true);
        assertEquals("rw-------", mode(file));
        assertEquals("export default {};\n", Files.readString(file));
    }

    @Test
    void aProjectHookIsReadableLikeTheProjectsFiles() throws IOException {
        assumeTrue(Files.getFileStore(tmp).supportsFileAttributeView("posix"));
        Path file = tmp.resolve(".jharness").resolve("hooks").resolve("no-push.js");
        Session.writeHook(file, "x", false);
        assertEquals("rw-r--r--", mode(file));
    }

    @Test
    void anExistingHookIsNeverOverwritten() throws IOException {
        Path file = tmp.resolve(".jharness").resolve("hooks").resolve("h.js");
        Session.writeHook(file, "first", true);
        assertThrows(java.nio.file.FileAlreadyExistsException.class, () -> Session.writeHook(file, "second", true));
        assertEquals("first", Files.readString(file));
    }

    @Test
    void aLinkedHooksFolderIsRefused() throws IOException {
        Path elsewhere = Files.createDirectory(tmp.resolve("elsewhere"));
        Path base = Files.createDirectory(tmp.resolve(".jharness"));
        Files.createSymbolicLink(base.resolve("hooks"), elsewhere);
        IOException e = assertThrows(
                IOException.class, () -> Session.writeHook(base.resolve("hooks").resolve("h.js"), "x", true));
        assertTrue(e.getMessage().contains("is a link"), e.getMessage());
        try (var files = Files.list(elsewhere)) {
            assertFalse(files.findAny().isPresent(), "nothing written through the link");
        }
    }

    @Test
    void aUserHooksFolderOthersCanWriteIsRefused() throws IOException {
        assumeTrue(Files.getFileStore(tmp).supportsFileAttributeView("posix"));
        Path hooks = Files.createDirectories(tmp.resolve(".jharness").resolve("hooks"));
        Files.setPosixFilePermissions(hooks, PosixFilePermissions.fromString("rwxrwxrwx"));
        IOException e = assertThrows(IOException.class, () -> Session.writeHook(hooks.resolve("h.js"), "x", true));
        assertTrue(e.getMessage().contains("others can write"), e.getMessage());
        assertFalse(Files.exists(hooks.resolve("h.js")));
    }

    @Test
    void aPathWithoutAHooksFolderIsRefused() {
        IOException e = assertThrows(IOException.class, () -> Session.writeHook(Path.of("h.js"), "x", true));
        assertTrue(e.getMessage().contains("no hooks folder"), e.getMessage());
    }
}
