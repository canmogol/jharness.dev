package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeFalse;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.events.Origin;
import dev.jharness.security.Decision;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.PermissionGate;
import dev.jharness.security.Spelling;
import java.nio.file.Files;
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
 * Spec 234: {@code api.moveFile} gives a file its own name in another letter case. On a disk that ignores case (macOS) this
 * is that disk's own behaviour; on another one the test takes two spellings for one entry, as such a disk
 * does, and the rest is real.
 */
class CaseRenameTest {

    @TempDir
    Path tmp;

    Fixture fx;
    Path root;
    FilePolicy policy;
    Checkpoints cp;
    AgentIsolate iso;
    boolean ignoresCase;
    int turn = 1;

    @BeforeEach
    void setUp() throws Exception {
        fx = new Fixture(tmp);
        root = fx.ws.root();
        policy = new FilePolicy(fx.ws, List.of(), List.of("Secret.js", "src/Hidden.js"), tmp.resolve("home"));
        iso = Fixture.isolate(Fixture.profile(Map.of()), fx.bus);
        ignoresCase = Files.exists(root.resolve("SRC/app.JAVA"));
        useDisk(
                ignoresCase
                        ? CaseRename::oneEntry
                        : (a, b) -> Files.isRegularFile(a)
                                && Spelling.same(
                                        a.getFileName().toString(),
                                        b.getFileName().toString())
                                && CaseRename.listed(a)
                                && !CaseRename.listed(b));
        Files.writeString(root.resolve("price.js"), "text\n");
        Files.setPosixFilePermissions(root.resolve("price.js"), PosixFilePermissions.fromString("rwx------"));
    }

    private void useDisk(java.util.function.BiPredicate<Path, Path> oneEntry) {
        cp = new Checkpoints(
                Checkpoints.rootFor(tmp.resolve("home"), root, "s-234"),
                root,
                fx.bus,
                () -> Origin.main(turn),
                oneEntry);
    }

    @AfterEach
    void tearDown() {
        iso.close();
    }

    private RunResult run(PermissionGate gate, String js) {
        return iso.run(js, new ApiServices(policy, gate, fx.bus, () -> Origin.main(turn), fx.search, fx.git, cp));
    }

    private void js(String js) {
        RunResult r = run(PermissionGate.allowAll(), js);
        assertEquals("ok", r.status(), js + " -> " + r.error());
    }

    private String refused(String js) {
        RunResult r = run(PermissionGate.allowAll(), js);
        assertEquals("error", r.status(), js + " -> " + r.value());
        return r.error();
    }

    /** The names in a folder that spell {@code price.js}. */
    private List<String> names(String folder) throws Exception {
        try (var l = Files.list(root.resolve(folder))) {
            return l.map(p -> p.getFileName().toString())
                    .filter(n -> n.equalsIgnoreCase("price.js"))
                    .sorted()
                    .toList();
        }
    }

    private void undone(int keep) {
        Checkpoints.Restore r = cp.restore(keep, false);
        assertTrue(r.done(), r.message());
    }

    @Test
    void theFileGetsTheNewNameAndUndoBringsTheOldOneBack() throws Exception {
        js("api.moveFile('price.js', 'Price.js')");
        assertEquals(List.of("Price.js"), names("."));
        assertEquals("text\n", Files.readString(root.resolve("Price.js")));
        assertEquals(
                "rwx------", PosixFilePermissions.toString(Files.getPosixFilePermissions(root.resolve("Price.js"))));
        String diff = cp.diff(1);
        assertTrue(diff.contains("--- a/price.js") && diff.contains("+++ b/Price.js"), diff);
        assertEquals(
                2,
                fx.events.stream().filter(e -> e.type().equals("file.changed")).count());
        undone(0);
        assertEquals(List.of("price.js"), names("."));
        assertEquals("text\n", Files.readString(root.resolve("price.js")));
        assertEquals(
                "rwx------", PosixFilePermissions.toString(Files.getPosixFilePermissions(root.resolve("price.js"))));
    }

