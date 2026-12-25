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
     * @param gone add only: those of {@code files} that leave the index
     * @param inTheWay restore only: files left as they are because something git would remove stands there, or because a
     *     link would take a file's place: {@code /undo} can bring neither back
     * @param changed restore only: files left as they are because they changed after the agent's own edit in this turn
     * @param tooBig restore only: the files of {@code files} that are too large for {@code /undo}
     * @param links restore only: those of {@code files} that are deleted links, which {@code /undo} doesn't save
     */
    record Selection(
            List<String> files,
            Set<String> hidden,
            int unnamed,
            List<String> gone,
            List<String> inTheWay,
            List<String> changed,
            List<String> tooBig,
            List<String> links) {}

    /**
     * What an add would do.
     *
     * @param refused the call's answer when git refuses all of it; {@code files} is null then
     * @param exitCode git's own: 1 when it leaves out a path for its own reasons (ignored, outside a sparse checkout)
     * @param warnings git's messages, without the lines that name a hidden file
     */
    record Add(ProcessResult refused, Selection files, int exitCode, String warnings) {}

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

    /**
     * What {@code git add} of these paths would stage. The files, and which of them are gone, come from listings.
     * {@code git add --dry-run} says what git refuses, and a file it has no line for is left out (outside a sparse checkout,
     * say); its lines decide nothing else, since a name can hold a line break and look like another line.
     */
    Add toAdd(List<String> paths) {
        ProcessRunner.Separate dry = git.run(true, with(List.of("add", "--dry-run", "--"), paths));
        int exit = dry.exitCode();
        boolean unreadable = false;
        String said = dry.stderr();
        if (exit > 1 && !dry.timedOut()) {
            // One file git can't read ends it. If only hidden ones are to blame, the others can still be staged.
            ProcessRunner.Separate rest =
                    git.run(true, with(List.of("add", "--dry-run", "--ignore-errors", "--"), paths));
            if (rest.exitCode() <= 1
                    && !rest.timedOut()
                    && rest.stderr().length() < ProcessRunner.FULL_OUTPUT_CHARS
                    && withoutHidden(rest.stderr())
                            .lines()
                            .noneMatch(l -> l.matches("(error|fatal): .*") || l.contains(NameChecks.NOT_SHOWN))) {
                dry = rest;
                exit = 0;
                unreadable = true;
            } else if (rest.exitCode() <= 1 && !rest.timedOut()) {
                // It names every file git can't read, not only the first.
                said = rest.stderr();
            }
        }
        if (exit > 1 || dry.timedOut()) {
            String all = withoutHidden(said) + "Nothing was staged.\n";
            return new Add(
                    new ProcessResult(exit, all, false, all, false, dry.timedOut(), dry.durationMs()), null, exit, all);
        }
        if (dry.stdoutCut()) {
            throw tooMany("git add");
        }
        Set<String> gone = new HashSet<>();
        List<byte[]> names = tracked(paths, gone);
        List<byte[]> untracked =
                list("git add", with(List.of("ls-files", "-z", "-o", "--exclude-standard", "--"), paths));
        names.addAll(untracked);
        String top = prefix();
        String out = "\n" + new String(dry.stdout(), StandardCharsets.ISO_8859_1);
        Set<String> lines = new HashSet<>(List.of(out.split("\n")));
        List<byte[]> staged = new ArrayList<>();
        for (byte[] n : names) {
            String raw = top + new String(n, StandardCharsets.ISO_8859_1);
            if (says(out, lines, "add", raw) || says(out, lines, "remove", raw) || unreadable && isUnreadable(n)) {
                staged.add(n);
            }
        }
        staged.addAll(hiddenInTheIndexAt(paths));
        Selection s = select(staged);
        return new Add(
                null,
                new Selection(
                        s.files(),
                        s.hidden(),
                        s.unnamed(),
                        s.files().stream().filter(gone::contains).toList(),
                        List.of(),
                        List.of(),
                        List.of(),
                        List.of()),
                exit,
                withoutHidden(dry.stderr()));
    }

    /** The tracked files that differ from the index; those no longer there as files go to {@code gone} too. */
    private List<byte[]> tracked(List<String> paths, Set<String> gone) {
        List<byte[]> t = list(
                "git add",
                with(
                        List.of(
                                "diff-files",
                                "-z",
                                "--raw",
                                "--abbrev=4",
                                "--no-renames",
                                "--ignore-submodules=dirty",
                                "--relative",
                                "--"),
                        paths));
        if (t.size() % 2 != 0) {
            throw unreadable("git add");
        }
        List<byte[]> names = new ArrayList<>();
        for (int i = 0; i < t.size(); i += 2) {
            // ":MODE MODE HASH HASH STATUS", then the path; the second mode is what is on disk, 000000 for nothing.
            String head = new String(t.get(i), StandardCharsets.US_ASCII);
            if (!head.matches(RAW)) {
                throw unreadable("git add");
            }
            names.add(t.get(i + 1));
            if (head.startsWith("000000", 8)) {
                gone.add(new String(t.get(i + 1), StandardCharsets.UTF_8));
            }
        }
        return names;
    }

    private static final String RAW = ":[0-7]{6} [0-7]{6} [0-9a-f]+ [0-9a-f]+ [A-Z][0-9]*";

    /**
     * Hidden index entries that a new file would push out: a file where the entry's folder was, or the other way round. git
     * drops such an entry without a word, and lists it nowhere when it is one it doesn't compare with the disk
     * (skip-worktree). With these in the selection the new file stays out too.
     */
    private List<byte[]> hiddenInTheIndexAt(List<String> paths) {
        Set<String> at = new LinkedHashSet<>();
        for (byte[] k : list("git add", with(List.of("ls-files", "-z", "-k", "--"), paths))) {
            String f = GitOutputFilter.utf8(k);
            if (f != null && passable(f)) {
                String p = f.endsWith("/") ? f.substring(0, f.length() - 1) : f;
                at.addAll(parents(p));
                at.add(p);
            }
        }
        List<byte[]> found = new ArrayList<>();
        for (List<String> group : groups(new ArrayList<>(at))) {
            for (byte[] e : list("git add", with(List.of("ls-files", "-z", "--"), group))) {
                String f = GitOutputFilter.utf8(e);
                if (f != null
                        && hidden.test(f)
                        && (at.contains(f) || parents(f).stream().anyMatch(this::isFile))) {
                    found.add(e);
                }
            }
        }
        return found;
    }

    private boolean isFile(String path) {
        try {
            BasicFileAttributes a = attributes(root.resolve(path));
            return a != null && !a.isDirectory();
        } catch (IOException e) {
            return false;
        }
    }

    /** The workspace's place in the repository, such as {@code sub/}, as git's bytes; empty at the top. */
    private String prefix() {
        ProcessRunner.Separate r = git.run(true, List.of("rev-parse", "--show-prefix"));
        String p = new String(r.stdout(), StandardCharsets.ISO_8859_1);
        if (r.timedOut()) {
            throw new Unlisted("git rev-parse ran out of time, so nothing was changed");
        }
        if (r.exitCode() != 0 || r.timedOut() || !p.endsWith("\n")) {
            throw unreadable("git rev-parse");
        }
        return p.substring(0, p.length() - 1);
    }

    /** Whether the dry run has the line {@code add 'NAME'} or {@code remove 'NAME'}. It only ever leaves a file out. */
    private static boolean says(String all, Set<String> lines, String verb, String name) {
        String line = verb + " '" + name + "'";
        return name.indexOf('\n') < 0 ? lines.contains(line) : all.contains("\n" + line + "\n");
    }

    private boolean isUnreadable(byte[] name) {
        String f = GitOutputFilter.utf8(name);
        try {
            BasicFileAttributes a = f == null ? null : attributes(root.resolve(f));
            return a != null && a.isRegularFile() && !Files.isReadable(root.resolve(f));
        } catch (IOException | java.nio.file.InvalidPathException e) {
            return false;
        }
    }

    /** What {@code git restore --staged} of these paths would unstage, a file only marked to be added (add -N) too. */
    Selection toUnstage(List<String> paths) {
        return select(list(
                "git restore",
                with(
                        List.of(
                                "diff",
                                "--cached",
                                "--name-only",
                                "-z",
                                "--ita-visible-in-index",
                                "--no-renames",
                                "--no-ext-diff",
                                "--relative",
                                "--"),
                        paths)));
    }

    /**
     * What {@code git restore} of these paths would change. git replaces whatever stands at a file's place: it removes a
     * folder there with all it holds, and a file or link where a folder of the path should be. Those are left out, as are
     * files where a link would come, since {@code /undo} saves plain files only. A deleted link comes back: nothing is lost.
     *
     * @param changedSince whether a file changed after the agent's own edit in this turn, so /undo has no copy of it
     * @param maxFiles the most files one call changes
     * @param maxBytes the largest file {@code /undo} saves
     */
    Selection toRestore(List<String> paths, int maxFiles, long maxBytes, Predicate<String> changedSince) {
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
            if (!head.matches(RAW)) {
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
        List<String> changed = new ArrayList<>();
        List<String> tooBig = new ArrayList<>();
        List<String> back = new ArrayList<>();
        for (String f : all.files()) {
            boolean link = links.contains(f);
            if (!plainOrGone(f) || link && Files.exists(root.resolve(f), LinkOption.NOFOLLOW_LINKS)) {
                inTheWay.add(f);
                continue;
            }
            if (changedSince.test(f)) {
                changed.add(f);
                continue;
            }
            if (link) {
                back.add(f);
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
        return new Selection(files, all.hidden(), all.unnamed(), List.of(), inTheWay, changed, tooBig, back);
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
        return new Selection(files, hide, unnamed.size(), List.of(), List.of(), List.of(), List.of(), List.of());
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
                            ? " ran out of time, so nothing was changed"
                            : " failed: " + message(r.stderr(), false).strip()));
        }
        if (r.stdoutCut()) {
            throw tooMany(what);
        }
        return GitOutputFilter.tokens(r, what);
    }

    private static Unlisted tooMany(String what) {
        return new Unlisted(what + " covers too many files to check them one by one, so nothing was changed;"
                + " name smaller folders in \"paths\"");
    }

    private static OperationException unreadable(String what) {
        return new Unlisted(what + " got a listing that can't be read, so nothing was changed");
    }

    /** git's messages with each line that names a hidden file, or can't be checked, replaced. */
    private String withoutHidden(String text) {
        return withoutHidden(text, false, text.length() >= ProcessRunner.FULL_OUTPUT_CHARS);
    }

    /** The most characters of git's words that a refusal repeats. */
    static final int MESSAGE_CHARS = 30_000;

    /**
     * The end of git's words, as a refusal may repeat them: without the names git had listed, each of which ends in NUL, and
     * without a line that names a hidden file. No line is cut.
     *
     * @param cutStart whether the text starts inside a line
     */
    String message(String text, boolean cutStart) {
        int from = Math.max(0, text.length() - MESSAGE_CHARS);
        boolean cut = from == 0 ? cutStart : text.charAt(from - 1) != '\n';
        int listed = text.lastIndexOf('\0') + 1;
        if (listed > from) {
            from = listed;
            cut = false;
        }
        String shown = withoutHidden(text.substring(from), cut, text.length() >= ProcessRunner.FULL_OUTPUT_CHARS);
        // What stands for a line can be longer than the line.
        return shown.length() <= MESSAGE_CHARS
                ? shown
                : shown.substring(shown.indexOf('\n', shown.length() - MESSAGE_CHARS - 1) + 1);
    }

    private String withoutHidden(String text, boolean cutStart, boolean cutEnd) {
        if (text.isBlank()) {
            return text;
        }
        String top = null;
        try {
            ProcessRunner.Separate r = git.run(true, List.of("rev-parse", "--show-prefix"));
            if (!r.timedOut()) {
                // 128: no repository, so a name can only be the workspace's.
                top = r.exitCode() == 0 ? r.text().strip() : r.exitCode() == 128 ? "" : null;
            }
        } catch (OperationException e) {
            // Out of time: without the workspace's place no name can be told.
        }
        String at = top;
        NameChecks checks = new NameChecks(p -> hides(p, at), git.deadline(), at == null ? 0 : NameChecks.MAX_LOOKS);
        String all = text.lines().map(l -> l + "\n").collect(java.util.stream.Collectors.joining());
        if (cutEnd && !text.endsWith("\n")) {
            all = all.substring(0, all.length() - 1);
        }
        return checks.lines(
                all, cutStart, cutEnd, l -> !checks.fits(l) || GitOutputFilter.mentions(l, checks) ? HIDDEN_LINE : l);
    }

    /** git's messages name a path from the repository's top, from the workspace or as an absolute one. */
    private boolean hides(String path, String top) {
        if (path.startsWith("/")) {
            try {
                return GitOutputFilter.hides(Path.of(path), root, hidden);
            } catch (java.nio.file.InvalidPathException e) {
                return true;
            }
        }
        return hidden.test(path)
                || !top.isEmpty()
                        && path.startsWith(top)
                        && !path.equals(top)
                        && hidden.test(path.substring(top.length()));
    }

    /** What stands for a line of git's that names a hidden file. */
    static final String HIDDEN_LINE = "(a line about a file hidden from the agent)";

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
        if (!s.changed().isEmpty()) {
            b.append("Not restored: ")
                    .append(names(s.changed()))
                    .append(
                            " (someone else, perhaps the user, changed it in this turn after an edit of yours; /undo has no"
                                    + " copy of that). Ask the user, or restore it in a later turn.\n");
        }
        if (!s.links().isEmpty()) {
            b.append("/undo doesn't remove ").append(names(s.links())).append(", which came back as a link.\n");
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

    /** A name with none of the characters the questions use around names; any other is shown in double quotes. */
    private static final java.util.regex.Pattern PLAIN = java.util.regex.Pattern.compile("[^\\s\"'\\\\(),;:]+");

    private static String joined(List<String> files, String between) {
        List<String> some = files.stream()
                .limit(NAMES)
                .map(f -> {
                    String c = clean(f, NAME_CHARS);
                    return PLAIN.matcher(f).matches() ? c : "\"" + c + "\"";
                })
                .toList();
        return String.join(between, some) + (files.size() > NAMES ? " and " + (files.size() - NAMES) + " more" : "");
    }

    /**
     * Text the model chose, fit for a question: one line, at most {@code max} characters, with line breaks, escape codes and
     * characters that reorder or hide text written out, and a double quote or backslash escaped, so none of it can pass for
     * part of the question around it.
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
                case '"' -> "\\\"";
                case '\\' -> "\\\\";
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
