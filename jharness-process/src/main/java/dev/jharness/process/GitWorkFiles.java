package dev.jharness.process;

import java.io.IOException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Predicate;

/**
 * Spec 227: the files an {@code api.git} add, restore or commit acts on, one by one. A request may name a folder, and git's
 * own walk of it knows nothing of the file policy: it staged {@code .env} files and threw away changes in files the agent
 * can't see. So git lists what it would act on, each path is checked with the file policy's {@code hidden}, and only the
 * files left are given to git by name, never the folder. The listings are read as bytes ({@code -z}), and one that can't be
 * read whole refuses the call. Every path is relative to the workspace.
 */
final class GitWorkFiles {

    /** A listing git refused or that can't be read whole; {@link GitOperations#summary} then asks without a count. */
    static final class Unlisted extends OperationException {
        private static final long serialVersionUID = 1L;

        Unlisted(String message) {
            super(message);
        }
    }

    /**
     * @param files what git gets, by name
     * @param hidden the files left out because the file policy hides them; counted, never named
     * @param unnamed how many files are left out because their names can't be passed on (not UTF-8)
     * @param inTheWay restore only: files left as they are because something git would remove stands there, or because
     *     they are links: {@code /undo} can bring neither back
     * @param tooBig restore only: the files of {@code files} that are too large for {@code /undo}
     */
    record Selection(List<String> files, Set<String> hidden, int unnamed, List<String> inTheWay, List<String> tooBig) {}

    private final GitOutputFilter.Git git;
    private final Predicate<String> hidden;
    private final Path root;

    GitWorkFiles(GitOutputFilter.Git git, Predicate<String> hidden, Path root) {
        this.git = git;
        this.hidden = hidden;
        this.root = root;
    }

    // ---------------------------------------------------------------------------------------------------------------
    // selections

    /** What {@code git add} of these paths would stage: changed, deleted, unmerged and new files git doesn't ignore. */
    Selection toAdd(List<String> paths) {
        List<byte[]> names = new ArrayList<>(
                list("git add", with(List.of("ls-files", "-z", "-m", "-d", "-o", "--exclude-standard", "--"), paths)));
        for (byte[] t : list("git add", with(List.of("ls-files", "-z", "-u", "--"), paths))) {
            // "MODE HASH STAGE<TAB>PATH"
            int tab = 0;
            while (tab < t.length && t[tab] != '\t') {
                tab++;
            }
            if (tab == t.length) {
                throw unreadable("git add");
            }
            names.add(java.util.Arrays.copyOfRange(t, tab + 1, t.length));
        }
        return select(names);
    }

    /** What {@code git restore --staged} of these paths would unstage. */
    Selection toUnstage(List<String> paths) {
        return select(list(
                "git restore",
                with(
                        List.of(
                                "diff",
                                "--cached",
                                "--name-only",
                                "-z",
                                "--no-renames",
                                "--no-ext-diff",
                                "--relative",
                                "--"),
                        paths)));
    }

    /**
     * What {@code git restore} of these paths would change. git replaces whatever stands at a file's place: it removes a
     * folder there with all it holds, and a file or link where a folder of the path should be. Those are left out, as are
     * links, since {@code /undo} saves plain files only.
     *
     * @param maxFiles the most files one call changes
     * @param maxBytes the largest file {@code /undo} saves
     */
    Selection toRestore(List<String> paths, int maxFiles, long maxBytes) {
        List<byte[]> t = list(
                "git restore",
                with(
                        List.of(
                                "diff",
                                "--raw",
                                "-z",
                                "--no-renames",
                                "--no-ext-diff",
                                "--ignore-submodules=all",
                                "--relative",
                                "--"),
                        paths));
        if (t.size() % 2 != 0) {
            throw unreadable("git restore");
        }
        List<byte[]> names = new ArrayList<>();
        Set<String> links = new HashSet<>();
        for (int i = 0; i < t.size(); i += 2) {
            // ":MODE MODE HASH HASH STATUS", then the path
            String head = new String(t.get(i), StandardCharsets.US_ASCII);
            if (!head.matches(":[0-7]{6} [0-7]{6} [0-9a-f]+ [0-9a-f]+ [A-Z][0-9]*")) {
                throw unreadable("git restore");
            }
            if (head.charAt(head.lastIndexOf(' ') + 1) == 'A') {
                // Marked to be added later (git add -N): git holds no text of it to restore.
                continue;
            }
            names.add(t.get(i + 1));
            if (head.startsWith(":120000")) {
                links.add(new String(t.get(i + 1), StandardCharsets.UTF_8));
            }
        }
        Selection all = select(names);
        List<String> files = new ArrayList<>();
        List<String> inTheWay = new ArrayList<>();
        List<String> tooBig = new ArrayList<>();
        for (String f : all.files()) {
            if (links.contains(f) || !plainOrGone(f)) {
                inTheWay.add(f);
                continue;
            }
            files.add(f);
            if (size(root.resolve(f)) > maxBytes) {
                tooBig.add(f);
            }
        }
        if (files.size() > maxFiles) {
            throw new OperationException("restoring " + String.join(" ", paths) + " would change " + files.size()
                    + " files, and /undo saves at most " + maxFiles
                    + " a call; name smaller folders, or ask the user to restore them");
        }
        return new Selection(files, all.hidden(), all.unnamed(), inTheWay, tooBig);
    }

