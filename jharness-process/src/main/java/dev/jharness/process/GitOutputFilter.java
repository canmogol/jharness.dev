package dev.jharness.process;

import dev.jharness.events.RealPath;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Predicate;

/**
 * Spec 216 (D-250): {@code api.git} {@code status}, {@code diff} and {@code show} leave out what the file policy hides from
 * file calls: deny-listed files (not those in a build folder, D-251), JHarness's own folder (D-248) and the home's credential
 * files. git reads its own objects, not the files, so the paths come from git and each is checked with the file policy's
 * {@code hidden}. Every git run here reads standard output apart from git's own messages ({@link
 * ProcessRunner#runSeparate}); listings are parsed as bytes, token by token, and anything that can't be parsed or matched
 * whole refuses the call. Patch, file and commit text is never edited: the result is git's own standard output, or the
 * call is refused.
 *
 * <ul>
 *   <li>{@code status} runs once with {@code -z}; the entries are checked and the porcelain v1 lines written again from
 *       their bytes. A rename or copy with one hidden side keeps only the other, as an add or a delete.
 *   <li>{@code diff} and {@code show} first list the paths they touch ({@code --name-only -z --no-renames}, every parent of
 *       a merge with {@code --diff-merges=separate}), then the same selection with each hidden one left out by an
 *       {@code :(top,literal,exclude)} pathspec is listed again: if that still names a hidden path (a name git stores in
 *       other bytes; on macOS a decomposed one), nothing is printed. A diff of the working tree or the index is listed once
 *       more after its output.
 *   <li>Revs are resolved to full hashes once, so a branch or HEAD that moves meanwhile changes nothing between runs.
 *   <li>A {@code rev} names commits only, except {@code show REV:PATH}, whose path is checked first; a folder's listing
 *       there is written here from {@code ls-tree}, without the hidden entries. A blob or tree by its hash is refused: its
 *       path is unknown.
 * </ul>
 */
final class GitOutputFilter {

    /** The most hidden paths one call leaves out; more would make the argument list too long. */
    static final int MAX_EXCLUDED = 1000;

    static final int MAX_EXCLUDED_CHARS = 262_144;

    /** Runs git with these arguments after the executable; {@code literal} keeps {@code --literal-pathspecs}. */
    interface Git {
        ProcessRunner.Separate run(boolean literal, List<String> args);

        /** When the time these runs share ends, as {@link System#nanoTime}. */
        default long deadline() {
            return System.nanoTime() + java.time.Duration.ofDays(1).toNanos();
        }
    }

    private final Git git;
    private final Predicate<String> hidden;
    private final Path root;
    private final int outputChars;
    private Path top;
    private String prefix;
    private boolean outside;
    /** The address of the remote the call goes to, without a {@code .git} or {@code /} at its end; null without one. */
    private String address;
    /** The folder a clone makes, from which git and the server name its files; null for another call. */
    private Path cloned;
    /** Whether the words are those of a call that went to a remote: a server's can stand on any line of them. */
    private boolean servers;
    /** Names of branches and tags that the call's own request holds, the longest first. */
    private List<String> asked = List.of();

    /**
     * @param hidden the file policy's {@code hidden}: a workspace-relative path, or an absolute one outside the workspace
     * @param root the workspace's real root
     */
    GitOutputFilter(Git git, Predicate<String> hidden, Path root, int outputChars) {
        this.git = git;
        this.hidden = hidden;
        this.root = root;
        this.outputChars = outputChars;
    }

    /**
     * What a call that goes to a remote knows of the names in git's words.
     *
     * @param url the remote's, or null
     * @param folder the one a clone makes, or null
     * @param words whether the words to check are what git printed on its way to the remote and back
     */
    GitOutputFilter remote(String url, Path folder, boolean words) {
        address = url == null ? null : withoutEnd(url);
        cloned = folder;
        servers = words;
        return this;
    }

    /**
     * The branches and tags that the call's request names: no news to the agent, so such a name by itself is no file's in
     * git's words. A path that goes on after it is.
     */
    GitOutputFilter asked(List<String> refs) {
        asked = refs.stream()
                .sorted(java.util.Comparator.comparingInt(String::length).reversed())
                .toList();
        return this;
    }

    private static String withoutEnd(String url) {
        String u = url;
        while (u.endsWith("/")) {
            u = u.substring(0, u.length() - 1);
        }
        return u.endsWith(".git") ? u.substring(0, u.length() - 4) : u;
    }

    // ---------------------------------------------------------------------------------------------------------------
    // results

    /** A result whose output is this text: the last {@code outputChars} characters for the model, as a run gives. */
    private ProcessResult result(ProcessRunner.Separate r, String text, boolean cut) {
        boolean longer = text.length() > outputChars;
        String tail = longer ? text.substring(text.length() - outputChars) : text;
        return new ProcessResult(r.exitCode(), tail, longer || cut, text, cut, r.timedOut(), r.durationMs());
    }

    /**
     * The output of a run that printed what the model gets: git's standard output as it is. One that failed or timed out is
     * refused, with git's message.
     */
    private ProcessResult printed(String what, ProcessRunner.Separate r) {
        if (r.exitCode() != 0 || r.timedOut()) {
            throw failed(what, r);
        }
        return result(r, r.text(), r.stdoutCut());
    }

    /** A run that failed is refused, with git's message as {@link #message} gives it. */
    private OperationException failed(String what, ProcessRunner.Separate r) {
        // Without time left nothing of it could be checked.
        String err = r.timedOut() ? "" : message(r.stderr(), false).strip();
        return new OperationException(what
                + (r.timedOut() ? " ran out of time" : " failed (exit " + r.exitCode() + ")")
                + (err.isEmpty() ? "" : ": " + err));
    }

    // ---------------------------------------------------------------------------------------------------------------
    // the repository and paths

    /**
     * Finds the repository's top folder and the workspace's place in it: null when found, else git's answer, returned in
     * place of the command's (which is never run unchecked).
     */
    private ProcessResult repository() {
        ProcessRunner.Separate r = git.run(true, List.of("rev-parse", "--show-toplevel", "--show-prefix"));
        if (r.exitCode() != 0 || r.stdoutCut() || r.timedOut()) {
            outside = r.exitCode() == 128 && !r.timedOut();
            if (outside) {
                top = root;
                prefix = "";
            }
            String err = message(r.stderr(), false, outputChars, placed()).strip();
            String msg = (err.isEmpty()
                            ? r.timedOut() ? "git was still looking for the repository" : "git found no repository"
                            : err)
                    + "\n";
            return new ProcessResult(r.exitCode() == 0 ? 128 : r.exitCode(), msg, false, msg, false, r.timedOut(), 0);
        }
        String[] lines = r.text().split("\n", -1);
        try {
            if (lines.length < 2 || lines[0].isEmpty()) {
                throw new IllegalArgumentException();
            }
            top = Path.of(lines[0]).toAbsolutePath().normalize();
        } catch (RuntimeException e) {
            String msg = "git rev-parse gave no repository folder\n";
            return new ProcessResult(128, msg, false, msg, false, false, 0);
        }
        prefix = lines[1];
        return null;
    }

