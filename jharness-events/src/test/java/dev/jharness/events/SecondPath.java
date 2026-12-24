package dev.jharness.events;

import java.io.IOException;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;

/**
 * For tests on any system: shows the folders of {@code top} at {@code top/vol} too, as macOS shows those of its data volume.
 * The files there are hard links to the ones in {@code top}, made by {@link #show}; {@code same} takes two paths for one
 * folder when both exist. Close it, as it counts for the whole JVM.
 */
public final class SecondPath implements AutoCloseable {

    public static final String VOLUME = "vol";

    private final Path top;

    public SecondPath(Path top) throws IOException {
        this(top, true);
    }

    /** @param known whether {@link RealPath} knows the second paths; else only the disk says that two are one */
    public SecondPath(Path top, boolean known) throws IOException {
        this.top = top.toRealPath();
        Files.createDirectories(volume());
        RealPath.forTests(new RealPath.Shown(
                this.top,
                known ? volume() : this.top.resolve("no-volume"),
                (a, b) -> Files.exists(a) && plain(b),
                p -> Files.exists(p) ? p.startsWith(volume()) ? this.top.resolve(volume().relativize(p)) : p : null));
    }

    private static boolean plain(Path p) {
        try {
            return p.toRealPath().equals(p);
        } catch (IOException e) {
            return false;
        }
    }

    public Path volume() {
        return top.resolve(VOLUME);
    }

    /** The second path of one in {@code top}. */
    public Path of(Path p) {
        return volume().resolve(top.relativize(p));
    }

    /** Shows what {@code top} holds now at the second paths. */
    public void show() throws IOException {
        Files.walkFileTree(top, new SimpleFileVisitor<>() {
            @Override
            public FileVisitResult preVisitDirectory(Path d, BasicFileAttributes a) throws IOException {
                if (d.equals(volume())) {
                    return FileVisitResult.SKIP_SUBTREE;
                }
                Files.createDirectories(of(d));
                return FileVisitResult.CONTINUE;
            }

            @Override
            public FileVisitResult visitFile(Path f, BasicFileAttributes a) throws IOException {
                if (!Files.exists(of(f)) && a.isRegularFile()) {
                    Files.createLink(of(f), f);
                }
                return FileVisitResult.CONTINUE;
            }
        });
    }

    @Override
    public void close() {
        RealPath.forTests(null);
    }
}
