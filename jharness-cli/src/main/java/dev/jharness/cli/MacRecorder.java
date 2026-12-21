package dev.jharness.cli;

import static java.lang.foreign.ValueLayout.ADDRESS;
import static java.lang.foreign.ValueLayout.JAVA_BYTE;
import static java.lang.foreign.ValueLayout.JAVA_DOUBLE;
import static java.lang.foreign.ValueLayout.JAVA_INT;

import java.io.ByteArrayOutputStream;
import java.lang.foreign.Arena;
import java.lang.foreign.FunctionDescriptor;
import java.lang.foreign.Linker;
import java.lang.foreign.MemorySegment;
import java.lang.foreign.SymbolLookup;
import java.lang.invoke.MethodHandle;
import java.lang.invoke.MethodHandles;
import java.lang.invoke.MethodType;

/**
 * Spec 111: records through macOS's AudioQueue (AudioToolbox), from the default input. AudioQueue calls back on its own
 * thread with each filled buffer; the callback copies it and hands it back. The first recording makes macOS ask whether
 * the terminal may use the microphone; when it may not, the audio is silence, which {@link Dictation} reports.
 */
@SuppressWarnings("restricted")
final class MacRecorder implements Recorder {

    private static final int LINEAR_PCM = 0x6C70636D; // 'lpcm'
    private static final int SIGNED_PACKED = 4 | 8;
    private static final int BUFFERS = 3;
    private static final int BUFFER_BYTES = RATE / 10 * 2 * CHANNELS;
    /** AudioQueueBuffer: mAudioData at 8, mAudioDataByteSize at 16 (64-bit). */
    private static final long DATA = 8;

    private static final long DATA_SIZE = 16;

