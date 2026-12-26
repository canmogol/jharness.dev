package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.security.FilePolicy;
import dev.jharness.security.Workspace;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** A file is read at the path that was checked, whatever stands there by then. */
class CheckedFilesTest {

    @TempDir
    Path tmp;

    Path ws;
    Path mount;
    Path outside;
    FilePolicy files;

    @BeforeEach
    void plant() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        mount = Files.createDirectories(tmp.resolve("lib")).toRealPath();
        outside = Files.createDirectories(tmp.resolve("outside")).toRealPath();
        for (Path dir : List.of(ws, mount)) {
            Files.createDirectories(dir.resolve("in"));
            Files.writeString(dir.resolve("a.txt"), "TOP");
            Files.writeString(dir.resolve("in/a.txt"), "IN");
        }
        Files.writeString(outside.resolve("a.txt"), "OUTSIDE");
        files = new FilePolicy(new Workspace(ws), List.of(mount), List.of(), null);
    }

    private String read(FilePolicy.Target t, int max) throws Exception {
        return new String(CheckedFiles.read(files, t, max).data(), StandardCharsets.UTF_8);
    }

    private void refused(FilePolicy.Target t) {
        var e = assertThrows(IllegalArgumentException.class, () -> CheckedFiles.read(files, t, 100));
        assertTrue(e.getMessage().startsWith(t.display() + " changed after it was checked"), e.getMessage());
    }

    @Test
    void theStartAndTheSize() throws Exception {
        assertEquals("IN", read(files.read("in/a.txt"), 100));
        assertEquals("TO", read(files.read("a.txt"), 2));
        assertEquals(3, CheckedFiles.read(files, files.read("a.txt"), 2).size());
        assertEquals("IN", read(files.read(mount + "/in/a.txt"), 100));
    }

    @Test
    void whatWasSwappedSinceTheCheckIsNotRead() throws Exception {
        for (String root : List.of("", mount + "/")) {
            Path dir = ws.resolve(root);
            FilePolicy.Target top = files.read(root + "a.txt");
            FilePolicy.Target in = files.read(root + "in/a.txt");
            Files.delete(dir.resolve("a.txt"));
            Files.createSymbolicLink(dir.resolve("a.txt"), outside.resolve("a.txt"));
            Files.move(dir.resolve("in"), dir.resolve("was"));
            Files.createSymbolicLink(dir.resolve("in"), outside);
            assertEquals("OUTSIDE", Files.readString(top.path()), "by its path it would be read");
            assertEquals("OUTSIDE", Files.readString(in.path()));
            refused(top);
            refused(in);
        }
    }

    /** A folder that may be entered but not read: nothing changed, and the message says what is wrong. */
    @Test
    void aFolderThatCantBeRead() throws Exception {
        for (String root : List.of("", mount + "/")) {
            Path in = ws.resolve(root).resolve("in");
            Files.setPosixFilePermissions(in, PosixFilePermissions.fromString("--x------"));
            try {
                FilePolicy.Target t = files.read(root + "in/a.txt");
                var e = assertThrows(IllegalArgumentException.class, () -> CheckedFiles.read(files, t, 100));
                assertEquals(t.display() + " wasn't read, as the folder " + in + " can't be read", e.getMessage());
            } finally {
                Files.setPosixFilePermissions(in, PosixFilePermissions.fromString("rwx------"));
            }
        }
    }

    @Test
    void aMountThatIsGone() throws Exception {
        FilePolicy.Target t = files.read(mount + "/a.txt");
        files.removeMount(mount);
        var e = assertThrows(IllegalArgumentException.class, () -> CheckedFiles.read(files, t, 100));
        assertTrue(e.getMessage().contains("is in no mount now"), e.getMessage());
    }
}
