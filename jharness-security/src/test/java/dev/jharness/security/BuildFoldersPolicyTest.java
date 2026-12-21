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
 * changes: not for a link of that name, another spelling, a folder the deny list itself names, the files beside them, and
 * not the agent's calls by name.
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
     * The agent's own calls still refuse a deny-listed file in a build folder by name (what they read reaches the model, a
     * write's or delete's diff the approval and the event log); only a folder to delete may hold one.
     */
    @Test
    void callsByNameStillRefuseThemButTheyDontKeepAFolder() {
        for (String p : List.of(
                "node_modules/pkg/test/server.key",
                "target/classes/.env",
                "app/target/out.pem",
                "node_modules/a/node_modules/b/x.key")) {
            refused(() -> policy.read(p), p);
            refused(() -> policy.write(p), p);
            refused(() -> policy.stage(p), p);
            refused(() -> policy.delete(p), p);
            assertTrue(policy.denied(p), p);
            assertTrue(policy.hidden(p), p);
            assertFalse(policy.keepsFolder(p), p);
        }
        assertEquals("target", policy.delete("target").display());
        assertEquals("node_modules", policy.delete("node_modules").display());
        assertEquals("app", policy.delete("app").display());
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
        // A glob through a build folder (target/*.key) still refuses calls by name, but doesn't keep the folder.
        refused(() -> p.read("target/b.key"), "target/b.key");
        assertFalse(p.keepsFolder("target/b.key"));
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
        if (Files.exists(w.resolve("target/x.key"))) {
            // A file system that ignores case (macOS's default).
            assertTrue(p.keepsFolder("target/x.key"), "target, stored as Target");
            assertTrue(p.keepsFolder("node_modules/y.key"), "node_modules, stored as NODE_MODULES");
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
    }
}
