package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import dev.jharness.security.DenyList;
import dev.jharness.security.Workspace;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * A search or listing at or in a real {@code node_modules} or {@code target} folder shows the deny-listed
 * files there, with rg and the Java search; from above a build folder the deny list still applies,
 * which each engine matches in its own way. An rg search that leaves the exclusions off runs with the walk that hides
 * deny-listed files elsewhere, so a folder swapped for a link after the check shows nothing hidden.
 */
class BuildFoldersSearchTest {

    @TempDir
    Path tmp;

    Workspace ws;
    DenyList deny;

    @BeforeEach
    void setUp() throws Exception {
        Path root = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        Files.createDirectories(root.resolve("node_modules/pkg/test"));
        Files.writeString(root.resolve("node_modules/pkg/test/server.key"), "TEST-KEY\n");
        Files.writeString(root.resolve("node_modules/pkg/index.js"), "// TEST-KEY\n");
        Files.createDirectories(root.resolve("app/target/classes"));
        Files.writeString(root.resolve("app/target/classes/out.pem"), "TEST-KEY built\n");
        Files.createDirectories(root.resolve("secrets"));
        Files.writeString(root.resolve("secrets/prod.key"), "TEST-KEY SECRET\n");
        Files.createDirectories(root.resolve("vault/target"));
        Files.writeString(root.resolve("vault/target/v.txt"), "TEST-KEY VAULT\n");
        Files.createSymbolicLink(root.resolve("target"), root.resolve("secrets"));
        ws = new Workspace(root);
        deny = new DenyList(List.of("vault"));
    }

    private Optional<Executable> rg() {
        return Executables.resolve("rg", ws.root());
    }

    private RipgrepSearch ripgrep() {
        return new RipgrepSearch(
                new ProcessRunner(new EventBus("s"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws.root())),
                rg().get(),
                ws,
                Duration.ofSeconds(60),
                deny);
    }

    private static String paths(Search s, Path dir) {
        return s.listFiles(dir, null, 100, true).get("files").toString();
    }

    private static String found(Search s, Path dir) {
        return s.grep("TEST-KEY", dir, null, false, 100, true).get("matches").toString();
    }

    /** In a build folder both engines list and search its deny-listed files; elsewhere they stay out. */
    @Test
    void aSearchInABuildFolderShowsItsDenyListedFiles() {
        List<Search> engines = new java.util.ArrayList<>(List.of(new JavaSearch(ws, deny)));
        if (rg().isPresent()) {
            engines.add(ripgrep());
        }
        for (Search s : engines) {
            String e = s.engine();
            Path nm = ws.root().resolve("node_modules");
            assertTrue(paths(s, nm).contains("node_modules/pkg/test/server.key"), e + paths(s, nm));
            assertTrue(paths(s, nm.resolve("pkg")).contains("server.key"), e);
            assertTrue(found(s, nm).contains("server.key"), e + found(s, nm));
            assertTrue(found(s, ws.root().resolve("app/target")).contains("out.pem"), e);
            assertTrue(found(s, ws.root().resolve("app/target/classes")).contains("out.pem"), e);
            // From above a build folder the deny list still applies (one search, with no walk of the workspace).
            String all = paths(s, ws.root());
            assertTrue(all.contains("node_modules/pkg/index.js"), e + all);
            assertFalse(all.contains("server.key") || all.contains("out.pem") || all.contains("prod.key"), e + all);
            assertFalse(
                    found(s, ws.root()).contains("SECRET")
                            || found(s, ws.root()).contains("VAULT"),
                    e);
            // A folder the deny list names above a target, and a link named target, are no build folders.
            assertFalse(Search.inBuildFolder(ws, deny, ws.root().resolve("vault/target")), e);
            assertFalse(Search.inBuildFolder(ws, deny, ws.root().resolve("target")), e);
            assertFalse(Search.inBuildFolder(ws, deny, ws.root().resolve("secrets")), e);
            assertFalse(Search.inBuildFolder(ws, deny, ws.root()), e);
            assertTrue(Search.inBuildFolder(ws, deny, ws.root().resolve("app/target/classes")), e);
        }
    }

    /** A caller that doesn't say how the folder was given gets the deny list, in a build folder too. */
    @Test
    void theShortCallsApplyTheDenyListInABuildFolder() {
        List<Search> engines = new java.util.ArrayList<>(List.of(new JavaSearch(ws, deny)));
        if (rg().isPresent()) {
            engines.add(ripgrep());
        }
        Path pkg = ws.root().resolve("node_modules/pkg");
        for (Search s : engines) {
            assertEquals(
                    "[\"node_modules/pkg/index.js\"]",
                    s.listFiles(pkg, null, 100).get("files").toString(),
                    s.engine());
            String found = s.grep("TEST-KEY", pkg, null, false, 100).toString();
            assertTrue(found.contains("index.js") && !found.contains("server.key"), s.engine() + found);
        }
    }

