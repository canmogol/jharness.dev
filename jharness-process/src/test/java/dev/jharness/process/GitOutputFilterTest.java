package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;
import org.junit.jupiter.api.Test;

/**
 * Spec 216 (D-250): {@link GitOutputFilter} against git output written here, for what real git rarely prints: a warning
 * glued to a path, output cut short, a hidden file that changes between the listing and the output.
 */
class GitOutputFilterTest {

    static final Path ROOT = Path.of("/ws");

    static final String HASH = "a".repeat(40);

    /** Hidden: {@code .env} and {@code *.key} anywhere, as the deny list would have them, and {@code .jharness/}. */
    static boolean hidden(String p) {
        String name = Path.of(p).getFileName().toString();
        return name.equals(".env") || name.endsWith(".key") || p.startsWith(".jharness/");
    }

    final List<List<String>> calls = new ArrayList<>();

    private GitOutputFilter filter(Function<List<String>, ProcessResult> answer) {
        return new GitOutputFilter(
                (literal, args) -> {
                    calls.add(args);
                    if (args.getFirst().equals("rev-parse") && args.contains("--show-toplevel")) {
                        return ok("/ws\n\n");
                    }
                    if (args.getFirst().equals("rev-parse") && args.contains("--verify")) {
                        return ok(HASH + "\n");
                    }
                    ProcessResult r = answer.apply(args);
                    if (!args.contains("--name-only")) {
                        return r;
                    }
                    // Git leaves out what a call excludes.
                    StringBuilder kept = new StringBuilder();
                    String[] tok = r.full().split("\0", -1);
                    for (int i = 0; i < tok.length - 1; i++) {
                        String name = tok[i].substring(tok[i].lastIndexOf('\n') + 1);
                        if (!args.contains(":(top,literal,exclude)" + name)) {
                            kept.append(tok[i]).append('\0');
                        }
                    }
                    return new ProcessResult(
                            0, kept.toString(), r.truncated(), kept.toString(), r.fullTruncated(), false, 1);
                },
                GitOutputFilterTest::hidden,
                ROOT,
                1000);
    }

    static ProcessResult ok(String out) {
        return new ProcessResult(0, out, false, out, false, false, 1);
    }

    static ProcessResult cut(String out) {
        return new ProcessResult(0, out, true, out, true, false, 1);
    }

    private static final List<String> DIFF = List.of("diff", "--no-color", "--no-ext-diff");

    private static List<String> withRev(String rev) {
        List<String> a = new ArrayList<>(DIFF);
        a.add(rev);
        return a;
    }

    @Test
    void aWarningGluedToAHiddenPathStillLeavesItOut() {
        ProcessResult r = filter(a -> a.contains("--name-only")
                        ? ok("warning: could not open directory 'x/': Permission denied\n.env\0a.txt\0")
                        : ok("patch"))
                .diff(withRev("HEAD~1..HEAD"), "HEAD~1..HEAD");
        assertEquals("patch", r.output());
        List<String> out = calls.getLast();
        assertTrue(out.contains(":(top,literal,exclude).env"), out.toString());
        assertFalse(out.contains(":(top,literal,exclude)a.txt"), out.toString());
    }

    @Test
    void aListingCutShortIsRefused() {
        GitOutputFilter f = filter(a -> cut("a.txt\0b.txt\0c.t"));
        assertThrows(OperationException.class, () -> f.diff(DIFF, null));
        assertThrows(OperationException.class, () -> f.show(List.of("show", "HEAD~1..HEAD"), "HEAD~1..HEAD"));
        assertTrue(calls.stream().noneMatch(c -> c.size() == DIFF.size() && c.equals(DIFF)), "the diff never ran");
    }