    /** Whether a path git names (relative to the repository's top, '/'-separated) is hidden by the file policy. */
    boolean hides(String fromTop) {
        String rel = fromTop;
        while (rel.endsWith("/")) {
            rel = rel.substring(0, rel.length() - 1);
        }
        if (rel.isEmpty()) {
            return false;
        }
        Path abs;
        try {
            abs = top.resolve(rel).normalize();
        } catch (RuntimeException e) {
            return true;
        }
        // Outside the workspace (the repository holds it): as an absolute path, and by its path in the repository, so a
        // deny-list path glob still counts.
        return hides(abs, root, hidden) || !abs.startsWith(root) && !root.startsWith(abs) && hidden.test(rel);
    }

    /**
     * Whether an absolute path in one of git's messages is hidden: as git names it, and where it really is, as the
     * workspace's folder may be named in another way. The workspace and the folders above it aren't.
     */
    static boolean hides(Path abs, Path root, Predicate<String> hidden) {
        if (root.startsWith(abs)) {
            return false;
        }
        if (hidden.test(abs.startsWith(root) ? root.relativize(abs).toString().replace('\\', '/') : abs.toString())) {
            return true;
        }
        Path real;
        try {
            real = RealPath.orAbsolute(abs);
        } catch (java.io.UncheckedIOException e) {
            return false;
        }
        return !real.equals(abs)
                && !root.startsWith(real)
                && hidden.test(
                        real.startsWith(root) ? root.relativize(real).toString().replace('\\', '/') : real.toString());
    }

    /** The NUL-terminated tokens of {@code -z} output; refuses text after the last NUL unless the output was cut. */
    static List<byte[]> tokens(ProcessRunner.Separate r, String what) {
        List<byte[]> out = new ArrayList<>();
        byte[] b = r.stdout();
        int start = 0;
        for (int i = 0; i < b.length; i++) {
            if (b[i] == 0) {
                out.add(Arrays.copyOfRange(b, start, i));
                start = i + 1;
            }
        }
        if (start < b.length && !r.stdoutCut()) {
            throw new OperationException(what + " printed a listing that can't be read, so nothing is shown");
        }
        return out;
    }

    /** A token as text if it is valid UTF-8, else null. */
    static String utf8(byte[] token) {
        try {
            return StandardCharsets.UTF_8
                    .newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(token))
                    .toString();
        } catch (CharacterCodingException e) {
            return null;
        }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // status

