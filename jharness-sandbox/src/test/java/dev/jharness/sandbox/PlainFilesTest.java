package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import dev.jharness.security.Workspace;

/** Spec 180 review F1: api.code's writer follows no link in any part of a path, and writes or deletes only plain files. */
class PlainFilesTest {

    @TempDir
    Path tmp;
    Path root;
    Path outside;

    @BeforeEach
    void setUp() throws Exception {
        root = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        outside = Files.createDirectories(tmp.resolve("outside")).toRealPath();
    }

    private static byte[] b(String s) {
        return s.getBytes(StandardCharsets.UTF_8);
    }

    @Test
    void writesNewAndExistingFilesAndMakesFolders() throws Exception {
        Path f = root.resolve("a/b/c.txt");
        PlainFiles.write(root, f, b("one\n"), true);
        assertEquals("one\n", Files.readString(f));
        PlainFiles.write(root, f, b("two\n"), false);
        assertEquals("two\n", Files.readString(f), "an existing file is truncated, not appended to");
        PlainFiles.write(root, root.resolve("top.txt"), b("t\n"), true);
        assertEquals("t\n", Files.readString(root.resolve("top.txt")));
        assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.write(root, f, b("x"), true), "a create never overwrites");
        assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.write(root, root.resolve("a/gone.txt"), b("x"), false), "an edit needs the file");
        PlainFiles.delete(root, f);
        assertFalse(PlainFiles.exists(f));
        assertTrue(Files.isDirectory(root.resolve("a/b")), "folders stay");
    }

    @Test
    void aLinkAnywhereInThePathIsRefused() throws Exception {
        Files.createSymbolicLink(root.resolve("dir"), outside);
        assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.write(root, root.resolve("dir/x.txt"), b("x"), true));
        assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.write(root, root.resolve("dir/deeper/x.txt"), b("x"), true));
        Files.writeString(outside.resolve("t.txt"), "keep\n");
        assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.delete(root, root.resolve("dir/t.txt")));
        Files.createSymbolicLink(root.resolve("file.txt"), outside.resolve("t.txt"));
        assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.write(root, root.resolve("file.txt"), b("x"), false), "a file that is a link");
        assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.write(root, root.resolve("file.txt"), b("x"), true));
        assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.delete(root, root.resolve("file.txt")));
        assertEquals("keep\n", Files.readString(outside.resolve("t.txt")));
        try (var l = Files.list(outside)) {
            assertEquals(1, l.count(), "nothing new outside");
        }
        Files.writeString(root.resolve("plain"), "f\n");
        assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.write(root, root.resolve("plain/x.txt"), b("x"), true), "a file isn't a folder");
        Files.createDirectories(root.resolve("folder"));
        assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.delete(root, root.resolve("folder")), "only files are deleted");
    }

    @Test
    void pathsOutsideTheRootAreRefused() {
        assertThrows(Workspace.PathException.class, () -> PlainFiles.write(root, outside.resolve("x.txt"), b("x"), true));
        assertThrows(Workspace.PathException.class, () -> PlainFiles.write(root, root, b("x"), true));
        assertThrows(Workspace.PathException.class, () -> PlainFiles.write(root, root.resolve("a/../../x.txt"), b("x"), true));
        assertThrows(Workspace.PathException.class, () -> PlainFiles.delete(root, tmp.resolve("x.txt")));
        assertThrows(java.nio.file.NoSuchFileException.class, () -> PlainFiles.delete(root, root.resolve("none/x.txt")));
    }

    /** Re-review N1: a parent swapped for a link right before its missing folder is made: refused, nothing made outside. */
    @Test
    void aParentSwappedBeforeAFolderIsMadeMakesNothingOutside() throws Exception {
        Files.createDirectories(root.resolve("a"));
        Runnable swap = () -> {
            try {
                Files.move(root.resolve("a"), root.resolve("a-moved"));
                Files.createSymbolicLink(root.resolve("a"), outside);
            } catch (java.io.IOException e) {
                throw new java.io.UncheckedIOException(e);
            }
        };
        assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.write(root, root.resolve("a/b/c.txt"), b("x"), true, swap));
        assertFalse(Files.exists(outside.resolve("b")), "no folder made through the link");
        assertFalse(Files.exists(root.resolve("a-moved/b")));
    }

    /**
     * Re-review N3: a file with a second name (a hard link, which may be outside) is refused; a FIFO is refused at once
     * instead of blocking; a replaced file keeps its mode, and no temporary file is left.
     */
    @Test
    void hardLinksAndFifosAreRefusedAndAReplacedFileKeepsItsMode() throws Exception {
        Files.writeString(outside.resolve("t.txt"), "keep\n");
        Files.createLink(root.resolve("h.txt"), outside.resolve("t.txt"));
        assertTrue(assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.write(root, root.resolve("h.txt"), b("x"), false))
                .getMessage().contains("more than one name"));
        assertEquals("keep\n", Files.readString(outside.resolve("t.txt")));

        Path fifo = root.resolve("pipe.txt");
        assertEquals(0, new ProcessBuilder("mkfifo", fifo.toString()).start().waitFor());
        assertTimeoutPreemptively(java.time.Duration.ofSeconds(10),
                () -> assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.write(root, fifo, b("x"), false)));

        Path run = root.resolve("run.sh");
        Files.writeString(run, "old\n");
        Files.setPosixFilePermissions(run, java.nio.file.attribute.PosixFilePermissions.fromString("rwxr-x---"));
        PlainFiles.write(root, run, b("new\n"), false);
        assertEquals("new\n", Files.readString(run));
        assertEquals("rwxr-x---", java.nio.file.attribute.PosixFilePermissions.toString(Files.getPosixFilePermissions(run)));
        try (var l = Files.list(root)) {
            assertTrue(l.noneMatch(x -> x.getFileName().toString().endsWith(".tmp")), "no temporary file left");
        }
    }

    /** Re-review N2: a create that finds the name taken changes nothing, so the other file survives. */
    @Test
    void aCreateThatFindsTheNameTakenLeavesTheOtherFile() throws Exception {
        Path f = root.resolve("x.txt");
        Files.writeString(f, "theirs\n");
        assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.write(root, f, b("mine\n"), true));
        assertEquals("theirs\n", Files.readString(f));
    }

    /** Re-review R3, R4: a setuid or setgid file is refused, not stripped; a long name still gets a temporary file. */
    @Test
    void setuidFilesAreRefusedAndLongNamesAreReplaced() throws Exception {
        Path su = root.resolve("su.sh");
        Files.writeString(su, "old\n");
        Files.setAttribute(su, "unix:mode", 04755);
        assertTrue(assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.write(root, su, b("new\n"), false)).getMessage().contains("setuid"));
        assertEquals("old\n", Files.readString(su));

        Path longName = root.resolve("n".repeat(250) + ".txt");
        Files.writeString(longName, "old\n");
        PlainFiles.write(root, longName, b("new\n"), false);
        assertEquals("new\n", Files.readString(longName));
        try (var l = Files.list(root)) {
            assertTrue(l.noneMatch(x -> x.getFileName().toString().endsWith(".tmp")), "no temporary file left");
        }
    }
}
