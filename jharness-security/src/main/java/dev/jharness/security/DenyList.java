package dev.jharness.security;

import java.nio.file.Path;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;

/**
 * Globs for files the agent may never read or write (D-041). A glob without '/' matches the file or
 * folder name at any depth; a glob with '/' matches the path relative to the workspace or mount. A
 * folder glob {@code x/**} also matches the folder {@code x} itself. Globs and names are both put in Unicode NFC before
 * they are matched, so a name matches whatever its normalization (spec 216, review R4-F1 of PR #348).
 */
public final class DenyList {

    /** Spec 206: {@code *.bodies.jsonl}, the model body log, for a workspace that holds {@code ~/.jharness} (the home folder). */
    public static final List<String> BUILT_IN = List.of(
            ".env", ".env.*", "*.pem", "*.key", "id_rsa*", "id_ecdsa*", "id_ed25519*", ".git/**", "*.bodies.jsonl");

    /**
     * Spec 213 (D-249): build and dependency folders, by exact name, whose contents the deny list leaves alone inside the
     * workspace: builds and package managers delete and recreate them.
     */
    public static final List<String> BUILD_FOLDERS = List.of("node_modules", "target");

    private final List<String> globs;
    private final List<Pattern> byName = new ArrayList<>();
    private final List<Pattern> byPath = new ArrayList<>();

    public DenyList(List<String> extra) {
        this(extra, true);
    }

    /** Spec 177: these globs alone, without the built-in ones, read the same way; for what a tool may read back. */
    public static DenyList only(List<String> globs) {
        return new DenyList(globs, false);
    }

    private DenyList(List<String> extra, boolean builtIn) {
        List<String> all = new ArrayList<>(builtIn ? BUILT_IN : List.of());
        all.addAll(extra);
        this.globs = List.copyOf(all);
        for (String g : globs) {
            Pattern m = glob(g);
            if (g.contains("/")) {
                byPath.add(m);
                if (g.endsWith("/**")) {
                    byPath.add(glob(g.substring(0, g.length() - 3)));
                    // A folder glob also applies below nested folders, e.g. sub/.git/config.
                    byPath.add(glob("**/" + g));
                    byPath.add(glob("**/" + g.substring(0, g.length() - 3)));
                }
            } else {
                byName.add(m);
            }
        }
    }

    public List<String> globs() {
        return globs;
    }

