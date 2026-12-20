package dev.jharness.cli;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/** Spec 111: a WAV file around recorded PCM, the input {@code whisper-cli} reads. */
final class Wav {

    private Wav() {}

    /**
     * A RIFF WAVE file: 16-bit little-endian PCM.
     *
     * @param pcm the samples, little-endian 16-bit, interleaved
     */
    static byte[] of(byte[] pcm, int rate, int channels) {
        int dataSize = pcm.length - pcm.length % (2 * channels);
        ByteBuffer b = ByteBuffer.allocate(44 + dataSize).order(ByteOrder.LITTLE_ENDIAN);
        b.put("RIFF".getBytes(java.nio.charset.StandardCharsets.US_ASCII))
                .putInt(36 + dataSize)
                .put("WAVE".getBytes(java.nio.charset.StandardCharsets.US_ASCII));
        b.put("fmt ".getBytes(java.nio.charset.StandardCharsets.US_ASCII))
                .putInt(16)
                .putShort((short) 1)
                .putShort((short) channels)
                .putInt(rate)
                .putInt(rate * channels * 2)
                .putShort((short) (channels * 2))
                .putShort((short) 16);
        b.put("data".getBytes(java.nio.charset.StandardCharsets.US_ASCII))
                .putInt(dataSize)
                .put(pcm, 0, dataSize);
        return b.array();
    }

    /** Seconds of audio in 16-bit PCM. */
    static double seconds(int bytes, int rate, int channels) {
        return bytes / (2.0 * rate * channels);
    }
}
