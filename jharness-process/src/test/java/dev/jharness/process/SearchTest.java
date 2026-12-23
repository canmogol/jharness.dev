package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeFalse;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import dev.jharness.security.Workspace;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class SearchTest {

    @TempDir
    Path tmp;

    Workspace ws;

    @BeforeEach
    void setUp() throws Exception {
        Path root = Files.createDirectories(tmp.resolve("ws"));
        Files.createDirectories(root.resolve("src/main"));
        Files.writeString(root.resolve("src/main/App.java"), "class App {\n  // TODO fix\n  void run() {}\n}\n");
        Files.writeString(root.resolve("src/main/Util.java"), "class Util { /* todo later */ }\n");
        Files.writeString(root.resolve("README.md"), "# Readme\nTODO: docs\n");
        Files.createDirectories(root.resolve(".hidden"));
        Files.writeString(root.resolve(".hidden/secret.txt"), "TODO hidden\n");
        Files.write(root.resolve("bin.dat"), new byte[] {'T', 'O', 'D', 'O', 0, 1, 2});
        Files.createDirectories(root.resolve("keys"));
        Files.writeString(root.resolve("keys/server.pem"), "TODO secret key\n");
        ws = new Workspace(root);
    }

    private static void sameShape(Search s, Workspace ws) {
        var m = s.grep("TODO", ws.root(), null, false, 100);
        assertEquals(
                List.of("README.md:2", "src/main/App.java:2"),
                java.util.stream.StreamSupport.stream(m.get("matches").spliterator(), false)
                        .map(n -> n.get("path").asText() + ":" + n.get("line").asInt())
                        .toList(),
                s.engine());
        assertEquals("  // TODO fix", m.get("matches").get(1).get("text").asText());
        assertFalse(m.get("truncated").asBoolean());
        var ci = s.grep("todo", ws.resolve("src"), "*.java", true, 100);
        assertEquals(2, ci.get("matches").size(), s.engine());
        var one = s.grep("TODO", ws.root(), null, false, 1);
        assertEquals(1, one.get("matches").size());
        assertTrue(one.get("truncated").asBoolean());
        var outside =
                s.grepOutside("TODO", java.util.Set.of("src", "none"), 100).get("matches");
        assertEquals(1, outside.size(), outside.toString());
        assertEquals("README.md", outside.get(0).get("path").asText());
        assertEquals(
                1,
                s.grepOutside("class", java.util.Set.of("App.java", "none"), 1)
                        .get("matches")
                        .size(),
                "folders, not files, of that name");
        var files = s.listFiles(ws.root(), null, 100);
        assertEquals(
                "[\"README.md\",\"src/main/App.java\",\"src/main/Util.java\"]"
                        .replace("\"README.md\",", "\"README.md\",\"bin.dat\","),
                files.get("files").toString(),
                s.engine());
        assertEquals(
                "[\"src/main/App.java\",\"src/main/Util.java\"]",
                s.listFiles(ws.resolve("src"), "*.java", 100).get("files").toString());
        var lim = s.listFiles(ws.root(), null, 2);
        assertEquals(2, lim.get("files").size());
        assertTrue(lim.get("truncated").asBoolean());
    }

    @Test
    void javaFallback() {
        sameShape(new JavaSearch(ws, new dev.jharness.security.DenyList(List.of())), ws);
        assertThrows(OperationException.class, () -> new JavaSearch(ws).grep("(", ws.root(), null, false, 10));
    }

    /**
     * Spec 225: a file that isn't UTF-8 is searched as rg does, and one that can't be looked into is named, so a caller
     * knows the matches may not be all.
     */
    @Test
    void javaFallbackSaysWhatItDidntSearch() throws Exception {
        Files.write(ws.root().resolve("latin.txt"), "caf\u00e9\nTODO \u00e9\n".getBytes(StandardCharsets.ISO_8859_1));
        JavaSearch s = new JavaSearch(ws);
        var m = s.grep("TODO", ws.root(), "*.txt", false, 100);
        assertEquals(
                "[{\"path\":\"latin.txt\",\"line\":2,\"text\":\"TODO \u00e9\"}]",
                m.get("matches").toString());
        assertFalse(m.has("unsearched"), m.toString());
        try (var big = new java.io.RandomAccessFile(ws.root().resolve("big.txt").toFile(), "rw")) {
            big.write("TODO\n".repeat(2000).getBytes(StandardCharsets.UTF_8)); // Text at its start, so not binary.
            big.setLength(JavaSearch.MAX_FILE_BYTES + 1);
        }
        for (int max : new int[] {1, 100}) {
            var all = s.grep("TODO", ws.root(), null, false, max);
            assertEquals("[\"big.txt\"]", all.path("unsearched").toString(), all.toString());
        }
    }

    /** Spec 225: UTF-16 text is searched as rg does, and a folder that can't be listed is named. */
    @Test
    void javaFallbackReadsUtf16AndNamesFoldersItCantList() throws Exception {
        for (Charset c : List.of(StandardCharsets.UTF_16LE, StandardCharsets.UTF_16BE)) {
            Files.write(ws.root().resolve(c.name() + ".txt"), "\uFEFFone\nTODO \u00e9\n".getBytes(c));
        }
        JavaSearch s = new JavaSearch(ws);
        var m = s.grep("TODO", ws.root(), "*.txt", false, 100);
        assertEquals(2, m.get("matches").size(), m.toString());
        assertEquals("TODO \u00e9", m.get("matches").get(0).get("text").asText());
        assertEquals(2, m.get("matches").get(0).get("line").asInt());
        Optional<Executable> rg = rg();
        if (rg.isPresent()) {
            var same = new RipgrepSearch(
                            new ProcessRunner(
                                    new EventBus("s"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws.root())),
                            rg.get(),
                            ws,
                            Duration.ofSeconds(60))
                    .grep("TODO", ws.root(), "*.txt", false, 100);
            assertEquals(same.get("matches"), m.get("matches"));
        }
        Path closed = Files.createDirectories(ws.root().resolve("closed"));
        Files.writeString(
                Files.createDirectories(ws.root().resolve(".git/closed")).resolve("x"), "TODO");
        for (Path d : List.of(closed, ws.root().resolve(".git"))) {
            Files.setPosixFilePermissions(d, PosixFilePermissions.fromString("---------"));
        }
        try {
            assumeFalse(Files.isReadable(closed), "root reads everything");
            var all = s.grep("TODO", ws.root(), null, false, 100);
            assertEquals("[\"closed\"]", all.path("unsearched").toString(), "not the hidden one: " + all);
        } finally {
            for (Path d : List.of(closed, ws.root().resolve(".git"))) {
                Files.setPosixFilePermissions(d, PosixFilePermissions.fromString("rwx------"));
            }
        }
    }

    private Optional<Executable> rg() {
        return Executables.resolve("rg", ws.root());
    }

    @Test
    void ripgrepSameResults() {
        assumeTrue(rg().isPresent(), "rg not installed; CI covers this path");
        RipgrepSearch s = new RipgrepSearch(
                new ProcessRunner(new EventBus("s"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws.root())),
                rg().get(),
                ws,
                Duration.ofSeconds(60),
                new dev.jharness.security.DenyList(List.of()));
        sameShape(s, ws);
    }

    @Test
    void ripgrepArgumentsNeverCarryBlockedFlags() {
        Executable fake = new Executable("rg", Path.of("/nonexistent/rg"));
        RipgrepSearch s = new RipgrepSearch(
                new ProcessRunner(new EventBus("s"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws.root())),
                fake,
                ws,
                Duration.ofSeconds(60));
        List<String> a = s.grepArgs("--pre=sh", ws.root(), "--follow", false);
        int e = a.indexOf("-e");
        assertEquals("--pre=sh", a.get(e + 1), "the pattern is a value of -e");
        assertEquals("--follow", a.get(a.indexOf("-g") + 1), "the glob is a value of -g");
        assertEquals("--", a.get(a.size() - 2));
        assertTrue(a.contains("--no-config"));
        for (int i = 0; i < a.indexOf("--"); i++) {
            boolean value = i > 0 && (a.get(i - 1).equals("-e") || a.get(i - 1).equals("-g"));
            if (!value) {
                assertFalse(RipgrepSearch.BLOCKED.contains(a.get(i)), a.get(i));
            }
        }
        List<String> l = s.listArgs(ws.resolve("src"), null);
        assertEquals(
                List.of("--files", "--no-config", "--sort=path", "--null", "--no-messages", "--no-ignore-messages"),
                l.subList(0, 6),
                "paths end in NUL, and only fatal errors are printed (reviews R3 and R7 of PR #343)");
        assertEquals(List.of("--", "src"), l.subList(l.size() - 2, l.size()));
        assertTrue(
                l.contains("!*.pem") && l.get(l.indexOf("!*.pem") - 1).equals("-g"), "deny globs become -g exclusions");
    }

    /**
     * Spec 179 (D-215): rg runs without spec 177's walk of the workspace for deny-listed files, as git does: its arguments
     * exclude them ({@code -g !GLOB}), the host checks its folder and filters its results by the file policy.
     */
    @Test
    void ripgrepRunsWithoutTheWorkspaceWalk() throws Exception {
        Files.writeString(ws.root().resolve(".env"), "TODO=secret\n");
        var policy = ChildSandbox.Policy.forSession(
                ws.root(), Files.createDirectories(tmp.resolve("t")), Files.createDirectories(tmp.resolve("home")));
        assertTrue(RipgrepSearch.GRANTS.reads().deniedFiles(), "rg sees the workspace as git does");
        assertFalse(
                ChildSandbox.hidden(policy, RipgrepSearch.GRANTS, false)
                        .paths()
                        .contains(ws.root().resolve(".env")),
                "no walk for rg");
        assertTrue(
                ChildSandbox.hidden(policy, ChildSandbox.Grants.NONE, false)
                        .paths()
                        .contains(ws.root().resolve(".env")),
                "other children still walk");
        assertEquals(
                policy.hidden(),
                ChildSandbox.hidden(policy, RipgrepSearch.GRANTS, false).paths(),
                "the home list stays hidden from rg");
        assumeTrue(rg().isPresent(), "rg not installed; CI covers this path");
        RipgrepSearch s = new RipgrepSearch(
                new ProcessRunner(new EventBus("s"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws.root())),
                rg().get(),
                ws,
                Duration.ofSeconds(60),
                new dev.jharness.security.DenyList(List.of()));
        assertFalse(
                s.grep("secret", ws.root(), null, false, 100).toString().contains("server.pem"),
                "the deny list's -g exclusions keep keys out");
        assertEquals(
                "[]",
                s.listFiles(ws.root(), "*.pem", 100).get("files").toString(),
                "a glob that names them doesn't bring them back");
    }

    /** Spec 212: a folder rg can't read (macOS's denied ~/.jharness in a home workspace) leaves the rest of a listing. */
    @Test
    void anUnreadableFolderLeavesTheRestListed() throws Exception {
        assumeTrue(rg().isPresent(), "rg not installed; CI covers this path");
        Path locked = Files.createDirectories(ws.root().resolve("locked"));
        Files.writeString(locked.resolve("x.txt"), "x");
        Files.setPosixFilePermissions(locked, java.nio.file.attribute.PosixFilePermissions.fromString("---------"));
        try {
            assumeTrue(!Files.isReadable(locked), "running as root");
            RipgrepSearch s = new RipgrepSearch(
                    new ProcessRunner(new EventBus("s"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws.root())),
                    rg().get(),
                    ws,
                    Duration.ofSeconds(60),
                    new dev.jharness.security.DenyList(List.of()));
            var listed = s.listFiles(ws.root(), "**/*", 100);
            String files = listed.get("files").toString();
            assertTrue(files.contains("src/main/App.java") && !files.contains("locked"), files);
            // Review R3 of PR #343: the listing says it isn't whole.
            assertTrue(listed.get("truncated").asBoolean(), listed.toString());
            var sub = s.listFiles(ws.resolve("src"), null, 100);
            assertFalse(sub.get("truncated").asBoolean(), "a listing that leaves nothing out is whole: " + sub);
        } finally {
            Files.setPosixFilePermissions(locked, java.nio.file.attribute.PosixFilePermissions.fromString("rwx------"));
        }
    }

    /** Review R3 of PR #343: an rg error (a bad glob, a missing folder) fails the listing; its text is never a file name. */
    @Test
    void anRgErrorFailsTheListing() throws Exception {
        assumeTrue(rg().isPresent(), "rg not installed; CI covers this path");
        RipgrepSearch s = new RipgrepSearch(
                new ProcessRunner(new EventBus("s"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws.root())),
                rg().get(),
                ws,
                Duration.ofSeconds(60),
                new dev.jharness.security.DenyList(List.of()));
        OperationException e = assertThrows(OperationException.class, () -> s.listFiles(ws.root(), "{a", 100));
        assertTrue(e.getMessage().contains("rg failed") && e.getMessage().contains("glob"), e.getMessage());
        assertThrows(OperationException.class, () -> s.listFiles(ws.resolve("src"), "{a", 100));
    }

    /**
     * Review R7 of PR #343: a file name with a newline is one file, not two, and doesn't turn a partial listing into
     * an error; a folder that isn't there fails the listing.
     */
    @Test
    void aFileNameWithANewlineIsOneFile() throws Exception {
        assumeTrue(rg().isPresent(), "rg not installed; CI covers this path");
        Files.writeString(ws.root().resolve("a\nb"), "x");
        RipgrepSearch s = new RipgrepSearch(
                new ProcessRunner(new EventBus("s"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws.root())),
                rg().get(),
                ws,
                Duration.ofSeconds(60),
                new dev.jharness.security.DenyList(List.of()));
        var whole = s.listFiles(ws.root(), null, 100);
        List<String> names = new java.util.ArrayList<>();
        whole.get("files").forEach(f -> names.add(f.asText()));
        assertTrue(names.contains("a\nb") && !names.contains("a") && !names.contains("b"), names.toString());
        assertFalse(whole.get("truncated").asBoolean(), whole.toString());
        Path locked = Files.createDirectories(ws.root().resolve("locked"));
        Files.setPosixFilePermissions(locked, java.nio.file.attribute.PosixFilePermissions.fromString("---------"));
        try {
            assumeTrue(!Files.isReadable(locked), "running as root");
            var part = s.listFiles(ws.root(), "**/*", 100);
            assertTrue(part.get("files").toString().contains("a\\nb"), part.toString());
            assertTrue(part.get("truncated").asBoolean(), part.toString());
        } finally {
            Files.setPosixFilePermissions(locked, java.nio.file.attribute.PosixFilePermissions.fromString("rwx------"));
        }
        assertThrows(OperationException.class, () -> s.listFiles(ws.resolve("missing"), null, 100));
    }
}
