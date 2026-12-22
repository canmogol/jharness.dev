package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 213 (D-249): a deny-listed file inside a real folder named exactly {@code node_modules} or {@code target} in the
 * workspace doesn't keep a folder from being deleted, as the OS sandbox's walk neither hides nor pins it; nothing else
 * changes for a link of that name, another spelling, a folder the deny list itself names and the files beside them. Spec
 * 217 (D-251): the agent's calls by name, listings and searches treat such a file as an ordinary one too, judged where the
 * path really is and as given; JHarness's folder and the home's credential files stay hidden in a build folder.
 */
class BuildFoldersPolicyTest {

    @TempDir
    Path tmp;

    Path ws;
    Path outside;
    FilePolicy policy;

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        outside = Files.createDirectories(tmp.resolve("outside")).toRealPath();
        Files.createDirectories(ws.resolve("node_modules/pkg/test"));
        Files.writeString(ws.resolve("node_modules/pkg/test/server.key"), "TEST-KEY");
        Files.createDirectories(ws.resolve("target/classes"));
        Files.writeString(ws.resolve("target/classes/.env"), "BUILT-ENV");
        Files.createDirectories(ws.resolve("app/target"));
        Files.writeString(ws.resolve("app/target/out.pem"), "BUILT-PEM");
        Files.createDirectories(ws.resolve("secrets"));
        Files.writeString(ws.resolve("secrets/prod.key"), "SECRET-KEY");
        Files.writeString(ws.resolve(".env"), "SECRET-ENV");
        policy = new FilePolicy(new Workspace(ws), List.of(), List.of(), null);
    }

    private static void refused(Runnable call, String what) {
        Workspace.PathException e = assertThrows(Workspace.PathException.class, call::run, what);
        assertFalse(e.getMessage().isBlank(), what);
    }

    /**
     * The agent's own calls read, write, stage and delete a deny-listed file in a build folder by
     * name, and listings and searches show it; it still matches the deny list as such ({@code denied}), and keeps no folder.
     */
    @Test
    void callsByNameWorkOnThemAndTheyKeepNoFolder() {
        for (String p : List.of(
                "node_modules/pkg/test/server.key",
                "target/classes/.env",
                "app/target/out.pem",
                "node_modules/a/node_modules/b/x.key",
                "./target/classes/.env",
                "target//classes/.env",
                ws.resolve("target/classes/.env").toString())) {
            assertDoesNotThrow(() -> policy.read(p), p);
            assertDoesNotThrow(() -> policy.write(p), p);
            assertDoesNotThrow(() -> policy.stage(p), p);
            assertDoesNotThrow(() -> policy.delete(p), p);
        }
        for (String p : List.of("node_modules/pkg/test/server.key", "target/classes/.env", "app/target/out.pem")) {
            assertFalse(policy.keepsFolder(p), p);
            assertTrue(policy.denied(p), p);
            assertFalse(policy.hidden(p), p);
        }
        assertEquals("target/classes/.env", policy.read("./target/classes/.env").display());
        assertEquals("target", policy.delete("target").display());
        assertEquals("node_modules", policy.delete("node_modules").display());
        assertEquals("app", policy.delete("app").display());
        // A missing build folder is no real folder: a file in it stays refused until the folder exists.
        refused(() -> policy.write("dist/target/new.key"), "dist/target/new.key");
        assertDoesNotThrow(() -> policy.write("target/new/deeper/new.key"));
    }

    /** Deny-listed files elsewhere stay refused, by name and as a move's source or destination. */
    @Test
    void deniedFilesElsewhereStayRefused() {
        for (String p : List.of(".env", "secrets/prod.key", "targets/x.key", "Target/x.key", "missing/target/x.key")) {
            refused(() -> policy.read(p), p);
            refused(() -> policy.write(p), p);
            refused(() -> policy.stage(p), p);
            refused(() -> policy.delete(p), p);
            assertTrue(policy.hidden(p), p);
        }
        // moveFile is delete(from) and write(to): a key out of a build folder under a deny-listed name is refused.
        refused(() -> policy.write("src/server.key"), "src/server.key");
    }

    /**
     * A path that only looks as if it were in a build folder gets no exemption: {@code ..} on the way,
     * whether or not it ends in one, a link on the way (named like one or leading to one), and an absolute path through a
     * link to the workspace.
     */
    @Test
    void aPathThatOnlyLooksInsideABuildFolderGetsNone(@TempDir Path t) throws Exception {
        Path w = Files.createDirectories(t.resolve("w")).toRealPath();
        Files.createDirectories(w.resolve("secrets"));
        Files.writeString(w.resolve("secrets/prod.key"), "SECRET-KEY");
        Files.createDirectories(w.resolve("real/target/sub"));
        Files.writeString(w.resolve("real/target/a.key"), "x");
        Files.createSymbolicLink(w.resolve("target"), w.resolve("secrets"));
        Files.createSymbolicLink(w.resolve("lnk"), w.resolve("real"));
        Files.createSymbolicLink(w.resolve("real/target/out"), w.resolve("secrets"));
        Files.createSymbolicLink(w.resolve("real/target/k.key"), w.resolve("secrets/prod.key"));
        Path alias = Files.createSymbolicLink(t.resolve("alias"), w);
        FilePolicy p = new FilePolicy(new Workspace(w), List.of(), List.of(), null);
        assertDoesNotThrow(() -> p.read("real/target/a.key"));
        // A search's folder, as given.
        for (String dir : List.of(
                "real/target", "./real//target/sub/", w.resolve("real/target").toString())) {
            assertTrue(p.givenInBuildFolder(dir), dir);
        }
        for (String dir : List.of(
                ".",
                "",
                "real",
                "target",
                "lnk/target",
                "real/../real/target",
                "real/target/..",
                "real/Target",
                alias.resolve("real/target").toString(),
                outside.toString())) {
            assertFalse(p.givenInBuildFolder(dir), dir);
        }
        assertFalse(p.givenInBuildFolder(null));
        for (String path : List.of(
                "target/prod.key",
                "lnk/target/a.key",
                "real/target/../../secrets/prod.key",
                "real/target/sub/../a.key",
                "secrets/../real/target/a.key",
                "real/target/out/prod.key",
                "real/target/k.key",
                alias.resolve("real/target/a.key").toString())) {
            refused(() -> p.read(path), path);
            refused(() -> p.write(path), path);
            refused(() -> p.delete(path), path);
        }
        for (String path :
                List.of("target/prod.key", "lnk/target/a.key", "real/target/out/prod.key", "real/target/k.key")) {
            assertTrue(p.hidden(path), path);
        }
        assertFalse(p.hidden("real/target/a.key"));
    }

    /**
     * JHarness's own folder and the home's credential files stay hidden in a build folder: here the
     * session's home lies in the workspace's {@code target}.
     */
    @Test
    void jharnessFolderAndCredentialFilesStayHiddenInABuildFolder(@TempDir Path t) throws Exception {
        Path w = Files.createDirectories(t.resolve("w")).toRealPath();
        Path home = Files.createDirectories(w.resolve("target/home"));
        Files.createDirectories(home.resolve(".jharness"));
        Files.writeString(home.resolve(".jharness/settings.json"), "{}");
        Files.writeString(home.resolve(".netrc"), "machine x password SECRET");
        Files.createDirectories(home.resolve(".aws"));
        Files.writeString(home.resolve(".aws/credentials"), "SECRET");
        Files.writeString(home.resolve("server.key"), "BUILT");
        FilePolicy p = new FilePolicy(new Workspace(w), List.of(), List.of(), home);
        for (String path :
                List.of("target/home/.jharness/settings.json", "target/home/.netrc", "target/home/.aws/credentials")) {
            refused(() -> p.read(path), path);
            refused(() -> p.write(path), path);
            refused(() -> p.delete(path), path);
            assertTrue(p.hidden(path), path);
        }
        assertTrue(p.keepsFolder("target/home/.netrc"));
        assertTrue(p.keepsFolder("target/home/.aws/credentials"));
        assertDoesNotThrow(() -> p.read("target/home/server.key"));
        refused(() -> p.delete("target/home"), "a folder holding them");
        refused(() -> p.delete("target"), "a build folder holding them");
    }

    /**
     * Each form of a path is matched on its own: a link with a harmless name opens a build folder's deny-listed file, which
     * is an ordinary file under its plain name too; the same name leading to a hidden file elsewhere is refused, and so is
     * a link whose own name is on the deny list.
     */
    @Test
    void aLinkWithAHarmlessNameOpensABuildFoldersFile() throws Exception {
        Files.createSymbolicLink(ws.resolve("pub.txt"), ws.resolve("app/target/out.pem"));
        Files.createSymbolicLink(ws.resolve("other.txt"), ws.resolve("secrets/prod.key"));
        Files.createSymbolicLink(ws.resolve("own.key"), ws.resolve("app/target/out.pem"));
        assertEquals("app/target/out.pem", policy.read("pub.txt").display());
        assertFalse(policy.hidden("pub.txt"));
        for (String p : List.of("other.txt", "own.key")) {
            refused(() -> policy.read(p), p);
            assertTrue(policy.hidden(p), p);
        }
    }

    @Test
    void deniedFilesElsewhereStillKeepTheirFolder() {
        for (String p : List.of(
                ".env",
                "secrets/prod.key",
                "target.key",
                "targets/x.key",
                "my-target/x.key",
                "node_modules.key",
                "src/node_modules_old/x.pem",
                ".git/config",
                ".git/target/x",
                ".git/node_modules/x",
                "Target/x.key",
                "missing/target/x.key")) {
            assertTrue(policy.keepsFolder(p), p);
        }
        assertTrue(policy.keepsFolder("x.key/target"), "a file named target is no folder");
    }

    /** A link named target, or a folder reached through a link, is no build folder. */
    @Test
    void aLinkNamedLikeABuildFolderIsNone(@TempDir Path t) throws Exception {
        Path w = Files.createDirectories(t.resolve("w")).toRealPath();
        Files.createDirectories(w.resolve("secrets"));
        Files.writeString(w.resolve("secrets/prod.key"), "SECRET-KEY");
        Files.createSymbolicLink(w.resolve("target"), w.resolve("secrets"));
        Files.createSymbolicLink(w.resolve("node_modules"), outside);
        Files.createDirectories(w.resolve("real/target"));
        Files.writeString(w.resolve("real/target/a.key"), "x");
        Files.createSymbolicLink(w.resolve("lnk"), w.resolve("real"));
        Files.writeString(w.resolve("file-target"), "x");
        FilePolicy p = new FilePolicy(new Workspace(w), List.of(), List.of(), null);
        assertTrue(p.keepsFolder("target/prod.key"));
        assertTrue(p.keepsFolder("node_modules/x.key"));
        assertTrue(p.keepsFolder("lnk/target/a.key"), "a folder reached through a link");
        assertFalse(p.keepsFolder("real/target/a.key"));
        assertFalse(p.buildFolder("target"));
        assertFalse(p.buildFolder("lnk/target"));
        assertTrue(p.buildFolder("real/target"));
        assertFalse(p.buildFolder("missing/target"));
        assertFalse(p.buildFolder("../outside/target"));
        assertFalse(p.buildFolder(""));
    }

    /** A folder the deny list names stays denied whole, and so does what a denied folder holds. */
    @Test
    void aDeniedFolderAboveOrAtABuildFolderStillKeepsIt(@TempDir Path t) throws Exception {
        Path w = Files.createDirectories(t.resolve("w")).toRealPath();
        for (String f : List.of(
                "vault/target/a.txt",
                "conf/deep/target/a.txt",
                "node_modules/p/a.txt",
                "target/a.txt",
                "target/b.key")) {
            Files.createDirectories(w.resolve(f).getParent());
            Files.writeString(w.resolve(f), "x");
        }
        FilePolicy p = new FilePolicy(
                new Workspace(w), List.of(), List.of("vault", "conf/deep", "node_modules/**", "target/*.key"), null);
        for (String path : List.of("vault/target/a.txt", "conf/deep/target/a.txt", "node_modules/p/a.txt")) {
            assertTrue(p.keepsFolder(path), path);
        }
        assertFalse(p.keepsFolder("target/a.txt"));
        // A glob that reaches into a build folder (target/*.key) hides nothing there, and the calls by name work.
        assertDoesNotThrow(() -> p.read("target/b.key"));
        assertFalse(p.hidden("target/b.key"));
        assertFalse(p.keepsFolder("target/b.key"));
        for (String path : List.of("vault/target/a.txt", "conf/deep/target/a.txt", "node_modules/p/a.txt")) {
            refused(() -> p.read(path), path);
            assertTrue(p.hidden(path), path);
        }
        FilePolicy byName = new FilePolicy(new Workspace(w), List.of(), List.of("target"), null);
        assertTrue(byName.keepsFolder("target/a.txt"), "files.deny names target itself");
    }

    /** Only names inside the workspace count: a workspace that is itself a target folder isn't one. */
    @Test
    void aWorkspaceNamedTargetIsNoBuildFolder(@TempDir Path t) throws Exception {
        Path w = Files.createDirectories(t.resolve("node_modules/target")).toRealPath();
        Files.writeString(w.resolve("x.key"), "SECRET");
        FilePolicy p = new FilePolicy(new Workspace(w), List.of(), List.of(), null);
        assertTrue(p.keepsFolder("x.key"));
    }

    /**
     * Another spelling is no build folder: {@code Target} on Linux is another name; on a file system that ignores case,
     * {@code target} given for a folder stored as {@code Target} is none either, as the sandbox's walk, which reads the
     * stored name, hides what it holds.
     */
    @Test
    void anotherSpellingIsNoBuildFolder(@TempDir Path t) throws Exception {
        Path w = Files.createDirectories(t.resolve("w")).toRealPath();
        Files.createDirectories(w.resolve("Target"));
        Files.writeString(w.resolve("Target/x.key"), "SECRET");
        Files.createDirectories(w.resolve("NODE_MODULES"));
        Files.writeString(w.resolve("NODE_MODULES/y.key"), "SECRET");
        FilePolicy p = new FilePolicy(new Workspace(w), List.of(), List.of(), null);
        assertTrue(p.keepsFolder("Target/x.key"));
        assertTrue(p.keepsFolder("NODE_MODULES/y.key"));
        assertFalse(p.buildFolder("target"));
        assertFalse(p.buildFolder("node_modules"));
        refused(() -> p.read("Target/x.key"), "Target/x.key");
        refused(() -> p.read("NODE_MODULES/y.key"), "NODE_MODULES/y.key");
        if (Files.exists(w.resolve("target/x.key"))) {
            // A file system that ignores case (macOS's default).
            assertTrue(p.keepsFolder("target/x.key"), "target, stored as Target");
            assertTrue(p.keepsFolder("node_modules/y.key"), "node_modules, stored as NODE_MODULES");
            refused(() -> p.read("target/x.key"), "target, stored as Target");
            refused(() -> p.write("target/x.key"), "target, stored as Target");
            refused(() -> p.read("node_modules/y.key"), "node_modules, stored as NODE_MODULES");
            assertTrue(p.hidden("target/x.key"));
        }
    }

    /**
     * {@code TARGET} given for a real {@code target}, on a file system that ignores case, is the same
     * folder, but another spelling of it gets no exemption: refused, as the walk's stored name decides; the stored
     * spelling works. Runs its case-insensitive part on macOS.
     */
    @Test
    void anotherSpellingOfARealBuildFolderGetsNone(@TempDir Path t) throws Exception {
        Path w = Files.createDirectories(t.resolve("w")).toRealPath();
        Files.createDirectories(w.resolve("target"));
        Files.writeString(w.resolve("target/x.key"), "BUILT");
        Files.createDirectories(w.resolve("node_modules/p"));
        Files.writeString(w.resolve("node_modules/p/y.pem"), "BUILT");
        FilePolicy p = new FilePolicy(new Workspace(w), List.of(), List.of(), null);
        assertDoesNotThrow(() -> p.read("target/x.key"));
        assertFalse(p.hidden("node_modules/p/y.pem"));
        for (String other : List.of("TARGET/x.key", "Target/x.key", "Node_Modules/p/y.pem", "NODE_MODULES/p/y.pem")) {
            refused(() -> p.read(other), other);
            refused(() -> p.write(other), other);
            assertTrue(p.hidden(other), other);
        }
        if (Files.exists(w.resolve("TARGET/x.key"))) {
            // macOS: the same file, still only by its stored spelling of the folder; the file's own name may differ.
            assertDoesNotThrow(() -> p.read("target/X.KEY"));
            assertFalse(p.hidden("target/X.KEY"));
        }
    }

    /** The rule itself, apart from the file system: the first build folder counts, and . or .. get no exemption. */
    @Test
    void theRuleOnPaths() {
        DenyList d = new DenyList(List.of("vault"));
        java.util.function.Predicate<String> all = x -> true;
        java.util.function.Predicate<String> none = x -> false;
        assertFalse(d.deniedInWorkspace("target/x.key", all));
        assertTrue(d.deniedInWorkspace("target/x.key", none), "not a real folder of that name");
        assertFalse(d.deniedInWorkspace("a/b/node_modules/c/.env", all));
        assertTrue(d.deniedInWorkspace("vault/target/x", all));
        assertTrue(d.deniedInWorkspace(".git/target/x", all));
        assertFalse(d.deniedInWorkspace("target", all), "the folder itself is checked as any entry");
        assertTrue(new DenyList(List.of("target")).deniedInWorkspace("target", all));
        assertTrue(new DenyList(List.of("target")).deniedInWorkspace("target/x", all));
        assertTrue(new DenyList(List.of("a/target/**")).deniedInWorkspace("a/target/x", all));
        assertTrue(d.deniedInWorkspace("x.key", all));
        assertTrue(d.deniedInWorkspace("target/../x.key", all));
        assertTrue(d.deniedInWorkspace("./target/x.key", all));
        assertTrue(d.deniedInWorkspace("target//x.key", all));
        assertFalse(d.deniedInWorkspace(".", all));
        List<String> asked = new java.util.ArrayList<>();
        assertFalse(d.deniedInWorkspace("a/target/b/node_modules/x.key", x -> asked.add(x)));
        assertEquals(List.of("a/target"), asked, "the first build folder counts");
        asked.clear();
        assertFalse(d.deniedInWorkspace("a/target/b/node_modules/x.key", x -> {
            asked.add(x);
            return x.endsWith("node_modules");
        }));
        assertEquals(List.of("a/target", "a/target/b/node_modules"), asked, "a folder that isn't one is passed");
        assertEquals(List.of("node_modules", "target"), DenyList.BUILD_FOLDERS);
        // The folder is asked about only when the answer can change.
        asked.clear();
        assertFalse(d.deniedInWorkspace("target/App.class", x -> asked.add(x)));
        assertEquals(List.of(), asked, "nothing denied, nothing to ask");
        assertTrue(
                new DenyList(List.of("a/vault")).deniedInWorkspace("a/vault/target/x", all), "a denied folder above");
    }

    /** Whether a search's folder is a build folder or in one. */
    @Test
    void theRuleForSearchFolders() {
        DenyList d = new DenyList(List.of("vault"));
        java.util.function.Predicate<String> all = x -> true;
        assertTrue(d.inBuildFolder("target", all));
        assertTrue(d.inBuildFolder("a/node_modules/pkg", all));
        assertFalse(d.inBuildFolder("target", x -> false));
        assertFalse(d.inBuildFolder("src", all));
        assertFalse(d.inBuildFolder("vault/target", all));
        assertFalse(d.inBuildFolder("vault/target/x", all));
        assertFalse(new DenyList(List.of("target")).inBuildFolder("target", all));
        assertFalse(new DenyList(List.of("node_modules/**")).inBuildFolder("node_modules/x", all));
        assertFalse(d.inBuildFolder("target/../src", all));
        assertFalse(d.inBuildFolder("./target", all));
        assertFalse(d.inBuildFolder(".", all));
        assertFalse(d.inBuildFolder("", all));
        assertFalse(d.inBuildFolder("Target", all));
    }
}
