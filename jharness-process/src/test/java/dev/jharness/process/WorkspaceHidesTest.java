package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.security.DenyList;
import java.io.IOException;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * What a child sees of a workspace over random trees with links, build folders and home credentials, and random
 * {@code files.deny} and {@code reads} lists (fixed seeds): reading the deny list more widely, or adding a glob to it,
 * shows no file that was hidden (D-255).
 */
class WorkspaceHidesTest {

    private static final List<String> NAMES = List.of(
            "a",
            "b",
            "vault",
            "certs",
            "target",
            "node_modules",
            "shared",
            "x.key",
            ".env",
            "plain",
            "r.dat",
            ".config");

    @TempDir
    Path tmp;

    private final List<String> paths = new ArrayList<>();
    private List<Path> files;

    private static <T> T pick(Random r, List<T> from) {
        return from.get(r.nextInt(from.size()));
    }

    /** A random workspace, which is also the home: some files, links between them, and credentials. */
    private Path tree(int seed) throws IOException {
        Random r = new Random(seed);
        Path ws = Files.createDirectories(tmp.resolve("t" + seed)).toRealPath();
        paths.clear();
        for (String c : List.of(".npmrc", ".ssh/config", ".config/gh/hosts.yml", ".jharness/keys")) {
            Files.createDirectories(ws.resolve(c).getParent());
            Files.writeString(ws.resolve(c), "x");
            paths.add(c);
        }
        for (int i = 0; i < 14; i++) {
            Path f = ws;
            for (int depth = r.nextInt(3); depth >= 0; depth--) {
                f = f.resolve(pick(r, NAMES));
            }
            Path to = ws.resolve(pick(r, paths));
            try {
                Files.createDirectories(f.getParent());
                if (r.nextInt(3) == 0) {
                    Path target = r.nextInt(3) == 0 && !to.getParent().equals(ws) ? to.getParent() : to;
                    Files.createSymbolicLink(f, f.getParent().relativize(target));
                } else {
                    Files.writeString(f, "x");
                }
                paths.add(ws.relativize(f).toString());
            } catch (IOException e) {
                // A name taken by a file or folder already.
            }
        }
        try (var all = Files.walk(ws)) {
            files = all.filter(f -> Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS))
                    .toList();
        }
        return ws;
    }

    private List<String> globs(Random r, int most) {
        List<String> out = new ArrayList<>();
        for (int i = r.nextInt(most + 1); i > 0; i--) {
            Path p = Path.of(pick(r, paths));
            Path part = r.nextBoolean() || p.getParent() == null ? p : p.getParent();
            String body = switch (r.nextInt(4)) {
                case 0 -> pick(r, List.of("*", "**", "a/*", "*.key", "{a,b}/x.key", "*/vault"));
                case 1 -> part.toString();
                default -> part.getFileName().toString();
            };
            out.add(pick(r, List.of("", "", "/", "./", "**/", "/**/"))
                    + body
                    + pick(r, List.of("", "", "/", "/**", "/*")));
        }
        return out;
    }

    private static boolean under(Path f, List<Path> any) {
        return any.stream().anyMatch(f::startsWith);
    }

    private ChildSandbox.Policy policy(Path ws, List<String> deny) {
        return ChildSandbox.Policy.forSession(ws, tmp.resolve("child-tmp"), ws, deny);
    }

    /** What a child can't see now: a path given back is bound before the hidden ones, so a hidden one always counts. */
    private boolean hiddenNow(ChildSandbox.Hidden h, Path f) {
        return under(f, h.paths());
    }

    @Test
    void nothingHiddenBeforeIsVisibleNow() throws Exception {
        for (int seed = 0; seed < 40; seed++) {
            Path ws = tree(seed);
            Random r = new Random(1000 + seed);
            for (int n = 0; n < 15; n++) {
                ChildSandbox.Policy p = policy(ws, globs(r, 3));
                List<String> reads = globs(r, 2);
                Before before = new Before(ws, p.deny().globs(), reads);
                Files.walkFileTree(ws, before);
                ChildSandbox.Hidden now = ChildSandbox.hidden(
                        p, ChildSandbox.Grants.NONE.withReads(new ChildSandbox.Reads(List.of(), reads, false)), false);
                for (Path f : files) {
                    boolean was = under(f, p.hidden()) || under(f, before.hide) && !under(f, before.back);
                    String what = "tree " + seed + ", deny " + p.deny().globs() + ", reads " + reads + ": " + f;
                    assertTrue(!was || hiddenNow(now, f), what);
                }
            }
        }
    }

    @Test
    void addingADenyGlobNeverShowsAFile() throws Exception {
        for (int seed = 0; seed < 40; seed++) {
            Path ws = tree(seed);
            Random r = new Random(2000 + seed);
            for (int n = 0; n < 15; n++) {
                List<String> deny = new ArrayList<>(globs(r, 3));
                ChildSandbox.Hidden without = ChildSandbox.hidden(policy(ws, deny), ChildSandbox.Grants.NONE, false);
                List<String> first = List.copyOf(deny);
                deny.addAll(globs(r, 2));
                ChildSandbox.Hidden with = ChildSandbox.hidden(policy(ws, deny), ChildSandbox.Grants.NONE, false);
                for (Path f : files) {
                    assertTrue(
                            !hiddenNow(without, f) || hiddenNow(with, f),
                            "tree " + seed + ", deny " + first + " then " + deny + ": " + f);
                }
            }
        }
    }

    /** The walk as it was before D-255, reduced to what these trees need: every glob as written, a denied folder skipped. */
    private static final class Before extends SimpleFileVisitor<Path> {
        private final Path ws;
        private final DenyList deny;
        private final DenyList reads;
        private final List<Path> hide = new ArrayList<>();
        private final List<Path> back = new ArrayList<>();

        Before(Path ws, List<String> deny, List<String> reads) {
            this.ws = ws;
            this.deny = DenyList.only(deny);
            this.reads = DenyList.only(reads);
        }

        @Override
        public FileVisitResult preVisitDirectory(Path d, BasicFileAttributes attrs) throws IOException {
            if (d.equals(ws)) {
                return FileVisitResult.CONTINUE;
            }
            if (deny.deniedEntry(ws.relativize(d))) {
                add(d);
                return FileVisitResult.SKIP_SUBTREE;
            }
            return DenyList.BUILD_FOLDERS.contains(d.getFileName().toString())
                    ? FileVisitResult.SKIP_SUBTREE
                    : FileVisitResult.CONTINUE;
        }

        @Override
        public FileVisitResult visitFile(Path f, BasicFileAttributes attrs) throws IOException {
            if (deny.deniedEntry(ws.relativize(f)) && Files.exists(f)) {
                add(f);
            }
            return FileVisitResult.CONTINUE;
        }

        private void add(Path x) throws IOException {
            Path real = x.toRealPath();
            boolean kept = real.equals(x) && reads.denied(ws.relativize(x).toString());
            (kept ? back : hide).add(real);
        }
    }
}
