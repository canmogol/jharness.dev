package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;
import org.junit.jupiter.api.Test;

/**
 * Spec 216 (D-250): {@link GitOutputFilter} against git output written here, for what real git rarely prints: output cut
 * short, a hidden file that changes between the listing and the output, an exclusion git doesn't match, git's own
 * messages on its error stream.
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

    /** A fake git: the repository at {@code /ws}, every rev one commit, and listings that leave out what they exclude. */
    private GitOutputFilter filter(Function<List<String>, ProcessRunner.Separate> answer) {
        return new GitOutputFilter(
                (literal, args) -> {
                    calls.add(args);
                    if (args.getFirst().equals("rev-parse") && args.contains("--show-toplevel")) {
                        return ok("/ws\n\n");
                    }
                    if (args.getFirst().equals("rev-parse") && args.contains("--verify")) {
                        return ok(HASH + "\n");
                    }
                    if (args.getFirst().equals("cat-file")) {
                        return ok("commit\n");
                    }
                    ProcessRunner.Separate r = answer.apply(args);
                    if (!args.contains("--name-only")) {
                        return r;
                    }
                    String text = new String(r.stdout(), StandardCharsets.ISO_8859_1);
                    StringBuilder kept = new StringBuilder();
                    String[] tok = text.split("\0", -1);
                    for (int i = 0; i < tok.length - 1; i++) {
                        String utf = new String(tok[i].getBytes(StandardCharsets.ISO_8859_1), StandardCharsets.UTF_8);
                        if (!args.contains(":(top,literal,exclude)" + utf)) {
                            kept.append(tok[i]).append('\0');
                        }
                    }
                    if (!tok[tok.length - 1].isEmpty()) {
                        kept.append(tok[tok.length - 1]);
                    }
                    return new ProcessRunner.Separate(
                            r.exitCode(),
                            kept.toString().getBytes(StandardCharsets.ISO_8859_1),
                            r.stdoutCut(),
                            r.stderr(),
                            r.timedOut(),
                            1);
                },
                GitOutputFilterTest::hidden,
                ROOT,
                1000);
    }

    static ProcessRunner.Separate ok(String out) {
        return new ProcessRunner.Separate(0, out.getBytes(StandardCharsets.UTF_8), false, "", false, 1);
    }

    static ProcessRunner.Separate ok(String out, String err) {
        return new ProcessRunner.Separate(0, out.getBytes(StandardCharsets.UTF_8), false, err, false, 1);
    }

    static ProcessRunner.Separate bytes(byte[] out) {
        return new ProcessRunner.Separate(0, out, false, "", false, 1);
    }

    static ProcessRunner.Separate cut(String out) {
        return new ProcessRunner.Separate(0, out.getBytes(StandardCharsets.UTF_8), true, "", false, 1);
    }

    static ProcessRunner.Separate failedWith(String err) {
        return new ProcessRunner.Separate(128, new byte[0], false, err, false, 1);
    }

    private static final List<String> DIFF = List.of("diff", "--no-color", "--no-ext-diff");

    private static List<String> withRev(String rev) {
        List<String> a = new ArrayList<>(DIFF);
        a.add(rev);
        return a;
    }

    @Test
    void hiddenPathsAreLeftOutAndTheOutputIsGitsOwn() {
        ProcessResult r = filter(a -> a.contains("--name-only") ? ok(".env\0a.txt\0") : ok("patch\n", "warning: x"))
                .diff(withRev("HEAD~1..HEAD"), "HEAD~1..HEAD");
        assertEquals("patch\n", r.output());
        List<String> out = calls.getLast();
        assertTrue(out.contains(":(top,literal,exclude).env"), out.toString());
        assertFalse(out.contains(":(top,literal,exclude)a.txt"), out.toString());
    }

    @Test
    void aListingCutShortIsRefused() {
        GitOutputFilter f = filter(a -> cut("a.txt\0b.txt\0c.t"));
        assertThrows(OperationException.class, () -> f.diff(DIFF, null));
        assertThrows(OperationException.class, () -> f.show(List.of("show", "HEAD~1..HEAD"), "HEAD~1..HEAD"));
        assertTrue(calls.stream().noneMatch(c -> c.equals(DIFF)), "the diff never ran");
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
                return ok(listings[0]++ == 0 ? "a.txt\0" : "b.key\0a.txt\0");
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

    /**
     * Review F1 of round 2: every whole token is checked; a hidden name with a line break and ": " in it (git stores any
     * bytes) refuses the call, and so does a hidden name that isn't UTF-8.
     */
    @Test
    void everyWholeTokenIsChecked() {
        byte[] odd = "vault/\u00ff: \nx\0a.txt\0".getBytes(StandardCharsets.ISO_8859_1);
        GitOutputFilter f = new GitOutputFilter(
                (literal, args) -> {
                    calls.add(args);
                    if (args.contains("--show-toplevel")) {
                        return ok("/ws\n\n");
                    }
                    if (args.getFirst().equals("rev-parse")) {
                        return ok(HASH + "\n");
                    }
                    return args.contains("--name-only") ? bytes(odd) : ok("+SECRET");
                },
                p -> p.startsWith("vault/"),
                ROOT,
                1000);
        assertThrows(OperationException.class, () -> f.diff(withRev("HEAD~1..HEAD"), "HEAD~1..HEAD"));
        assertTrue(calls.stream().noneMatch(c -> c.getFirst().equals("diff") && !c.contains("--name-only")));
        byte[] newline = "vault/x: \ny\0a.txt\0".getBytes(StandardCharsets.UTF_8);
        GitOutputFilter h = new GitOutputFilter(
                (literal, args) -> {
                    if (args.contains("--show-toplevel")) {
                        return ok("/ws\n\n");
                    }
                    if (args.getFirst().equals("rev-parse")) {
                        return ok(HASH + "\n");
                    }
                    // Git doesn't match the exclusion: the check listing still names it.
                    return args.contains("--name-only") ? bytes(newline) : ok("+SECRET");
                },
                p -> p.startsWith("vault/"),
                ROOT,
                1000);
        assertThrows(OperationException.class, () -> h.diff(withRev("HEAD~1..HEAD"), "HEAD~1..HEAD"));
    }

    /** Review F2 of round 2: no line of patch or file text is dropped, whatever it says; git's messages go to stderr. */
    @Test
    void patchAndFileTextIsNeverEdited() {
        String patch = "+require('dotenv').config({ path: '.env' })\n"
                + "+env_file: \".env\"\n"
                + ".env: .env.example\n"
                + "    fix: load '.env' first\n";
        ProcessResult r = filter(a ->
                        a.contains("--name-only") ? ok("app.js\0") : ok(patch, ".netrc: Operation not permitted\n"))
                .diff(withRev("HEAD~1..HEAD"), "HEAD~1..HEAD");
        assertEquals(patch, r.output());
        assertEquals(patch, r.full());
    }

    /** Review (a) of round 2: a listing or output that fails is refused; git's message only if it names nothing hidden. */
    @Test
    void aFailedRunIsRefused() {
        OperationException e = assertThrows(
                OperationException.class,
                () -> filter(a -> failedWith("fatal: bad object .env")).diff(withRev("HEAD~1..HEAD"), "HEAD~1..HEAD"));
        assertFalse(e.getMessage().contains(".env"), e.getMessage());
        e = assertThrows(
                OperationException.class,
                () -> filter(a -> failedWith("fatal: something")).status(List.of("status", "--porcelain=v1")));
        assertTrue(e.getMessage().contains("fatal: something"), e.getMessage());
    }

    @Test
    void statusRendersGitsLinesWithoutHiddenEntries() {
        String z = "## main...origin/main [ahead 1]\0"
                + "?? new.txt\0"
                + "?? .env\0"
                + " M sub/a.key\0"
                + "R  renamed.txt\0.env\0"
                + "R  id.key\0notes.txt\0"
                + "C  copy.key\0orig.txt\0"
                + "RM both.txt\0was.txt\0"
                + "?? sp ace.txt\0"
                + "?? sub/\0";
        ProcessResult r = filter(a -> ok(z, "warning: could not open directory '.aws/'"))
                .status(List.of("status", "--porcelain=v1", "--branch"));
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
        assertThrows(
                OperationException.class,
                () -> filter(a -> ok("## main\0garbage\0")).status(List.of("status")));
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
        // Review F4 of round 2: from the bytes, so a name that isn't UTF-8 reads as git writes it.
        assertEquals("\"d\\377\"", GitOutputFilter.quote(new byte[] {'d', (byte) 0xff}));
        ProcessResult r = filter(a -> bytes("?? d\u00ff.txt\0".getBytes(StandardCharsets.ISO_8859_1)))
                .status(List.of("status"));
        assertEquals("?? \"d\\377.txt\"\n", r.output());
    }

    @Test
    void findsThePathColonOutsideReflogBraces() {
        assertEquals(4, GitOutputFilter.colon("HEAD:a"));
        assertEquals(8, GitOutputFilter.colon("HEAD@{0}:a"));
        assertEquals(-1, GitOutputFilter.colon("main@{10:00}"));
        assertEquals(0, GitOutputFilter.colon(":0:a"));
        assertThrows(OperationException.class, () -> filter(a -> ok("")).commits("HEAD:.env..HEAD"));
    }

    /** Review F4 of round 1: a rev is resolved once; every run of the call names the hashes, never the moving name. */
    @Test
    void revsAreResolvedOnceForEveryRun() {
        filter(a -> a.contains("--name-only") ? ok(".env\0a.txt\0") : ok("out"))
                .diff(withRev("main..HEAD"), "main..HEAD");
        filter(a -> a.contains("--name-only") ? ok(".env\0a.txt\0") : ok("out"))
                .show(List.of("show", "--format=medium", "main"), "main");
        for (List<String> c : calls) {
            if (c.getFirst().equals("diff") || c.getFirst().equals("show")) {
                assertFalse(
                        c.contains("main") || c.contains("main..HEAD") || c.contains("main^{commit}"), c.toString());
                assertTrue(c.stream().anyMatch(x -> x.startsWith(HASH)), c.toString());
            }
        }
        // Review F3 of round 2: the show listing takes every parent of a merge, whatever log.diffMerges says.
        assertTrue(calls.stream().anyMatch(c -> c.getFirst().equals("show") && c.contains("--diff-merges=separate")));
    }

    /** Review F2, F3 of round 1: git doesn't match an exclusion, so the check listing still names it: nothing runs. */
    @Test
    void anExclusionGitDoesntMatchRefusesTheOutput() {
        GitOutputFilter f = new GitOutputFilter(
                (literal, args) -> {
                    calls.add(args);
                    if (args.contains("--show-toplevel")) {
                        return ok("/ws\n\n");
                    }
                    if (args.getFirst().equals("rev-parse")) {
                        return ok(HASH + "\n");
                    }
                    if (args.contains("-t")) {
                        return ok("commit\n");
                    }
                    return args.contains("--name-only") ? ok("cafe\u0301/.env\0a.txt\0") : ok("+SECRET");
                },
                GitOutputFilterTest::hidden,
                ROOT,
                1000);
        assertThrows(OperationException.class, () -> f.show(List.of("show", "--format=medium", "HEAD"), "HEAD"));
        assertThrows(OperationException.class, () -> f.diff(withRev("HEAD~1..HEAD"), "HEAD~1..HEAD"));
        assertTrue(
                calls.stream()
                        .noneMatch(c -> !c.contains("--name-only")
                                && (c.getFirst().equals("diff") || c.getFirst().equals("show"))),
                "nothing printing ran");
    }

    /** Review F5 of round 1: the lines commit, switch and pull print about hidden files, and only those. */
    @Test
    void commitSwitchAndPullLinesNamingHiddenFilesAreFound() {
        GitOutputFilter f = filter(a -> ok(""));
        f.withoutHiddenNames(new ProcessResult(0, "", false, "", false, false, 1)); // finds the repository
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
                " src/{a.txt => .env} | 0",
                " .../deep/folder/notes.txt | 2 +-",
                " .../x.txt | Bin 0 -> 3 bytes")) {
            assertTrue(f.namesHiddenFile(line), line);
        }
        for (String line : List.of(
                "[main 1234abc] fix: load '.env' first",
                " create mode 100644 src/App.java",
                " rename a.txt => b.txt (100%)",
                "M\tsrc/App.java",
                " 2 files changed, 3 insertions(+)",
                "warning: \".env\" is odd")) {
            assertFalse(f.namesHiddenFile(line), line);
        }
        String text = "[main 1] m\n create mode 100644 .env\n create mode 100644 a.txt\n";
        ProcessResult r = f.withoutHiddenNames(new ProcessResult(0, text, false, text, false, false, 1));
        assertEquals("[main 1] m\n create mode 100644 a.txt\n", r.output());
    }

    private static ProcessResult failed(String text) {
        return new ProcessResult(1, text, false, text, false, false, 1);
    }

    /** Long text costs a bounded number of looks at the disk; its end, which the model gets, is checked first. */
    @Test
    void onlyCheckedLinesOfALongMessageAreShown() {
        java.util.concurrent.atomic.AtomicInteger looks = new java.util.concurrent.atomic.AtomicInteger();
        GitOutputFilter f = new GitOutputFilter(
                (literal, args) -> ok("/ws\n\n"),
                p -> {
                    looks.incrementAndGet();
                    return hidden(p);
                },
                ROOT,
                1000);
        StringBuilder text = new StringBuilder("remote: see .env\n");
        for (int i = 0; i < 20_000; i++) {
            text.append("remote: line w").append(i).append(" of many\n");
        }
        text.append("remote: at last .env\nremote: the end\n");
        ProcessResult r = f.withoutHiddenNames(failed(text.toString()));
        assertTrue(looks.get() <= 11_000, looks + " looks");
        assertFalse(r.full().contains(".env"), "no hidden name");
        assertTrue(r.output().endsWith(" of many\n(a line about a file hidden from the agent)\nremote: the end\n"));
        assertTrue(r.output().lines().findFirst().orElse("").contains("lines not shown"), "says so");
        String one = "remote: " + "x ".repeat(20_000) + ".env\nremote: after\n";
        ProcessResult l = f.withoutHiddenNames(failed(one));
        assertTrue(
                l.output().contains("1 line not shown") && l.output().endsWith("remote: after\n"), "a very long line");
        assertFalse(l.output().contains(".env"), "nor its end");
    }

    /** Esc interrupts the thread: no more looks at the disk. */
    @Test
    void anInterruptEndsTheCheck() {
        java.util.concurrent.atomic.AtomicInteger looks = new java.util.concurrent.atomic.AtomicInteger();
        GitOutputFilter f = new GitOutputFilter(
                (literal, args) -> ok("/ws\n\n"),
                p -> {
                    if (looks.incrementAndGet() == 10) {
                        Thread.currentThread().interrupt();
                    }
                    return hidden(p);
                },
                ROOT,
                1000);
        ProcessResult r;
        try {
            r = f.withoutHiddenNames(
                    failed("remote: .env\n" + "remote: a b c d\n".repeat(5) + "remote: " + "e f g ".repeat(50)));
        } finally {
            assertTrue(Thread.interrupted(), "the interrupt is kept");
        }
        assertEquals(10, looks.get());
        assertFalse(r.output().contains(".env"), r.output());
    }

    /** When git can't say where the workspace is in time, a name can't be told, so only lines that hold none are shown. */
    @Test
    void withoutTheRepositoryNothingUncheckedIsShown() {
        String text = "[main 1a2b3c4] m\n create mode 100644 .env\nremote: .env\n";
        for (boolean thrown : List.of(false, true)) {
            GitOutputFilter f = new GitOutputFilter(
                    (literal, args) -> {
                        if (thrown) {
                            throw new OperationException("git pull ran out of time");
                        }
                        return new ProcessRunner.Separate(137, new byte[0], false, "", true, 1);
                    },
                    GitOutputFilterTest::hidden,
                    ROOT,
                    1000);
            ProcessResult r = f.withoutHiddenNames(failed(text));
            assertFalse(r.output().contains(".env") || r.full().contains(".env"), r.output());
            assertTrue(r.output().startsWith("[main 1a2b3c4] m\n"), r.output());
        }
        GitOutputFilter outside = new GitOutputFilter(
                (literal, args) ->
                        new ProcessRunner.Separate(128, new byte[0], false, "fatal: not a git repository", false, 1),
                GitOutputFilterTest::hidden,
                ROOT,
                1000);
        assertEquals(
                "fatal: not a git repository\n(a line about a file hidden from the agent)\n",
                outside.withoutHiddenNames(failed("fatal: not a git repository\nerror: '.env'\n"))
                        .output());
    }

    /** The model gets the end of a long output, which can start inside a name. */
    @Test
    void aLineCutInTheMiddleIsNotShown() {
        GitOutputFilter f = filter(a -> ok(""));
        String full = "error: 'src/.env' is odd\nerror: b\n";
        String out = full.substring(full.indexOf("nv"));
        ProcessResult r = f.withoutHiddenNames(new ProcessResult(1, out, true, full, false, false, 1));
        assertFalse(r.output().contains("nv'"), r.output());
        assertTrue(r.output().endsWith("error: b\n"), r.output());
        String whole = full.substring(full.indexOf("error: b"));
        assertEquals(
                whole,
                f.withoutHiddenNames(new ProcessResult(1, whole, true, full, false, false, 1))
                        .output());
    }
}
