package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 231: random turns of the agent's writes, moves and deletions with the user's edits, deletions and put-backs in
 * between, then an undo that isn't forced. Every text of the user's is a marker of its own, so a lost one shows. The
 * seeds are fixed: a failure names its sequence and repeats.
 */
class UndoModelTest {

    private static final int SEQUENCES = Integer.getInteger("jharness.undo.sequences", 2500);
    private static final List<String> NAMES = List.of("a", "b", "c", "d");
    private static final Pattern MARKER = Pattern.compile("<user\\d+>");

    @TempDir
    Path tmp;

    /** One sequence in a workspace of its own. */
    private final class Run {

        final Random random;
        final Path ws;
        final Path root;
        final Checkpoints cp;
        final List<String> log = new ArrayList<>();
        /** The workspace before each turn. */
        final Map<Integer, Map<String, String>> starts = new TreeMap<>();

        int turn;
        int texts;
        boolean userActed;
        /** The user deleted a file or put a text back, which may drop a text of theirs that a copy still has. */
        boolean userDropped;

        Run(int seed) throws Exception {
            random = new Random(seed);
            ws = Files.createDirectories(tmp.resolve("ws" + seed));
            root = Checkpoints.rootFor(tmp.resolve("home"), ws, "s");
            cp = new Checkpoints(root, ws, new EventBus("s"), () -> Origin.main(1));
        }

        Path file(String name) {
            return ws.resolve(name);
        }

        Map<String, String> files() throws Exception {
            Map<String, String> m = new TreeMap<>();
            for (String n : NAMES) {
                if (Files.exists(file(n))) {
                    m.put(n, Files.readString(file(n)));
                }
            }
            return m;
        }

        /** The names of files that are there, or not. */
        String pick(boolean there) {
            List<String> l =
                    NAMES.stream().filter(n -> Files.exists(file(n)) == there).toList();
            return l.isEmpty() ? null : l.get(random.nextInt(l.size()));
        }

        void write(String name, String text) throws Exception {
            cp.beforeChange(turn, file(name), name);
            Files.writeString(file(name), text);
            cp.afterChange(turn, file(name));
        }

        void agent() throws Exception {
            String there = pick(true);
            String free = pick(false);
            int what = random.nextInt(10);
            if (there == null || what < 2) {
                String n = NAMES.get(random.nextInt(NAMES.size()));
                log.add("agent writes " + n);
                write(n, "agent" + ++texts);
            } else if (what < 4) {
                log.add("agent edits " + there);
                write(there, Files.readString(file(there)) + " agent" + ++texts);
            } else if (what < 5) {
                String first = starts.get(1 + random.nextInt(turn)).get(there);
                // Never a text of the user's: one they removed themselves isn't lost by the undo.
                if (first != null && markers(first).isEmpty()) {
                    log.add("agent writes an older text to " + there);
                    write(there, first);
                }
            } else if (what < 6) {
                log.add("agent fails to change " + there);
                cp.beforeChange(turn, file(there), there);
            } else if (what < 7) {
                log.add("agent deletes " + there);
                cp.beforeChange(turn, file(there), there);
                Files.delete(file(there));
                cp.afterChange(turn, file(there));
            } else if (free != null) {
                String text = Files.readString(file(there));
                int how = random.nextInt(5);
                if (how == 0) {
                    // api.moveFile when the old file can't be removed, and maybe the new one neither.
                    boolean back = random.nextBoolean();
                    log.add("agent fails to move " + there + " to " + free + (back ? "" : ", both stay"));
                    boolean first = cp.beforeChange(turn, file(free), free);
                    Files.writeString(file(free), text);
                    cp.afterChange(turn, file(free));
                    cp.beforeChange(turn, file(there), there);
                    if (!back) {
                        cp.copied(turn, Map.of(file(there), file(free)));
                    } else {
                        Files.delete(file(free));
                        if (first) {
                            cp.forget(turn, file(free));
                        } else {
                            cp.afterChange(turn, file(free));
                        }
                    }
                } else if (how < 3) {
                    // The order of api.moveFile.
                    log.add("agent moves " + there + " to " + free);
                    write(free, text);
                    cp.beforeChange(turn, file(there), there);
                    Files.delete(file(there));
                    cp.moved(turn, Map.of(file(there), file(free)));
                    cp.afterChange(turn, file(there));
                } else {
                    // The order of a code rename, which may edit the file too.
                    log.add("agent renames " + there + " to " + free);
                    cp.beforeChange(turn, file(there), there);
                    Files.delete(file(there));
                    cp.afterChange(turn, file(there));
                    write(free, random.nextBoolean() ? text : text + " agent" + ++texts);
                    cp.moved(turn, Map.of(file(there), file(free)));
                }
            }
        }