    @Test
    void tooManyHiddenPathsAreRefused() {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i <= GitOutputFilter.MAX_EXCLUDED; i++) {
            b.append("k").append(i).append(".key\0");
        }
        assertThrows(
                OperationException.class,
                () -> filter(a -> ok(b.toString())).diff(withRev("HEAD~1..HEAD"), "HEAD~1..HEAD"));
    }

    @Test
    void aHiddenFileChangedWhileTheDiffRanFailsIt() {
        int[] listings = {0};
        GitOutputFilter f = filter(a -> {
            if (a.contains("--name-only")) {
                return ok(listings[0]++ == 0 ? "a.key\0a.txt\0" : "a.key\0b.key\0a.txt\0");
            }
            return ok("+SECRET of b.key");
        });
        OperationException e = assertThrows(OperationException.class, () -> f.diff(DIFF, null));
        assertTrue(e.getMessage().contains("changed while git ran"), e.getMessage());
        // Two fixed commits with nothing hidden can't change: no second listing.
        calls.clear();
        filter(a -> a.contains("--name-only") ? ok("a.txt\0") : ok("out"))
                .diff(withRev("HEAD~1..HEAD"), "HEAD~1..HEAD");
        assertEquals(1, calls.stream().filter(c -> c.contains("--name-only")).count());
    }

    @Test
    void statusRendersGitsLinesWithoutHiddenEntries() {
        String z = "## main...origin/main [ahead 1]\0"
                + "warning: x\n?? new.txt\0"
                + "?? .env\0"
                + " M sub/a.key\0"
                + "R  renamed.txt\0.env\0"
                + "R  id.key\0notes.txt\0"
                + "C  copy.key\0orig.txt\0"
                + "RM both.txt\0was.txt\0"
                + "?? sp ace.txt\0"
                + "?? sub/\0";
        ProcessResult r = filter(a -> ok(z)).status(List.of("status", "--porcelain=v1", "--branch"));
        assertEquals(
                "## main...origin/main [ahead 1]\n"
                        + "?? new.txt\n"
                        + "A  renamed.txt\n"
                        + "D  notes.txt\n"
                        + "RM was.txt -> both.txt\n"
                        + "?? \"sp ace.txt\"\n"
                        + "?? sub/\n",
                r.output());
        assertTrue(calls.getLast().contains("-z"), calls.getLast().toString());
    }

    @Test
    void aStatusCutShortDropsItsLastPartialEntry() {
        ProcessResult r = filter(a -> cut("## main\0?? a.txt\0?? .en")).status(List.of("status"));
        assertEquals("## main\n?? a.txt\n", r.full());
        assertTrue(r.truncated() && r.fullTruncated());
        ProcessResult moved = filter(a -> cut("## main\0R  new.txt\0")).status(List.of("status"));
        assertEquals("## main\n", moved.full());
    }

    @Test
    void quotesAsGitDoes() {
        assertEquals("a.txt", GitOutputFilter.quote("a.txt"));
        assertEquals("\"sp ace\"", GitOutputFilter.quote("sp ace"));
        assertEquals("\"t\\tb\\n\\\"q\\\"\\\\\"", GitOutputFilter.quote("t\tb\n\"q\"\\"));
        assertEquals("\"\\303\\274\"", GitOutputFilter.quote("ü"));
        assertEquals("\"\\001\"", GitOutputFilter.quote("\u0001"));
    }

    @Test
    void findsThePathColonOutsideReflogBraces() {
        assertEquals(4, GitOutputFilter.colon("HEAD:a"));
        assertEquals(8, GitOutputFilter.colon("HEAD@{0}:a"));
        assertEquals(-1, GitOutputFilter.colon("main@{10:00}"));
        assertEquals(0, GitOutputFilter.colon(":0:a"));
        assertThrows(OperationException.class, () -> filter(a -> ok("")).commits("HEAD:.env..HEAD"));
    }

    /** On macOS git is refused hidden files and names them in its own messages; those lines are dropped. */
    @Test
    void gitsMessagesNamingAHiddenPathAreDropped() {
        String out = "error: open(\".env\"): Operation not permitted\n"
                + "warning: could not open 'sub/a.key'\n"
                + ".env: Operation not permitted\n"
                + "sub/x.key: Operation not permitted\n"
                + "error: open(\"a.txt\"): Operation not permitted\n"
                + "diff --git a/a.txt b/a.txt\n"
                + "-.env: a line of a.txt\n";
        ProcessResult r =
                filter(a -> a.contains("--name-only") ? ok("a.txt\0") : ok(out)).diff(DIFF, null);
        assertEquals(
                "error: open(\"a.txt\"): Operation not permitted\ndiff --git a/a.txt b/a.txt\n-.env: a line of a.txt\n",
                r.output());
        assertEquals(r.output(), r.full());
    }

    /** Review F4: a rev is resolved once; every run of the call names the hashes, never the moving name. */
    @Test
    void revsAreResolvedOnceForEveryRun() {
        filter(a -> a.contains("--name-only") ? ok(".env\0a.txt\0") : ok("out"))
                .diff(withRev("main..HEAD"), "main..HEAD");
        filter(a -> a.contains("--name-only") ? ok(".env\0a.txt\0") : a.contains("-t") ? ok("commit\n") : ok("out"))
                .show(List.of("show", "--format=medium", "main"), "main");
        for (List<String> c : calls) {
            if (c.getFirst().equals("diff") || c.getFirst().equals("show")) {
                assertFalse(
                        c.contains("main") || c.contains("main..HEAD") || c.contains("main^{commit}"), c.toString());
                assertTrue(c.stream().anyMatch(x -> x.startsWith(HASH)), c.toString());
            }
        }
    }

    /**
     * Review F2, F3: git doesn't match an exclusion (a stored name that isn't UTF-8 decodes to U+FFFD here; macOS composes
     * a decomposed one), so the selection listed again still names the hidden path: the output is refused.
     */
    @Test
    void anExclusionGitDoesntMatchRefusesTheOutput() {
        GitOutputFilter f = new GitOutputFilter(
                (literal, args) -> {
                    if (args.getFirst().equals("rev-parse") && args.contains("--show-toplevel")) {
                        return ok("/ws\n\n");
                    }
                    if (args.getFirst().equals("rev-parse")) {
                        return ok(HASH + "\n");
                    }
                    if (args.contains("-t")) {
                        return ok("commit\n");
                    }
                    return args.contains("--name-only") ? ok("d\uFFFD/.env\0a.txt\0") : ok("+SECRET");
                },
                GitOutputFilterTest::hidden,
                ROOT,
                1000);
        OperationException e = assertThrows(
                OperationException.class, () -> f.show(List.of("show", "--format=medium", "HEAD"), "HEAD"));
        assertTrue(e.getMessage().contains("isn't UTF-8"), e.getMessage());
        assertThrows(OperationException.class, () -> f.diff(withRev("HEAD~1..HEAD"), "HEAD~1..HEAD"));
    }

    /** Review F5: the lines commit, switch and pull print about hidden files. */
    @Test
    void commitSwitchAndPullLinesNamingHiddenFilesAreFound() {
        GitOutputFilter f = filter(a -> ok(""));
        f.withoutHiddenNames(ok("")); // finds the repository
        for (String line : List.of(
                " create mode 100644 src/.env",
                " delete mode 100644 a.key",
                " mode change 100644 => 100755 bin/run.key",
                " rename src/{notes.txt => .env} (100%)",
                " rename .env => notes.txt (100%)",
                " copy a.txt => b.key (90%)",
                "M\t.env",
                "D\t\"sp ace.key\"",
                " src/.env | 2 +-",
                " src/{a.txt => .env} | 0")) {
            assertTrue(f.namesHiddenFile(line), line);
        }
        for (String line : List.of(
                "[main 1234abc] add things",
                " create mode 100644 src/App.java",
                " rename a.txt => b.txt (100%)",
                "M\tsrc/App.java",
                " 2 files changed, 3 insertions(+)")) {
            assertFalse(f.namesHiddenFile(line), line);
        }
        ProcessResult r = f.withoutHiddenNames(ok("[main 1] m\n create mode 100644 .env\n create mode 100644 a.txt\n"));
        assertEquals("[main 1] m\n create mode 100644 a.txt\n", r.output());
    }

    /** On macOS git's messages about refused files reach the listing's stream; they don't fail the check. */
    @Test
    void gitsMessagesInTheCheckListingAreNoHiddenPath() {
        ProcessResult r = filter(a -> a.contains("--name-only")
                        ? ok(".jharness/a.md: Operation not permitted\n.netrc: Operation not permitted\na.txt\0.env\0")
                        : ok("patch"))
                .diff(DIFF, null);
        assertEquals("patch", r.output());
    }
}
