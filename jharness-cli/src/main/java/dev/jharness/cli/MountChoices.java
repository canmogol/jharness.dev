package dev.jharness.cli;

import dev.jharness.events.RealPath;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;

/**
 * Spec 089: the folders Tab offers after {@code /mount}. With nothing typed, the folders next to the workspace, then
 * {@code ~/} and {@code /} to start from the home folder or the root. After {@code ~/…} or {@code /…}, the folders in the
 * typed folder whose names start with what follows the last {@code /}. Each choice ends with {@code /}, so Tab goes on
 * into it. Hidden folders show only when the name typed starts with a dot; the workspace and {@code ~/.jharness}, which
 * can't be mounted, never show.
 */
final class MountChoices {

    static final int MAX = 500;

    private MountChoices() {}

    static List<String> folders(String word, Path workspace, Path home) {
        Path ws = real(workspace);
        Path jharness = real(home.resolve(".jharness"));
        if (word.isEmpty()) {
            List<String> out = new ArrayList<>();
            Path parent = workspace.toAbsolutePath().normalize().getParent();
            if (parent != null) {
                list(parent, "", ws, jharness).forEach(n -> out.add(parent.resolve(n) + "/"));
            }
            out.add("~/");
            out.add("/");
            return out;
        }
        if (word.equals("~")) {
            return List.of("~/");
        }
        if (!word.startsWith("~/") && !word.startsWith("/")) {
            return List.of();
        }
        int slash = word.lastIndexOf('/');
        String typed = word.substring(0, slash + 1);
        String prefix = word.substring(slash + 1);
        Path dir = typed.startsWith("~/") ? home.resolve(typed.substring(2)) : Path.of(typed);
        return list(dir, prefix, ws, jharness).stream()
                .map(n -> typed + n + "/")
                .toList();
    }

    /** The names of the folders in {@code dir} that start with {@code prefix}, sorted, at most {@link #MAX}. */
    private static List<String> list(Path dir, String prefix, Path ws, Path jharness) {
        if (RealPath.reserved(dir.toAbsolutePath()) || !Files.isDirectory(dir)) {
            return List.of();
        }
        try (Stream<Path> s = Files.list(dir)) {
            return s.filter(p -> {
                        String n = p.getFileName().toString();
                        if (!n.startsWith(prefix)
                                || !prefix.startsWith(".") && n.startsWith(".")
                                || !Files.isDirectory(p)) {
                            return false;
                        }
                        Path r = real(p);
                        return r != null && !r.equals(ws) && !r.equals(jharness);
                    })
                    .map(p -> p.getFileName().toString())
                    .sorted(String.CASE_INSENSITIVE_ORDER)
                    .limit(MAX)
                    .toList();
        } catch (IOException | SecurityException e) {
            return List.of();
        }
    }

    /** Null for a link to a path that can't be mounted ({@link RealPath#reserved}). */
    private static Path real(Path p) {
        try {
            return RealPath.orAbsolute(p);
        } catch (java.io.UncheckedIOException e) {
            return null;
        }
    }
}
