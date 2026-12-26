package dev.jharness.sandbox;

import dev.jharness.security.FilePolicy;
import java.io.IOException;
import java.nio.channels.SeekableByteChannel;
import java.nio.file.Path;
import java.util.Comparator;

/**
 * Reads a file at the very path the file policy checked: opened through the folders from its root (the workspace or its
 * mount) without following a link, so one swapped since the check for a link, or in a folder that was, is refused, never read
 * through.
 */
public final class CheckedFiles {

    private CheckedFiles() {}

    /**
     * @param data the file's start, at most as long as was asked for
     * @param size the whole file's bytes
     */
    @SuppressWarnings("ArrayRecordComponent") // handed from one read to its one reader
    public record Start(byte[] data, long size) {}

    /**
     * The first {@code max} bytes of a file.
     *
     * @throws IllegalArgumentException when it isn't the file checked any more, or a folder on the way can't be read; the message is for the user or the agent
     */
    public static Start read(FilePolicy files, FilePolicy.Target file, int max) throws IOException {
        try (SeekableByteChannel ch = open(files, file.path(), file.mounted(), file.display())) {
            long size = ch.size();
            return new Start(Reads.all(ch, Math.min(size, max)), size);
        }
    }

    /** @param shown the path as messages name it */
    static SeekableByteChannel open(FilePolicy files, Path file, boolean mounted, String shown) throws IOException {
        Path root = files.workspace().root();
        if (mounted) {
            root = files.mounts().stream()
                    .filter(file::startsWith)
                    .max(Comparator.comparingInt(Path::getNameCount))
                    .orElseThrow(() -> new IllegalArgumentException(shown + " is in no mount now"));
        }
        try {
            return PlainFiles.openForReading(root, file);
        } catch (PlainFiles.Closed e) {
            throw new IllegalArgumentException(shown + " wasn't read, as " + e.getMessage());
        } catch (PlainFiles.NotPlain e) {
            throw new IllegalArgumentException(
                    shown + " changed after it was checked (" + e.getMessage() + "); nothing was read");
        }
    }
}
