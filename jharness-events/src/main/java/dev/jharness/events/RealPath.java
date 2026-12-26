package dev.jharness.events;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.BiPredicate;
import java.util.function.Function;

/**
 * The one form of a path that JHarness compares. macOS keeps the user's files on a data volume and shows its folders at two
 * paths, {@code /Users} and {@code /System/Volumes/Data/Users}; neither is a link, so {@link Path#toRealPath} leaves both as
 * they are. Here a path has its links resolved, and then the short form when both lead to the same file. What is only on the
 * data volume, or is another folder at the short path, keeps its long form.
 *
 * <p>Use it for whatever becomes a workspace, a mount, a home, a hidden place, or is compared with one. A folder above the
 * data volume holds what the short paths name too, so a check that a folder doesn't hold a place asks for the
 * place's {@link #names}.
 *
 * <p>macOS keeps a few names at the top of the disk for itself. A path that starts with one can stand for any other and has
 * no form that could be compared, so it is refused ({@link #reserved}). Should there be another way to name a folder,
 * {@link Places} finds one it knows by what the disk says it is.
 */
public final class RealPath {

    /**
     * @param top the folder whose folders are also shown at {@code volume}
     * @param same whether two paths are one file
     * @param key what the disk says a file is, or null
     */
    record Shown(Path top, Path volume, BiPredicate<Path, Path> same, Function<Path, Object> key) {}

    /** macOS's names at the top of the disk, in capitals. */
    private static final Set<String> RESERVED = Set.of(".NOFOLLOW", ".RESOLVE", ".VOL", ".FILE");

    /** A path that starts with a {@link #reserved} name, or a link that leads to one. */
    public static final class Reserved extends IOException {
        private static final long serialVersionUID = 1L;

        private final transient Path path;

        Reserved(Path p) {
            super(p + " starts with a name macOS keeps for itself, which can stand for any folder; use the plain path");
            path = p;
        }

        /** The path itself, or the one that the link leads to. */
        public Path path() {
            return path;
        }
    }

    private static final Shown HOST = host();

    /** For tests, which show a folder of their own at a second path; null for the host's. */
    private static volatile Shown testing;

    private RealPath() {}

    private static Shown host() {
        return System.getProperty("os.name", "").startsWith("Mac")
                ? new Shown(Path.of("/"), Path.of("/System/Volumes/Data"), RealPath::sameFile, RealPath::fileKey)
                : null;
    }

    private static Shown shown() {
        Shown t = testing;
        return t != null ? t : HOST;
    }

    static void forTests(Shown s) {
        testing = s;
    }

    private static boolean sameFile(Path a, Path b) {
        try {
            // The short path itself, not a link there: /home is a link to the volume's own folder.
            return Files.isSameFile(a, b) && b.toRealPath().equals(b);
        } catch (IOException e) {
            return false;
        }
    }

