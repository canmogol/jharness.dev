package dev.jharness.sandbox;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.Supplier;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.events.SessionLog;

/**
 * Per-turn file checkpoints (D-044): the content of each file before the agent first changes it in
 * a turn, and the hash of what the agent left, under
 * {@code ~/.jharness/checkpoints/<project-hash>/<session-id>/<turn>/}.
 */
public final class Checkpoints {

    public static final long MAX_BYTES = 10L << 20;

    /** One file in one turn's checkpoint. */
    record Entry(String display, Path path, boolean existed, String blob, String after, boolean tooLarge) {}

    /**
     * The outcome of {@link #restore}. {@code notes} say, one sentence each, why a file wasn't restored or what to know
     * about one that was (spec 180 re-review A4).
     */
    public record Restore(boolean done, List<String> restored, List<String> conflicts, List<String> notRestorable,
            List<String> gitOps, List<Integer> turns, List<String> notes, List<String> again) {

        /**
         * @param again re-review D1: files not restored this time because an open didn't finish or wasn't tried; the
         *     undone turns are then kept exactly as they were ({@code done} false)
         */
        public Restore {
            notes = List.copyOf(notes);
            again = List.copyOf(again);
        }

        public Restore(boolean done, List<String> restored, List<String> conflicts, List<String> notRestorable, List<String> gitOps,
                List<Integer> turns, List<String> notes) {
            this(done, restored, conflicts, notRestorable, gitOps, turns, notes, List.of());
        }

        public Restore(boolean done, List<String> restored, List<String> conflicts, List<String> notRestorable, List<String> gitOps,
                List<Integer> turns) {
            this(done, restored, conflicts, notRestorable, gitOps, turns, List.of(), List.of());
        }

        public String message() {
            if (turns.isEmpty()) {
                return "Nothing to undo.";
            }
            StringBuilder sb = new StringBuilder();
            if (!done && again.isEmpty()) {
                sb.append("Not undone: these files changed since the agent wrote them: ").append(String.join(", ", conflicts))
                        .append(". Use --force to restore them anyway.");
                return sb.toString();
            }
            if (!done && restored.isEmpty()) {
                // Re-review G: nothing was written; the turns are as they were, so the same command can simply be tried again.
                sb.append("Not undone: ").append(String.join(", ", again)).append(" couldn't be opened this time. Nothing was restored, and the turns are kept as they were.");
                notes.forEach(n -> sb.append(' ').append(n));
                return sb.append(" Try again.").toString();
            }
            if (done) {
                sb.append(turns.size() == 1 ? "Undid turn " + turns.getFirst() + ". "
                        : "Undid turns " + String.join(", ", turns.stream().map(String::valueOf).toList()) + ". ");
            }
            sb.append(restored.isEmpty() ? "No files to restore." : "Restored " + String.join(", ", restored) + ".");
            if (!again.isEmpty()) {
                sb.append(" Not restored this time: ").append(String.join(", ", again)).append(". The undone turns are kept as they were;"
                        + " a later undo will show the restored files as changed; run the same command with --force to finish.");
            }
            if (!notRestorable.isEmpty()) {
                sb.append(" Not restorable: ").append(String.join(", ", notRestorable)).append('.');
            }
            notes.forEach(n -> sb.append(' ').append(n));
            if (!gitOps.isEmpty()) {
                sb.append(" Git state was not undone (the undone turns ran git ").append(String.join(", ", gitOps)).append(").");
            }
            return sb.toString();
        }
    }

    private final Path root;
    /** The workspace the files are in: every read and write of them goes through {@link PlainFiles} from here (S1). */
    private final Path workspace;
    private final EventBus bus;
    private final Supplier<Origin> origin;
    /** turn -> path -> entry, in the order files were first changed. */
    private final TreeMap<Integer, Map<Path, Entry>> turns = new TreeMap<>();
    private final TreeMap<Integer, Set<String>> git = new TreeMap<>();
    private int blobs;

    public Checkpoints(Path root, Path workspace, EventBus bus, Supplier<Origin> origin) {
        this.root = root;
        this.workspace = workspace;
        this.bus = bus;
        this.origin = origin;
    }

    public static Path rootFor(Path home, Path workspace, String session) {
        return home.resolve(".jharness").resolve("checkpoints").resolve(SessionLog.projectFolder(workspace)).resolve(session);
    }

    /** What {@link #prune} removed. */
    public record Pruned(int sessions, long bytes) {}

