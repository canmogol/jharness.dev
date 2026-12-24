package dev.jharness.sandbox;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.events.SessionLog;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermission;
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

/**
 * Per-turn file checkpoints (D-044): the content of each file before the agent first changes it in
 * a turn, and the hash of what the agent left, under
 * {@code ~/.jharness/checkpoints/<project-hash>/<session-id>/<turn>/}.
 */
public final class Checkpoints {

    public static final long MAX_BYTES = 10L << 20;

    /**
     * One file in one turn's checkpoint.
     *
     * @param display the name the user and the model see; for a file on the deny list (spec 213)
     *     its folder and a number, never its own name
     * @param perms spec 227: the file's permission bits when it was saved; null when it didn't exist or has none
     * @param afterPerms the bits the agent left; null when it left no file
     * @param mixed someone else changed the file between two of the agent's changes in this turn, so what the agent left
     *     holds text that no copy has; it goes with the text when the agent moves the file ({@link #moved})
     * @param hidden on the deny list: named as {@code display} only, its text never shown in a diff
     */
    record Entry(
            String display,
            Path path,
            boolean existed,
            String blob,
            String after,
            boolean tooLarge,
            boolean hidden,
            Set<PosixFilePermission> perms,
            Set<PosixFilePermission> afterPerms,
            boolean mixed) {

        Entry withMixed(boolean m) {
            return new Entry(display, path, existed, blob, after, tooLarge, hidden, perms, afterPerms, m);
        }
    }

    /** Numbers the deny-listed files saved, so each masked name is its own. */
    private int masked;

    /**
     * A file /undo can't restore until the user acts, since running it again gives the same result.
     * {@code at} is the thing in the way, as the user sees it: the file itself, or a folder on its way that is a link or
     * a file now.
     */
    public record Blocked(String file, Kind kind, String at) {

        /** What is in the way. */
        public enum Kind {
            SETID,
            FOLDER,
            LINK,
            FILE,
            OTHER
        }

        /** What the user must do first, {@code name} formatting each path. */
        public String todo(java.util.function.UnaryOperator<String> name) {
            return switch (kind) {
                case SETID -> "clear its setuid or setgid bit (chmod u-s,g-s " + name.apply(at) + ")";
                case FOLDER -> "move away the folder now at " + name.apply(at);
                case LINK -> "move away the link now at " + name.apply(at);
                case FILE -> "move away the file now at " + name.apply(at);
                case OTHER -> "move away what is now at " + name.apply(at) + " (it isn't a plain file)";
            };
        }

        String shown() {
            return file + ": " + todo(n -> n);
        }
    }

