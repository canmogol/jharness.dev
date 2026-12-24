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
 * path only, so they name no file that is hidden from the agent.
 */
final class GitClosing {

    /** How the repository is read once git has ended. Nothing here throws for an answer that didn't come. */
    interface Repository {

        Head head();

        /** Where git's lock on the index is, when one is there. */
        Optional<Path> lock();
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

    private static final String LOOK = "look at api.git({op: \"status\"}) before you go on.";

    private final String op;
    private final Duration time;
    private final Repository repository;

    private boolean writes;
    private String branch;
    private boolean fromElsewhere;
    private String commit;
    private Head before;
    private String done;
    private int count;
    private Path folder;
    private String folderShown;
    private String note = "";
    private Head after;

    GitClosing(String op, Duration time, Repository repository) {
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
        branch = name;
        fromElsewhere = elsewhere;
    }

    /** A step that moves HEAD, and its branch, to this commit, once all files are changed. */
    void movesTo(String hash) {
        writes = true;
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

    /** So many more files are done for certain. */
    void did(int files) {
        count += files;
    }

    /** A clone into this folder, which isn't there yet. */
    void clones(Path target, String shown) {
        folder = target;
        folderShown = GitWorkFiles.clean(shown, 300);
    }

    /** A sentence to add, about what the call knows. */
    void add(String sentence) {
        note += (note.isEmpty() ? "" : " ") + sentence;
    }

    // ---------------------------------------------------------------------------------------------------------------
    // what became of it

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

    /** The lines for this result, each with its line break; empty when there is nothing to say. */
    String lines(ProcessResult r) {
        StringBuilder b = new StringBuilder();
        if (r.timedOut()) {
            b.append("Time ran out (").append(time.toMillis()).append(" ms), so git was stopped.");
            String what = state();
            if (!what.isEmpty()) {
                b.append(' ').append(what);
            }
        } else if (writes && killed(r) || r.exitCode() != 0 && fromElsewhere && head().on(branch)) {
            // Ended from outside, perhaps when its work was done.
            b.append(state());
        }
        if (!note.isEmpty()) {
            b.append(b.isEmpty() ? "" : " ").append(note);
        }
        if (!b.isEmpty()) {
            b.append('\n');
        }
        if (writes && r.exitCode() != 0) {
            repository
                    .lock()
                    .ifPresent(
                            l -> b.append(GitWorkFiles.clean(l.toString(), 4096))
                                    .append(
                                            " is there: another git is running, or one that was stopped left it. Git can't change files or"
                                                    + " commit until it is gone. JHarness doesn't delete it; the user may, once no git runs.\n"));
        }
        return b.toString();
    }

    /** Whether a signal ended git, which then had no say: exit code 128 + N. git itself uses 129, for wrong arguments. */
    static boolean killed(ProcessResult r) {
        return r.exitCode() > 129;
    }

    private String state() {
        return switch (op) {
            case "switch" -> writes ? moved("the switch was made") : "";
            case "pull" -> writes ? moved("the pull is done") : "Nothing was merged.";
            case "commit" -> {
                if (before == null) {
                    yield "";
                }
                yield committed()
                        ? "The commit was made: " + brief(head().commit()) + "."
                        : before.known() && head().known()
                                ? "No commit was made."
                                : "Whether the commit was made couldn't be read: look at api.git({op: \"log\"}) before you"
                                        + " commit again.";
            }
            case "add", "restore" ->
                done == null
                        ? ""
                        : GitWorkFiles.count(count, "file") + (count == 1 ? " was " : " were ") + done
                                + " for certain, and more may be: " + LOOK;
            case "push" -> "The remote may have taken the push: fetch before you push again.";
            case "clone" ->
                Files.exists(folder, LinkOption.NOFOLLOW_LINKS)
                        ? folderShown
                                + " is there and may be unfinished: ask the user to delete it before you clone again."
                        : folderShown + " isn't there: nothing was cloned.";
            default -> "";
        };
    }

    /** git moves HEAD last, so when it is where it should be, all is done. */
    private String moved(String so) {
        Head h = head();
        if (!h.known()) {
            return "Where HEAD is couldn't be read, and files may be half changed: " + LOOK;
        }
        boolean there = branch != null ? h.on(branch) : h.at(commit);
        return "HEAD is " + h.shown() + (there ? ", so " + so + "." : ", and files may be half changed: " + LOOK);
    }

    static String brief(String hash) {
        return hash.substring(0, Math.min(12, hash.length()));
    }
}
