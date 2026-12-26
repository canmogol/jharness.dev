package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Origin;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.PermissionGate;
import dev.jharness.security.Spelling;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 234: a file whose name gets another letter case. On a disk that ignores case (macOS) both names are one entry of the
 * folder, and these tests see that disk's own behaviour; on another, {@link #disk} finds files for /undo as such a disk does.
 */
class LetterCaseTest {

    private static final String HOW =
            "; to change only the letter case of a name, move the file to another name first, then to the new one";

    @TempDir
    Path tmp;

    Fixture fx;
    Path root;
    Checkpoints cp;
    AgentIsolate iso;
    boolean ignoresCase;
    int turn = 1;

    @BeforeEach
    void setUp() throws Exception {
        fx = new Fixture(tmp);
        root = fx.ws.root();
        cp = new Checkpoints(
                Checkpoints.rootFor(tmp.resolve("home"), root, "s-234"),
                root,
                fx.bus,
                () -> Origin.main(turn),
                this::disk);
        iso = Fixture.isolate(Fixture.profile(Map.of()), fx.bus);
        ignoresCase = Files.exists(root.resolve("SRC/app.JAVA"));
        Files.writeString(root.resolve("price.js"), "text\n");
        Files.setPosixFilePermissions(root.resolve("price.js"), PosixFilePermissions.fromString("rwx------"));
    }

    @AfterEach
    void tearDown() {
        iso.close();
    }

    private RunResult run(String js) {
        return iso.run(
                js,
                new ApiServices(
                        FilePolicy.workspaceOnly(fx.ws),
                        PermissionGate.allowAll(),
                        fx.bus,
                        () -> Origin.main(turn),
                        fx.search,
                        fx.git,
                        cp));
    }

    private void js(String js) {
        RunResult r = run(js);
        assertEquals("ok", r.status(), js + " -> " + r.error());
    }

    private String refused(String js) {
        RunResult r = run(js);
        assertEquals("error", r.status(), js + " -> " + r.value());
        return r.error();
    }

    /** The files of the folder, but for the fixture's. */
    private List<String> names() throws Exception {
        try (var l = Files.list(root)) {
            return l.filter(Files::isRegularFile)
                    .map(p -> p.getFileName().toString())
                    .sorted()
                    .toList();
        }
    }

    private void isBack() throws Exception {
        assertEquals(List.of("price.js"), names());
        assertEquals("text\n", Files.readString(root.resolve("price.js")));
        assertEquals(
                "rwx------", PosixFilePermissions.toString(Files.getPosixFilePermissions(root.resolve("price.js"))));
    }

    @Test
    void aMoveToAnotherLetterCaseOfItsNameSaysHow() throws Exception {
        assertEquals(
                "from and to are the same file" + HOW,
                HostApi.sameFile(root.resolve("Price.js"), root.resolve("price.js")));
        if (!ignoresCase) {
            js("api.moveFile('price.js', 'Price.js')");
            assertEquals(List.of("Price.js"), names());
            return;
        }
        assertTrue(refused("api.moveFile('price.js', 'Price.js')").contains("from and to are the same file" + HOW));
        assertEquals(List.of(), cp.turns());
        isBack();
    }

    /** The way round helps none of these: they are the very name, another normalization of it, or a link. */
    @Test
    void anyOtherMoveToTheSameFileIsRefusedAsBefore() throws Exception {
        Path file = root.resolve("price.js");
        String said = "from and to are the same file";
        assertEquals(said, HostApi.sameFile(file, file));
        assertEquals(said, HostApi.sameFile(root.resolve("cafe\u0301.js"), root.resolve("caf\u00e9.js")));
        assertTrue(refused("api.moveFile('price.js', 'price.js')").contains(said));
        Files.createSymbolicLink(root.resolve("link.js"), file);
        String link = refused("api.moveFile('price.js', 'link.js')");
        assertTrue(link.contains(said) && !link.contains(HOW), link);
        if (!ignoresCase) {
            Files.createSymbolicLink(root.resolve("Price.js"), file);
            link = refused("api.moveFile('price.js', 'Price.js')");
            assertTrue(link.contains(said) && !link.contains(HOW), link);
        }
        Files.createLink(root.resolve("second.js"), file);
        assertTrue(refused("api.moveFile('price.js', 'second.js')").contains("already exists"));
    }

    private Checkpoints.Restore undo(int keep, boolean force) {
        Checkpoints.Restore r = cp.restore(keep, force);
        assertTrue(r.done(), r.message());
        return r;
    }

    /** It stops first, as the old name seems changed since; nothing is touched. Forced, it is all back. */
    private void stopsThenForced(int keep) throws Exception {
        List<String> before = names();
        assertFalse(cp.restore(keep, false).done());
        assertEquals(before, names());
        undo(keep, true);
    }

    /** The two moves the message names. The new name must go before the old one is back, or the file goes with it. */
    @Test
    void twoMovesInOneTurnAreUndone() throws Exception {
        js("api.moveFile('price.js', 'tmp.js'); api.moveFile('tmp.js', 'Price.js')");
        assertEquals(List.of("Price.js"), names());
        assertEquals(List.of("tmp.js", "price.js", "Price.js"), undo(0, false).restored());
        isBack();
    }

    @Test
    void twoMovesInTwoTurnsAreUndone() throws Exception {
        for (boolean atOnce : new boolean[] {false, true}) {
            turn = 1;
            js("api.moveFile('price.js', 'tmp.js')");
            turn = 2;
            js("api.moveFile('tmp.js', 'Price.js')");
            if (!atOnce) {
                undo(1, false);
                assertEquals(List.of("tmp.js"), names());
            }
            undo(0, false);
            isBack();
        }
    }