    private Selection select(List<byte[]> names) {
        Set<String> seen = new LinkedHashSet<>();
        Set<String> hide = new LinkedHashSet<>();
        Set<String> unnamed = new HashSet<>();
        for (byte[] n : names) {
            String p = GitOutputFilter.utf8(n);
            if (p == null || !passable(p)) {
                unnamed.add(new String(n, StandardCharsets.ISO_8859_1));
                continue;
            }
            // A repository inside this one is listed as "folder/"; git records only its commit.
            String f = p.endsWith("/") ? p.substring(0, p.length() - 1) : p;
            (hidden.test(f) ? hide : seen).add(f);
        }
        // Where a file became a folder or the other way round, staging or unstaging one changes the other too. So a
        // visible file that lies above or below a hidden one stays with it.
        Set<String> above = new HashSet<>();
        hide.forEach(h -> above.addAll(parents(h)));
        List<String> files = new ArrayList<>();
        Set<String> with = new LinkedHashSet<>();
        for (String f : seen) {
            if (above.contains(f) || parents(f).stream().anyMatch(hide::contains)) {
                with.add(f);
            } else {
                files.add(f);
            }
        }
        hide.addAll(with);
        // A file before what its folder of the same name holds: update-index drops the one entry, then adds the others.
        files.sort(null);
        return new Selection(files, hide, unnamed.size(), List.of(), List.of());
    }

    private static final Charset ARGUMENTS = arguments();

    private static Charset arguments() {
        try {
            return Charset.forName(System.getProperty("sun.jnu.encoding", "UTF-8"));
        } catch (IllegalArgumentException e) {
            return StandardCharsets.UTF_8;
        }
    }

    /** Whether Java passes this name to a process as it is; in a locale without the character it would send a "?". */
    private static boolean passable(String name) {
        return ARGUMENTS.newEncoder().canEncode(name);
    }

    /** The folders on the way to a path: {@code a} and {@code a/b} for {@code a/b/c}. */
    private static List<String> parents(String path) {
        List<String> out = new ArrayList<>();
        for (int i = path.indexOf('/'); i > 0; i = path.indexOf('/', i + 1)) {
            out.add(path.substring(0, i));
        }
        return out;
    }

    /** Whether a plain file or nothing has this path, and every folder on its way is a real one or missing. */
    private boolean plainOrGone(String file) {
        try {
            for (String p : parents(file)) {
                BasicFileAttributes a = attributes(root.resolve(p));
                if (a == null) {
                    return true;
                }
                if (!a.isDirectory()) {
                    return false;
                }
            }
            BasicFileAttributes a = attributes(root.resolve(file));
            return a == null || a.isRegularFile();
        } catch (IOException e) {
            return false;
        }
    }

