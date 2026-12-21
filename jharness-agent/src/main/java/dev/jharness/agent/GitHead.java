package dev.jharness.agent;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.regex.Pattern;

/**
 * Spec 137 (D-172): the workspace's git branch, read from {@code HEAD} by the host without starting a process. Finds the
 * nearest {@code .git} at or above the workspace: a folder, or a file with {@code gitdir: PATH} (a worktree or a
 * submodule), whose {@code HEAD} is read instead. Only regular files are read, never through a link, at most
 * {@link #MAX_BYTES} each; anything else means "no branch". The name comes back as written: callers escape it.
 */
public final class GitHead {

    /** The largest {@code .git} or {@code HEAD} file read; a real one is under 300 bytes. */
    static final int MAX_BYTES = 4096;
    /** How many folders up from the workspace are looked at for {@code .git}. */
    static final int MAX_UP = 64;

    private static final Pattern HEX = Pattern.compile("[0-9a-f]{40}|[0-9a-f]{64}");

    private GitHead() {}

    /**
     * What HEAD names: a branch, or for a detached HEAD the first 7 hex digits of the commit.
     *
     * @param name the branch name (as written, up to {@link #MAX_BYTES}) or the short commit id
     */
    public record Head(String name, boolean detached) {}

    /** The workspace's HEAD, or null outside a git working tree or when it can't be read safely. */
    public static Head read(Path workspace) {
        Path dir = workspace.toAbsolutePath().normalize();
        for (int up = 0; dir != null && up <= MAX_UP; up++, dir = dir.getParent()) {
            Path dotGit = dir.resolve(".git");
            BasicFileAttributes a = attributes(dotGit);
            if (a == null) {
                continue;
            }
            if (a.isDirectory()) {
                return head(dotGit.resolve("HEAD"));
            }
            if (!a.isRegularFile()) {
                // A link or anything else is not followed.
                return null;
            }
            String text = small(dotGit, a);
            if (text == null || !text.startsWith("gitdir:")) {
                return null;
            }
            String target = firstLine(text.substring("gitdir:".length())).strip();
            if (target.isEmpty() || target.indexOf('\0') >= 0) {
                return null;
            }
            Path gitDir;
            try {
                gitDir = dir.resolve(target).normalize();
            } catch (RuntimeException e) {
                return null;
            }
            BasicFileAttributes g = attributes(gitDir);
            return g != null && g.isDirectory() ? head(gitDir.resolve("HEAD")) : null;
        }
        return null;
    }

    /** Parses a HEAD file: {@code ref: refs/heads/NAME}, another {@code ref:}, or a commit id. */
    static Head parse(String text) {
        String line = firstLine(text).strip();
        if (line.startsWith("ref:")) {
            String ref = line.substring("ref:".length()).strip();
            if (ref.isEmpty()) {
                return null;
            }
            return new Head(ref.startsWith("refs/heads/") ? ref.substring("refs/heads/".length()) : ref, false);
        }
        return HEX.matcher(line).matches() ? new Head(line.substring(0, 7), true) : null;
    }

    private static Head head(Path file) {
        BasicFileAttributes a = attributes(file);
        if (a == null || !a.isRegularFile()) {
            return null;
        }
        String text = small(file, a);
        return text == null ? null : parse(text);
    }

    private static BasicFileAttributes attributes(Path p) {
        try {
            return Files.readAttributes(p, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        } catch (IOException | RuntimeException e) {
            // Missing (most folders have no .git) or unreadable: no branch here.
            return null;
        }
    }

    /** A regular file's text, or null when it is larger than {@link #MAX_BYTES} or can't be read. */
    private static String small(Path p, BasicFileAttributes a) {
        if (a.size() > MAX_BYTES) {
            return null;
        }
        try (InputStream in = Files.newInputStream(p, StandardOpenOption.READ, LinkOption.NOFOLLOW_LINKS)) {
            byte[] b = in.readNBytes(MAX_BYTES + 1);
            return b.length > MAX_BYTES ? null : new String(b, StandardCharsets.UTF_8);
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }

    private static String firstLine(String s) {
        int n = s.indexOf('\n');
        return n < 0 ? s : s.substring(0, n);
    }
}
