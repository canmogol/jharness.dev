package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.security.FilePolicy;
import dev.jharness.security.Workspace;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Predicate;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** What a server says of files, checked with the real file policy: names in any text, ordinary long text whole, bounds. */
class GitWordsTest {

    @TempDir
    Path tmp;

    Path ws;
    Path home;

    private static final String STANDS = GitWorkFiles.HIDDEN_LINE;
    private static final String REMOTE = "https://git.test/o/r.git";

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        home = Files.createDirectories(tmp.resolve("home")).toRealPath();
    }

    private Predicate<String> policy(String... deny) {
        return new FilePolicy(new Workspace(ws), List.of(), List.of(deny), home)::hidden;
    }

    private GitOutputFilter filter(Predicate<String> hidden, Path top, String prefix, int max, boolean servers) {
        return new GitOutputFilter(
                        (literal, args) -> new ProcessRunner.Separate(
                                0, (top + "\n" + prefix + "\n").getBytes(StandardCharsets.UTF_8), false, "", false, 1),
                        hidden,
                        ws,
                        max)
                .remote(REMOTE, null, servers);
    }

    private String said(Predicate<String> hidden, String text) {
        return filter(hidden, ws, "", 30_000, true)
                .withoutHiddenNames(new ProcessResult(1, text, false, text, false, false, 1))
                .output();
    }

    private void hides(Predicate<String> hidden, String line) {
        assertEquals(
                "remote: " + STANDS + "\nremote: after\n", said(hidden, "remote: " + line + "\nremote: after\n"), line);
    }

    private void shows(Predicate<String> hidden, String line) {
        assertEquals("remote: " + line + "\n", said(hidden, "remote: " + line + "\n"));
    }

    /** Whatever a text puts next to a name ends it, in any script. */
    @Test
    void aNameEndsWhereATextGoesOn() {
        Predicate<String> h = policy();
        for (String line : List.of(
                ".env(12): bad",
                "id_rsa(1)",
                "server.pem(3,4): error",
                "https://ci.test/new?path=.env&line=3",
                "see .env\u2026",
                "see .env...",
                "see .env\u2014 no",
                ".env\u2013x",
                ".env- x",
                "\u2022.env",
                "-.env",
                "+.env",
                "--file=.env",
                ".env=1",
                "*.env*",
                "~/.env",
                "@.env",
                ".env\u00a0x",
                "\u00a0.env",
                ".env\u3000x",
                "\u3000.env",
                ".env\u200b",
                "\u200b.env",
                "\u6587\u4ef6\uff1a.env",
                ".env\uff1a bad",
                "\u300c.env\u300d",
                "\uff08.env\uff09",
                ".env\uff0c x",
                "\ud83d\udd12.env\ud83d\udd12",
                ".env[1]",
                ".env{",
                ".env<",
                ".env\\n",
                "C:\\x\\.env",
                "$.env%",
                "|.env|")) {
            hides(h, line);
        }
        // Another name that has one in it is no hidden one.
        for (String line : List.of("my-.envrc x", "x.env", "server.pem.txt", ".environment", "notes.keys", "a.keyb")) {
            shows(h, line);
        }
    }

    /** A path that the deny list has with its folders, behind what a diff or a host puts before it. */
    @Test
    void aDeniedPathIsRecognizedBehindWhatStandsBeforeIt() {
        Predicate<String> h = policy("config/prod.yaml", "secrets");
        for (String line : List.of(
                "a/config/prod.yaml",
                "b/config/prod.yaml",
                "--- a/config/prod.yaml",
                "**config/prod.yaml**",
                "/config/prod.yaml",
                "@config/prod.yaml",
                "https://git.test/o/r/blob/main/config/prod.yaml",
                "https://git.test/o/r/blob/main/config/prod.yaml#L3",
                "(https://git.test/o/r.git/blob/main/config/prod.yaml:3)")) {
            hides(h, line);
        }
        for (String line : List.of(
                "docs/config/prod.yaml",
                "my-secrets and foo.secrets",
                "secrets-manager",
                "https://git.test/o/r/blob/main/config/dev.yaml",
                "https://git.test/o/r/pull/new/feature")) {
            shows(h, line);
        }
    }

    /** Only the address itself is passed over, not one that begins like it. */
    @Test
    void anAddressThatOnlyBeginsLikeTheRemotesIsChecked() {
        String text = "remote: https://git.test/a/id_rsa\nremote: https://git.test/a/id\n";
        String out = filter(policy(), ws, "", 30_000, true)
                .remote("https://git.test/a/id", null, true)
                .withoutHiddenNames(new ProcessResult(1, text, false, text, false, false, 1))
                .output();
        assertEquals("remote: " + STANDS + "\nremote: https://git.test/a/id\n", out);
    }

    private static final String LETTERS = "etaoinshrdlucmfwypvbgkjqxz";

    private static String word(Random r) {
        StringBuilder b = new StringBuilder();
        for (int n = 2 + r.nextInt(8); n > 0; n--) {
            b.append(LETTERS.charAt(Math.min(25, (int) Math.abs(r.nextGaussian() * 9))));
        }
        return b.toString();
    }

    /** Sentences of ever new words, wrapped as people wrap them. */
    private static String prose(int chars) {
        Random r = new Random(1);
        StringBuilder b = new StringBuilder();
        while (b.length() < chars - 120) {
            StringBuilder l = new StringBuilder("remote:");
            while (l.length() < 72 + r.nextInt(25)) {
                l.append(' ').append(word(r)).append(r.nextInt(9) == 0 ? "," : r.nextInt(12) == 0 ? "." : "");
            }
            b.append(l).append('\n');
        }
        return b.toString();
    }

    /** What {@code git log --stat} prints of a project whose folders are there. */
    private String log(int chars) throws Exception {
        Random r = new Random(2);
        List<String> folders = new ArrayList<>();
        for (int i = 0; i < 40; i++) {
            String f = "module-" + i % 6 + "/src/main/java/org/" + word(r) + "/" + word(r);
            Files.createDirectories(ws.resolve(f));
            folders.add(f);
        }
        StringBuilder b = new StringBuilder();
        while (b.length() < chars - 900) {
            b.append("remote: commit ").append(Long.toHexString(r.nextLong())).append("0123456789abcdef\n");
            b.append(
                    "remote: Author: Some One <one@example.invalid>\nremote: Date:   Sat Dec 26 16:05:09 2026 +0000\n");
            b.append("remote: \nremote:     ")
                    .append(word(r))
                    .append(' ')
                    .append(word(r))
                    .append(" the ")
                    .append(word(r));
            b.append("\nremote: \n");
            for (int n = 1 + r.nextInt(5); n > 0; n--) {
                b.append("remote:  ")
                        .append(folders.get(r.nextInt(40)))
                        .append('/')
                        .append(word(r));
                b.append(".java | ").append(r.nextInt(99)).append(" ++++---\n");
            }
            b.append("remote:  3 files changed, 27 insertions(+), 5 deletions(-)\n");
        }
        return b.toString();
    }

    /** With the default deny list ordinary text of a server comes through whole, however varied. */
    @Test
    void ordinaryLongTextIsShownWhole() throws Exception {
        // A class path: many paths in one line, with only a colon between them.
        String paths =
                "remote: java -cp '" + "/usr/share/java/org/example/library/1.2.3/lib.jar:".repeat(60) + "' Main\n";
        for (String text : List.of(prose(30_000), log(30_000), paths.repeat(9))) {
            assertTrue(text.length() > 25_000, "" + text.length());
            assertEquals(text, said(policy(), text));
            // The same with the workspace in a folder of the repository.
            assertEquals(
                    text,
                    filter(policy(), ws.getParent(), "ws/", 30_000, true)
                            .withoutHiddenNames(new ProcessResult(1, text, false, text, false, false, 1))
                            .output());
        }
    }

    /** A name of very many parts counts as hidden before the disk is asked, and what is asked is counted by the part. */
    @Test
    void deepNamesCostNoMoreThanOthers() throws Exception {
        Path deep = ws;
        for (int i = 0; i < 600; i++) {
            deep = deep.resolve("d");
        }
        Files.createDirectories(deep);
        List<String> texts = new ArrayList<>();
        for (int depth : List.of(100, 600, 1500)) {
            StringBuilder b = new StringBuilder();
            StringBuilder back = new StringBuilder();
            for (int i = 0; b.length() < 28_000; i++) {
                b.append("remote: ").append("d/".repeat(depth)).append(i).append(" x y z\n");
                back.append("remote: ")
                        .append("d/".repeat(depth))
                        .append("../".repeat(depth / 4))
                        .append(i)
                        .append("\n");
            }
            texts.add(b.toString());
            texts.add(back.substring(0, Math.min(back.length(), 28_000)) + "\n");
        }
        for (String text : texts) {
            Predicate<String> h = policy("a/**/b/**/c");
            AtomicLong there = new AtomicLong();
            AtomicLong byName = new AtomicLong();
            Predicate<String> counted = p -> {
                (p.startsWith("d/") ? there : byName).addAndGet(p.split("/").length);
                return h.test(p);
            };
            String all = text + "fatal: at last\n";
            String out = assertTimeout(Duration.ofSeconds(60), () -> said(counted, all));
            assertTrue(out.endsWith("fatal: at last\n"), out);
            assertEquals(
                    !text.contains("d/".repeat(NameChecks.MAX_DEPTH)), !out.contains(STANDS), out.substring(0, 200));
            assertTrue(there.get() <= NameChecks.MAX_PARTS, there + " parts on the disk");
            assertTrue(byName.get() <= NameChecks.MAX_TRIES, byName + " parts by name");
        }
    }

    /** A line drawn with carriage returns can grow when its parts are replaced: never past the limit, and counted. */
    @Test
    void whatGrowsStaysInItsLimitAndIsCounted() {
        Predicate<String> h = policy();
        String drawn = "remote: " + "\r.env\rx".repeat(3700);
        for (String text : List.of(drawn, drawn + "\nfatal: why\n", "fatal: first\n" + drawn + "\nfatal: why\n")) {
            String out = said(h, text);
            String message = filter(h, ws, "", 30_000, true).message(text, false);
            for (String s : List.of(out, message)) {
                assertTrue(s.length() <= 30_000, "" + s.length());
                assertTrue(s.contains("not shown"), s.substring(0, Math.min(200, s.length())));
                assertEquals(text.endsWith("why\n"), s.endsWith("\nfatal: why\n"));
                assertFalse(s.contains(".env"));
            }
        }
        // Lines that are left out for want of room are counted too.
        String lines = ".env\n".repeat(5000) + "fatal: why\n";
        String out = said(h, lines);
        assertTrue(out.length() <= 30_000 && out.endsWith("\nfatal: why\n"), "" + out.length());
        long shown = out.lines().filter(STANDS::equals).count();
        assertTrue(out.startsWith("(" + (5000 - shown) + " lines not shown"), out.substring(0, 60));
        // The same part again and again is said once.
        String again = said(h, "remote: " + "\r.env".repeat(5000) + "\nfatal: why\n");
        assertEquals("remote: \r" + STANDS + "\nfatal: why\n", again.replace(STANDS + "\r" + STANDS, STANDS));
    }
}