        void user() throws Exception {
            String there = pick(true);
            int what = random.nextInt(10);
            userActed = true;
            if (there == null || what < 2) {
                String n = NAMES.get(random.nextInt(NAMES.size()));
                log.add("user writes " + n);
                userDropped |= Files.exists(file(n));
                Files.writeString(file(n), "<user" + ++texts + ">");
            } else if (what < 7) {
                log.add("user adds to " + there);
                Files.writeString(file(there), Files.readString(file(there)) + " <user" + ++texts + ">");
            } else if (what < 8) {
                log.add("user sets bits of " + there);
                Files.setPosixFilePermissions(
                        file(there), PosixFilePermissions.fromString(random.nextBoolean() ? "rwx------" : "rw-r--r--"));
            } else {
                userDropped = true;
                String n = NAMES.get(random.nextInt(NAMES.size()));
                String first = starts.get(1 + random.nextInt(Math.max(1, starts.size())))
                        .get(n);
                if (what == 8 && first != null) {
                    log.add("user puts back " + n);
                    Files.writeString(file(n), first);
                } else {
                    log.add("user deletes " + there);
                    Files.delete(file(there));
                }
            }
        }

        /** The user's texts in the copies of the turns after {@code keep}. */
        Set<String> inCopies(int keep) throws Exception {
            Set<String> s = new TreeSet<>();
            for (int t : cp.turns()) {
                Path blobs = root.resolve(t + "/blobs");
                if (t > keep && Files.exists(blobs)) {
                    try (var l = Files.list(blobs)) {
                        for (Path b : l.toList()) {
                            s.addAll(markers(Files.readString(b)));
                        }
                    }
                }
            }
            return s;
        }
    }

    private static Set<String> markers(String text) {
        Set<String> s = new TreeSet<>();
        var m = MARKER.matcher(text);
        while (m.find()) {
            s.add(m.group());
        }
        return s;
    }

    @Test
    void anUndoThatRunsLosesNoTextOfTheUsers() throws Exception {
        int ran = 0;
        int refused = 0;
        for (int seed = 0; seed < SEQUENCES; seed++) {
            Run r = new Run(seed);
            for (String n : NAMES) {
                if (r.random.nextBoolean()) {
                    Files.writeString(r.file(n), "first " + n);
                }
            }
            // Some sequences have no user at all: nothing may hold their undo back.
            boolean withUser = r.random.nextInt(5) > 0;
            int turns = 1 + r.random.nextInt(4);
            for (r.turn = 1; r.turn <= turns; r.turn++) {
                r.starts.put(r.turn, r.files());
                r.log.add("turn " + r.turn);
                for (int i = 1 + r.random.nextInt(4); i > 0; i--) {
                    r.agent();
                    if (withUser && r.random.nextInt(4) == 0) {
                        r.user();
                    }
                }
            }
            // The user may act on a refusal, then try again.
            for (int tries = 0; tries < 3 && !r.cp.turns().isEmpty(); tries++) {
                int keep = r.random.nextInt(turns);
                Map<String, String> before = r.files();
                Set<String> copies = r.inCopies(keep);
                Checkpoints.Restore done = r.cp.restore(keep, false);
                Map<String, String> after = r.files();
                String told = "seed " + seed + ": " + r.log + ", back to " + keep + ": " + before + " -> " + after
                        + ": " + done.message();
                if (!done.done()) {
                    refused++;
                    assertTrue(r.userActed, "nobody else changed anything: " + told);
                    assertEquals(before, after, "a refused undo changes nothing: " + told);
                    r.log.add("refused");
                    r.user();
                    continue;
                }
                ran++;
                Set<String> kept = markers(after.values().toString());
                Set<String> lost = markers(before.values().toString());
                lost.removeAll(kept);
                assertEquals(Set.of(), lost, "in a file before: " + told);
                if (!r.userDropped) {
                    copies.removeAll(kept);
                    assertEquals(Set.of(), copies, "in a copy before: " + told);
                }
                if (!r.userActed) {
                    assertEquals(r.starts.get(keep + 1), after, told);
                }
                break;
            }
            // Thousands of workspaces together would fill a small temp folder.
            assertTrue(dev.jharness.lsp.NonBlockingFolder.deleteTree(r.ws));
            assertTrue(dev.jharness.lsp.NonBlockingFolder.deleteTree(tmp.resolve("home")));
        }
        assertTrue(ran > SEQUENCES / 4 && refused > SEQUENCES / 4, ran + " ran, " + refused + " refused");
    }
}
