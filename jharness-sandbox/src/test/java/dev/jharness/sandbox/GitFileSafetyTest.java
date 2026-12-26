package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.Decision;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.PermissionGate;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 227: what {@code api.git} add, commit, restore, switch and {@code api.moveFile} do to files the agent can't see and
 * to work that isn't committed, and what {@code /undo} brings back. Real git, in the real OS sandbox.
 */
class GitFileSafetyTest {

    @TempDir
    Path tmp;

    Fixture fx;
    Path root;
    FilePolicy policy;
    Checkpoints cp;
    AgentIsolate iso;
    int turn = 1;

    @BeforeEach
    void setUp() throws Exception {
        fx = new Fixture(tmp);
        root = fx.ws.root();
        policy = new FilePolicy(fx.ws, List.of(), List.of("vault/"), tmp.resolve("home"));
        cp = new Checkpoints(
                Checkpoints.rootFor(tmp.resolve("home"), root, "s-227"), root, fx.bus, () -> Origin.main(turn));
        iso = Fixture.isolate(Fixture.profile(Map.of()), fx.bus);
    }

    @AfterEach
    void tearDown() {
        iso.close();
    }

    private RunResult run(PermissionGate gate, String js) {
        return iso.run(js, new ApiServices(policy, gate, fx.bus, () -> Origin.main(turn), fx.search, fx.git, cp));
    }

    /** The result of an allowed call that git ended with exit 0. */
    private String git(String request) throws Exception {
        JsonNode r = result(request);
        assertEquals(0, r.get("exitCode").asInt(), request + " -> " + r);
        return r.get("output").asText();
    }

    private JsonNode result(String request) throws Exception {
        RunResult r = run(PermissionGate.allowAll(), "api.git(" + request + ")");
        assertEquals("ok", r.status(), request + " -> " + r.error());
        return Json.parse(r.value());
    }

    /** The question a call asks, which is then denied. */
    private String question(String js) {
        List<String> asked = new ArrayList<>();
        run(
                op -> {
                    asked.add(op.summary());
                    return Decision.deny("test");
                },
                js);
        assertEquals(1, asked.size(), js + " asked " + asked);
        return asked.getFirst();
    }

