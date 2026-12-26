package dev.jharness.process;

import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Optional;

/**
 * Spec 232: the lines that end the output of a git call that ran out of time, or of a write that failed: what the call did
 * and left. {@link GitOperations} notes here what the call is about to do; what became of it is then read from the
 * repository, never told from how git ended. The lines hold counts, branches, commits, the clone's folder and the lock's
 * path only. That path can hold the name of a working tree or of a repository in this one, so the agent gets it only when it
 * names nothing hidden.
 */
final class GitClosing {

    /** How the repository is read once git has ended. Nothing here throws for an answer that didn't come. */
    interface Repository {

        Head head();

        /** Where git's lock on the index is, when one is there. */
        Optional<Path> lock();

        /** What there is of a clone in this folder, which exists. */
        Clone clone(Path folder);
    }

    /** How far a clone has got. */
    enum Clone {
        /** All its commits and files are there. */
        COMPLETE,
        /** Its commits are there, but git writes the index once every file is, and there is none. */
        NO_FILES,
        /** A repository whose HEAD has no commit: git didn't get that far, or the remote has none. */
        NO_COMMIT,
        /** No repository yet. */
        UNFINISHED,
        UNKNOWN
    }

    /**
     * Where HEAD is.
     *
     * @param known false when git gave no answer; the rest is null then
     * @param ref the full name of the current branch, or null when HEAD is a commit of its own
     * @param commit the current commit, or null when there is none yet
     */
    record Head(boolean known, String ref, String commit) {

        static final Head UNKNOWN = new Head(false, null, null);

        boolean on(String branch) {
            return known && ("refs/heads/" + branch).equals(ref);
        }

        boolean at(String hash) {
            return known && java.util.Objects.equals(hash, commit);
        }

        private String shown() {
            if (ref == null) {
                return "at " + brief(commit);
            }
            String name = ref.startsWith("refs/heads/") ? ref.substring("refs/heads/".length()) : ref;
            return "on " + GitWorkFiles.clean(name, 300);
        }
    }

    /** Who reads the lines: the agent has {@code api.git}, the user git itself. */
    private boolean forUser;

    private String look(String at, String before) {
        return "look at " + (forUser ? "git " + at : "api.git({op: \"" + at + "\"})") + " before you " + before + ".";
    }

    private String lookAtStatus() {
        return look("status", "go on");
    }

    private final String op;
    private Duration time;
    private Repository repository;

    private boolean writes;
    /** Whether git was started on the step noted last, which changes something. */
    private boolean begun;

    private String branch;
    private boolean fromElsewhere;
    private boolean makes;
    private String commit;
    private Head before;
    private String done;
    private int count;
    private Path folder;
    private String folderShown;
    private String note = "";
    /** The address of the remote the call goes to, once it does. */
    private String address;
    /** Whether a pull's fetch was started, which moves the remote's branches as they come. */
    private boolean fetching;

    private java.util.function.Supplier<String> stands;
    /** For a restore whose files were saved: how many differ from their copies, or -1; of how many; how many had none. */
    private int changed = -1;

    private int saved;
    private int unsaved;
    private Head after;
    private Clone cloned;

    /** Whether a path names a file that is hidden from the agent. */
    private final java.util.function.Predicate<Path> hidden;

    GitClosing(String op, Duration time, Repository repository, java.util.function.Predicate<Path> hidden) {
        this.hidden = hidden;
        this.op = op;
        this.time = time;
        this.repository = repository;
    }

    // ---------------------------------------------------------------------------------------------------------------
    // what the call is about to do

    /**
     * A step that moves HEAD to this branch, once all files are changed.
     *
     * @param elsewhere whether HEAD is known to be elsewhere now
     */
    void switchesTo(String name, boolean elsewhere) {
        writes = true;
        begun = false;
        branch = name;
        fromElsewhere = elsewhere;
    }

    /** A step that makes this branch at the current commit and moves HEAD to it; it changes no file. */
    void makesBranch(String name) {
        switchesTo(name, false);
        makes = true;
    }

    /** A step that moves HEAD, and its branch, to this commit, once all files are changed. */
    void movesTo(String hash) {
        writes = true;
        begun = false;
        commit = hash;
    }

