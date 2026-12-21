package dev.jharness.cli;

import static java.lang.foreign.ValueLayout.ADDRESS;
import static java.lang.foreign.ValueLayout.JAVA_BYTE;
import static java.lang.foreign.ValueLayout.JAVA_INT;
import static java.lang.foreign.ValueLayout.JAVA_LONG;

import java.io.ByteArrayOutputStream;
import java.lang.foreign.Arena;
import java.lang.foreign.FunctionDescriptor;
import java.lang.foreign.Linker;
import java.lang.foreign.MemorySegment;
import java.lang.foreign.SymbolLookup;
import java.lang.invoke.MethodHandle;

/**
 * Spec 111: records through ALSA's {@code libasound.so.2}, which every Linux desktop has, from the {@code default}
 * capture device (PulseAudio and PipeWire provide it too). A named thread reads 100 ms at a time until stopped.
 */
@SuppressWarnings("restricted")
final class AlsaRecorder implements Recorder {

    private static final int CAPTURE = 1;
    private static final int FORMAT_S16_LE = 2;
    private static final int ACCESS_RW_INTERLEAVED = 3;
    private static final long FRAMES = RATE / 10;

    private final ByteArrayOutputStream pcm = new ByteArrayOutputStream();
    private Arena arena;
    private MethodHandle readi;
    private MethodHandle recover;
    private MethodHandle close;
    private MethodHandle strerror;
    private MemorySegment handle = MemorySegment.NULL;
    private Thread reader;
    private volatile boolean stopping;
    private volatile boolean ended;
    private volatile DictationException failure;
    private volatile java.util.function.Consumer<byte[]> blocks = b -> {};

    @Override
    public void listen(java.util.function.Consumer<byte[]> blocks) {
        this.blocks = blocks;
    }

    @Override
    // The arena is an automatic one, which the garbage collector frees; nothing closes it.
    @SuppressWarnings("MustBeClosedChecker")
    public void start() throws DictationException {
        Linker linker = Linker.nativeLinker();
        // Freed by the garbage collector once the recorder is gone: Native Image supports shared arenas only with an
        // extra option, and the memory is a few kilobytes.
        arena = Arena.ofAuto();
        SymbolLookup lib;
        try {
            lib = SymbolLookup.libraryLookup("libasound.so.2", arena);
        } catch (IllegalArgumentException e) {
            throw new DictationException(
                    "no-device", "dictation needs ALSA's libasound.so.2 (the alsa-lib package), which isn't installed");
        } catch (RuntimeException | Error e) {
            throw new DictationException("no-device", "ALSA can't be loaded: " + e);
        }
        MethodHandle open;
        MethodHandle setParams;
        try {
            open = linker.downcallHandle(
                    lib.find("snd_pcm_open").orElseThrow(),
                    FunctionDescriptor.of(JAVA_INT, ADDRESS, ADDRESS, JAVA_INT, JAVA_INT));
            setParams = linker.downcallHandle(
                    lib.find("snd_pcm_set_params").orElseThrow(),
                    FunctionDescriptor.of(
                            JAVA_INT, ADDRESS, JAVA_INT, JAVA_INT, JAVA_INT, JAVA_INT, JAVA_INT, JAVA_INT));
            readi = linker.downcallHandle(
                    lib.find("snd_pcm_readi").orElseThrow(),
                    FunctionDescriptor.of(JAVA_LONG, ADDRESS, ADDRESS, JAVA_LONG));
            recover = linker.downcallHandle(
                    lib.find("snd_pcm_recover").orElseThrow(),
                    FunctionDescriptor.of(JAVA_INT, ADDRESS, JAVA_INT, JAVA_INT));
            close = linker.downcallHandle(
                    lib.find("snd_pcm_close").orElseThrow(), FunctionDescriptor.of(JAVA_INT, ADDRESS));
            strerror = linker.downcallHandle(
                    lib.find("snd_strerror").orElseThrow(), FunctionDescriptor.of(ADDRESS, JAVA_INT));
        } catch (RuntimeException | Error e) {
            throw new DictationException("no-device", "ALSA's functions can't be called: " + e);
        }
        try {
            MemorySegment out = arena.allocate(ADDRESS);
            int rc = (int) open.invokeExact(out, arena.allocateFrom("default"), CAPTURE, 0);
            if (rc < 0) {
                throw new DictationException(
                        "no-device", "no microphone: ALSA can't open the default capture device (" + error(rc) + ")");
            }
            handle = out.get(ADDRESS, 0);
            rc = (int) setParams.invokeExact(handle, FORMAT_S16_LE, ACCESS_RW_INTERLEAVED, CHANNELS, RATE, 1, 500_000);
            if (rc < 0) {
                closeDevice();
                throw new DictationException(
                        "no-device", "the microphone can't record 16 kHz mono (" + error(rc) + ")");
            }
        } catch (DictationException e) {
            throw e;
        } catch (Throwable t) {
            closeDevice();
            throw new DictationException("no-device", "ALSA failed: " + t);
        }
        reader =
                Thread.ofPlatform().name("jharness-dictation-alsa").daemon(true).start(this::read);
    }

    private void read() {
        MemorySegment buf = arena.allocate(FRAMES * 2 * CHANNELS);
        long max = (long) MAX_SECONDS * RATE * 2 * CHANNELS;
        try {
            while (!stopping) {
                long n = (long) readi.invokeExact(handle, buf, FRAMES);
                if (n < 0) {
                    int r = (int) recover.invokeExact(handle, (int) n, 1);
                    if (r < 0) {
                        failure = new DictationException("device-lost", "the microphone stopped: " + error(r));
                        break;
                    }
                    continue;
                }
                byte[] block = buf.asSlice(0, n * 2 * CHANNELS).toArray(JAVA_BYTE);
                pcm.write(block);
                Recorder.hand(blocks, block);
                if (pcm.size() >= max) {
                    break;
                }
            }
        } catch (Throwable t) {
            failure = new DictationException("device-lost", "the microphone stopped: " + t);
        }
        ended = true;
    }

    private String error(int rc) {
        try {
            return ((MemorySegment) strerror.invokeExact(rc)).reinterpret(256).getString(0);
        } catch (Throwable t) {
            return "error " + rc;
        }
    }

    private void closeDevice() {
        if (!MemorySegment.NULL.equals(handle)) {
            try {
                int _ = (int) close.invokeExact(handle);
            } catch (Throwable t) {
                // Closing is best effort; the device is released when the process ends.
            }
            handle = MemorySegment.NULL;
        }
    }

    private void finish() {
        stopping = true;
        Thread t = reader;
        if (t != null) {
            try {
                t.join(2_000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        if (t == null || !t.isAlive()) {
            closeDevice();
        }
    }

    @Override
    public byte[] stop() throws DictationException {
        finish();
        if (failure != null && pcm.size() == 0) {
            throw failure;
        }
        return pcm.toByteArray();
    }

    @Override
    public void cancel() {
        finish();
    }

    @Override
    public boolean ended() {
        return ended;
    }
}