    @Test
    void editsBeforeAndAfterAreUndoneWithIt() throws Exception {
        js("api.writeFile('price.js', 'first\\n'); api.moveFile('price.js', 'Price.js');"
                + " api.writeFile('Price.js', 'second\\n')");
        assertEquals(List.of("Price.js"), names("."));
        turn = 2;
        js("api.moveFile('Price.js', 'PRICE.js'); api.writeFile('PRICE.js', 'third\\n')");
        assertEquals(List.of("PRICE.js"), names("."));
        undone(1);
        assertEquals(List.of("Price.js"), names("."));
        assertEquals("second\n", Files.readString(root.resolve("Price.js")));
        turn = 2;
        js("api.moveFile('Price.js', 'price.js')");
        undone(0);
        assertEquals(List.of("price.js"), names("."));
        assertEquals("text\n", Files.readString(root.resolve("price.js")));
    }

    @Test
    void thereAndBackLeavesNothingToUndo() throws Exception {
        js("api.moveFile('price.js', 'Price.js'); api.moveFile('Price.js', 'price.js')");
        assertEquals(List.of("price.js"), names("."));
        undone(0);
        assertEquals(List.of("price.js"), names("."));
        assertEquals("text\n", Files.readString(root.resolve("price.js")));
    }

    /** Someone else's text isn't lost: /undo stops, as for any other file. */
    @Test
    void aFileThatChangedSinceStopsTheUndo() throws Exception {
        js("api.moveFile('price.js', 'Price.js')");
        Files.writeString(root.resolve("Price.js"), "mine\n");
        assertFalse(cp.restore(0, false).done());
        assertEquals("mine\n", Files.readString(root.resolve("Price.js")));
    }

    /** A new spelling by someone else; Java's own move takes the two names for one file and does nothing. */
    private void spell(String from, String to) throws Exception {
        Files.move(root.resolve(from), root.resolve("between.tmp"));
        Files.move(root.resolve("between.tmp"), root.resolve(to));
    }

    /** /undo stops at the spelling that is there now, names it, and with --force gives the file its old name. */
    private void stopsThenForced(int keep, String is, String was, String text) throws Exception {
        Checkpoints.Restore r = cp.restore(keep, false);
        assertFalse(r.done(), r.message());
        assertEquals(List.of(was), r.conflicts());
        // Nobody need have changed anything: git gives a file its index's spelling, for the agent too.
        String said = "Not undone: " + was + " has another spelling now (" + is + ") than the agent left.";
        assertEquals(
                said + " Use --force to put the old name and text back, over what " + is + " holds now.", r.message());
        assertEquals(
                said
                        + " Run the same command with --force in the terminal to put the old name and text back, over what "
                        + is + " holds now.",
                r.browserMessage());
        assertEquals(List.of(is), names("."));
        r = cp.restore(keep, true);
        assertTrue(r.done(), r.message());
        assertTrue(
                r.message().contains(was + " has its old name and text again, over what " + is + " held."),
                r.message());
        assertFalse(r.message().contains("Overwrote changes"), r.message());
        assertEquals(List.of(was), names("."));
        assertEquals(text, Files.readString(root.resolve(was)));
    }

    @Test
    void aSpellingTheUserGaveItLaterStopsTheUndo() throws Exception {
        js("api.moveFile('price.js', 'Price.js')");
        spell("Price.js", "PRICE.js");
        stopsThenForced(0, "PRICE.js", "price.js", "text\n");
        assertEquals(
                "rwx------", PosixFilePermissions.toString(Files.getPosixFilePermissions(root.resolve("price.js"))));
    }

