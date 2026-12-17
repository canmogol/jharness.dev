package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;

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
        assertTrue(r.message().contains("Git state was not undone") && r.message().contains("commit"), r.message());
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
        assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(root.resolve("1/blobs/1"))));
        assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(root.resolve("1/manifest.json"))));
        assertEquals("a.txt", Checkpoints.manifest(root, 1).get("files").get(0).get("path").asText());
        String d = cp.diff(1);
        assertTrue(d.contains("-two") && d.contains("+TWO") && d.contains("a/a.txt"), d);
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
        assertTrue(r.notRestorable().contains("a.txt"), r.message());
        assertTrue(r.message().contains("a.txt isn't a plain file") && !r.message().contains("over 10 MB"), r.message());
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
        assertEquals(List.of("new.txt"), r.notRestorable());
        assertTrue(r.message().contains("new.txt isn't a plain file") && !r.message().contains("over 10 MB"), r.message());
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

    /** C3: /diff and /undo each run as one pass of bounded opens. */
    @Test
    void diffAndUndoRunAsOnePass() throws Exception {
        Files.writeString(ws.resolve("a.txt"), "v0");
        agentWrites(1, "a.txt", "v1");
        List<Boolean> seen = new java.util.concurrent.CopyOnWriteArrayList<>();
        Thread me = Thread.currentThread();
        dev.jharness.lsp.BoundedOpen.watchCalls(inPass -> {
            if (Thread.currentThread() == me) {
                seen.add(inPass);
            }
        });
        try {
            cp.diff(1);
            assertFalse(seen.isEmpty(), "/diff opens through BoundedOpen");
            assertTrue(seen.stream().allMatch(b -> b), "/diff: " + seen);
            seen.clear();
            assertTrue(cp.restore(0, false).done());
            assertFalse(seen.isEmpty(), "/undo opens through BoundedOpen");
            assertTrue(seen.stream().allMatch(b -> b), "/undo: " + seen);
        } finally {
            dev.jharness.lsp.BoundedOpen.watchCalls(null);
        }
    }
}
