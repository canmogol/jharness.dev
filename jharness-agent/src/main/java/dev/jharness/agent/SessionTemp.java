package dev.jharness.agent;

import dev.jharness.lsp.NonBlockingFolder;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * A session's temp folder ({@code jharness-…}: the children's temp folder, the proxy socket, Maven's settings). It goes when
 * the session closes, after its processes stopped. One of them may have left another that still writes there, so it is
 * removed without following a link ({@link NonBlockingFolder#deleteTree}). A killed session's stays: nothing tells it for
 * sure from a running one's, and what a build wrote there isn't to be trusted.
 */
record SessionTemp(Path dir) implements AutoCloseable {

    static SessionTemp create() throws IOException {
        return new SessionTemp(Files.createTempDirectory("jharness-"));
    }

    /** Removes the folder; best effort. */
    @Override
    public void close() {
        NonBlockingFolder.deleteTree(dir);
    }
}
