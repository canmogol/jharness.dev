package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class CheckpointsTest {

    @TempDir
    Path tmp;

    Path ws;
    Path root;
    Checkpoints cp;
    final List<Event> events = new ArrayList<>();

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws"));
        EventBus bus = new EventBus("s-cp");
        bus.subscribe(events::add);
        root = Checkpoints.rootFor(tmp.resolve("home"), ws, "s-cp");
        cp = new Checkpoints(root, ws, bus, () -> Origin.main(1));
    }

    /** What HostApi does around a write. */
    private void agentWrites(int turn, String name, String content) throws Exception {
        Path f = ws.resolve(name);
        cp.beforeChange(turn, f, name);
        Files.writeString(f, content);
        cp.afterChange(turn, f);
    }

    private java.util.Map<Path, String> stamps(String... names) {
        java.util.Map<Path, String> m = new java.util.LinkedHashMap<>();
        for (String n : names) {
            m.put(ws.resolve(n), Checkpoints.stamp(ws.resolve(n)));
        }
        return m;
    }

    private long copies() throws Exception {
        try (var w = Files.walk(root)) {
            return w.filter(p -> p.getParent().endsWith("blobs")).count();
        }
    }

    /** What git does to a file: another one takes its place. */
    private void replaced(String name, String text) throws Exception {
        Files.delete(ws.resolve(name));
        Files.writeString(ws.resolve(name), text);
    }

    /** Another text of the same length in the same file: neither its identity nor its size shows it. */
    private void inPlace(String name, String text, boolean timeBack) throws Exception {
        Path f = ws.resolve(name);
        var time = Files.getLastModifiedTime(f);
        assertEquals(Files.size(f), text.length(), name);
        Thread.sleep(20); // real time: a file system may count time in steps of some milliseconds
        Files.writeString(f, text);
        if (timeBack) {
            // Only the time of the change itself still shows it.
            Files.setLastModifiedTime(f, time);
        }
    }

    /**
     * Spec 234: after an interrupt the files git changed aren't read until something needs it; then the outcome is the same,
     * and one that changed meanwhile isn't taken for what git left.
     */
    @Test
    void afterAnInterruptFilesAreReadOnlyWhenNeeded() throws Exception {
        for (boolean interrupt : new boolean[] {false, true}) {
            for (boolean later : new boolean[] {false, true}) {
                for (boolean timeBack : new boolean[] {false, true}) {
                    settles(interrupt, later, timeBack);
                }
            }
        }
    }

    private void settles(boolean interrupt, boolean later, boolean timeBack) throws Exception {
        String what = interrupt + " " + later + " " + timeBack;
        Files.writeString(ws.resolve("same.txt"), "same");
        Files.writeString(ws.resolve("git.txt"), "mine");
        Files.writeString(ws.resolve("place.txt"), "mine");
        Files.deleteIfExists(ws.resolve("back.txt"));
        long had = Files.isDirectory(root) ? copies() : 0; // an undo leaves its copies
        var before = stamps("same.txt", "git.txt", "place.txt", "back.txt");
        before.keySet().forEach(p -> cp.beforeChange(1, p, p.getFileName().toString()));
        replaced("git.txt", "git's");
        inPlace("place.txt", "gits", timeBack);
        Files.writeString(ws.resolve("back.txt"), "git's");
        if (interrupt) {
            Thread.currentThread().interrupt();
        }
        List<String> changed = cp.settle(1, before, before.keySet());
        assertEquals(interrupt, Thread.interrupted(), what);
        assertEquals(List.of("git.txt", "place.txt", "back.txt"), changed, what);
        assertEquals(had + 2, copies(), "the file that stayed needs none: " + what);
        if (later) {
            inPlace("git.txt", "user!", timeBack);
            Checkpoints.Restore r = cp.restore(0, false);
            assertFalse(r.done(), what);
            assertEquals(List.of("git.txt"), r.conflicts(), what);
            assertEquals("user!", Files.readString(ws.resolve("git.txt")), what);
            assertTrue(cp.restore(0, true).done(), what);
        } else {
            Checkpoints.Restore r = cp.restore(0, false);
            assertTrue(r.done(), what + ": " + r.message());
            assertEquals(List.of("git.txt", "place.txt", "back.txt"), r.restored(), what);
        }
        assertEquals("mine", Files.readString(ws.resolve("git.txt")), what);
        assertEquals("mine", Files.readString(ws.resolve("place.txt")), what);
        assertFalse(Files.exists(ws.resolve("back.txt")), what);
    }

    /** Spec 234: a file whose save fails isn't changed then, so nothing of it stays, not even when only the list failed. */
    @Test
    void aSaveThatFailsAtItsListLeavesNothing() throws Exception {
        Files.writeString(ws.resolve("a.txt"), "v0");
        Files.writeString(ws.resolve("b.txt"), "b");
        for (boolean first : new boolean[] {true, false}) {
            int turn = first ? 1 : 2;
            if (!first) {
                agentWrites(turn, "a.txt", "v1");
            }
            long had = first ? 0 : copies();
            Path list = root.resolve(turn + "/manifest.json");
            Files.deleteIfExists(list);
            Files.createDirectories(list.resolve("in the way"));
            assertThrows(java.io.UncheckedIOException.class, () -> cp.beforeChange(turn, ws.resolve("b.txt"), "b.txt"));
            assertEquals(had, copies());
            assertEquals(first ? List.of() : List.of(2), cp.turns());
            Files.delete(list.resolve("in the way"));
            Files.delete(list);
        }
        // Their own edit of the file isn't the undo's business.
        Files.writeString(ws.resolve("b.txt"), "mine");
        Checkpoints.Restore r = cp.restore(0, false);
        assertTrue(r.done(), r.message());
        assertEquals(List.of("a.txt"), r.restored());
        assertEquals("mine", Files.readString(ws.resolve("b.txt")));
    }

    /** Spec 234: an interrupted save drops its own copies only; what the turn had stays, and can be undone. */
    @Test
    void whatWasSavedForNothingIsDropped() throws Exception {
        Files.writeString(ws.resolve("a.txt"), "v0");
        Files.writeString(ws.resolve("b.txt"), "b");
        agentWrites(1, "a.txt", "v1");
        assertFalse(cp.beforeChange(1, ws.resolve("a.txt"), "a.txt"));
        assertTrue(cp.beforeChange(1, ws.resolve("b.txt"), "b.txt"));
        assertEquals(2, copies());
        cp.unchanged(1, List.of(ws.resolve("a.txt"), ws.resolve("b.txt")), List.of(ws.resolve("b.txt")));
        assertEquals(1, copies());
        assertEquals(1, Checkpoints.manifest(root, 1).get("files").size());
        Checkpoints.Restore r = cp.restore(0, false);
        assertTrue(r.done(), r.message());
        assertEquals(List.of("a.txt"), r.restored());
        assertEquals("v0", Files.readString(ws.resolve("a.txt")));
        cp.beforeChange(2, ws.resolve("b.txt"), "b.txt");
        cp.unchanged(2, List.of(ws.resolve("b.txt")), List.of(ws.resolve("b.txt")));
        assertEquals(List.of(), cp.turns(), "a turn without entries is none");
    }

    @Test
    void undoRestoresTheLastTurnAndRemovesCreatedFiles() throws Exception {
        Files.writeString(ws.resolve("a.txt"), "v0");
        agentWrites(1, "a.txt", "v1");
        agentWrites(2, "a.txt", "v2");
        agentWrites(2, "a.txt", "v2b");
        agentWrites(2, "new.txt", "created");
        Checkpoints.Restore r = cp.restore(1, false);
        assertTrue(r.done(), r.message());
        assertEquals(List.of("a.txt", "new.txt"), r.restored());
        assertEquals("v1", Files.readString(ws.resolve("a.txt")));
        assertFalse(Files.exists(ws.resolve("new.txt")));
        assertEquals(List.of(1), cp.turns());
        assertTrue(events.stream().anyMatch(e -> e.type().equals("checkpoint.restored")));
    }

    @Test
    void rewindRestoresSeveralTurns() throws Exception {
        Files.writeString(ws.resolve("a.txt"), "v0");
        agentWrites(1, "a.txt", "v1");
        agentWrites(2, "b.txt", "b");
        agentWrites(3, "a.txt", "v3");
        Checkpoints.Restore r = cp.restore(0, false);
        assertTrue(r.done());
        assertEquals(List.of(1, 2, 3), r.turns());
        assertEquals("v0", Files.readString(ws.resolve("a.txt")));
        assertFalse(Files.exists(ws.resolve("b.txt")));
        assertEquals("Nothing to undo.", cp.restore(0, false).message());
    }

    @Test
    void userEditsBlockUndoUnlessForced() throws Exception {
        Files.writeString(ws.resolve("a.txt"), "v0");
        agentWrites(1, "a.txt", "v1");
        Files.writeString(ws.resolve("a.txt"), "user edit");
        Checkpoints.Restore r = cp.restore(0, false);
        assertFalse(r.done());
        assertEquals(List.of("a.txt"), r.conflicts());
        assertTrue(r.message().contains("--force"));
        assertEquals("user edit", Files.readString(ws.resolve("a.txt")), "nothing changed");
        assertTrue(cp.restore(0, true).done());
        assertEquals("v0", Files.readString(ws.resolve("a.txt")));
    }

    @Test
    void gitIsNotUndoneAndSaysSo() throws Exception {
        agentWrites(1, "a.txt", "x");
        cp.touchedGit(1, "commit");
        Checkpoints.Restore r = cp.restore(0, false);
        assertTrue(
                r.message().contains("Git state was not undone") && r.message().contains("commit"), r.message());
    }

    @Test
    void largeFilesAreReportedNotSaved() throws Exception {
        Path big = ws.resolve("big.bin");
        Files.write(big, new byte[(int) Checkpoints.MAX_BYTES + 1]);
        cp.beforeChange(1, big, "big.bin");
        Files.writeString(big, "small now");
        cp.afterChange(1, big);
        Checkpoints.Restore r = cp.restore(0, false);
        assertEquals(List.of("big.bin"), r.notRestorable());
        assertTrue(r.message().contains("over 10 MB"));
    }

    @Test
    void storageIsPrivateAndDiffShowsTheTurn() throws Exception {
        Files.writeString(ws.resolve("a.txt"), "one\ntwo\n");
        agentWrites(1, "a.txt", "one\nTWO\n");
        assertEquals("rwx------", PosixFilePermissions.toString(Files.getPosixFilePermissions(root.resolve("1"))));
        assertEquals(
                "rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(root.resolve("1/blobs/1"))));
        assertEquals(
                "rw-------",
                PosixFilePermissions.toString(Files.getPosixFilePermissions(root.resolve("1/manifest.json"))));
        assertEquals(
                "a.txt",
                Checkpoints.manifest(root, 1).get("files").get(0).get("path").asText());
        String d = cp.diff(1);
        assertTrue(d.contains("-two") && d.contains("+TWO") && d.contains("a/a.txt"), d);
    }

    /** An image or an old text file has no diff, and a file without one never ends {@code /diff} for the others. */
    @Test
    void aFileThatHasNoDiffIsNamedAndTheOthersAreShown() throws Exception {
        byte[] image = {(byte) 0x89, 'P', 'N', 'G', 0, (byte) 0xff, (byte) 0xfe};
        byte[] latin = {'c', 'a', 'f', (byte) 0xe9, '\n'};
        for (String n : List.of("gone.png", "changed.png", "same.png")) {
            Files.write(ws.resolve(n), image);
        }
        Files.write(ws.resolve("latin.txt"), latin);
        Files.writeString(ws.resolve("lost.txt"), "text\n");
        Files.writeString(ws.resolve("shut.txt"), "text\n");
        for (String n :
                List.of("gone.png", "changed.png", "same.png", "latin.txt", "lost.txt", "new.png", "shut.txt")) {
            cp.beforeChange(1, ws.resolve(n), n);
        }
        Files.delete(ws.resolve("gone.png"));
        Files.write(ws.resolve("changed.png"), latin);
        Files.writeString(ws.resolve("latin.txt"), "caf\u00e9\n");
        Files.writeString(ws.resolve("lost.txt"), "other\n");
        Files.write(ws.resolve("new.png"), image);
        for (String n :
                List.of("gone.png", "changed.png", "same.png", "latin.txt", "lost.txt", "new.png", "shut.txt")) {
            cp.afterChange(1, ws.resolve(n));
        }
        agentWrites(1, "brief.txt", "text\n");
        cp.beforeChange(1, ws.resolve("brief.txt"), "brief.txt");
        Files.delete(ws.resolve("brief.txt"));
        cp.afterChange(1, ws.resolve("brief.txt"));
        agentWrites(1, "grown.txt", "text\n");
        try (var f = new java.io.RandomAccessFile(ws.resolve("grown.txt").toFile(), "rw")) {
            f.setLength(Checkpoints.MAX_BYTES + 1);
        }
        agentWrites(1, "z.txt", "last\n");
        Files.delete(root.resolve("1/blobs").resolve(blobOf("lost.txt")));
        Files.setPosixFilePermissions(ws.resolve("shut.txt"), java.util.Set.of());

        String d = cp.diff(1);
        assertTrue(d.contains("gone.png: deleted, not UTF-8 text, no diff\n"), d);
        assertTrue(d.contains("changed.png: not UTF-8 text, no diff\n"), d);
        assertTrue(d.contains("latin.txt: not UTF-8 text, no diff\n"), d);
        assertTrue(d.contains("new.png: new, not UTF-8 text, no diff\n"), d);
        assertTrue(d.contains("lost.txt: its saved copy can't be read, no diff\n"), d);
        assertTrue(d.contains("grown.txt: over 10 MB now, no diff\n"), d);
        assertFalse(d.contains("same.png") || d.contains("brief.txt"), d);
        assertTrue(d.contains("+last"), d);
        if (!Files.isReadable(ws.resolve("shut.txt"))) { // root reads it anyway
            assertTrue(d.contains("shut.txt: "), d);
        }
    }

    /** A folder that can't be written holds up its own files only; the turn stays, and a second try finishes it. */
    @Test
    void aFileThatCantBeWrittenKeepsTheTurnAndTheOthersGoBack() throws Exception {
        Path dir = Files.createDirectories(ws.resolve("dir"));
        for (String n : List.of("dir/in.txt", "one.txt", "two.txt")) {
            Files.writeString(ws.resolve(n), "old");
            agentWrites(1, n, "new");
        }
        Files.setPosixFilePermissions(dir, PosixFilePermissions.fromString("r-xr-xr-x"));
        try {
            org.junit.jupiter.api.Assumptions.assumeFalse(Files.isWritable(dir), "root writes it anyway");
            Checkpoints.Restore r = cp.restore(0, false);
            assertFalse(r.done(), r.message());
            assertEquals(List.of("one.txt", "two.txt"), r.restored(), r.message());
            assertEquals(List.of("dir/in.txt"), r.again(), r.message());
            assertTrue(r.message().contains("dir/in.txt couldn't be put back (permission denied)"), r.message());
            assertEquals("new", Files.readString(ws.resolve("dir/in.txt")));
        } finally {
            Files.setPosixFilePermissions(dir, PosixFilePermissions.fromString("rwxr-xr-x"));
        }
        Checkpoints.Restore r = cp.restore(0, false);
        assertTrue(r.done(), r.message());
        assertEquals("old", Files.readString(ws.resolve("dir/in.txt")));
    }

    /** A move is undone old place first: when that can't be written, the file stays where the agent put it. */
    @Test
    void aMovedFileIsNeverInNeitherPlace() throws Exception {
        Path old = Files.createDirectories(ws.resolve("old"));
        Files.writeString(old.resolve("notes.txt"), "text");
        for (String n : List.of("notes.txt", "old/notes.txt")) {
            cp.beforeChange(1, ws.resolve(n), n);
        }
        Files.move(old.resolve("notes.txt"), ws.resolve("notes.txt"));
        for (String n : List.of("notes.txt", "old/notes.txt")) {
            cp.afterChange(1, ws.resolve(n));
        }
        Files.setPosixFilePermissions(old, PosixFilePermissions.fromString("r-xr-xr-x"));
        try {
            org.junit.jupiter.api.Assumptions.assumeFalse(Files.isWritable(old), "root writes it anyway");
            for (boolean force : List.of(false, true)) {
                Checkpoints.Restore r = cp.restore(0, force);
                assertFalse(r.done(), r.message());
                assertEquals(List.of("notes.txt", "old/notes.txt"), r.again(), r.message());
                assertTrue(
                        r.message()
                                .contains("old/notes.txt couldn't be put back (permission denied); it isn't there now"),
                        r.message());
                assertTrue(
                        r.message().contains("Left as it is until the other files are back: notes.txt."), r.message());
                assertEquals("text", Files.readString(ws.resolve("notes.txt")));
            }
        } finally {
            Files.setPosixFilePermissions(old, PosixFilePermissions.fromString("rwxr-xr-x"));
        }
        assertTrue(cp.restore(0, false).done());
        assertEquals("text", Files.readString(old.resolve("notes.txt")));
        assertFalse(Files.exists(ws.resolve("notes.txt")));
    }

    /** The same when something stands at the old name; a new file that holds another text goes. */
    @Test
    void aMovedFileStaysWhenItsOldNameIsTaken() throws Exception {
        Files.writeString(ws.resolve("notes.txt"), "text");
        for (String n : List.of("notes.txt", "moved.txt")) {
            cp.beforeChange(1, ws.resolve(n), n);
        }
        Files.move(ws.resolve("notes.txt"), ws.resolve("moved.txt"));
        for (String n : List.of("notes.txt", "moved.txt")) {
            cp.afterChange(1, ws.resolve(n));
        }
        agentWrites(1, "new.txt", "created");
        Files.createDirectories(ws.resolve("notes.txt"));
        Checkpoints.Restore r = cp.restore(0, true);
        assertFalse(r.done(), r.message());
        assertEquals(List.of("notes.txt", "moved.txt"), r.again(), r.message());
        assertEquals("text", Files.readString(ws.resolve("moved.txt")));
        assertFalse(Files.exists(ws.resolve("new.txt")));
        Files.delete(ws.resolve("notes.txt"));
        assertTrue(cp.restore(0, false).done());
        assertEquals("text", Files.readString(ws.resolve("notes.txt")));
        assertFalse(Files.exists(ws.resolve("moved.txt")));
    }

    /** What can't be read stops an undo before anything is written, with the file's name, and the turn stays. */
    @Test
    void aFileOrCopyThatCantBeReadStopsTheUndoBeforeItWrites() throws Exception {
        for (String n : List.of("a.txt", "b.txt")) {
            Files.writeString(ws.resolve(n), "old");
            agentWrites(1, n, "new");
        }
        Files.setPosixFilePermissions(ws.resolve("b.txt"), java.util.Set.of());
        if (!Files.isReadable(ws.resolve("b.txt"))) { // root reads it anyway
            for (boolean force : List.of(false, true)) {
                String said = assertThrows(IllegalStateException.class, () -> cp.restore(0, force))
                        .getMessage();
                assertTrue(said.startsWith("Nothing was undone: b.txt, or its saved copy, can't be read."), said);
                assertEquals("new", Files.readString(ws.resolve("a.txt")));
            }
        }
        Files.setPosixFilePermissions(ws.resolve("b.txt"), PosixFilePermissions.fromString("rw-r--r--"));
        Path blob = root.resolve("1/blobs").resolve(blobOf("b.txt"));
        byte[] copy = Files.readAllBytes(blob);
        Files.delete(blob);
        String said = assertThrows(IllegalStateException.class, () -> cp.restore(0, false))
                .getMessage();
        assertTrue(said.startsWith("Nothing was undone: b.txt, or its saved copy, can't be read."), said);
        assertEquals("new", Files.readString(ws.resolve("a.txt")));
        Files.write(blob, copy);
        assertTrue(cp.restore(0, false).done());
        assertEquals("old", Files.readString(ws.resolve("a.txt")));
        assertEquals("old", Files.readString(ws.resolve("b.txt")));
    }

    private String blobOf(String name) throws Exception {
        for (var f : Checkpoints.manifest(root, 1).get("files")) {
            if (f.get("path").asText().equals(name)) {
                return f.get("blob").asText();
            }
        }
        throw new AssertionError(name);
    }

    /**
     * Spec 180 re-review S1: a file the agent wrote, swapped for a link to an outside file with the same text, hashes as
     * a link, not as the outside file; /undo sees a conflict, and even forced never writes through the link.
     */
    @Test
    void aLinkInPlaceOfAWrittenFileIsAConflictAndUndoNeverWritesThroughIt() throws Exception {
        Path outside = Files.createDirectories(tmp.resolve("outside")).resolve("dotfile");
        Files.writeString(ws.resolve("a.txt"), "v0");
        agentWrites(1, "a.txt", "v1");
        Files.writeString(outside, "v1");
        Files.delete(ws.resolve("a.txt"));
        Files.createSymbolicLink(ws.resolve("a.txt"), outside);
        Checkpoints.Restore r = cp.restore(0, false);
        assertFalse(r.done(), "the link is a change since the agent wrote: " + r.message());
        assertEquals(List.of("a.txt"), r.conflicts());
        r = cp.restore(0, true);
        assertEquals("v1", Files.readString(outside), "never written through the link");
        assertTrue(Files.isSymbolicLink(ws.resolve("a.txt")));
        assertFalse(r.restored().contains("a.txt"), r.message());
        assertTrue(r.again().contains("a.txt"), "H2: not restored, so the turn is kept: " + r.message());
        assertEquals(List.of(1), cp.turns());
        // I1: the link is the user's to move; a rerun alone gives the same result.
        assertTrue(
                r.message().contains("a.txt: move away the link now at a.txt")
                        && !r.message().contains("over 10 MB"),
                r.message());
    }

    /**
     * S1, re-review A5: a created file swapped for a link: a forced /undo leaves the link and its target as they are (it
     * isn't the file the agent created), and names it as not restorable, saying why.
     */
    @Test
    void undoOfACreatedFileSwappedForALinkLeavesTheTarget() throws Exception {
        Path outside = Files.createDirectories(tmp.resolve("outside")).resolve("keep");
        Files.writeString(outside, "keep");
        agentWrites(1, "new.txt", "created");
        Files.delete(ws.resolve("new.txt"));
        Files.createSymbolicLink(ws.resolve("new.txt"), outside);
        Checkpoints.Restore r = cp.restore(0, true);
        assertEquals("keep", Files.readString(outside));
        assertTrue(Files.isSymbolicLink(ws.resolve("new.txt")), "the link is left: " + r.message());
        assertFalse(r.restored().contains("new.txt"), r.message());
        assertEquals(List.of("new.txt"), r.again(), "H2: kept: " + r.message());
        assertTrue(
                r.message().contains("new.txt: move away the link now at new.txt")
                        && !r.message().contains("over 10 MB"),
                r.message());
    }

    /**
     * Re-review A4: a file the agent wrote that has a second name (a hard link, here outside) is restored by replacing
     * this name only: the other name keeps its text, and the message says so.
     */
    @Test
    void undoRestoresAFileWithASecondNameWithoutWritingTheOther() throws Exception {
        Path other = Files.createDirectories(tmp.resolve("outside")).resolve("other");
        Files.writeString(ws.resolve("a.txt"), "v0");
        agentWrites(1, "a.txt", "v1");
        Files.createLink(other, ws.resolve("a.txt"));
        Checkpoints.Restore r = cp.restore(0, false);
        assertTrue(r.done(), r.message());
        assertEquals(List.of("a.txt"), r.restored(), r.message());
        assertEquals(List.of(), r.notRestorable(), r.message());
        assertEquals("v0", Files.readString(ws.resolve("a.txt")));
        assertEquals("v1", Files.readString(other), "the other name isn't written");
        assertTrue(r.message().contains("hard link"), r.message());
    }

    /**
     * Spec 180 re-review C1: a build step leaves a FIFO where the folder of 20 checkpointed files was. /diff and a forced
     * /undo refuse those files from the folder's type, at once, and an unrelated file is still checkpointed and written
     * afterwards (no opener is parked, so no slot is lost).
     */
    @Test
    void aFifoAtAFolderNameCostsNothingAndOtherFilesStillWork() throws Exception {
        Path src = Files.createDirectories(ws.resolve("src"));
        for (int i = 0; i < 20; i++) {
            agentWrites(1, "src/f" + i + ".txt", "v1");
        }
        Files.writeString(ws.resolve("other.txt"), "o0");
        try (var l = Files.list(src)) {
            for (Path p : l.toList()) {
                Files.delete(p);
            }
        }
        Files.delete(src);
        assertEquals(0, new ProcessBuilder("mkfifo", src.toString()).start().waitFor());
        assertTimeoutPreemptively(java.time.Duration.ofSeconds(4), () -> {
            String d = cp.diff(1);
            assertTrue(d.contains("src/f0.txt: not a plain file any more"), d);
        });
        agentWrites(2, "other.txt", "o1");
        Checkpoints.Restore r = assertTimeoutPreemptively(java.time.Duration.ofSeconds(4), () -> cp.restore(1, false));
        assertTrue(r.done(), r.message());
        assertEquals("o0", Files.readString(ws.resolve("other.txt")), r.message());
        // The files the agent created are gone with their folder, so a forced /undo has nothing to remove, at once.
        r = assertTimeoutPreemptively(java.time.Duration.ofSeconds(4), () -> cp.restore(0, true));
        assertTrue(r.done(), r.message());
        assertEquals(20, r.conflicts().size(), r.message());
    }

    /**
     * Holds {@code src/} for a race: once {@code src/<after>} is back to {@code v0}, at the next open (the next file's
     * folder, after its type was read) the folder is renamed away and a FIFO takes its name, so that open is refused;
     * {@link #release} puts the folder back.
     */
    private void holdSrcOnce(String after) {
        Thread me = Thread.currentThread();
        boolean[] done = {false};
        dev.jharness.lsp.NonBlockingFolder.watchOpens(() -> {
            try {
                if (Thread.currentThread() == me
                        && !done[0]
                        && Files.readString(ws.resolve("src/" + after)).equals("v0")) {
                    done[0] = true;
                    Files.move(ws.resolve("src"), ws.resolve("src.held"));
                    assertEquals(
                            0,
                            new ProcessBuilder("mkfifo", ws.resolve("src").toString())
                                    .start()
                                    .waitFor());
                }
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
    }

    private void release() throws Exception {
        Files.delete(ws.resolve("src"));
        Files.move(ws.resolve("src.held"), ws.resolve("src"));
    }

    private Checkpoints.Restore restoreHeld(int keep, boolean force, String after) {
        holdSrcOnce(after);
        try {
            return assertTimeout(java.time.Duration.ofSeconds(3), () -> cp.restore(keep, force));
        } finally {
            dev.jharness.lsp.NonBlockingFolder.watchOpens(null);
        }
    }

    /**
     * Spec 180 re-reviews D1 and G (the simple rule), spec 203: a folder of the turn swapped for a FIFO by a race while
     * /undo writes. The open is refused at once; /undo restores the files before it, never drops the turn while a file
     * wasn't restored, keeps the turn exactly as it was, and names what is in the way. The same /undo again, not forced,
     * finishes it (H1: restored files count as restored).
     */
    @Test
    void aFifoSwappedInForAFolderDuringUndoKeepsTheTurnAsItWas() throws Exception {
        Files.createDirectories(ws.resolve("src"));
        List<String> names = List.of("a.txt", "b.txt", "c.txt", "d.txt", "e.txt");
        for (String n : names) {
            Files.writeString(ws.resolve("src/" + n), "v0");
            agentWrites(1, "src/" + n, "v1");
        }
        Checkpoints.Restore r = restoreHeld(0, false, "b.txt");
        assertFalse(r.done(), "the turn is kept: " + r.message());
        assertEquals(List.of("src/a.txt", "src/b.txt"), r.restored(), r.message());
        assertEquals(List.of("src/c.txt", "src/d.txt", "src/e.txt"), r.again(), r.message());
        assertTrue(
                r.message().contains("run the same command again")
                        && r.message().contains("kept as they were"),
                r.message());
        assertFalse(r.message().contains("--force"), r.message());
        assertTrue(
                r.message().contains("src/d.txt: move away what is now at src (it isn't a plain file)"), r.message());
        assertEquals(List.of(1), cp.turns());
        release();

        // H1: the same command again, not forced, finishes it: the restored files count as restored.
        r = cp.restore(0, false);
        assertTrue(r.done(), r.message());
        for (String n : names) {
            assertEquals("v0", Files.readString(ws.resolve("src/" + n)), n + ": " + r.message());
        }
        assertEquals(List.of(), cp.turns());
    }

    /**
     * E1 under the simple rule: a /rewind over two turns that ends in part keeps both turns as they were. The next /undo
     * (turn 2 only) sees a.txt as changed and writes nothing, so it never puts back turn 1's text; the same rewind
     * again finishes it.
     */
    @Test
    void aPartialRewindIsKeptAsItWasAndNeverPutsBackWrongText() throws Exception {
        Files.createDirectories(ws.resolve("src"));
        Files.writeString(ws.resolve("src/a.txt"), "v0");
        Files.writeString(ws.resolve("src/z.txt"), "z0");
        agentWrites(1, "src/a.txt", "v1");
        agentWrites(2, "src/a.txt", "v2");
        agentWrites(2, "src/z.txt", "z2");
        Checkpoints.Restore r = restoreHeld(0, false, "a.txt");
        assertFalse(r.done(), r.message());
        assertEquals(List.of("src/z.txt"), r.again(), r.message());
        release();
        assertEquals("v0", Files.readString(ws.resolve("src/a.txt")));
        assertEquals(List.of(1, 2), cp.turns());

        r = cp.restore(1, false);
        assertFalse(r.done(), r.message());
        assertEquals(List.of("src/a.txt"), r.conflicts(), r.message());
        assertEquals("v0", Files.readString(ws.resolve("src/a.txt")), "never turn 1's text");
        assertEquals("z2", Files.readString(ws.resolve("src/z.txt")));

        r = cp.restore(0, false);
        assertTrue(r.done(), "the same rewind again finishes it: " + r.message());
        assertEquals(List.of(1, 2), r.turns());
        assertTrue(r.message().contains("Undid turns 1, 2"), r.message());
        assertEquals("v0", Files.readString(ws.resolve("src/a.txt")));
        assertEquals("z0", Files.readString(ws.resolve("src/z.txt")));
    }

    /** E2: a file left as it is (setuid) next to one not restored keeps its entry, so it doesn't show as changed. */
    @Test
    void aFileLeftAsItIsKeepsItsEntry() throws Exception {
        Files.createDirectories(ws.resolve("src"));
        for (String n : List.of("s.txt", "a.txt", "z.txt")) {
            Files.writeString(ws.resolve("src/" + n), "v0");
            agentWrites(1, "src/" + n, "v1");
        }
        Files.setAttribute(ws.resolve("src/s.txt"), "unix:mode", 04644);
        Checkpoints.Restore r = restoreHeld(0, false, "a.txt");
        assertEquals(List.of("src/s.txt", "src/z.txt"), r.again(), r.message());
        release();
        // H2: s.txt still can't be restored (setuid), so the turn stays; its entry is unchanged, so no false conflict.
        r = cp.restore(0, false);
        assertFalse(r.done(), r.message());
        assertEquals(List.of(), r.conflicts(), r.message());
        assertEquals(List.of("src/s.txt"), r.again(), r.message());
        assertTrue(r.message().contains("setuid"), r.message());
        assertEquals("v1", Files.readString(ws.resolve("src/s.txt")), "still left as it is");
        assertEquals("v0", Files.readString(ws.resolve("src/z.txt")));
        assertEquals(List.of(1), cp.turns());
        Files.setAttribute(ws.resolve("src/s.txt"), "unix:mode", 0644);
        r = cp.restore(0, false);
        assertTrue(r.done(), r.message());
        assertEquals("v0", Files.readString(ws.resolve("src/s.txt")));
    }

    /**
     * Re-review G1: a forced /undo leaves a link alone and can't open another file. The user then puts a plain file of
     * their own where the link was; a plain /undo reports it as changed and never overwrites it.
     */
    @Test
    void aFileLeftAloneThatTheUserThenEditsIsNeverOverwritten() throws Exception {
        Path outside = Files.writeString(
                Files.createDirectories(tmp.resolve("outside")).resolve("o"), "elsewhere");
        Files.createDirectories(ws.resolve("src"));
        for (String n : List.of("l.txt", "a.txt", "z.txt")) {
            Files.writeString(ws.resolve("src/" + n), "v0");
            agentWrites(1, "src/" + n, "v1");
        }
        Files.delete(ws.resolve("src/l.txt"));
        Files.createSymbolicLink(ws.resolve("src/l.txt"), outside);
        Checkpoints.Restore r = restoreHeld(0, true, "a.txt");
        assertFalse(r.done(), r.message());
        release();
        assertTrue(Files.isSymbolicLink(ws.resolve("src/l.txt")));
        Files.delete(ws.resolve("src/l.txt"));
        Files.writeString(ws.resolve("src/l.txt"), "mine");
        r = cp.restore(0, false);
        assertFalse(r.done(), r.message());
        assertTrue(r.conflicts().contains("src/l.txt"), r.message());
        assertEquals("mine", Files.readString(ws.resolve("src/l.txt")), "never overwritten");
        assertEquals("elsewhere", Files.readString(outside));
    }

    /**
     * Spec 180 re-review H1: after a partial undo the user edits a restored file and one not restored yet. A plain /undo
     * names both as changed and writes nothing; --force restores them and names the edits it overwrote.
     */
    @Test
    void userEditsAfterAPartialUndoAreConflictsAndForceNamesThem() throws Exception {
        Files.createDirectories(ws.resolve("src"));
        for (String n : List.of("a.txt", "b.txt", "c.txt")) {
            Files.writeString(ws.resolve("src/" + n), "v0");
            agentWrites(1, "src/" + n, "v1");
        }
        Checkpoints.Restore r = restoreHeld(0, false, "a.txt");
        assertEquals(List.of("src/b.txt", "src/c.txt"), r.again(), r.message());
        release();
        Files.writeString(ws.resolve("src/a.txt"), "USER a");
        Files.writeString(ws.resolve("src/c.txt"), "USER c");
        r = cp.restore(0, false);
        assertFalse(r.done(), r.message());
        assertEquals(List.of("src/a.txt", "src/c.txt"), r.conflicts(), r.message());
        assertEquals("USER a", Files.readString(ws.resolve("src/a.txt")));
        assertEquals("v1", Files.readString(ws.resolve("src/b.txt")), "nothing written");
        r = cp.restore(0, true);
        assertTrue(r.done(), r.message());
        assertTrue(
                r.message().contains("Overwrote changes made since the agent's edit: src/a.txt, src/c.txt"),
                r.message());
        assertEquals("v0", Files.readString(ws.resolve("src/b.txt")));
    }

    /**
     * H2: a.txt swapped for a link after its check and before its write, unforced: it isn't restored, so the turn is
     * kept (its saved text stays reachable); once a.txt is the agent's text again, the same /undo finishes.
     */
    @Test
    void aFileSwappedBetweenCheckAndWriteKeepsTheTurn() throws Exception {
        Path outside = Files.writeString(
                Files.createDirectories(tmp.resolve("outside")).resolve("o"), "elsewhere");
        for (String n : List.of("a.txt", "b.txt")) {
            Files.writeString(ws.resolve(n), "v0");
            agentWrites(1, n, "v1");
        }
        Thread me = Thread.currentThread();
        int[] calls = {0};
        dev.jharness.lsp.NonBlockingFolder.watchOpens(() -> {
            try {
                if (Thread.currentThread() == me && ++calls[0] == 2) {
                    Files.delete(ws.resolve("a.txt"));
                    Files.createSymbolicLink(ws.resolve("a.txt"), outside);
                }
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
        Checkpoints.Restore r;
        try {
            r = cp.restore(0, false);
        } finally {
            dev.jharness.lsp.NonBlockingFolder.watchOpens(null);
        }
        assertFalse(r.done(), r.message());
        assertEquals(List.of("a.txt"), r.again(), r.message());
        assertEquals(List.of(1), cp.turns(), "kept");
        assertEquals("elsewhere", Files.readString(outside));
        Files.delete(ws.resolve("a.txt"));
        Files.writeString(ws.resolve("a.txt"), "v1");
        r = cp.restore(0, false);
        assertTrue(r.done(), r.message());
        assertEquals("v0", Files.readString(ws.resolve("a.txt")));
        assertEquals("v0", Files.readString(ws.resolve("b.txt")));
    }

    /** H3: an entry with no "after" (the write failed) is undone only while the file is still as it was before. */
    @Test
    void anEntryWithoutAnAfterIsAConflictOnceTheFileChanged() throws Exception {
        Path f = ws.resolve("ro.txt");
        Files.writeString(f, "v0");
        cp.beforeChange(1, f, "ro.txt");
        Files.writeString(f, "USER EDIT");
        Checkpoints.Restore r = cp.restore(0, false);
        assertFalse(r.done(), r.message());
        assertEquals(List.of("ro.txt"), r.conflicts(), r.message());
        assertEquals("USER EDIT", Files.readString(f));

        Files.writeString(f, "v0");
        r = cp.restore(0, false);
        assertTrue(r.done(), "nothing to do: " + r.message());
        assertEquals("v0", Files.readString(f));
    }

    /**
     * Spec 180 review I1: a file that can't be restored until the user acts (a setuid bit, a folder or a link now at the
     * name) is named with what to do first; the message never says a plain rerun finishes, since it gives the same result.
     */
    @Test
    void aFileOnlyTheUserCanUnblockSaysWhatToDoFirst() throws Exception {
        Files.createDirectories(ws.resolve("src"));
        Files.writeString(ws.resolve("src/s.txt"), "v0");
        agentWrites(1, "src/s.txt", "v1");
        agentWrites(1, "src/new.txt", "created");
        Files.setAttribute(ws.resolve("src/s.txt"), "unix:mode", 04644);
        Files.delete(ws.resolve("src/new.txt"));
        Files.createDirectories(ws.resolve("src/new.txt"));

        Checkpoints.Restore r = cp.restore(0, false);
        assertFalse(r.done(), r.message());
        assertEquals(List.of("src/new.txt"), r.conflicts(), r.message());
        assertTrue(
                r.message()
                        .contains(
                                "Even --force can't restore them until you act: src/new.txt: move away the folder now at src/new.txt."),
                r.message());
        assertFalse(r.message().contains("Use --force"), r.message());

        for (int i = 0; i < 2; i++) {
            r = cp.restore(0, true);
            assertFalse(r.done(), r.message());
            assertEquals(List.of("src/s.txt", "src/new.txt"), r.again(), r.message());
            assertEquals(
                    List.of("src/s.txt", "src/new.txt"),
                    r.blocked().stream().map(Checkpoints.Blocked::file).toList(),
                    r.message());
            assertTrue(
                    r.message().contains("src/s.txt: clear its setuid or setgid bit (chmod u-s,g-s src/s.txt)"),
                    r.message());
            assertTrue(r.message().contains("src/new.txt: move away the folder now at src/new.txt"), r.message());
            assertTrue(
                    r.message().contains("nce you have done that, run the same command again to finish"), r.message());
            assertFalse(r.message().contains("kept as they were; run the same command again"), r.message());
            assertFalse(
                    r.message().contains("Not restored this time"), "a rerun alone can't finish it: " + r.message());
        }
        assertEquals(List.of(1), cp.turns());

        Files.setAttribute(ws.resolve("src/s.txt"), "unix:mode", 0644);
        Files.delete(ws.resolve("src/new.txt"));
        r = cp.restore(0, false);
        assertTrue(r.done(), "once the user acted, the same command finishes: " + r.message());
        assertEquals("v0", Files.readString(ws.resolve("src/s.txt")));
    }

    /** I1: a link now at a folder on the way is named, with that folder, as what to move away. */
    @Test
    void aLinkAtAFolderOnTheWayIsNamedAsWhatToMove() throws Exception {
        Files.createDirectories(ws.resolve("src"));
        Files.writeString(ws.resolve("src/a.txt"), "v0");
        agentWrites(1, "src/a.txt", "v1");
        Files.move(ws.resolve("src"), ws.resolve("src.real"));
        Files.createSymbolicLink(ws.resolve("src"), ws.resolve("src.real"));
        Checkpoints.Restore r = cp.restore(0, true);
        assertFalse(r.done(), r.message());
        assertEquals("v1", Files.readString(ws.resolve("src.real/a.txt")), "never written through the link");
        assertTrue(r.message().contains("src/a.txt: move away the link now at src"), r.message());
        assertFalse(r.message().contains("kept as they were; run the same command again"), r.message());
    }

    /**
     * I2, the reviewer's sequence: turns 1 and 2 write src/a.txt, turn 2 src/z.txt; a partial /rewind 0 puts a.txt back
     * and leaves z.txt; a forced /undo of turn 2 names a.txt as overwritten without saying the user changed it.
     */
    @Test
    void forceNeverBlamesTheUserForTextAnEarlierUndoPutBack() throws Exception {
        partialRewindOfTwoTurns();
        Checkpoints.Restore r = cp.restore(1, true);
        assertTrue(r.done(), r.message());
        assertEquals("v1", Files.readString(ws.resolve("src/a.txt")));
        assertEquals("z0", Files.readString(ws.resolve("src/z.txt")));
        assertTrue(r.message().contains("Overwrote changes made since the agent's edit: src/a.txt."), r.message());
        assertFalse(r.message().contains("your changes"), r.message());
    }

    private void partialRewindOfTwoTurns() throws Exception {
        Files.createDirectories(ws.resolve("src"));
        Files.writeString(ws.resolve("src/a.txt"), "v0");
        Files.writeString(ws.resolve("src/z.txt"), "z0");
        agentWrites(1, "src/a.txt", "v1");
        agentWrites(2, "src/a.txt", "v2");
        agentWrites(2, "src/z.txt", "z2");
        Checkpoints.Restore r = restoreHeld(0, false, "a.txt");
        assertEquals(List.of("src/z.txt"), r.again(), r.message());
        release();
    }

    /** Review R1: the user's text saved before the agent's next write, put back by the user, is still named. */
    @Test
    void forceNamesTheUsersTextThoughATurnSavedIt() throws Exception {
        Files.writeString(ws.resolve("f.txt"), "A");
        agentWrites(1, "f.txt", "B");
        Files.writeString(ws.resolve("f.txt"), "C");
        agentWrites(2, "f.txt", "D");
        Files.writeString(ws.resolve("f.txt"), "C");
        Checkpoints.Restore r = cp.restore(0, true);
        assertTrue(r.done(), r.message());
        assertEquals("A", Files.readString(ws.resolve("f.txt")));
        assertTrue(r.message().contains("Overwrote changes made since the agent's edit: f.txt."), r.message());
    }

    /** Review R1: a file a kept turn created, deleted by the user, is named when --force brings it back. */
    @Test
    void forceNamesADeletionThoughAKeptTurnCreatedTheFile() throws Exception {
        agentWrites(1, "n.txt", "X");
        agentWrites(2, "n.txt", "Y");
        Files.delete(ws.resolve("n.txt"));
        Checkpoints.Restore r = cp.restore(1, true);
        assertTrue(r.done(), r.message());
        assertEquals("X", Files.readString(ws.resolve("n.txt")));
        assertTrue(r.message().contains("Overwrote changes made since the agent's edit: n.txt."), r.message());
    }

    /** Review R2: an undo reads only the saved copies of the turns it undoes; a kept turn's missing copy can't break it. */
    @Test
    void aKeptTurnsMissingCopyNeverBreaksAnUndo() throws Exception {
        partialRewindOfTwoTurns();
        try (var blobs = Files.list(root.resolve("1").resolve("blobs"))) {
            for (Path b : blobs.toList()) {
                Files.delete(b);
            }
        }
        long before = events.stream()
                .filter(e -> e.type().equals("checkpoint.restored"))
                .count();
        Checkpoints.Restore r = cp.restore(1, true);
        assertTrue(r.done(), r.message());
        assertEquals("v1", Files.readString(ws.resolve("src/a.txt")));
        assertEquals("z0", Files.readString(ws.resolve("src/z.txt")));
        assertEquals(
                before + 1,
                events.stream()
                        .filter(e -> e.type().equals("checkpoint.restored"))
                        .count());
    }

    /** I3: the browser can't force, so its conflict message says to resolve the files or use --force in the terminal. */
    @Test
    void theBrowsersConflictMessageSendsForceToTheTerminal() throws Exception {
        Files.writeString(ws.resolve("a.txt"), "v0");
        agentWrites(1, "a.txt", "v1");
        Files.writeString(ws.resolve("a.txt"), "user edit");
        Checkpoints.Restore r = cp.restore(0, false);
        assertTrue(r.message().contains("Use --force to restore them anyway."), r.message());
        assertEquals(
                "Not undone: these files changed since the agent wrote them: a.txt. Resolve them, or run the same command "
                        + "with --force in the terminal to restore them anyway.",
                r.browserMessage());
    }

    private void userWrites(String name, String content) throws Exception {
        Files.writeString(ws.resolve(name), content);
    }

    private void agentDeletes(int turn, String name) throws Exception {
        Path f = ws.resolve(name);
        cp.beforeChange(turn, f, name);
        Files.delete(f);
        cp.afterChange(turn, f);
    }

    private String text(String name) throws Exception {
        Path f = ws.resolve(name);
        return Files.exists(f) ? Files.readString(f) : null;
    }

    /** Going back to {@code keep} names exactly {@code names}, says how to get the text back, and changes no file. */
    private void refused(int keep, String... names) throws Exception {
        List<String> before = new ArrayList<>();
        for (String n : names) {
            before.add(text(n));
        }
        List<Integer> turns = cp.turns();
        Checkpoints.Restore r = cp.restore(keep, false);
        assertFalse(r.done(), r.message());
        assertEquals(List.of(names), r.conflicts(), r.message());
        for (int i = 0; i < names.length; i++) {
            assertEquals(before.get(i), text(names[i]), names[i]);
        }
        assertEquals(turns, cp.turns());
    }

    private static final String ONE_AT_A_TIME = "/undo, one turn at a time, may bring that text back";

    /** Spec 231: text the user added between two undone turns is named, and one /undo at a time gives it back. */
    @Test
    void aChangeBetweenTwoUndoneTurnsIsNamed() throws Exception {
        userWrites("a.txt", "v0");
        userWrites("b.txt", "b0");
        agentWrites(1, "a.txt", "v1");
        agentWrites(1, "b.txt", "b1");
        userWrites("a.txt", "v1 mine");
        agentWrites(2, "a.txt", "v2");
        agentWrites(2, "b.txt", "b2");
        refused(0, "a.txt");
        assertEquals("b2", text("b.txt"));
        Checkpoints.Restore r = cp.restore(0, false);
        assertTrue(r.message().contains(ONE_AT_A_TIME), r.message());
        assertTrue(r.browserMessage().contains(ONE_AT_A_TIME), r.browserMessage());

        assertTrue(cp.restore(1, false).done());
        assertEquals("v1 mine", text("a.txt"));
        refused(0, "a.txt");
        assertFalse(cp.restore(0, false).message().contains(ONE_AT_A_TIME), "it is in the file now");
        r = cp.restore(0, true);
        assertTrue(r.done() && r.message().contains("Overwrote changes made since the agent's edit: a.txt."));
        assertEquals("v0", text("a.txt"));
    }

    /** Spec 231: the same when a later turn deleted the file or wrote the first text again, so it already is as the undo leaves it. */
    @Test
    void aChangeBetweenTurnsIsNamedThoughTheFileIsAsBefore() throws Exception {
        userWrites("a.txt", "v0");
        agentWrites(1, "a.txt", "v1");
        agentWrites(1, "new.txt", "n1");
        userWrites("a.txt", "v1 mine");
        userWrites("new.txt", "n1 mine");
        agentWrites(2, "a.txt", "v0");
        agentDeletes(2, "new.txt");
        refused(0, "a.txt", "new.txt");
        Checkpoints.Restore r = cp.restore(0, true);
        assertTrue(r.done(), r.message());
        assertTrue(r.message().contains("Overwrote changes made since the agent's edit: a.txt, new.txt."), r.message());
        assertEquals("v0", text("a.txt"));
        assertNull(text("new.txt"));
    }

    /** Spec 231: a file the user deleted, or created again after the agent deleted it, between two undone turns. */
    @Test
    void aDeletionOrANewFileBetweenTurnsIsNamed() throws Exception {
        userWrites("gone.txt", "v0");
        userWrites("back.txt", "v0");
        agentWrites(1, "gone.txt", "v1");
        agentDeletes(1, "back.txt");
        Files.delete(ws.resolve("gone.txt"));
        userWrites("back.txt", "mine");
        agentWrites(2, "gone.txt", "v2");
        agentWrites(2, "back.txt", "v2");
        refused(0, "gone.txt", "back.txt");
        String m = cp.restore(0, false).message();
        assertTrue(m.contains("Someone else's text in back.txt was saved"), "gone.txt has no text to bring back: " + m);
    }

    /** Spec 231: the change may lie between any two of the turns, and an entry whose write failed left what it found. */
    @Test
    void everyPairOfTurnsIsCompared() throws Exception {
        for (int changedAfter = 1; changedAfter <= 3; changedAfter++) {
            String f = "f" + changedAfter + ".txt";
            userWrites(f, "v0");
            for (int t = 1; t <= 4; t++) {
                agentWrites(t, f, "v" + t);
                if (t == changedAfter) {
                    userWrites(f, "mine");
                }
            }
        }
        userWrites("failed.txt", "v0");
        agentWrites(1, "failed.txt", "v1");
        cp.beforeChange(2, ws.resolve("failed.txt"), "failed.txt");
        agentWrites(3, "failed.txt", "v3");
        refused(0, "f1.txt", "f2.txt", "f3.txt");
        userWrites("mine.txt", "v0");
        cp.beforeChange(5, ws.resolve("mine.txt"), "mine.txt");
        userWrites("mine.txt", "mine");
        agentWrites(6, "mine.txt", "v6");
        refused(4, "mine.txt");
    }

    /** Spec 231: nothing is lost when the text found is the one the undo goes back to, or only the bits changed. */
    @Test
    void aChangeThatLosesNoTextIsNoConflict() throws Exception {
        userWrites("a.txt", "v0");
        userWrites("bits.txt", "v0");
        agentWrites(1, "a.txt", "v1");
        agentWrites(1, "bits.txt", "v1");
        agentWrites(1, "new.txt", "n1");
        userWrites("a.txt", "v0");
        Files.setPosixFilePermissions(ws.resolve("bits.txt"), PosixFilePermissions.fromString("rwx------"));
        Files.delete(ws.resolve("new.txt"));
        agentWrites(2, "a.txt", "v2");
        agentWrites(2, "bits.txt", "v2");
        agentWrites(2, "new.txt", "n2");
        Checkpoints.Restore r = cp.restore(0, false);
        assertTrue(r.done(), r.message());
        assertEquals("v0", text("a.txt"));
        assertEquals("v0", text("bits.txt"));
        assertNull(text("new.txt"));
    }

    /** Spec 231: once the user put the first text back by hand after the refusal, the same command finishes. */
    @Test
    void theFirstTextPutBackByHandCountsAsRestored() throws Exception {
        userWrites("a.txt", "v0");
        agentWrites(1, "a.txt", "v1");
        userWrites("a.txt", "mine");
        agentWrites(2, "a.txt", "v2");
        refused(0, "a.txt");
        userWrites("a.txt", "v0");
        Checkpoints.Restore r = cp.restore(0, false);
        assertTrue(r.done(), r.message());
        assertEquals("v0", text("a.txt"));
    }

    /**
     * Spec 231: a change between two edits of one turn is in the copy a later undone turn saved, so it is named even when
     * that later turn deleted the file.
     */
    @Test
    void aChangeWithinATurnThatALaterTurnSavedIsNamed() throws Exception {
        agentWrites(1, "a.txt", "v1\n");
        userWrites("a.txt", "v1\nmine\n");
        agentWrites(1, "a.txt", "v1b\nmine\n");
        agentDeletes(2, "a.txt");
        refused(0, "a.txt");
        assertFalse(cp.restore(0, false).message().contains(ONE_AT_A_TIME), "the agent changed the text since");
        assertTrue(cp.restore(1, false).done());
        assertEquals("v1b\nmine\n", text("a.txt"));
        refused(0, "a.txt");
    }

    /** Spec 231: a text over 10 MB found by a later turn wasn't saved, so it can't be compared and is named. */
    @Test
    void aLargeFileFoundByALaterTurnIsNamed() throws Exception {
        userWrites("a.txt", "v0");
        agentWrites(1, "a.txt", "v1");
        Files.write(ws.resolve("a.txt"), new byte[(int) Checkpoints.MAX_BYTES + 1]);
        agentWrites(2, "a.txt", "v2");
        refused(0, "a.txt");
        assertFalse(cp.restore(0, false).message().contains(ONE_AT_A_TIME), "no copy holds it");
    }

    /** Spec 231: a file whose first text was too large to save isn't written, but the user's text in a later copy is named. */
    @Test
    void theUsersTextInALaterCopyOfALargeFileIsNamed() throws Exception {
        Files.write(ws.resolve("big.txt"), new byte[(int) Checkpoints.MAX_BYTES + 1]);
        agentWrites(1, "big.txt", "v1");
        userWrites("big.txt", "mine");
        agentWrites(2, "big.txt", "v2");
        refused(0, "big.txt");
        Checkpoints.Restore r = cp.restore(0, true);
        assertTrue(r.done(), r.message());
        assertEquals(List.of("big.txt"), r.notRestorable(), r.message());
    }

    /** Spec 231: the user's text in a file the agent created and deleted in one turn is gone; the undo runs and says so. */
    @Test
    void aChangeToAFileCreatedAndDeletedInOneTurnIsSaidToBeGone() throws Exception {
        agentWrites(1, "a.txt", "v1");
        userWrites("a.txt", "v1 mine");
        agentDeletes(1, "a.txt");
        agentWrites(1, "plain.txt", "v1");
        agentDeletes(1, "plain.txt");
        Path secret = ws.resolve("hidden-name.key");
        cp.beforeChange(1, secret, "vault/hidden-name.key", true);
        Files.writeString(secret, "k");
        cp.afterChange(1, secret);
        Files.writeString(secret, "k mine");
        agentDeletes(1, "hidden-name.key");
        Checkpoints.Restore r = cp.restore(0, false);
        assertTrue(r.done(), r.message());
        assertTrue(
                r.message()
                        .contains("a.txt, vault/(file on the deny list 1) changed before the agent deleted or replaced"
                                + " them in the same turn; that change wasn't saved."),
                r.message());
        assertFalse(r.message().contains("hidden-name"), r.message());
    }

    private void deleteCopies(int turn) throws Exception {
        try (var blobs = Files.list(root.resolve(turn + "/blobs"))) {
            for (Path b : blobs.toList()) {
                Files.delete(b);
            }
        }
    }

    /** Spec 231: only the copy to be written back is read, so a later turn's missing copy stops no undo. */
    @Test
    void aLaterTurnsMissingCopyStopsNoUndo() throws Exception {
        userWrites("a.txt", "v0");
        agentWrites(1, "a.txt", "v1");
        agentWrites(2, "a.txt", "v2");
        deleteCopies(2);
        Checkpoints.Restore r = cp.restore(0, false);
        assertTrue(r.done(), r.message());
        assertEquals("v0", text("a.txt"));

        agentWrites(3, "a.txt", "v3");
        userWrites("a.txt", "mine");
        agentWrites(4, "a.txt", "v4");
        deleteCopies(4);
        refused(2, "a.txt");
        assertTrue(cp.restore(2, true).done());
        assertEquals("v0", text("a.txt"));
    }

    /** A copy that must be written back and is missing stops the undo, forced or not, before any file is written. */
    @Test
    void aMissingCopyToWriteBackStopsTheUndoBeforeItWrites() throws Exception {
        userWrites("a.txt", "v0");
        userWrites("b.txt", "v0");
        agentWrites(1, "a.txt", "v1");
        agentWrites(1, "b.txt", "v1");
        Files.delete(root.resolve("1/blobs/2"));
        for (boolean force : List.of(false, true)) {
            assertThrows(IllegalStateException.class, () -> cp.restore(0, force));
            assertEquals("v1", text("a.txt"));
            assertEquals(List.of(1), cp.turns());
        }
    }

    /** Spec 231: no hint where one /undo at a time is known not to give the text back. */
    @Test
    void theHintIsGivenOnlyWhereItCanHold() throws Exception {
        // The user deleted the file after a later turn, so /undo stops there.
        userWrites("a.txt", "v0");
        agentWrites(1, "a.txt", "v1");
        userWrites("a.txt", "mine");
        agentWrites(2, "a.txt", "v2");
        Files.delete(ws.resolve("a.txt"));
        agentWrites(3, "a.txt", "v3");
        refused(0, "a.txt");
        assertFalse(cp.restore(0, false).message().contains(ONE_AT_A_TIME));
        assertTrue(cp.restore(0, true).done());

        // The agent wrote over the text in the turn it was written in.
        agentWrites(4, "b.txt", "v1");
        userWrites("b.txt", "mine");
        agentWrites(4, "b.txt", "v1 again");
        agentWrites(5, "b.txt", "v2");
        refused(3, "b.txt");
        assertFalse(cp.restore(3, false).message().contains(ONE_AT_A_TIME));
        assertTrue(cp.restore(3, true).done());

        // Only the permission bits changed.
        agentWrites(6, "c.txt", "v1");
        Files.setPosixFilePermissions(ws.resolve("c.txt"), PosixFilePermissions.fromString("rwx------"));
        agentWrites(6, "c.txt", "v1 again");
        agentWrites(7, "c.txt", "v2");
        refused(5, "c.txt");
        assertFalse(cp.restore(5, false).message().contains(ONE_AT_A_TIME));
        assertTrue(cp.restore(5, true).done());

        // Another file the user changed since makes the first /undo stop.
        agentWrites(8, "d.txt", "v1");
        userWrites("d.txt", "mine");
        agentWrites(9, "d.txt", "v2");
        agentWrites(9, "e.txt", "v2");
        userWrites("e.txt", "mine");
        refused(7, "d.txt", "e.txt");
        assertFalse(cp.restore(7, false).message().contains(ONE_AT_A_TIME));
    }

    /** Spec 231: a change lost in the turn that created and deleted the file holds no later turn back. */
    @Test
    void aFileCreatedAgainAfterALostChangeIsNoConflict() throws Exception {
        agentWrites(1, "a.txt", "v1");
        userWrites("a.txt", "mine");
        agentDeletes(1, "a.txt");
        agentWrites(2, "a.txt", "v2");
        Checkpoints.Restore r = cp.restore(0, false);
        assertTrue(r.done(), r.message());
        assertTrue(r.message().contains("a.txt changed before the agent deleted"), r.message());
        assertNull(text("a.txt"));
    }

    /** Spec 231: a text a later turn saved is named though the user then put the first text back, once a turn changed that. */
    @Test
    void aSavedTextIsNamedThoughTheFirstOneCameBackInBetween() throws Exception {
        userWrites("a.txt", "v0");
        agentWrites(1, "a.txt", "v1");
        userWrites("a.txt", "mine");
        agentWrites(2, "a.txt", "v2");
        userWrites("a.txt", "v0");
        agentWrites(3, "a.txt", "v3");
        refused(0, "a.txt");
    }

    /** Spec 231, what remains: a file from before the turn, changed by both and deleted by the agent, is still named. */
    @Test
    void anOlderFileBothChangedAndTheAgentDeletedIsNamed() throws Exception {
        userWrites("a.txt", "v0");
        agentWrites(1, "a.txt", "v1");
        userWrites("a.txt", "mine");
        agentDeletes(1, "a.txt");
        refused(0, "a.txt");
        assertNull(text("a.txt"));
    }
}
