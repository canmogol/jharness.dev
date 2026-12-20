package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.process.Executable;
import dev.jharness.process.ProcessRunner;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 147: the terminal's live text, fed from the recorder into a {@link LiveTranscriber}, and the key in the hints. */
class DictationLiveTest {

    @TempDir
    Path tmp;

    long now = 1_000_000;
    final List<String> events = new ArrayList<>();
    final List<String> notices = new ArrayList<>();
    final List<String> inserted = new ArrayList<>();
    final List<Runnable> work = new ArrayList<>();
    int redraws;
    final List<Integer> windows = new ArrayList<>();
    DictationException whisperFails;

    /** A recorder that hands on what the test feeds it, as a real one hands on each 100 ms. */
    static final class StreamingRecorder implements Recorder {
        Consumer<byte[]> blocks;
        final ByteArrayOutputStream all = new ByteArrayOutputStream();
        boolean streams = true;
        boolean cancelled;

        void feed(byte[] pcm) {
            all.writeBytes(pcm);
            if (streams) {
                blocks.accept(pcm);
            }
        }

        @Override
        public void listen(Consumer<byte[]> blocks) {
            this.blocks = blocks;
        }

        @Override
        public void start() {
            // No device.
        }

        @Override
        public byte[] stop() {
            return all.toByteArray();
        }

        @Override
        public void cancel() {
            cancelled = true;
        }

        @Override
        public boolean ended() {
            return false;
        }
    }

    final StreamingRecorder recorder = new StreamingRecorder();

    /** Canned text by the window's loudness and length: loud is "hello" (then "hello world" from 1 s), quieter is "again". */
    String whisper(byte[] pcm) throws DictationException {
        windows.add(pcm.length);
        if (whisperFails != null) {
            throw whisperFails;
        }
        int max = 0;
        for (int i = 0; i + 1 < pcm.length; i += 2) {
            max = Math.max(max, Math.abs((short) ((pcm[i] & 0xff) | (pcm[i + 1] << 8))));
        }
        if (max > 6000) {
            return pcm.length >= LiveTranscriber.BYTES_PER_SECOND ? "hello world" : "hello";
        }
        return max > 2500 ? "again" : "";
    }

    final Dictation dictation = new Dictation(
            new Dictation.Host() {
                @Override
                public Optional<Executable> whisper() {
                    return dev.jharness.process.Executables.resolve("true", "/usr/bin:/bin", tmp);
                }

                @Override
                public Optional<Path> model() {
                    return Optional.of(tmp.resolve("ggml-base.en.bin"));
                }

                @Override
                public Path tmp() {
                    return tmp;
                }

                @Override
                public ProcessRunner runner() {
                    throw new AssertionError("the tests give canned text");
                }

                @Override
                public void publish(String type, ObjectNode body) {
                    events.add(type + " " + body);
                }

                @Override
                public void notice(String text) {
                    notices.add(text);
                }

                @Override
                public void insert(String text) {
                    inserted.add(text);
                }

                @Override
                public void redraw() {
                    redraws++;
                }
            },
            () -> recorder);

    DictationLiveTest() {
        dictation.clock = () -> now;
        dictation.worker = work::add;
        // A pass after each block, on the feeding thread, so each step's text can be seen at once.
        dictation.transcribers = listener -> new LiveTranscriber(
                this::whisper, new LiveTranscriber.Tuning(0, 600, 25_000, 1_000), () -> now, Runnable::run, listener);
    }

    static byte[] tone(double seconds, int amplitude) {
        int n = (int) (seconds * Recorder.RATE);
        ByteBuffer b = ByteBuffer.allocate(n * 2).order(ByteOrder.LITTLE_ENDIAN);
        for (int i = 0; i < n; i++) {
            b.putShort((short) (amplitude * Math.sin(2 * Math.PI * 440 * i / Recorder.RATE)));
        }
        return b.array();
    }

    private void startRecording() {
        dictation.toggle();
        // The start; the limit watcher it queues polls in real time, so the test drops it.
        work.removeFirst().run();
        work.clear();
        assertEquals(Dictation.State.RECORDING, dictation.state());
    }

    private void runWork() {
        while (!work.isEmpty()) {
            work.removeFirst().run();
        }
    }

    @Test
    void theDraftThenFinalTextShowWhileRecordingAndStopInsertsTheWhole() {
        startRecording();
        assertNull(dictation.preview(), "nothing to show yet");
        recorder.feed(tone(0.6, 8000));
        assertEquals("", dictation.preview().finalText());
        assertEquals("hello", dictation.preview().draft());
        recorder.feed(tone(0.6, 8000));
        assertEquals("hello world", dictation.preview().draft(), "the draft may change");
        recorder.feed(new byte[LiveTranscriber.BYTES_PER_SECOND * 8 / 10]);
        assertEquals("hello world", dictation.preview().finalText(), "a pause makes it final");
        assertEquals("", dictation.preview().draft());
        recorder.feed(tone(1.0, 4000));
        assertEquals("hello world", dictation.preview().finalText());
        assertEquals("again", dictation.preview().draft());
        assertTrue(redraws > 4, "each pass redraws the status area");
        assertTrue(inserted.isEmpty(), "nothing goes into the prompt while recording");
        int passes = windows.size();
        dictation.toggle();
        assertEquals(Dictation.State.TRANSCRIBING, dictation.state());
        assertEquals("again", dictation.preview().draft(), "the preview stays while the last pass runs");
        runWork();
        assertEquals(List.of("hello world again"), inserted);
        assertEquals(passes, windows.size(), "an unchanged tail keeps its draft rather than running whisper-cli again");
        assertNull(dictation.preview());
        assertEquals(Dictation.State.IDLE, dictation.state());
        assertTrue(events.getLast().startsWith("dictation.completed"), events.toString());
        assertTrue(events.getLast().contains("\"chars\":17"), events.toString());
        assertFalse(String.join("\n", events).contains("hello"), "events carry no text: " + events);
    }

