package dev.jharness.security;

import dev.jharness.testing.Tries;
import dev.jharness.testing.Tries.Gen;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.function.UnaryOperator;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * Spec 103, AC-01: whatever path the agent writes, {@link Workspace#resolve} lands inside the workspace or refuses, and
 * {@link FilePolicy} never hands out a denied file, {@code .jharness/} for writing, or {@code .git} or the root for
 * deleting. The paths are built from segments that make the hard cases: {@code ..}, {@code .}, empty segments, links
 * into and out of the workspace, a dangling link, the workspace's own absolute path, and other spellings of the denied
 * names (upper case finds the same file on a case-insensitive file system such as macOS's). Plain JUnit with seeded
 * tries (spec 157): each segment alone in each form first, then random paths.
 */
class PathPropertiesTest {

    static Path base;
    static Path root;
    static Path outside;
    static FilePolicy policy;
    /** The files the deny list covers, as real paths. */
    static List<Path> denied;

    @BeforeAll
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
        policy = new FilePolicy(new Workspace(root), List.of(), List.of(), null);
        denied = List.of(
                root.resolve(".env"),
                root.resolve("a/.env.local"),
                root.resolve("server.pem"),
                root.resolve("keys/id_rsa"),
                root.resolve(".git/config"));
    }

    @AfterAll
    static void clean() throws IOException {
        try (Stream<Path> all = Files.walk(base)) {
            for (Path p :
                    all.sorted((x, y) -> y.getNameCount() - x.getNameCount()).toList()) {
                Files.deleteIfExists(p);
            }
        }
    }

    static final List<String> SEGMENTS = List.of(
            "..",
            ".",
            "",
            "a",
            "b",
            "f.txt",
            "out",
            "in",
            "dangling",
            "envlink",
            "x",
            "secret.txt",
            ".env",
            ".ENV",
            ".Env",
            "server.pem",
            "SERVER.PEM",
            "keys",
            "id_rsa",
            "ID_RSA",
            ".env.local",
            ".git",
            ".GIT",
            "config",
            ".jharness",
            ".JHARNESS",
            "settings.json",
            "a b",
            "\u00e9");

    /** The five forms a relative path is given in: as it is, under the workspace's or the outside folder's absolute path, after {@code ./}, with a trailing slash. */
    static List<UnaryOperator<String>> forms() {
        return List.of(r -> r, r -> root + "/" + r, r -> outside + "/" + r, r -> "./" + r, r -> r + "/");
    }

    /** Each segment alone in each form, and a few paths through links, {@code ..} and other spellings. */
    static List<String> edges() {
        List<String> out = new ArrayList<>();
        for (UnaryOperator<String> form : forms()) {
            for (String s : SEGMENTS) {
                out.add(form.apply(s));
            }
        }
        out.addAll(List.of(
                "../outside/secret.txt",
                "out/secret.txt",
                "in/../.env",
                "a/../../ws/.env",
                "./a/./../.git/config",
                "envlink",
                "in/../in/../.ENV",
                "a//b/../../keys/ID_RSA",
                ".jharness/../.jharness/settings.json",
                "../ws",
                "..",
                "/",
                root.toString()));
        return out;
    }

    /** One to six segments joined by slashes, in one of the five forms. */
    static String path(Gen g) {
        return g.of(forms()).apply(String.join("/", g.list(1, 6, () -> g.of(SEGMENTS))));
    }

    @Test
    void resolveStaysInsideOrRefuses() {
        Tries.forAll(
                "resolveStaysInsideOrRefuses",
                3000,
                edges(),
                PathPropertiesTest::path,
                PathPropertiesTest::resolveStaysInsideOrRefuses);
    }

    static void resolveStaysInsideOrRefuses(String path) throws IOException {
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

    @Test
    void aDeniedFileIsNeverReadOrWritten() {
        Tries.forAll(
                "aDeniedFileIsNeverReadOrWritten",
                3000,
                edges(),
                PathPropertiesTest::path,
                PathPropertiesTest::aDeniedFileIsNeverReadOrWritten);
    }

    static void aDeniedFileIsNeverReadOrWritten(String path) throws IOException {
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
                    check(
                            !Files.isSameFile(real, d),
                            (write ? "write " : "read ") + path + " reaches the denied " + root.relativize(d));
                }
            }
            if (write) {
                check(!inside(real, root.resolve(".jharness")), "write " + path + " is in .jharness: " + t.relative());
            }
        }
    }

    @Test
    void deleteNeverTakesTheRootOrGit() {
        Tries.forAll(
                "deleteNeverTakesTheRootOrGit",
                2000,
                edges(),
                PathPropertiesTest::path,
                PathPropertiesTest::deleteNeverTakesTheRootOrGit);
    }

    static void deleteNeverTakesTheRootOrGit(String path) throws IOException {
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
