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

    /** Hidden: {@code .env} and {@code *.key} anywhere, as the deny list would have them. */
    static boolean hidden(String p) {
        String name = Path.of(p).getFileName().toString();
        return name.equals(".env") || name.endsWith(".key");
    }

    final List<List<String>> calls = new ArrayList<>();

    private GitOutputFilter filter(Function<List<String>, ProcessResult> answer) {
        return new GitOutputFilter(
                (literal, args) -> {
                    calls.add(args);
                    if (args.getFirst().equals("rev-parse") && args.contains("--show-toplevel")) {
                        return ok("/ws\n\n");
                    }
                    return answer.apply(args);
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

    @Test
    void aWarningGluedToAHiddenPathStillLeavesItOut() {
        ProcessResult r = filter(a -> a.contains("--name-only")
                        ? ok("warning: could not open directory 'x/': Permission denied\n.env\0a.txt\0")
                        : ok("patch"))
                .diff(DIFF, "HEAD~1..HEAD");
        assertEquals("patch", r.output());
        List<String> out = calls.getLast();
        assertTrue(out.contains(":(top,literal,exclude).env"), out.toString());
        assertFalse(out.contains(":(top,literal,exclude)a.txt"), out.toString());
    }

    @Test
    void aListingCutShortIsRefused() {
        GitOutputFilter f = filter(a -> cut("a.txt\0b.txt\0c.t"));
        assertThrows(OperationException.class, () -> f.diff(DIFF, null));
        assertThrows(OperationException.class, () -> f.show(List.of("show", "HEAD"), "HEAD~1..HEAD"));
        assertTrue(calls.stream().noneMatch(c -> c.size() == DIFF.size() && c.equals(DIFF)), "the diff never ran");
    }

    @Test
    void tooManyHiddenPathsAreRefused() {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i <= GitOutputFilter.MAX_EXCLUDED; i++) {
            b.append("k").append(i).append(".key\0");
        }
        assertThrows(
                OperationException.class, () -> filter(a -> ok(b.toString())).diff(DIFF, "HEAD~1..HEAD"));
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
        assertTrue(e.getMessage().contains("changed while git diff ran"), e.getMessage());
        // Two fixed commits can't change: no second listing.
        calls.clear();
        listings[0] = 0;
        filter(a -> a.contains("--name-only") ? ok("a.key\0") : ok("out")).diff(DIFF, "HEAD~1..HEAD");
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
}
