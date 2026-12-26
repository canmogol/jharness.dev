package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** The list of files that deny-listed links lead to, and the file policy's answers with files on it. */
class LinkedFilesTest {

    @TempDir
    Path tmp;

    Path ws;
    Path mount;
    final LinkedFiles linked = new LinkedFiles();
    FilePolicy files;

    @BeforeEach
    void plant() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        mount = Files.createDirectories(tmp.resolve("docs")).toRealPath();
        for (Path f : List.of(
                ws.resolve("cfg/dev.txt"),
                ws.resolve("cfg/other.txt"),
                ws.resolve("keysdir/in/a.txt"),
                ws.resolve("keysdir2/a.txt"),
                ws.resolve("target/plain.txt"),
                mount.resolve("m.txt"),
                mount.resolve("n.txt"))) {
            Files.createDirectories(f.getParent());
            Files.writeString(f, "TEXT\n");
        }
        Files.createSymbolicLink(ws.resolve("pub.txt"), Path.of("cfg/dev.txt"));
        Files.createSymbolicLink(ws.resolve("lnk"), Path.of("keysdir"));
        files = new FilePolicy(new Workspace(ws), List.of(mount), List.of(), null, linked);
    }

    private void refused(String path) {
        List<java.util.function.Consumer<String>> calls = path.startsWith(mount.toString())
                ? List.of(files::read)
                : List.of(files::read, files::write, files::stage, files::delete);
        for (var call : calls) {
            var e = assertThrows(Workspace.PathException.class, () -> call.accept(path), path);
            assertTrue(e.getMessage().contains("hidden from the agent and from every process"), e.getMessage());
        }
        assertTrue(files.hidden(path), path);
    }

    private void open(String path) {
        assertDoesNotThrow(() -> files.read(path), path);
        assertFalse(files.hidden(path), path);
    }

    @Test
    void anEmptyListHidesNothing() {
        for (String p : List.of("cfg/dev.txt", "keysdir/in/a.txt", "pub.txt", "lnk/in/a.txt", mount + "/m.txt")) {
            open(p);
        }
        assertFalse(files.keepsFolder("cfg/dev.txt"));
        assertEquals(List.of(), linked.paths());
    }

    @Test
    void whatIsOnItIsHiddenFromEveryCall() {
        linked.add(ws.resolve("cfg/dev.txt"));
        linked.add(ws.resolve("keysdir"));
        linked.add(ws.resolve("target/plain.txt"));
        linked.add(mount.resolve("m.txt"));
        for (String p : List.of(
                "cfg/dev.txt",
                "./cfg//dev.txt",
                "cfg/../cfg/dev.txt",
                ws + "/cfg/dev.txt",
                "pub.txt",
                "keysdir",
                "keysdir/in/a.txt",
                "keysdir/new.txt",
                "lnk/in/a.txt",
                "target/plain.txt",
                mount + "/m.txt")) {
            refused(p);
        }
        for (String p : List.of("cfg", "cfg/other.txt", "keysdir2/a.txt", "target", mount + "/n.txt")) {
            open(p);
        }
        // The message doesn't say why: the agent needn't know which link it is.
        assertFalse(assertThrows(Workspace.PathException.class, () -> files.read("cfg/dev.txt"))
                .getMessage()
                .contains("link"));
    }

    /** A folder isn't refused for a file in it: staging leaves the file out, and deleting asks about each entry. */
    @Test
    void aFolderThatHoldsOne() {
        linked.add(ws.resolve("cfg/dev.txt"));
        assertDoesNotThrow(() -> files.stage("cfg"));
        assertDoesNotThrow(() -> files.delete("cfg"));
        assertFalse(files.keepsFolder("cfg"));
        assertFalse(files.keepsFolder("cfg/other.txt"));
        assertTrue(files.keepsFolder("cfg/dev.txt"));
    }

    /** A link on the list is refused by its own name also when it leads elsewhere by now. */
    @Test
    void aLinkOnItThatLeadsElsewhere() throws Exception {
        linked.add(ws.resolve("pub.txt"));
        linked.add(ws.resolve("cfg/dev.txt"));
        Files.delete(ws.resolve("pub.txt"));
        Files.createSymbolicLink(ws.resolve("pub.txt"), Path.of("cfg/other.txt"));
        refused("pub.txt");
        open("cfg/other.txt");
        Files.delete(ws.resolve("pub.txt"));
        refused("cfg/dev.txt");
    }

    @Test
    void namesCountInAnySpelling() {
        linked.add(ws.resolve("cfg/Stra\u00dfe.txt"));
        for (String p : List.of("cfg/STRASSE.txt", "CFG/stra\u00dfe.TXT")) {
            refused(p);
        }
    }

    /** Two files whose names differ only in case, on a disk that keeps them apart: both are given to the sandbox. */
    @Test
    void filesOfOneSpellingStayTwo() {
        linked.add(ws.resolve("a.txt"));
        linked.add(ws.resolve("A.txt"));
        linked.add(ws.resolve("A.txt"));
        assertEquals(Set.of(ws.resolve("a.txt"), ws.resolve("A.txt")), Set.copyOf(linked.paths()));
        assertEquals(2, linked.paths().size());
    }

    /** Asked while others add: once an entry was seen, it stays. */
    @Test
    void askedWhileOthersAdd() throws Exception {
        CountDownLatch go = new CountDownLatch(1);
        AtomicReference<Throwable> failed = new AtomicReference<>();
        List<Thread> all = new java.util.ArrayList<>();
        for (int t = 0; t < 4; t++) {
            int n = t;
            all.add(Thread.ofPlatform().start(() -> {
                try {
                    go.await();
                    for (int i = 0; i < 500; i++) {
                        Path mine = ws.resolve("d" + n + "/" + i);
                        linked.add(mine);
                        assertTrue(linked.holds(mine.resolve("in")));
                        assertTrue(linked.paths().contains(mine));
                    }
                } catch (Throwable e) {
                    failed.compareAndSet(null, e);
                }
            }));
        }
        go.countDown();
        for (Thread t : all) {
            t.join();
        }
        assertNull(failed.get());
        assertEquals(2000, linked.paths().size());
    }
}
