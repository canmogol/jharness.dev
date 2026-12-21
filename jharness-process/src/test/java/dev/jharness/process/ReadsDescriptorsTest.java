package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.channels.ServerSocketChannel;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 201: a read-back path is opened from {@code /} without following a link, and only as a folder or a plain file. */
class ReadsDescriptorsTest {

    @TempDir
    Path tmp;

    Path dir;

    @BeforeEach
    void setUp() throws Exception {
        assumeTrue(Libc.PLATFORM != null, "Linux only");
        dir = Files.createDirectories(tmp.resolve("d")).toRealPath();
    }

    private static void opens(Path p) {
        int fd = ReadsDescriptors.open(p);
        assertTrue(fd > 2, "a descriptor: " + fd);
        assertTrue(Libc.close(fd));
    }

    private static String refusal(Path p) {
        return assertThrows(OperationException.class, () -> ReadsDescriptors.open(p))
                .getMessage();
    }

    @Test
    void linksAnywhereOnThePathAreRefused() throws Exception {
        Path real = Files.createDirectories(dir.resolve("real/sub"));
        Files.writeString(real.resolve("f.txt"), "x");
        opens(real);
        opens(real.resolve("f.txt"));
        Files.createSymbolicLink(dir.resolve("link"), dir.resolve("real"));
        Files.createSymbolicLink(real.resolve("flink"), real.resolve("f.txt"));
        assertTrue(refusal(dir.resolve("link")).contains("it is a link now"));
        assertTrue(refusal(dir.resolve("link/sub/f.txt")).contains("a link is on its way now"));
        assertTrue(refusal(real.resolve("flink")).contains("it is a link now"));
        assertTrue(refusal(dir.resolve("gone")).contains("it is gone"));
        assertNotNull(refusal(Path.of("relative/path")));
        assertNotNull(refusal(dir.resolve("real/../real")));
    }

    @Test
    void onlyFoldersAndPlainFilesAreOpened() throws Exception {
        Path sock = dir.resolve("s.sock");
        try (ServerSocketChannel ch = ServerSocketChannel.open(StandardProtocolFamily.UNIX)) {
            ch.bind(UnixDomainSocketAddress.of(sock));
            assertTrue(refusal(sock).contains("isn't a folder or a plain file"));
        }
        Path fifo = dir.resolve("f.fifo");
        Process p = new ProcessBuilder("mkfifo", fifo.toString()).start();
        assertEquals(0, p.waitFor());
        // O_PATH never opens the FIFO for reading, so this returns at once.
        assertTrue(refusal(fifo).contains("isn't a folder or a plain file"));
        assertTrue(refusal(Path.of("/dev/null")).contains("isn't a folder or a plain file"));
    }

    @Test
    void descriptorsAreHandedOnInOrderAndAPathTwiceIsOpenedTwice() throws Exception {
        Path f = Files.writeString(dir.resolve("f.txt"), "x");
        List<Runnable> opens = new java.util.ArrayList<>();
        ReadsDescriptors fds = new ReadsDescriptors(() -> opens.add(() -> {}));
        try {
            assertTrue(fds.isEmpty());
            assertEquals(List.of("--ro-bind-fd", "3", dir.toString()), fds.bind(dir, dir));
            assertEquals(List.of("--ro-bind-fd", "4", "/x/f.txt"), fds.bind(f, Path.of("/x/f.txt")));
            assertEquals(List.of("--ro-bind-fd", "5", dir.toString()), fds.bind(dir, dir));
            int[] d = fds.descriptors();
            assertEquals(3, d.length);
            assertEquals(
                    3, java.util.Arrays.stream(d).distinct().count(), "bubblewrap closes each, so each is its own");
            assertEquals(3, opens.size(), "the hook runs before each open");
        } finally {
            fds.close();
        }
        assertThrows(IllegalStateException.class, () -> fds.bind(dir, dir));
    }

    @Test
    void anOldBubblewrapIsNamed() {
        assertNull(ReadsDescriptors.tooOld("bubblewrap 0.8.0\n"));
        assertNull(ReadsDescriptors.tooOld("bubblewrap 0.11.1\n"));
        assertNull(ReadsDescriptors.tooOld("bubblewrap 1.0\n"));
        assertTrue(ReadsDescriptors.tooOld("bubblewrap 0.6.1\n").contains("bubblewrap 0.6 has no --ro-bind-fd"));
        assertTrue(ReadsDescriptors.tooOld("bubblewrap 0.7.99\n").contains("0.8 or later"));
        assertTrue(ReadsDescriptors.tooOld("something else").contains("version is unknown"));
    }

    @Test
    void aLowOpenFilesLimitIsNamed() {
        assertNull(ReadsDescriptors.tooFewDescriptors(2000, 1 << 20));
        assertNull(ReadsDescriptors.tooFewDescriptors(10, 1024));
        assertTrue(ReadsDescriptors.tooFewDescriptors(600, 1024).contains("limit of 1024 open files (ulimit -n)"));
        assertEquals(ReadsDescriptors.MAX, ChildSandbox.MAX_HIDDEN_FILES, "as many as the deny list may hide");
    }

    /**
     * Review F4: a folder at the end of the path is opened with {@code O_DIRECTORY}, so an automount point there is
     * mounted, not bound as its empty folder; a plain file falls back to an open without it.
     */
    @Test
    void aFolderAtTheEndIsOpenedAsAFolder() throws Exception {
        Path f = Files.writeString(dir.resolve("f.txt"), "x");
        int oDirectory = Libc.PLATFORM.oDirectory();
        List<Integer> flags = new java.util.ArrayList<>();
        ReadsDescriptors.OpenAt recording = (d, n, fl) -> {
            flags.add(fl);
            return Libc.openat(d, n, fl);
        };
        assertTrue(Libc.close(ReadsDescriptors.open(dir, recording)));
        assertTrue((flags.getLast() & oDirectory) != 0, "the last name opened as a folder: " + flags);
        flags.clear();
        assertTrue(Libc.close(ReadsDescriptors.open(f, recording)));
        assertEquals(0, flags.getLast() & oDirectory, "a plain file opened again without O_DIRECTORY: " + flags);
    }
}