    private final ByteArrayOutputStream pcm = new ByteArrayOutputStream();
    private Arena arena;
    private MethodHandle enqueue;
    private MethodHandle stopQueue;
    private MethodHandle dispose;
    private MemorySegment queue = MemorySegment.NULL;
    private volatile boolean stopping;
    private volatile boolean ended;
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
        try {
            // Freed by the garbage collector once the recorder is gone (Native Image supports shared arenas only with
            // an
            // extra option). The field keeps the upcall stub alive while the queue may call it.
            arena = Arena.ofAuto();
            SymbolLookup lib =
                    SymbolLookup.libraryLookup("/System/Library/Frameworks/AudioToolbox.framework/AudioToolbox", arena);
            MethodHandle newInput = linker.downcallHandle(
                    lib.find("AudioQueueNewInput").orElseThrow(),
                    FunctionDescriptor.of(JAVA_INT, ADDRESS, ADDRESS, ADDRESS, ADDRESS, ADDRESS, JAVA_INT, ADDRESS));
            MethodHandle allocate = linker.downcallHandle(
                    lib.find("AudioQueueAllocateBuffer").orElseThrow(),
                    FunctionDescriptor.of(JAVA_INT, ADDRESS, JAVA_INT, ADDRESS));
            enqueue = linker.downcallHandle(
                    lib.find("AudioQueueEnqueueBuffer").orElseThrow(),
                    FunctionDescriptor.of(JAVA_INT, ADDRESS, ADDRESS, JAVA_INT, ADDRESS));
            MethodHandle startQueue = linker.downcallHandle(
                    lib.find("AudioQueueStart").orElseThrow(), FunctionDescriptor.of(JAVA_INT, ADDRESS, ADDRESS));
            stopQueue = linker.downcallHandle(
                    lib.find("AudioQueueStop").orElseThrow(), FunctionDescriptor.of(JAVA_INT, ADDRESS, JAVA_BYTE));
            dispose = linker.downcallHandle(
                    lib.find("AudioQueueDispose").orElseThrow(), FunctionDescriptor.of(JAVA_INT, ADDRESS, JAVA_BYTE));

            MemorySegment format = arena.allocate(40, 8);
            format.set(JAVA_DOUBLE, 0, RATE);
            format.set(JAVA_INT, 8, LINEAR_PCM);
            format.set(JAVA_INT, 12, SIGNED_PACKED);
            format.set(JAVA_INT, 16, 2 * CHANNELS);
            format.set(JAVA_INT, 20, 1);
            format.set(JAVA_INT, 24, 2 * CHANNELS);
            format.set(JAVA_INT, 28, CHANNELS);
            format.set(JAVA_INT, 32, 16);

            MethodHandle target = MethodHandles.lookup()
                    .findVirtual(
                            MacRecorder.class,
                            "filled",
                            MethodType.methodType(
                                    void.class,
                                    MemorySegment.class,
                                    MemorySegment.class,
                                    MemorySegment.class,
                                    MemorySegment.class,
                                    int.class,
                                    MemorySegment.class))
                    .bindTo(this);
            MemorySegment callback = linker.upcallStub(
                    target, FunctionDescriptor.ofVoid(ADDRESS, ADDRESS, ADDRESS, ADDRESS, JAVA_INT, ADDRESS), arena);
            MemorySegment out = arena.allocate(ADDRESS);
            int rc = (int) newInput.invokeExact(
                    format, callback, MemorySegment.NULL, MemorySegment.NULL, MemorySegment.NULL, 0, out);
            if (rc != 0) {
                throw new DictationException(
                        "no-device",
                        "no microphone: AudioQueue can't record from the default input (OSStatus " + rc + ")");
            }
            queue = out.get(ADDRESS, 0);
            for (int i = 0; i < BUFFERS; i++) {
                MemorySegment b = arena.allocate(ADDRESS);
                rc = (int) allocate.invokeExact(queue, BUFFER_BYTES, b);
                if (rc == 0) {
                    rc = (int) enqueue.invokeExact(queue, b.get(ADDRESS, 0), 0, MemorySegment.NULL);
                }
                if (rc != 0) {
                    throw new DictationException(
                            "no-device", "AudioQueue can't set up its buffers (OSStatus " + rc + ")");
                }
            }
            rc = (int) startQueue.invokeExact(queue, MemorySegment.NULL);
            if (rc != 0) {
                throw new DictationException(
                        "no-device",
                        "the microphone didn't start (OSStatus " + rc
                                + "); is an input device connected and chosen in System Settings → Sound → Input?");
            }
        } catch (DictationException e) {
            release();
            throw e;
        } catch (Throwable t) {
            release();
            throw new DictationException("no-device", "AudioQueue failed: " + t);
        }
    }

    /** AudioQueue's input callback, on its own thread: keep the audio and give the buffer back. */
    @SuppressWarnings("unused")
    private void filled(
            MemorySegment user,
            MemorySegment aq,
            MemorySegment buffer,
            MemorySegment time,
            int packets,
            MemorySegment descs) {
        try {
            MemorySegment b = buffer.reinterpret(40);
            int size = b.get(JAVA_INT, DATA_SIZE);
            MemorySegment data = b.get(ADDRESS, DATA).reinterpret(size);
            byte[] block = null;
            synchronized (pcm) {
                if (!stopping && pcm.size() < (long) MAX_SECONDS * RATE * 2 * CHANNELS) {
                    block = data.toArray(JAVA_BYTE);
                    pcm.write(block, 0, size);
                } else {
                    ended = true;
                }
            }
            if (block != null) {
                Recorder.hand(blocks, block);
            }
            if (!stopping && !ended) {
                int _ = (int) enqueue.invokeExact(aq, buffer, 0, MemorySegment.NULL);
            }
        } catch (Throwable t) {
            // An upcall must not throw: the process would end. The recording stops instead.
            ended = true;
        }
    }

    private void release() {
        stopping = true;
        if (!MemorySegment.NULL.equals(queue)) {
            try {
                // Boolean inImmediate is an unsigned char.
                int _ = (int) stopQueue.invokeExact(queue, (byte) 1);
                int _ = (int) dispose.invokeExact(queue, (byte) 1);
            } catch (Throwable t) {
                // Best effort; the queue goes when the process ends.
            }
            queue = MemorySegment.NULL;
        }
    }

    @Override
    public byte[] stop() {
        release();
        synchronized (pcm) {
            return pcm.toByteArray();
        }
    }

    @Override
    public void cancel() {
        release();
    }

    @Override
    public boolean ended() {
        return ended;
    }
}
