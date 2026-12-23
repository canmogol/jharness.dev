package dev.jharness.agent;

import java.io.IOException;
import java.nio.channels.FileChannel;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.UserPrincipal;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * A session's temp folder ({@code jharness-…}: the children's temp folder, the proxy socket, Maven's settings). It goes when
 * the session closes. Spec 228: one that was killed, as when its terminal window closes, leaves the folder, and a later
 * start removes it. The session holds a lock on a file in the folder; the system lets go of it when the process ends,
 * however it ends, so a folder whose lock is free is a leftover. A folder without the file isn't judged.
 */
final class SessionTemp implements AutoCloseable {

    static final String PREFIX = "jharness-";
    /** In the folder itself, which no child may write (only its {@code tmp}). */
    static final String LOCK = "session.lock";

    /** This process's own: opening and closing one's lock file again would let go of its lock (POSIX). */
    private static final Set<Path> MINE = ConcurrentHashMap.newKeySet();

    private final Path dir;
    private final FileChannel lock;

    private SessionTemp(Path dir, FileChannel lock) {
        this.dir = dir;
        this.lock = lock;
    }

    static SessionTemp create(Path parent) throws IOException {
        Path dir = Files.createTempDirectory(parent, PREFIX).toRealPath();
        MINE.add(dir);
        // Locked under another name first, so no sweep finds the file and its lock still free.
        Path starting = dir.resolve(LOCK + ".new");
        FileChannel lock = FileChannel.open(starting, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE);
        if (lock.tryLock() != null) {
            Files.move(starting, dir.resolve(LOCK), StandardCopyOption.ATOMIC_MOVE);
        }
        return new SessionTemp(dir, lock);
    }

    Path dir() {
        return dir;
    }

    /** Removes the folder; best effort. */
    @Override
    public void close() {
        delete(dir);
        try {
            lock.close();
        } catch (IOException e) {
            // The process's end lets go of it.
        }
        MINE.remove(dir);
    }

    /** {@link #sweep} of the system's temp folder, without holding up the start: a build may have left a lot. */
    static void sweepInBackground() {
        Path parent = Path.of(System.getProperty("java.io.tmpdir"));
        Thread.ofPlatform().name("jharness-temp-sweep").daemon().start(() -> sweep(parent));
    }

    /** Removes what killed sessions of this user left in {@code parent}; how many folders. */
    static int sweep(Path parent) {
        int removed = 0;
        try {
            Path real = parent.toRealPath();
            // The owner a file of ours gets, from our newest folder; user.name need not be the file system's name.
            UserPrincipal me = null;
            for (Path m : MINE) {
                me = Files.getOwner(m, LinkOption.NOFOLLOW_LINKS);
                break;
            }
            if (me == null) {
                me = Files.getOwner(Path.of(System.getProperty("user.home")));
            }
            try (DirectoryStream<Path> all = Files.newDirectoryStream(real, PREFIX + "*")) {
                for (Path d : all) {
                    if (remove(d, me)) {
                        removed++;
                    }
                }
            }
        } catch (IOException | RuntimeException e) {
            // Best effort; the next start tries again.
        }
        return removed;
    }

    /** Removes {@code dir} if it is a killed session's folder of the user {@code me}; whether it did. */
    static boolean remove(Path dir, UserPrincipal me) {
        Path file = dir.resolve(LOCK);
        try {
            if (MINE.contains(dir)
                    || !Files.isDirectory(dir, LinkOption.NOFOLLOW_LINKS)
                    || !Files.getOwner(dir, LinkOption.NOFOLLOW_LINKS).equals(me)
                    || !Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) {
                return false;
            }
            try (FileChannel c = FileChannel.open(file, StandardOpenOption.WRITE, LinkOption.NOFOLLOW_LINKS)) {
                // Held while deleting, so two starts don't remove one folder at once.
                if (c.tryLock() == null) {
                    return false;
                }
                delete(dir);
            }
            return !Files.exists(dir, LinkOption.NOFOLLOW_LINKS);
        } catch (IOException | RuntimeException e) {
            return false;
        }
    }

    /** Best effort, no link followed; the lock file goes last, so a folder left half-way is still known as a leftover. */
    private static void delete(Path root) {
        Path lock = root.resolve(LOCK);
        try (var walk = Files.walk(root)) {
            walk.sorted(java.util.Comparator.reverseOrder())
                    .filter(f -> !f.equals(lock) && !f.equals(root))
                    .forEach(SessionTemp::deleteOne);
        } catch (IOException | java.io.UncheckedIOException e) {
            // already gone, or a folder that can't be read
        }
        try (var left = Files.list(root)) {
            if (left.allMatch(lock::equals)) {
                deleteOne(lock);
                deleteOne(root);
            }
        } catch (IOException e) {
            // already gone
        }
    }

    private static void deleteOne(Path f) {
        try {
            Files.deleteIfExists(f);
        } catch (IOException e) {
            // left for the next start
        }
    }
}