    private static BasicFileAttributes attributes(Path p) throws IOException {
        try {
            return Files.readAttributes(p, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        } catch (NoSuchFileException e) {
            return null;
        }
    }

    private static long size(Path p) {
        try {
            BasicFileAttributes a = attributes(p);
            return a == null ? 0 : a.size();
        } catch (IOException e) {
            return 0;
        }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // git

    /**
     * git's word on a call before anything changes.
     *
     * @param refused the call's answer when git refuses it, such as a path it doesn't know; null when git is content
     * @param warnings git's messages, without the lines that name a hidden file
     */
    record Check(ProcessResult refused, String warnings) {}

    /** Runs git with arguments that change nothing; {@code then} ends the answer when git refuses. */
    Check check(List<String> args, String then) {
        ProcessRunner.Separate r = git.run(true, args);
        String text = withoutHidden(r.stderr());
        if (r.exitCode() == 0 && !r.timedOut()) {
            return new Check(null, text);
        }
        String all = text + then;
        return new Check(new ProcessResult(r.exitCode(), all, false, all, false, r.timedOut(), r.durationMs()), text);
    }

    private List<byte[]> list(String what, List<String> args) {
        ProcessRunner.Separate r = git.run(true, args);
        if (r.exitCode() != 0 || r.timedOut()) {
            throw new Unlisted(what
                    + (r.timedOut()
                            ? " ran out of time"
                            : " failed: " + withoutHidden(r.stderr()).strip()));
        }
        if (r.stdoutCut()) {
            throw new Unlisted(what + " covers too many files to check them one by one, so nothing was changed;"
                    + " name smaller folders in \"paths\"");
        }
        return GitOutputFilter.tokens(r, what);
    }

    private static OperationException unreadable(String what) {
        return new Unlisted(what + " got a listing that can't be read, so nothing was changed");
    }

    private static final java.util.regex.Pattern WORD =
            java.util.regex.Pattern.compile("'([^']+)'|\"([^\"]+)\"|(\\S+)");

    /** git's messages with each line that names a hidden file replaced. */
    private String withoutHidden(String text) {
        StringBuilder b = new StringBuilder();
        for (String line : text.lines().toList()) {
            boolean names = !line.isBlank() && hides(line.strip());
            java.util.regex.Matcher m = WORD.matcher(line);
            while (!names && m.find()) {
                String w = m.group(1) != null ? m.group(1) : m.group(2) != null ? m.group(2) : m.group(3);
                names = hides(w);
            }
            b.append(names ? "(a line about a file " + HIDDEN + ")" : line).append('\n');
        }
        return b.toString();
    }

    private boolean hides(String path) {
        String p = path;
        while (p.endsWith("/") || p.endsWith(":")) {
            p = p.substring(0, p.length() - 1);
        }
        // Every "not a git repository" names .git, which is no file these calls list.
        return !p.isEmpty() && !p.equals(".git") && !p.startsWith("/") && hidden.test(p);
    }

    static List<String> with(List<String> args, Collection<String> paths) {
        List<String> a = new ArrayList<>(args);
        a.addAll(paths);
        return a;
    }

    /** {@code files} in groups that each fit one command line ({@link ProcessRunner}'s limits, with room to spare). */
    static List<List<String>> groups(List<String> files) {
        List<List<String>> out = new ArrayList<>();
        List<String> group = new ArrayList<>();
        int bytes = 0;
        for (String f : files) {
            int n = f.getBytes(StandardCharsets.UTF_8).length + 1;
            if (!group.isEmpty() && (group.size() == 2000 || bytes + n > 400_000)) {
                out.add(group);
                group = new ArrayList<>();
                bytes = 0;
            }
            group.add(f);
            bytes += n;
        }
        if (!group.isEmpty()) {
            out.add(group);
        }
        return out;
    }

    // ---------------------------------------------------------------------------------------------------------------
    // words

    static final String HIDDEN = "hidden from the agent";

    static String count(int n, String what) {
        return n + " " + what + (n == 1 ? "" : "s");
    }

    /** What a result says about the files left out; empty when there are none. */
    static String leftOut(Selection s, String done, String user) {
        StringBuilder b = new StringBuilder();
        int n = s.hidden().size();
        if (n > 0) {
            b.append("Left out ")
                    .append(count(n, "file"))
                    .append(' ')
                    .append(HIDDEN)
                    .append(" (the deny list, or a credential file): not ")
                    .append(done)
                    .append(", and left as ")
                    .append(n == 1 ? "it is" : "they are")
                    .append(". Only the user can ")
                    .append(user)
                    .append(n == 1 ? " it" : " them")
                    .append(", with git outside JHarness.\n");
        }
        if (s.unnamed() > 0) {
            b.append("Left out ")
                    .append(count(s.unnamed(), "file"))
                    .append(" whose name isn't valid text here, so it can't be checked.\n");
        }
        if (!s.inTheWay().isEmpty()) {
            b.append("Not restored: ")
                    .append(names(s.inTheWay()))
                    .append(" (a link, or something else stands in its place that git would remove and /undo couldn't"
                            + " bring back). Move that away first, or ask the user.\n");
        }
        return b.toString();
    }

    private static final int NAMES = 10;
    private static final int NAME_CHARS = 100;

    /** Up to 10 names, comma-separated, fit to show. */
    static String names(List<String> files) {
        return joined(files, ", ");
    }

    /** Up to 10 paths as a command line shows them, fit to show. */
    static String arguments(List<String> files) {
        return joined(files, " ");
    }

    private static String joined(List<String> files, String between) {
        List<String> some = files.stream()
                .limit(NAMES)
                .map(f -> {
                    String c = clean(f, NAME_CHARS);
                    return c.indexOf(' ') >= 0 ? "\"" + c + "\"" : c;
                })
                .toList();
        return String.join(between, some) + (files.size() > NAMES ? " and " + (files.size() - NAMES) + " more" : "");
    }

    /**
     * Text the model chose, fit for a question: one line, at most {@code max} characters, with line breaks, escape codes and
     * characters that reorder or hide text written out, so none of it can pass for part of the question.
     */
    static String clean(String text, int max) {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < text.length(); ) {
            int c = text.codePointAt(i);
            i += Character.charCount(c);
            String s = switch (c) {
                case '\n' -> "\\n";
                case '\r' -> "\\r";
                case '\t' -> "\\t";
                default ->
                    switch (Character.getType(c)) {
                        case Character.CONTROL,
                                Character.FORMAT,
                                Character.SURROGATE,
                                Character.LINE_SEPARATOR,
                                Character.PARAGRAPH_SEPARATOR ->
                            c > 0xffff ? String.format("\\u{%x}", c) : String.format("\\u%04x", c);
                        default -> Character.toString(c);
                    };
            };
            if (b.length() + s.length() > max) {
                return b.append('…').toString();
            }
            b.append(s);
        }
        return b.toString();
    }
}