    /**
     * Removes this project's checkpoints of other sessions untouched for {@code days} days (spec 057): their newest file is
     * older than that. {@code days} 0 keeps them for ever. A folder that can't be read or removed is left as it is.
     */
    public static Pruned prune(Path home, Path workspace, String current, int days, java.time.Instant now) {
        if (days <= 0) {
            return new Pruned(0, 0);
        }
        Path project = rootFor(home, workspace, current).getParent();
        if (!Files.isDirectory(project, LinkOption.NOFOLLOW_LINKS)) {
            return new Pruned(0, 0);
        }
        java.time.Instant cutoff = now.minus(java.time.Duration.ofDays(days));
        int sessions = 0;
        long bytes = 0;
        List<Path> old = new ArrayList<>();
        try (var list = Files.list(project)) {
            for (Path d : (Iterable<Path>) list::iterator) {
                if (!d.getFileName().toString().equals(current) && Files.isDirectory(d, LinkOption.NOFOLLOW_LINKS)
                        && !Files.isSymbolicLink(d) && newest(d).isBefore(cutoff)) {
                    old.add(d);
                }
            }
        } catch (IOException | UncheckedIOException e) {
            return new Pruned(0, 0);
        }
        for (Path d : old) {
            try {
                long size = 0;
                List<Path> all;
                try (var walk = Files.walk(d)) {
                    all = walk.sorted(java.util.Comparator.reverseOrder()).toList();
                }
                for (Path x : all) {
                    if (Files.isRegularFile(x, LinkOption.NOFOLLOW_LINKS)) {
                        size += Files.size(x);
                    }
                }
                for (Path x : all) {
                    Files.delete(x);
                }
                sessions++;
                bytes += size;
            } catch (IOException | UncheckedIOException e) {
                // Left for the next start.
            }
        }
        return new Pruned(sessions, bytes);
    }

    /** The newest modification time in a folder tree, the folder itself included. */
    private static java.time.Instant newest(Path dir) {
        try (var walk = Files.walk(dir)) {
            return walk.map(x -> {
                try {
                    return Files.getLastModifiedTime(x, LinkOption.NOFOLLOW_LINKS).toInstant();
                } catch (IOException e) {
                    return java.time.Instant.MAX;
                }
            }).max(java.util.Comparator.naturalOrder()).orElse(java.time.Instant.MAX);
        } catch (IOException | UncheckedIOException e) {
            return java.time.Instant.MAX;
        }
    }