    @Test
    void aRecorderThatDoesntStreamStillGetsItsText() {
        recorder.streams = false;
        startRecording();
        recorder.feed(tone(1.2, 8000));
        assertNull(dictation.preview());
        dictation.toggle();
        runWork();
        assertEquals(List.of("hello world"), inserted, "the stop hands on what the recorder kept");
    }

    @Test
    void escClearsThePreviewAndInsertsNothing() {
        startRecording();
        recorder.feed(tone(0.6, 8000));
        assertNotNull(dictation.preview());
        assertTrue(dictation.cancel());
        runWork();
        assertNull(dictation.preview());
        assertTrue(recorder.cancelled);
        assertTrue(inserted.isEmpty());
        assertEquals("▸ dictation cancelled", notices.getLast());
        recorder.feed(tone(0.6, 8000));
        assertNull(dictation.preview(), "audio after Esc goes nowhere");
    }

    @Test
    void escWhileTheLastPassRunsDropsItsText() {
        startRecording();
        recorder.feed(tone(0.6, 8000));
        dictation.toggle();
        assertTrue(dictation.cancel());
        runWork();
        assertTrue(inserted.isEmpty(), inserted.toString());
        assertNull(dictation.preview());
    }

    @Test
    void whisperFailingWhileRecordingEndsTheDictationWithItsMessage() {
        startRecording();
        whisperFails = new DictationException("whisper-failed", "whisper-cli failed (exit 3): bad model");
        recorder.feed(tone(0.6, 8000));
        assertEquals(Dictation.State.IDLE, dictation.state());
        runWork();
        assertTrue(recorder.cancelled);
        assertEquals("▸ dictation: whisper-cli failed (exit 3): bad model", notices.getLast());
        assertTrue(events.getLast().contains("whisper-failed"), events.toString());
        assertNull(dictation.preview());
    }

    @Test
    void silenceIsSaidAsBefore() {
        startRecording();
        recorder.feed(new byte[LiveTranscriber.BYTES_PER_SECOND]);
        dictation.toggle();
        runWork();
        assertTrue(notices.getLast().contains("Privacy & Security → Microphone"), notices.toString());
        assertTrue(windows.isEmpty(), "silence never reaches whisper-cli");
    }

    @Test
    void quietSoundWithoutSpeechIsNoSpeech() {
        startRecording();
        recorder.feed(tone(1.0, 100));
        dictation.toggle();
        runWork();
        assertEquals("▸ dictation: no speech was heard", notices.getLast());
    }

    @Test
    void theHintNamesTheConfiguredKey() {
        dictation.keyName = "Ctrl+T";
        startRecording();
        assertEquals("● recording · 0s · Ctrl+T stops · Esc cancels", dictation.render(0, true, 80));
    }

    @Test
    void previewRowsWrapAtSpacesAndKeepTheTail() {
        assertEquals(
                List.of(new Dictation.PreviewRow("hello world again", 11)),
                Dictation.previewRows("hello world", "again", 80, 3, true));
        assertEquals(
                List.of(new Dictation.PreviewRow("hello world", 11), new Dictation.PreviewRow("again", 0)),
                Dictation.previewRows("hello world", "again", 12, 3, true));
        assertEquals(
                List.of(new Dictation.PreviewRow("…again", 0)),
                Dictation.previewRows("hello world", "again", 12, 1, true),
                "one row: the newest words, the ellipsis with the draft");
        assertEquals(
                List.of(new Dictation.PreviewRow("...again", 0)),
                Dictation.previewRows("hello world", "again", 12, 1, false));
        assertEquals(
                List.of(new Dictation.PreviewRow("…three", 6), new Dictation.PreviewRow("four", 4)),
                Dictation.previewRows("one two three four", "", 10, 2, true));
        assertEquals(
                List.of(new Dictation.PreviewRow("draft only", 0)),
                Dictation.previewRows("", " draft  only ", 80, 3, true));
        assertTrue(Dictation.previewRows("", "", 80, 3, true).isEmpty());
        assertTrue(Dictation.previewRows("text", "", 80, 0, true).isEmpty());
        for (int w = 2; w < 30; w++) {
            for (Dictation.PreviewRow r :
                    Dictation.previewRows("a few final words", "and a draft tail of words", w, 3, true)) {
                assertTrue(r.text().length() <= Math.max(1, w - 1), w + ": " + r);
                assertTrue(r.split() >= 0 && r.split() <= r.text().length(), w + ": " + r);
            }
        }
    }

    @Test
    void previewRoomFollowsTheWindow() {
        assertEquals(3, Dictation.previewRoom(24));
        assertEquals(1, Dictation.previewRoom(12));
        assertEquals(0, Dictation.previewRoom(7));
    }
}
