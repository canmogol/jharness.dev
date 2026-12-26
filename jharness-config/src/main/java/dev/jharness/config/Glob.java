package dev.jharness.config;

import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;

/**
 * A glob as the default file system's {@code glob:} matcher reads it on Linux and macOS, but for two things. {@code **}
 * goes on at a line break, where the JDK's stops, so that {@code vault/**} holds {@code vault/a\nb}; and paths are matched
 * as strings, so no name needs to be encodable in the file name encoding ({@code LC_ALL=C}).
 *
 * <p>All ways a name may match are followed side by side, one character at a time, so a match takes at most the glob's
 * length times the name's. A regular expression tries them one after the other, which for a few stars or some twenty groups
 * in braces takes minutes or years, and a project's globs are matched before the user trusts the project.
 */
public final class Glob {

    private enum Kind {
        /** This character; as {@link Step#folded} has it. */
        CHARACTER,
        /** One character of a class in brackets. */
        CLASS,
        /** One character but '/'. */
        ONE,
        /** Any number of characters but '/'. */
        STAR,
        /** Any number of characters. */
        STARS,
        /** No character: on to each of {@link Step#to}, all of them later steps. */
        GO,
        END
    }

    private record Step(Kind kind, int character, int folded, Pattern in, List<Integer> to) {
        static Step of(Kind kind) {
            return new Step(kind, 0, 0, null, List.of());
        }

        static Step go() {
            return new Step(Kind.GO, 0, 0, null, new ArrayList<>());
        }

        boolean star() {
            return kind == Kind.STAR || kind == Kind.STARS;
        }

        boolean takes(int c, int asFolded) {
            return switch (kind) {
                case CHARACTER -> folded == asFolded;
                case CLASS -> in.matcher(Character.toString(c)).matches();
                case ONE, STAR -> c != '/';
                case STARS -> true;
                case GO, END -> false;
            };
        }
    }

    private final List<Step> steps = new ArrayList<>();
    private final boolean ignoreCase;
    /** The longest text that every match holds as written; most names don't, and need no closer look. */
    private String needed = "";

    private Glob(boolean ignoreCase) {
        this.ignoreCase = ignoreCase;
    }

    /** @param ignoreCase whether case is ignored, one character for one (Unicode case) */
    public static Glob of(String glob, boolean ignoreCase) {
        return of(glob, false, false, ignoreCase);
    }

    /**
     * @param everyLevel whether it also matches below any folder
     * @param contents whether it also matches everything in what it matches
     */
    public static Glob of(String glob, boolean everyLevel, boolean contents, boolean ignoreCase) {
        Glob g = new Glob(ignoreCase);
        if (everyLevel) {
            Step skip = g.add(Step.go());
            skip.to().add(g.steps.size());
            g.add(Step.of(Kind.STARS));
            g.character('/');
            skip.to().add(g.steps.size());
        }
        g.read(glob);
        if (contents) {
            Step skip = g.add(Step.go());
            skip.to().add(g.steps.size());
            g.character('/');
            g.add(Step.of(Kind.STARS));
            skip.to().add(g.steps.size());
        }
        g.add(Step.of(Kind.END));
        return g;
    }

    private Step add(Step s) {
        steps.add(s);
        return s;
    }

    private void character(int c) {
        add(new Step(Kind.CHARACTER, c, folded(c), null, List.of()));
    }

    private int folded(int c) {
        return ignoreCase ? Character.toLowerCase(Character.toUpperCase(c)) : c;
    }

    private void read(String glob) {
        // In a group: where its choices start, and the end of each choice, which goes on behind the group.
        Step choices = null;
        List<Step> ends = new ArrayList<>();
        StringBuilder text = new StringBuilder();
        int i = 0;
        while (i < glob.length()) {
            int c = glob.codePointAt(i);
            i += Character.charCount(c);
            int before = steps.size();
            switch (c) {
                case '\\' -> {
                    if (i == glob.length()) {
                        throw new PatternSyntaxException("No character to escape", glob, i - 1);
                    }
                    int next = glob.codePointAt(i);
                    i += Character.charCount(next);
                    character(next);
                }
                case '[' -> i = readClass(glob, i);
                case '{' -> {
                    if (choices != null) {
                        throw new PatternSyntaxException("Cannot nest groups", glob, i - 1);
                    }
                    choices = add(Step.go());
                    choices.to().add(steps.size());
                }
                case '}' -> {
                    if (choices == null) {
                        character(c);
                    } else {
                        for (Step end : ends) {
                            end.to().add(steps.size());
                        }
                        ends.clear();
                        choices = null;
                    }
                }
                case ',' -> {
                    if (choices == null) {
                        character(c);
                    } else {
                        ends.add(add(Step.go()));
                        choices.to().add(steps.size());
                    }
                }
                case '*' -> {
                    boolean two = next(glob, i) == '*';
                    i += two ? 1 : 0;
                    add(Step.of(two ? Kind.STARS : Kind.STAR));
                }
                case '?' -> add(Step.of(Kind.ONE));
                default -> character(c);
            }
            Step last = steps.size() == before + 1 ? steps.getLast() : null;
            if (choices == null && last != null && last.kind() == Kind.CHARACTER && !surrogate(last.character())) {
                text.appendCodePoint(last.character());
            } else {
                needs(text);
            }
        }
        needs(text);
        if (choices != null) {
            throw new PatternSyntaxException("Missing '}", glob, i - 1);
        }
    }

    /** Takes a run of characters that ended, all of them outside a group. */
    private void needs(StringBuilder text) {
        if (text.length() > needed.length()) {
            needed = text.toString();
        }
        text.setLength(0);
    }