    /** What {@code api.git} restore of the folder leaves of {@code Price.js}: git's index names it {@code price.js}. */
    private void gitRestores(String text) throws Exception {
        if (ignoresCase) {
            js("api.git({op: 'restore', paths: ['.']})");
        } else {
            Path p = root.resolve("Price.js");
            Map<Path, String> before = Map.of(p, cp.stamp(p));
            boolean first = cp.beforeChange(turn, p, "Price.js");
            Files.delete(p);
            Files.writeString(root.resolve("price.js"), text);
            cp.settle(turn, before, first ? List.of(p) : List.of());
        }
        assertEquals(List.of("price.js"), names("."));
        assertEquals(text, Files.readString(root.resolve("price.js")));
    }

    private void commitPrice() throws Exception {
        git("add", "price.js");
        git("commit", "-q", "-m", "price");
    }

    @Test
    void theSpellingOfGitsIndexStopsTheUndo() throws Exception {
        commitPrice();
        js("api.moveFile('price.js', 'Price.js')");
        turn = 2;
        js("api.writeFile('Price.js', 'edited\\n')");
        gitRestores("text\n");
        stopsThenForced(1, "price.js", "Price.js", "text\n");
        undone(0);
        assertEquals(List.of("price.js"), names("."));
    }

    /** git gets the name the disk has, which its index doesn't know: the old name restores nothing, and that is said. */
    @Test
    void aRestoreByTheOldNameIsRefused() throws Exception {
        assumeTrue(ignoresCase, "here the old name is another file");
        commitPrice();
        js("api.moveFile('price.js', 'Price.js')");
        js("api.writeFile('Price.js', 'edited\\n')");
        RunResult r = run(PermissionGate.allowAll(), "api.git({op: 'restore', paths: ['price.js']})");
        assertEquals("ok", r.status(), r.error());
        assertTrue(
                r.value().contains("pathspec 'Price.js' did not match any file(s) known to git")
                        && r.value().contains("Nothing was restored."),
                r.value());
        assertEquals(List.of("Price.js"), names("."));
        assertEquals("edited\n", Files.readString(root.resolve("Price.js")));
    }

    /** The turns after {@code keep} have a copy under each name: nothing is touched, forced or not, and it says what works. */
    private void onlyOneTurnAtATime(int keep, String older, String newer, String is, String text) throws Exception {
        List<Integer> turns = cp.turns();
        for (boolean force : new boolean[] {false, true}) {
            Checkpoints.Restore r = cp.restore(keep, force);
            assertEquals(List.of(is), names("."), r.message());
            assertEquals(text, Files.readString(root.resolve(is)));
            assertFalse(r.done(), r.message());
            assertEquals(List.of(), r.restored());
            String said =
                    "Not undone: " + older + " and " + newer + " are one file on this disk, and these turns changed"
                            + " it under both names. Undo one turn at a time instead.";
            assertEquals(said, r.message());
            assertEquals(said, r.browserMessage());
            assertEquals(turns, cp.turns());
        }
    }

    /** Turn 1 renames; turn 2 edits, and git's restore gives the old name back; turn 3 edits under that one. */
    @Test
    void turnsThatChangedItUnderBothNamesAreUndoneOneAtATime() throws Exception {
        commitPrice();
        js("api.moveFile('price.js', 'Price.js')");
        turn = 2;
        js("api.writeFile('Price.js', 'second\\n')");
        gitRestores("text\n");
        turn = 3;
        js("api.writeFile('price.js', 'third\\n')");
        onlyOneTurnAtATime(1, "Price.js", "price.js", "price.js", "third\n");
        undone(2);
        assertEquals(List.of("price.js"), names("."));
        assertEquals("text\n", Files.readString(root.resolve("price.js")));
        stopsThenForced(1, "price.js", "Price.js", "text\n");
        undone(0);
        assertEquals(List.of("price.js"), names("."));
    }

