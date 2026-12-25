package dev.jharness.security;

import java.nio.file.Path;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;

/**
 * Globs for files the agent may never read or write (D-041). A glob without '/' matches the file or folder name at any
 * depth; a glob with '/' matches the path relative to the workspace or mount; a folder glob {@code x/**} also matches the
 * folder {@code x} itself, at any depth. What names a folder counts for everything in it, and {@code vault/},
 * {@code /vault}, {@code ./vault} and {@code **}{@code /vault} are read as in {@code .gitignore} (D-255), except in a list
 * made by {@link #only}. A name is denied when the glob as written or in Unicode NFC matches the name as given or in NFC,
 * so it matches whatever its normalization (spec 216). On macOS matching ignores case, as its file system does; on Linux
 * it keeps case.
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
    /** Spec 216: whether matching ignores case, as on macOS. */
    private final boolean ignoreCase;

    /** How the list reads its globs. */
    private enum Reading {
        /**
         * A list of what is denied: a glob with '/' that names a folder counts for everything in it, and {@code vault/},
         * {@code /vault}, {@code ./vault} and {@code **}{@code /vault} are read as in {@code .gitignore}.
         */
        DENIED,
        /** A list of what may be read back: each glob matches only what it says as written, since more would show more. */
        AS_WRITTEN
    }

    private final Reading reading;

    private final List<Pattern> byName = new ArrayList<>();
    /** The globs with '/' as written, but for those that {@link #named} says too. */
    private final List<Pattern> byPath = new ArrayList<>();
    /** What the globs' meanings name, matched against the whole path. */
    private final List<Pattern> named = new ArrayList<>();
    /** The same, matching also everything in it: one match for a path and all its folders, none by itself. */
    private final List<Pattern> namedWithContents = new ArrayList<>();

    public DenyList(List<String> extra) {
        this(extra, true, IGNORE_CASE, Reading.DENIED);
    }

    /**
     * These globs alone, without the built-in ones, each matching only what it says as written: for what a tool may read
     * back, where the wider reading of a deny list would show more than the globs name.
     */
    public static DenyList only(List<String> globs) {
        return new DenyList(globs, false, IGNORE_CASE, Reading.AS_WRITTEN);
    }

    /**
     * One list for each glob: as this list reads it, and as written. For asking whether some glob by itself denies an entry
     * and not a folder above it.
     */
    public List<DenyList> each() {
        List<DenyList> out = new ArrayList<>();
        for (String g : globs) {
            out.add(new DenyList(List.of(g), false, ignoreCase, reading));
            out.add(new DenyList(List.of(g), false, ignoreCase, Reading.AS_WRITTEN));
        }
        return out;
    }

    /**
     * Whether some glob names {@code path}, an entry of {@code folder}, and not only the folder as a whole. It counts by the
     * path in the folder, unless it is anchored at the workspace's top ({@code /release}); and, when {@code inWorkspace}, by
     * the path from the workspace's top. By that path a glob names the folder as a whole when what follows the folder, or one
     * above it, holds no character of a name ({@code .jharness/skills/*}). Each alternative in braces is asked by itself.
     *
     * @param folder a folder's path from the workspace's top
     */
    public boolean namesEntry(String folder, String path, boolean inWorkspace) {
        String full = folder + "/" + path;
        if (!denied(path) && !(inWorkspace && denied(full))) {
            return false;
        }
        for (String g : globs) {
            DenyList glob = alone(g);
            Meaning m = Meaning.of(g);
            if (!m.anchored() && glob.denied(path)) {
                return true;
            }
            if (inWorkspace && glob.denied(full)) {
                List<String> choices = alternatives(m.name());
                if (choices.isEmpty()) {
                    return true;
                }
                for (String name : choices) {
                    String top = withoutAnyNames(name);
                    boolean whole = top.isEmpty() || alone(m.with(top)).denied(folder);
                    if (!whole && alone(m.with(name)).denied(full)) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    /** A glob without its last parts that hold no character of a name: only stars, and dots between stars. */
    private static String withoutAnyNames(String glob) {
        String g = glob;
        while (!g.isEmpty()) {
            int slash = g.lastIndexOf('/');
            String last = g.substring(slash + 1);
            boolean any = last.isEmpty()
                    || last.startsWith("*")
                            && last.endsWith("*")
                            && last.chars().allMatch(c -> c == '*' || c == '.');
            if (!any) {
                break;
            }
            g = g.substring(0, Math.max(slash, 0));
        }
        return g;
    }

    private DenyList alone(String glob) {
        return new DenyList(List.of(glob), false, ignoreCase, reading);
    }

    /** The most choices in braces that are asked one by one. */
    private static final int MAX_CHOICES = 1000;

    /**
     * A valid glob without its braces: one for each choice. Empty when there are more than {@link #MAX_CHOICES}: each group
     * multiplies them, and a project's list is read before the user trusts the project.
     */
    private static List<String> alternatives(String glob) {
        List<String> out = new ArrayList<>(List.of(""));
        List<String> before = List.of();
        List<String> done = new ArrayList<>();
        int i = 0;
        while (i < glob.length()) {
            char c = glob.charAt(i);
            int end = i + 1;
            if (c == '\\') {
                end = i + 2;
            } else if (c == '[') {
                end = glob.indexOf(']', i) + 1;
            }
            boolean inGroup = !before.isEmpty();
            if (c == '{') {
                before = List.copyOf(out);
            } else if (inGroup && c == ',') {
                done.addAll(out);
                if (done.size() > MAX_CHOICES) {
                    return List.of();
                }
                out = new ArrayList<>(before);
            } else if (inGroup && c == '}') {
                done.addAll(out);
                out = done;
                done = new ArrayList<>();
                before = List.of();
            } else {
                String part = glob.substring(i, end);
                out.replaceAll(o -> o + part);
            }
            i = end;
        }
        return out;
    }

    /** Spec 216: whether matching ignores case on this system: on macOS, whose file system does. */
    static final boolean IGNORE_CASE =
            System.getProperty("os.name", "").toLowerCase(java.util.Locale.ROOT).contains("mac");

    /** For tests: the built-in globs and {@code extra}, ignoring case or not whatever the system. */
    static DenyList withCase(List<String> extra, boolean ignoreCase) {
        return new DenyList(extra, true, ignoreCase, Reading.DENIED);
    }

    private DenyList(List<String> extra, boolean builtIn, boolean ignoreCase, Reading reading) {
        this.ignoreCase = ignoreCase;
        this.reading = reading;
        List<String> all = new ArrayList<>(builtIn ? BUILT_IN : List.of());
        all.addAll(extra);
        this.globs = List.copyOf(all);
        for (String written : globs) {
            // The glob as written and in NFC, when that differs; a name matching either form is denied.
            for (String g : new java.util.LinkedHashSet<>(List.of(written, nfc(written)))) {
                compile(g, ignoreCase);
            }
            if (ignoreCase) {
                // Also folded, as the names are, since APFS folds case fully (ß is ss). The fold keeps the glob syntax
                // characters; a class range it puts out of order is left to the forms above.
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
        Meaning meaning = Meaning.of(g);
        boolean read = reading == Reading.DENIED && !meaning.name().isEmpty();
        if (!g.contains("/")) {
            byName.add(m);
        } else if (!read || !meaning.says(g)) {
            byPath.add(m);
            byPath.addAll(more);
        }
        if (read) {
            compile(meaning, ignoreCase);
        }
    }

    /** What a deny glob means, on top of what it matches as written; the contents of what it names go with it. */
    private void compile(Meaning m, boolean ignoreCase) {
        if (m.everyLevel() && !m.name().contains("/")) {
            byName.add(glob(m.name(), ignoreCase));
            if (!m.name().contains("**")) {
                return;
            }
            // A "**" inside a name crosses folders ("a**b" is a/x/b too), so one name at a time doesn't find it all.
        }
        String regex = (m.everyLevel() ? "(?:.*/)?" : "") + regex(m.name());
        named.add(pattern(regex, ignoreCase));
        namedWithContents.add(pattern(regex + "(?:/.*)?", ignoreCase));
    }

    /**
     * The one meaning of a deny glob, whatever marks it is written with: {@code name}, at every level or from the top of the
     * workspace or mount only, with everything in it. A leading {@code /} or {@code ./} says from the top, a leading
     * {@code **}{@code /} every level. Without a mark a glob with no '/' counts at every level, one with a '/' from the top,
     * and a folder glob {@code x/**} at every level. A trailing {@code /} or {@code /**} changes nothing else; a file of
     * that name is denied too, so the answer doesn't depend on what is on disk.
     *
     * @param name the glob without those marks; empty when it names nothing ({@code /}, {@code ./}, {@code .})
     * @param marked whether it was written with one that rg would read otherwise
     * @param anchored whether it was written with a mark that says from the top, and none that says every level
     */
    private record Meaning(String name, boolean everyLevel, boolean marked, boolean anchored) {

        static Meaning of(String written) {
            String g = plainSlashes(written);
            while (g.endsWith("/")) {
                g = g.substring(0, g.length() - 1);
            }
            boolean top = false;
            boolean every = false;
            while (true) {
                if (g.startsWith("**/")) {
                    g = g.substring(3);
                    every = true;
                } else if (g.startsWith("/") || g.startsWith("./")) {
                    g = g.substring(g.indexOf('/') + 1);
                    top = true;
                } else {
                    break;
                }
            }
            boolean marked = !g.equals(written);
            boolean folder = g.endsWith("/**");
            if (folder) {
                g = g.substring(0, g.length() - 3);
            }
            return new Meaning(
                    g.equals(".") ? "" : g, every || !top && (folder || !g.contains("/")), marked, top && !every);
        }

        /** This meaning for another name, as a glob. */
        String with(String other) {
            return (everyLevel ? "**/" : "/") + other;
        }

        /** Whether this holds all that {@code written} matches as written, as it is the plain name or the name at every level. */
        boolean says(String written) {
            return written.equals(name) || everyLevel && written.equals("**/" + name);
        }

        /** {@code \/} is a '/' like any other; every other escape stays. */
        private static String plainSlashes(String g) {
            StringBuilder b = new StringBuilder();
            for (int i = 0; i < g.length(); i++) {
                char c = g.charAt(i);
                if (c == '\\' && i + 1 < g.length()) {
                    char next = g.charAt(++i);
                    if (next != '/') {
                        b.append(c);
                    }
                    b.append(next);
                } else {
                    b.append(c);
                }
            }
            return b.toString();
        }

        /** The same in rg's syntax, which is {@code .gitignore}'s. */
        String forRipgrep() {
            return name.equals("**") ? name : with(name);
        }
    }

    /**
     * Spec 216: case folded fully, one character to several where Unicode says so ({@code ß} and {@code ẞ} to
     * {@code SS}, {@code ﬁ} to {@code FI}), as APFS compares names; on top of {@link Pattern#UNICODE_CASE}, which folds
     * one character to one. Without the characters HFS+ ignores in a name.
     */
    static String fold(String s) {
        return Spelling.fold(Spelling.withoutIgnored(s));
    }

    /** The globs as written. */
    public List<String> globs() {
        return globs;
    }

    /**
     * The globs for rg's {@code -g}, meaning what this list makes of them: rg would take {@code ./vault} literally and
     * {@code vault/} for a folder only. One that names nothing is left out. rg still takes an {@code x/**} without
     * other marks from the top only, where this list matches it at every level.
     */
    public List<String> ripgrepGlobs() {
        return ripgrepGlobs(false);
    }

    /** The globs for rg's {@code -g} in a mounted folder, where an {@code x/**} counts at every level. */
    public List<String> ripgrepGlobsInMount() {
        return ripgrepGlobs(true);
    }

    private List<String> ripgrepGlobs(boolean everyLevel) {
        List<String> out = new ArrayList<>();
        for (String written : globs) {
            Meaning m = Meaning.of(written);
            if (!m.name().isEmpty()) {
                boolean read = m.marked() || everyLevel && m.everyLevel() && written.contains("/");
                out.add(read ? m.forRipgrep() : written);
            }
        }
        return List.copyOf(out);
    }

    /**
     * A glob as the default file system's {@code glob:} matcher reads it on Linux and macOS, as a regular expression
     * with {@link Pattern#DOTALL}. Spec 216: the JDK's own matcher stops {@code **} at a line break, so
     * {@code vault/**} missed {@code vault/a\nb}; and paths are matched as strings, so no name needs to be encodable in
     * the file name encoding ({@code LC_ALL=C}). Case is kept; see {@link #glob(String, boolean)}.
     */
    static Pattern glob(String glob) {
        return glob(glob, false);
    }

    /**
     * As {@link #glob(String)}, ignoring case (Unicode case) when {@code ignoreCase} is set: on macOS, whose file
     * system takes {@code .ENV} for {@code .env}.
     */
    static Pattern glob(String glob, boolean ignoreCase) {
        return pattern(regex(glob), ignoreCase);
    }

    private static Pattern pattern(String regex, boolean ignoreCase) {
        return Pattern.compile(
                "^" + regex + "$", Pattern.DOTALL | (ignoreCase ? Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE : 0));
    }

    /** The regular expression of {@link #glob(String)}, without its ends. */
    private static String regex(String glob) {
        StringBuilder regex = new StringBuilder();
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
        return regex.toString();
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

    /** Spec 216: a glob or name in Unicode NFC. */
    static String nfc(String s) {
        return Normalizer.isNormalized(s, Normalizer.Form.NFC) ? s : Normalizer.normalize(s, Normalizer.Form.NFC);
    }

    /**
     * The forms of a name or path that every pattern is matched against: as given and in NFC. Each glob is compiled as
     * written and in NFC ({@code données/**} denies {@code données} in decomposed form, NFD, as macOS and git can give
     * it, and the other way round, the same on Linux and macOS; macOS's own matcher relies on {@link Pattern#CANON_EQ}
     * instead, which has gaps). Both forms count, as NFC lengthens some characters (U+0958 becomes two), so a {@code ?}
     * or a class written with one still matches the name as written. When case is ignored, the folded forms of both
     * count too. No form joins anything across a '/', so a path's forms hold those of each name in it.
     */
    private java.util.Collection<String> forms(String name) {
        String nfc = nfc(name);
        if (!ignoreCase) {
            return nfc.equals(name) ? List.of(name) : List.of(name, nfc);
        }
        // And folded fully, as the globs are.
        return new java.util.LinkedHashSet<>(java.util.Arrays.asList(name, nfc, fold(name), fold(nfc)));
    }

    private static boolean any(List<Pattern> patterns, java.util.Collection<String> forms) {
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
        var path = forms(relative.toString());
        return any(byName, forms(name.toString())) || any(byPath, path) || any(named, path);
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
        var forms = forms(p);
        // An absolute path has no folders from the workspace's top, so only its whole form counts.
        if (any(byPath, forms) || any(p.startsWith("/") ? named : namedWithContents, forms)) {
            return true;
        }
        for (String form : forms) {
            for (String part : form.split("/")) {
                if (!part.isEmpty() && any(byName, List.of(part))) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Spec 213 (D-249): as {@link #denied(String)} for a workspace path, except below a build folder. When a folder named
     * exactly {@code node_modules} or {@code target} lies above the entry, and {@code buildFolder} says that path (relative,
     * '/'-separated, up to and including the folder) is a real folder of that name, the entry is denied only when that
     * folder, or a folder above it, is. The first folder that is one counts. A path with {@code .}, {@code ..} or an empty
     * part in it gets no exemption. The file policy's calls, listings and searches use it too, and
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
        // A deny list denies whatever a denied folder holds, so there the folders need no second look.
        if (!plain && (reading == Reading.DENIED || !folderAboveDenied(parts, parts.length - 1))) {
            return false;
        }
        int at = buildFolderAt(parts, parts.length - 1, buildFolder);
        if (at < 0) {
            return plain;
        }
        return folderAboveDenied(parts, at + 1);
    }

    /**
     * Whether a workspace path is a build folder or lies in one that the deny list leaves alone: as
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

    /** {@link #inBuildFolder(String, Predicate)} for the workspace at {@code root} (a real path). */
    public boolean inBuildFolder(Path root, String relative) {
        return inBuildFolder(relative, p -> buildFolder(root, p));
    }

    /**
     * Spec 213 (D-249): whether the workspace-relative {@code prefix} is a build folder as the OS sandbox's walk sees one: a
     * real folder, through no link from the workspace's root ({@code root}, a real path), whose name in its parent folder
     * is exactly the last name of {@code prefix}. A folder spelled in another case, on a file system that ignores case, is
     * not one. The file policy and the searches both ask it.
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
