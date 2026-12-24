package dev.jharness.sandbox;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.SortedMap;

/**
 * Follows the text someone else put into files between the agent's changes (spec 231), through the turns an undo goes
 * back over: which file holds it now, whatever moves the agent made since, or whether only a copy does, which the undo
 * would drop. States of a file are its hash or a word such as {@link #ABSENT}; no text is read.
 */
final class OthersText {

    static final String ABSENT = "absent";
    static final String TOO_LARGE = "too large";

    /** One change by the agent, in the order they were made. */
    static final class Step {
        final Path path;
        /** The file's state right before. */
        final String found;
        /** Whether this is the turn's first change of the file, whose copy was saved. */
        final boolean first;
        /** Someone else changed the file since the agent's last change in the turn, but not its text: its permission bits. */
        final boolean bits;
        /** The state the agent left; null when the change failed and recorded nothing. */
        String left;
        /** Whether the file's text was moved away, to where {@link #arrived} says once the whole edit was done. */
        boolean moved;
        /** For a step that only ends a move, or several made at once: the steps that took the files away and the new names. */
        final Map<Step, Path> arrived;
        /** For a step that only says so: files whose text is under a second name too, the old name to the new. */
        final Map<Path, Path> copies;

        Step(Path path, String found, boolean first, boolean bits) {
            this(path, found, first, bits, Map.of(), Map.of());
        }

        private Step(
                Path path, String found, boolean first, boolean bits, Map<Step, Path> arrived, Map<Path, Path> copies) {
            this.path = path;
            this.found = found;
            this.first = first;
            this.bits = bits;
            this.arrived = arrived;
            this.copies = copies;
        }

        static Step arrival(Map<Step, Path> arrived) {
            return new Step(null, null, false, false, arrived, Map.of());
        }

        static Step copies(Map<Path, Path> copies) {
            return new Step(null, null, false, false, Map.of(), copies);
        }
    }

    /** One change by someone else. */
    private static final class Piece {
        /** The state they left; null when they deleted the file. */
        final String text;
        /** The file that holds the text, or may; null when none does. */
        Path at;
        /** The file that held it last. */
        Path last;
        /** Whether a copy saved at a turn's start may have it, or it was too large for one. */
        boolean saved;
        /** The newest turn whose copy is just this text; 0 when there is none. */
        int copy;

        Piece(String text, Path at) {
            this.text = text;
            this.at = at;
            this.last = at;
        }

        Piece copyAt(Path file) {
            Piece p = new Piece(text, file);
            p.saved = saved;
            p.copy = copy;
            return p;
        }
    }

    private final Map<Path, String> targets;
    private final Map<Path, String> expected = new HashMap<>();
    private final Map<Step, List<Piece>> onTheWay = new HashMap<>();
    private final Set<Path> bits = new HashSet<>();
    private final List<Piece> pieces = new ArrayList<>();
    /** The newest turn in which, and before which, someone else changed a file: undoing one turn at a time stops there. */
    private int changedIn;

    private int changedBefore;

    /**
     * @param undone the steps of the turns to undo
     * @param targets the state the undo gives each file
     */
    OthersText(SortedMap<Integer, List<Step>> undone, Map<Path, String> targets) {
        this.targets = targets;
        undone.forEach((turn, steps) -> steps.forEach(s -> follow(turn, s)));
    }

    private void follow(int turn, Step s) {
        s.arrived.forEach((from, to) -> onTheWay.getOrDefault(from, List.of()).forEach(p -> {
            p.at = to;
            p.last = to;
        }));
        s.copies.forEach((from, to) -> at(from).forEach(p -> pieces.add(p.copyAt(to))));
        if (s.path == null) {
            return;
        }
        String target = targets.get(s.path);
        String before = expected.get(s.path);
        if (s.bits) {
            bits.add(s.path);
            changedIn = turn;
        }
        if (before != null && !before.equals(s.found)) {
            if (s.first) {
                changedBefore = turn;
            } else {
                changedIn = turn;
            }
            changed(s, target);
        }
        for (Piece p : at(s.path)) {
            if (s.first && !s.found.equals(ABSENT)) {
                p.saved = true;
                if (s.found.equals(p.text) && !s.found.equals(TOO_LARGE)) {
                    p.copy = turn;
                }
            }
        }
        String left = s.left == null ? s.found : s.left;
        List<Piece> held = at(s.path);
        if (s.moved) {
            held.forEach(p -> p.at = null);
            onTheWay.put(s, held);
        } else if (!left.equals(s.found)) {
            for (Piece p : held) {
                // A text no copy has stays with a file that the undo brings back: the file is named for it.
                if (left.equals(target) || left.equals(ABSENT) && p.saved) {
                    p.at = null;
                }
            }
        }
        if (left.equals(target)) {
            bits.remove(s.path);
        }
        expected.put(s.path, left);
    }

    /** Someone else changed the file since the agent's last change of it. */
    private void changed(Step s, String target) {
        boolean deleted = s.found.equals(ABSENT);
        if (deleted || s.found.equals(target)) {
            // They took out what the file held, so only a copy may have it still.
            for (Piece p : at(s.path)) {
                p.at = null;
                if (!p.saved) {
                    pieces.remove(p);
                }
            }
        }
        if (s.found.equals(target)) {
            return;
        }
        if (!deleted) {
            pieces.add(new Piece(s.found, s.path));
        } else if (s.first) {
            Piece p = new Piece(null, s.path);
            p.at = null;
            p.saved = true;
            pieces.add(p);
        } else {
            bits.add(s.path);
        }
    }

    private List<Piece> at(Path file) {
        return pieces.stream().filter(p -> file.equals(p.at)).toList();
    }

    /** Whether the file holds their text, or may. */
    boolean heldBy(Path file) {
        return !at(file).isEmpty();
    }

    /** Whether the file was the last to hold a text of theirs that only a copy may have now, or they deleted it. */
    boolean onlyInCopy(Path file) {
        return pieces.stream().anyMatch(p -> p.at == null && p.saved && file.equals(p.last));
    }

    /** Whether a copy of the undone turns may have a text of theirs that the file held last. */
    boolean saved(Path file) {
        return pieces.stream().anyMatch(p -> p.saved && file.equals(p.last));
    }

    /** Whether the file was the last to hold a text of theirs that was never saved. */
    boolean gone(Path file) {
        return pieces.stream().anyMatch(p -> p.at == null && !p.saved && file.equals(p.last));
    }

    /** Whether someone else changed only the file's permission bits in a turn, or deleted it there and the agent made it again. */
    boolean bitsChanged(Path file) {
        return bits.contains(file);
    }

    /** Whether undoing one turn at a time gives back a text of theirs that the file held last, as far as is known. */
    boolean undoMayBring(Path file) {
        return pieces.stream()
                .anyMatch(p -> p.copy > 0 && file.equals(p.last) && changedIn < p.copy && changedBefore <= p.copy);
    }
}
