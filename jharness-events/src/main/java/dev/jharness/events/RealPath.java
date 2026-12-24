package dev.jharness.events;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.List;
import java.util.function.BiPredicate;

/**
 * The one form of a path that JHarness compares. macOS keeps the user's files on a data volume and shows its folders at two
 * paths, {@code /Users} and {@code /System/Volumes/Data/Users}; neither is a link, so {@link Path#toRealPath} leaves both as
 * they are. Here a path has its links resolved, and then the short form when both lead to the same file. What is only on the
 * data volume, or is another folder at the short path, keeps its long form.
 *
 * <p>Use it for whatever becomes a workspace, a mount, a home, a hidden place, or is compared with one. A folder above the
 * data volume holds what the short paths name too, so a check that a folder doesn't hold a place asks for the
 * place's {@link #names}.
 */
public final class RealPath {

    /**
     * @param top the folder whose folders are also shown at {@code volume}
     * @param same whether two paths are one file
     */
    record Shown(Path top, Path volume, BiPredicate<Path, Path> same) {}

    private static final Shown HOST = host();

    /** For tests, which show a folder of their own at a second path; null for the host's. */
    private static volatile Shown testing;

    private RealPath() {}

    private static Shown host() {
        return System.getProperty("os.name", "").startsWith("Mac")
                ? new Shown(Path.of("/"), Path.of("/System/Volumes/Data"), RealPath::sameFile)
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

    /** The path of an existing file or folder. */
    public static Path of(Path p) throws IOException {
        return shorter(p.toRealPath());
    }

    /** {@link #of} when that is in {@code root}; a root above the data volume, such as /System, has what is there by the long form. */
    public static Path in(Path root, Path existing) throws IOException {
        Path real = existing.toRealPath();
        Path one = shorter(real);
        return one.startsWith(root) ? one : real;
    }

    /** {@link #of}, or when the path can't be read, its absolute form as written. */
    public static Path orAbsolute(Path p) {
        try {
            return of(p);
        } catch (IOException e) {
            Path a = p.toAbsolutePath().normalize();
            Shown s = shown();
            if (s == null) {
                return a;
            }
            try {
                // Not there yet: the folders above may be shown twice all the same.
                Path real = ofExisting(a);
                Path volume = existing(a).toRealPath();
                return volume.startsWith(s.volume()) ? real : a;
            } catch (IOException x) {
                return a;
            }
        }
    }

    /** {@link #of} for the longest part of an absolute path that exists, and the rest as written. */
    public static Path ofExisting(Path absolute) throws IOException {
        Path a = absolute.normalize();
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
            if (Files.exists(at, LinkOption.NOFOLLOW_LINKS)) {
                return s.same().test(at, s.top().resolve(s.volume().relativize(at)))
                        ? s.top().resolve(s.volume().relativize(absolute))
                        : absolute;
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
}
