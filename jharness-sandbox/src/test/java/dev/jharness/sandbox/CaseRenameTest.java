package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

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
