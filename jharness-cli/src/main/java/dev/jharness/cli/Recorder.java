package dev.jharness.cli;

/**
 * Spec 111, D-145: records the default microphone as 16 kHz, 16-bit, mono PCM, inside this binary, through the operating
 * system's own audio API: AudioQueue on macOS, ALSA on Linux. Started with {@link #start}, ended with {@link #stop} (the
 * audio) or {@link #cancel} (nothing). One recording per instance.
 */
interface Recorder {

    int RATE = 16_000;
    int CHANNELS = 1;
    /** The longest recording: it stops by itself after this many seconds. */
    int MAX_SECONDS = 300;

    /**
     * Spec 147: {@code blocks} gets each block of audio as it is recorded (about 100 ms of PCM, a copy), on the recorder's
     * own thread, for the live text. Set before {@link #start}. A recorder without it leaves the audio to {@link #stop}.
     */
    default void listen(java.util.function.Consumer<byte[]> blocks) {
        // Nothing streams: stop() returns it all.
    }

    /** Starts recording; throws when there is no input device or no permission, with a message for the user. */
    void start() throws DictationException;

    /** Stops and returns the recorded PCM. */
    byte[] stop() throws DictationException;

    /** Stops and drops the audio. */
    void cancel();

    /** Whether it stopped by itself (the time limit, or the device went away). */
    boolean ended();

    /** Gives a block to the listener; its failure never stops the recording (spec 147). */
    static void hand(java.util.function.Consumer<byte[]> blocks, byte[] block) {
        try {
            blocks.accept(block);
        } catch (RuntimeException e) {
            // The live text is a preview: the whole recording still comes from stop().
        }
    }

    /** The recorder for this operating system, or one that says dictation isn't available here. */
    static Recorder forThisSystem() {
        String os = System.getProperty("os.name", "").toLowerCase(java.util.Locale.ROOT);
        if (os.contains("mac")) {
            return new MacRecorder();
        }
        if (os.contains("linux")) {
            return new AlsaRecorder();
        }
        return new Recorder() {
            @Override
            public void start() throws DictationException {
                throw new DictationException("no-recorder", "dictation records on macOS and Linux only");
            }

            @Override
            public byte[] stop() {
                return new byte[0];
            }

            @Override
            public void cancel() {
                // Nothing was recorded.
            }

            @Override
            public boolean ended() {
                return true;
            }
        };
    }
}
