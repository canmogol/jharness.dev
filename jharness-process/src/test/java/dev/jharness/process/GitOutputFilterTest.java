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
                " .../x.txt | Bin 0 -> 3 bytes",
                " \".../\\303\\251.txt\" | 2 +-")) {
            assertEquals("", f.withoutHiddenNames(failed(line + "\n")).output(), line);
        }
        for (String line : List.of(
                "[main 1234abc] fix: load '.env' first",
                " create mode 100644 src/App.java",
                " rename a.txt => b.txt (100%)",
                "M\tsrc/App.java",
                " 2 files changed, 3 insertions(+)")) {
            assertEquals(line + "\n", f.withoutHiddenNames(failed(line + "\n")).output());
        }
        // Not in one of the forms: replaced, not left out.
        assertEquals(
                "warning: " + STANDS + "\n",
                f.withoutHiddenNames(failed("warning: \".env\" is odd\n")).output());
        String text = "[main 1] m\n create mode 100644 .env\n create mode 100644 a.txt\n";
        ProcessResult r = f.withoutHiddenNames(new ProcessResult(0, text, false, text, false, false, 1));
        assertEquals("[main 1] m\n create mode 100644 a.txt\n", r.output());
    }

    private static ProcessResult failed(String text) {
        return new ProcessResult(1, text, false, text, false, false, 1);
    }

    /** Long text costs a bounded number of names; its end, which the model gets, is checked first. */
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
        for (int i = 0; i < 60_000; i++) {
            text.append("remote: line w").append(i).append(" of many\n");
        }
        text.append("remote: at last .env\nremote: the end\n");
        ProcessResult r = f.withoutHiddenNames(failed(text.toString()));
        assertTrue(looks.get() <= NameChecks.MAX_TRIES, looks + " names");
        assertFalse(r.full().contains(".env"), "no hidden name");
        assertTrue(r.output()
                .endsWith(" of many\nremote: (a line about a file hidden from the agent)\nremote: the end\n"));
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
                "fatal: not a git repository\nerror: (a line about a file hidden from the agent)\n",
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

    /** Hidden: {@link #hidden}, and these names wherever they stand, with all they hold, as the deny list has them. */
    static boolean widelyHidden(String p) {
        if (p.matches("/+")) {
            return false; // a name of backslashes only
        }
        return hidden(p)
                || java.util.stream.StreamSupport.stream(Path.of(p).spliterator(), false)
                        .anyMatch(n -> List.of("vault", "secrets", "my secret.txt", "clé.txt", MANY_WORDS)
                                .contains(n.toString()));
    }

    private static final String MANY_WORDS = "a" + " b".repeat(40) + ".txt";

    /** A filter whose repository is at {@code top}, with the workspace at {@code /ws} in it or the same. */
    private static GitOutputFilter wide(String top, String prefix) {
        return new GitOutputFilter(
                (literal, args) -> ok(top + "\n" + prefix + "\n"), GitOutputFilterTest::widelyHidden, ROOT, 30_000);
    }

    private static String said(String text) {
        return wide("/ws", "").withoutHiddenNames(failed(text)).output();
    }

    static final String STANDS = GitWorkFiles.HIDDEN_LINE;

    @Test
    void aNameIsRecognizedInEveryForm() {
        for (String line : List.of(
                "error: unable to read my secret.txt",
                "error: open(\"my secret.txt\"): Permission denied",
                "error: file 'sub/my secret.txt' is odd",
                "error: \"cl\\303\\251.txt\" is odd",
                "error: it \"is\" 5\" of \"cl\\303\\251.txt\"",
                "fatal: '" + MANY_WORDS + "' is odd",
                "remote: see .env\r",
                "remote: see .env        \rremote: done",
                "remote: done\rremote: see .env",
                "remote: \u001b[31m.env\u001b[0m is not allowed",
                "remote: \u001b[1;31mvault/x\u001b[m",
                "remote: .\u001b[1men\u001b[mv",
                "remote: do not push .env.",
                "remote: do not push .env!",
                "remote: did you mean .env?",
                "remote: `.env` is not allowed",
                "remote: [.env] <.env>",
                "remote: “.env”",
                "remote: https://ci.test/blob/main/.env#L3",
                "remote: path: config/.env:1",
                // Folders a path passes through.
                "error: vault/../x.cfg: bad",
                "error: sub/vault/../../x.cfg: bad",
                "fatal: bad config line 1 in file .git/../vault/../x",
                // git's folder for a repository or a working tree of another name.
                "fatal: Unable to create '/ws/.git/worktrees/a.key/index.lock': File exists.",
                "fatal: Unable to create '/ws/.git/worktrees/vault/index.lock': File exists.",
                "fatal: Unable to create '/ws/.git/modules/lib/worktrees/a.key/index.lock': File exists.",
                "fatal: Unable to create '/ws/.git/worktrees/w/modules/vault/index.lock': File exists.",
                "error: could not lock config file .git/modules/vault/config: File exists")) {
            String out = said(line + "\nerror: after\n");
            assertTrue(out.contains(STANDS), line + ": " + out);
            for (String name : List.of(".env", "vault", "secret", "303", "b b b", "a.key")) {
                assertFalse(out.contains(name), line + ": " + out);
            }
            assertTrue(out.endsWith("\nerror: after\n"), out);
        }
    }

    /** The lines of a commit that name a file exactly go without a word, in git's quotes and escapes too. */
    @Test
    void listedNamesAreReadAsGitQuotesThem() {
        for (String line : List.of(
                " create mode 100644 \"cl\\303\\251.txt\"",
                " delete mode 100644 my secret.txt",
                " rename \"cl\\303\\251.txt\" => b.txt (100%)",
                " rename a.txt => \"cl\\303\\251.txt\" (100%)",
                " rename \"cl\\303\\251.key\" => b.txt (100%)",
                " rename {vault => pub}/x.txt (100%)",
                " rename a => b/{c => vault}/x.txt (90%)",
                "M\t\"cl\\303\\251.txt\"")) {
            assertEquals("[main 1a2b3c4] m\n", said("[main 1a2b3c4] m\n" + line + "\n"), line);
        }
        String shown = " create mode 100644 \"\\303\\251.txt\"\n rename a.txt => b/vaults.txt (100%)\nM\tsecret\n";
        assertEquals(shown, said(shown));
    }

    /** Visible folders before {@code ..}, a visible working tree or module, and git's own files are named. */
    @Test
    void ordinaryPathsAreShown() {
        String text = "error: sub/../x.cfg: bad\n"
                + "fatal: Unable to create '/ws/.git/index.lock': File exists.\n"
                + "fatal: Unable to create '/ws/.git/worktrees/side/index.lock': File exists.\n"
                + "error: could not lock config file .git/config: File exists\n"
                + "error: could not lock config file .git/modules/lib/config: File exists\n"
                + "error: \"\\303\\251.txt\" is odd\n"
                + "remote: Resolving deltas: 50% (1/2)        \rremote: Resolving deltas: 100% (2/2), done.\n";
        assertEquals(text, said(text));
        // "config" is git's own file there, whatever the deny list says of such a name.
        assertEquals(java.util.Set.of("lib"), GitOutputFilter.filesNamed(".git/modules/lib/config"));
    }

    /** What stands for a line says whose word it was and how bad. */
    @Test
    void aHiddenLineKeepsItsLabel() {
        assertEquals(
                "fatal: " + STANDS + "\nerror: " + STANDS + "\nwarning: " + STANDS + "\nhint: " + STANDS + "\nremote: "
                        + STANDS + "\n" + STANDS + "\n\t(a file hidden from the agent)\n",
                said("fatal: .env\nerror: .env\nwarning: .env\nhint: .env\nremote: error: .env\nodd .env\n\t.env\n"));
    }

    /**
     * After {@code remote:} a server can write what git prints itself, so no form of git's counts there, nor after a
     * carriage return.
     */
    @Test
    void aServersTextIsCheckedWhateverItLooksLike() {
        for (String form : List.of(
                "[main 1a2b3c4] .env",
                "HEAD is now at 1a2b3c4 .env",
                "On branch .env",
                "branch 'x' .env",
                "Fast-forwarded .env",
                "From https://git.test/a .env",
                "To https://git.test/a .env",
                " * [new branch] x -> .env",
                " ! [rejected] x -> .env (fetch first)",
                "   1a2b3c4..5d6e7f8  x -> .env",
                " look .env here | 2 +-",
                " rename x .env y => z (100%)",
                "cannot lock ref 'refs/heads/x.key'")) {
            for (String before : List.of(
                    "remote: ",
                    "remote:",
                    "remote: \rremote: ",
                    "remote: ok\r",
                    "\r",
                    "remote: \u001b[K",
                    "remote: \u001b[0m\r\u001b[K",
                    "fatal: remote error: ")) {
                String out = said(before + form + "\n");
                assertFalse(out.contains(".env") || out.contains("x.key"), before + form + ": " + out);
                assertTrue(out.contains(STANDS), before + form + ": " + out);
            }
            // A server's error of several lines: only its first has a label.
            GitOutputFilter f = wide("/ws", "").remote("https://git.test/a/vault.git", null, true);
            String out = f.withoutHiddenNames(
                            failed("fatal: remote error: sorry\n" + form.replace("refs/heads/", "") + "\n"))
                    .output();
            assertFalse(out.contains(".env") || out.contains("x.key"), form + ": " + out);
        }
    }

    /** Branches are no files, but the reason a server gives for refusing one can name some. */
    @Test
    void refsAreShownAndTheReasonIsChecked() {
        String shown = " * [new branch]      vault -> origin/vault\n"
                + " + 1a2b3c4...5d6e7f8 vault -> origin/vault  (forced update)\n"
                + "   1a2b3c4..5d6e7f8  vault -> origin/vault\n"
                + " = [up to date]      vault -> origin/vault\n"
                + " - [deleted]         (none) -> origin/vault\n"
                + " * branch            vault -> FETCH_HEAD\n"
                + " ! [rejected]        vault -> vault (non-fast-forward)\n"
                + " ! [remote rejected] main -> main (pre-receive hook declined)\n"
                + " ! [remote rejected] vault -> vault (cannot lock ref 'refs/heads/vault': 'refs/heads/vault/x' exists)\n"
                + "error: some odd ref refs/heads/vault is there\n"
                + "error: cannot lock ref 'refs/remotes/origin/vault/x': 'refs/remotes/origin/vault' exists\n";
        assertEquals(shown, said(shown));
        shown += "branch 'vault' set up to track 'origin/vault'.\n"
                + "To https://git.test/a/vault.git\nFrom https://git.test/a/vault\n"
                + "error: failed to push some refs to 'https://git.test/a/vault.git'\n"
                + "fatal: unable to access 'https://git.test/a/vault.git/': The requested URL returned error: 403\n"
                + "remote:      https://git.test/a/vault/pull/new/feature\n";
        for (String url :
                List.of("https://git.test/a/vault.git", "https://git.test/a/vault", "https://git.test/a/vault/")) {
            GitOutputFilter f = wide("/ws", "").remote(url, null, true);
            assertEquals(shown, f.withoutHiddenNames(failed(shown)).output());
            // Only that address: a path after it, and one that begins like it, are checked.
            for (String other : List.of(
                    "https://git.test/a/vault/blob/main/.env",
                    "https://git.test/a/vault/vault/x",
                    "https://git.test/a/vault.key",
                    "https://git.test/a/vault.git.key",
                    "https://git.test/b/vault",
                    "https://other.test/a/vault")) {
                assertEquals(
                        "remote: " + STANDS + "\n",
                        f.withoutHiddenNames(failed("remote: " + other + "\n")).output());
            }
        }
        String out = said(" ! [remote rejected] main -> main (.env is forbidden)\n");
        assertTrue(out.startsWith(" ! [remote rejected] main -> main (") && !out.contains(".env"), out);
        for (String line : List.of(
                " * [new branch]      .env -> origin/x",
                " * [new branch]      x -> conf/.env",
                " * [new branch]      see .env",
                "branch '.env' set up to track 'origin/x'.")) {
            out = wide("/ws", "")
                    .remote("https://git.test/a", null, true)
                    .withoutHiddenNames(failed(line + "\n"))
                    .output();
            assertEquals(STANDS + "\n", out, "no ref: " + line);
        }
        out = said("error: refs/heads/../../.env is odd\nerror: x/refs/heads/a.key is odd\n");
        assertEquals(("error: " + STANDS + "\n").repeat(2), out);
    }

    /** A failed run keeps the lines that name nothing hidden, and says how git ended when none can be shown. */
    @Test
    void aFailedRunShowsWhatNamesNothingHidden() {
        record Case(String err, String message) {}
        for (Case c : List.of(
                new Case("error: vault/../x.cfg\nfatal: broken\n", "error: " + STANDS + "\nfatal: broken"),
                new Case("error: unable to read my secret.txt\n", "error: " + STANDS),
                new Case("error: \"cl\\303\\251.txt\" is odd\nfatal: broken\n", "error: " + STANDS + "\nfatal: broken"),
                new Case("fatal: broken\n", "fatal: broken"),
                new Case("", ""))) {
            GitOutputFilter f = new GitOutputFilter(
                    (l, a) -> a.contains("--show-toplevel") ? ok("/ws\n\n") : failedWith(c.err()),
                    GitOutputFilterTest::widelyHidden,
                    ROOT,
                    30_000);
            OperationException e = assertThrows(OperationException.class, () -> f.status(List.of("status")));
            assertEquals(
                    "git status failed (exit 128)" + (c.message().isEmpty() ? "" : ": " + c.message()), e.getMessage());
        }
    }

    /** git's words are cut to their limit before they are checked, and a line that is cut isn't shown. */
    @Test
    void gitsWordsAreCutFirst() {
        String long1 = "warning: x\n".repeat(90_000) + "fatal: broken\n";
        java.util.concurrent.atomic.AtomicReference<String> err = new java.util.concurrent.atomic.AtomicReference<>();
        for (boolean found : List.of(true, false)) {
            GitOutputFilter f = new GitOutputFilter(
                    (l, a) -> found && a.contains("--show-toplevel") ? ok("/ws\n\n") : failedWith(err.get()),
                    GitOutputFilterTest::widelyHidden,
                    ROOT,
                    30_000);
            for (String text : List.of(long1, "fatal: " + "x".repeat(500_000) + " .env\n")) {
                err.set(text);
                String said;
                if (found) {
                    said = assertThrows(OperationException.class, () -> f.status(List.of("status")))
                            .getMessage();
                    assertTrue(said.startsWith("git status failed (exit 128): "), said);
                } else {
                    ProcessResult r = f.status(List.of("status"));
                    assertEquals(128, r.exitCode());
                    said = r.output();
                }
                assertTrue(said.length() < 30_100, "" + said.length());
                assertFalse(said.contains(".env"), "the end of a line that is cut");
                assertTrue(said.contains(text.equals(long1) ? "fatal: broken" : "1 line not shown"), said);
            }
        }
    }

    /**
     * Names and lines of any length are read without recursion, and what is tried for a text is bounded: these cost many
     * seconds when every stretch of a line was tried.
     */
    @Test
    void longNamesAndLinesAreCheckedInBounds() {
        for (int n : List.of(500, 2000, 4000)) {
            assertEquals("error: \"" + "a".repeat(n) + "\" x\n", said("error: \"" + "a".repeat(n) + "\" x\n"));
            String env = said("error: \"" + "\\303\\251".repeat(n / 8) + "/.env\" x\n");
            assertTrue(env.contains(STANDS), env);
        }
        java.util.concurrent.atomic.AtomicInteger looks = new java.util.concurrent.atomic.AtomicInteger();
        List<String> lines = new ArrayList<>(List.of("x/".repeat(1300) + "../".repeat(400) + " y"));
        for (String unit : List.of(" ", "a ", "' ", "\"\\\"", "\"", "a/../ ", ".", "\\", "\r", ".git ", "x => ")) {
            lines.add(unit.repeat(4000 / unit.length()));
        }
        for (String line : lines) {
            looks.set(0);
            GitOutputFilter f = new GitOutputFilter(
                    (literal, args) -> ok("/ws\n\n"),
                    p -> {
                        looks.incrementAndGet();
                        return widelyHidden(p);
                    },
                    ROOT,
                    150_000);
            String text = (line + "\n").repeat(150_000 / line.length()) + "fatal: at last\n";
            assertTimeout(
                    java.time.Duration.ofSeconds(60),
                    () -> assertTrue(f.withoutHiddenNames(failed(text)).output().endsWith("fatal: at last\n")),
                    line);
            assertTrue(looks.get() <= NameChecks.MAX_TRIES, looks + " names for " + line);
        }
        // Nothing is asked about here, so only the count of what is tried ends it.
        String same = ("a/.. ".repeat(800) + "\n").repeat(37) + "fatal: at last\n";
        String out = wide("/ws", "").withoutHiddenNames(failed(same)).output();
        assertTrue(out.endsWith("fatal: at last\n") && out.startsWith("("), out.substring(0, 100));
        assertTrue(out.lines().findFirst().orElse("").contains("not shown"), out.substring(0, 100));
    }

    /** In a repository around the workspace a name counts from both places, whichever operation asks. */
    @Test
    void namesCountFromTheRepositoryAndTheWorkspace() {
        GitOutputFilter f = new GitOutputFilter(
                (l, a) -> ok("/\nws/\n"),
                p -> List.of("conf/dev.txt", "/.aws/credentials").contains(p),
                ROOT,
                30_000);
        String text = "error: .aws/credentials\nerror: ws/conf/dev.txt\nerror: conf/dev.txt\nerror: /ws/conf/dev.txt\n";
        assertEquals(
                ("error: " + STANDS + "\n").repeat(4),
                f.withoutHiddenNames(failed(text)).output());
        GitWorkFiles w = new GitWorkFiles(
                (l, a) -> a.contains("--show-toplevel")
                        ? ok("/\nws/\n")
                        : a.contains("--show-prefix") ? ok("ws/\n") : failedWith(text),
                p -> List.of("conf/dev.txt", "/.aws/credentials").contains(p),
                ROOT,
                30_000);
        assertEquals(
                ("error: " + STANDS + "\n").repeat(4),
                w.check(List.of("ls-files"), "").warnings());
    }
}
