package dev.jharness.security;

import java.nio.file.Path;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * The files and folders that are hidden because a deny-listed link leads to them (D-257), for one session: its file policy,
 * its subagents and its sandbox share one list. A folder on it counts with everything in it. What is on it stays until the
 * session ends, whatever happens to the link.
 */
public final class LinkedFiles {

    private final Set<Path> paths = ConcurrentHashMap.newKeySet();
    /** The same by {@link Spelling#key}: two files whose names differ only in case are two paths and one key. */
    private final Set<Path> keys = ConcurrentHashMap.newKeySet();

    /** @param real an absolute path as the disk has it; never the workspace or a folder above it */
    public void add(Path real) {
        Path p = real.toAbsolutePath().normalize();
        paths.add(p);
        keys.add(key(p));
    }

    /** Whether {@code absolute} is on the list or lies in a folder on it, by name, in any spelling. */
    public boolean holds(Path absolute) {
        if (keys.isEmpty()) {
            return false;
        }
        for (Path up = key(absolute.normalize()); up != null; up = up.getParent()) {
            if (keys.contains(up)) {
                return true;
            }
        }
        return false;
    }

    /** What is on the list now. */
    public List<Path> paths() {
        return List.copyOf(paths);
    }

    private static Path key(Path p) {
        return Path.of(Spelling.key(p.toString()));
    }
}