    /**
     * The outcome of {@link #restore}. {@code notes} say, one sentence each, why a file wasn't restored or what to know
     * about one that was.
     */
    public record Restore(
            boolean done,
            List<String> restored,
            List<String> conflicts,
            List<String> notRestorable,
            List<String> gitOps,
            List<Integer> turns,
            List<String> notes,
            List<String> again,
            List<Blocked> blocked) {

        /**
         * @param again files not restored this time because an open didn't finish or wasn't tried; the
         *     undone turns are then kept exactly as they were ({@code done} false)
         * @param blocked the files, of {@code again} or {@code conflicts}, that even a forced rerun can't
         *     restore until the user acts
         */
        public Restore {
            notes = List.copyOf(notes);
            again = List.copyOf(again);
            blocked = List.copyOf(blocked);
        }

        public Restore(
                boolean done,
                List<String> restored,
                List<String> conflicts,
                List<String> notRestorable,
                List<String> gitOps,
                List<Integer> turns,
                List<String> notes) {
            this(done, restored, conflicts, notRestorable, gitOps, turns, notes, List.of(), List.of());
        }

        public Restore(
                boolean done,
                List<String> restored,
                List<String> conflicts,
                List<String> notRestorable,
                List<String> gitOps,
                List<Integer> turns) {
            this(done, restored, conflicts, notRestorable, gitOps, turns, List.of(), List.of(), List.of());
        }

        /** The message for the terminal, where {@code --force} can be added. */
        public String message() {
            return text(false);
        }

        /** The message for the browser, whose undo never forces. */
        public String browserMessage() {
            return text(true);
        }

        private String text(boolean browser) {
            if (turns.isEmpty()) {
                return "Nothing to undo.";
            }
            StringBuilder sb = new StringBuilder();
            if (!done && again.isEmpty()) {
                sb.append("Not undone: these files changed since the agent wrote them: ")
                        .append(String.join(", ", conflicts))
                        .append('.');
                if (blocked.size() == conflicts.size() && !blocked.isEmpty()) {
                    return sb.append(" Even --force can't restore them until you act: ")
                            .append(shownBlocked())
                            .append('.')
                            .toString();
                }
                sb.append(
                        browser
                                ? " Resolve them, or run the same command with --force in the terminal to restore them anyway"
                                : " Use --force to restore them anyway");
                if (!blocked.isEmpty()) {
                    sb.append("; even --force can't restore ").append(shownBlocked());
                }
                sb.append('.');
                notes.forEach(n -> sb.append(' ').append(n));
                return sb.toString();
            }
            Set<String> stuck =
                    new java.util.HashSet<>(blocked.stream().map(Blocked::file).toList());
            List<String> rerun = again.stream().filter(f -> !stuck.contains(f)).toList();
            String finish = blocked.isEmpty()
                    ? "run the same command again to finish."
                    : "once you have done that, run the same command again to finish.";
            if (!done && restored.isEmpty()) {
                sb.append("Not undone: nothing was restored")
                        .append(rerun.isEmpty() ? "" : " (" + String.join(", ", rerun) + ")")
                        .append(", and the turns are kept as they were.");
                notes.forEach(n -> sb.append(' ').append(n));
                if (!blocked.isEmpty()) {
                    sb.append(" Not restored until you act: ")
                            .append(shownBlocked())
                            .append('.');
                }
                return sb.append(' ')
                        .append(Character.toUpperCase(finish.charAt(0)))
                        .append(finish.substring(1))
                        .toString();
            }
            if (done) {
                sb.append(
                        turns.size() == 1
                                ? "Undid turn " + turns.getFirst() + ". "
                                : "Undid turns "
                                        + String.join(
                                                ", ",
                                                turns.stream()
                                                        .map(String::valueOf)
                                                        .toList()) + ". ");
            }
            sb.append(restored.isEmpty() ? "No files to restore." : "Restored " + String.join(", ", restored) + ".");
            if (!rerun.isEmpty()) {
                sb.append(" Not restored this time: ")
                        .append(String.join(", ", rerun))
                        .append('.');
            }
            if (!blocked.isEmpty()) {
                sb.append(" Not restored until you act: ")
                        .append(shownBlocked())
                        .append('.');
            }
            if (!again.isEmpty()) {
                sb.append(" The undone turns are kept as they were; ").append(finish);
            }
            if (!notRestorable.isEmpty()) {
                sb.append(" Not restorable: ")
                        .append(String.join(", ", notRestorable))
                        .append('.');
            }
            notes.forEach(n -> sb.append(' ').append(n));
            if (!gitOps.isEmpty()) {
                sb.append(" Git state was not undone (the undone turns ran git ")
                        .append(String.join(", ", gitOps))
                        .append(").");
            }
            return sb.toString();
        }

        private String shownBlocked() {
            return String.join("; ", blocked.stream().map(Blocked::shown).toList());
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
        return home.resolve(".jharness")
                .resolve("checkpoints")
                .resolve(SessionLog.projectFolder(workspace))
                .resolve(session);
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
                if (!d.getFileName().toString().equals(current)
                        && Files.isDirectory(d, LinkOption.NOFOLLOW_LINKS)
                        && !Files.isSymbolicLink(d)
                        && newest(d).isBefore(cutoff)) {
                    old.add(d);
                }
            }
        } catch (IOException | UncheckedIOException e) {
            return new Pruned(0, 0);
        }
        for (Path d : old) {
            try {
                long size = 0;
                try (var walk = Files.walk(d)) {
                    for (Path x : (Iterable<Path>) walk::iterator) {
                        if (Files.isRegularFile(x, LinkOption.NOFOLLOW_LINKS)) {
                            size += Files.size(x);
                        }
                    }
                }
                if (!dev.jharness.lsp.NonBlockingFolder.deleteTree(d)) {
                    continue;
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
                            return Files.getLastModifiedTime(x, LinkOption.NOFOLLOW_LINKS)
                                    .toInstant();
                        } catch (IOException e) {
                            return java.time.Instant.MAX;
                        }
                    })
                    .max(java.util.Comparator.naturalOrder())
                    .orElse(java.time.Instant.MAX);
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
     * anything else, read without following a link, so a link never matches a saved hash.
     */
    private String hashOf(Path p) throws IOException {
        try {
            byte[] b = PlainFiles.read(workspace, p);
            return b == null ? "absent" : sha(b);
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
        return beforeChange(turn, file, display, false);
    }

    /**
     * As above; a {@code hidden} file (on the deny list, spec 213: one a deleted build folder held) is saved and restored
     * like any other, but its events, {@code /undo}'s messages and {@code /diff} name only its folder and a number, and
     * no diff shows its text.
     */
    public synchronized boolean beforeChange(int turn, Path file, String display, boolean hidden) {
        Map<Path, Entry> t = turns.computeIfAbsent(turn, k -> new LinkedHashMap<>());
        Entry had = t.get(file);
        if (had != null) {
            if (!had.mixed() && !asLeft(had, file)) {
                t.put(file, had.withMixed(true));
            }
            return false;
        }
        if (hidden) {
            int slash = display.lastIndexOf('/');
            display = (slash < 0 ? "" : display.substring(0, slash + 1)) + "(file on the deny list " + ++masked + ")";
        }
        try {
            boolean existed = Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS);
            String blob = null;
            boolean large = false;
            Set<PosixFilePermission> perms = null;
            if (existed) {
                if (Files.size(file) > MAX_BYTES) {
                    large = true;
                } else {
                    // Read without following a link (S1): a file swapped for one since the check is refused.
                    PlainFiles.Kept saved = PlainFiles.keep(workspace, file);
                    if (saved == null) {
                        throw new IOException(display + " is gone");
                    }
                    perms = saved.perms();
                    Path dir = privateDir(root.resolve(Integer.toString(turn)).resolve("blobs"));
                    blob = Integer.toString(++blobs);
                    Path b = dir.resolve(blob);
                    Files.write(b, saved.data());
                    Files.setPosixFilePermissions(b, PosixFilePermissions.fromString("rw-------"));
                }
            }
            t.put(file, new Entry(display, file, existed, blob, null, large, hidden, perms, null, false));
            writeManifest(turn);
            bus.publish(
                    origin.get(),
                    "checkpoint.saved",
                    Json.object()
                            .put("path", display)
                            .put("checkpointTurn", turn)
                            .put("existed", existed)
                            .put("tooLarge", large));
            return true;
        } catch (IOException e) {
            throw new UncheckedIOException("cannot save checkpoint for " + display, e);
        }
    }

