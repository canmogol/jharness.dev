package dev.jharness.lsp;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeFalse;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.io.IOException;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.ByteBuffer;
import java.nio.channels.NonWritableChannelException;
import java.nio.channels.SeekableByteChannel;
import java.nio.channels.ServerSocketChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.AccessDeniedException;
import java.nio.file.FileSystemException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.NotDirectoryException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermission;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 203 (D-229, #312 D2): names in a held folder open without following a link and without ever blocking; anything
 * but a plain file (or a folder, for {@link NonBlockingFolder#folder}) is refused before it is read.
 */
class NonBlockingFolderTest {

    /** Far below what a blocked open would take (forever), far above what a refused one takes on a slow runner. */
    private static final Duration AT_ONCE = Duration.ofSeconds(5);

    @TempDir
    Path tmp;

    @BeforeEach
    void supported() {
        assertTrue(NonBlockingFolder.supported(), "Linux and macOS on AArch64 have non-blocking opens");
    }

    private static Path mkfifo(Path p) throws Exception {
        assertEquals(0, new ProcessBuilder("mkfifo", p.toString()).start().waitFor());
        return p;
    }

    private static String readAll(SeekableByteChannel ch) throws IOException {
        ByteBuffer b = ByteBuffer.allocate((int) ch.size() + 8);
        while (ch.read(b) > 0) {
            // Until the end.
        }
        return new String(b.array(), 0, b.position(), StandardCharsets.UTF_8);
    }

    /** Opens {@code name} for reading as the file its attributes name now (the key the caller checked). */
    private static SeekableByteChannel read(NonBlockingFolder dir, Path name) throws IOException {
        return dir.forReading(name, key(dir, name));
    }

    private static void chmod(NonBlockingFolder dir, Path name, Set<PosixFilePermission> perms) throws IOException {
        dir.setPermissions(name, perms, key(dir, name));
    }

    private static Object key(NonBlockingFolder dir, Path name) {
        try {
            return dir.attributes(name).fileKey();
        } catch (IOException e) {
            return null;
        }
    }

    @Test
    void aPlainFileIsRead() throws Exception {
        String text = "hello\n".repeat(30_000);
        Files.writeString(tmp.resolve("a.txt"), text);
        try (NonBlockingFolder dir = NonBlockingFolder.open(tmp)) {
            SeekableByteChannel ch = read(dir, Path.of("a.txt"));
            assertEquals(text.length(), ch.size());
            assertEquals(0, ch.position());
            assertEquals(text, readAll(ch));
            assertEquals(-1, ch.read(ByteBuffer.allocate(1)));
            ch.position(1);
            ByteBuffer two = ByteBuffer.allocate(2);
            assertEquals(2, ch.read(two));
            assertEquals("el", new String(two.array(), StandardCharsets.UTF_8));
            assertThrows(NonWritableChannelException.class, () -> ch.write(ByteBuffer.allocate(1)));
            assertThrows(NonWritableChannelException.class, () -> ch.truncate(0));
            ch.close();
            assertFalse(ch.isOpen());
            assertThrows(java.nio.channels.ClosedChannelException.class, ch::size);
        }
    }

    /** The heart of it: a FIFO no one writes to is refused at once, as a file and as a folder, and its mode isn't set. */
    @Test
    void aFifoWithNoWriterIsRefusedWithoutBlocking() throws Exception {
        String before = PosixFilePermissions.toString(Files.getPosixFilePermissions(mkfifo(tmp.resolve("pipe"))));
        assertTimeoutPreemptively(AT_ONCE, () -> {
            try (NonBlockingFolder dir = NonBlockingFolder.open(tmp)) {
                assertEquals(
                        "a FIFO",
                        assertThrows(NonBlockingFolder.NotAFile.class, () -> read(dir, Path.of("pipe")))
                                .kind());
                assertEquals(
                        "a FIFO",
                        assertThrows(
                                        NonBlockingFolder.NotAFile.class,
                                        () -> chmod(dir, Path.of("pipe"), PosixFilePermissions.fromString("rw-rw-rw-")))
                                .kind());
                assertTrue(assertThrows(NotDirectoryException.class, () -> dir.folder(Path.of("pipe")))
                        .getMessage()
                        .contains("not a folder"));
            }
            assertThrows(NotDirectoryException.class, () -> NonBlockingFolder.open(tmp.resolve("pipe")));
        });
        assertEquals(before, PosixFilePermissions.toString(Files.getPosixFilePermissions(tmp.resolve("pipe"))));
    }

    /**
     * A name swapped between a plain file (or folder) and a FIFO by renames as fast as it goes: every open ends at once,
     * with the file or refused, and some meet the FIFO.
     */
    @Test
    void opensRacedWithAFifoNeverBlock() throws Exception {
        Path stage = Files.createDirectories(tmp.resolve("stage"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Path plain = Files.writeString(stage.resolve("plain"), "hello\n");
        Path fifo = mkfifo(stage.resolve("fifo"));
        Files.writeString(ws.resolve("f"), "hello\n");
        Files.createDirectories(ws.resolve("d"));
        var stop = new AtomicBoolean();
        Thread swapper = Thread.ofPlatform().daemon().start(() -> {
            for (int i = 0; !stop.get(); i++) {
                try {
                    Path t = stage.resolve("t" + i);
                    Files.createLink(t, i % 2 == 0 ? plain : fifo);
                    Files.move(t, ws.resolve("f"), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
                    Path u = stage.resolve("u" + i);
                    if (i % 2 == 0) {
                        Files.createDirectory(u);
                    } else {
                        Files.createLink(u, fifo);
                    }
                    Path old = stage.resolve("old" + i);
                    Files.move(ws.resolve("d"), old, StandardCopyOption.ATOMIC_MOVE);
                    Files.move(u, ws.resolve("d"), StandardCopyOption.ATOMIC_MOVE);
                    Files.delete(old);
                } catch (IOException e) {
                    // Raced with itself; the next round swaps again.
                }
            }
        });
        int[] fifos = {0, 0};
        int[] ok = {0, 0};
        try {
            assertTimeoutPreemptively(Duration.ofSeconds(60), () -> {
                try (NonBlockingFolder dir = NonBlockingFolder.open(ws)) {
                    long end = System.nanoTime() + Duration.ofSeconds(10).toNanos();
                    for (int n = 0; n < 20_000 && System.nanoTime() < end; n++) {
                        try (SeekableByteChannel ch = read(dir, Path.of("f"))) {
                            assertEquals("hello\n", readAll(ch));
                            ok[0]++;
                        } catch (NonBlockingFolder.NotAFile e) {
                            assertEquals("a FIFO", e.kind());
                            fifos[0]++;
                        } catch (NonBlockingFolder.NotTheFileChecked | NoSuchFileException e) {
                            // Swapped between the key read and the open, or between two renames.
                        }
                        try (NonBlockingFolder d = dir.folder(Path.of("d"))) {
                            assertTrue(d.attributes().isDirectory());
                            ok[1]++;
                        } catch (NotDirectoryException e) {
                            fifos[1]++;
                        } catch (NonBlockingFolder.NotTheFileChecked | NoSuchFileException e) {
                            // Swapped between the type check and the open, or between two renames.
                        }
                        if (n > 200 && fifos[0] > 0 && fifos[1] > 0 && ok[0] > 0 && ok[1] > 0) {
                            return;
                        }
                    }
                }
            });
        } finally {
            stop.set(true);
            swapper.join();
        }
        assertTrue(fifos[0] > 0 && ok[0] > 0, "reads met both the file and the FIFO: " + ok[0] + ", " + fifos[0]);
        assertTrue(ok[1] > 0, "folder opens met the folder: " + ok[1] + ", " + fifos[1]);
    }

    @Test
    void aDeviceIsRefused() throws Exception {
        assertTimeoutPreemptively(AT_ONCE, () -> {
            try (NonBlockingFolder dev = NonBlockingFolder.open(Path.of("/dev"))) {
                assertEquals(
                        "a character device",
                        assertThrows(NonBlockingFolder.NotAFile.class, () -> read(dev, Path.of("null")))
                                .kind());
                assertEquals(
                        "a character device",
                        assertThrows(NonBlockingFolder.NotAFile.class, () -> read(dev, Path.of("zero")))
                                .kind());
            }
        });
    }

    @Test
    void aSocketIsRefused() throws Exception {
        // A short path: a Unix socket's path has a small limit.
        Path sockets = Files.createTempDirectory(Path.of(System.getProperty("java.io.tmpdir")), "nb");
        try (ServerSocketChannel s = ServerSocketChannel.open(StandardProtocolFamily.UNIX)) {
            s.bind(UnixDomainSocketAddress.of(sockets.resolve("s")));
            assertTimeoutPreemptively(AT_ONCE, () -> {
                try (NonBlockingFolder dir = NonBlockingFolder.open(sockets)) {
                    assertTrue(assertThrows(NonBlockingFolder.NotAFile.class, () -> read(dir, Path.of("s")))
                            .kind()
                            .contains("socket"));
                }
            });
        } finally {
            Files.deleteIfExists(sockets.resolve("s"));
            Files.delete(sockets);
        }
    }

    /** Links behave as before: never followed, whether to a file, a folder or a FIFO; the target's mode isn't changed. */
    @Test
    void linksAreNeverFollowed() throws Exception {
        Path outside = Files.createDirectories(tmp.resolve("outside"));
        Path secret = Files.writeString(outside.resolve("secret.txt"), "outside\n");
        Files.setPosixFilePermissions(secret, PosixFilePermissions.fromString("rw-------"));
        mkfifo(outside.resolve("pipe"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Files.createSymbolicLink(ws.resolve("file"), secret);
        Files.createSymbolicLink(ws.resolve("sub"), outside);
        Files.createSymbolicLink(ws.resolve("pipe"), outside.resolve("pipe"));
        assertTimeoutPreemptively(AT_ONCE, () -> {
            try (NonBlockingFolder dir = NonBlockingFolder.open(ws)) {
                assertEquals(
                        "a link",
                        assertThrows(NonBlockingFolder.NotAFile.class, () -> read(dir, Path.of("file")))
                                .kind());
                assertEquals(
                        "a link",
                        assertThrows(NonBlockingFolder.NotAFile.class, () -> read(dir, Path.of("pipe")))
                                .kind());
                assertEquals(
                        "a link",
                        assertThrows(
                                        NonBlockingFolder.NotAFile.class,
                                        () -> chmod(dir, Path.of("file"), PosixFilePermissions.fromString("rwxrwxrwx")))
                                .kind());
                assertTrue(assertThrows(NotDirectoryException.class, () -> dir.folder(Path.of("sub")))
                        .getMessage()
                        .contains("a link"));
                assertTrue(dir.attributes(Path.of("file")).isSymbolicLink());
            }
        });
        assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(secret)));
        // The root itself is followed, as Files.newDirectoryStream does.
        Files.createSymbolicLink(tmp.resolve("ws-link"), ws);
        try (NonBlockingFolder dir = NonBlockingFolder.open(tmp.resolve("ws-link"))) {
            assertTrue(dir.attributes(Path.of("sub")).isSymbolicLink());
        }
    }

    @Test
    void aFolderIsNotAFileAndAFileIsNotAFolder() throws Exception {
        Files.createDirectories(tmp.resolve("sub"));
        Files.writeString(tmp.resolve("sub/a.txt"), "a\n");
        try (NonBlockingFolder dir = NonBlockingFolder.open(tmp)) {
            assertEquals(
                    "a folder",
                    assertThrows(NonBlockingFolder.NotAFile.class, () -> read(dir, Path.of("sub")))
                            .kind());
            try (NonBlockingFolder sub = dir.folder(Path.of("sub"))) {
                assertTrue(assertThrows(NotDirectoryException.class, () -> sub.folder(Path.of("a.txt")))
                        .getMessage()
                        .contains("not a folder"));
                try (SeekableByteChannel ch = read(sub, Path.of("a.txt"))) {
                    assertEquals("a\n", readAll(ch));
                }
                assertEquals(
                        Files.readAttributes(tmp.resolve("sub"), java.nio.file.attribute.BasicFileAttributes.class)
                                .fileKey(),
                        sub.attributes().fileKey());
            }
            assertThrows(NotDirectoryException.class, () -> NonBlockingFolder.open(tmp.resolve("sub/a.txt")));
        }
    }

    @Test
    void aMissingNameIsNoSuchFile() throws Exception {
        try (NonBlockingFolder dir = NonBlockingFolder.open(tmp)) {
            assertThrows(NoSuchFileException.class, () -> read(dir, Path.of("none")));
            assertThrows(NoSuchFileException.class, () -> dir.folder(Path.of("none")));
            assertThrows(
                    NoSuchFileException.class,
                    () -> chmod(dir, Path.of("none"), Set.of(PosixFilePermission.OWNER_READ)));
            assertThrows(NoSuchFileException.class, () -> dir.attributes(Path.of("none")));
        }
        assertThrows(NoSuchFileException.class, () -> NonBlockingFolder.open(tmp.resolve("none")));
    }

    @Test
    void permissionDeniedIsAccessDenied() throws Exception {
        assumeFalse("root".equals(System.getProperty("user.name")), "root reads everything");
        Path f = Files.writeString(tmp.resolve("closed.txt"), "x\n");
        Files.setPosixFilePermissions(f, Set.of());
        Path d = Files.createDirectories(tmp.resolve("closed"));
        Files.setPosixFilePermissions(d, Set.of());
        try (NonBlockingFolder dir = NonBlockingFolder.open(tmp)) {
            assertThrows(AccessDeniedException.class, () -> read(dir, Path.of("closed.txt")));
            assertThrows(AccessDeniedException.class, () -> dir.folder(Path.of("closed")));
        } finally {
            Files.setPosixFilePermissions(d, PosixFilePermissions.fromString("rwx------"));
        }
    }

    /** The mode is set on the file itself, also on one that can be written but not read. */
    @Test
    void permissionsAreSetOnAPlainFile() throws Exception {
        Path f = Files.writeString(tmp.resolve("a.txt"), "x\n");
        Path w = Files.writeString(tmp.resolve("w.txt"), "x\n");
        Files.setPosixFilePermissions(w, PosixFilePermissions.fromString("-w-------"));
        try (NonBlockingFolder dir = NonBlockingFolder.open(tmp)) {
            chmod(dir, Path.of("a.txt"), PosixFilePermissions.fromString("rwxr-x--x"));
            chmod(dir, Path.of("w.txt"), PosixFilePermissions.fromString("rw-r-----"));
        }
        assertEquals("rwxr-x--x", PosixFilePermissions.toString(Files.getPosixFilePermissions(f)));
        assertEquals("rw-r-----", PosixFilePermissions.toString(Files.getPosixFilePermissions(w)));
        assertEquals("x\n", Files.readString(w));
        assertEquals(0751, NonBlockingFolder.mode(PosixFilePermissions.fromString("rwxr-x--x")));
    }

    /** Creates, renames and deletes act on the held folder, never through a link. */
    @Test
    void newFilesRenamesAndDeletesStayInTheFolder() throws Exception {
        Path outside = Files.createDirectories(tmp.resolve("outside"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Files.createSymbolicLink(ws.resolve("link"), outside.resolve("new.txt"));
        try (NonBlockingFolder dir = NonBlockingFolder.open(ws)) {
            assertThrows(
                    java.nio.file.FileAlreadyExistsException.class,
                    () -> dir.createNew(Path.of("link"), null).close());
            try (SeekableByteChannel ch =
                    dir.createNew(Path.of("t.tmp"), PosixFilePermissions.fromString("rw-------"))) {
                ch.write(ByteBuffer.wrap("new\n".getBytes(StandardCharsets.UTF_8)));
            }
            assertEquals(
                    "rw-------",
                    PosixFilePermissions.toString(
                            dir.posixAttributes(Path.of("t.tmp")).permissions()));
            dir.rename(Path.of("t.tmp"), Path.of("link"));
            dir.deleteFile(Path.of("link"));
        }
        assertFalse(Files.exists(outside.resolve("new.txt"), LinkOption.NOFOLLOW_LINKS));
        assertFalse(Files.exists(ws.resolve("link"), LinkOption.NOFOLLOW_LINKS));
    }

    @Test
    void onlyOneNameIsOpened() throws Exception {
        Files.createDirectories(tmp.resolve("sub"));
        Files.writeString(tmp.resolve("sub/a.txt"), "a\n");
        try (NonBlockingFolder dir = NonBlockingFolder.open(tmp.resolve("sub"))) {
            for (String bad : new String[] {"..", ".", "../sub/a.txt", "x/y", "/etc/passwd"}) {
                assertThrows(
                        FileSystemException.class, () -> read(dir, Path.of(bad)).close(), bad);
                assertThrows(
                        FileSystemException.class,
                        () -> dir.folder(Path.of(bad)).close(),
                        bad);
            }
        }
    }

    /** #325 review F2: a file other than the one checked (swapped in after its key was read) is neither read nor changed. */
    @Test
    void onlyTheFileCheckedIsReadOrChanged() throws Exception {
        Path a = Files.writeString(tmp.resolve("a.txt"), "a\n");
        Path other = Files.writeString(tmp.resolve("other.txt"), "other\n");
        Files.setPosixFilePermissions(other, PosixFilePermissions.fromString("rw-------"));
        try (NonBlockingFolder dir = NonBlockingFolder.open(tmp)) {
            Object checked = dir.attributes(Path.of("a.txt")).fileKey();
            Files.move(other, a, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            assertThrows(NonBlockingFolder.NotTheFileChecked.class, () -> dir.forReading(Path.of("a.txt"), checked));
            assertThrows(
                    NonBlockingFolder.NotTheFileChecked.class,
                    () -> dir.setPermissions(Path.of("a.txt"), PosixFilePermissions.fromString("rw-rw-rw-"), checked));
            assertThrows(NonBlockingFolder.NotTheFileChecked.class, () -> dir.forReading(Path.of("a.txt"), null));
        }
        assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(a)));
    }

    /** #325 review F1: a name with a byte that isn't valid text is refused, not opened as the file its string names. */
    @Test
    void aNameThatIsntValidTextIsRefused() throws Exception {
        Path bad = Path.of(new java.net.URI(tmp.toUri() + "%E9"));
        try {
            Files.writeString(bad, "real\n");
        } catch (java.nio.file.FileSystemException e) {
            // macOS (APFS) takes only valid UTF-8 names ("Illegal byte sequence"), so no such file can exist there.
            org.junit.jupiter.api.Assumptions.assumeTrue(false, "this file system refuses the name: " + e.getMessage());
        }
        Files.createDirectories(Path.of(new java.net.URI(tmp.toUri() + "%E8")));
        Path decoy = tmp.resolve(bad.getFileName().toString());
        Files.writeString(decoy, "decoy\n");
        try (NonBlockingFolder dir = NonBlockingFolder.open(tmp)) {
            Path name = bad.getFileName();
            assertThrows(FileSystemException.class, () -> dir.forReading(name, null));
            assertThrows(
                    FileSystemException.class,
                    () -> dir.folder(
                            Path.of(new java.net.URI(tmp.toUri() + "%E8")).getFileName()));
            assertThrows(FileSystemException.class, () -> dir.attributes(name));
            assertThrows(FileSystemException.class, () -> dir.deleteFile(name));
        }
        assertThrows(
                FileSystemException.class,
                () -> NonBlockingFolder.open(Path.of(new java.net.URI(tmp.toUri() + "%E8"))));
        assertEquals("decoy\n", Files.readString(decoy));
        assertTrue(Files.exists(bad));
    }

    @Test
    void aClosedFolderOpensNothing() throws Exception {
        Files.writeString(tmp.resolve("a.txt"), "a\n");
        NonBlockingFolder dir = NonBlockingFolder.open(tmp);
        dir.close();
        dir.close();
        assertThrows(java.nio.channels.ClosedChannelException.class, () -> read(dir, Path.of("a.txt")));
    }

    /** Each target's constants: the flags and the stat layout differ between Linux on x86-64 and AArch64, and macOS. */
    @Test
    void eachTargetHasItsConstants() {
        assertEquals(Posix.LINUX_AMD64, Posix.platform("Linux", "amd64"));
        assertEquals(Posix.LINUX_AARCH64, Posix.platform("Linux", "aarch64"));
        assertEquals(Posix.MACOS_AARCH64, Posix.platform("Mac OS X", "aarch64"));
        assertNull(Posix.platform("Mac OS X", "x86_64"));
        assertNull(Posix.platform("Windows 11", "amd64"));
        assertNull(Posix.platform("Linux", "riscv64"));
        assertEquals(0200000, Posix.LINUX_AMD64.oDirectory());
        assertEquals(040000, Posix.LINUX_AARCH64.oDirectory());
        assertEquals(0100000, Posix.LINUX_AARCH64.oNofollow());
        assertEquals(0x100, Posix.MACOS_AARCH64.oNofollow());
        String os = System.getProperty("os.name");
        assumeTrue(os.startsWith("Linux") || os.startsWith("Mac"));
        assertNotNull(Posix.PLATFORM);
    }
}