    private static Object fileKey(Path p) {
        try {
            return Files.readAttributes(p, BasicFileAttributes.class).fileKey();
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }

    /** Whether an absolute path starts, in any case, with a name macOS keeps for itself at the top of the disk, or is an open file's. */
    public static boolean reserved(Path p) {
        if (shown() == null || !p.isAbsolute()) {
            return false;
        }
        Path n = p.normalize();
        return n.getNameCount() > 0 && RESERVED.contains(capitals(n, 0))
                // This process's own open files, by number.
                || n.getNameCount() > 1
                        && capitals(n, 0).equals("DEV")
                        && capitals(n, 1).equals("FD");
    }

    private static String capitals(Path p, int name) {
        return p.getName(name).toString().toUpperCase(Locale.ROOT);
    }

    private static Path plain(Path p) throws Reserved {
        if (reserved(p)) {
            throw new Reserved(p);
        }
        return p;
    }

    /** {@link Path#toRealPath}, but for a path that is or leads to a {@link #reserved} one. */
    private static Path real(Path p) throws IOException {
        return plain(plain(p).toRealPath());
    }

    /** The path of an existing file or folder. */
    public static Path of(Path p) throws IOException {
        return shorter(real(p));
    }

    /** {@link #of} when that is in {@code root}; a root above the data volume, such as /System, has what is there by the long form. */
    public static Path in(Path root, Path existing) throws IOException {
        Path real = real(existing);
        Path one = shorter(real);
        return one.startsWith(root) ? one : real;
    }

    /**
     * {@link #of}, or when the path can't be read, its absolute form as written.
     *
     * @throws UncheckedIOException with {@link Reserved} for such a path
     */
    public static Path orAbsolute(Path p) {
        Path a = p.toAbsolutePath().normalize();
        if (shown() == null && !Files.exists(p)) {
            return a; // as below, without the cost of an exception for each name that isn't there
        }
        try {
            plain(a);
            return of(p);
        } catch (Reserved e) {
            throw new UncheckedIOException(e);
        } catch (IOException e) {
            Shown s = shown();
            if (s == null) {
                return a;
            }
            try {
                // Not there yet: the folders above may be shown twice all the same.
                Path real = ofExisting(a);
                Path volume = real(existing(a));
                return volume.startsWith(s.volume()) ? real : a;
            } catch (Reserved x) {
                throw new UncheckedIOException(x);
            } catch (IOException x) {
                return a;
            }
        }
    }

    /** {@link #of} for the longest part of an absolute path that exists, and the rest as written. */
    public static Path ofExisting(Path absolute) throws IOException {
        Path a = plain(absolute.normalize());
        Path there = existing(a);
        return of(there).resolve(there.relativize(a)).normalize();
    }

    private static Path existing(Path a) throws IOException {
        for (Path at = a; at != null; at = at.getParent()) {
            if (Files.exists(at)) {
                return at;
            }
        }
        throw new NoSuchFileException(a.toString());
    }

    /** Without the volume's prefix when the short path is the same file; links are left as they are. */
    public static Path shorter(Path absolute) {
        Shown s = shown();
        if (s == null || !absolute.startsWith(s.volume())) {
            return absolute;
        }
        for (Path at = absolute; at != null && !at.equals(s.volume()); at = at.getParent()) {
            // A link, and what is behind one, is reached through the folder that holds it, which decides.
            if (Files.exists(at, LinkOption.NOFOLLOW_LINKS)
                    && s.same().test(at, s.top().resolve(s.volume().relativize(at)))) {
                return s.top().resolve(s.volume().relativize(absolute));
            }
        }
        return absolute;
    }

    /** An absolute path and, when its folders are shown there too, its form on the data volume. */
    public static List<Path> names(Path absolute) {
        Shown s = shown();
        return s == null || !absolute.startsWith(s.top()) || absolute.startsWith(s.volume())
                ? List.of(absolute)
                : List.of(absolute, s.volume().resolve(s.top().relativize(absolute)));
    }

    /**
     * Existing folders and files by what the disk says they are, so that one is found by any path that leads to it: a mount
     * that shows a folder again, or a name for it that this class doesn't know.
     */
    public static final class Places {

        private final Map<Object, Path> byKey = new HashMap<>();

        public Places(Collection<Path> places) {
            for (Path p : places) {
                Object k = key(p);
                if (k != null) {
                    byKey.putIfAbsent(k, p);
                }
            }
        }

        private static Object key(Path p) {
            Shown s = shown();
            return s == null ? fileKey(p) : s.key().apply(p);
        }

        /** The path by the nearest of these places that it is or lies in, or null when it is in none. */
        public Path by(Path absolute) {
            for (Path at = absolute; at != null && at.getNameCount() > 0; at = at.getParent()) {
                Object k = key(at);
                Path known = k == null ? null : byKey.get(k);
                if (known != null) {
                    return known.resolve(at.relativize(absolute)).normalize();
                }
            }
            return null;
        }
    }
}