    /**
     * Drops what {@link #beforeChange} just saved for a change that then didn't happen, so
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

    /**
     * Files the agent moved in this turn, old name to new, once the moves happened: the text someone else added goes with
     * the file, so its mark does too, and undo then names the file that holds the text. The marks are read before any is
     * set, as two files may have swapped names.
     */
    public synchronized void moved(int turn, Map<Path, Path> moves) {
        Map<Path, Entry> t = turns.getOrDefault(turn, Map.of());
        List<Path> to = new ArrayList<>();
        moves.forEach((from, dst) -> {
            Entry e = t.get(from);
            if (e != null && e.mixed()) {
                t.put(from, e.withMixed(false));
                to.add(dst);
            }
        });
        to.forEach(p -> t.computeIfPresent(p, (k, e) -> e.withMixed(true)));
    }

    /** Records what the agent left, for the conflict check at undo time. */
    public synchronized void afterChange(int turn, Path file) {
        Map<Path, Entry> t = turns.get(turn);
        if (t == null || !t.containsKey(file)) {
            return;
        }
        try {
            Entry e = t.get(file);
            String after = hashOf(file);
            t.put(
                    file,
                    new Entry(
                            e.display(),
                            e.path(),
                            e.existed(),
                            e.blob(),
                            after,
                            e.tooLarge(),
                            e.hidden(),
                            e.perms(),
                            perms(file),
                            e.mixed()));
            writeManifest(turn);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /**
     * Spec 227: drops what {@link #beforeChange} saved for a file that the change then left as it was (git refused), so
     * {@code /undo} doesn't name it.
     */
    public synchronized void forgetUnchanged(int turn, Path file) {
        Entry e = turns.getOrDefault(turn, Map.of()).get(file);
        try {
            if (e != null
                    && !e.tooLarge()
                    && before(e).equals(hashOf(file))
                    && java.util.Objects.equals(e.perms(), perms(file))) {
                forget(turn, file);
            }
        } catch (IOException x) {
            throw new UncheckedIOException(x);
        }
    }

    /**
     * Whether someone else changed the file in this turn after a change of the agent's: it no longer has the text and the
     * permission bits that change left, or a later change of the agent's found it so. This turn's copy is from before that
     * change, so replacing the file now would lose what it holds.
     */
    public synchronized boolean changedSince(int turn, Path file) {
        Entry e = turns.getOrDefault(turn, Map.of()).get(file);
        return e != null && (e.mixed() || e.after() == null || !asLeft(e, file));
    }

    /**
     * Whether the file is as the agent's last change in the turn left it, or as it was saved when that change failed and
     * recorded nothing. A file too large to save has no text to compare with then.
     */
    private boolean asLeft(Entry e, Path file) {
        try {
            if (e.after() == null) {
                return e.tooLarge()
                        || before(e).equals(hashOf(file)) && java.util.Objects.equals(e.perms(), perms(file));
            }
            return hashOf(file).equals(e.after()) && java.util.Objects.equals(e.afterPerms(), perms(file));
        } catch (IOException x) {
            throw new UncheckedIOException(x);
        }
    }

    /** A plain file's permission bits, not following a link; null when there is none. */
    private static Set<PosixFilePermission> perms(Path file) {
        try {
            var a = Files.readAttributes(
                    file, java.nio.file.attribute.PosixFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
            return a.isRegularFile() ? Set.copyOf(a.permissions()) : null;
        } catch (IOException | UnsupportedOperationException x) {
            return null;
        }
    }

    /**
     * Spec 227: the permission bits a restored file gets, from its entries in the undone turns, newest first. Each turn's
     * own change of the bits is taken back; bits set since by someone else stay, as the guide says of an edited file. A file
     * the agent deleted gets back the bits it had, whatever has its name now, so a private file comes back private.
     */
    private static Set<PosixFilePermission> wantedPerms(List<Entry> newestFirst, Set<PosixFilePermission> now) {
        Set<PosixFilePermission> p = now;
        for (Entry e : newestFirst) {
            if (e.afterPerms() == null || e.afterPerms().equals(p)) {
                p = e.perms();
            }
        }
        return p;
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
            ObjectNode f = files.addObject()
                    .put("path", e.display())
                    .put("existed", e.existed())
                    .put("tooLarge", e.tooLarge());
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
        return restoreChecked(keepThrough, force);
    }

    /**
     * Every file is read and checked before anything is written, and undo is idempotent. A file is
     * fine when it holds what the agent left (the newest entry's "after", or that entry's "before" when its write never
     * happened, H3), so it is restored, or already holds the target text (restored by an earlier, partial run), so it
     * counts as restored without a write. Anything else changed since, or between two of the agent's edits in one turn, whose text no
     * copy has, or between two undone turns, whose text only a copy these turns drop has ({@link #others}): a conflict,
     * named, and nothing is written unless forced. A FIFO or anything else that isn't a plain file is refused at once without
     * being read (spec 203) and counts as changed. A file that then isn't restored, for any reason, keeps the undone turns exactly as they were (D1, H2): running the same
     * command again finishes it. Only a file over 10 MB, which was never saved, doesn't hold a turn back,
     * unless a later turn's copy of it holds someone else's text.
     */
    private Restore restoreChecked(int keepThrough, boolean force) {
        List<Integer> undone = turns().stream().filter(t -> t > keepThrough).toList();
        // earliest entry per file (what to restore) and newest (what the agent left)
        Map<Path, Entry> firstOf = new LinkedHashMap<>();
        Map<Path, Entry> lastOf = new LinkedHashMap<>();
        Map<Path, List<Entry>> newestFirst = new LinkedHashMap<>();
        for (int t : undone) {
            for (Entry e : turns.getOrDefault(t, Map.of()).values()) {
                firstOf.putIfAbsent(e.path(), e);
                lastOf.put(e.path(), e);
                newestFirst.computeIfAbsent(e.path(), k -> new ArrayList<>()).addFirst(e);
            }
        }
        List<String> gitOps = new ArrayList<>();
        undone.forEach(t -> git.getOrDefault(t, Set.of()).forEach(op -> {
            if (!gitOps.contains(op)) {
                gitOps.add(op);
            }
        }));
        try {
            List<String> conflicts = new ArrayList<>();
            List<Blocked> blocked = new ArrayList<>();
            java.util.Set<Path> already = new java.util.HashSet<>();
            Map<Path, Set<PosixFilePermission>> perms = new java.util.HashMap<>();
            List<String> inCopies = new ArrayList<>();
            List<String> gone = new ArrayList<>();
            for (Entry e : firstOf.values()) {
                String target = before(e);
                Others others = others(newestFirst.get(e.path()), target);
                // A file whose first text wasn't saved isn't written, but the undo drops the later copies of it.
                if (e.tooLarge() && !others.saved()) {
                    continue;
                }
                String left = left(lastOf.get(e.path()));
                String now = hashOf(e.path());
                Set<PosixFilePermission> bits = perms(e.path());
                Set<PosixFilePermission> wanted = wantedPerms(newestFirst.get(e.path()), bits);
                perms.put(e.path(), wanted);
                boolean conflict;
                if (now.equals(target)) {
                    if (!e.existed() || wanted == null || wanted.equals(bits)) {
                        already.add(e.path());
                    }
                    // The agent itself left the file so, and someone else's text may be in a later copy. When the
                    // agent left another text, a partial undo or the user put this one back: it counts as restored.
                    conflict = others.saved() && now.equals(left);
                    if (!conflict && others.gone()) {
                        gone.add(e.display());
                    }
                } else {
                    conflict = !now.equals(left)
                            || others.saved()
                            || newestFirst.get(e.path()).stream().anyMatch(Entry::mixed);
                }
                if (conflict) {
                    conflicts.add(e.display());
                    if (others.undoBrings() && now.equals(left)) {
                        inCopies.add(e.display());
                    }
                    Blocked b = blocker(e);
                    if (b != null) {
                        blocked.add(b);
                    }
                }
            }
            if (!conflicts.isEmpty() && !force) {
                List<String> hint = inCopies.isEmpty()
                        ? List.of()
                        : List.of("Someone else's text in " + String.join(", ", inCopies)
                                + " was saved by a later turn: /undo, one turn at a time, brings that text back.");
                return new Restore(false, List.of(), conflicts, List.of(), gitOps, undone, hint, List.of(), blocked);
            }
            blocked.clear();
            List<String> restored = new ArrayList<>();
            List<String> skipped = new ArrayList<>();
            List<String> notes = new ArrayList<>();
            List<String> again = new ArrayList<>();
            List<String> overwrote = new ArrayList<>();
            for (Entry e : firstOf.values()) {
                if (e.tooLarge()) {
                    skipped.add(e.display());
                    notes.add(e.display() + " was over 10 MB, so it wasn't saved.");
                    continue;
                }
                if (already.contains(e.path())) {
                    restored.add(e.display());
                    if (conflicts.contains(e.display())) {
                        overwrote.add(e.display());
                    }
                    continue;
                }
                // Written or removed only as a plain file, through folders opened without following a
                // link. A4: a file with a second name is replaced under this name only, which never writes the others.
                try {
                    boolean there = PlainFiles.exists(e.path());
                    if (!e.existed()) {
                        if (there) {
                            PlainFiles.delete(workspace, e.path(), true);
                        }
                    } else if (PlainFiles.restore(workspace, e.path(), blob(e), !there, perms.get(e.path()))) {
                        notes.add(e.display() + " had a second name (a hard link); only " + e.display()
                                + " was restored, and the other name keeps the text it had.");
                    }
                    restored.add(e.display());
                    // Named as overwritten changes, without claiming whose (the user's, or text an
                    // earlier, partial undo put back); only the turns being undone are read.
                    if (conflicts.contains(e.display())) {
                        overwrote.add(e.display());
                    }
                } catch (PlainFiles.NotPlain | dev.jharness.security.Workspace.PathException x) {
                    // H2: left as it is, for whatever reason (forced or a swap after its check): the turns stay too.
                    again.add(e.display());
                    // I1: what is in the way now: the user's to move, or a race a rerun can get past.
                    Blocked b = blocker(e);
                    if (b != null) {
                        blocked.add(b);
                    } else {
                        notes.add(why(e, x) + "; it was left as it is.");
                    }
                }
            }
            if (!overwrote.isEmpty()) {
                notes.addFirst("Overwrote changes made since the agent's edit: " + String.join(", ", overwrote) + ".");
            }
            if (!gone.isEmpty()) {
                notes.add(String.join(", ", gone) + " changed before the agent deleted or replaced "
                        + (gone.size() == 1 ? "it" : "them") + " in the same turn; that change is in no copy.");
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
            return new Restore(again.isEmpty(), restored, conflicts, skipped, gitOps, undone, notes, again, blocked);
        } catch (IOException e) {
            throw new UncheckedIOException("cannot restore checkpoint", e);
        }
    }

    /**
     * What keeps this file from being restored until the user acts, as it is now: a link, a file or another
     * non-folder at a folder on its way; a folder, a link or another non-file at its name; or a setuid or setgid bit on a
     * file to be replaced. Null when nothing is in the way (a race, or an open that didn't finish), so a rerun may finish.
     * Read by path without following a link, only to word the message.
     */
    private Blocked blocker(Entry e) {
        Path p = e.path();
        if (!p.startsWith(workspace) || p.equals(workspace)) {
            return null;
        }
        Path rel = workspace.relativize(p);
        Path at = workspace;
        for (int i = 0; i < rel.getNameCount(); i++) {
            at = at.resolve(rel.getName(i));
            boolean last = i == rel.getNameCount() - 1;
            String shown = last ? e.display() : workspace.relativize(at).toString();
            java.nio.file.attribute.BasicFileAttributes a;
            try {
                a = Files.readAttributes(
                        at, java.nio.file.attribute.BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
            } catch (IOException x) {
                return null;
            }
            if (a.isSymbolicLink()) {
                return new Blocked(e.display(), Blocked.Kind.LINK, shown);
            }
            if (!last) {
                if (!a.isDirectory()) {
                    return new Blocked(e.display(), a.isRegularFile() ? Blocked.Kind.FILE : Blocked.Kind.OTHER, shown);
                }
            } else if (a.isDirectory()) {
                return new Blocked(e.display(), Blocked.Kind.FOLDER, shown);
            } else if (!a.isRegularFile()) {
                return new Blocked(e.display(), Blocked.Kind.OTHER, shown);
            } else if (e.existed() && (mode(at) & 06000) != 0) {
                return new Blocked(e.display(), Blocked.Kind.SETID, shown);
            }
        }
        return null;
    }

    private static int mode(Path file) {
        try {
            return Files.getAttribute(file, "unix:mode", LinkOption.NOFOLLOW_LINKS) instanceof Integer n ? n : 0;
        } catch (IOException | UnsupportedOperationException | IllegalArgumentException x) {
            return 0;
        }
    }

    /** The saved text of the file as it was before this entry's turn. */
    private byte[] blob(Entry e) throws IOException {
        return Files.readAllBytes(
                root.resolve(Integer.toString(turnOf(e))).resolve("blobs").resolve(e.blob()));
    }

    /**
     * The hash of the file as it was before this entry's turn; {@code absent} when it didn't exist, {@code too large} when
     * it wasn't saved, which no file's state equals.
     */
    private String before(Entry e) throws IOException {
        return e.tooLarge() ? "too large" : e.existed() ? sha(blob(e)) : "absent";
    }

    /** What the agent left in this entry's turn: what it found when its change failed and recorded nothing. */
    private String left(Entry e) throws IOException {
        return e.after() != null ? e.after() : before(e);
    }

    /**
     * What someone else changed in a file while the undone turns ran.
     *
     * @param saved their text is in a copy that a later one of these turns saved, or was too large for one: undoing them
     *     all would drop it
     * @param gone the agent deleted or replaced their text in the turn they wrote it, so no copy has it
     * @param undoBrings undoing one turn at a time gives their text back
     */
    private record Others(boolean saved, boolean gone, boolean undoBrings) {}

    /** Compares what each turn found in the file with what the turn before it left. */
    private Others others(List<Entry> newestFirst, String target) throws IOException {
        boolean saved = false;
        boolean gone = false;
        boolean undoBrings = false;
        // Whether every turn from here to the newest can be undone without --force.
        boolean clean = true;
        for (int i = 0; i < newestFirst.size(); i++) {
            Entry e = newestFirst.get(i);
            if (e.mixed() && e.after() != null) {
                if (e.after().equals(target)) {
                    gone = true;
                } else if (i > 0) {
                    saved = true;
                    undoBrings |= clean && !e.after().equals("absent");
                }
            }
            clean &= !e.mixed() && !e.tooLarge();
            if (i + 1 < newestFirst.size()) {
                String found = before(e);
                if (!found.equals(target) && !found.equals(left(newestFirst.get(i + 1)))) {
                    saved = true;
                    undoBrings |= clean && !found.equals("absent");
                }
            }
        }
        return new Others(saved, gone, undoBrings);
    }

    /** Why a file wasn't restored, from the refusal, naming it and its folders as the user sees them. */
    private String why(Entry e, Exception x) {
        if (e.hidden()) {
            return e.display() + " couldn't be put back";
        }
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
        Map<Path, Entry> t = turns.get(turn);
        if (t == null) {
            return "";
        }
        StringBuilder sb = new StringBuilder();
        try {
            for (Entry e : t.values()) {
                String before = e.blob() == null
                        ? null
                        : Files.readString(
                                root.resolve(Integer.toString(turn))
                                        .resolve("blobs")
                                        .resolve(e.blob()),
                                StandardCharsets.UTF_8);
                if (e.tooLarge()) {
                    sb.append(e.display()).append(": over 10 MB, no diff\n");
                    continue;
                }
                if (e.hidden()) {
                    sb.append(e.display()).append(": on the deny list, no diff\n");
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

    static JsonNode manifest(Path root, int turn) throws IOException {
        return Json.parse(Files.readString(root.resolve(Integer.toString(turn)).resolve("manifest.json")));
    }
}
