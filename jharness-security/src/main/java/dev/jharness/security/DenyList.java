package dev.jharness.security;

import java.nio.file.FileSystems;
import java.nio.file.Path;
import java.nio.file.PathMatcher;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;

/**
 * Globs for files the agent may never read or write (D-041). A glob without '/' matches the file or
 * folder name at any depth; a glob with '/' matches the path relative to the workspace or mount. A
 * folder glob {@code x/**} also matches the folder {@code x} itself.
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
    private final List<PathMatcher> byName = new ArrayList<>();
    private final List<PathMatcher> byPath = new ArrayList<>();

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
            PathMatcher m = FileSystems.getDefault().getPathMatcher("glob:" + g);
            if (g.contains("/")) {
                byPath.add(m);
                if (g.endsWith("/**")) {
                    byPath.add(FileSystems.getDefault().getPathMatcher("glob:" + g.substring(0, g.length() - 3)));
                    // A folder glob also applies below nested folders, e.g. sub/.git/config.
                    byPath.add(FileSystems.getDefault().getPathMatcher("glob:**/" + g));
                    byPath.add(FileSystems.getDefault().getPathMatcher("glob:**/" + g.substring(0, g.length() - 3)));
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
     * Spec 216 (review F1 of PR #348, round 2): a name with a line break in it, as {@code *} and {@code ?} take it. A glob
     * becomes a regular expression whose {@code .} doesn't match a line terminator, so {@code vault/**} missed
     * {@code vault/a\nb}; each terminator is matched as one other character instead.
     */
    static String flat(String p) {
        return LINE_BREAKS.matcher(p).replaceAll("\uE000");
    }

    private static final java.util.regex.Pattern LINE_BREAKS =
            java.util.regex.Pattern.compile("[\\n\\r\\u0085\\u2028\\u2029]");

    private static Path flat(Path p) {
        String s = p.toString();
        String f = flat(s);
        return f.equals(s) ? p : Path.of(f);
    }

    /**
     * Spec 177: for a walk that stops at denied folders, whether this entry is denied, given that its parent folders
     * aren't: its whole path against the path globs, and only its own name against the name globs.
     */
    public boolean deniedEntry(Path given) {
        Path relative = flat(given);
        Path name = relative.getFileName();
        if (name == null) {
            return false;
        }
        for (PathMatcher m : byName) {
            if (m.matches(name)) {
                return true;
            }
        }
        for (PathMatcher m : byPath) {
            if (m.matches(relative)) {
                return true;
            }
        }
        return false;
    }

    /** @param relative path relative to the workspace or mount root, '/'-separated */
    public boolean denied(String relative) {
        if (relative == null || relative.isEmpty() || relative.equals(".")) {
            return false;
        }
        Path p = Path.of(flat(relative));
        for (PathMatcher m : byPath) {
            if (m.matches(p)) {
                return true;
            }
        }
        for (Path part : p) {
            for (PathMatcher m : byName) {
                if (m.matches(part)) {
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
