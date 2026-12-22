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
 * folder glob {@code x/**} also matches the folder {@code x} itself. A name is denied when the glob as written or in Unicode
 * NFC matches the name as given or in NFC, so it matches whatever its normalization (spec 216, reviews R4-F1 and R5-F2 of
 * PR #348). On macOS matching ignores case, as its file system does (review R5-F1); on Linux it keeps case.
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
    /** Spec 216 (review R5-F1): whether matching ignores case, as on macOS. */
    private final boolean ignoreCase;

    private final List<Pattern> byName = new ArrayList<>();
    private final List<Pattern> byPath = new ArrayList<>();

    public DenyList(List<String> extra) {
        this(extra, true);
    }

    /** Spec 177: these globs alone, without the built-in ones, read the same way; for what a tool may read back. */
    public static DenyList only(List<String> globs) {
        return new DenyList(globs, false);
    }

    /** Spec 216 (review R5-F1): whether matching ignores case on this system: on macOS, whose file system does. */
    static final boolean IGNORE_CASE =
            System.getProperty("os.name", "").toLowerCase(java.util.Locale.ROOT).contains("mac");

    /** For tests: the built-in globs and {@code extra}, ignoring case or not whatever the system. */
    static DenyList withCase(List<String> extra, boolean ignoreCase) {
        return new DenyList(extra, true, ignoreCase);
    }

    private DenyList(List<String> extra, boolean builtIn) {
        this(extra, builtIn, IGNORE_CASE);
    }

    private DenyList(List<String> extra, boolean builtIn, boolean ignoreCase) {
        this.ignoreCase = ignoreCase;
        List<String> all = new ArrayList<>(builtIn ? BUILT_IN : List.of());
        all.addAll(extra);
        this.globs = List.copyOf(all);
        for (String written : globs) {
            // Review R5-F2: the glob as written and in NFC, when that differs; a name matching either form is denied.
            for (String g : new java.util.LinkedHashSet<>(List.of(written, nfc(written)))) {
                compile(g, ignoreCase);
            }
            if (ignoreCase) {
                // Review R6-F1: also folded, as the names are, since APFS folds case fully (ß is ss). The fold keeps
                // the glob
                // syntax characters; a class range it puts out of order is left to the forms above.
                for (String g : new java.util.LinkedHashSet<>(List.of(fold(written), fold(nfc(written))))) {
                    try {
                        compile(g, true);
                    } catch (PatternSyntaxException e) {
                        // The written forms still apply.
                    }
                }
            }
        }
    }

    private void compile(String g, boolean ignoreCase) {
        Pattern m = glob(g, ignoreCase);
        List<Pattern> more = new ArrayList<>();
        if (g.contains("/") && g.endsWith("/**")) {
            more.add(glob(g.substring(0, g.length() - 3), ignoreCase));
            // A folder glob also applies below nested folders, e.g. sub/.git/config.
            more.add(glob("**/" + g, ignoreCase));
            more.add(glob("**/" + g.substring(0, g.length() - 3), ignoreCase));
        }
        if (g.contains("/")) {
            byPath.add(m);
            byPath.addAll(more);
        } else {
            byName.add(m);
        }
    }

    /**
     * Spec 216 (review R6-F1): case folded fully, one character to several where Unicode says so ({@code ß} and {@code ẞ} to
     * {@code SS}, {@code ﬁ} to {@code FI}), as APFS compares names; on top of {@link Pattern#UNICODE_CASE}, which folds one
     * character to one.
     */
    static String fold(String s) {
        return s.toLowerCase(java.util.Locale.ROOT).toUpperCase(java.util.Locale.ROOT);
    }

    public List<String> globs() {
        return globs;
    }

    /**
     * A glob as the default file system's {@code glob:} matcher reads it on Linux and macOS, as a regular expression with
     * {@link Pattern#DOTALL}. Spec 216 (reviews F1 of round 2, R3-F1 of PR #348): the JDK's own matcher stops {@code **} at
     * a line break, so {@code vault/**} missed {@code vault/a\nb}; and paths are matched as strings, so no name needs to be
     * encodable in the file name encoding ({@code LC_ALL=C}). Case is kept; see {@link #glob(String, boolean)}.
     */
    static Pattern glob(String glob) {
        return glob(glob, false);
    }

    /**
     * As {@link #glob(String)}, ignoring case (Unicode case) when {@code ignoreCase} is set: on macOS, whose file system
     * takes {@code .ENV} for {@code .env} (review R5-F1 of PR #348).
     */
    static Pattern glob(String glob, boolean ignoreCase) {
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
        return Pattern.compile(
                regex.append('$').toString(),
                Pattern.DOTALL | (ignoreCase ? Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE : 0));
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

    /**
     * Whether a pattern matches the name as given or in NFC; every match goes through here. Each glob is compiled as written
     * and in NFC (review R4-F1 of PR #348: {@code données/**} denies {@code données} in decomposed form, NFD, as macOS and git
     * can give it, and the other way round, the same on Linux and macOS; macOS's own matcher relies on
     * {@link Pattern#CANON_EQ} instead, which has gaps). Both forms count, as NFC lengthens some characters (U+0958 becomes
     * two), so a {@code ?} or a class written with one still matches the name as written (review R5-F2). When case is
     * ignored, the folded forms of both count too (review R6-F1).
     */
    private boolean any(List<Pattern> patterns, String name) {
        java.util.Set<String> forms = new java.util.LinkedHashSet<>(List.of(name, nfc(name)));
        if (ignoreCase) {
            // Review R6-F1: and folded fully, as the globs are.
            forms.add(fold(name));
            forms.add(fold(nfc(name)));
        }
        for (Pattern m : patterns) {
            for (String f : forms) {
                if (m.matcher(f).matches()) {
                    return true;
                }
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
     * folder, or a folder above it, is. The first folder that is one counts. A path with {@code .}, {@code ..} or an empty
     * part in it gets no exemption. Spec 217 (D-251): the file policy's calls, listings and searches use it too, and
     * {@code buildFolder} is asked only when the answer can change: for a path that is denied as written, or below a denied
     * folder.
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
        boolean plain = denied(relative);
        if (!plain && !folderAboveDenied(parts, parts.length - 1)) {
            return false;
        }
        int at = buildFolderAt(parts, parts.length - 1, buildFolder);
        if (at < 0) {
            return plain;
        }
        return folderAboveDenied(parts, at + 1);
    }

    /**
     * Spec 217 (D-251): whether a workspace path is a build folder or lies in one that the deny list leaves alone: as
     * {@link #deniedInWorkspace}, the first component named {@code node_modules} or {@code target}, the path itself
     * included, that {@code buildFolder} confirms, with no folder from the top down to it denied. Everything below such a
     * folder is exempt. A path with {@code .}, {@code ..} or an empty part is in none.
     */
    public boolean inBuildFolder(String relative, Predicate<String> buildFolder) {
        if (relative == null || relative.isEmpty() || relative.equals(".")) {
            return false;
        }
        String[] parts = relative.split("/", -1);
        for (String part : parts) {
            if (part.isEmpty() || part.equals(".") || part.equals("..")) {
                return false;
            }
        }
        int at = buildFolderAt(parts, parts.length, buildFolder);
        return at >= 0 && !folderAboveDenied(parts, at + 1);
    }

    /** The index of the first of {@code parts[0..end)} named as a build folder that {@code buildFolder} confirms, or -1. */
    private static int buildFolderAt(String[] parts, int end, Predicate<String> buildFolder) {
        StringBuilder prefix = new StringBuilder();
        for (int i = 0; i < end; i++) {
            if (i > 0) {
                prefix.append('/');
            }
            prefix.append(parts[i]);
            if (BUILD_FOLDERS.contains(parts[i]) && buildFolder.test(prefix.toString())) {
                return i;
            }
        }
        return -1;
    }

    /** Whether one of the folders {@code parts[0..end)}, each with the ones above it, is denied. */
    private boolean folderAboveDenied(String[] parts, int end) {
        StringBuilder up = new StringBuilder();
        for (int j = 0; j < end; j++) {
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

    /** Spec 217 (D-251): {@link #deniedInWorkspace(String, Predicate)} for the workspace at {@code root} (a real path). */
    public boolean deniedInWorkspace(Path root, String relative) {
        return deniedInWorkspace(relative, p -> buildFolder(root, p));
    }

    /** Spec 217 (D-251): {@link #inBuildFolder(String, Predicate)} for the workspace at {@code root} (a real path). */
    public boolean inBuildFolder(Path root, String relative) {
        return inBuildFolder(relative, p -> buildFolder(root, p));
    }

    /**
     * Spec 213 (D-249): whether the workspace-relative {@code prefix} is a build folder as the OS sandbox's walk sees one: a
     * real folder, through no link from the workspace's root ({@code root}, a real path), whose name in its parent folder
     * is exactly the last name of {@code prefix}. A folder spelled in another case, on a file system that ignores case, is
     * not one. Spec 217: moved here from {@code FilePolicy}, for the searches too.
     */
    public static boolean buildFolder(Path root, String prefix) {
        Path d;
        try {
            d = root.resolve(prefix).normalize();
        } catch (RuntimeException e) {
            return false;
        }
        if (!d.startsWith(root) || d.equals(root)) {
            return false;
        }
        // No link on the way from the workspace's root: the walk follows none.
        Path cur = root;
        for (Path part : root.relativize(d)) {
            cur = cur.resolve(part);
            if (java.nio.file.Files.isSymbolicLink(cur)
                    || !java.nio.file.Files.exists(cur, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                return false;
            }
        }
        if (!java.nio.file.Files.isDirectory(d, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
            return false;
        }
        // On a file system that ignores case, exists() also finds another spelling; the folder's own listing tells them
        // apart.
        Path fileName = d.getFileName();
        Path parent = d.getParent();
        if (fileName == null || parent == null) {
            return false;
        }
        String name = fileName.toString();
        try (var entries = java.nio.file.Files.newDirectoryStream(parent)) {
            for (Path e : entries) {
                if (name.equals(String.valueOf(e.getFileName()))) {
                    return true;
                }
            }
        } catch (java.io.IOException | RuntimeException e) {
            return false;
        }
        return false;
    }
}