    /** In a build folder rg gets no exclusions and runs with the walk; elsewhere it keeps both as before. */
    @Test
    void ripgrepInABuildFolderRunsWithoutExclusionsAndWithTheWalk() {
        assumeTrue(rg().isPresent(), "rg not installed; CI covers this path");
        RipgrepSearch s = ripgrep();
        Path nm = ws.root().resolve("node_modules");
        assertFalse(s.grepArgs("x", nm, null, false).stream().anyMatch(a -> a.startsWith("!")));
        assertFalse(s.listArgs(nm, "*.key").stream().anyMatch(a -> a.startsWith("!")));
        assertTrue(s.grepArgs("x", ws.root(), null, false).contains("!*.key"));
        assertTrue(s.listArgs(ws.root().resolve("target"), null).contains("!*.key"), "a link named target");
        assertSame(ChildSandbox.Grants.NONE, RipgrepSearch.grants(true));
        assertFalse(RipgrepSearch.grants(true).reads().deniedFiles(), "the walk hides deny-listed files elsewhere");
        assertTrue(RipgrepSearch.grants(false).reads().deniedFiles(), "no walk otherwise (D-215)");
    }

    /**
     * A folder checked as a build folder and swapped for a link to a hidden file's folder before rg runs: rg, given no
     * exclusions, reads nothing hidden, since the OS sandbox hides what children may not read.
     */
    @Test
    void aBuildFolderSwappedForALinkBeforeRgRunsShowsNothingHidden() throws Exception {
        assumeTrue(rg().isPresent(), "rg not installed; CI covers this path");
        RipgrepSearch s = ripgrep();
        s.inBuildFolder = d -> true;
        Path link = ws.root().resolve("target");
        String listed = paths(s, link);
        // On Linux the hidden file is an empty stand-in (its name may show, which the file policy drops); on macOS rg
        // can't read it, and a search that read nothing fails.
        String matched;
        try {
            matched = found(s, link);
        } catch (OperationException e) {
            matched = e.getMessage();
        }
        assertFalse(matched.contains("SECRET"), matched);
        assertFalse(listed.contains("SECRET"), listed);
    }

    /**
     * A known limit: the OS sandbox's walk hides a deny-listed link where it leads, a build folder included. With
     * {@code certs/prod.key} a link to {@code node_modules/pkg/test/server.key}, the Java search finds that file and rg,
     * which runs with the walk there, doesn't. This pins what happens today; nothing hidden shows either way.
     */
    @Test
    void ripgrepMissesABuildFolderFileThatADenyListedLinkLeadsTo() throws Exception {
        Files.createDirectories(ws.root().resolve("certs"));
        Files.createSymbolicLink(
                ws.root().resolve("certs/prod.key"), ws.root().resolve("node_modules/pkg/test/server.key"));
        Path nm = ws.root().resolve("node_modules");
        String java = found(new JavaSearch(ws, deny), nm);
        assertTrue(java.contains("server.key") && java.contains("index.js"), java);
        assumeTrue(rg().isPresent(), "rg not installed; CI covers this path");
        String rg = found(ripgrep(), nm);
        assertTrue(rg.contains("index.js"), rg);
        assertFalse(rg.contains("server.key"), rg);
    }

    /**
     * From above a build folder, rg takes a glob with a slash from the workspace's root only, while the deny
     * list matches {@code vault/**} at any depth. So rg shows a file in {@code target/vault}, which is an ordinary file to
     * the agent there; the same folder outside a build folder is left to the file policy's {@code hidden}.
     */
    @Test
    void aFolderGlobFromAboveABuildFolderDiffersBetweenTheEngines() throws Exception {
        Files.createDirectories(ws.root().resolve("app/target/keep"));
        Files.writeString(ws.root().resolve("app/target/keep/v.txt"), "TEST-KEY\n");
        deny = new DenyList(List.of("keep/**"));
        String java = paths(new JavaSearch(ws, deny), ws.root());
        assertFalse(java.contains("app/target/keep/v.txt"), java);
        assumeTrue(rg().isPresent(), "rg not installed; CI covers this path");
        String rg = paths(ripgrep(), ws.root());
        assertTrue(rg.contains("app/target/keep/v.txt"), rg);
        assertFalse(rg.contains("server.key") || rg.contains("out.pem"), rg);
    }
}