    /** A commit on top of this. */
    void commitsOn(Head head) {
        writes = true;
        before = head;
    }

    /** Steps that each stage, unstage or restore some files: {@code word} is "staged", "unstaged" or "restored". */
    void changesFiles(String word) {
        writes = true;
        done = word;
    }

    /** A command that takes git's lock on the index, though it changes nothing yet, such as an add's dry run. */
    void locksIndex() {
        writes = true;
    }

    /**
     * git starts on the step noted last. An interrupt that came before keeps it from starting, so that nothing is changed.
     */
    void begins() {
        Interrupted.check("git " + op);
        begun = true;
    }

    /** A pull goes to the remote, before it merges anything. */
    void fetches() {
        Interrupted.check("git " + op);
        fetching = true;
    }

    /** What to say of a call that is stopped from here on, whether or not its next step has begun. */
    void standsAs(java.util.function.Supplier<String> what) {
        stands = what;
    }

    /** What a restore left: of {@code of} saved files so many changed, and {@code without} more were never saved. */
    void restored(int files, int of, int without) {
        changed = files;
        saved = of;
        unsaved = without;
    }

    /** The time of the step that comes now, when it isn't the call's own. */
    void gets(Duration limit) {
        time = limit;
    }

    /** The longest time a step of this call got so far. */
    Duration time() {
        return time;
    }

    /** So many more files are done for certain. */
    void did(int files) {
        count += files;
    }

    /** A clone into this folder, which isn't there yet. */
    void clones(Path target, String shown) {
        folder = target;
        folderShown = GitWorkFiles.clean(shown, 300);
    }

    /** The call goes to the remote at this address. */
    void goesTo(String url) {
        address = url;
    }

    /** Null when the call hasn't gone to a remote. */
    String address() {
        return address;
    }

    /** Whether the call's words are what git printed on its way to the remote, not of a step after that. */
    boolean remotesWords() {
        return address != null && !writes;
    }

    /** The folder a clone makes; null for another call. */
    Path cloneFolder() {
        return folder;
    }

    /** A sentence to add, about what the call knows. */
    void add(String sentence) {
        note += (note.isEmpty() ? "" : " ") + sentence;
    }

    // ---------------------------------------------------------------------------------------------------------------
    // what became of it

    /**
     * What a call left that the user stopped, once git has ended.
     *
     * @param now reads the repository
     */
    GitOperations.Left stopped(Repository now) {
        repository = now;
        if (stands != null) {
            String said = stands.get();
            stands = () -> said;
        }
        String agent = left();
        if (agent.isEmpty() && !begun && CHANGING.contains(op)) {
            agent = "Nothing was changed.";
        }
        forUser = true;
        String user = left();
        return new GitOperations.Left(op, true, begun && changesFiles(), user, agent);
    }

    private static final String ONLY_FETCHED = "Nothing was merged; the fetch may have updated the remote's branches.";

    private static final java.util.Set<String> CHANGING =
            java.util.Set.of("switch", "pull", "restore", "add", "commit", "push", "clone");

    private String left() {
        StringBuilder b = new StringBuilder();
        if (begun) {
            b.append(state());
        } else if (fetching) {
            b.append(ONLY_FETCHED);
        }
        if (stands != null) {
            b.append(b.isEmpty() ? "" : " ").append(stands.get());
        }
        if (begun && writes) {
            lockLine().ifPresent(l -> b.append(b.isEmpty() ? "" : " ").append(l));
        }
        return b.toString();
    }

    /** Whether the step changes files that {@code /undo} has no copy of. */
    private boolean changesFiles() {
        return switch (op) {
            case "switch" -> !makes;
            case "pull" -> writes;
            case "clone" -> true;
            case "restore" -> "restored".equals(done) && (changed < 0 || unsaved > 0);
            default -> false;
        };
    }

    /** What a call that ended by itself may have done to files that {@code /undo} has no copy of. */
    GitOperations.Left ended(ProcessResult r) {
        boolean none = op.equals("restore")
                ? false
                : r.exitCode() == 0
                        ? THERE_ALREADY.matcher(firstLine(r.full())).lookingAt()
                        : !r.timedOut() && !killed(r) && !inDoubt(r);
        return new GitOperations.Left(op, false, begun && changesFiles() && !none, "", "");
    }

