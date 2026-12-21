package dev.jharness.net.models;

/**
 * A model JHarness can download for local use (spec 075): one pinned file and its checksum.
 *
 * @param name the name {@code jharness models} uses, such as {@code laya}
 * @param file the file name in the models folder
 * @param url the pinned download address (a fixed revision)
 * @param sha256 the file's SHA-256, lower-case hex
 * @param bytes the file's size
 * @param license the model's license
 * @param source where the model is published
 * @param description one line on what it is and what JHarness uses it for
 */
public record LocalModel(
        String name,
        String file,
        String url,
        String sha256,
        long bytes,
        String license,
        String source,
        String description) {

    /** The size in megabytes, as the CLI shows it. */
    public String size() {
        return Math.round(bytes / 1_000_000.0) + " MB";
    }
}