    /** {@code args}: the status arguments {@link GitOperations} built, starting with {@code status}. */
    ProcessResult status(List<String> args) {
        ProcessResult noRepo = repository();
        if (noRepo != null) {
            return noRepo;
        }
        List<String> z = new ArrayList<>(args);
        z.add(1, "-z");
        ProcessRunner.Separate r = git.run(true, z);
        if (r.exitCode() != 0 && !r.timedOut()) {
            throw failed("git status", r);
        }
        // A status cut short (its size or its time) loses only its last, partial entry.
        List<byte[]> tok = tokens(
                new ProcessRunner.Separate(0, r.stdout(), r.stdoutCut() || r.timedOut(), "", false, 0), "git status");
        int n = tok.size();
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < n; i++) {
            byte[] e = tok.get(i);
            if (i == 0 && startsWith(e, "## ")) {
                out.append(new String(e, StandardCharsets.UTF_8)).append('\n');
                continue;
            }
            if (e.length < 4 || e[2] != ' ' || " MTADRCU?!".indexOf(e[0]) < 0 || " MTADRCU?!".indexOf(e[1]) < 0) {
                throw new OperationException("git status printed an entry that can't be read, so nothing is shown");
            }
            char x = (char) e[0];
            char y = (char) e[1];
            byte[] path = Arrays.copyOfRange(e, 3, e.length);
            if (moved(x) || moved(y)) {
                if (i + 1 >= n) {
                    break;
                }
                byte[] from = tok.get(++i);
                boolean hideTo = hides(path);
                boolean hideFrom = hides(from);
                if (!hideTo && !hideFrom) {
                    out.append(x)
                            .append(y)
                            .append(' ')
                            .append(quote(from))
                            .append(" -> ")
                            .append(quote(path));
                    out.append('\n');
                } else if (!hideTo) {
                    out.append(moved(x) ? 'A' : x)
                            .append(moved(y) ? 'A' : y)
                            .append(' ')
                            .append(quote(path));
                    out.append('\n');
                } else if (!hideFrom) {
                    // Only the source is shown: deleted where it was renamed, unchanged where it was copied.
                    char fx = x == 'R' ? 'D' : ' ';
                    char fy = y == 'R' ? 'D' : ' ';
                    if (fx != ' ' || fy != ' ') {
                        out.append(fx)
                                .append(fy)
                                .append(' ')
                                .append(quote(from))
                                .append('\n');
                    }
                }
                continue;
            }
            if (!hides(path)) {
                out.append(x).append(y).append(' ').append(quote(path)).append('\n');
            }
        }
        return result(r, out.toString(), r.stdoutCut() || r.timedOut());
    }

    /** A path git printed as bytes, checked as the file calls see it (a byte that isn't UTF-8 as U+FFFD). */
    private boolean hides(byte[] path) {
        return hides(new String(path, StandardCharsets.UTF_8));
    }

    private static boolean startsWith(byte[] b, String ascii) {
        if (b.length < ascii.length()) {
            return false;
        }
        for (int i = 0; i < ascii.length(); i++) {
            if (b[i] != ascii.charAt(i)) {
                return false;
            }
        }
        return true;
    }

    private static boolean moved(char c) {
        return c == 'R' || c == 'C';
    }

    /** A path as git's porcelain v1 status writes it: in double quotes with C escapes when it has to be. */
    static String quote(String path) {
        return quote(path.getBytes(StandardCharsets.UTF_8));
    }

    /** From the bytes git printed, so a name that isn't UTF-8 is written as git writes it. */
    static String quote(byte[] path) {
        boolean plain = true;
        for (byte raw : path) {
            int c = raw & 0xff;
            if (c < 0x21 || c >= 0x7f || c == '"' || c == '\\') {
                plain = false;
                break;
            }
        }
        if (plain) {
            return new String(path, StandardCharsets.US_ASCII);
        }
        StringBuilder b = new StringBuilder("\"");
        for (byte raw : path) {
            int c = raw & 0xff;
            switch (c) {
                case 7 -> b.append("\\a");
                case 8 -> b.append("\\b");
                case 9 -> b.append("\\t");
                case 10 -> b.append("\\n");
                case 11 -> b.append("\\v");
                case 12 -> b.append("\\f");
                case 13 -> b.append("\\r");
                case '"' -> b.append("\\\"");
                case '\\' -> b.append("\\\\");
                default -> {
                    if (c < 0x20 || c >= 0x7f) {
                        b.append('\\').append((char) ('0' + (c >> 6))).append((char) ('0' + ((c >> 3) & 7)));
                        b.append((char) ('0' + (c & 7)));
                    } else {
                        b.append((char) c);
                    }
                }
            }
        }
        return b.append('"').toString();
    }

    // ---------------------------------------------------------------------------------------------------------------
    // commit, switch, pull

    /** Spec 227: lists the files the next commit changes. */
    static final List<String> STAGED =
            List.of("diff", "--cached", "--name-only", "-z", "--no-renames", "--no-ext-diff");

    /** Spec 227: lists the files the last commit changed; for a merge, what it brings to the branch. */
    static final List<String> COMMITTED = List.of(
            "diff-tree",
            "--root",
            "-r",
            "--diff-merges=first-parent",
            "-z",
            "--name-only",
            "--no-commit-id",
            "--no-renames",
            "--no-ext-diff",
            "HEAD");

    /** How many files a listing names, and how many of them are hidden; null when git can't list them all. */
    int[] count(List<String> listing) {
        if (repository() != null) {
            return null;
        }
        ProcessRunner.Separate r = git.run(true, listing);
        if (r.exitCode() != 0 || r.timedOut() || r.stdoutCut()) {
            return null;
        }
        Set<String> all = new LinkedHashSet<>();
        for (byte[] t : tokens(r, "git commit")) {
            all.add(new String(t, StandardCharsets.UTF_8));
        }
        NameChecks checks = new NameChecks(this::hides, git.deadline(), Integer.MAX_VALUE, p -> true);
        int hide = (int) all.stream().filter(checks).count();
        return checks.missed() ? null : new int[] {all.size(), hide};
    }

    // ---------------------------------------------------------------------------------------------------------------
    // git's words

    /** Whether it is known where names in git's words count from; without a repository that is the workspace. */
    private boolean placed() {
        return top != null;
    }

    private boolean place() {
        if (!placed()) {
            try {
                repository();
            } catch (OperationException e) {
                return false; // out of time
            }
        }
        return placed();
    }

    /**
     * The result of a call that isn't filtered path by path, with git's words as they may be shown: at most as long as it
     * was, and without the lines that name a hidden file. Lines in the forms git prints about changed files go without a
     * word ({@code  create mode 100644 src/.env}, {@code M\t.env}, a stat line {@code  .env | 2 +-},
     * {@code  rename src/{a => .env} (100%)}); another line is replaced. A line that can't be checked, within
     * {@link NameChecks}' bounds or because git can't say where the workspace is, isn't shown.
     */
    ProcessResult withoutHiddenNames(ProcessResult r) {
        return withoutHiddenNames(r, false);
    }

    /** As above for a log or a list of branches: only what git says itself among its lines is checked. */
    ProcessResult withoutHiddenMessages(ProcessResult r) {
        return LABELED_LINES.matcher(r.output()).find() ? withoutHiddenNames(r, true) : r;
    }

    private ProcessResult withoutHiddenNames(ProcessResult r, boolean labeledOnly) {
        String all = r.full();
        int at = all.length() - r.output().length();
        boolean whole = !r.truncated()
                || !r.fullTruncated() && at > 0 && all.endsWith(r.output()) && all.charAt(at - 1) == '\n';
        String out = checked(
                r.output(),
                !whole && !labeledOnly,
                r.fullTruncated() && !r.truncated(),
                r.output().isBlank() || place(),
                labeledOnly,
                Math.max(outputChars, r.output().length()));
        if (!r.truncated() && out.equals(r.output())) {
            return r;
        }
        // What isn't shown wasn't checked, so the result doesn't keep it.
        boolean cut = r.truncated() || r.fullTruncated();
        return new ProcessResult(r.exitCode(), out, cut, out, cut, r.timedOut(), r.durationMs(), r.unlisted());
    }

    /**
     * The end of git's words, as a refusal may repeat them: without the names git had listed, each of which ends in NUL, and
     * without a line that names a hidden file. No line is cut.
     *
     * @param cutStart whether the text starts inside a line
     */
    String message(String words, boolean cutStart) {
        return message(words, cutStart, GitWorkFiles.MESSAGE_CHARS);
    }

    /** As above, with at most {@code max} characters. */
    String message(String words, boolean cutStart, int max) {
        return message(words, cutStart, max, words.isBlank() || place());
    }

    private String message(String words, boolean cutStart, int max, boolean placed) {
        int from = Math.max(0, words.length() - max);
        boolean cut = from == 0 ? cutStart : words.charAt(from - 1) != '\n';
        int listed = words.lastIndexOf('\0') + 1;
        if (listed > from) {
            from = listed;
            cut = false;
        }
        return checked(
                words.substring(from), cut, words.length() >= ProcessRunner.FULL_OUTPUT_CHARS, placed, false, max);
    }

    /** @param max the most characters of the answer; the lines before that are counted, as those that can't be checked */
    private String checked(
            String text, boolean cutStart, boolean cutEnd, boolean placed, boolean labeledOnly, int max) {
        if (text.isBlank()) {
            return text;
        }
        NameChecks checks = checks(placed ? NameChecks.MAX_PARTS : 0);
        return checks.lines(
                text,
                cutStart,
                cutEnd,
                max,
                l -> labeledOnly && !LABELED_LINES.matcher(l).find() ? l : shown(l, checks));
    }

    private NameChecks checks(int maxParts) {
        return new NameChecks(this::hidesNamed, git.deadline(), maxParts, this::isThere);
    }

    /** Whether an address or a path that git printed names a hidden file; also when that can't be told. */
    boolean names(String text) {
        NameChecks checks = checks(NameChecks.MAX_PARTS);
        return !place() || !checks.fits(text) || mentions("'" + text + "'", false, checks);
    }

    /**
     * Whether a name in git's words is hidden. git names a path from the repository's top, from the workspace or as an
     * absolute one, and from its new folder in a clone.
     */
    private boolean hidesNamed(String path) {
        if (path.startsWith("/") || root.equals(top) && cloned == null) {
            return hides(path);
        }
        return hidesFrom(root, path)
                || !root.equals(top) && hidesFrom(top, path)
                || cloned != null && hidesFrom(cloned, path);
    }

    /**
     * Whether something is where a name begins, from one of the places it can count from. Only then does the disk have a say
     * in what the name means, and only then does the file policy look all of it up.
     */
    private boolean isThere(String path) {
        int from = path.startsWith("/") ? 1 : 0;
        int slash = path.indexOf('/', from);
        String first = path.substring(from, slash < 0 ? path.length() : slash);
        if (from == 1) {
            return isIn(Path.of("/"), first);
        }
        return first.equals("..")
                || isIn(root, first)
                || !root.equals(top) && isIn(top, first)
                || cloned != null && isIn(cloned, first);
    }

    private static boolean isIn(Path folder, String name) {
        try {
            return java.nio.file.Files.exists(folder.resolve(name), java.nio.file.LinkOption.NOFOLLOW_LINKS);
        } catch (java.nio.file.InvalidPathException e) {
            return false;
        }
    }

    private boolean hidesFrom(Path folder, String path) {
        try {
            return hides(folder.resolve(path).normalize(), root, hidden);
        } catch (java.nio.file.InvalidPathException e) {
            return true;
        }
    }

    /** Whether a path that JHarness names itself, such as that of a lock file, names a hidden file on its way. */
    static boolean names(Path path, Path root, Predicate<String> hidden) {
        return filesNamed(path.toString()).stream()
                .anyMatch(f -> hides(root.resolve(f).normalize(), root, hidden));
    }

    private static final java.util.regex.Pattern MODE_LINE = java.util.regex.Pattern.compile(
            "^ (?:create|delete) mode [0-7]{6} (.+)$|^ mode change [0-7]{6} => [0-7]{6} (.+)$");
    private static final java.util.regex.Pattern MOVE_LINE =
            java.util.regex.Pattern.compile("^ (?:rename|copy) (.+) \\([0-9]{1,3}%\\)$");
    private static final java.util.regex.Pattern STAT_LINE =
            java.util.regex.Pattern.compile("^ (.+?) +\\| +(?:[0-9]+ ?[+-]*|Bin .*)$");
    private static final java.util.regex.Pattern STATUS_LINE = java.util.regex.Pattern.compile("^[MADRCTU]\t(.+)$");

    /** The forms whose file names can be told exactly. */
    private static final List<java.util.regex.Pattern> FILE_LINES =
            List.of(MODE_LINE, MOVE_LINE, STAT_LINE, STATUS_LINE);

    /**
     * Lines that hold a commit's subject or a branch and no file name; they stay whatever they mention. Every other line
     * that mentions a hidden file goes: git words its messages in too many ways to list those that could.
     */
    private static final java.util.regex.Pattern NOT_ABOUT_FILES = java.util.regex.Pattern.compile(
            "^(?:\\[.+ [0-9a-f]{4,64}\\] |HEAD is now at |Previous HEAD position was |On branch |Switched to |Already on "
                    + "|Your branch |Reset branch |branch '|Fast-forwarded |  [0-9a-f]{4,64} ).*$");

    /** How fetch and push begin what they say of one ref: {@code  * [new branch]}, {@code  + 1a2b3c4...5d6e7f8}. */
    private static final java.util.regex.Pattern REF_LINE = java.util.regex.Pattern.compile(
            "^ (?:[*+!t=-] \\[[^\\]]{1,40}\\]|[ +] [0-9a-f]{4,64}\\.{2,3}[0-9a-f]{4,64}|\\* (?:branch|tag)) ");

    /** What a push that sets the upstream says. */
    private static final java.util.regex.Pattern TRACKS =
            java.util.regex.Pattern.compile("^branch '([^ ]+)' set up to track '([^ ]+)'\\.$");

    /** A file git lists under "would be overwritten by checkout:", or in the status a commit of nothing prints. */
    private static final java.util.regex.Pattern LISTED_LINE = java.util.regex.Pattern.compile("^\t(.+)$");

    /** How a line begins that says something, rather than lists something. */
    private static final java.util.regex.Pattern LABEL =
            java.util.regex.Pattern.compile("^(?:fatal|error|warning|hint|remote):");

    private static final java.util.regex.Pattern LABELED_LINES =
            java.util.regex.Pattern.compile("^(?:fatal|error|warning|hint): ", java.util.regex.Pattern.MULTILINE);

    /** The lines in which a server's words stand, whatever they look like. */
    private static final java.util.regex.Pattern SERVERS =
            java.util.regex.Pattern.compile("^(?:remote:|fatal: remote error:|error: remote unpack failed:)");

    /**
     * A line as it may be shown: itself, what stands for it, or null for one to leave out. A server draws its progress with
     * carriage returns; each part is a line of its own then, and only the first can be one of git's forms. Of a call that
     * went to a remote only the forms about refs count, as a server's error can have lines without {@code remote:}.
     */
    private String shown(String line, NameChecks checks) {
        if (line.indexOf('\r') < 0) {
            return shown(line, true, checks);
        }
        StringBuilder b = new StringBuilder();
        String before = "";
        for (int at = 0; at < line.length(); ) {
            int end = line.indexOf('\r', at);
            boolean ends = end >= 0;
            String s = shown(line.substring(at, ends ? end : line.length()), at == 0, checks);
            String part = (s == null ? GitWorkFiles.HIDDEN_LINE : s) + (ends ? "\r" : "");
            // What stands for a part is longer than most: once is enough for those that follow each other.
            if (!part.endsWith(GitWorkFiles.HIDDEN_LINE + "\r") || !part.equals(before)) {
                b.append(part);
            }
            before = part;
            at = ends ? end + 1 : line.length();
        }
        return b.toString();
    }

    /** @param forms whether the line can be one of git's forms, which are read by what they hold */
    private String shown(String line, boolean forms, NameChecks checks) {
        if (forms && !servers && NOT_ABOUT_FILES.matcher(line).matches()) {
            return line;
        }
        if (!checks.fits(line)) {
            return null;
        }
        if (forms) {
            int reason = reasonAfterRefs(line);
            if (reason >= 0) {
                return !mentionsIn(line.substring(reason), true, true, checks)
                        ? line
                        : line.substring(0, reason) + "(a reason about a file " + GitWorkFiles.HIDDEN + ")";
            }
            java.util.regex.Matcher tracks = TRACKS.matcher(line);
            if (servers && tracks.matches() && isRef(tracks.group(1)) && isRef(tracks.group(2))) {
                return line;
            }
            for (java.util.regex.Pattern p : servers ? List.<java.util.regex.Pattern>of() : FILE_LINES) {
                java.util.regex.Matcher m = p.matcher(line);
                if (m.matches()) {
                    return hidesListed(m.group(1) != null ? m.group(1) : m.group(2), checks) ? null : line;
                }
            }
        }
        boolean listed = forms && LISTED_LINE.matcher(line).matches();
        if (!mentionsIn(line, forms && !SERVERS.matcher(line).find(), !listed, checks)) {
            return line;
        }
        if (listed) {
            // git refused because of this file; without a word on it the refusal would name no reason.
            return "\t(a file " + GitWorkFiles.HIDDEN + ")";
        }
        java.util.regex.Matcher label = LABEL.matcher(line);
        return (label.find() ? label.group() + " " : "") + GitWorkFiles.HIDDEN_LINE;
    }

    /**
     * Where the reason in brackets starts in what fetch and push say of one ref, or the line's end without one; -1 for
     * another line. The line names branches and tags, but the reason can be the server's.
     */
    private static int reasonAfterRefs(String line) {
        java.util.regex.Matcher m = REF_LINE.matcher(line);
        if (!m.lookingAt()) {
            return -1;
        }
        int from = m.end();
        while (from < line.length() && line.charAt(from) == ' ') {
            from++;
        }
        int bracket = line.endsWith(")") ? line.indexOf(" (", from) : -1;
        int reason = bracket < 0 ? line.length() : bracket + 1;
        String refs = line.substring(from, reason).strip();
        int arrow = refs.indexOf(" -> ");
        boolean known = arrow < 0
                ? isRef(refs)
                : isRef(refs.substring(0, arrow).strip())
                        && isRef(refs.substring(arrow + 4).strip());
        return known ? reason : -1;
    }

    /** Whether git takes this for the name of a branch or tag: no part of it starts with a full stop. */
    private static boolean isRef(String name) {
        return !name.isEmpty()
                && name.indexOf(' ') < 0
                && !name.startsWith(".")
                && !name.contains("/.")
                && !name.contains("..");
    }

    /** Whether the text consists of what stands for lines that aren't shown. */
    static boolean saysNothing(String shown) {
        return shown.lines().allMatch(l -> l.endsWith(GitWorkFiles.HIDDEN_LINE) || l.contains(NameChecks.NOT_SHOWN));
    }

    /** Whether the name in one of git's lists is hidden, on either side of a rename. */
    private static boolean hidesListed(String listed, NameChecks checks) {
        for (String side : sides(listed)) {
            // A name git shortened can't be checked whole; it may be a hidden one, so it goes.
            if (side.startsWith(".../") || !side.isEmpty() && checks.test(side)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Whether a line names a hidden file, but for what is no file's name: the address of the call's remote, refs in a line of
     * git's own, and the branches and tags of the request.
     */
    private boolean mentionsIn(String line, boolean gits, boolean askedToo, NameChecks checks) {
        java.util.regex.Matcher color = COLOR.matcher(line);
        if (!color.find()) {
            return mentionsPlain(line, gits, askedToo, checks);
        }
        // A color can stand next to a name or in it.
        return mentionsPlain(color.replaceAll(" "), gits, askedToo, checks)
                || mentionsPlain(color.replaceAll(""), gits, askedToo, checks);
    }

    private boolean mentionsPlain(String line, boolean gits, boolean askedToo, NameChecks checks) {
        String rest = line;
        List<String> links = new ArrayList<>();
        rest = withoutAddress(rest, askedToo, links);
        if (gits) {
            rest = withoutRefs(rest);
        }
        if (askedToo) {
            rest = withoutAsked(rest);
        }
        // A link to a file has parts of its host's before the name, such as "blob/main/".
        for (String link : links) {
            if (mentions(link, true, checks)) {
                return true;
            }
        }
        return mentions(rest, false, checks);
    }

    /**
     * The line without the address of the call's remote. A path that goes on after it stays.
     *
     * @param askedToo whether a link may end in a branch of the request
     * @param links gets each such path
     */
    private String withoutAddress(String line, boolean askedToo, List<String> links) {
        int at = address == null || address.isEmpty() ? -1 : line.indexOf(address);
        if (at < 0) {
            return line;
        }
        StringBuilder b = new StringBuilder();
        int from = 0;
        while (at >= 0) {
            int end = at + address.length();
            if (line.startsWith(".git", end) && addressEnds(line, end + 4)) {
                end += 4;
            }
            if (addressEnds(line, end)) {
                b.append(line, from, at).append(' ');
                from = end;
                if (end < line.length() && line.charAt(end) == '/') {
                    from++;
                    int stop = from;
                    while (stop < line.length()
                            && !isBlank(line.charAt(stop))
                            && "'\"".indexOf(line.charAt(stop)) < 0) {
                        stop++;
                    }
                    String link = line.substring(from, stop);
                    link = askedToo ? withoutAskedAtEnd(link) : link;
                    links.add(link);
                    b.append(link);
                    from = stop;
                }
            }
            at = line.indexOf(address, end);
        }
        return b.append(line, from, line.length()).toString();
    }

    private static boolean addressEnds(String line, int at) {
        return at == line.length() || line.charAt(at) == '/' || endsName(line, at);
    }

    /** The text without the branches and tags of the request, where one stands by itself. */
    private String withoutAsked(String text) {
        String out = text;
        for (String name : asked) {
            StringBuilder b = new StringBuilder();
            int from = 0;
            for (int at = out.indexOf(name); at >= 0; at = out.indexOf(name, at + 1)) {
                if (at >= from && standsAlone(out, at) && endsWhole(out, at + name.length())) {
                    b.append(out, from, at).append(' ');
                    from = at + name.length();
                }
            }
            out = b.append(out, from, out.length()).toString();
        }
        return out;
    }

    /** A link without the branch of the request that its path ends in, as in {@code pull/new/fix/x}. */
    private String withoutAskedAtEnd(String link) {
        for (String name : asked) {
            int at = link.lastIndexOf(name);
            if (at >= 0 && (at == 0 || link.charAt(at - 1) == '/') && endsWhole(link, at + name.length())) {
                return link.substring(0, at) + " " + link.substring(at + name.length());
            }
        }
        return link;
    }

    /** Whether nothing of a name stands right before this place. */
    private static boolean standsAlone(String text, int at) {
        Kind before = at == 0 ? Kind.BLANK : kind(text, at - 1);
        return before == Kind.OTHER || before == Kind.BLANK;
    }

    private static boolean endsWhole(String text, int at) {
        return endsName(text, at) && (at == text.length() || text.charAt(at) != '/');
    }

    private static final java.util.regex.Pattern REF =
            java.util.regex.Pattern.compile("refs/(?:heads|remotes|tags)/[^\\s~^:?*\\[\\\\'\"(),;]+");

    /** A line of git's own without the refs it names in full. A name git takes for no ref stays. */
    private static String withoutRefs(String line) {
        java.util.regex.Matcher m = REF.matcher(line);
        StringBuilder b = new StringBuilder();
        int from = 0;
        while (m.find()) {
            String ref = m.group();
            if (standsAlone(line, m.start()) && isRef(ref)) {
                b.append(line, from, m.start()).append(' ');
                from = m.end();
            }
        }
        return b.append(line, from, line.length()).toString();
    }

    /** What a character says of where a name starts and ends in a text. */
    private enum Kind {
        /** It belongs to a name. */
        NAME,
        /** It can belong to one between two others, or stand next to it: a dash, a full stop, a slash. */
        EITHER,
        /** It may be in a name, but a text puts it around names: a quote, a bracket, a comma, an arrow. */
        OTHER,
        BLANK
    }

    private static Kind kind(String text, int at) {
        char c = text.charAt(at);
        if (c < 128) {
            return Character.isLetterOrDigit(c) || c == '_'
                    ? Kind.NAME
                    : "-+.@~/".indexOf(c) >= 0 ? Kind.EITHER : c == ' ' || c == '\t' ? Kind.BLANK : Kind.OTHER;
        }
        int whole = Character.isLowSurrogate(c) && at > 0 ? text.codePointBefore(at + 1) : text.codePointAt(at);
        return switch (Character.getType(whole)) {
            case Character.UPPERCASE_LETTER,
                    Character.LOWERCASE_LETTER,
                    Character.TITLECASE_LETTER,
                    Character.MODIFIER_LETTER,
                    Character.OTHER_LETTER,
                    Character.DECIMAL_DIGIT_NUMBER,
                    Character.LETTER_NUMBER,
                    Character.OTHER_NUMBER,
                    Character.NON_SPACING_MARK,
                    Character.ENCLOSING_MARK,
                    Character.COMBINING_SPACING_MARK -> Kind.NAME;
            case Character.SPACE_SEPARATOR, Character.LINE_SEPARATOR, Character.PARAGRAPH_SEPARATOR -> Kind.BLANK;
            default -> Kind.OTHER;
        };
    }

    private static boolean isBlank(char c) {
        return c == ' ' || c == '\t' || Character.isSpaceChar(c);
    }

    /** Whether a name can end before this place; a full stop or a dash ends one only when nothing of a name follows. */
    private static boolean endsName(String text, int at) {
        int i = at;
        while (i < text.length() && kind(text, i) == Kind.EITHER) {
            i++;
        }
        return i == text.length() || kind(text, i) != Kind.NAME;
    }

    /** What a server's text is colored with. */
    private static final java.util.regex.Pattern COLOR = java.util.regex.Pattern.compile("\u001b\\[[0-9;?]*[@-~]");

    /** The most ends tried for one start of a name: a name holds a few characters at most that could end it. */
    private static final int ENDS = 24;

    /**
     * Whether one of git's messages names a hidden file. git words them in many ways ({@code modified:   .env},
     * {@code open(".env")}, {@code file '.env' would be}), and a server in any. So every stretch of the line that could be a
     * name is tried, spaces inside it included, and what stands between two quotes: a name starts and ends next to any
     * character that a text puts around names, and goes on over it as well. git's own folder doesn't count: "not a git
     * repository" and a lock file's message name it. The folder it is in does, and so do the names of the repositories and
     * working trees git keeps in it.
     *
     * @param inLink whether a name may also start after a slash, as in the rest of a link
     */
    static boolean mentions(String line, boolean inLink, NameChecks checks) {
        if (quoted(line, '"', checks) || quoted(line, '\'', checks)) {
            return true;
        }
        int length = line.length();
        boolean[] starts = new boolean[length + 1];
        boolean[] ends = new boolean[length + 1];
        Kind[] kinds = new Kind[length];
        for (int i = 0; i < length; i++) {
            kinds[i] = kind(line, i);
        }
        starts[0] = true;
        for (int i = 1; i < length; i++) {
            char c = line.charAt(i - 1);
            starts[i] = switch (kinds[i - 1]) {
                case NAME -> false;
                case EITHER -> c != '.' && starts[i - 1] || inLink && c == '/';
                case OTHER, BLANK -> !Character.isLowSurrogate(line.charAt(i));
            };
        }
        int[] at = new int[length + 1];
        int n = 0;
        ends[length] = true;
        for (int i = length - 1; i > 0; i--) {
            ends[i] = switch (kinds[i]) {
                case NAME -> false;
                case EITHER -> ends[i + 1];
                case OTHER, BLANK -> !Character.isLowSurrogate(line.charAt(i));
            };
        }
        for (int i = 1; i <= length; i++) {
            if (ends[i] && kinds[i - 1] != Kind.BLANK) {
                at[n++] = i;
            }
        }
        int next = 0;
        for (int start = 0; start < length; start++) {
            if (!starts[start] || kinds[start] == Kind.BLANK) {
                continue;
            }
            while (next < n && at[next] <= start) {
                next++;
            }
            for (int e = next; e < Math.min(n, next + ENDS); e++) {
                String stretch = line.substring(start, at[e]);
                if (NameChecks.tooDeep(stretch)) {
                    // Nothing in it could end a name: one of very many parts. Else it is several, such as a class path.
                    if (e == next) {
                        return true;
                    }
                    break;
                }
                if (hides(stretch, checks)) {
                    return true;
                }
            }
        }
        return false;
    }

    /** Whether the text between two quotes that follow each other, or the first and the last, is a hidden name. */
    private static boolean quoted(String line, char quote, NameChecks checks) {
        int first = -1;
        int last = -1;
        boolean escaped = false;
        for (int i = 0; i < line.length(); i++) {
            char c = line.charAt(i);
            if (quote == '"' && c == '\\') {
                escaped = !escaped;
                continue;
            }
            if (c == quote && !escaped) {
                if (last >= 0) {
                    String between = line.substring(last + 1, i);
                    if (hides(quote == '"' ? unescaped(between) : between, checks)) {
                        return true;
                    }
                }
                first = first < 0 ? i : first;
                last = i;
            }
            escaped = false;
        }
        return last > first && hides(line.substring(first + 1, last), checks);
    }

    private static boolean hides(String stretch, NameChecks checks) {
        if (!checks.tries()) {
            return true;
        }
        if (NameChecks.tooDeep(stretch)) {
            return false; // what stands between two quotes; each name in it is tried by itself
        }
        // The two sides of a diff.
        if ((stretch.startsWith("a/") || stretch.startsWith("b/")) && hides(stretch.substring(2), checks)) {
            return true;
        }
        for (String f : filesNamed(stretch)) {
            if (checks.test(f)) {
                return true;
            }
        }
        return false;
    }

    /**
     * What a name in a message says of the user's files: itself and each folder it passes through and leaves with
     * {@code ..}, or for one in git's own folder what is around that, and whose folder in it that is.
     */
    static Set<String> filesNamed(String name) {
        if (name.isBlank()) {
            return Set.of();
        }
        Set<String> files = new LinkedHashSet<>();
        List<String> parts = new ArrayList<>();
        String start = name.startsWith("/") ? "/" : "";
        for (String part : name.split("/")) {
            if (part.equals("..") && !parts.isEmpty() && !parts.getLast().equals("..")) {
                named(start, parts, files);
                parts.removeLast();
            } else if (!part.isEmpty() && !part.equals(".")) {
                parts.add(part);
            }
        }
        named(start, parts, files);
        files.removeIf(f -> f.isBlank() || f.equals("/"));
        return files;
    }

    private static void named(String start, List<String> parts, Set<String> files) {
        int git = parts.indexOf(".git");
        files.add(start + String.join("/", git < 0 ? parts : parts.subList(0, git)));
        List<String> in = git < 0 ? List.of() : parts.subList(git + 1, parts.size());
        while (in.size() > 1) {
            if (in.getFirst().equals("worktrees")) {
                files.add(in.get(1));
                in = in.subList(2, in.size());
            } else if (in.getFirst().equals("modules")) {
                // A repository in another has its folder in the other's modules/, and its own working trees in there.
                List<String> of = in.subList(1, in.size());
                List<String> module =
                        of.size() > 1 && GITS_OWN.contains(of.getLast()) ? of.subList(0, of.size() - 1) : of;
                files.add(String.join("/", module));
                files.add(module.stream()
                        .filter(x -> !x.equals("modules"))
                        .collect(java.util.stream.Collectors.joining("/")));
                int trees = of.indexOf("worktrees");
                in = trees < 0 ? List.of() : of.subList(trees, of.size());
            } else {
                return;
            }
        }
    }

    /** Files that git keeps in a repository's folder and names in its messages. */
    private static final Set<String> GITS_OWN = Set.of(
            "config",
            "config.lock",
            "config.worktree",
            "HEAD",
            "HEAD.lock",
            "index",
            "index.lock",
            "packed-refs",
            "packed-refs.lock",
            "shallow",
            "shallow.lock");

    /** The name inside git's double quotes, its C escapes undone. */
    private static String unescaped(String s) {
        if (s.indexOf('\\') < 0) {
            return s;
        }
        java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream();
        for (int i = 0; i < s.length(); ) {
            int c = s.codePointAt(i);
            i += Character.charCount(c);
            if (c != '\\' || i == s.length()) {
                b.writeBytes(Character.toString(c).getBytes(StandardCharsets.UTF_8));
                continue;
            }
            char e = s.charAt(i++);
            if (e >= '0' && e <= '3' && i + 2 <= s.length() && octal(s.charAt(i)) && octal(s.charAt(i + 1))) {
                b.write((e - '0') * 64 + (s.charAt(i) - '0') * 8 + s.charAt(i + 1) - '0');
                i += 2;
                continue;
            }
            int at = "abtnvfr".indexOf(e);
            b.writeBytes(
                    (at >= 0 ? String.valueOf((char) (7 + at)) : String.valueOf(e)).getBytes(StandardCharsets.UTF_8));
        }
        return b.toString(StandardCharsets.UTF_8);
    }

    private static boolean octal(char c) {
        return c >= '0' && c <= '7';
    }

    /** A path as git may quote it, without its quotes and escapes. */
    private static String unquoted(String p) {
        String s = p.strip();
        return s.length() >= 2 && s.startsWith("\"") && s.endsWith("\"")
                ? unescaped(s.substring(1, s.length() - 1))
                : s;
    }

    /**
     * Both sides of {@code a => b} and of {@code dir/{a => b}/x}, each as git may quote it; the path itself otherwise. A name
     * can hold an arrow too, so each one is read as the one between the sides.
     */
    static List<String> sides(String p) {
        List<String> out = new ArrayList<>();
        out.add(unquoted(p));
        int arrow = p.indexOf(" => ");
        for (int n = 0; arrow >= 0 && n < ENDS; n++, arrow = p.indexOf(" => ", arrow + 1)) {
            int open = p.lastIndexOf('{', arrow);
            int close = p.indexOf('}', arrow);
            if (open >= 0 && close > arrow) {
                String pre = p.substring(0, open);
                String post = p.substring(close + 1);
                out.add((pre + p.substring(open + 1, arrow) + post).replace("//", "/"));
                out.add((pre + p.substring(arrow + 4, close) + post).replace("//", "/"));
            }
            out.add(unquoted(p.substring(0, arrow)));
            out.add(unquoted(p.substring(arrow + 4)));
        }
        return out;
    }

    // ---------------------------------------------------------------------------------------------------------------
    // diff

    /**
     * {@code args}: the diff arguments {@link GitOperations} built, starting with {@code diff}; {@code rev}: the request's
     * rev or null. The rev's commits are resolved to hashes once, so every run reads the same ones.
     */
    ProcessResult diff(List<String> args, String rev) {
        List<String> a = rev == null ? args : withRev(args, rev, commits(rev));
        ProcessResult noRepo = repository();
        if (noRepo != null) {
            return noRepo;
        }
        Set<String> hide = hiddenOf(git.run(true, listing(a, "diff")), "git diff");
        List<String> run = hide.isEmpty() ? a : excluding(a, hide, false);
        if (!hide.isEmpty()) {
            // Before anything is printed: the selection with its exclusions must name nothing hidden (git may store a
            // name in other bytes than the exclusion's).
            verify(false, listing(run, "diff"), "git diff");
        }
        ProcessResult out = printed("git diff", git.run(hide.isEmpty(), run));
        if (!bothSides(rev)) {
            // The working tree or the index may have changed while git ran: listed once more, it must name nothing
            // hidden either.
            verify(hide.isEmpty(), listing(run, "diff"), "git diff");
        }
        return out;
    }

    /** Whether a rev is a range with a commit named on both sides, so the diff compares two fixed trees. */
    private static boolean bothSides(String rev) {
        if (rev == null) {
            return false;
        }
        int dots = rev.indexOf("..");
        if (dots < 0) {
            return false;
        }
        int end = rev.startsWith("...", dots) ? dots + 3 : dots + 2;
        return dots > 0 && end < rev.length();
    }

    /**
     * Fails closed: lists what {@code args} selects and refuses the call if any whole token of it is a hidden path, isn't
     * UTF-8, or the listing can't be read whole.
     */
    private void verify(boolean literal, List<String> args, String what) {
        ProcessRunner.Separate v = git.run(literal, args);
        if (v.exitCode() != 0 || v.stdoutCut() || v.timedOut()) {
            throw new OperationException(what + "'s output couldn't be checked against the file policy, so nothing is"
                    + " shown; run it again, or name fewer \"paths\"");
        }
        for (byte[] t : tokens(v, what)) {
            String p = utf8(t);
            if (p == null ? hides(t) : hides(p)) {
                throw new OperationException(what + " would show a file the file policy hides ("
                        + (p == null
                                ? "a name that isn't UTF-8, which can't be left out"
                                : "it changed while git ran, or its name can't be left out")
                        + "), so nothing is shown; name the \"paths\" to show");
            }
        }
    }

    /** {@code args} with the request's rev replaced by the resolved one. */
    private static List<String> withRev(List<String> args, String rev, String resolved) {
        List<String> a = new ArrayList<>(args);
        int dash = a.indexOf("--");
        int at = a.subList(0, dash < 0 ? a.size() : dash).lastIndexOf(rev);
        if (at < 0) {
            throw new IllegalStateException("rev not in the arguments");
        }
        a.set(at, resolved);
        return a;
    }

    /** No answer in time isn't an answer that git knows no such object. */
    private static void inTime(ProcessRunner.Separate r) {
        if (r.timedOut()) {
            throw new GitOperations.OutOfTime(r.durationMs(), "looking up \"rev\"");
        }
    }

    /** The full hash of a rev's object, or null. */
    private String hash(String rev) {
        ProcessRunner.Separate r = git.run(true, List.of("rev-parse", "--verify", "--quiet", rev));
        inTime(r);
        String h = r.text().strip();
        return r.exitCode() == 0 && h.matches("[0-9a-f]{40,64}") ? h : null;
    }

    // ---------------------------------------------------------------------------------------------------------------
    // show

    /** {@code args}: the show arguments {@link GitOperations} built, starting with {@code show} and ending with the rev. */
    ProcessResult show(List<String> args, String rev) {
        if (rev.startsWith(":/")) {
            throw new OperationException("\"rev\" can't search commit messages (:/text) here; find the commit with"
                    + " api.git({op: \"log\"}) and show it by its hash");
        }
        int c = colon(rev);
        if (c >= 0) {
            return showPath(args, rev, c);
        }
        String target;
        if (rev.contains("..")) {
            target = commits(rev);
        } else {
            target = hash(rev);
            String type = target == null ? "" : type(target);
            if (type.equals("tag")) {
                String peeled = type(target + "^{}");
                if (!peeled.equals("commit")) {
                    throw new OperationException("\"rev\" " + rev + " is a tag of a " + peeled
                            + ", not of a commit; show a file or folder as REV:PATH, such as HEAD:src/App.java");
                }
            } else if (type.equals("tree") || type.equals("blob")) {
                throw new OperationException("\"rev\" " + rev + " names a " + (type.equals("tree") ? "folder" : "file")
                        + " by its hash, which can't be checked against the file policy; show it as REV:PATH, such as"
                        + " HEAD:src/App.java (HEAD: for the top folder)");
            } else if (!type.equals("commit")) {
                throw new OperationException(
                        "\"rev\" must name a commit, a tag, a range of commits or REV:PATH; git found no commit "
                                + rev);
            }
        }
        List<String> a = withRev(args, rev, target);
        ProcessResult noRepo = repository();
        if (noRepo != null) {
            return noRepo;
        }
        String listed = target.contains("..") ? target : target + "^{commit}";
        // --diff-merges=separate, whatever log.diffMerges says, so every parent's changes of a merge count.
        List<String> listing = List.of(
                "show",
                "--format=",
                "--name-only",
                "-z",
                "--no-renames",
                "--no-ext-diff",
                "--no-textconv",
                "--ignore-submodules=all",
                "--diff-merges=separate",
                listed);
        Set<String> hide = hiddenOf(git.run(true, listing), "git show");
        if (hide.isEmpty()) {
            return printed("git show", git.run(true, a));
        }
        // Fixed commits: the selection with the exclusions, listed before anything is printed, must name nothing
        // hidden.
        verify(false, excluding(listing, hide, true), "git show");
        return printed("git show", git.run(false, excluding(a, hide, true)));
    }

    /** {@code show REV:PATH}, {@code :PATH} or {@code :N:PATH}: the path is checked before git reads anything. */
    private ProcessResult showPath(List<String> args, String rev, int colon) {
        String path;
        if (rev.startsWith(":")) {
            path = rev.matches(":[0-3]:.*") ? rev.substring(3) : rev.substring(1);
        } else {
            path = rev.substring(colon + 1);
        }
        ProcessResult noRepo = repository();
        if (noRepo != null) {
            return noRepo;
        }
        boolean fromHere = path.equals(".") || path.equals("..") || path.startsWith("./") || path.startsWith("../");
        String norm;
        try {
            norm = Path.of(fromHere ? prefix : "")
                    .resolve(path)
                    .normalize()
                    .toString()
                    .replace('\\', '/');
        } catch (RuntimeException e) {
            throw new OperationException("\"rev\" has a path git can't read: " + path);
        }
        if (norm.equals("..") || norm.startsWith("../")) {
            throw new OperationException("\"rev\" names " + path + ", which is outside the repository");
        }
        if (hides(norm)) {
            throw new OperationException("\"rev\" names " + norm
                    + ", which the file policy hides (the deny list, JHarness's own folder or a credential file)");
        }
        String h = hash(rev);
        String type = h == null ? "" : type(h);
        if (type.equals("blob")) {
            return printed("git show", git.run(true, withRev(args, rev, h)));
        }
        if (!type.equals("tree")) {
            throw new OperationException(
                    type.isEmpty()
                            ? "\"rev\" " + rev + " names no file or folder git has"
                            : "\"rev\" " + rev + " is a " + type + "; show a commit, a file or a folder");
        }
        ProcessRunner.Separate r = git.run(true, List.of("ls-tree", "-z", h));
        if (r.exitCode() != 0 || r.timedOut()) {
            throw failed("git show", r);
        }
        StringBuilder out = new StringBuilder("tree ").append(rev).append("\n\n");
        for (byte[] t : tokens(r, "git show")) {
            int tab = indexOf(t, (byte) '\t');
            if (tab < 0) {
                throw new OperationException("git ls-tree printed an entry that can't be read, so nothing is shown");
            }
            byte[] name = Arrays.copyOfRange(t, tab + 1, t.length);
            boolean folder = new String(t, 0, tab, StandardCharsets.US_ASCII).contains(" tree ");
            String n = new String(name, StandardCharsets.UTF_8);
            if (!hides(norm.isEmpty() ? n : norm + "/" + n)) {
                out.append(quote(name)).append(folder ? "/" : "").append('\n');
            }
        }
        return result(r, out.toString(), r.stdoutCut());
    }

    private static int indexOf(byte[] b, byte x) {
        for (int i = 0; i < b.length; i++) {
            if (b[i] == x) {
                return i;
            }
        }
        return -1;
    }

    /** The object type of a rev ({@code commit}, {@code tag}, {@code tree}, {@code blob}), or empty if git finds none. */
    private String type(String rev) {
        ProcessRunner.Separate r = git.run(true, List.of("cat-file", "-t", rev));
        inTime(r);
        String t = r.text().strip();
        return r.exitCode() == 0 && t.matches("[a-z]+") ? t : "";
    }

    /** Index of the first ':' outside {@code @{...}}, or -1. */
    static int colon(String rev) {
        int depth = 0;
        for (int i = 0; i < rev.length(); i++) {
            char ch = rev.charAt(i);
            if (ch == '{') {
                depth++;
            } else if (ch == '}' && depth > 0) {
                depth--;
            } else if (ch == ':' && depth == 0) {
                return i;
            }
        }
        return -1;
    }

    /**
     * Refuses a rev that doesn't name commits: each side of a range ({@code A..B}, {@code A...B}), or one commit with an
     * optional {@code ^!}, {@code ^@} or {@code ^-N}. A blob range ({@code HEAD:a..HEAD:b}) would print two files' text.
     * Returns the rev with each commit as its full hash, so every run of the call reads the same commits.
     */
    String commits(String rev) {
        if (colon(rev) >= 0) {
            throw new OperationException("\"rev\" must name commits, such as main or main..HEAD; to see a file at a"
                    + " commit use api.git({op: \"show\", rev: \"REV:PATH\"})");
        }
        int dots = rev.indexOf("..");
        if (dots >= 0) {
            int end = rev.startsWith("...", dots) ? dots + 3 : dots + 2;
            String left = rev.substring(0, dots);
            String right = rev.substring(end);
            // A side left out is HEAD, as git reads it; resolved here so a moving HEAD can't change it between runs.
            return commit(left.isEmpty() ? "HEAD" : left)
                    + rev.substring(dots, end)
                    + commit(right.isEmpty() ? "HEAD" : right);
        }
        java.util.regex.Matcher m =
                java.util.regex.Pattern.compile("\\^(!|@|-[0-9]*)$").matcher(rev);
        String suffix = m.find() ? m.group() : "";
        return commit(rev.substring(0, rev.length() - suffix.length())) + suffix;
    }

    /** The full hash of the commit a rev names; refuses one that names none. */
    private String commit(String side) {
        String h = hash(side + "^{commit}");
        if (h == null) {
            throw new OperationException(
                    "\"rev\" must name commits, such as main or main..HEAD; git found no" + " commit " + side);
        }
        return h;
    }

    // ---------------------------------------------------------------------------------------------------------------
    // shared

    /** The diff command's arguments turned into a listing of the paths it touches, both sides of a rename. */
    private static List<String> listing(List<String> args, String op) {
        List<String> l = new ArrayList<>();
        l.add(op);
        l.addAll(List.of("--name-only", "-z", "--no-renames"));
        for (String a : args.subList(1, args.size())) {
            if (!a.startsWith("--stat") && !a.equals("--no-color")) {
                l.add(a);
            }
        }
        return l;
    }

    /**
     * The hidden paths a listing names. Refuses a listing that failed, was cut short or can't be read whole, and a hidden
     * path that isn't UTF-8, which no exclusion can name.
     */
    private Set<String> hiddenOf(ProcessRunner.Separate listing, String what) {
        if (listing.exitCode() != 0 || listing.stdoutCut() || listing.timedOut()) {
            if (listing.exitCode() != 0 && !listing.timedOut()) {
                throw failed(what, listing);
            }
            throw new OperationException(what + " touches too many files to check them against the file policy in"
                    + " time; name fewer \"paths\" or a smaller range");
        }
        Set<String> out = new LinkedHashSet<>();
        for (byte[] t : tokens(listing, what)) {
            String p = utf8(t);
            if (p == null) {
                if (hides(t)) {
                    throw new OperationException(what + " touches a file the file policy hides whose name isn't UTF-8,"
                            + " which can't be left out, so nothing is shown; name the \"paths\" to show");
                }
                continue;
            }
            if (!p.isEmpty() && hides(p)) {
                out.add(p);
            }
        }
        int chars = out.stream().mapToInt(String::length).sum();
        if (out.size() > MAX_EXCLUDED || chars > MAX_EXCLUDED_CHARS) {
            throw new OperationException("git touches " + out.size() + " files the file policy hides, more than can be"
                    + " left out of one call; name fewer \"paths\"");
        }
        return out;
    }

    /**
     * The command with each hidden path left out: the request's paths become {@code :(literal)} pathspecs, since the call
     * runs without {@code --literal-pathspecs}, then one {@code :(top,literal,exclude)} pathspec for each hidden path.
     * {@code show} also keeps commits whose only changes are hidden ({@code --full-history --sparse}).
     */
    private static List<String> excluding(List<String> args, Set<String> hide, boolean show) {
        List<String> a = new ArrayList<>();
        int dash = args.indexOf("--");
        a.addAll(dash < 0 ? args : args.subList(0, dash));
        if (show) {
            a.addAll(List.of("--full-history", "--sparse"));
        }
        a.add("--");
        if (dash >= 0) {
            for (String p : args.subList(dash + 1, args.size())) {
                a.add(":(literal)" + p);
            }
        }
        for (String h : hide) {
            a.add(":(top,literal,exclude)" + h);
        }
        return a;
    }
}
