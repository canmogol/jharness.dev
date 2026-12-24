package dev.jharness.process;

import static java.nio.file.LinkOption.NOFOLLOW_LINKS;

import dev.jharness.process.NestedRepositories.Name;
import dev.jharness.security.Spelling;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.BiPredicate;

/**
 * Spec 230: what a commit would take the place of only because the disk takes two spellings for one name: it adds a file
 * {@code SUB} and keeps {@code sub/}. git's lists come one after the other, of any length: the names the commit adds, the
 * index's entries, those with uncommitted changes, and the added names again. Of the first only a hash of each is kept, so a
 * meeting there is a guess, which the last list settles by name and the disk by its files.
 */
final class OtherSpellings {

    /** The most entries at risk that are compared. */
    static final int MAX = 10_000;

    /**
     * @param entry the file that would be lost
     * @param place it, or the folder above it, whose place is taken
     * @param by the added name, or the folder of it, that takes the place
     * @param project whether the entry is in a {@code .jharness}; else it has uncommitted changes
     */
    record Lost(String entry, String place, String by, boolean project) {}

    /** An index entry that would lose something, and the other spellings that may take its place, as (place, by). */
    private record AtRisk(Name name, boolean project, List<String[]> taken) {}

    private final Hashes names = new Hashes();
    private final Hashes folders = new Hashes();
    private List<String> before = List.of();
    private boolean meets;
    private boolean tooMany;
    private final Map<String, AtRisk> atRisk = new LinkedHashMap<>();
    /** The entries at risk by the key of each of their folders and of themselves. */
    private final Map<String, List<AtRisk>> byKey = new java.util.HashMap<>();

    /** Takes a name that the commit adds, or makes something else of. */
    void added(byte[] path) {
        List<String> keys = Name.of(path).keys();
        if (keys.contains(null)) {
            return; // not UTF-8: a disk that ignores spelling has no such names
        }
        long h = Hashes.START;
        boolean asBefore = true;
        for (int i = 0; i < keys.size(); i++) {
            h = Hashes.next(h, keys.get(i));
            asBefore &= i < before.size() - 1 && before.get(i).equals(keys.get(i));
            if (i == keys.size() - 1) {
                names.add(h);
            } else if (!asBefore) {
                folders.add(h);
            }
        }
        before = keys;
    }

    boolean isEmpty() {
        return names.isEmpty();
    }

    /**
     * Takes one entry of {@code ls-files -v -z}: a letter, a space and the path. Any letter but H is an entry whose changes
     * git doesn't look for, so it counts as changed.
     */
    void entry(byte[] line) {
        Name n = Name.of(Arrays.copyOfRange(line, Math.min(2, line.length), line.length));
        if (!mayMeet(n)) {
            return;
        }
        meets = true;
        boolean project = Spelling.inAnyProjectFolder(n.shown());
        if (project || line[0] != 'H') {
            risk(n, project);
        }
    }

    /** Whether an entry may meet an added name; the changed ones aren't asked for without one. */
    boolean meets() {
        return meets;
    }

    /** Takes the name of an entry with uncommitted changes. */
    void changed(byte[] path) {
        Name n = Name.of(path);
        if (mayMeet(n)) {
            risk(n, Spelling.inAnyProjectFolder(n.shown()));
        }
    }

    private boolean mayMeet(Name n) {
        if (n.keys().contains(null)) {
            return false;
        }
        long h = Hashes.START;
        for (String k : n.keys()) {
            h = Hashes.next(h, k);
            if (names.has(h)) {
                return true;
            }
        }
        return folders.has(h);
    }

    private void risk(Name n, boolean project) {
        if (atRisk.containsKey(n.shown())) {
            return;
        }
        if (atRisk.size() == MAX) {
            tooMany = true;
            return;
        }
        AtRisk r = new AtRisk(n, project, new ArrayList<>());
        atRisk.put(n.shown(), r);
        StringBuilder key = new StringBuilder();
        for (String k : n.keys()) {
            key.append('/').append(k);
            byKey.computeIfAbsent(key.toString(), x -> new ArrayList<>()).add(r);
        }
    }

    boolean tooMany() {
        return tooMany;
    }

    boolean nothingAtRisk() {
        return atRisk.isEmpty();
    }