    /** The user gives it a third spelling, under which the agent goes on. */
    @Test
    void aThirdSpellingIsUndoneOneTurnAtATime() throws Exception {
        js("api.moveFile('price.js', 'Price.js')");
        spell("Price.js", "PRICE.js");
        turn = 2;
        js("api.writeFile('PRICE.js', 'second\\n')");
        onlyOneTurnAtATime(0, "price.js", "PRICE.js", "PRICE.js", "second\n");
        undone(1);
        assertEquals(List.of("PRICE.js"), names("."));
        assertEquals("text\n", Files.readString(root.resolve("PRICE.js")));
        stopsThenForced(0, "PRICE.js", "price.js", "text\n");
    }

    /** One turn can't be undone in parts, so there its first copy is the one that counts. */
    @Test
    void bothNamesInOneTurnGiveBackTheFirst() throws Exception {
        commitPrice();
        js("api.moveFile('price.js', 'Price.js'); api.writeFile('Price.js', 'first\\n')");
        turn = 2;
        js("api.writeFile('Price.js', 'second\\n')");
        gitRestores("text\n");
        js("api.writeFile('price.js', 'third\\n')");
        stopsThenForced(1, "price.js", "Price.js", "first\n");
        undone(0);
        assertEquals(List.of("price.js"), names("."));
        assertEquals("text\n", Files.readString(root.resolve("price.js")));
    }

    /** Both turns at once: the old name is there already, with git's text. */
    @Test
    void undoingBothTurnsAfterGitsSpelling() throws Exception {
        js("api.moveFile('price.js', 'Price.js')");
        Path p = root.resolve("Price.js");
        Map<Path, String> before = Map.of(p, cp.stamp(p));
        turn = 2;
        cp.beforeChange(2, p, "Price.js");
        Files.delete(p);
        Files.writeString(root.resolve("price.js"), "text\n");
        cp.settle(2, before, List.of(p));
        assertTrue(cp.restore(0, true).done());
        assertEquals(List.of("price.js"), names("."));
        assertEquals("text\n", Files.readString(root.resolve("price.js")));
    }

    /** What has the name in another spelling and isn't a plain file is the user's to move away. */
    @Test
    void aLinkInAnotherSpellingIsNamed() throws Exception {
        js("api.moveFile('price.js', 'Price.js')");
        Files.delete(root.resolve("Price.js"));
        Files.createSymbolicLink(root.resolve("PRICE.js"), root.resolve("src/App.java"));
        for (boolean force : new boolean[] {false, true}) {
            Checkpoints.Restore r = cp.restore(0, force);
            assertFalse(r.done());
            assertTrue(r.message().contains("move away the link now at PRICE.js"), r.message());
        }
        Files.delete(root.resolve("PRICE.js"));
        assertTrue(cp.restore(0, true).done());
        assertEquals(List.of("price.js"), names("."));
    }

