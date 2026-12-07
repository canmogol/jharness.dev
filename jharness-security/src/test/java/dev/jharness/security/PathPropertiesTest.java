package dev.jharness.security;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.List;
import java.util.stream.Stream;

import net.jqwik.api.Arbitraries;
import net.jqwik.api.Arbitrary;
import net.jqwik.api.ForAll;
import net.jqwik.api.Property;
import net.jqwik.api.Provide;
import net.jqwik.api.lifecycle.AfterContainer;
import net.jqwik.api.lifecycle.BeforeContainer;

/**
 * Spec 103, AC-01: whatever path the agent writes, {@link Workspace#resolve} lands inside the workspace or refuses, and
 * {@link FilePolicy} never hands out a denied file, {@code .jharness/} for writing, or {@code .git} or the root for
 * deleting. The paths are built from segments that make the hard cases: {@code ..}, {@code .}, empty segments, links
 * into and out of the workspace, a dangling link, the workspace's own absolute path, and other spellings of the denied
 * names (upper case finds the same file on a case-insensitive file system such as macOS's).
 */
class PathPropertiesTest {

    static Path base;
    static Path root;
    static Path outside;
    static FilePolicy policy;
    /** The files the deny list covers, as real paths. */
    static List<Path> denied;

    @BeforeContainer
    static void tree() throws IOException {
        Path target = Path.of("target").toAbsolutePath();
        Files.createDirectories(target);
        base = Files.createTempDirectory(target, "paths-").toRealPath();
        root = Files.createDirectories(base.resolve("ws")).toRealPath();
        outside = Files.createDirectories(base.resolve("outside")).toRealPath();
        Files.writeString(outside.resolve("secret.txt"), "outside");
        Files.createDirectories(root.resolve("a/b"));
        Files.writeString(root.resolve("a/f.txt"), "f");
        Files.writeString(root.resolve(".env"), "KEY=1");
        Files.writeString(root.resolve("a/.env.local"), "KEY=2");
        Files.writeString(root.resolve("server.pem"), "pem");
        Files.createDirectories(root.resolve("keys"));
        Files.writeString(root.resolve("keys/id_rsa"), "key");
        Files.createDirectories(root.resolve(".git"));
        Files.writeString(root.resolve(".git/config"), "[core]");
        Files.createDirectories(root.resolve(".jharness"));
        Files.writeString(root.resolve(".jharness/settings.json"), "{}");
        Files.createSymbolicLink(root.resolve("out"), outside);
        Files.createSymbolicLink(root.resolve("in"), root.resolve("a"));
        Files.createSymbolicLink(root.resolve("dangling"), root.resolve("nowhere"));
        Files.createSymbolicLink(root.resolve("envlink"), root.resolve(".env"));
        policy = new FilePolicy(new Workspace(root), List.of(), List.of());
        denied = List.of(root.resolve(".env"), root.resolve("a/.env.local"), root.resolve("server.pem"), root.resolve("keys/id_rsa"),
                root.resolve(".git/config"));
    }

    @AfterContainer
    static void clean() throws IOException {
        try (Stream<Path> all = Files.walk(base)) {
            for (Path p : all.sorted((x, y) -> y.getNameCount() - x.getNameCount()).toList()) {
                Files.deleteIfExists(p);
            }
        }
    }

    @Provide
    Arbitrary<String> paths() {
        Arbitrary<String> segment = Arbitraries.of("..", ".", "", "a", "b", "f.txt", "out", "in", "dangling", "envlink", "x", "secret.txt",
                ".env", ".ENV", ".Env", "server.pem", "SERVER.PEM", "keys", "id_rsa", "ID_RSA", ".env.local", ".git", ".GIT", "config",
                ".jharness", ".JHARNESS", "settings.json", "a b", "\u00e9");
        Arbitrary<String> relative = segment.list().ofMinSize(1).ofMaxSize(6).map(s -> String.join("/", s));
        return Arbitraries.oneOf(relative, relative.map(r -> root + "/" + r), relative.map(r -> outside + "/" + r),
                relative.map(r -> "./" + r), relative.map(r -> r + "/"));
    }

    @Property(tries = 3000)
    void resolveStaysInsideOrRefuses(@ForAll("paths") String path) throws IOException {
        Path p;
        try {
            p = new Workspace(root).resolve(path);
        } catch (Workspace.PathException e) {
            return;
        }
        check(p.startsWith(root), path + " resolved to " + p);
        if (Files.exists(p, LinkOption.NOFOLLOW_LINKS)) {
            check(p.toRealPath().startsWith(root), path + " resolved to " + p + ", which leads to " + p.toRealPath());
        }
    }

    @Property(tries = 3000)
    void aDeniedFileIsNeverReadOrWritten(@ForAll("paths") String path) throws IOException {
        for (boolean write : new boolean[] {false, true}) {
            FilePolicy.Target t;
            try {
                t = write ? policy.write(path) : policy.read(path);
            } catch (Workspace.PathException e) {
                continue;
            }
            Path real = t.path();
            check(real.startsWith(root), path + " gave " + real);
            if (Files.exists(real)) {
                for (Path d : denied) {
                    check(!Files.isSameFile(real, d), (write ? "write " : "read ") + path + " reaches the denied " + root.relativize(d));
                }
            }
            if (write) {
                check(!inside(real, root.resolve(".jharness")), "write " + path + " is in .jharness: " + t.relative());
            }
        }
    }

    @Property(tries = 2000)
    void deleteNeverTakesTheRootOrGit(@ForAll("paths") String path) throws IOException {
        FilePolicy.Target t;
        try {
            t = policy.delete(path);
        } catch (Workspace.PathException e) {
            return;
        }
        Path real = t.path();
        check(!real.equals(root), "delete " + path + " is the workspace");
        Path git = root.resolve(".git");
        check(!inside(real, git), "delete " + path + " is in .git: " + real);
    }

    /** Whether {@code p} or its nearest existing folder is {@code dir} or inside it, compared as files, not as names. */
    static boolean inside(Path p, Path dir) throws IOException {
        Path existing = p;
        while (existing != null && !Files.exists(existing, LinkOption.NOFOLLOW_LINKS)) {
            existing = existing.getParent();
        }
        for (Path q = existing; q != null && q.startsWith(root); q = q.getParent()) {
            if (Files.isSameFile(q, dir)) {
                return true;
            }
        }
        return false;
    }

    private static void check(boolean ok, String message) {
        if (!ok) {
            throw new AssertionError(message);
        }
    }
}