    /** Takes the added names again, to keep those that spell the place of an entry at risk another way. */
    void replacing(byte[] path) {
        Name n = Name.of(path);
        if (n.keys().contains(null)) {
            return;
        }
        StringBuilder key = new StringBuilder();
        int size = n.keys().size();
        for (int i = 1; i <= size; i++) {
            key.append('/').append(n.keys().get(i - 1));
            for (AtRisk r : byKey.getOrDefault(key.toString(), List.of())) {
                // The added file at the entry or a folder above it, or the entry where the added file needs a folder.
                if (i == size || i == r.name().keys().size()) {
                    String place = first(r.name().shown(), i);
                    String by = first(n.shown(), i);
                    // In the same spelling git itself refuses, and one pair of places is looked at once.
                    if (!place.equals(by) && r.taken().stream().noneMatch(t -> t[0].equals(place) && t[1].equals(by))) {
                        r.taken().add(new String[] {place, by});
                    }
                }
            }
        }
    }

    private static String first(String path, int parts) {
        int end = -1;
        for (int i = 0; i < parts; i++) {
            end = path.indexOf('/', end + 1);
            if (end < 0) {
                return path;
            }
        }
        return path.substring(0, end);
    }

    /**
     * The first entry below {@code top} that is on the disk and whose place is one with an added name's; a
     * {@code .jharness} before the others. Null for none.
     */
    Lost lost(Path top, BiPredicate<Path, Path> samePlace) {
        for (boolean project : new boolean[] {true, false}) {
            for (AtRisk r : atRisk.values()) {
                if (r.project() != project
                        || r.taken().isEmpty()
                        || !stands(top, r.name().shown())) {
                    continue;
                }
                for (String[] t : r.taken()) {
                    if (one(top, t[0], t[1], samePlace)) {
                        return new Lost(r.name().shown(), t[0], t[1], project);
                    }
                }
            }
        }
        return null;
    }

    private static boolean one(Path top, String place, String by, BiPredicate<Path, Path> samePlace) {
        try {
            return samePlace.test(top.resolve(place), top.resolve(by));
        } catch (InvalidPathException e) {
            return true;
        }
    }

    /** Whether something is at the path, through real folders only: a file in a folder's place holds nothing of it. */
    private static boolean stands(Path top, String path) {
        try {
            Path at = top;
            String[] parts = path.split("/");
            for (int i = 0; i < parts.length; i++) {
                at = at.resolve(parts[i]);
                BasicFileAttributes a = Files.readAttributes(at, BasicFileAttributes.class, NOFOLLOW_LINKS);
                if (i < parts.length - 1 && !a.isDirectory()) {
                    return false;
                }
            }
            return true;
        } catch (NoSuchFileException e) {
            return false;
        } catch (IOException | InvalidPathException e) {
            return true;
        }
    }

    /** Whether two paths are one file, folder or link; yes when that can't be told. */
    static boolean samePlace(Path a, Path b) {
        Path above = b.getParent();
        if (above != null && !Files.isDirectory(above) && Files.exists(above, NOFOLLOW_LINKS)) {
            return false;
        }
        try {
            Object x = Files.readAttributes(a, BasicFileAttributes.class, NOFOLLOW_LINKS)
                    .fileKey();
            Object y = Files.readAttributes(b, BasicFileAttributes.class, NOFOLLOW_LINKS)
                    .fileKey();
            return x == null || x.equals(y);
        } catch (NoSuchFileException e) {
            return false;
        } catch (IOException e) {
            return true;
        }
    }

    /** Hashes of keys, eight bytes each whatever the names' length. */
    private static final class Hashes {
        static final long START = 0xcbf29ce484222325L;

        private long[] all = new long[1024];
        private int size;
        private boolean sorted;

        /** FNV-1a over a folder's hash and the next name's key. */
        static long next(long h, String key) {
            for (byte b : ("/" + key).getBytes(StandardCharsets.UTF_8)) {
                h = (h ^ (b & 0xff)) * 0x100000001b3L;
            }
            return h;
        }

        void add(long h) {
            if (size == all.length) {
                all = Arrays.copyOf(all, size * 2);
            }
            all[size++] = h;
            sorted = false;
        }

        boolean isEmpty() {
            return size == 0;
        }

        boolean has(long h) {
            if (!sorted) {
                Arrays.sort(all, 0, size);
                sorted = true;
            }
            return Arrays.binarySearch(all, 0, size, h) >= 0;
        }
    }
}
