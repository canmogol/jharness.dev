package dev.jharness.process;

/**
 * @param output the last {@code outputChars} characters of combined stdout and stderr (D-028)
 * @param truncated whether {@code output} was cut
 * @param full up to {@link ProcessRunner#FULL_OUTPUT_CHARS} characters from the start, for parsing and the session log
 * @param fullTruncated whether {@code full} was cut
 * @param unlisted spec 197: paths a failed run's output names that the child's root on Linux didn't hold
 */
public record ProcessResult(
        int exitCode,
        String output,
        boolean truncated,
        String full,
        boolean fullTruncated,
        boolean timedOut,
        long durationMs,
        java.util.List<String> unlisted) {

    public ProcessResult {
        unlisted = java.util.List.copyOf(unlisted);
    }

    public ProcessResult(
            int exitCode,
            String output,
            boolean truncated,
            String full,
            boolean fullTruncated,
            boolean timedOut,
            long durationMs) {
        this(exitCode, output, truncated, full, fullTruncated, timedOut, durationMs, java.util.List.of());
    }

    /** The same result, naming these unlisted paths. */
    public ProcessResult withUnlisted(java.util.List<String> paths) {
        return new ProcessResult(exitCode, output, truncated, full, fullTruncated, timedOut, durationMs, paths);
    }
}
