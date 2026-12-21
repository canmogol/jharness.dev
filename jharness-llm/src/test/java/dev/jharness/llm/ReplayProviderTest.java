package dev.jharness.llm;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class ReplayProviderTest {

    @TempDir
    Path tmp;

    final EventBus bus = new EventBus("s-replay");
    final List<Event> events = new ArrayList<>();
    static final ChatRequest REQ = new ChatRequest("sys", List.of(ChatMessage.user("hi")), 0);

    ReplayProviderTest() {
        bus.subscribe(events::add);
    }

    @Test
    void playsBackRepliesAndErrorsThenRunsOut() throws Exception {
        Path f = tmp.resolve("r.jsonl");
        Files.writeString(f, "{\"reply\":\"line one\\nline two\"}\n\n{\"error\":\"rate limited\"}\n");
        ReplayProvider p = ReplayProvider.load(f, bus, () -> Origin.main(1));
        List<String> deltas = new ArrayList<>();
        assertEquals("line one\nline two", p.stream(REQ, deltas::add).text());
        assertEquals(List.of("line one\n", "line two"), deltas);
        assertEquals(
                List.of("model.request", "model.delta", "model.delta", "model.completed"),
                events.stream().map(Event::type).toList());
        assertEquals(
                "rate limited",
                assertThrows(ModelException.class, () -> p.stream(REQ, d -> {})).getMessage());
        ModelException out = assertThrows(ModelException.class, () -> p.stream(REQ, d -> {}));
        assertTrue(out.getMessage().contains("no more replies"), out.getMessage());
        assertEquals("model.error", events.getLast().type());
        assertEquals(3, p.requests().size());
    }

    /** Spec 133: "deltaMs" spreads a reply's lines over time, so a browser check sees it stream. */
    @Test
    void deltaMsPacesTheStreamedLines() throws Exception {
        Path f = tmp.resolve("paced.jsonl");
        Files.writeString(f, "{\"reply\":\"a\\nb\\nc\",\"deltaMs\":60}\n{\"reply\":\"x\\ny\",\"deltaMs\":999999}\n");
        ReplayProvider p = ReplayProvider.load(f, bus, () -> Origin.main(1));
        List<Long> at = new ArrayList<>();
        long start = System.nanoTime();
        assertEquals(
                "a\nb\nc",
                p.stream(REQ, d -> at.add((System.nanoTime() - start) / 1_000_000))
                        .text());
        assertEquals(3, at.size());
        assertTrue(at.get(0) < 50, "the first line at once: " + at);
        assertTrue(at.get(1) - at.get(0) >= 55 && at.get(2) - at.get(1) >= 55, "then one every 60 ms: " + at);
        // A cancel ends the wait (the second reply's is capped at a second, and never runs out here).
        Thread canceller = new Thread(() -> {
            try {
                Thread.sleep(100); // real time: the cancel must land while the paced reply waits
            } catch (InterruptedException e) {
                return;
            }
            p.cancel();
        });
        canceller.start();
        long t0 = System.nanoTime();
        ModelException e = assertThrows(ModelException.class, () -> p.stream(REQ, d -> {}));
        assertTrue((System.nanoTime() - t0) / 1_000_000 < 900, "cancelled before the capped wait ended");
        assertEquals("replay cancelled", e.getMessage());
        assertEquals("model.error", events.getLast().type());
        canceller.join();
        assertEquals(1000, ReplayProvider.MAX_DELTA_MS);
    }

    @Test
    void badRecordingLinesAreRejected() throws Exception {
        Path f = tmp.resolve("bad.jsonl");
        Files.writeString(f, "{\"text\":\"x\"}\n");
        assertThrows(IllegalArgumentException.class, () -> ReplayProvider.load(f, bus, () -> Origin.main(1)));
    }

    @Test
    void recordingRoundTrips() throws Exception {
        Path f = tmp.resolve("rec.jsonl");
        ReplayProvider source = ReplayProvider.ofReplies(List.of("```js\n1\n```", "done"), bus, () -> Origin.main(1));
        RecordingProvider rec = new RecordingProvider(source, f);
        rec.stream(REQ, d -> {});
        rec.stream(REQ, d -> {});
        assertThrows(ModelException.class, () -> rec.stream(REQ, d -> {}));
        ReplayProvider again = ReplayProvider.load(f, bus, () -> Origin.main(1));
        assertEquals("```js\n1\n```", again.stream(REQ, d -> {}).text());
        assertEquals("done", again.stream(REQ, d -> {}).text());
        assertTrue(assertThrows(ModelException.class, () -> again.stream(REQ, d -> {}))
                .getMessage()
                .contains("no more replies"));
    }
}