    /** git knows the file by its index's name only, and says so. */
    @Test
    void gitsOwnWordsReachTheAgentForTheNewName() throws Exception {
        git("add", "price.js");
        git("commit", "-q", "-m", "price");
        js("api.moveFile('price.js', 'Price.js')");
        RunResult r = run(PermissionGate.allowAll(), "api.git({op: 'restore', paths: ['Price.js']})");
        assertEquals("ok", r.status(), r.error());
        assertTrue(
                r.value().contains("pathspec 'Price.js' did not match any file(s) known to git")
                        && r.value().contains("Nothing was restored."),
                r.value());
        assertEquals(List.of("Price.js"), names("."));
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

    /** Where the two names aren't one entry any more once the question is answered, a rename would replace the other file. */
    @Test
    void anotherFileAtTheNewNameSurvives() throws Exception {
        assumeFalse(ignoresCase, "two such files can't be on this disk");
        Files.writeString(root.resolve("Price.js"), "another\n");
        int[] asked = {0};
        useDisk((a, b) -> asked[0]++ == 0);
        assertTrue(refused("api.moveFile('price.js', 'Price.js')").contains("nothing was moved"));
        assertEquals(2, asked[0]);
        assertEquals("another\n", Files.readString(root.resolve("Price.js")));
        assertEquals("text\n", Files.readString(root.resolve("price.js")));
        assertEquals(List.of(), cp.turns());
    }

    @Test
    void bothNamesPassTheFilePolicyAndTheQuestion() throws Exception {
        Files.writeString(root.resolve("src/hidden.js"), "x\n");
        Files.writeString(root.resolve("ok.js"), "x\n");
        Files.createSymbolicLink(root.resolve("lnk"), root.resolve("src"));
        // The new name alone is on the deny list where case counts; on macOS the old one is too.
        assertTrue(refused("api.moveFile('src/hidden.js', 'src/Hidden.js')").contains("deny list"));
        assertTrue(refused("api.moveFile('src/hidden.js', 'lnk/Hidden.js')").contains("deny list"));
        assertTrue(refused("api.moveFile('Secret.js', 'secret.js')").contains("deny list"));
        List<String> asked = new ArrayList<>();
        RunResult r = run(
                op -> {
                    asked.add(op.summary() + " " + op.detail());
                    return Decision.deny("no");
                },
                "api.moveFile('ok.js', 'OK.js')");
        assertEquals("error", r.status());
        assertEquals(1, asked.size());
        assertTrue(asked.getFirst().startsWith("move ok.js to OK.js (2 bytes)"), asked.toString());
        assertTrue(asked.getFirst().contains("\"from\":\"ok.js\""), asked.toString());
        assertTrue(CaseRename.listed(root.resolve("ok.js")));
    }

    @Test
    void throughALinkedFolderOnlyTheNameChanges() throws Exception {
        Files.createDirectories(root.resolve("real"));
        Files.move(root.resolve("price.js"), root.resolve("real/price.js"));
        Files.createSymbolicLink(root.resolve("lnk"), root.resolve("real"));
        js("api.moveFile('real/price.js', 'lnk/Price.js')");
        assertEquals(List.of("Price.js"), names("real"));
    }

    /** Two names of one file that are entries of their own aren't one name in two spellings: by the disk's own answer. */
    @Test
    void linksAndSecondNamesAreRefusedAsBefore() throws Exception {
        useDisk(CaseRename::oneEntry);
        Files.createSymbolicLink(root.resolve("link.js"), root.resolve("price.js"));
        assertTrue(refused("api.moveFile('price.js', 'link.js')").contains("same file"));
        assertTrue(refused("api.moveFile('price.js', 'price.js')").contains("same file"));
        Files.createLink(root.resolve("second.js"), root.resolve("price.js"));
        assertTrue(refused("api.moveFile('price.js', 'second.js')").contains("already exists"));
        if (!ignoresCase) {
            Files.createSymbolicLink(root.resolve("Price.js"), root.resolve("price.js"));
            assertTrue(refused("api.moveFile('price.js', 'Price.js')").contains("same file"));
            Files.delete(root.resolve("Price.js"));
            Files.createLink(root.resolve("Price.js"), root.resolve("price.js"));
            assertTrue(refused("api.moveFile('price.js', 'Price.js')").contains("already exists"));
            assertEquals(List.of("Price.js", "price.js"), names("."));
        }
        assertEquals("text\n", Files.readString(root.resolve("price.js")));
    }

    /** What isn't the same name in another letter case, though the disk would take both for one. */
    @Test
    void onlyTheLetterCaseCounts() throws Exception {
        java.util.function.BiPredicate<Path, Path> disk = (a, b) -> true;
        Path file = root.resolve("caf\u00e9.js");
        Files.writeString(file, "x\n");
        Path real = file.toRealPath();
        assertNull(CaseRename.target(fx.ws, real, "cafe\u0301.js", disk), "another normalization");
        assertNull(CaseRename.target(fx.ws, real, "cafe.js", disk));
        assertNull(CaseRename.target(fx.ws, real, "src/CAF\u00c9.js", disk), "another folder");
        assertNotNull(CaseRename.target(fx.ws, real, "./src/../CAF\u00c9.js", disk));
    }
}