    private static final java.util.regex.Pattern THERE_ALREADY =
            java.util.regex.Pattern.compile("Already (?:on '|up to date\\.)");

    /** The same for a call that gave no result of git's. */
    GitOperations.Left failed() {
        return new GitOperations.Left(op, false, begun && changesFiles(), "", "");
    }

    /** Where HEAD is now that git has ended; read once, so that all that is done and said of it agrees. */
    Head head() {
        if (after == null) {
            after = repository.head();
        }
        return after;
    }

    /** Whether there is a commit that wasn't there before. */
    boolean committed() {
        return before != null
                && before.known()
                && head().known()
                && head().commit() != null
                && !head().at(before.commit());
    }

    /**
     * The lines for this result, each with its line break; empty when there is nothing to say.
     *
     * @param r git's own result, with nothing replaced
     */
    String lines(ProcessResult r) {
        StringBuilder b = new StringBuilder();
        if (r.timedOut()) {
            b.append("Time ran out (").append(time.toMillis()).append(" ms), so git was stopped.");
            String what = state();
            if (!what.isEmpty()) {
                b.append(' ').append(what);
            }
        } else if (writes && killed(r) || inDoubt(r) || r.exitCode() != 0 && fromElsewhere && head().on(branch)) {
            // It failed on its way, or was ended from outside, perhaps when its work was done.
            b.append(state());
        }
        if (!note.isEmpty()) {
            b.append(b.isEmpty() ? "" : " ").append(note);
        }
        if (!b.isEmpty()) {
            b.append('\n');
        }
        if (writes && r.exitCode() != 0) {
            lockLine().ifPresent(l -> b.append(l).append('\n'));
        }
        return b.toString();
    }

    private Optional<String> lockLine() {
        return repository
                .lock()
                .map(l -> (forUser || !hidden.test(l) ? GitWorkFiles.clean(l.toString(), 4096) : "A lock file of git's")
                        + " is there: another git is running, or one that was stopped left it. Git can't change files or"
                        + " commit until it is gone. JHarness doesn't delete it; "
                        + (forUser ? "you may, once no git runs." : "the user may, once no git runs."));
    }

    /**
     * Whether a signal ended git, which then had no say: exit code 128 + N, N up to 64. git itself uses 129, for wrong
     * arguments, and 255, for an ordinary error.
     */
    static boolean killed(ProcessResult r) {
        return r.exitCode() > 129 && r.exitCode() <= 128 + 64;
    }

    /**
     * How git's output begins when it refuses a switch or merge before it changes any file. Its messages are in English here
     * (LC_ALL). Only its first line counts, after the hints and the line on what a merge is about to do: git prints file names
     * as they are, so what follows may be part of one. A first line of another kind, a warning too, may hold one itself.
     */
    private static final java.util.regex.Pattern REFUSED = java.util.regex.Pattern.compile("(?:"
            // Files that would be lost, or are in conflict.
            + "error: Your local changes to the following files would be overwritten by "
            + "|error: The following untracked working tree files would be (?:overwritten|removed) by "
            + "|error: Updating the following directories would lose untracked files in them:"
            + "|error: Refusing to remove the current working directory:"
            + "|error: you need to resolve your current index first"
            + "|error: Merging is not possible because you have unmerged files"
            // A merge, rebase or another command that isn't finished.
            + "|fatal: cannot switch branch (?:while|in the middle of) "
            + "|fatal: You have not concluded your "
            // No such branch, or one that can't be had.
            + "|fatal: Not possible to fast-forward, aborting"
            + "|fatal: refusing to merge unrelated histories"
            + "|fatal: invalid reference: "
            + "|fatal: a branch is expected, got "
            + "|fatal: '[^']*' is already (?:used by worktree|checked out) at "
            // git locks the index first of all.
            + "|(?:error|fatal): Unable to create '[^']*/index\\.lock': )");

    /**
     * Whether a switch or merge failed in a way that may have changed files. A switch ends with 1 only when it refuses,
     * before it changes any; a merge does so for a file it couldn't replace too, and only what it says tells the two apart.
     *
     * @param r git's own result, with nothing replaced or added
     */
    boolean inDoubt(ProcessResult r) {
        if (r.timedOut() || r.exitCode() == 0 || branch == null && commit == null) {
            return false;
        }
        if (killed(r)) {
            return true;
        }
        if (makes || branch != null && r.exitCode() == 1) {
            return false;
        }
        return !REFUSED.matcher(firstLine(r.full())).lookingAt();
    }