    /**
     * A glob as the default file system's {@code glob:} matcher reads it on Linux and macOS, as a regular expression with
     * {@link Pattern#DOTALL}. Spec 216 (reviews F1 of round 2, R3-F1 of PR #348): the JDK's own matcher stops {@code **} at
     * a line break, so {@code vault/**} missed {@code vault/a\nb}; and paths are matched as strings, so no name needs to be
     * encodable in the file name encoding ({@code LC_ALL=C}). Review R4-F1 of PR #348: the glob is put in NFC first and every
     * name is put in NFC before it is matched ({@link #any}), so {@code données/**} denies {@code données} in decomposed form
     * (NFD, as macOS and git can give it) and the other way round, the same on Linux and macOS. macOS's own matcher relies
     * on {@link Pattern#CANON_EQ} instead, which has gaps.
     */
    static Pattern glob(String glob) {
        glob = nfc(glob);
        StringBuilder regex = new StringBuilder("^");
        boolean inGroup = false;
        int i = 0;
        while (i < glob.length()) {
            char c = glob.charAt(i++);
            switch (c) {
                case '\\' -> {
                    if (i == glob.length()) {
                        throw new PatternSyntaxException("No character to escape", glob, i - 1);
                    }
                    char next = glob.charAt(i++);
                    if ("\\*?[{".indexOf(next) >= 0 || ".^$+{[]|()".indexOf(next) >= 0) {
                        regex.append('\\');
                    }
                    regex.append(next);
                }
                case '/' -> regex.append(c);
                case '[' -> {
                    regex.append("[[^/]&&[");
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
                        throw new PatternSyntaxException("Missing ']", glob, i - 1);
                    }
                    regex.append("]]");
                }
                case '{' -> {
                    if (inGroup) {
                        throw new PatternSyntaxException("Cannot nest groups", glob, i - 1);
                    }
                    regex.append("(?:(?:");
                    inGroup = true;
                }
                case '}' -> {
                    if (inGroup) {
                        regex.append("))");
                        inGroup = false;
                    } else {
                        regex.append('}');
                    }
                }
                case ',' -> regex.append(inGroup ? ")|(?:" : ",");
                case '*' -> {
                    if (next(glob, i) == '*') {
                        regex.append(".*");
                        i++;
                    } else {
                        regex.append("[^/]*");
                    }
                }
                case '?' -> regex.append("[^/]");
                default -> {
                    if (".^$+{[]|()".indexOf(c) >= 0) {
                        regex.append('\\');
                    }
                    regex.append(c);
                }
            }
        }
        if (inGroup) {
            throw new PatternSyntaxException("Missing '}", glob, i - 1);
        }
        return Pattern.compile(regex.append('$').toString(), Pattern.DOTALL);
    }

    private static char next(String glob, int i) {
        return i < glob.length() ? glob.charAt(i) : 0;
    }

    /** A '/'-separated path as {@link Path#of} writes it: no empty parts, no trailing '/'. */
    private static String normal(String p) {
        StringBuilder b = new StringBuilder();
        for (String part : p.split("/", -1)) {
            if (!part.isEmpty()) {
                if (!b.isEmpty() || p.startsWith("/")) {
                    b.append('/');
                }
                b.append(part);
            }
        }
        return b.isEmpty() && p.startsWith("/") ? "/" : b.toString();
    }

    /** Spec 216 (review R4-F1): a glob or name in Unicode NFC. */
    static String nfc(String s) {
        return Normalizer.isNormalized(s, Normalizer.Form.NFC) ? s : Normalizer.normalize(s, Normalizer.Form.NFC);
    }

    /** Whether a pattern matches the name, put in NFC as the globs are; every match goes through here. */
    private static boolean any(List<Pattern> patterns, String name) {
        String s = nfc(name);
        for (Pattern m : patterns) {
            if (m.matcher(s).matches()) {
                return true;
            }
        }
        return false;
    }

    /**
     * Spec 177: for a walk that stops at denied folders, whether this entry is denied, given that its parent folders
     * aren't: its whole path against the path globs, and only its own name against the name globs.
     */
    public boolean deniedEntry(Path relative) {
        Path name = relative.getFileName();
        if (name == null) {
            return false;
        }
        return any(byName, name.toString()) || any(byPath, relative.toString());
    }

    /** @param relative path relative to the workspace or mount root, '/'-separated */
    public boolean denied(String relative) {
        if (relative == null || relative.isEmpty() || relative.equals(".")) {
            return false;
        }
        if (relative.indexOf('\0') >= 0) {
            // Not a path any file system holds: denied rather than matched.
            return true;
        }
        String p = normal(relative);
        if (any(byPath, p)) {
            return true;
        }
        for (String part : p.split("/")) {
            if (!part.isEmpty() && any(byName, part)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Spec 213 (D-249): as {@link #denied(String)} for a workspace path, except below a build folder. When a folder named
     * exactly {@code node_modules} or {@code target} lies above the entry, and {@code buildFolder} says that path (relative,
     * '/'-separated, up to and including the folder) is a real folder of that name, the entry is denied only when that
     * folder, or a folder above it, is. The first folder that is one counts. A path with {@code .} or {@code ..} in it gets no
     * exemption.
     */
    public boolean deniedInWorkspace(String relative, Predicate<String> buildFolder) {
        if (relative == null || relative.isEmpty() || relative.equals(".")) {
            return false;
        }
        String[] parts = relative.split("/", -1);
        for (String part : parts) {
            if (part.isEmpty() || part.equals(".") || part.equals("..")) {
                return denied(relative);
            }
        }
        StringBuilder prefix = new StringBuilder();
        for (int i = 0; i < parts.length - 1; i++) {
            if (i > 0) {
                prefix.append('/');
            }
            prefix.append(parts[i]);
            if (BUILD_FOLDERS.contains(parts[i]) && buildFolder.test(prefix.toString())) {
                StringBuilder up = new StringBuilder();
                for (int j = 0; j <= i; j++) {
                    if (j > 0) {
                        up.append('/');
                    }
                    up.append(parts[j]);
                    if (denied(up.toString())) {
                        return true;
                    }
                }
                return false;
            }
        }
        return denied(relative);
    }
}