    @Test
    void twoMovesAndAnEditAreUndone() throws Exception {
        js("api.moveFile('price.js', 'tmp.js'); api.moveFile('tmp.js', 'Price.js');"
                + " api.writeFile('Price.js', 'edited\\n')");
        stopsThenForced(0);
        isBack();
    }

    /** With the same text the old name seems back already; with another it seems changed since. */
    @Test
    void aFileMadeUnderTheOtherSpellingAfterADeleteIsUndone() throws Exception {
        js("api.deleteFile('price.js'); api.writeFile('Price.js', 'text\\n')");
        Files.setPosixFilePermissions(root.resolve("Price.js"), PosixFilePermissions.fromString("rwx------"));
        cp.afterChange(1, root.resolve("Price.js"));
        undo(0, false);
        isBack();
        js("api.deleteFile('price.js'); api.writeFile('Price.js', 'another\\n')");
        stopsThenForced(0);
        isBack();
    }

    /** The files of a folder whose name got another letter case. The folder may keep the new one; the files are all there. */
    @Test
    void aFolderSpelledAnewLosesNoFile() throws Exception {
        Files.createDirectories(root.resolve("lib"));
        Files.writeString(root.resolve("lib/a.js"), "a\n");
        Files.writeString(root.resolve("lib/b.js"), "b\n");
        js("['a', 'b'].forEach(n => api.moveFile('lib/' + n + '.js', 'tmp/' + n + '.js'));");
        Files.delete(root.resolve("lib"));
        js("['a', 'b'].forEach(n => api.moveFile('tmp/' + n + '.js', 'Lib/' + n + '.js'));");
        undo(0, false);
        for (String n : List.of("a", "b")) {
            Path there = disk(root.resolve("lib/" + n + ".js"));
            assertEquals(n + "\n", Files.readString(there));
        }
    }

    /** git's restore of the folder gives the file its index's name again, which the agent's new name then leads to. */
    @Test
    void gitsSpellingIsntTakenForTheAgentsFile() throws Exception {
        git("add", "price.js");
        git("commit", "-q", "-m", "price");
        js("api.moveFile('price.js', 'tmp.js'); api.moveFile('tmp.js', 'Price.js')");
        if (ignoresCase) {
            // git leaves a file alone, its name too, while the text is the index's; and in the turn of the moves
            // api.git doesn't restore it, as it can't tell whose change it is.
            js("api.writeFile('Price.js', 'edited\\n')");
            turn = 2;
            js("api.git({op: 'restore', paths: ['.']})");
        } else {
            Path p = root.resolve("Price.js");
            Map<Path, String> before = Map.of(p, Checkpoints.stamp(p));
            cp.beforeChange(1, p, "Price.js");
            spell("Price.js", "price.js");
            cp.settle(1, before, List.of());
        }
        assertEquals(List.of("price.js"), names());
        stopsThenForced(0);
        isBack();
    }

    /** A spelling the user gave the file since: whose it is isn't known, so it isn't removed unasked. */
    @Test
    void theUsersSpellingIsAConflict() throws Exception {
        js("api.moveFile('price.js', 'tmp.js'); api.moveFile('tmp.js', 'Price.js')");
        spell("Price.js", "PRICE.js");
        stopsThenForced(0);
        isBack();
        turn = 2;
        js("api.writeFile('New.js', 'new\\n')");
        spell("New.js", "new.js");
        Checkpoints.Restore r = cp.restore(1, false);
        assertFalse(r.done(), r.message());
        assertEquals(List.of("New.js"), r.conflicts());
        assertEquals("new\n", Files.readString(root.resolve("new.js")));
    }

    /** Run again, an undo that couldn't finish finds the old name back, which the new one leads to now. */
    @Test
    void anUndoThatStoppedPartWayIsFinished() throws Exception {
        Files.writeString(root.resolve("other.js"), "other\n");
        js("api.moveFile('price.js', 'tmp.js'); api.moveFile('tmp.js', 'Price.js'); api.deleteFile('other.js')");
        Files.createDirectories(root.resolve("other.js"));
        Checkpoints.Restore r = cp.restore(0, true);
        assertFalse(r.done(), "a folder is in the way");
        isBack();
        Files.delete(root.resolve("other.js"));
        undo(0, true);
        assertEquals("other\n", Files.readString(root.resolve("other.js")));
        Files.delete(root.resolve("other.js"));
        isBack();
    }

    /** Java's own move takes the two names for one file and does nothing. */
    private void spell(String from, String to) throws Exception {
        Files.move(root.resolve(from), root.resolve("between.tmp"));
        Files.move(root.resolve("between.tmp"), root.resolve(to));
    }

    private void git(String... args) throws Exception {
        List<String> cmd = new ArrayList<>(List.of("git"));
        cmd.addAll(List.of(args));
        Process p = new ProcessBuilder(cmd)
                .directory(root.toFile())
                .redirectErrorStream(true)
                .start();
        String out = new String(p.getInputStream().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), out);
    }

    /** Where a disk that ignores case finds a path: the entry whose name, and whose folders' names, spell the same. */
    private Path disk(Path p) {
        if (ignoresCase || !p.startsWith(root) || p.equals(root)) {
            return p;
        }
        Path folder = disk(p.getParent());
        Path same = folder.resolve(p.getFileName());
        if (Files.exists(same, LinkOption.NOFOLLOW_LINKS) || !Files.isDirectory(folder)) {
            return same;
        }
        try (var l = Files.list(folder)) {
            return l.filter(e -> Spelling.same(
                            e.getFileName().toString(), p.getFileName().toString()))
                    .findFirst()
                    .orElse(same);
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }
}