    private static final java.util.regex.Pattern MERGING =
            java.util.regex.Pattern.compile("Updating [0-9a-f]+\\.\\.[0-9a-f]+");

    /** git's first line that is neither a hint nor what a merge is about to do; empty when there is none. */
    private static String firstLine(String text) {
        int at = 0;
        while (at < text.length()) {
            int end = text.indexOf('\n', at);
            String line = text.substring(at, end < 0 ? text.length() : end);
            if (!line.startsWith("hint:") && !MERGING.matcher(line).matches()) {
                return line;
            }
            at = end < 0 ? text.length() : end + 1;
        }
        return "";
    }

    private String state() {
        return switch (op) {
            case "switch" -> writes ? moved("the switch was made") : "";
            case "pull" -> writes ? moved("the pull is done") : ONLY_FETCHED;
            case "commit" -> {
                if (before == null) {
                    yield "";
                }
                yield committed()
                        ? "The commit was made: " + brief(head().commit()) + "."
                        : before.known() && head().known()
                                ? "No commit was made."
                                : "Whether the commit was made couldn't be read: " + look("log", "commit again");
            }
            case "add", "restore" ->
                done == null
                        ? ""
                        : changed >= 0 && unsaved == 0
                                ? restored()
                                : GitWorkFiles.count(Math.max(count, changed), "file")
                                        + (Math.max(count, changed) == 1 ? " was " : " were ") + done
                                        + " for certain, and more may be: " + lookAtStatus();
            case "push" -> "The remote may have taken the push: fetch before you push again.";
            case "clone" ->
                folderShown
                        + (Files.exists(folder, LinkOption.NOFOLLOW_LINKS)
                                ? cloned()
                                : " isn't there: nothing was cloned.");
            default -> "";
        };
    }

    /** For the user nothing: these files count as the turn's changes, which are named and which {@code /undo} reverts. */
    private String restored() {
        if (forUser) {
            return "";
        }
        return changed == 0
                ? "No file was restored."
                : changed + " of " + GitWorkFiles.count(saved, "file") + (changed == 1 ? " was" : " were")
                        + " restored, perhaps not all in full: " + lookAtStatus();
    }

    private String cloned() {
        if (cloned == null) {
            cloned = repository.clone(folder);
        }
        if (forUser) {
            return switch (cloned) {
                case COMPLETE -> " is there and complete, so the clone was made.";
                case NO_FILES ->
                    " is there with its commits, but not all its files are checked out: git reset --hard in it does that.";
                case NO_COMMIT -> " is there without a commit, so it is unfinished, or the remote is empty.";
                case UNFINISHED -> " is there and unfinished: delete it before it is cloned again.";
                case UNKNOWN -> " is there; it may be complete or unfinished.";
            };
        }
        return switch (cloned) {
            case COMPLETE -> " is there and complete, so the clone was made.";
            // api.git works on the workspace's own repository only.
            case NO_FILES ->
                " is there with its commits, but not all its files are checked out: ask the user to run"
                        + " git reset --hard in it.";
            case NO_COMMIT ->
                " is there without a commit, so it is unfinished, or the remote is empty: ask the user to look, and to"
                        + " delete it before you clone again.";
            case UNFINISHED -> " is there and unfinished: ask the user to delete it before you clone again.";
            case UNKNOWN -> " is there; it may be complete or unfinished: ask the user to look before you clone again.";
        };
    }

    /** git moves HEAD last, so when it is where it should be, all is done. */
    private String moved(String so) {
        Head h = head();
        if (!h.known()) {
            return "Where HEAD is couldn't be read, and files may be half changed: " + lookAtStatus();
        }
        boolean there = branch != null ? h.on(branch) : h.at(commit);
        return "HEAD is " + h.shown()
                + (there ? ", so " + so + "." : ", and files may be half changed: " + lookAtStatus());
    }

    static String brief(String hash) {
        return hash.substring(0, Math.min(12, hash.length()));
    }
}
