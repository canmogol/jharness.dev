package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.process.Executable;
import dev.jharness.process.ProcessRunner;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 111: dictation's states, what it says, whisper-cli's arguments and output, and the WAV it writes. */
class DictationTest {

    @TempDir
    Path tmp;

    long now = 1_000_000;
    final List<String> events = new ArrayList<>();
    final List<String> notices = new ArrayList<>();
    final List<String> inserted = new ArrayList<>();
    boolean hasWhisper = true;
    boolean hasModel = true;
    final List<Runnable> work = new ArrayList<>();

    /** A recorder that gives back what the test set; no device. */
    static final class FakeRecorder implements Recorder {
        byte[] pcm = speech(1.0);
        DictationException startFails;
        boolean started;
        boolean cancelled;

        @Override
        public void start() throws DictationException {
            if (startFails != null) {
                throw startFails;
            }
            started = true;
        }

        @Override
        public byte[] stop() {
            return pcm;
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

    final FakeRecorder recorder = new FakeRecorder();

    final Dictation dictation = new Dictation(
            new Dictation.Host() {
                @Override
                public Optional<Executable> whisper() {
                    // Any real program does: the tests never run it.
                    return hasWhisper
                            ? dev.jharness.process.Executables.resolve("true", "/usr/bin:/bin", tmp)
                            : Optional.empty();
                }

                @Override
                public Optional<Path> model() {
                    return hasModel ? Optional.of(tmp.resolve("ggml-base.en.bin")) : Optional.empty();
                }

                @Override
                public Path tmp() {
                    return tmp;
                }

                @Override
                public ProcessRunner runner() {
                    throw new AssertionError("the tests replace the transcription");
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
                    // Nothing to draw.
                }
            },
            () -> recorder);

    DictationTest() {
        dictation.clock = () -> now;
        // The work runs when the test says, so each state can be seen.
        dictation.worker = work::add;
    }

    private void runWork() {
        while (!work.isEmpty()) {
            work.removeFirst().run();
        }
    }

    /** A 440 Hz tone, loud enough not to count as silence. */
    static byte[] speech(double seconds) {
        int n = (int) (seconds * Recorder.RATE);
        ByteBuffer b = ByteBuffer.allocate(n * 2).order(ByteOrder.LITTLE_ENDIAN);
        for (int i = 0; i < n; i++) {
            b.putShort((short) (8000 * Math.sin(2 * Math.PI * 440 * i / Recorder.RATE)));
        }
        return b.array();
    }

    @Test
    void ctrlGRecordsThenCtrlGStopsAndTranscribes() {
        dictation.toggle();
        assertEquals(Dictation.State.RECORDING, dictation.state());
        // The start; the limit watcher it queues polls in real time, so the test drops it.
        work.removeFirst().run();
        assertTrue(recorder.started);
        now += 4_000;
        assertEquals("● recording · 4s · Ctrl+G stops · Esc cancels", dictation.render(0, true, 80));
        assertEquals("  recording · 4s · Ctrl+G stops · Esc cancels", dictation.render(4, true, 80), "the dot blinks");
        work.clear();
        dictation.toggle();
        assertEquals(Dictation.State.TRANSCRIBING, dictation.state());
        now += 2_000;
        assertEquals("⠹ transcribing · 2s · Esc cancels", dictation.render(2, true, 80));
        assertTrue(events.getFirst().startsWith("dictation.started"), events.toString());
    }

    @Test
    void escCancelsAndKeepsThePrompt() {
        assertFalse(dictation.cancel(), "Esc does its other job when dictation is off");
        dictation.toggle();
        assertTrue(dictation.cancel());
        runWork();
        assertTrue(recorder.cancelled, "a recording that opened after Esc is closed again");
        assertEquals(Dictation.State.IDLE, dictation.state());
        assertTrue(inserted.isEmpty());
        assertEquals("▸ dictation cancelled", notices.getLast());
        assertTrue(events.getLast().contains("\"reason\":\"cancelled\""), events.toString());
        assertNull(dictation.render(0, true, 80));
    }

    @Test
    void missingPiecesAreSaidWithTheFixAndNothingRecords() {
        hasWhisper = false;
        dictation.toggle();
        assertEquals(Dictation.State.IDLE, dictation.state());
        assertTrue(notices.getLast().contains("brew install whisper-cpp"), notices.toString());
        assertTrue(events.getLast().contains("no-whisper"));
        hasWhisper = true;
        hasModel = false;
        dictation.toggle();
        assertTrue(notices.getLast().contains("jharness models pull whisper-base-en"), notices.toString());
        assertFalse(recorder.started);
        assertTrue(work.isEmpty());
    }

    @Test
    void noMicrophoneIsSaid() {
        recorder.startFails = new DictationException(
                "no-device", "no microphone: ALSA can't open the default capture device (No such file or directory)");
        dictation.toggle();
        runWork();
        assertEquals(Dictation.State.IDLE, dictation.state());
        assertTrue(notices.getLast().startsWith("▸ dictation: no microphone"), notices.toString());
        assertTrue(events.getLast().contains("\"reason\":\"no-device\""));
    }

    @Test
    void silenceAndShortRecordingsAreSaid() {
        recorder.pcm = new byte[Recorder.RATE * 2];
        dictation.toggle();
        work.removeFirst().run();
        work.clear();
        dictation.toggle();
        runWork();
        assertTrue(notices.getLast().contains("Privacy & Security → Microphone"), notices.toString());
        recorder.pcm = speech(0.1);
        dictation.toggle();
        work.removeFirst().run();
        work.clear();
        dictation.toggle();
        runWork();
        assertTrue(notices.getLast().contains("nothing recorded"), notices.toString());
        assertTrue(inserted.isEmpty());
    }

    @Test
    void whisperArgumentsAreTypedAndOffline() {
        assertEquals(
                List.of(
                        "-m",
                        "/m/ggml-base.en.bin",
                        "-f",
                        "/t/speech.wav",
                        "-l",
                        "en",
                        "-nt",
                        "-np",
                        "-ng",
                        "-otxt",
                        "-of",
                        "/t/speech"),
                Dictation.args(Path.of("/m/ggml-base.en.bin"), Path.of("/t/speech.wav")));
    }

    @Test
    void theTranscriptIsTheTextLines() {
        assertEquals(
                "Add a test for the parser. Then run it.",
                Dictation.text("\n Add a test for the parser.\n Then run it.\n"));
        assertEquals("", Dictation.text(" [BLANK_AUDIO]\n"));
        assertEquals("hello", Dictation.text(" (wind blowing) hello\n"));
    }

    @Test
    void silenceIsTold() {
        assertTrue(Dictation.silent(new byte[3200]));
        assertFalse(Dictation.silent(speech(0.1)));
    }

    @Test
    void theWavHeaderIsSixteenKiloHertzMono() throws Exception {
        byte[] wav = Wav.of(speech(0.5), Recorder.RATE, Recorder.CHANNELS);
        ByteBuffer b = ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN);
        assertEquals("RIFF", new String(wav, 0, 4, StandardCharsets.US_ASCII));
        assertEquals("WAVE", new String(wav, 8, 4, StandardCharsets.US_ASCII));
        assertEquals(1, b.getShort(20), "PCM");
        assertEquals(1, b.getShort(22), "mono");
        assertEquals(16_000, b.getInt(24));
        assertEquals(16, b.getShort(34));
        assertEquals(16_000, b.getInt(40), "half a second of 16-bit samples");
        assertEquals(44 + 16_000, wav.length);
        Path f = tmp.resolve("x.wav");
        Files.write(f, wav);
        assertEquals(0.5, Wav.seconds(16_000, Recorder.RATE, Recorder.CHANNELS));
    }

    @Test
    void asciiAndNarrow() {
        dictation.toggle();
        assertEquals("* recording - 0s - Ctrl+G stops - Esc cancels", dictation.render(0, false, 80));
        String narrow = dictation.render(0, true, 20);
        assertEquals(19, narrow.length());
        assertTrue(narrow.endsWith("…"));
    }

    @Test
    void anotherRecorderCanSayItIsntAvailable() {
        // On a system other than macOS and Linux, Ctrl+G says so rather than failing quietly.
        String os = System.getProperty("os.name");
        try {
            System.setProperty("os.name", "Plan 9");
            DictationException e = assertThrows(
                    DictationException.class, () -> Recorder.forThisSystem().start());
            assertEquals("no-recorder", e.reason);
        } finally {
            System.setProperty("os.name", os);
        }
    }
}
