package dev.jharness.process;

import static java.nio.file.LinkOption.NOFOLLOW_LINKS;

import dev.jharness.security.Spelling;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryIteratorException;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/**
 * Spec 229: the repositories that git's index records in folders of this one (submodules, say), and whether a name that a
 * commit adds would take the place of something in one. git asks before it loses untracked files, except those in such a
 * folder. Names are compared by {@link Spelling#key}, folder by folder, so the answer is the same on every system. Both
 * lists come from git as a stream of any length; what is kept of them is bounded.
 */
final class NestedRepositories {

    /** The most recorded repositories that are compared. */
    static final int MAX = 10_000;

    /** The longest name read; no file system takes one near it. */
    private static final int MAX_NAME = 65_536;

    /** @param keys each folder's {@link Spelling#key}, or null when it isn't UTF-8 and may be any name */
    private record Name(String shown, List<String> keys) {

        static Name of(byte[] path) {
            List<String> keys = new ArrayList<>();
            int start = 0;
            for (int i = 0; i <= path.length; i++) {
                if (i == path.length || path[i] == '/') {
                    String part = GitOutputFilter.utf8(java.util.Arrays.copyOfRange(path, start, i));
                    keys.add(part == null ? null : Spelling.key(part));
                    start = i + 1;
                }
            }
            return new Name(new String(path, StandardCharsets.UTF_8), keys);
        }

        /** Whether one of the two is the other, or a folder above it. */
        boolean meets(Name other) {
            int n = Math.min(keys.size(), other.keys.size());
            for (int i = 0; i < n; i++) {
                String a = keys.get(i);
                String b = other.keys.get(i);
                if (a != null && b != null && !a.equals(b)) {
                    return false;
                }
            }
            return true;
        }
    }

    private final List<Name> recorded = new ArrayList<>();
    private boolean tooMany;
    private String replaced;

    /** Takes one entry of {@code ls-files -s -z}: "MODE HASH STAGE", a tab and the path. */
    void entry(byte[] line) {
        String mode = "160000 ";
        if (!new String(line, 0, Math.min(line.length, mode.length()), StandardCharsets.ISO_8859_1).equals(mode)) {
            return;
        }
        if (recorded.size() == MAX) {
            tooMany = true;
            return;
        }
        int tab = 0;
        while (tab < line.length && line[tab] != '\t') {
            tab++;
        }
        recorded.add(Name.of(java.util.Arrays.copyOfRange(line, Math.min(tab + 1, line.length), line.length)));
    }

    boolean tooMany() {
        return tooMany;
    }

    boolean isEmpty() {
        return recorded.isEmpty();
    }

    /** Forgets those whose folder below {@code top} has nothing to lose. */
    void keepThoseWithFiles(Path top) {
        recorded.removeIf(n -> !mayHoldFiles(top, n));
    }

    private static boolean mayHoldFiles(Path top, Name n) {
        if (n.keys().contains(null)) {
            return true; // no path can be made of it
        }
        Path p;
        try {
            p = top.resolve(n.shown());
        } catch (InvalidPathException e) {
            return true;
        }
        if (!Files.isDirectory(p, NOFOLLOW_LINKS)) {
            return false;
        }
        try (var in = Files.newDirectoryStream(p)) {
            return in.iterator().hasNext();
        } catch (IOException | DirectoryIteratorException e) {
            return true;
        }
    }

    /** Takes a path that the commit adds, or makes something else of. */
    void added(byte[] path) {
        if (replaced != null) {
            return;
        }
        Name name = Name.of(path);
        for (Name n : recorded) {
            if (n.meets(name)) {
                replaced = n.shown();
                return;
            }
        }
    }

    /** The first recorded repository that an added name would take the place of, or of something in it; null for none. */
    String replaced() {
        return replaced;
    }

    /** Splits a {@code -z} listing that arrives in pieces. */
    static final class Tokens implements Consumer<byte[]> {
        private final Consumer<byte[]> each;
        private final ByteArrayOutputStream open = new ByteArrayOutputStream();
        private boolean tooLong;

        Tokens(Consumer<byte[]> each) {
            this.each = each;
        }

        @Override
        public void accept(byte[] piece) {
            int start = 0;
            for (int i = 0; i < piece.length && !tooLong; i++) {
                if (piece[i] == 0) {
                    open.write(piece, start, i - start);
                    each.accept(open.toByteArray());
                    open.reset();
                    start = i + 1;
                }
            }
            if (!tooLong) {
                open.write(piece, start, piece.length - start);
                tooLong = open.size() > MAX_NAME;
            }
        }

        /** Whether every name was read to its end. */
        boolean whole() {
            return !tooLong && open.size() == 0;
        }
    }
}
