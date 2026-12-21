package dev.jharness.events;

import static org.junit.jupiter.api.Assertions.*;

import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 163: the session log when the disk fills or a write fails. A failed line never stays half-written, the event
 * still reaches the other subscribers, the user is told once, and the log goes on when writes work again.
 */
class SessionLogChaosTest {

    @TempDir
    Path tmp;

    /** A log file whose writes fail, after writing half the line, while {@link #full} is set. */
    static final class FillingDisk extends FileOutputStream {
        volatile boolean full;

        FillingDisk(Path file) throws IOException {
            super(file.toFile(), true);
        }

        @Override
        public void write(byte[] b) throws IOException {
            if (full) {
                super.write(b, 0, b.length / 2);
                throw new IOException("No space left on device");
            }
            super.write(b);
        }
    }

    @Test
    void aFullDiskLeavesNoHalfLineAndTheEventStillReachesTheOthers() throws Exception {
        Path file = tmp.resolve("s.jsonl");
        Files.createFile(file);
        FillingDisk disk = new FillingDisk(file);
        List<String> notices = new CopyOnWriteArrayList<>();
        List<String> seen = new CopyOnWriteArrayList<>();
        EventBus bus = new EventBus("s-full");
        try (SessionLog log = SessionLog.over(file, disk)) {
            log.onNotice(notices::add);
            bus.subscribe(log);
            bus.subscribe(e -> seen.add(e.type()));
            bus.publish(Origin.main(1), "turn.started", Json.object().put("prompt", "one"));
            disk.full = true;
            bus.publish(Origin.main(1), "turn.started", Json.object().put("prompt", "two"));
            bus.publish(Origin.main(1), "turn.started", Json.object().put("prompt", "three"));
            assertEquals(
                    List.of("turn.started", "turn.started", "turn.started"),
                    seen,
                    "the log's failure doesn't stop the others");
            assertEquals(1, notices.size(), "told once: " + notices);
            assertTrue(
                    notices.getFirst().startsWith("cannot write the session log " + file + ": No space left on device"),
                    notices.toString());
            assertEquals(2, log.lost());
            disk.full = false;
            bus.publish(Origin.main(1), "turn.started", Json.object().put("prompt", "four"));
            assertEquals(2, notices.size());
            assertEquals("the session log is written again; 2 events were lost", notices.get(1));
        }
        List<String> lines = Files.readAllLines(file, StandardCharsets.UTF_8);
        assertEquals(2, lines.size(), lines.toString());
        assertTrue(lines.get(0).contains("\"one\"") && lines.get(1).contains("\"four\""), lines.toString());
        assertEquals(2, SessionLog.read(file).size());
    }

    @Test
    void aTornLastLineFromACrashIsCutOffWhenTheLogIsOpenedAgain() throws Exception {
        Path home = tmp.resolve("home");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        EventBus bus = new EventBus("s-torn");
        Path file;
        try (SessionLog log = SessionLog.open(home, ws, bus.session())) {
            bus.subscribe(log);
            bus.publish(Origin.main(1), "turn.started", Json.object().put("prompt", "one"));
            file = log.path();
        }
        // A crash in the middle of a line: half an event and no line end.
        Files.writeString(file, "{\"id\":\"0193\",\"ts\":\"20", java.nio.file.StandardOpenOption.APPEND);
        assertEquals(1, SessionLog.read(file).size(), "a reader skips the torn tail");
        try (SessionLog log = SessionLog.open(home, ws, bus.session())) {
            EventBus again = new EventBus(bus.session());
            again.subscribe(log);
            again.publish(Origin.main(2), "turn.started", Json.object().put("prompt", "two"));
        }
        List<String> lines = Files.readAllLines(file, StandardCharsets.UTF_8);
        assertEquals(2, lines.size(), lines.toString());
        assertEquals(2, SessionLog.read(file).size());
    }

    @Test
    void aBrokenLineInTheMiddleIsStillAnError() throws Exception {
        Path file = tmp.resolve("bad.jsonl");
        Files.writeString(file, "{\"a\":1}\nnot json\n{\"b\":2}\n");
        assertThrows(IllegalArgumentException.class, () -> SessionLog.read(file));
    }
}
