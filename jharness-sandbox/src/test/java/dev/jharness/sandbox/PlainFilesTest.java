package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.security.Workspace;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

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
        assertThrows(
                PlainFiles.NotPlain.class, () -> PlainFiles.write(root, f, b("x"), true), "a create never overwrites");
        assertThrows(
                PlainFiles.NotPlain.class,
                () -> PlainFiles.write(root, root.resolve("a/gone.txt"), b("x"), false),
                "an edit needs the file");
        PlainFiles.delete(root, f);
        assertFalse(PlainFiles.exists(f));
        assertTrue(Files.isDirectory(root.resolve("a/b")), "folders stay");
    }

    @Test
    void aLinkAnywhereInThePathIsRefused() throws Exception {
        Files.createSymbolicLink(root.resolve("dir"), outside);
        assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.write(root, root.resolve("dir/x.txt"), b("x"), true));
        assertThrows(
                PlainFiles.NotPlain.class,
                () -> PlainFiles.write(root, root.resolve("dir/deeper/x.txt"), b("x"), true));
        Files.writeString(outside.resolve("t.txt"), "keep\n");
        assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.delete(root, root.resolve("dir/t.txt")));
        Files.createSymbolicLink(root.resolve("file.txt"), outside.resolve("t.txt"));
        assertThrows(
                PlainFiles.NotPlain.class,
                () -> PlainFiles.write(root, root.resolve("file.txt"), b("x"), false),
                "a file that is a link");
        assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.write(root, root.resolve("file.txt"), b("x"), true));
        assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.delete(root, root.resolve("file.txt")));
        assertEquals("keep\n", Files.readString(outside.resolve("t.txt")));
        try (var l = Files.list(outside)) {
            assertEquals(1, l.count(), "nothing new outside");
        }
        Files.writeString(root.resolve("plain"), "f\n");
        assertThrows(
                PlainFiles.NotPlain.class,
                () -> PlainFiles.write(root, root.resolve("plain/x.txt"), b("x"), true),
                "a file isn't a folder");
        Files.createDirectories(root.resolve("folder"));
        assertThrows(
                PlainFiles.NotPlain.class,
                () -> PlainFiles.delete(root, root.resolve("folder")),
                "only files are deleted");
    }

    @Test
    void pathsOutsideTheRootAreRefused() {
        assertThrows(
                Workspace.PathException.class, () -> PlainFiles.write(root, outside.resolve("x.txt"), b("x"), true));
        assertThrows(Workspace.PathException.class, () -> PlainFiles.write(root, root, b("x"), true));
        assertThrows(
                Workspace.PathException.class,
                () -> PlainFiles.write(root, root.resolve("a/../../x.txt"), b("x"), true));
        assertThrows(Workspace.PathException.class, () -> PlainFiles.delete(root, tmp.resolve("x.txt")));
        assertThrows(
                java.nio.file.NoSuchFileException.class, () -> PlainFiles.delete(root, root.resolve("none/x.txt")));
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
        assertThrows(
                PlainFiles.NotPlain.class,
                () -> PlainFiles.write(root, root.resolve("a/b/c.txt"), b("x"), true, stage -> {
                    if (stage.equals("mkdir")) swap.run();
                }));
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
        assertTrue(assertThrows(
                        PlainFiles.NotPlain.class, () -> PlainFiles.write(root, root.resolve("h.txt"), b("x"), false))
                .getMessage()
                .contains("more than one name"));
        assertEquals("keep\n", Files.readString(outside.resolve("t.txt")));

        Path fifo = root.resolve("pipe.txt");
        assertEquals(0, new ProcessBuilder("mkfifo", fifo.toString()).start().waitFor());
        assertTimeoutPreemptively(
                java.time.Duration.ofSeconds(10),
                () -> assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.write(root, fifo, b("x"), false)));

        Path run = root.resolve("run.sh");
        Files.writeString(run, "old\n");
        Files.setPosixFilePermissions(run, java.nio.file.attribute.PosixFilePermissions.fromString("rwxr-x---"));
        PlainFiles.write(root, run, b("new\n"), false);
        assertEquals("new\n", Files.readString(run));
        assertEquals(
                "rwxr-x---", java.nio.file.attribute.PosixFilePermissions.toString(Files.getPosixFilePermissions(run)));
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
        assertTrue(assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.write(root, su, b("new\n"), false))
                .getMessage()
                .contains("setuid"));
        assertEquals("old\n", Files.readString(su));

        Path longName = root.resolve("n".repeat(250) + ".txt");
        Files.writeString(longName, "old\n");
        PlainFiles.write(root, longName, b("new\n"), false);
        assertEquals("new\n", Files.readString(longName));
        try (var l = Files.list(root)) {
            assertTrue(l.noneMatch(x -> x.getFileName().toString().endsWith(".tmp")), "no temporary file left");
        }
    }

    /** Swaps this folder's temporary file for a link to {@code to}. */
    private void tempToLink(Path to) {
        try (var l = Files.list(root)) {
            Path t = l.filter(x -> x.getFileName().toString().startsWith(".jh-"))
                    .findFirst()
                    .orElseThrow();
            Files.delete(t);
            Files.createSymbolicLink(t, to);
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }

    /**
     * Re-review S1: the temporary file swapped for a link after it was written, before the check or right before the
     * rename: the write is refused, the outside file untouched, the workspace file a plain file with its old text.
     */
    @Test
    void aTemporaryFileSwappedForALinkIsRefusedAndTheFileKept() throws Exception {
        Path target = outside.resolve("dotfile");
        for (String stage : List.of("filled", "rename")) {
            Files.writeString(target, "outside\n");
            Path f = root.resolve("e.txt");
            Files.deleteIfExists(f);
            Files.writeString(f, "old\n");
            assertThrows(
                    PlainFiles.NotPlain.class,
                    () -> PlainFiles.write(root, f, b("server text\n"), false, s -> {
                        if (s.equals(stage)) {
                            tempToLink(target);
                        }
                    }),
                    stage);
            assertEquals("outside\n", Files.readString(target), stage);
            assertFalse(Files.isSymbolicLink(f), stage);
            assertEquals("old\n", Files.readString(f), stage);
            try (var l = Files.list(root)) {
                assertTrue(
                        l.noneMatch(x -> x.getFileName().toString().startsWith(".jh-")),
                        stage + ": no temporary file or link left");
            }
        }
    }

    /** S1: a created file swapped for a link right after it was written: refused, the link removed, the outside untouched. */
    @Test
    void aCreatedFileSwappedForALinkIsRefused() throws Exception {
        Path target = outside.resolve("dotfile");
        Files.writeString(target, "outside\n");
        Path f = root.resolve("n.txt");
        assertThrows(
                PlainFiles.NotPlain.class,
                () -> PlainFiles.write(root, f, b("server text\n"), true, s -> {
                    if (s.equals("created")) {
                        try {
                            Files.delete(f);
                            Files.createSymbolicLink(f, target);
                        } catch (java.io.IOException e) {
                            throw new java.io.UncheckedIOException(e);
                        }
                    }
                }));
        assertEquals("outside\n", Files.readString(target));
        assertFalse(Files.exists(f, java.nio.file.LinkOption.NOFOLLOW_LINKS));
    }

    private static Path mkfifo(Path p) throws Exception {
        assertEquals(0, new ProcessBuilder("mkfifo", p.toString()).start().waitFor());
        return p;
    }

    private static void moveOver(Path from, Path to) {
        try {
            Files.move(
                    from,
                    to,
                    java.nio.file.StandardCopyOption.REPLACE_EXISTING,
                    java.nio.file.StandardCopyOption.ATOMIC_MOVE);
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }

    /** Spec 203: far less than the 5 s a bounded open waited before it gave up, and far more than a refusal takes. */
    private static final java.time.Duration IN_TIME = java.time.Duration.ofSeconds(3);

    /**
     * Spec 180 re-review A1, spec 203: a FIFO swapped in after the checks, right before the file or a folder on the way is
     * opened, is refused at once, never waited on; the next call works.
     */
    @Test
    void aFifoSwappedInRightBeforeAnOpenIsRefusedInTime() throws Exception {
        Path f = root.resolve("a.txt");
        Files.writeString(f, "old\n");
        Path fifo = mkfifo(outside.resolve("p1"));
        assertTimeoutPreemptively(
                IN_TIME,
                () -> assertThrows(
                        PlainFiles.NotPlain.class,
                        () -> PlainFiles.read(root, f, s -> {
                            if (s.equals("open")) moveOver(fifo, f);
                        })),
                "read");

        Files.delete(f);
        Files.writeString(f, "old\n");
        Path fifo2 = mkfifo(outside.resolve("p2"));
        assertTimeoutPreemptively(
                IN_TIME,
                () -> assertThrows(
                        PlainFiles.NotPlain.class,
                        () -> PlainFiles.write(root, f, b("new\n"), false, s -> {
                            if (s.equals("read")) moveOver(fifo2, f);
                        })),
                "replace's read of the old text");

        Files.createDirectories(root.resolve("sub"));
        Files.writeString(root.resolve("sub/x.txt"), "x\n");
        Path fifo3 = mkfifo(outside.resolve("p3"));
        assertTimeoutPreemptively(
                IN_TIME,
                () -> assertThrows(
                        PlainFiles.NotPlain.class,
                        () -> PlainFiles.read(root, root.resolve("sub/x.txt"), s -> {
                            if (s.equals("folder")) {
                                try {
                                    Files.delete(root.resolve("sub/x.txt"));
                                    Files.delete(root.resolve("sub"));
                                } catch (java.io.IOException e) {
                                    throw new java.io.UncheckedIOException(e);
                                }
                                moveOver(fifo3, root.resolve("sub"));
                            }
                        })),
                "a folder on the way");

        Path g = root.resolve("g.txt");
        Files.writeString(g, "g\n");
        assertTimeoutPreemptively(
                java.time.Duration.ofSeconds(10), () -> assertArrayEquals(b("g\n"), PlainFiles.read(root, g)));
    }

    /**
     * Spec 203, #312 review D2: a racer swaps a FIFO in right before each open and then renames a plain file over it, so no
     * one ever writes to that FIFO. Bounded opens parked a thread each time, for good, and after 32 every write and read
     * failed until a restart. Now each is refused at once, nothing is left parked, and writes and reads still work.
     */
    @Test
    void fifosSwappedInAndRenamedOverNeverUseAnythingUp() throws Exception {
        Path f = root.resolve("d2.txt");
        for (int i = 0; i < 40; i++) {
            Files.writeString(f, "v" + i + "\n");
            Path fifo = mkfifo(outside.resolve("d2-" + i));
            Path plain = Files.writeString(outside.resolve("d2-plain-" + i), "p\n");
            int round = i;
            assertTimeoutPreemptively(
                    IN_TIME,
                    () -> assertThrows(
                            PlainFiles.NotPlain.class,
                            () -> PlainFiles.read(root, f, s -> {
                                if (s.equals("open")) moveOver(fifo, f);
                            })),
                    "round " + round);
            moveOver(plain, f);
        }
        assertTimeoutPreemptively(IN_TIME, () -> {
            PlainFiles.write(root, f, b("after\n"), false);
            assertArrayEquals(b("after\n"), PlainFiles.read(root, f));
        });
    }

    /**
     * #325 review F1: a name whose bytes aren't valid in the platform's encoding (raw 0xE9) must be opened as itself,
     * never as the file its decoded string names ({@code U+FFFD.txt}, a decoy). The read gives the file's own text or is
     * refused; it never gives the decoy's.
     */
    @Test
    void aNameThatIsntValidTextIsNeverOpenedAsAnotherFile() throws Exception {
        Path a = Path.of(new java.net.URI(root.toUri() + "%E9.txt"));
        assertTrue(a.startsWith(root) && a.getNameCount() == root.getNameCount() + 1, a.toString());
        try {
            Files.write(a, b("real\n"));
        } catch (java.nio.file.FileSystemException e) {
            // macOS (APFS) takes only valid UTF-8 names ("Illegal byte sequence"), so no such file can exist there.
            org.junit.jupiter.api.Assumptions.assumeTrue(false, "this file system refuses the name: " + e.getMessage());
        }
        Path decoy = root.resolve(a.getFileName().toString());
        assertNotEquals(a, decoy, "the decoy's name is the decoded string, other bytes");
        Files.write(decoy, b("decoy\n"));
        byte[] got;
        try {
            got = PlainFiles.read(root, a);
        } catch (java.io.IOException refused) {
            got = null;
        }
        assertFalse(java.util.Arrays.equals(b("decoy\n"), got), "read the decoy for " + a);
        if (got != null) {
            assertArrayEquals(b("real\n"), got);
        }
    }

    /**
     * #325 review F2: the temporary file swapped, right before its mode is set again, for a hard link to a private file
     * elsewhere: the file elsewhere keeps its mode, nothing is replaced, and the target isn't left a link to it.
     */
    @Test
    void aTemporaryFileSwappedForAHardLinkBeforeItsModeIsSetChangesNothingElsewhere() throws Exception {
        Path secret = Files.write(outside.resolve("secret"), b("secret\n"));
        Files.setPosixFilePermissions(secret, java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"));
        Path f = root.resolve("m.txt");
        Files.writeString(f, "old\n");
        // Wider than the umask lets a new file be, so the mode is set again after the file is written.
        Files.setPosixFilePermissions(f, java.nio.file.attribute.PosixFilePermissions.fromString("rw-rw-rw-"));
        boolean[] swapped = {false};
        dev.jharness.lsp.NonBlockingFolder.watchOpens(() -> {
            try (var l = Files.list(root)) {
                var t = l.filter(x -> x.getFileName().toString().startsWith(".jh-"))
                        .findFirst();
                if (t.isPresent() && !swapped[0]) {
                    swapped[0] = true;
                    Files.delete(t.get());
                    Files.createLink(t.get(), secret);
                }
            } catch (java.io.IOException e) {
                throw new java.io.UncheckedIOException(e);
            }
        });
        try {
            assertThrows(PlainFiles.NotPlain.class, () -> PlainFiles.write(root, f, b("new\n"), false));
        } finally {
            dev.jharness.lsp.NonBlockingFolder.watchOpens(null);
        }
        assertTrue(swapped[0], "the mode was set again");
        assertEquals(
                "rw-------",
                java.nio.file.attribute.PosixFilePermissions.toString(Files.getPosixFilePermissions(secret)));
        assertEquals("old\n", Files.readString(f));
        assertEquals(1, Files.getAttribute(f, "unix:nlink"));
        assertEquals(
                1, Files.getAttribute(secret, "unix:nlink"), "no name in the workspace left for the file elsewhere");
    }

    /** Re-review A3: the temporary file swapped for a FIFO right before its mode is set again: refused at once, the file kept. */
    @Test
    void aTemporaryFileSwappedForAFifoBeforeItsModeIsSetIsRefusedInTime() throws Exception {
        Path f = root.resolve("m.txt");
        Files.writeString(f, "old\n");
        assertTimeoutPreemptively(
                IN_TIME,
                () -> assertThrows(
                        PlainFiles.NotPlain.class,
                        () -> PlainFiles.write(root, f, b("new\n"), false, s -> {
                            if (s.equals("chmod")) {
                                try (var l = Files.list(root)) {
                                    Path t = l.filter(x ->
                                                    x.getFileName().toString().startsWith(".jh-"))
                                            .findFirst()
                                            .orElseThrow();
                                    Files.delete(t);
                                    mkfifo(t);
                                } catch (Exception e) {
                                    throw new IllegalStateException(e);
                                }
                            }
                        })));
        assertEquals("old\n", Files.readString(f));
        try (var l = Files.list(root)) {
            assertTrue(
                    l.noneMatch(x -> x.getFileName().toString().startsWith(".jh-")), "no temporary file or FIFO left");
        }
    }

    /**
     * Re-review A6: after the rename the name is swapped. A link there is removed and the old text put back, and the error
     * says so; another plain file there is left, and the error says the old text couldn't be put back.
     */
    @Test
    void aSwapAfterTheRenameSaysWhetherTheOldTextWasPutBack() throws Exception {
        Path target = outside.resolve("dotfile");
        Files.writeString(target, "outside\n");
        Path f = root.resolve("r.txt");
        Files.writeString(f, "old\n");
        String put = assertThrows(
                        PlainFiles.NotPlain.class,
                        () -> PlainFiles.write(root, f, b("new\n"), false, s -> {
                            if (s.equals("renamed")) {
                                try {
                                    Files.delete(f);
                                    Files.createSymbolicLink(f, target);
                                } catch (java.io.IOException e) {
                                    throw new java.io.UncheckedIOException(e);
                                }
                            }
                        }))
                .getMessage();
        assertTrue(put.contains("its old text was put back"), put);
        assertEquals("old\n", Files.readString(f));
        assertFalse(Files.isSymbolicLink(f));
        assertEquals("outside\n", Files.readString(target));

        String notPut = assertThrows(
                        PlainFiles.NotPlain.class,
                        () -> PlainFiles.write(root, f, b("new\n"), false, s -> {
                            if (s.equals("renamed")) {
                                try {
                                    Files.delete(f);
                                    Files.writeString(f, "theirs\n");
                                } catch (java.io.IOException e) {
                                    throw new java.io.UncheckedIOException(e);
                                }
                            }
                        }))
                .getMessage();
        assertFalse(notPut.contains("was put back"), notPut);
        assertTrue(notPut.contains("couldn't be put back"), notPut);
        assertEquals("theirs\n", Files.readString(f));
    }
}
