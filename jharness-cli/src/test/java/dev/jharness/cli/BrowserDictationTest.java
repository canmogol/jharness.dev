package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Json;
import dev.jharness.web.Control.Refused;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * Spec 145: the control link's dictation: one recording at a time, chunks in order, the size and rate limits, expiry,
 * the missing pieces, and events that never carry the text.
 */
class BrowserDictationTest {

    long now = 100_000;
    final List<String> events = new ArrayList<>();
    DictationException missing;
    final List<Double> windows = new ArrayList<>();

    final BrowserDictation dictation = new BrowserDictation(
            () -> missing,
            listener -> new LiveTranscriber(
                    pcm -> {
                        double s = Math.round(pcm.length * 10.0 / LiveTranscriber.BYTES_PER_SECOND) / 10.0;
                        windows.add(s);
                        return "said " + s;
                    },
                    LiveTranscriber.Tuning.DEFAULT,
                    () -> now,
                    Runnable::run,
                    listener),
            (type, body) -> events.add(type + " " + Json.write(body)),
            () -> now);

    static JsonNode json(String s) {
        return Json.parseObject(s);
    }

    String start() {
        return json(dictation.start()).path("id").asText();
    }

    static int status(Runnable r) {
        try {
            r.run();
        } catch (Refused e) {
            return e.status();
        } catch (IllegalArgumentException e) {
            return 400;
        }
        return 200;
    }

    /** AC-02, AC-03: chunks give the live text; stop gives the whole text; events carry no text. */
    @Test
    void chunksGiveLiveTextAndStopGivesItAll() {
        String id = start();
        assertTrue(id.matches("[A-Za-z0-9_-]{22}"), id);
        assertEquals(List.of("dictation.started {\"source\":\"browser\"}"), events);
        now += 1000;
        dictation.chunk(id, 0, LiveTranscriberTest.speech(1));
        now += 1000;
        JsonNode u = json(dictation.chunk(id, 1, LiveTranscriberTest.speech(1)));
        assertEquals("said 2.0", u.path("draft").asText());
        assertEquals("", u.path("final").asText());
        assertEquals(2.0, u.path("seconds").asDouble());
        JsonNode end = json(dictation.stop(id));
        assertEquals("said 2.0", end.path("final").asText());
        assertTrue(end.path("done").asBoolean());
        assertTrue(
                events.getLast()
                        .startsWith("dictation.completed {\"source\":\"browser\",\"audioSeconds\":2.0,\"chars\":8,"),
                events.toString());
        assertTrue(events.stream().noneMatch(e -> e.contains("said")), "no text in the events: " + events);
        assertFalse(dictation.recording());
        assertEquals(
                404,
                status(() -> dictation.chunk(id, 2, LiveTranscriberTest.speech(1))),
                "an ended recording is refused");
    }

    /** AC-06: one recording at a time per session. */
    @Test
    void oneRecordingAtATime() {
        String id = start();
        assertEquals(409, status(dictation::start));
        dictation.cancel(id, null);
        assertTrue(events.getLast().contains("\"reason\":\"cancelled\""), events.toString());
        assertNotEquals(id, start(), "a new recording gets a new id");
    }

    /** AC-06: unknown ids, chunks out of order, odd lengths, too much audio and audio faster than speech are refused. */
    @Test
    void limits() {
        String id = start();
        assertEquals(404, status(() -> dictation.chunk("nope", 0, new byte[2])));
        assertEquals(404, status(() -> dictation.chunk(null, 0, new byte[2])));
        assertEquals(409, status(() -> dictation.chunk(id, 1, new byte[2])), "a gap");
        now += 1000;
        assertEquals(400, status(() -> dictation.chunk(id, 0, new byte[3])), "half a sample");
        assertEquals(200, status(() -> dictation.chunk(id, 0, new byte[2])), "the refused chunks didn't count");
        assertEquals(409, status(() -> dictation.chunk(id, 0, new byte[2])), "a repeat");
        // 1 s since the start, 5 s of slack: 6.1 s of audio is faster than anyone speaks.
        assertEquals(
                429, status(() -> dictation.chunk(id, 1, new byte[(int) (6.1 * LiveTranscriber.BYTES_PER_SECOND)])));
        assertEquals(200, status(() -> dictation.chunk(id, 1, new byte[5 * LiveTranscriber.BYTES_PER_SECOND])));
        // Five minutes at most, sent as fast as it is spoken.
        long left = BrowserDictation.MAX_BYTES - 5 * LiveTranscriber.BYTES_PER_SECOND - 2;
        long seq = 2;
        while (left > 0) {
            int n = (int) Math.min(left, 3 * LiveTranscriber.BYTES_PER_SECOND);
            long s = seq++;
            now += 3000;
            dictation.chunk(id, s, new byte[n]);
            left -= n;
        }
        long s = seq;
        assertEquals(413, status(() -> dictation.chunk(id, s, new byte[2])));
    }

    /** AC-06: a recording nobody sends to for 30 seconds expires; its id is refused after. */
    @Test
    void anAbandonedRecordingExpires() {
        String id = start();
        now += BrowserDictation.IDLE_MS + 1;
        assertEquals(404, status(() -> dictation.chunk(id, 0, new byte[2])));
        assertTrue(events.getLast().contains("\"reason\":\"expired\""), events.toString());
        start();
    }

    /** AC-05: missing whisper-cli or model is said at the start, with the fix, and nothing records. */
    @Test
    void missingPiecesAreSaidAtTheStart() {
        missing = new DictationException(
                "no-model", "dictation needs the Whisper model: jharness models pull whisper-base-en (148 MB)");
        Refused r = assertThrows(Refused.class, dictation::start);
        assertTrue(r.getMessage().contains("jharness models pull whisper-base-en"));
        assertEquals("dictation.failed {\"source\":\"browser\",\"reason\":\"no-model\"}", events.getLast());
        assertFalse(dictation.recording());
    }

    /** AC-04, AC-05: the page's cancel reasons (the microphone refused) are logged; unknown ones are "cancelled". */
    @Test
    void cancelReasons() {
        String id = start();
        dictation.cancel(id, "no-permission");
        assertTrue(events.getLast().contains("\"reason\":\"no-permission\""));
        String id2 = start();
        dictation.cancel(id2, "<script>");
        assertTrue(events.getLast().contains("\"reason\":\"cancelled\""));
        dictation.cancel(null, "insecure");
        assertTrue(events.getLast().contains("\"reason\":\"insecure\""));
        int n = events.size();
        dictation.cancel("unknown", "no-device");
        assertEquals(n, events.size(), "an unknown id says nothing");
    }

    /** AC-05: silence at the stop is said, and whisper never ran. */
    @Test
    void silenceIsSaidAtTheStop() {
        String id = start();
        now += 2000;
        dictation.chunk(id, 0, new byte[2 * LiveTranscriber.BYTES_PER_SECOND]);
        Refused r = assertThrows(Refused.class, () -> dictation.stop(id));
        assertTrue(r.getMessage().startsWith("only silence"), r.getMessage());
        assertTrue(events.getLast().contains("\"reason\":\"silence\""));
        assertTrue(windows.isEmpty());
    }

    @Test
    void unknownOpsAreRefused() {
        assertEquals(400, status(() -> dictation.handle("record", null, null)));
        assertEquals(404, status(() -> dictation.handle("stop", "nope", null)));
    }
}