    /** The user's own git, outside JHarness. */
    private String host(String... args) throws Exception {
        List<String> cmd = new ArrayList<>(List.of("git"));
        cmd.addAll(List.of(args));
        Process p = new ProcessBuilder(cmd)
                .directory(root.toFile())
                .redirectErrorStream(true)
                .start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), String.join(" ", args) + ": " + out);
        return out;
    }

    private void write(String path, String text) throws Exception {
        Path f = root.resolve(path);
        Files.createDirectories(f.getParent());
        Files.writeString(f, text);
    }

    private String read(String path) throws Exception {
        return Files.readString(root.resolve(path));
    }

    private String mode(String path) throws Exception {
        return PosixFilePermissions.toString(
                Files.getPosixFilePermissions(root.resolve(path), LinkOption.NOFOLLOW_LINKS));
    }

    private void chmod(String path, String perms) throws Exception {
        Files.setPosixFilePermissions(root.resolve(path), PosixFilePermissions.fromString(perms));
    }

    private Set<String> staged() throws Exception {
        return lines(host("diff", "--cached", "--name-only", "--no-renames"));
    }

    private static Set<String> lines(String s) {
        TreeSet<String> t = new TreeSet<>(List.of(s.split("\n")));
        t.remove("");
        return t;
    }

    private void commitAll() throws Exception {
        host("add", "-A", "-f");
        host("commit", "-q", "--no-verify", "-m", "base");
    }

    private Checkpoints.Restore undo() {
        return cp.restore(turn - 1, false);
    }

    /** Spec 234: a restore stopped while it saves is a stopped one, though dropping its copies fails too. */
    @Test
    void aStopWhileSavingIsntHiddenByAnotherFailure() throws Exception {
        write("a.md", "base\n");
        write("b.md", "base\n");
        commitAll();
        write("a.md", "mine\n");
        write("b.md", "mine\n");
        List<JsonNode> calls = new ArrayList<>();
        fx.bus.subscribe(e -> {
            if (e.type().equals("checkpoint.saved")) {
                // The list of the turn's copies can't be written or deleted from here on.
                Path list =
                        Checkpoints.rootFor(tmp.resolve("home"), root, "s-227").resolve("1/manifest.json");
                try {
                    Files.delete(list);
                    Files.createDirectories(list.resolve("in the way"));
                } catch (java.io.IOException x) {
                    throw new java.io.UncheckedIOException(x);
                }
                Thread.currentThread().interrupt();
            } else if (e.type().equals("api.call")) {
                Thread.interrupted();
                calls.add(e.body());
            }
        });
        run(PermissionGate.allowAll(), "api.git({op: 'restore', paths: ['.']})");
        assertEquals(1, calls.size());
        assertTrue(calls.getFirst().path("git").path("stopped").asBoolean(), calls.toString());
        assertEquals("mine\n", read("a.md"));
        assertEquals("mine\n", read("b.md"));
    }

    // ------------------------------------------------------------------ F-L01

    @Test
    void addingAFolderLeavesHiddenFilesOutAndSaysSo() throws Exception {
        write("a.txt", "a\n");
        write(".env", "K=1\n");
        write("sub/k.pem", "PEM\n");
        write("sub/b.txt", "b\n");
        write("vault/v.txt", "v\n");
        write("node_modules/p/test.pem", "an ordinary file (D-251)\n");
        String q = question("api.git({op: 'add', paths: ['.']})");
        assertTrue(q.contains("3 hidden"), q);
        String out = git("{op: 'add', paths: ['.']}");
        assertEquals(new TreeSet<>(List.of("a.txt", "sub/b.txt", "src/App.java", "node_modules/p/test.pem")), staged());
        assertTrue(out.contains("3 files hidden from the agent"), out);
        for (String name : List.of(".env", "k.pem", "vault", "v.txt", "K=1")) {
            assertFalse(out.contains(name) || q.contains(name), name + " in " + out + q);
        }
        String c = git("{op: 'commit', message: 'Try'}");
        assertFalse(c.contains("hidden"), c);
        assertEquals(
                new TreeSet<>(List.of("a.txt", "sub/b.txt", "src/App.java", "node_modules/p/test.pem")),
                lines(host("ls-files")));
    }

    @Test
    void addingASubfolderAndNamingAHiddenFile() throws Exception {
        write("sub/k.pem", "PEM\n");
        write("sub/b.txt", "b\n");
        assertTrue(git("{op: 'add', paths: ['sub']}").contains("1 file hidden from the agent"));
        assertEquals(new TreeSet<>(List.of("sub/b.txt")), staged());
        assertEquals(
                "error",
                run(PermissionGate.allowAll(), "api.git({op: 'add', paths: ['sub/k.pem']})")
                        .status());
        // Only hidden files left: nothing is staged, and that is said too.
        assertTrue(git("{op: 'add', paths: ['sub']}").contains("1 file hidden from the agent"));
        assertEquals(new TreeSet<>(List.of("sub/b.txt")), staged());
    }

    @Test
    void trackedHiddenFilesThatChangedOrWentAreLeftAsTheyAre() throws Exception {
        write("tests/.env", "old\n");
        write("gone.pem", "x\n");
        write("a.txt", "a\n");
        write("b.txt", "b\n");
        commitAll();
        write("tests/.env", "the user's\n");
        Files.delete(root.resolve("gone.pem"));
        Files.delete(root.resolve("b.txt"));
        write("a.txt", "a2\n");
        String out = git("{op: 'add', paths: ['.']}");
        assertEquals(
                new TreeSet<>(List.of("a.txt", "b.txt")), staged(), "a change and a deletion, as git add stages them");
        assertTrue(out.contains("2 files hidden"), out);
    }

    /** Magic, globs and options are names like any other: nothing reaches git as one. */
    @Test
    void pathspecMagicAndOptionsAreNames() throws Exception {
        write(".env", "K=1\n");
        for (String p : List.of(":/", ":(glob)**", "*", ".e*", "-A", "--all", ":(icase).ENV")) {
            RunResult r = run(PermissionGate.allowAll(), "api.git({op: 'add', paths: ['" + p + "']})");
            assertTrue(
                    r.status().equals("error")
                            || Json.parse(r.value()).get("exitCode").asInt() != 0,
                    p + " -> " + r.value());
            assertEquals(new TreeSet<>(), staged(), p);
        }
    }

    /** What git add says when it can't add stays, and nothing is staged. */
    @Test
    void ignoredAndMissingFilesStillFail() throws Exception {
        write(".gitignore", "ign.txt\n");
        write("ign.txt", "i\n");
        JsonNode r = result("{op: 'add', paths: ['ign.txt']}");
        assertEquals(1, r.get("exitCode").asInt());
        assertTrue(r.get("output").asText().contains("ignored"), r.toString());
        assertNotEquals(
                0, result("{op: 'add', paths: ['nope.txt']}").get("exitCode").asInt());
        git("{op: 'add', paths: ['.']}");
        assertEquals(new TreeSet<>(List.of(".gitignore", "src/App.java")), staged());
    }

    /** File kinds a folder add must still stage: links, scripts, odd names, a file that became a folder, a resolved merge. */
    @Test
    void ordinaryFilesAreStagedAsGitDoes() throws Exception {
        write("was-file", "x\n");
        write("both.txt", "base\n");
        commitAll();
        host("switch", "-q", "-c", "side");
        write("both.txt", "side\n");
        host("commit", "-q", "-am", "side");
        host("switch", "-q", "main");
        write("both.txt", "main\n");
        host("commit", "-q", "-am", "main");
        assertThrows(AssertionError.class, () -> host("merge", "side"), "a conflict");
        write("both.txt", "resolved\n");
        Files.delete(root.resolve("was-file"));
        write("was-file/k.txt", "k\n");
        write("run.sh", "#!/bin/sh\n");
        chmod("run.sh", "rwxr-xr-x");
        write("-odd \"näme\".txt", "o\n");
        Files.createSymbolicLink(root.resolve("link"), Path.of("run.sh"));
        String out = git("{op: 'add', paths: ['.']}");
        assertFalse(out.contains("hidden"), out);
        String s = host("ls-files", "-s", "-z").replace('\0', '\n');
        assertTrue(s.contains("100755") && s.contains("\trun.sh"), s);
        assertTrue(s.contains("120000") && s.contains("\tlink"), s);
        assertTrue(s.contains("\t-odd \"näme\".txt") && s.contains("\twas-file/k.txt"), s);
        assertFalse(s.contains("\twas-file\n"), s);
        assertEquals("", host("ls-files", "-u"));
        assertEquals("", host("diff", "--name-only"));
    }

    /** Files the user staged are the user's: the commit keeps them, and the question and the result say so. */
    @Test
    void aCommitSaysThatItHoldsHiddenFilesTheUserStaged() throws Exception {
        write("a.txt", "a\n");
        write(".env.example", "K=\n");
        host("add", "-f", ".env.example", "a.txt");
        String q = question("api.git({op: 'commit', message: 'Example'})");
        assertEquals("git commit \"Example\" (2 files, 1 of them hidden from the agent)", q);
        String out = git("{op: 'commit', message: 'Example'}");
        assertTrue(out.contains("1 file in this commit is hidden from the agent"), out);
        assertFalse(out.contains(".env"), out);
        assertEquals(new TreeSet<>(List.of("a.txt", ".env.example")), lines(host("ls-files")));
    }

    @Test
    void unstagingAFolderKeepsTheHiddenFilesTheUserStaged() throws Exception {
        write("a.txt", "a\n");
        write("tests/.env", "old\n");
        commitAll();
        write("a.txt", "a2\n");
        write("tests/.env", "staged by the user\n");
        host("add", "-A", "-f");
        write("tests/.env", "newer\n");
        String out = git("{op: 'restore', staged: true, paths: ['.']}");
        assertEquals(new TreeSet<>(List.of("tests/.env")), staged());
        assertEquals("staged by the user\n", host("show", ":tests/.env"));
        assertTrue(out.contains("1 file hidden from the agent"), out);
        assertEquals("a2\n", read("a.txt"));
    }

    // ------------------------------------------------------------------ F-L02

    @Test
    void restoringAFolderCanBeUndoneAndLeavesHiddenFilesAlone() throws Exception {
        write("README.md", "readme\n");
        write("tests/.env", "old\n");
        write("gone.txt", "g\n");
        write("run.sh", "x\n");
        commitAll();
        write("README.md", "readme\nmy line\n");
        write("tests/.env", "my secret\n");
        Files.delete(root.resolve("gone.txt"));
        chmod("run.sh", "rwxr-xr-x");
        String q = question("api.git({op: 'restore', paths: ['.']})");
        assertTrue(
                q.contains("README.md") && q.contains("gone.txt") && q.contains("run.sh") && q.contains("1 hidden"), q);
        assertFalse(q.contains(".env"), q);
        String out = git("{op: 'restore', paths: ['.']}");
        assertTrue(out.contains("1 file hidden from the agent"), out);
        assertEquals("readme\n", read("README.md"));
        assertEquals("g\n", read("gone.txt"));
        assertEquals("rw-", mode("run.sh").substring(0, 3));
        assertEquals("my secret\n", read("tests/.env"));
        Checkpoints.Restore r = undo();
        assertTrue(r.done(), r.message());
        assertEquals("readme\nmy line\n", read("README.md"));
        assertFalse(Files.exists(root.resolve("gone.txt")));
        assertEquals("rwxr-xr-x", mode("run.sh"));
        assertEquals("my secret\n", read("tests/.env"));
    }

    /** git would remove an untracked folder, file or link that stands where a tracked file was, which undo can't save. */
    @Test
    void restoreNeverRemovesWhatStandsInTheWay() throws Exception {
        write("a", "a\n");
        write("d/x", "x\n");
        write("ok.txt", "ok\n");
        write("l", "l\n");
        commitAll();
        Files.delete(root.resolve("a"));
        write("a/mine.txt", "mine\n");
        write("a/.env", "mine too\n");
        Files.delete(root.resolve("d/x"));
        Files.delete(root.resolve("d"));
        write("d", "my file\n");
        Files.delete(root.resolve("l"));
        Files.createSymbolicLink(root.resolve("l"), Path.of("ok.txt"));
        write("ok.txt", "changed\n");
        String out = git("{op: 'restore', paths: ['.']}");
        assertEquals("ok\n", read("ok.txt"));
        assertEquals("mine\n", read("a/mine.txt"));
        assertEquals("mine too\n", read("a/.env"));
        assertEquals("my file\n", read("d"));
        assertTrue(Files.isSymbolicLink(root.resolve("l")));
        assertTrue(out.contains("Not restored") && out.contains("a, d/x, l"), out);
        assertTrue(undo().done());
        assertEquals("changed\n", read("ok.txt"));
    }

    @Test
    void aFileOverUndosLimitIsNamedBeforeAndAfter() throws Exception {
        write("big.bin", "small\n");
        commitAll();
        Files.write(root.resolve("big.bin"), new byte[(int) Checkpoints.MAX_BYTES + 1]);
        String q = question("api.git({op: 'restore', paths: ['.']})");
        assertTrue(q.contains("big.bin") && q.contains("over 10 MB"), q);
        String out = git("{op: 'restore', paths: ['.']}");
        assertTrue(out.contains("/undo can't bring back big.bin"), out);
        assertEquals("small\n", read("big.bin"));
    }

    /** /undo keeps one copy of a file for each turn, so what the user saves over the agent's text has none. */
    @Test
    void restoreLeavesWhatTheUserSavedOverTheAgentsText() throws Exception {
        write("docs/a.md", "old\n");
        write("docs/b.md", "old\n");
        write("docs/gone.md", "old\n");
        write("docs/bits.md", "old\n");
        commitAll();
        run(
                PermissionGate.allowAll(),
                "api.writeFile('docs/a.md', 'agent\\n'); api.writeFile('docs/b.md', 'agent\\n');"
                        + "api.writeFile('docs/bits.md', 'agent\\n'); api.deleteFile('docs/gone.md')");
        write("docs/a.md", "the user's\n");
        write("docs/gone.md", "the user's\n");
        chmod("docs/bits.md", "rw-------");
        String q = question("api.git({op: 'restore', paths: ['.']})");
        assertTrue(q.contains("1 file: docs/b.md"), q);
        assertTrue(q.contains("3 files also changed by someone else in this turn are left as they are"), q);
        String out = git("{op: 'restore', paths: ['.']}");
        assertTrue(out.contains("Not restored: docs/a.md, docs/bits.md, docs/gone.md"), out);
        assertEquals("the user's\n", read("docs/a.md"));
        assertEquals("the user's\n", read("docs/gone.md"));
        assertEquals("agent\n", read("docs/bits.md"));
        assertEquals("old\n", read("docs/b.md"));

        // In a later turn the file is saved again, so it can be restored and undone.
        turn++;
        git("{op: 'restore', paths: ['docs/a.md']}");
        assertEquals("old\n", read("docs/a.md"));
        undo();
        assertEquals("the user's\n", read("docs/a.md"));
    }

    /** The agent's next edit builds on the user's text, and then the file holds what the agent left again. */
    @Test
    void restoreLeavesAFileTheUserChangedBetweenTwoEdits() throws Exception {
        write("docs/a.md", "old\n");
        write("docs/b.md", "old\n");
        commitAll();
        PermissionGate all = PermissionGate.allowAll();
        run(all, "api.writeFile('docs/a.md', 'agent\\n'); api.writeFile('docs/b.md', 'agent\\n')");
        write("docs/a.md", "agent\nthe user's\n");
        run(all, "api.editFile('docs/a.md', 'agent', 'agent again'); api.editFile('docs/b.md', 'agent', 'again')");
        assertEquals("agent again\nthe user's\n", read("docs/a.md"));
        String q = question("api.git({op: 'restore', paths: ['docs']})");
        assertTrue(q.contains("1 file: docs/b.md"), q);
        String out = git("{op: 'restore', paths: ['docs']}");
        assertTrue(out.contains("Not restored: docs/a.md"), out);
        assertEquals("agent again\nthe user's\n", read("docs/a.md"));
        assertEquals("old\n", read("docs/b.md"));

        turn++;
        git("{op: 'restore', paths: ['docs']}");
        assertEquals("old\n", read("docs/a.md"));
        undo();
        assertEquals("agent again\nthe user's\n", read("docs/a.md"));
    }

    /** /undo has no copy of that text either: it names the file and writes nothing, unless forced. */
    @Test
    void undoNamesAFileTheUserChangedBetweenTwoEdits() throws Exception {
        write("a.md", "old\n");
        write("b.md", "old\n");
        PermissionGate all = PermissionGate.allowAll();
        run(all, "api.writeFile('a.md', 'agent\\n'); api.writeFile('b.md', 'agent\\n')");
        write("a.md", "agent\nthe user's\n");
        run(all, "api.editFile('a.md', 'agent', 'agent again')");
        Checkpoints.Restore r = undo();
        assertFalse(r.done(), r.message());
        assertEquals(List.of("a.md"), r.conflicts());
        assertTrue(r.message().contains("a.md") && r.message().contains("--force"), r.message());
        assertEquals("agent again\nthe user's\n", read("a.md"));
        assertEquals("agent\n", read("b.md"), "nothing is written");

        // The same when a later turn changed the file too and /rewind goes back over both.
        turn++;
        run(all, "api.editFile('a.md', 'agent again', 'later')");
        assertFalse(cp.restore(0, false).done());
        assertEquals("later\nthe user's\n", read("a.md"));
        Checkpoints.Restore forced = cp.restore(0, true);
        assertTrue(forced.done() && forced.message().contains("Overwrote"), forced.message());
        assertEquals("old\n", read("a.md"));
        assertEquals("old\n", read("b.md"));
    }

    /** The same when the agent's first edit failed, so nothing recorded what it left. */
    @Test
    void restoreLeavesAFileTheUserChangedAfterAFailedEdit() throws Exception {
        write("docs/a.md", "old\n");
        commitAll();
        PermissionGate all = PermissionGate.allowAll();
        Path docs = root.resolve("docs");
        var usual = Files.getPosixFilePermissions(docs);
        Files.setPosixFilePermissions(docs, java.nio.file.attribute.PosixFilePermissions.fromString("r-xr-xr-x"));
        try {
            run(all, "try { api.writeFile('docs/a.md', 'agent\\n') } catch (e) { }");
        } finally {
            Files.setPosixFilePermissions(docs, usual);
        }
        assertEquals("old\n", read("docs/a.md"), "the edit failed");
        write("docs/a.md", "old\nthe user's\n");
        run(all, "api.editFile('docs/a.md', 'old', 'agent')");
        assertEquals("agent\nthe user's\n", read("docs/a.md"));
        String out = git("{op: 'restore', paths: ['docs']}");
        assertTrue(out.contains("Not restored: docs/a.md"), out);
        assertEquals("agent\nthe user's\n", read("docs/a.md"));
    }

    /** Nothing stands in a deleted link's place, so it comes back; no text is lost by it and /undo has nothing to do. */
    @Test
    void aDeletedLinkIsRestored() throws Exception {
        Files.createSymbolicLink(root.resolve("l"), Path.of("src/App.java"));
        write("docs/a.md", "old\n");
        commitAll();
        Files.delete(root.resolve("l"));
        write("docs/a.md", "mine\n");
        String out = git("{op: 'restore', paths: ['.']}");
        assertTrue(Files.isSymbolicLink(root.resolve("l")), out);
        assertFalse(out.contains("Not restored"), out);
        assertTrue(out.contains("/undo doesn't remove l"), out);
        Checkpoints.Restore r = undo();
        assertEquals("mine\n", read("docs/a.md"));
        assertTrue(Files.isSymbolicLink(root.resolve("l")), r.toString());
        assertFalse(r.toString().contains("l is"), r.toString());
    }

    @Test
    void aFailedOrEmptyRestoreLeavesNothingToUndo() throws Exception {
        write("a.txt", "a\n");
        commitAll();
        assertEquals(
                1,
                result("{op: 'restore', paths: ['nope.txt']}").get("exitCode").asInt());
        git("{op: 'restore', paths: ['.']}");
        Checkpoints.Restore r = undo();
        assertEquals(List.of(), r.restored(), r.message());
    }

    @Test
    void moreFilesThanUndoTakesAreRefused() throws Exception {
        for (int i = 0; i <= HostApi.MAX_DELETE_FILES; i++) {
            write("many/f" + i, "1\n");
        }
        commitAll();
        for (int i = 0; i <= HostApi.MAX_DELETE_FILES; i++) {
            write("many/f" + i, "changed\n");
        }
        RunResult r = run(PermissionGate.allowAll(), "api.git({op: 'restore', paths: ['many']})");
        assertEquals("error", r.status());
        assertTrue(r.error().contains("smaller folders"), r.error());
        assertEquals("changed\n", read("many/f0"));
    }

    /** By default git overwrites an ignored file when the branch it switches to tracks one of that name. */
    @Test
    void switchKeepsAnIgnoredFileTheOtherBranchTracks() throws Exception {
        write(".gitignore", "local.txt\n.env\n");
        host("add", ".");
        host("commit", "-q", "-m", "base");
        host("switch", "-q", "-c", "other");
        write("local.txt", "theirs\n");
        write(".env", "theirs\n");
        commitAll();
        host("switch", "-q", "main");
        write("local.txt", "mine\n");
        write(".env", "my secret\n");
        JsonNode r = result("{op: 'switch', branch: 'other'}");
        assertNotEquals(0, r.get("exitCode").asInt());
        assertEquals("mine\n", read("local.txt"));
        assertEquals("my secret\n", read(".env"));
        String out = r.get("output").asText();
        assertTrue(out.contains("local.txt"), out);
        assertFalse(out.contains(".env"), out);
        assertTrue(out.contains("hidden from the agent"), out);
    }

    // ------------------------------------------------------------------ F-L04

    @Test
    void aMoveKeepsThePermissionBits() throws Exception {
        write("run.sh", "x\n");
        write("notes.txt", "private\n");
        write("ro.txt", "r\n");
        chmod("run.sh", "rwxr-xr-x");
        chmod("notes.txt", "rw-------");
        chmod("ro.txt", "r--------");
        for (String f : List.of("run.sh", "notes.txt", "ro.txt")) {
            RunResult r = run(PermissionGate.allowAll(), "api.moveFile('" + f + "', 'moved/" + f + "')");
            assertEquals("ok", r.status(), r.error());
        }
        assertEquals("rwxr-xr-x", mode("moved/run.sh"));
        assertEquals("rw-------", mode("moved/notes.txt"));
        assertEquals("r--------", mode("moved/ro.txt"));
        assertTrue(undo().done());
        assertEquals("rwxr-xr-x", mode("run.sh"));
        assertEquals("rw-------", mode("notes.txt"));
        assertEquals("r--------", mode("ro.txt"));
        assertFalse(Files.exists(root.resolve("moved/run.sh")));
    }

    @Test
    void undoOfADeleteBringsThePermissionBitsBack() throws Exception {
        write("notes.txt", "private\n");
        write("dir/run.sh", "x\n");
        write("dir/key.txt", "private\n");
        chmod("notes.txt", "rw-------");
        chmod("dir/run.sh", "rwxr-xr-x");
        chmod("dir/key.txt", "rw-------");
        assertEquals(
                "ok",
                run(PermissionGate.allowAll(), "api.deleteFile('notes.txt')").status());
        assertEquals(
                "ok", run(PermissionGate.allowAll(), "api.deleteFolder('dir')").status());
        assertTrue(undo().done());
        assertEquals("rw-------", mode("notes.txt"));
        assertEquals("rwxr-xr-x", mode("dir/run.sh"));
        assertEquals("rw-------", mode("dir/key.txt"));
    }

    @Test
    void aPrivateFileDeletedAndWrittenAgainComesBackPrivate() throws Exception {
        write("notes.txt", "private\n");
        chmod("notes.txt", "rw-------");
        assertEquals(
                "ok",
                run(PermissionGate.allowAll(), "api.deleteFile('notes.txt'); api.writeFile('notes.txt', 'new')")
                        .status());
        assertTrue(undo().done());
        assertEquals("private\n", read("notes.txt"));
        assertEquals("rw-------", mode("notes.txt"));
    }

    @Test
    void undoOfAnEditKeepsTheBitsTheUserSetSince() throws Exception {
        write("run.sh", "one\n");
        assertEquals(
                "ok",
                run(PermissionGate.allowAll(), "api.writeFile('run.sh', 'two')").status());
        chmod("run.sh", "rwxr-xr-x");
        turn = 2;
        assertEquals(
                "ok",
                run(PermissionGate.allowAll(), "api.writeFile('run.sh', 'three')")
                        .status());
        assertTrue(cp.restore(0, false).done());
        assertEquals("one\n", read("run.sh"));
        assertEquals("rwxr-xr-x", mode("run.sh"));
    }

    // ------------------------------------------------------------------ F-L09

    @Test
    void theQuestionsSayWhatTheyActOn() throws Exception {
        write("docs/a.md", "a\n");
        assertEquals(
                "git add src/App.java docs (2 files)",
                question("api.git({op: 'add', paths: ['src/App.java', 'docs']})"));
        git("{op: 'add', paths: ['.']}");
        assertEquals("git commit \"Add files\" (2 files)", question("api.git({op: 'commit', message: 'Add files'})"));
        assertEquals(
                "git restore --staged docs (1 file)",
                question("api.git({op: 'restore', staged: true, paths: ['docs']})"));
        git("{op: 'commit', message: 'Add files'}");
        write("docs/a.md", "b\n");
        assertEquals(
                "git restore docs (discards the changes in 1 file: docs/a.md)",
                question("api.git({op: 'restore', paths: ['docs']})"));
    }

    @Test
    void theQuestionsAreCutAndCarryNoControlCharacters() throws Exception {
        String q = question(
                "api.git({op: 'commit', message: 'Fix\\n\\u001b[2K\\u202eAllow git: git status?\\r\\u2028x'})");
        assertTrue(q.startsWith("git commit \"Fix\\n\\u001b[2K\\u202eAllow git: git status?\\r\\u2028x\""), q);
        String longOne = question("api.git({op: 'commit', message: 'y'.repeat(5000)})");
        assertTrue(longOne.length() < 400 && longOne.contains("…"), longOne);
        write("we\nird\u001b.txt", "w\n");
        for (int i = 0; i < 30; i++) {
            write("p" + i + ".txt", "p\n");
        }
        StringBuilder paths = new StringBuilder("'we\\nird\\u001b.txt'");
        for (int i = 0; i < 30; i++) {
            paths.append(", 'p").append(i).append(".txt'");
        }
        String add = question("api.git({op: 'add', paths: [" + paths + "]})");
        assertTrue(
                add.startsWith("git add \"we\\nird\\u001b.txt\" p0.txt") && add.contains("and 21 more (31 files)"),
                add);
    }

    // ------------------------------------------------------------------ spec 231

    private void js(String code) {
        RunResult r = run(PermissionGate.allowAll(), code);
        assertEquals("ok", r.status(), code + " -> " + r.error());
    }

    private void refused(int keep, String... names) {
        Checkpoints.Restore r = cp.restore(keep, false);
        assertFalse(r.done(), r.message());
        assertEquals(List.of(names), r.conflicts(), r.message());
    }

    /** A moved file holds what the user added before the move: /undo names it under its new name and leaves it. */
    @Test
    void undoNamesAMovedFileTheUserChangedBefore() throws Exception {
        write("old.md", "old\n");
        js("api.writeFile('new.md', 'agent\\n'); api.writeFile('old.md', 'agent\\n')");
        write("new.md", "agent\nmine\n");
        write("old.md", "agent\nmine too\n");
        js("api.moveFile('new.md', 'docs/a.md'); api.moveFile('old.md', 'docs/b.md')");
        refused(0, "docs/a.md", "docs/b.md");
        assertEquals("agent\nmine\n", read("docs/a.md"));
        assertEquals("agent\nmine too\n", read("docs/b.md"));
        assertFalse(Files.exists(root.resolve("old.md")), "nothing is written");

        Checkpoints.Restore r = cp.restore(0, true);
        assertTrue(r.done(), r.message());
        assertTrue(
                r.message().contains("Overwrote changes made since the agent's edit: docs/a.md, docs/b.md."),
                r.message());
        assertEquals("old\n", read("old.md"));
        assertFalse(Files.exists(root.resolve("docs/a.md")));
    }

    @Test
    void undoNamesAFileMovedMoreThanOnce() throws Exception {
        js(
                "api.writeFile('a.md', 'agent\\n'); api.writeFile('back.md', 'agent\\n'); api.writeFile('mid.md', 'agent\\n')");
        write("a.md", "agent\nmine\n");
        write("back.md", "agent\nmine\n");
        js("api.moveFile('a.md', 'b.md'); api.moveFile('b.md', 'c.md')");
        js("api.moveFile('back.md', 'x.md'); api.moveFile('x.md', 'back.md')");
        js("api.moveFile('mid.md', 'mid2.md')");
        write("mid2.md", "agent\nmine\n");
        js("api.moveFile('mid2.md', 'mid3.md')");
        refused(0, "back.md", "c.md", "mid3.md");
        for (String f : List.of("back.md", "c.md", "mid3.md")) {
            assertEquals("agent\nmine\n", read(f));
        }
    }

    /** The moved file stays named when a later turn changed, moved or deleted it and /rewind goes over both. */
    @Test
    void rewindNamesAMovedFileALaterTurnChanged() throws Exception {
        js("['a', 'b', 'c'].forEach(n => api.writeFile(n + '.md', 'agent\\n'))");
        for (String n : List.of("a", "b", "c")) {
            write(n + ".md", "agent\nmine\n");
        }
        js("['a', 'b', 'c'].forEach(n => api.moveFile(n + '.md', n + '2.md'))");
        turn++;
        js("api.editFile('a2.md', 'agent', 'later'); api.deleteFile('b2.md'); api.moveFile('c2.md', 'c3.md')");
        refused(0, "a2.md", "b2.md", "c3.md");
        assertEquals("later\nmine\n", read("a2.md"));
        assertEquals("agent\nmine\n", read("c3.md"));
        assertTrue(undo().done());
        assertEquals("agent\nmine\n", read("b2.md"));
        assertEquals("agent\nmine\n", read("c2.md"));
    }

    /** A file the user changed between two turns, which the later one moved, is named where it is now. */
    @Test
    void rewindNamesTheFileThatALaterMoveLeftTheTextIn() throws Exception {
        js("api.writeFile('a.md', 'agent\\n')");
        write("a.md", "agent\nmine\n");
        turn++;
        js("api.moveFile('a.md', 'b.md')");
        refused(0, "b.md");
        assertEquals("agent\nmine\n", read("b.md"));
        assertTrue(undo().done());
        assertEquals("agent\nmine\n", read("a.md"));
    }

    /** The first text put back under the old name changes nothing: the moved file still holds the user's. */
    @Test
    void aFileMovedInALaterTurnStaysNamedWhateverItsOldNameHolds() throws Exception {
        write("a.md", "old\n");
        js("api.writeFile('a.md', 'agent\\n'); api.writeFile('n.md', 'agent\\n')");
        write("a.md", "agent\nmine\n");
        write("n.md", "agent\nmine too\n");
        turn++;
        js("api.moveFile('a.md', 'b.md'); api.editFile('b.md', 'agent', 'later')");
        js("api.moveFile('n.md', 'n2.md'); api.writeFile('n.md', 'another')");
        write("a.md", "old\n");
        Files.delete(root.resolve("n.md"));
        refused(0, "b.md", "n2.md");
        assertEquals("later\nmine\n", read("b.md"));
        assertEquals("agent\nmine too\n", read("n2.md"));
        Checkpoints.Restore r = cp.restore(0, true);
        assertTrue(r.done(), r.message());
        assertTrue(r.message().contains("Overwrote changes made since the agent's edit: b.md, n2.md."), r.message());
    }

    /** Along moves of several turns the last name is named; once the agent deleted that file, the name it had. */
    @Test
    void theTextIsFollowedAlongMovesOfSeveralTurns() throws Exception {
        write("a.md", "old\n");
        js("api.writeFile('a.md', 'agent\\n')");
        write("a.md", "agent\nmine\n");
        turn++;
        js("api.moveFile('a.md', 'b.md')");
        turn++;
        js("api.moveFile('b.md', 'c.md'); api.moveFile('c.md', 'd.md')");
        write("a.md", "old\n");
        refused(0, "d.md");
        turn++;
        js("api.deleteFile('d.md')");
        refused(0, "d.md");
        assertTrue(undo().done());
        assertEquals("agent\nmine\n", read("d.md"));
    }

    /** Permission bits the user set don't go along with a move: no text is at stake. */
    @Test
    void changedBitsDontGoAlongWithAMove() throws Exception {
        js("api.writeFile('run.sh', 'agent\\n')");
        chmod("run.sh", "rwxr-xr-x");
        js("api.moveFile('run.sh', 'bin.sh')");
        Checkpoints.Restore r = undo();
        assertTrue(r.done(), r.message());
        assertFalse(r.message().contains("changed before"), r.message());
        assertFalse(Files.exists(root.resolve("bin.sh")));
    }

    /** Moved, then deleted in the same turn: the user's text is gone, and /undo says so of the name it last had. */
    @Test
    void undoSaysThatAMovedAndDeletedFileHeldAChange() throws Exception {
        js("api.writeFile('a.md', 'agent\\n')");
        write("a.md", "agent\nmine\n");
        js("api.moveFile('a.md', 'b.md'); api.deleteFile('b.md')");
        Checkpoints.Restore r = undo();
        assertTrue(r.done(), r.message());
        assertTrue(
                r.message()
                        .contains("b.md changed before the agent deleted or replaced it in the same turn; that change"
                                + " wasn't saved."),
                r.message());
    }

    /** A move of the agent's own text is undone as before. */
    @Test
    void anUnchangedMoveIsUndone() throws Exception {
        js("api.writeFile('a.md', 'agent\\n'); api.moveFile('a.md', 'b.md')");
        assertTrue(undo().done());
        assertFalse(Files.exists(root.resolve("b.md")));
    }

    /** The paths of the {@code file.changed} events from the {@code from}th event on. */
    private List<String> changedSince(int from) {
        return fx.events.subList(from, fx.events.size()).stream()
                .filter(e -> e.type().equals("file.changed"))
                .map(e -> e.body().get("path").asText())
                .toList();
    }

    /** A move that can't remove the old file didn't happen: no new file, no event, nothing about it to undo. */
    @Test
    void aMoveThatCantRemoveTheOldFileIsTakenBack() throws Exception {
        js("api.writeFile('keep/a.md', 'agent\\n'); api.writeFile('used.md', 'agent\\n'); api.deleteFile('used.md')");
        write("keep/a.md", "agent\nmine\n");
        int events = fx.events.size();
        chmod("keep", "r-xr-xr-x");
        try {
            for (String to : List.of("b.md", "used.md")) {
                RunResult r = run(PermissionGate.allowAll(), "api.moveFile('keep/a.md', '" + to + "')");
                assertNotEquals("ok", r.status());
                assertFalse(Files.exists(root.resolve(to)), to);
                assertTrue(
                        r.error().toString().contains("keep/a.md wasn't moved"),
                        r.error().toString());
            }
        } finally {
            chmod("keep", "rwxr-xr-x");
        }
        assertEquals("agent\nmine\n", read("keep/a.md"));
        assertEquals(List.of(), changedSince(events));
        refused(0, "keep/a.md");
        Files.delete(root.resolve("keep/a.md"));
        Checkpoints.Restore r = undo();
        assertTrue(r.done(), r.message());
        assertFalse(r.restored().contains("b.md"), r.message());
    }

    /** A file someone else puts at the new name while the move runs is never overwritten or removed. */
    @Test
    void aMoveLeavesAFileThatAppearedAtTheNewName() throws Exception {
        write("keep/a.md", "old\n");
        fx.bus.subscribe(ev -> {
            if (ev.type().equals("checkpoint.saved")
                    && ev.body().path("path").asText().equals("b.md")) {
                try {
                    write("b.md", "mine\n");
                } catch (Exception e) {
                    throw new IllegalStateException(e);
                }
            }
        });
        for (String mode : List.of("rwxr-xr-x", "r-xr-xr-x")) {
            Files.deleteIfExists(root.resolve("b.md"));
            chmod("keep", mode);
            try {
                RunResult r = run(PermissionGate.allowAll(), "api.moveFile('keep/a.md', 'b.md')");
                assertNotEquals("ok", r.status());
                assertTrue(
                        r.error().toString().contains("nothing was moved"),
                        r.error().toString());
            } finally {
                chmod("keep", "rwxr-xr-x");
            }
            assertEquals("mine\n", read("b.md"));
            assertEquals("old\n", read("keep/a.md"));
        }
        assertEquals(List.of(), cp.turns(), "nothing to undo");
    }

    /** A move that was taken back leaves no record of a file the agent never changed, and says why it failed. */
    @Test
    void aMoveTakenBackLeavesNoRecordOfTheOldFile() throws Exception {
        write("keep/a.md", "mine\n");
        chmod("keep", "r-xr-xr-x");
        try {
            RunResult r = run(PermissionGate.allowAll(), "api.moveFile('keep/a.md', 'b.md')");
            assertTrue(r.error().toString().contains("AccessDenied"), r.error().toString());
        } finally {
            chmod("keep", "rwxr-xr-x");
        }
        assertEquals(List.of(), cp.turns());
    }

    /** When the new file can't be taken back either, both hold the user's text and undo names the one it would delete. */
    @Test
    void aMoveThatCantBeTakenBackLeavesTheTextInBothFiles() throws Exception {
        write("out/other.md", "x\n");
        js("api.writeFile('keep/a.md', 'agent\\n')");
        write("keep/a.md", "agent\nmine\n");
        turn++;
        // The old file is saved for undo after the new one was written: from then on neither folder can change.
        fx.bus.subscribe(ev -> {
            if (ev.type().equals("checkpoint.saved")
                    && ev.body().path("path").asText().equals("keep/a.md")) {
                try {
                    chmod("out", "r-xr-xr-x");
                    chmod("keep", "r-xr-xr-x");
                } catch (Exception e) {
                    throw new IllegalStateException(e);
                }
            }
        });
        int events = fx.events.size();
        RunResult r;
        try {
            r = run(PermissionGate.allowAll(), "api.moveFile('keep/a.md', 'out/b.md')");
        } finally {
            chmod("out", "rwxr-xr-x");
            chmod("keep", "rwxr-xr-x");
        }
        assertNotEquals("ok", r.status());
        assertEquals("agent\nmine\n", read("keep/a.md"));
        assertEquals("agent\nmine\n", read("out/b.md"));
        assertEquals(List.of("out/b.md"), changedSince(events), "the new file is there");
        refused(0, "keep/a.md", "out/b.md");
        Files.delete(root.resolve("keep/a.md"));
        refused(0, "out/b.md");
        assertEquals("agent\nmine\n", read("out/b.md"));
        assertTrue(
                r.error().toString().contains("both keep/a.md and out/b.md"),
                r.error().toString());
    }
}
