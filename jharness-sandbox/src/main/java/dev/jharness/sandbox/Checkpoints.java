package dev.jharness.sandbox;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.events.SessionLog;
import dev.jharness.sandbox.OthersText.Step;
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
     * @param before the file's state when it was saved: its hash, {@code absent}, or {@code too large} when it wasn't
     *     saved, which no file's state equals
     * @param mixed someone else changed the file, its text or its permission bits, between two of the agent's changes in
     *     this turn, so what the agent left holds text or bits that no copy has
     * @param mixedText it was the text; this then goes along when the agent moves the file ({@link #moved})
     * @param hidden on the deny list: named as {@code display} only, its text never shown in a diff
     */
    record Entry(
            String display,
            Path path,
            boolean existed,
            String before,
            String blob,
            String after,
            boolean tooLarge,
            boolean hidden,
            Set<PosixFilePermission> perms,
            Set<PosixFilePermission> afterPerms,
            boolean mixed,
            boolean mixedText) {

        Entry withMixed(boolean any, boolean text) {
            return new Entry(
                    display, path, existed, before, blob, after, tooLarge, hidden, perms, afterPerms, any, text);
        }

        /** What the agent left: what it found when its change failed and recorded nothing. */
        String left() {
            return after != null ? after : before;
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
            List<Blocked> blocked,
            List<Spelled> spelled) {

        /**
         * A conflict over a file's name, on a disk that ignores its letter case.
         *
         * @param file the name the undo gives back
         * @param now the name the file has now, null when it isn't shown; with {@code twice} its other name in these turns
         * @param twice whether the undone turns changed the file under both names, so that they can't be undone at once
         * @param changed whether it is a conflict for its text too
         */
        public record Spelled(String file, String now, boolean twice, boolean changed) {}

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
            spelled = List.copyOf(spelled);
        }

        public Restore(
                boolean done,
                List<String> restored,
                List<String> conflicts,
                List<String> notRestorable,
                List<String> gitOps,
                List<Integer> turns,
                List<String> notes) {
            this(done, restored, conflicts, notRestorable, gitOps, turns, notes, List.of(), List.of(), List.of());
        }

        public Restore(
                boolean done,
                List<String> restored,
                List<String> conflicts,
                List<String> notRestorable,
                List<String> gitOps,
                List<Integer> turns) {
            this(done, restored, conflicts, notRestorable, gitOps, turns, List.of(), List.of(), List.of(), List.of());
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
                sb.append("Not undone: ");
                for (Spelled f : spelled) {
                    if (f.twice()) {
                        return sb.append(f.file() + " and " + f.now()
                                        + " are one file on this disk, and these turns changed it"
                                        + " under both names. Undo one turn at a time instead.")
                                .toString();
                    }
                }
                List<String> named = spelled.stream()
                        .filter(f -> !f.changed())
                        .map(Spelled::file)
                        .toList();
                List<String> changed =
                        conflicts.stream().filter(f -> !named.contains(f)).toList();
                if (!changed.isEmpty()) {
                    sb.append("these files changed since the agent wrote them: ")
                            .append(String.join(", ", changed))
                            .append('.');
                }
                for (Spelled f : spelled) {
                    sb.append(sb.toString().endsWith(" ") ? "" : " ")
                            .append(f.file())
                            .append(" has another spelling now")
                            .append(f.now() == null ? "" : " (" + f.now() + ")")
                            .append(" than the agent left.");
                }
                if (blocked.size() == conflicts.size() && !blocked.isEmpty()) {
                    return sb.append(" Even --force can't restore them until you act: ")
                            .append(shownBlocked())
                            .append('.')
                            .toString();
                }
                if (changed.isEmpty() && blocked.isEmpty()) {
                    String now = spelled.size() == 1 && spelled.getFirst().now() != null
                            ? spelled.getFirst().now() + " holds"
                            : "the files hold";
                    sb.append(browser ? " Run the same command with --force in the terminal" : " Use --force")
                            .append(" to put the old name and text back, over what ")
                            .append(now)
                            .append(" now.");
                    notes.forEach(n -> sb.append(' ').append(n));
                    return sb.toString();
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

    /** turn -> every change the agent made of a file, in order: the entries keep only a turn's first and last state. */
    private final TreeMap<Integer, List<Step>> steps = new TreeMap<>();

    private final TreeMap<Integer, Set<String>> git = new TreeMap<>();
    private int blobs;

    private final java.util.function.BiPredicate<Path, Path> oneEntry;

    /** Whether two names in a folder are one entry of it on this disk. */
    java.util.function.BiPredicate<Path, Path> oneEntry() {
        return oneEntry;
    }

    /** Names the agent gave a file by changing only their letter case, and the names before: one file on some disks. */
    private final Set<Path> respelled = new java.util.HashSet<>();

    /** Files git changed whose hash is still to be taken, in the order they were saved. */
    private final java.util.ArrayDeque<Unread> unread = new java.util.ArrayDeque<>();

    /**
     * @param stamp the file's {@link #stamp} when git had ended
     * @param first whether the change's own copy is the first of the turn
     */
    private record Unread(int turn, Path file, String stamp, boolean first) {}

    /** The state of a file that changed before its hash was taken: no file's state equals it. */
    private static final String CHANGED_SINCE = "changed since";

    public Checkpoints(Path root, Path workspace, EventBus bus, Supplier<Origin> origin) {
        this(root, workspace, bus, origin, CaseRename::oneEntry);
    }

    /** @param oneEntry whether the disk takes two names in a folder for one entry; tests answer for a disk that ignores case */
    Checkpoints(
            Path root,
            Path workspace,
            EventBus bus,
            Supplier<Origin> origin,
            java.util.function.BiPredicate<Path, Path> oneEntry) {
        this.oneEntry = oneEntry;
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
        if (!there(p)) {
            return OthersText.ABSENT;
        }
        try {
            byte[] b = PlainFiles.read(workspace, p);
            return b == null ? OthersText.ABSENT : sha(b);
        } catch (PlainFiles.NotPlain | dev.jharness.security.Workspace.PathException e) {
            return "not a plain file";
        }
    }

    /**
     * Whether what is found at this path has this name. On a disk that ignores case a file is found under another spelling
     * too; one the agent renamed that way has only the name its folder lists.
     */
    private boolean there(Path p) {
        return !respelled.contains(p) || CaseRename.listed(p);
    }

    /**
     * What has the place of a respelled file under a spelling that none of {@code known} has: the user, or git, gave it that
     * one after the agent's rename. Null when nothing has.
     */
    private Path spelledOtherwise(Path p, Set<Path> known) {
        Path other = respelled.contains(p) ? CaseRename.inPlaceOf(p, oneEntry) : null;
        return other == null || known.contains(other) ? null : other;
    }

    /**
     * The entry before {@code e} that names the same file by another spelling, when both have a copy to put back; null for
     * none. That takes a new spelling from someone else, or from git, as the agent's own rename leaves no copy for the new name.
     */
    private Entry otherNameOf(Entry e, java.util.Collection<Entry> inOrder) {
        for (Entry o : inOrder) {
            if (o.path().equals(e.path())) {
                return null;
            }
            // Only on a disk that takes the spellings for one name is any name respelled.
            if (o.existed()
                    && e.existed()
                    && (respelled.contains(o.path()) || respelled.contains(e.path()))
                    && java.util.Objects.equals(o.path().getParent(), e.path().getParent())
                    && dev.jharness.security.Spelling.same(
                            String.valueOf(o.path().getFileName()),
                            String.valueOf(e.path().getFileName()))) {
                return o;
            }
        }
        return null;
    }

    /** Both names of a file that is about to get another letter case; from here on each counts as spelled only. */
    synchronized void respelled(Path from, Path to) {
        respelled.add(from);
        respelled.add(to);
    }

    /** As {@link #hashOf}, but {@code too large} for a file that no turn would save, as an entry says of it. */
    private String stateOf(Path p, String state) throws IOException {
        return !state.equals(OthersText.ABSENT)
                        && Files.isRegularFile(p, LinkOption.NOFOLLOW_LINKS)
                        && Files.size(p) > MAX_BYTES
                ? OthersText.TOO_LARGE
                : state;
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
        readTheRest();
        Map<Path, Entry> t = turns.computeIfAbsent(turn, k -> new LinkedHashMap<>());
        Entry had = t.get(file);
        if (had != null) {
            try {
                String state = hashOf(file);
                String found = stateOf(file, state);
                boolean asLeft = asLeft(had, file, state);
                boolean text = !asLeft && !state.equals(had.left()) && !state.equals(OthersText.ABSENT);
                t.put(file, had.withMixed(had.mixed() || !asLeft, had.mixedText() || text));
                steps(turn).add(new Step(file, found, false, !asLeft && state.equals(had.left())));
            } catch (IOException e) {
                throw new UncheckedIOException(e);
            }
            return false;
        }
        if (hidden) {
            int slash = display.lastIndexOf('/');
            display = (slash < 0 ? "" : display.substring(0, slash + 1)) + "(file on the deny list " + ++masked + ")";
        }
        Path copy = null;
        try {
            boolean existed = there(file) && Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS);
            String before = OthersText.ABSENT;
            String blob = null;
            boolean large = false;
            Set<PosixFilePermission> perms = null;
            if (existed) {
                if (Files.size(file) > MAX_BYTES) {
                    large = true;
                    before = OthersText.TOO_LARGE;
                } else {
                    // Read without following a link (S1): a file swapped for one since the check is refused.
                    PlainFiles.Kept saved = PlainFiles.keep(workspace, file);
                    if (saved == null) {
                        throw new IOException(display + " is gone");
                    }
                    perms = saved.perms();
                    before = sha(saved.data());
                    Path dir = privateDir(root.resolve(Integer.toString(turn)).resolve("blobs"));
                    blob = Integer.toString(++blobs);
                    copy = dir.resolve(blob);
                    Files.write(copy, saved.data());
                    Files.setPosixFilePermissions(copy, PosixFilePermissions.fromString("rw-------"));
                }
            }
            t.put(
                    file,
                    new Entry(display, file, existed, before, blob, null, large, hidden, perms, null, false, false));
            steps(turn).add(new Step(file, before, true, false));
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
            // The caller changes nothing now, so the turn has nothing of this file to undo.
            t.remove(file);
            steps(turn).removeIf(s -> file.equals(s.path));
            if (t.isEmpty()) {
                turns.remove(turn);
                steps.remove(turn);
            }
            if (copy != null) {
                delete(copy);
            }
            throw new UncheckedIOException("cannot save checkpoint for " + display, e);
        }
    }

    /** Whether the turn has a record of the file. */
    synchronized boolean changed(int turn, Path file) {
        return turns.getOrDefault(turn, Map.of()).containsKey(file);
    }

    /**
     * Drops what {@link #beforeChange} just saved for a change that then didn't happen, so
     * {@code /undo} never "restores" a file the agent didn't touch (such as deleting one someone else created meanwhile).
     */
    public synchronized void forget(int turn, Path file) {
        readTheRest();
        if (drop(turn, file)) {
            record(turn);
        }
    }

    /** Takes the entry out with its copy; {@link #record} then writes the turn's manifest, once for many. */
    private boolean drop(int turn, Path file) {
        Entry e = turns.getOrDefault(turn, Map.of()).get(file);
        if (e == null) {
            return false;
        }
        turns.get(turn).remove(file);
        steps(turn).removeIf(s -> file.equals(s.path));
        if (e.blob() != null) {
            delete(root.resolve(Integer.toString(turn)).resolve("blobs").resolve(e.blob()));
        }
        return true;
    }

    /** A copy no entry names any more; one that can't be deleted goes with the session's others. */
    private static void delete(Path copy) {
        try {
            Files.deleteIfExists(copy);
        } catch (IOException e) {
            // Left for prune.
        }
    }

    private void record(int turn) {
        try {
            if (turns.getOrDefault(turn, Map.of()).isEmpty()) {
                turns.remove(turn);
                steps.remove(turn);
                Files.deleteIfExists(root.resolve(Integer.toString(turn)).resolve("manifest.json"));
            } else {
                writeManifest(turn);
            }
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /**
     * What the disk says of a file without reading it: another one, or the same with another text or other permission bits,
     * has another stamp. Null when it can't be read, which counts as changed.
     */
    String stamp(Path file) {
        if (!there(file)) {
            return OthersText.ABSENT;
        }
        try {
            return new TreeMap<>(Files.readAttributes(
                            file, "unix:fileKey,size,lastModifiedTime,ctime,mode", LinkOption.NOFOLLOW_LINKS))
                    .toString();
        } catch (java.nio.file.NoSuchFileException e) {
            return OthersText.ABSENT;
        } catch (IOException | UnsupportedOperationException | IllegalArgumentException e) {
            return null;
        }
    }

    /**
     * Drops what {@link #beforeChange} did for files that then weren't touched, as the change never began.
     *
     * @param saved those of {@code files} it saved a copy of
     */
    synchronized void unchanged(int turn, java.util.Collection<Path> files, java.util.Collection<Path> saved) {
        readTheRest();
        for (Path f : files) {
            leftAsFound(turn, f, saved.contains(f));
        }
        record(turn);
    }

    private void leftAsFound(int turn, Path file, boolean first) {
        if (first) {
            drop(turn, file);
            return;
        }
        Step s = lastStep(turn, file);
        if (s != null) {
            s.left = s.found;
        }
    }

    /**
     * Records what git left of files that {@link #beforeChange} was called for. One with the stamp it had is as it was, and
     * isn't read; its entry goes when the copy is this change's. The others are read, but only until the thread is
     * interrupted: the rest wait until something needs them, so that Esc ends the turn at once.
     *
     * @param stamps each file's {@link #stamp} right before it was saved
     * @param saved those whose copy this change made
     * @return the files that changed, each as {@code display} names it
     */
    synchronized List<String> settle(int turn, Map<Path, String> stamps, java.util.Collection<Path> saved) {
        readTheRest();
        List<String> changed = new ArrayList<>();
        stamps.forEach((file, before) -> {
            Entry e = turns.getOrDefault(turn, Map.of()).get(file);
            if (e == null) {
                return;
            }
            String now = stamp(file);
            if (before != null && before.equals(now)) {
                leftAsFound(turn, file, saved.contains(file));
            } else {
                changed.add(e.display());
                unread.add(new Unread(turn, file, now, saved.contains(file)));
            }
        });
        while (!unread.isEmpty() && !Thread.currentThread().isInterrupted()) {
            read(unread.remove());
        }
        record(turn);
        return changed;
    }

    /** Before anything looks at the entries. */
    private void readTheRest() {
        Set<Integer> of = new java.util.TreeSet<>();
        while (!unread.isEmpty()) {
            Unread u = unread.remove();
            read(u);
            of.add(u.turn());
        }
        of.forEach(this::record);
    }

    private void read(Unread u) {
        Entry e = turns.getOrDefault(u.turn(), Map.of()).get(u.file());
        if (e == null) {
            return;
        }
        String after = CHANGED_SINCE;
        Set<PosixFilePermission> bits = perms(u.file());
        try {
            String read = hashOf(u.file());
            // Only the file git left may be taken for it: whoever changed it since, /undo must not write over that.
            if (u.stamp() != null && u.stamp().equals(stamp(u.file()))) {
                after = read;
            }
        } catch (IOException x) {
            // It can't be read, so what git left isn't known.
        }
        if (u.first() && !e.tooLarge() && e.before().equals(after) && java.util.Objects.equals(e.perms(), bits)) {
            drop(u.turn(), u.file());
            return;
        }
        left(u.turn(), e, after, bits);
        Step s = lastStep(u.turn(), u.file());
        if (s != null) {
            try {
                s.left = stateOf(u.file(), after);
            } catch (IOException x) {
                s.left = CHANGED_SINCE;
            }
        }
    }

    private void left(int turn, Entry e, String after, Set<PosixFilePermission> bits) {
        turns.get(turn)
                .put(
                        e.path(),
                        new Entry(
                                e.display(),
                                e.path(),
                                e.existed(),
                                e.before(),
                                e.blob(),
                                after,
                                e.tooLarge(),
                                e.hidden(),
                                e.perms(),
                                bits,
                                e.mixed(),
                                e.mixedText()));
    }

    private List<Step> steps(int turn) {
        return steps.computeIfAbsent(turn, k -> new ArrayList<>());
    }

    /** The agent's last change of the file in the turn; null when there is none. */
    private Step lastStep(int turn, Path file) {
        for (Step s : steps(turn).reversed()) {
            if (file.equals(s.path)) {
                return s;
            }
        }
        return null;
    }

    /**
     * Files the agent moved in this turn, old name to new, once the moves happened: text someone else added goes with the
     * file, so undo then names the file that holds it. All moves are read before any is recorded, as two files may have
     * swapped names. Permission bits someone else set are no text, so their mark stays.
     */
    public synchronized void moved(int turn, Map<Path, Path> moves) {
        readTheRest();
        Map<Path, Entry> t = turns.getOrDefault(turn, Map.of());
        List<Path> to = new ArrayList<>();
        Map<Step, Path> arrived = new java.util.HashMap<>();
        moves.forEach((from, dst) -> {
            Step s = lastStep(turn, from);
            if (s != null) {
                s.moved = true;
                arrived.put(s, dst);
            }
            Entry e = t.get(from);
            if (e != null && e.mixedText()) {
                t.put(from, e.withMixed(false, false));
                to.add(dst);
            }
        });
        to.forEach(p -> t.computeIfPresent(p, (k, e) -> e.withMixed(true, true)));
        if (!arrived.isEmpty()) {
            steps(turn).add(Step.arrival(arrived));
        }
    }

    /**
     * As {@link #moved}, for moves that stopped half way, with the old file still there and the new one too: someone
     * else's text is in both, so undo names either one it would delete.
     */
    public synchronized void copied(int turn, Map<Path, Path> copies) {
        readTheRest();
        Map<Path, Entry> t = turns.getOrDefault(turn, Map.of());
        copies.forEach((from, to) -> {
            Entry e = t.get(from);
            if (e != null && e.mixedText()) {
                t.computeIfPresent(to, (k, had) -> had.withMixed(true, true));
            }
        });
        if (!copies.isEmpty()) {
            steps(turn).add(Step.copies(copies));
        }
    }

    /** Records what the agent left, for the conflict check at undo time. */
    public synchronized void afterChange(int turn, Path file) {
        readTheRest();
        Map<Path, Entry> t = turns.get(turn);
        if (t == null || !t.containsKey(file)) {
            return;
        }
        try {
            Entry e = t.get(file);
            String after = hashOf(file);
            left(turn, e, after, perms(file));
            Step s = lastStep(turn, file);
            if (s != null) {
                s.left = stateOf(file, after);
            }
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
        readTheRest();
        Entry e = turns.getOrDefault(turn, Map.of()).get(file);
        try {
            if (e != null
                    && !e.tooLarge()
                    && e.before().equals(hashOf(file))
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
        readTheRest();
        Entry e = turns.getOrDefault(turn, Map.of()).get(file);
        try {
            return e != null && (e.mixed() || e.after() == null || !asLeft(e, file, hashOf(file)));
        } catch (IOException x) {
            throw new UncheckedIOException(x);
        }
    }

    /**
     * Whether the file is as the agent's last change in the turn left it, or as it was saved when that change failed and
     * recorded nothing. A file too large to save has no text to compare with then.
     */
    private boolean asLeft(Entry e, Path file, String state) {
        if (e.after() == null) {
            return e.tooLarge() || e.before().equals(state) && java.util.Objects.equals(e.perms(), perms(file));
        }
        return state.equals(e.after()) && java.util.Objects.equals(e.afterPerms(), perms(file));
    }

    /** A plain file's permission bits, not following a link; null when there is none. */
    private Set<PosixFilePermission> perms(Path file) {
        if (!there(file)) {
            return null;
        }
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

    /** turn -> the git operations that may have changed files no copy was made of. */
    private final TreeMap<Integer, Set<String>> gitFiles = new TreeMap<>();

    /** A git operation of this turn may have changed files that aren't among the turn's. */
    synchronized void gitChangedFiles(int turn, String op) {
        gitFiles.computeIfAbsent(turn, k -> new LinkedHashSet<>()).add(op);
    }

    /** What {@link #diff} doesn't show of a turn, as a sentence; empty when it shows all. */
    public synchronized String gitNote(int turn) {
        Set<String> ops = gitFiles.getOrDefault(turn, Set.of());
        return ops.isEmpty()
                ? ""
                : "The agent's git " + String.join(" and ", ops)
                        + " may have changed files in the last turn, which /diff doesn't show: look at git status and git"
                        + " log.";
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
        readTheRest();
        return restoreChecked(keepThrough, force);
    }

    /**
     * Every file is read and checked before anything is written, and undo is idempotent. A file is
     * fine when it holds what the agent left (the newest entry's "after", or that entry's "before" when its write never
     * happened, H3), so it is restored, or already holds the target text (restored by an earlier, partial run), so it
     * counts as restored without a write. Anything else is a conflict:
     * changed since; holding text someone else wrote between two of the agent's changes, in one turn or in several, under
     * whatever name; or the last to have held such a text that only a copy these turns drop may have now ({@link
     * OthersText}). It is named, and nothing is written unless forced. A FIFO or anything else that isn't a plain file is refused at once without
     * being read (spec 203) and counts as changed. A file that then isn't restored, for any reason, keeps the undone turns exactly as they were (D1, H2): running the same
     * command again finishes it. Only a file over 10 MB, which was never saved, doesn't hold a turn back,
     * unless a later turn's copy of it may hold someone else's text.
     */
    private Restore restoreChecked(int keepThrough, boolean force) {
        List<Integer> undone = turns().stream().filter(t -> t > keepThrough).toList();
        // earliest entry per file (what to restore) and newest (what the agent left)
        Map<Path, Entry> firstOf = new LinkedHashMap<>();
        Map<Path, Entry> lastOf = new LinkedHashMap<>();
        Map<Path, List<Entry>> newestFirst = new LinkedHashMap<>();
        Map<Path, Integer> firstTurn = new java.util.HashMap<>();
        for (int t : undone) {
            for (Entry e : turns.getOrDefault(t, Map.of()).values()) {
                firstOf.putIfAbsent(e.path(), e);
                firstTurn.putIfAbsent(e.path(), t);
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
        for (Entry e : List.copyOf(firstOf.values())) {
            Entry earlier = otherNameOf(e, firstOf.values());
            if (earlier == null) {
                continue;
            }
            if (firstTurn.get(earlier.path()).equals(firstTurn.get(e.path()))) {
                // One turn can't be undone in parts: its first copy of the file is the one from before it.
                firstOf.remove(e.path());
                continue;
            }
            // Each turn has a copy to put back, under a name of its own, but the disk has room for one of them only.
            var twice = new Restore.Spelled(earlier.display(), e.display(), true, false);
            List<String> both = List.of(earlier.display(), e.display());
            return new Restore(
                    false, List.of(), both, List.of(), gitOps, undone, List.of(), List.of(), List.of(), List.of(twice));
        }
        try {
            List<String> conflicts = new ArrayList<>();
            List<Blocked> blocked = new ArrayList<>();
            java.util.Set<Path> already = new java.util.HashSet<>();
            Map<Path, Set<PosixFilePermission>> perms = new java.util.HashMap<>();
            List<String> inCopies = new ArrayList<>();
            List<String> gone = new ArrayList<>();
            boolean asLeft = true;
            // Files that another spelling keeps from coming back, and that spelling.
            Map<Path, Path> otherwise = new java.util.HashMap<>();
            List<Restore.Spelled> spelled = new ArrayList<>();
            Map<Path, String> targets = new java.util.HashMap<>();
            firstOf.forEach((p, e) -> targets.put(p, e.before()));
            OthersText others = new OthersText(steps.tailMap(keepThrough, false), targets);
            for (Entry e : firstOf.values()) {
                Path p = e.path();
                // A file whose first text wasn't saved isn't written, but the undo drops the later copies of it.
                if (e.tooLarge() && !others.saved(p)) {
                    continue;
                }
                String target = e.before();
                String left = lastOf.get(p).left();
                String now = hashOf(p);
                asLeft &= now.equals(left);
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
                    conflict = others.onlyInCopy(p) && now.equals(left);
                } else {
                    conflict = !now.equals(left) || others.heldBy(p) || others.onlyInCopy(p) || others.bitsChanged(p);
                }
                Path other = e.existed() ? spelledOtherwise(p, firstOf.keySet()) : null;
                boolean changed = conflict;
                if (other != null) {
                    conflict = true;
                    otherwise.put(p, other);
                }
                if (!conflict && others.gone(p)) {
                    gone.add(e.display());
                }
                if (conflict) {
                    conflicts.add(e.display());
                    if (others.undoMayBring(p)) {
                        inCopies.add(e.display());
                    }
                    Blocked b = blocker(e, other);
                    if (b != null) {
                        blocked.add(b);
                    } else if (other != null) {
                        String spelling = e.hidden() ? null : String.valueOf(other.getFileName());
                        spelled.add(new Restore.Spelled(e.display(), spelling, false, changed));
                    }
                }
            }
            if (!conflicts.isEmpty() && !force) {
                // Another file that changed since makes the next /undo stop too.
                List<String> hint = inCopies.isEmpty() || !asLeft
                        ? List.of()
                        : List.of("Someone else's text in " + String.join(", ", inCopies)
                                + " was saved by a later turn: /undo, one turn at a time, may bring that text back.");
                return new Restore(
                        false, List.of(), conflicts, List.of(), gitOps, undone, hint, List.of(), blocked, spelled);
            }
            for (Entry e : firstOf.values()) {
                if (e.blob() != null && !already.contains(e.path())) {
                    // A copy that can't be read stops the undo here, before anything is written.
                    blob(e);
                }
            }
            blocked.clear();
            List<String> restored = new ArrayList<>();
            List<String> skipped = new ArrayList<>();
            List<String> notes = new ArrayList<>();
            List<String> again = new ArrayList<>();
            List<String> overwrote = new ArrayList<>();
            // On a disk that ignores case the new name of a file must be gone before the old one can come back.
            List<Entry> inOrder = new ArrayList<>(firstOf.values());
            inOrder.sort(java.util.Comparator.comparing(e -> e.existed() || !respelled.contains(e.path())));
            for (Entry e : inOrder) {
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
                    Path other = otherwise.get(e.path());
                    if (other != null) {
                        // Under its old name again, it is replaced like any other file that changed.
                        PlainFiles.respell(workspace, other, e.path(), oneEntry);
                    }
                    boolean there = PlainFiles.exists(e.path()) && there(e.path());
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
                    var renamed = spelled.stream()
                            .filter(f -> !f.changed() && f.file().equals(e.display()))
                            .findFirst();
                    if (renamed.isPresent()) {
                        String was = renamed.get().now();
                        notes.add(e.display() + " has its old name and text again, over what "
                                + (was == null ? "it" : was) + " held.");
                    } else if (conflicts.contains(e.display())) {
                        overwrote.add(e.display());
                    }
                } catch (PlainFiles.NotPlain | dev.jharness.security.Workspace.PathException x) {
                    // H2: left as it is, for whatever reason (forced or a swap after its check): the turns stay too.
                    again.add(e.display());
                    // I1: what is in the way now: the user's to move, or a race a rerun can get past.
                    Blocked b = blocker(e, spelledOtherwise(e.path(), firstOf.keySet()));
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
                        + (gone.size() == 1 ? "it" : "them") + " in the same turn; that change wasn't saved.");
            }
            if (again.isEmpty()) {
                undone.forEach(t -> {
                    turns.remove(t);
                    steps.remove(t);
                    git.remove(t);
                    gitFiles.remove(t);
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
            return new Restore(
                    again.isEmpty(), restored, conflicts, skipped, gitOps, undone, notes, again, blocked, List.of());
        } catch (IOException e) {
            throw new UncheckedIOException("cannot restore checkpoint", e);
        }
    }

    /**
     * What keeps this file from being restored until the user acts, as it is now: a link, a file or another
     * non-folder at a folder on its way; a folder, a link or another non-file at its name; or a setuid or setgid bit on a
     * file to be replaced. Null when nothing is in the way (a race, or an open that didn't finish), so a rerun may finish.
     * Read by path without following a link, only to word the message.
     *
     * @param other what has the file's place under another spelling, or null
     */
    private Blocked blocker(Entry e, Path other) {
        Path p = e.path();
        if (!p.startsWith(workspace) || p.equals(workspace)) {
            return null;
        }
        Path rel = workspace.relativize(p);
        Path at = workspace;
        for (int i = 0; i < rel.getNameCount(); i++) {
            at = at.resolve(rel.getName(i));
            boolean last = i == rel.getNameCount() - 1;
            if (last && other != null) {
                at = other;
            }
            String shown = last && (other == null || e.hidden())
                    ? e.display()
                    : workspace.relativize(at).toString();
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
                    byte[] now = there(e.path()) ? PlainFiles.read(workspace, e.path()) : null;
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