    /**
     * Throws unless the glob is valid in every form that a deny list matches: as written and in Unicode NFC, which can turn the
     * range of a class around ({@code [\u2100-\u2126]}). What a deny list makes of a valid glob besides is valid too.
     */
    public static void check(String glob) {
        of(glob, false);
        String nfc = nfc(glob);
        if (!nfc.equals(glob)) {
            try {
                of(nfc, false);
            } catch (PatternSyntaxException e) {
                throw new PatternSyntaxException(
                        e.getDescription() + " in Unicode NFC, which is matched too", nfc, e.getIndex());
            }
        }
    }

    /** What is wrong with a glob, on one line. */
    public static String why(PatternSyntaxException e) {
        return e.getDescription() + (e.getIndex() < 0 ? "" : " (at character " + (e.getIndex() + 1) + ")");
    }

    /** Whether the glob can be read, in the form given. */
    public static boolean valid(String glob) {
        try {
            of(glob, false);
            return true;
        } catch (PatternSyntaxException e) {
            return false;
        }
    }

    /** A glob or name in Unicode NFC. */
    public static String nfc(String s) {
        return Normalizer.isNormalized(s, Normalizer.Form.NFC) ? s : Normalizer.normalize(s, Normalizer.Form.NFC);
    }

    private static boolean surrogate(int c) {
        return c > 0xffff || Character.isSurrogate((char) c);
    }

    /** Whether the name holds {@link #needed}, in any case when that is ignored. */
    private boolean holdsNeeded(String name) {
        if (!ignoreCase) {
            return name.contains(needed);
        }
        for (int i = 0; i <= name.length() - needed.length(); i++) {
            if (name.regionMatches(true, i, needed, 0, needed.length())) {
                return true;
            }
        }
        return false;
    }

    /** Reads a class from behind its bracket, as a regular expression for one character; where the glob goes on. */
    private int readClass(String glob, int from) {
        int i = from;
        StringBuilder regex = new StringBuilder("[[^/]&&[");
        if (next(glob, i) == '^') {
            regex.append("\\^");
            i++;
        } else {
            if (next(glob, i) == '!') {
                regex.append('^');
                i++;
            }
            if (next(glob, i) == '-') {
                regex.append('-');
                i++;
            }
        }
        boolean hasRangeStart = false;
        char last = 0;
        char c = '[';
        while (i < glob.length()) {
            c = glob.charAt(i++);
            if (c == ']') {
                break;
            }
            if (c == '/') {
                throw new PatternSyntaxException("Explicit 'name separator' in class", glob, i - 1);
            }
            if (c == '\\' || c == '[' || c == '&' && next(glob, i) == '&') {
                regex.append('\\');
            }
            regex.append(c);
            if (c == '-') {
                if (!hasRangeStart) {
                    throw new PatternSyntaxException("Invalid range", glob, i - 1);
                }
                c = next(glob, i++);
                if (c == 0 || c == ']') {
                    break;
                }
                if (c < last) {
                    throw new PatternSyntaxException("Invalid range", glob, i - 3);
                }
                regex.append(c);
                hasRangeStart = false;
            } else {
                hasRangeStart = true;
                last = c;
            }
        }
        if (c != ']') {
            throw new PatternSyntaxException("Missing ']", glob, Math.min(i, glob.length()) - 1);
        }
        int flags = ignoreCase ? Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE : 0;
        Pattern in;
        try {
            in = Pattern.compile(regex.append("]]").toString(), flags);
        } catch (PatternSyntaxException e) {
            // Its position is one in the expression made here, not in the glob: the class's bracket is named instead.
            throw new PatternSyntaxException(e.getDescription(), glob, from - 1);
        }
        add(new Step(Kind.CLASS, 0, 0, in, List.of()));
        return i;
    }

    private static char next(String glob, int i) {
        return i < glob.length() ? glob.charAt(i) : 0;
    }

    public boolean matches(String name) {
        if (!holdsNeeded(name)) {
            return false;
        }
        // The steps that some way to match has come to, a bit for each.
        long[] at = new long[(steps.size() + 63) / 64];
        long[] then = new long[at.length];
        set(at, 0);
        int i = 0;
        while (i < name.length()) {
            int c = name.codePointAt(i);
            i += Character.charCount(c);
            int folded = folded(c);
            boolean any = false;
            for (int n = pass(at, 0); n >= 0; n = pass(at, n + 1)) {
                Step s = steps.get(n);
                if (s.takes(c, folded)) {
                    set(then, s.star() ? n : n + 1);
                    any = true;
                }
            }
            if (!any) {
                return false;
            }
            long[] done = at;
            at = then;
            then = done;
            Arrays.fill(then, 0);
        }
        int n = pass(at, 0);
        while (n >= 0 && n < steps.size() - 1) {
            n = pass(at, n + 1);
        }
        return n >= 0;
    }

    /**
     * The first step from {@code from} on that is in {@code at}, or -1; those it leads to without a character come in too.
     * Each leads only to later ones, so one pass in their order finds them all.
     */
    private int pass(long[] at, int from) {
        int word = from / 64;
        if (word >= at.length) {
            return -1;
        }
        long rest = at[word] & (-1L << from);
        while (rest == 0) {
            if (++word == at.length) {
                return -1;
            }
            rest = at[word];
        }
        int n = word * 64 + Long.numberOfTrailingZeros(rest);
        Step s = steps.get(n);
        if (s.star()) {
            set(at, n + 1);
        }
        for (int i = 0; i < s.to().size(); i++) {
            set(at, s.to().get(i));
        }
        return n;
    }

    private static void set(long[] at, int step) {
        at[step / 64] |= 1L << step;
    }
}
