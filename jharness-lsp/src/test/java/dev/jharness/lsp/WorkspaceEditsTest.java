package dev.jharness.lsp;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.LanguageServerSettings;
import dev.jharness.events.Json;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 180 (D-229): a server's WorkspaceEdit becomes a plan of each file's text before and after, or is refused whole:
 * outside the workspace, through a link, a delete, a folder, an overwrite, a stale version or text, bad ranges, limits.
 */
class WorkspaceEditsTest {

    @TempDir
    Path tmp;

    Path ws;
    final Map<Path, LspServer.Sent> open = new HashMap<>();
    LanguageServerSettings.Edits limits = LanguageServerSettings.Edits.DEFAULTS;
    long deadline = Long.MAX_VALUE;

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        Files.writeString(ws.resolve("a.txt"), "one two\nthree two\n");
        Files.writeString(ws.resolve("b.txt"), "two\n");
    }

    private WorkspaceEdits.Plan plan(String json) throws WorkspaceEdits.Refused {
        return WorkspaceEdits.plan(
                Json.parse(json.replace("{ws}", ws.toUri().toString().replaceAll("/$", ""))),
                ws,
                open::get,
                limits,
                deadline == Long.MAX_VALUE
                        ? System.nanoTime() + Duration.ofMinutes(1).toNanos()
                        : deadline);
    }

    private static String edit(int l1, int c1, int l2, int c2, String text) {
        return "{\"range\": {\"start\": {\"line\": " + l1 + ", \"character\": " + c1 + "}, \"end\": {\"line\": " + l2
                + ", \"character\": " + c2 + "}}, \"newText\": \"" + text + "\"}";
    }

    private String refused(String json) {
        return assertThrows(WorkspaceEdits.Refused.class, () -> plan(json), json)
                .getMessage();
    }

    @Test
    void changesAndDocumentChangesBecomeAPlan() throws Exception {
        WorkspaceEdits.Plan p = plan("{\"changes\": {\"{ws}/a.txt\": [" + edit(0, 4, 0, 7, "2") + ", "
                + edit(1, 6, 1, 9, "2") + "], \"{ws}/b.txt\": [" + edit(0, 0, 0, 3, "2") + "]}}");
        assertEquals(2, p.changes().size());
        assertEquals(3, p.edits());
        assertEquals("one 2\nthree 2\n", p.changes().get(0).after());
        assertEquals("one two\nthree two\n", p.changes().get(0).before());
        assertEquals("2\n", p.changes().get(1).after());
        assertEquals("one two\nthree two\n", Files.readString(ws.resolve("a.txt")), "planning writes nothing");
        assertTrue(plan("null").empty());
        assertTrue(plan("{}").empty());
        assertTrue(
                plan("{\"changes\": {\"{ws}/a.txt\": [" + edit(0, 0, 0, 3, "one") + "]}}")
                        .empty(),
                "no change, no file");
    }

    @Test
    void createAndRenameAreFileOperations() throws Exception {
        WorkspaceEdits.Plan p = plan("{\"documentChanges\": [{\"kind\": \"create\", \"uri\": \"{ws}/new/c.txt\"},"
                + " {\"textDocument\": {\"uri\": \"{ws}/new/c.txt\", \"version\": null}, \"edits\": ["
                + edit(0, 0, 0, 0, "hi") + "]},"
                + " {\"kind\": \"rename\", \"oldUri\": \"{ws}/b.txt\", \"newUri\": \"{ws}/d.txt\"},"
                + " {\"textDocument\": {\"uri\": \"{ws}/d.txt\", \"version\": null}, \"edits\": ["
                + edit(0, 0, 0, 3, "four") + "]}]}");
        assertEquals(3, p.changes().size());
        WorkspaceEdits.FileChange c = p.changes().get(0);
        assertTrue(c.created());
        assertNull(c.before());
        assertEquals("hi", c.after());
        WorkspaceEdits.FileChange gone = p.changes().get(1);
        assertEquals(ws.resolve("b.txt"), gone.path());
        assertNull(gone.after());
        WorkspaceEdits.FileChange moved = p.changes().get(2);
        assertEquals(ws.resolve("b.txt"), moved.movedFrom());
        assertEquals("four\n", moved.after());
        assertFalse(moved.created());
        // An existing target is skipped with ignoreIfExists.
        assertTrue(
                plan("{\"documentChanges\": [{\"kind\": \"create\", \"uri\": \"{ws}/a.txt\", \"options\": {\"ignoreIfExists\": true}}]}")
                        .empty());
    }

    /** AC-02: every path must be a file in the workspace, not through a link; one bad path refuses the whole edit. */
    @Test
    void pathsOutsideTheWorkspaceOrThroughLinksAreRefused() throws Exception {
        Files.writeString(tmp.resolve("outside.txt"), "x\n");
        String good = "{\"textDocument\": {\"uri\": \"{ws}/a.txt\", \"version\": null}, \"edits\": ["
                + edit(0, 0, 0, 3, "ONE") + "]}";
        assertTrue(refused("{\"documentChanges\": [" + good + ", {\"textDocument\": {\"uri\": \""
                        + tmp.resolve("outside.txt").toUri() + "\", \"version\": null}, \"edits\": ["
                        + edit(0, 0, 0, 1, "y") + "]}]}")
                .contains("outside the workspace"));
        assertTrue(refused("{\"changes\": {\"{ws}/../outside.txt\": [" + edit(0, 0, 0, 1, "y") + "]}}")
                .contains("outside the workspace"));
        assertTrue(refused("{\"changes\": {\"untitled:x\": [" + edit(0, 0, 0, 1, "y") + "]}}")
                .contains("isn't a file: URI"));
        assertTrue(refused("{\"changes\": {\"{ws}\": [" + edit(0, 0, 0, 1, "y") + "]}}")
                .contains("outside the workspace"));
        Files.createSymbolicLink(ws.resolve("out"), tmp);
        assertTrue(refused("{\"changes\": {\"{ws}/out/outside.txt\": [" + edit(0, 0, 0, 1, "y") + "]}}")
                .contains("goes through a link"));
        Files.createSymbolicLink(ws.resolve("link.txt"), ws.resolve("a.txt"));
        assertTrue(refused("{\"changes\": {\"{ws}/link.txt\": [" + edit(0, 0, 0, 1, "y") + "]}}")
                .contains("is a link"));
        assertTrue(refused("{\"documentChanges\": [{\"kind\": \"create\", \"uri\": \"{ws}/out/new.txt\"}]}")
                .contains("goes through a link"));
        assertEquals("x\n", Files.readString(tmp.resolve("outside.txt")));
    }

    /** AC-02: deletes, folders, overwrites and unknown kinds refuse the whole edit. */
    @Test
    void deletesFoldersAndOverwritesAreRefused() throws Exception {
        Files.createDirectories(ws.resolve("dir"));
        assertTrue(refused("{\"documentChanges\": [{\"kind\": \"delete\", \"uri\": \"{ws}/a.txt\"}]}")
                .contains("doesn't let a server delete"));
        assertTrue(refused(
                        "{\"documentChanges\": [{\"kind\": \"rename\", \"oldUri\": \"{ws}/dir\", \"newUri\": \"{ws}/dir2\"}]}")
                .contains("a folder"));
        assertTrue(refused(
                        "{\"documentChanges\": [{\"kind\": \"create\", \"uri\": \"{ws}/a.txt\", \"options\": {\"overwrite\": true}}]}")
                .contains("never overwrites"));
        assertTrue(refused("{\"documentChanges\": [{\"kind\": \"create\", \"uri\": \"{ws}/a.txt\"}]}")
                .contains("already exists"));
        assertTrue(refused(
                        "{\"documentChanges\": [{\"kind\": \"rename\", \"oldUri\": \"{ws}/a.txt\", \"newUri\": \"{ws}/b.txt\", \"options\": {\"overwrite\": true}}]}")
                .contains("never overwrites"));
        assertTrue(refused(
                        "{\"documentChanges\": [{\"kind\": \"rename\", \"oldUri\": \"{ws}/a.txt\", \"newUri\": \"{ws}/b.txt\"}]}")
                .contains("already exists"));
        assertTrue(refused(
                        "{\"documentChanges\": [{\"kind\": \"rename\", \"oldUri\": \"{ws}/none.txt\", \"newUri\": \"{ws}/n2.txt\"}]}")
                .contains("doesn't exist"));
        assertTrue(refused("{\"documentChanges\": [{\"kind\": \"chmod\", \"uri\": \"{ws}/a.txt\"}]}")
                .contains("doesn't apply"));
        assertTrue(refused("{\"changes\": {\"{ws}/dir\": [" + edit(0, 0, 0, 0, "x") + "]}}")
                .contains("a folder"));
        assertTrue(refused("{\"changes\": {\"{ws}/none.txt\": [" + edit(0, 0, 0, 0, "x") + "]}}")
                .contains("doesn't exist"));
    }

    /** AC-03: an edit for another version or text than the server has from the host is stale. */
    @Test
    void staleVersionsAndTextAreRefused() throws Exception {
        Path a = ws.resolve("a.txt");
        open.put(a, new LspServer.Sent(3, Files.readString(a)));
        String e = "[" + edit(0, 0, 0, 3, "ONE") + "]";
        assertEquals(
                "ONE two\nthree two\n",
                plan("{\"documentChanges\": [{\"textDocument\": {\"uri\": \"{ws}/a.txt\", \"version\": 3}, \"edits\": "
                                + e + "}]}")
                        .changes()
                        .getFirst()
                        .after());
        assertTrue(refused(
                        "{\"documentChanges\": [{\"textDocument\": {\"uri\": \"{ws}/a.txt\", \"version\": 2}, \"edits\": "
                                + e + "}]}")
                .contains("version 2 of"));
        assertTrue(refused(
                        "{\"documentChanges\": [{\"textDocument\": {\"uri\": \"{ws}/b.txt\", \"version\": 1}, \"edits\": "
                                + e + "}]}")
                .contains("doesn't have open"));
        // The file changed on disk after the server got it: versioned or not, stale.
        Files.writeString(a, "changed\n");
        assertTrue(refused(
                        "{\"documentChanges\": [{\"textDocument\": {\"uri\": \"{ws}/a.txt\", \"version\": 3}, \"edits\": "
                                + e + "}]}")
                .contains("stale"));
        assertTrue(refused("{\"changes\": {\"{ws}/a.txt\": " + e + "}}").contains("stale"));
    }

    /** AC-03: positions past the text, overlapping edits and missing text are refused; a character past a line's end is its end. */
    @Test
    void rangesMustBeInsideTheTextAndNotOverlap() throws Exception {
        assertTrue(refused("{\"changes\": {\"{ws}/a.txt\": [" + edit(9, 0, 9, 1, "x") + "]}}")
                .contains("past the file's"));
        assertTrue(refused("{\"changes\": {\"{ws}/a.txt\": [" + edit(0, 0, 0, 5, "x") + ", " + edit(0, 3, 0, 7, "y")
                        + "]}}")
                .contains("overlapping"));
        assertTrue(refused("{\"changes\": {\"{ws}/a.txt\": [" + edit(0, 5, 0, 1, "x") + "]}}")
                .contains("ends before"));
        assertTrue(refused(
                        "{\"changes\": {\"{ws}/a.txt\": [{\"range\": {\"start\": {\"line\": 0, \"character\": 0}, \"end\": {\"line\": 0, \"character\": 0}}}]}}")
                .contains("without newText"));
        assertTrue(refused("{\"changes\": {\"{ws}/a.txt\": [" + edit(-1, 0, 0, 0, "x") + "]}}")
                .contains("bad position"));
        assertEquals(
                "one two!\nthree two\n",
                plan("{\"changes\": {\"{ws}/a.txt\": [" + edit(0, 99, 0, 99, "!") + "]}}")
                        .changes()
                        .getFirst()
                        .after());
        // Two inserts at one place keep their order; the end of the text is line count, character 0.
        assertEquals(
                "abone two\nthree two\nz",
                plan("{\"changes\": {\"{ws}/a.txt\": [" + edit(0, 0, 0, 0, "a") + ", " + edit(0, 0, 0, 0, "b") + ", "
                                + edit(2, 0, 2, 0, "z") + "]}}")
                        .changes()
                        .getFirst()
                        .after());
        Files.writeString(ws.resolve("crlf.txt"), "a\r\nbc\r\n");
        assertEquals(
                "a\r\nbX\r\n",
                plan("{\"changes\": {\"{ws}/crlf.txt\": [" + edit(1, 1, 1, 2, "X") + "]}}")
                        .changes()
                        .getFirst()
                        .after());
        // UTF-16 columns: the emoji is two code units.
        Files.writeString(ws.resolve("u.txt"), "😀x\n");
        assertEquals(
                "😀y\n",
                plan("{\"changes\": {\"{ws}/u.txt\": [" + edit(0, 2, 0, 3, "y") + "]}}")
                        .changes()
                        .getFirst()
                        .after());
        Files.write(ws.resolve("latin.txt"), new byte[] {(byte) 0xE9, '\n'});
        assertTrue(refused("{\"changes\": {\"{ws}/latin.txt\": [" + edit(0, 0, 0, 0, "x") + "]}}")
                .contains("isn't UTF-8"));
        assertArrayEquals(new byte[] {(byte) 0xE9, '\n'}, Files.readAllBytes(ws.resolve("latin.txt")));
    }

    /** AC-03: editFiles and editBytes cap an edit. */
    @Test
    void limitsCapAnEdit() throws Exception {
        limits = new LanguageServerSettings.Edits(2, 5000, 64 << 10, Duration.ofSeconds(5));
        StringBuilder many = new StringBuilder("{\"documentChanges\": [");
        for (int i = 0; i < 3; i++) {
            many.append(i == 0 ? "" : ", ")
                    .append("{\"kind\": \"create\", \"uri\": \"{ws}/n")
                    .append(i)
                    .append(".txt\"}");
        }
        assertTrue(refused(many + "]}").contains("touches 3 files; at most 2 (languageServers.NAME.editFiles)"));
        String big = "x".repeat(70 << 10);
        assertTrue(refused("{\"changes\": {\"{ws}/a.txt\": [" + edit(0, 0, 0, 0, big) + "]}}")
                .contains("editBytes"));
        Files.writeString(ws.resolve("huge.txt"), "y".repeat(65 << 10));
        assertTrue(refused("{\"changes\": {\"{ws}/huge.txt\": [" + edit(0, 0, 0, 0, "x") + "]}}")
                .contains("larger than"));
    }

    /**
     * Review F2: the number of changes is capped, not only the files, so many changes of one file are refused before any
     * work; many rewrites of a large file are refused by the text they would go through; and planning stops at its deadline.
     */
    @Test
    void manyChangesOfOneFileAreCapped() throws Exception {
        limits = new LanguageServerSettings.Edits(50, 100, 64 << 10, Duration.ofSeconds(5));
        String one = "{\"textDocument\": {\"uri\": \"{ws}/a.txt\", \"version\": null}, \"edits\": ["
                + edit(0, 0, 0, 0, "x") + "]}";
        assertTrue(
                refused("{\"documentChanges\": [" + String.join(", ", java.util.Collections.nCopies(101, one)) + "]}")
                        .contains("more than 100 changes (languageServers.NAME.editCount)"));
        StringBuilder edits = new StringBuilder();
        for (int i = 0; i < 101; i++) {
            edits.append(i == 0 ? "" : ", ").append(edit(0, 0, 0, 0, "x"));
        }
        assertTrue(
                refused("{\"changes\": {\"{ws}/a.txt\": [" + edits + "]}}").contains("editCount"),
                "text edits count too");
        assertEquals(
                50,
                plan("{\"documentChanges\": [" + String.join(", ", java.util.Collections.nCopies(50, one)) + "]}")
                        .edits());

        // A 60 KB file changed 9 times goes through over 8 times editBytes (64 KB) of text.
        limits = new LanguageServerSettings.Edits(50, 5000, 64 << 10, Duration.ofSeconds(5));
        Files.writeString(ws.resolve("big.txt"), "z".repeat(60 << 10));
        String big = "{\"textDocument\": {\"uri\": \"{ws}/big.txt\", \"version\": null}, \"edits\": ["
                + edit(0, 0, 0, 0, "x") + "]}";
        assertTrue(refused("{\"documentChanges\": [" + String.join(", ", java.util.Collections.nCopies(9, big)) + "]}")
                .contains("rewrites its files too often"));
        assertEquals(
                8,
                plan("{\"documentChanges\": [" + String.join(", ", java.util.Collections.nCopies(8, big)) + "]}")
                        .edits());

        deadline = System.nanoTime() - 1;
        assertTrue(refused("{\"documentChanges\": [" + one + "]}")
                .contains("took longer than languageServers.NAME.request"));
    }

    /**
     * Spec 180 re-review N3, R1: a FIFO (swapped in for a file) is refused without blocking; a read-only file is read, and
     * reading opens nothing for writing.
     */
    @Test
    void aFifoIsRefusedWithoutBlockingAndReadOnlyFilesAreRead() throws Exception {
        Path fifo = ws.resolve("pipe.txt");
        assertEquals(0, new ProcessBuilder("mkfifo", fifo.toString()).start().waitFor());
        assertTimeoutPreemptively(
                Duration.ofSeconds(10),
                () -> assertThrows(WorkspaceEdits.Refused.class, () -> WorkspaceEdits.read(ws, fifo, 1 << 20)));
        Path ro = ws.resolve("ro.txt");
        Files.writeString(ro, "x\n");
        assertTrue(ro.toFile().setWritable(false));
        assertEquals("x\n", WorkspaceEdits.read(ws, ro, 1 << 20));
    }

    /**
     * #325 review F1: a server's {@code file:} URI with a byte that isn't valid text ({@code %E9}) names its own file;
     * planning never reads the decoy its decoded string names instead.
     */
    @Test
    void aUriWithABadByteIsNeverReadAsAnotherFile() throws Exception {
        Path a = Path.of(new java.net.URI(ws.toUri() + "%E9.txt"));
        try {
            Files.writeString(a, "real\n");
        } catch (java.nio.file.FileSystemException e) {
            // macOS (APFS) takes only valid UTF-8 names ("Illegal byte sequence"), so no such file can exist there.
            org.junit.jupiter.api.Assumptions.assumeTrue(false, "this file system refuses the name: " + e.getMessage());
        }
        Path decoy = ws.resolve(a.getFileName().toString());
        assertNotEquals(a, decoy);
        Files.writeString(decoy, "decoy\n");
        String got;
        try {
            got = WorkspaceEdits.read(ws, a, 1 << 20);
        } catch (WorkspaceEdits.Refused refused) {
            got = null;
        }
        assertNotEquals("decoy\n", got);
    }

    /** Spec 180 re-review S1: a folder on the way swapped for a link is refused, never read through. */
    @Test
    void aFolderSwappedForALinkIsNotReadThrough() throws Exception {
        Path outside = Files.createDirectories(tmp.resolve("outside"));
        Files.writeString(outside.resolve("secret.txt"), "outside\n");
        Files.createDirectories(ws.resolve("sub"));
        Files.writeString(ws.resolve("sub/secret.txt"), "inside\n");
        assertEquals("inside\n", WorkspaceEdits.read(ws, ws.resolve("sub/secret.txt"), 1 << 20));
        Files.delete(ws.resolve("sub/secret.txt"));
        Files.delete(ws.resolve("sub"));
        Files.createSymbolicLink(ws.resolve("sub"), outside);
        assertThrows(
                WorkspaceEdits.Refused.class, () -> WorkspaceEdits.read(ws, ws.resolve("sub/secret.txt"), 1 << 20));
        assertNull(WorkspaceEdits.read(ws, ws.resolve("none/x.txt"), 1 << 20));
    }

    private static Path mkfifo(Path p) throws Exception {
        assertEquals(0, new ProcessBuilder("mkfifo", p.toString()).start().waitFor());
        return p;
    }

    /**
     * Spec 180 re-review A1, A2, spec 203: a FIFO swapped in after the plain-file check, right before the read's own open
     * through the folders, is refused at once (not after a wait), and the next read works.
     */
    @Test
    void aFifoSwappedInRightBeforeTheOpenIsRefusedInTime() throws Exception {
        Files.createDirectories(ws.resolve("sub"));
        Path f = ws.resolve("sub/a.txt");
        Files.writeString(f, "x\n");
        Path fifo = mkfifo(tmp.resolve("pipe"));
        assertTimeoutPreemptively(
                Duration.ofSeconds(3),
                () -> assertTrue(assertThrows(
                                WorkspaceEdits.Refused.class,
                                () -> WorkspaceEdits.read(ws, f, 1 << 20, () -> {
                                    try {
                                        Files.move(
                                                fifo,
                                                f,
                                                java.nio.file.StandardCopyOption.REPLACE_EXISTING,
                                                java.nio.file.StandardCopyOption.ATOMIC_MOVE);
                                    } catch (java.io.IOException e) {
                                        throw new java.io.UncheckedIOException(e);
                                    }
                                }))
                        .getMessage()
                        .contains("a FIFO")));
        Files.delete(f);
        Files.writeString(f, "y\n");
        assertTimeoutPreemptively(
                Duration.ofSeconds(10), () -> assertEquals("y\n", WorkspaceEdits.read(ws, f, 1 << 20)));
    }

    /**
     * Re-review A2, spec 203: a file swapped between a plain file and a FIFO by renames as fast as it goes, while it is
     * read: every read ends at once (with the text or refused), until one meets the FIFO at its open.
     */
    @Test
    void readsRacedWithAFifoNeverHang() throws Exception {
        Path stage = Files.createDirectories(tmp.resolve("stage"));
        Path plain = stage.resolve("plain");
        Files.writeString(plain, "hello\n");
        Path fifo = mkfifo(stage.resolve("fifo"));
        Path f = ws.resolve("f.txt");
        Files.writeString(f, "hello\n");
        var stop = new java.util.concurrent.atomic.AtomicBoolean();
        Thread swapper = Thread.ofPlatform().daemon().start(() -> {
            for (int i = 0; !stop.get(); i++) {
                try {
                    Path t = stage.resolve("t" + i);
                    Files.createLink(t, i % 2 == 0 ? plain : fifo);
                    Files.move(
                            t,
                            f,
                            java.nio.file.StandardCopyOption.REPLACE_EXISTING,
                            java.nio.file.StandardCopyOption.ATOMIC_MOVE);
                } catch (java.io.IOException e) {
                    // Raced with itself; the next round swaps again.
                }
            }
        });
        try {
            assertTimeoutPreemptively(Duration.ofSeconds(60), () -> {
                long end = System.nanoTime() + Duration.ofSeconds(20).toNanos();
                for (int n = 0; n < 20_000 && System.nanoTime() < end; n++) {
                    long t0 = System.nanoTime();
                    String why;
                    try {
                        assertEquals("hello\n", WorkspaceEdits.read(ws, f, 1 << 20));
                        why = "";
                    } catch (WorkspaceEdits.Refused r) {
                        why = r.getMessage();
                    }
                    assertTrue(
                            System.nanoTime() - t0 < Duration.ofSeconds(2).toNanos(), "read " + n + " took too long");
                    if (why.contains("a FIFO now")) {
                        return;
                    }
                }
            });
        } finally {
            stop.set(true);
            swapper.join();
        }
    }

    /** Spec 225: gopls's version 0 for a file that isn't open counts as LSP's null, unless the text may be older. */
    @Test
    void versionZeroOfAFileThatIsntOpenIsTheTextOnDisk() throws Exception {
        String zero = "{\"documentChanges\": [{\"textDocument\": {\"uri\": \""
                + ws.resolve("b.txt").toUri() + "\", \"version\": 0}, \"edits\": [" + edit(0, 0, 0, 3, "2") + "]}]}";
        long later = System.nanoTime() + Duration.ofMinutes(1).toNanos();
        WorkspaceEdits.Plan p = WorkspaceEdits.plan(Json.parse(zero), ws, open::get, f -> false, limits, later);
        assertEquals("2\n", p.changes().getFirst().after());
        String old = assertThrows(
                        WorkspaceEdits.Refused.class,
                        () -> WorkspaceEdits.plan(Json.parse(zero), ws, open::get, f -> true, limits, later))
                .getMessage();
        assertTrue(old.contains("may be for an older text"), old);
        // Open in the server, 0 is a version the host never gave: stale as before.
        open.put(ws.resolve("b.txt"), new LspServer.Sent(1, "two\n"));
        String open0 = assertThrows(
                        WorkspaceEdits.Refused.class,
                        () -> WorkspaceEdits.plan(Json.parse(zero), ws, open::get, f -> false, limits, later))
                .getMessage();
        assertTrue(open0.contains("version 0 of") && open0.contains("has version 1"), open0);
        // A file the same edit creates has no older text.
        String created = "{\"documentChanges\": [{\"kind\": \"create\", \"uri\": \""
                + ws.resolve("n.txt").toUri()
                + "\"}, {\"textDocument\": {\"uri\": \"" + ws.resolve("n.txt").toUri()
                + "\", \"version\": 0}, \"edits\": [" + edit(0, 0, 0, 0, "hi") + "]}]}";
        assertEquals(
                "hi",
                WorkspaceEdits.plan(Json.parse(created), ws, open::get, f -> true, limits, later)
                        .changes()
                        .getFirst()
                        .after());
    }

    /**
     * Spec 225: a file that is open in the server when its older texts are looked for and closed right after hasn't been
     * looked at: version 0 isn't taken as the text on disk for it.
     */
    @Test
    void versionZeroOfAFileClosedMeanwhileIsRefused() throws Exception {
        String zero = "{\"documentChanges\": [{\"textDocument\": {\"uri\": \""
                + ws.resolve("b.txt").toUri() + "\", \"version\": 0}, \"edits\": [" + edit(0, 0, 0, 3, "2") + "]}]}";
        long later = System.nanoTime() + Duration.ofMinutes(1).toNanos();
        AtomicInteger asked = new AtomicInteger();
        String why = assertThrows(
                        WorkspaceEdits.Refused.class,
                        () -> WorkspaceEdits.plan(
                                Json.parse(zero),
                                ws,
                                p -> asked.getAndIncrement() == 0 ? new LspServer.Sent(1, "two\n") : null,
                                p -> true,
                                limits,
                                later))
                .getMessage();
        assertTrue(why.contains("b.txt") && why.contains("ask again"), why);
    }

    /** Spec 230: a server's edit names no file by a path that starts with a name the system reserves. */
    @Test
    @org.junit.jupiter.api.condition.EnabledOnOs(org.junit.jupiter.api.condition.OS.MAC)
    void aFileByAReservedNameIsRefused(@org.junit.jupiter.api.io.TempDir java.nio.file.Path t) throws Exception {
        java.nio.file.Path f = java.nio.file.Files.writeString(t.toRealPath().resolve("a.txt"), "x");
        for (java.nio.file.Path alias : dev.jharness.events.OtherNames.of(f)) {
            assertThrows(
                    WorkspaceEdits.Refused.class,
                    () -> WorkspaceEdits.path(
                            com.fasterxml.jackson.databind.node.TextNode.valueOf("file://" + alias),
                            java.nio.file.Path.of("/")),
                    alias + "");
        }
    }
}