    private static String sha(byte[] b) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(b));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    /**
     * The file's state for the undo conflict check: its hash, {@code absent}, or {@code not a plain file} for a link or
     * anything else, read without following a link (re-review S1), so a link never matches a saved hash.
     */
    private String hashOf(Path p) throws IOException {
        try {
            return hashOrBusy(p);
        } catch (PlainFiles.Busy e) {
            return "not a plain file";
        }
    }

    /** As {@link #hashOf}, but an open that didn't finish or wasn't tried is thrown (D1), not taken for a change. */
    private String hashOrBusy(Path p) throws IOException {
        try {
            byte[] b = PlainFiles.read(workspace, p);
            return b == null ? "absent" : sha(b);
        } catch (PlainFiles.Busy e) {
            throw e;
        } catch (PlainFiles.NotPlain | dev.jharness.security.Workspace.PathException e) {
            return "not a plain file";
        }
    }

    private Path privateDir(Path dir) throws IOException {
        Files.createDirectories(dir);
        for (Path d = dir; d != null && d.startsWith(root.getParent().getParent()); d = d.getParent()) {
            Files.setPosixFilePermissions(d, PosixFilePermissions.fromString("rwx------"));
        }
        return dir;
    }

    /**
     * Saves the file's current content the first time it is changed in this turn.
     *
     * @return whether this call saved it (false when the turn already had it)
     */
    public synchronized boolean beforeChange(int turn, Path file, String display) {
        Map<Path, Entry> t = turns.computeIfAbsent(turn, k -> new LinkedHashMap<>());
        if (t.containsKey(file)) {
            return false;
        }
        try {
            boolean existed = Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS);
            String blob = null;
            boolean large = false;
            if (existed) {
                if (Files.size(file) > MAX_BYTES) {
                    large = true;
                } else {
                    // Read without following a link (S1): a file swapped for one since the check is refused.
                    byte[] saved = PlainFiles.read(workspace, file);
                    if (saved == null) {
                        throw new IOException(display + " is gone");
                    }
                    Path dir = privateDir(root.resolve(Integer.toString(turn)).resolve("blobs"));
                    blob = Integer.toString(++blobs);
                    Path b = dir.resolve(blob);
                    Files.write(b, saved);
                    Files.setPosixFilePermissions(b, PosixFilePermissions.fromString("rw-------"));
                }
            }
            t.put(file, new Entry(display, file, existed, blob, null, large));
            writeManifest(turn);
            bus.publish(origin.get(), "checkpoint.saved", Json.object().put("path", display).put("checkpointTurn", turn)
                    .put("existed", existed).put("tooLarge", large));
            return true;
        } catch (IOException e) {
            throw new UncheckedIOException("cannot save checkpoint for " + display, e);
        }
    }

    /**
     * Spec 180 re-review N2: drops what {@link #beforeChange} just saved for a change that then didn't happen, so
     * {@code /undo} never "restores" a file the agent didn't touch (such as deleting one someone else created meanwhile).
     */
    public synchronized void forget(int turn, Path file) {
        Map<Path, Entry> t = turns.get(turn);
        if (t == null || t.remove(file) == null) {
            return;
        }
        try {
            if (t.isEmpty()) {
                turns.remove(turn);
                Files.deleteIfExists(root.resolve(Integer.toString(turn)).resolve("manifest.json"));
            } else {
                writeManifest(turn);
            }
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /** Records what the agent left, for the conflict check at undo time. */
    public synchronized void afterChange(int turn, Path file) {
        Map<Path, Entry> t = turns.get(turn);
        if (t == null || !t.containsKey(file)) {
            return;
        }
        try {
            Entry e = t.get(file);
            t.put(file, new Entry(e.display(), e.path(), e.existed(), e.blob(), hashOf(file), e.tooLarge()));
            writeManifest(turn);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    public synchronized void touchedGit(int turn, String op) {
        git.computeIfAbsent(turn, k -> new LinkedHashSet<>()).add(op);
    }

    /** Turns that changed files or ran git, oldest first. */
    public synchronized List<Integer> turns() {
        Set<Integer> s = new java.util.TreeSet<>(turns.keySet());
        s.addAll(git.keySet());
        return List.copyOf(s);
    }

    private void writeManifest(int turn) throws IOException {
        ObjectNode m = Json.object();
        ArrayNode files = m.putArray("files");
        for (Entry e : turns.get(turn).values()) {
            ObjectNode f = files.addObject().put("path", e.display()).put("existed", e.existed()).put("tooLarge", e.tooLarge());
            if (e.blob() != null) {
                f.put("blob", e.blob());
            }
            if (e.after() != null) {
                f.put("after", e.after());
            }
        }
        Path dir = privateDir(root.resolve(Integer.toString(turn)));
        Path mf = dir.resolve("manifest.json");
        Files.writeString(mf, Json.write(m), StandardCharsets.UTF_8);
        Files.setPosixFilePermissions(mf, PosixFilePermissions.fromString("rw-------"));
    }

    /**
     * Restores every file changed in turns after {@code keepThrough} to its content before the first of
     * those turns. Stops without changing anything if a file changed since the agent last wrote it,
     * unless {@code force}.
     */
    public synchronized Restore restore(int keepThrough, boolean force) {
        // Re-review B1: one pass, so files swapped for FIFOs cost one full wait, not one each, while this holds the lock.
        return dev.jharness.lsp.BoundedOpen.inOnePass(() -> restoreInPass(keepThrough, force));
    }

    /**
     * Re-review G, the simple rule: every file is read and checked before anything is written. A file that can't be read
     * this time ({@link PlainFiles.Busy}) or that changed since the agent wrote it (unless forced) stops the undo with
     * nothing written. A file that then can't be written this time leaves the undone turns exactly as they were (D1:
     * never dropped while a file wasn't restored); no state is kept for a follow-up.
     */
    private Restore restoreInPass(int keepThrough, boolean force) {
        List<Integer> undone = turns().stream().filter(t -> t > keepThrough).toList();
        // earliest entry per file (what to restore) and newest "after" hash (what we expect now)
        Map<Path, Entry> firstOf = new LinkedHashMap<>();
        Map<Path, String> expected = new LinkedHashMap<>();
        for (int t : undone) {
            for (Entry e : turns.getOrDefault(t, Map.of()).values()) {
                firstOf.putIfAbsent(e.path(), e);
                if (e.after() != null) {
                    expected.put(e.path(), e.after());
                }
            }
        }
        List<String> gitOps = new ArrayList<>();
        undone.forEach(t -> git.getOrDefault(t, Set.of()).forEach(op -> {
            if (!gitOps.contains(op)) {
                gitOps.add(op);
            }
        }));
        List<String> conflicts = new ArrayList<>();
        try {
            for (Map.Entry<Path, String> x : expected.entrySet()) {
                Entry e = firstOf.get(x.getKey());
                String now;
                try {
                    now = hashOrBusy(x.getKey());
                } catch (PlainFiles.Busy b) {
                    // D1: it couldn't be read now, which says nothing about a change; nothing is restored, all is kept.
                    return new Restore(false, List.of(), List.of(), List.of(), gitOps, undone,
                            List.of(why(e, b) + "; nothing was restored."), List.of(e.display()));
                }
                if (!now.equals(x.getValue())) {
                    conflicts.add(e.display());
                }
            }
            if (!conflicts.isEmpty() && !force) {
                return new Restore(false, List.of(), conflicts, List.of(), gitOps, undone);
            }
            List<String> restored = new ArrayList<>();
            List<String> skipped = new ArrayList<>();
            List<String> notes = new ArrayList<>();
            List<String> again = new ArrayList<>();
            for (Entry e : firstOf.values()) {
                if (e.tooLarge()) {
                    skipped.add(e.display());
                    notes.add(e.display() + " was over 10 MB, so it wasn't saved.");
                    continue;
                }
                // Re-review S1: written or removed only as a plain file, through folders opened without following a
                // link; a link or anything else at the name (only possible when forced) is left and named. A4: a file
                // with a second name is replaced under this name only, which never writes the others.
                try {
                    boolean there = PlainFiles.exists(e.path());
                    if (!e.existed()) {
                        if (there) {
                            PlainFiles.delete(workspace, e.path(), true);
                        }
                    } else {
                        byte[] blob = Files.readAllBytes(root.resolve(Integer.toString(turnOf(e))).resolve("blobs").resolve(e.blob()));
                        if (PlainFiles.restore(workspace, e.path(), blob, !there)) {
                            notes.add(e.display() + " had a second name (a hard link); only " + e.display()
                                    + " was restored, and the other name keeps the text it had.");
                        }
                    }
                    restored.add(e.display());
                } catch (PlainFiles.Busy x) {
                    // D1: an open didn't finish or wasn't tried; the turns stay exactly as they were.
                    again.add(e.display());
                    notes.add(why(e, x) + "; not restored this time.");
                } catch (PlainFiles.NotPlain | dev.jharness.security.Workspace.PathException x) {
                    skipped.add(e.display());
                    notes.add(why(e, x) + "; it was left as it is.");
                }
            }
            if (again.isEmpty()) {
                undone.forEach(t -> {
                    turns.remove(t);
                    git.remove(t);
                });
            }
            var files = Json.array();
            restored.forEach(files::add);
            var turnsJson = Json.array();
            undone.forEach(turnsJson::add);
            var ev = Json.object();
            ev.set("files", files);
            ev.set("turns", turnsJson);
            ev.put("forced", force && !conflicts.isEmpty());
            if (!again.isEmpty()) {
                var kept = Json.array();
                again.forEach(kept::add);
                ev.set("again", kept);
            }
            bus.publish(origin.get(), "checkpoint.restored", ev);
            return new Restore(again.isEmpty(), restored, conflicts, skipped, gitOps, undone, notes, again);
        } catch (IOException e) {
            throw new UncheckedIOException("cannot restore checkpoint", e);
        }
    }

    /** Why a file wasn't restored, from the refusal, naming it and its folders as the user sees them. */
    private String why(Entry e, Exception x) {
        String m = String.valueOf(x.getMessage()).replace(e.path().toString(), e.display());
        m = m.replace(workspace + java.io.File.separator, "");
        return m.startsWith(e.display()) ? m : e.display() + ": " + m;
    }

    // The turn that holds this very entry, not an equal one.
    @SuppressWarnings("ReferenceEquality")
    private int turnOf(Entry e) {
        for (var t : turns.entrySet()) {
            if (t.getValue().get(e.path()) == e) {
                return t.getKey();
            }
        }
        throw new IllegalStateException("entry not found");
    }

    /** The changes made in a turn, as unified diffs of saved versus current content. */
    public synchronized String diff(int turn) {
        return dev.jharness.lsp.BoundedOpen.inOnePass(() -> diffInPass(turn));
    }

    private String diffInPass(int turn) {
        Map<Path, Entry> t = turns.get(turn);
        if (t == null) {
            return "";
        }
        StringBuilder sb = new StringBuilder();
        try {
            for (Entry e : t.values()) {
                String before = e.blob() == null ? null
                        : Files.readString(root.resolve(Integer.toString(turn)).resolve("blobs").resolve(e.blob()), StandardCharsets.UTF_8);
                if (e.tooLarge()) {
                    sb.append(e.display()).append(": over 10 MB, no diff\n");
                    continue;
                }
                String after;
                try {
                    byte[] now = PlainFiles.read(workspace, e.path());
                    after = now == null ? null : new String(now, StandardCharsets.UTF_8);
                } catch (PlainFiles.NotPlain | dev.jharness.security.Workspace.PathException x) {
                    sb.append(e.display()).append(": not a plain file any more, no diff\n");
                    continue;
                }
                sb.append(Diffs.unified(e.display(), before, after));
            }
        } catch (IOException ex) {
            throw new UncheckedIOException(ex);
        }
        return sb.toString();
    }

    /** For tests: the last turn with a checkpoint, or 0. */
    synchronized int lastTurn() {
        List<Integer> t = turns();
        return t.isEmpty() ? 0 : t.getLast();
    }

    static JsonNode manifest(Path root, int turn) throws IOException {
        return Json.parse(Files.readString(root.resolve(Integer.toString(turn)).resolve("manifest.json")));
    }
}
