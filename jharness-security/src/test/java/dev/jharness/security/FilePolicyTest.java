package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class FilePolicyTest {

    @TempDir
    Path tmp;

    Path ws;
    Path docs;
    FilePolicy policy;

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws"));
        docs = Files.createDirectories(tmp.resolve("docs"));
        Files.writeString(docs.resolve("guide.md"), "g");
        Files.writeString(docs.resolve(".env"), "SECRET=1");
        Files.writeString(ws.resolve("App.java"), "a");
        policy = new FilePolicy(new Workspace(ws), List.of(docs.toRealPath()), List.of("secrets/**", "*.p12"), null);
    }

    @Test
    void mountsAreReadOnly() throws Exception {
        String guide = docs.toRealPath().resolve("guide.md").toString();
        FilePolicy.Target t = policy.read(guide);
        assertTrue(t.mounted());
        assertEquals(guide, t.display());
        Workspace.PathException e = assertThrows(Workspace.PathException.class, () -> policy.write(guide));
        assertTrue(e.getMessage().contains("read-only"));
        assertThrows(
                Workspace.PathException.class,
                () -> policy.read(docs.toRealPath().resolve("../ws/App.java").toString() + "/../../../etc/passwd"));
    }

    /** Spec 177: the walk's per-entry check agrees with the whole-path one; only() leaves the built-ins out. */
    @Test
    void anEntryIsDeniedAsItsWholePathIs() {
        DenyList d = new DenyList(List.of("vault/**", "*.secret", "conf/local.yml"));
        for (String rel : List.of(
                ".env",
                "a/.env.local",
                "certs/x.pem",
                "vault",
                "a/notes.secret",
                "conf/local.yml",
                "src/App.java",
                "conf",
                ".git",
                "sub/.git",
                "envs",
                "id_rsa.pub",
                "a/b/c.key")) {
            assertEquals(d.denied(rel), d.deniedEntry(Path.of(rel)), rel);
        }
        DenyList only = DenyList.only(List.of(".env"));
        assertTrue(only.denied("x/.env"));
        assertFalse(only.denied("x.pem"), "no built-in globs");
        assertEquals(List.of(".env"), only.globs());
    }

    @Test
    void denyListAppliesToReadsAndWrites() throws Exception {
        for (String p : List.of(
                ".env",
                ".env.local",
                "config/.env",
                "certs/server.pem",
                "ssh/id_rsa",
                "ssh/id_ed25519.pub",
                "deploy.key",
                ".git/config",
                ".git",
                "sub/.git/HEAD",
                "secrets/db.txt",
                "secrets",
                "keystore.p12")) {
            assertThrows(Workspace.PathException.class, () -> policy.read(p), p);
            assertThrows(Workspace.PathException.class, () -> policy.write(p), p);
        }
        assertThrows(
                Workspace.PathException.class,
                () -> policy.read(docs.toRealPath().resolve(".env").toString()));
        assertEquals("App.java", policy.read("App.java").display());
        assertEquals("src/env.txt", policy.write("src/env.txt").display());
        assertEquals(".gitignore", policy.write(".gitignore").display());
    }

    /** A folder denied by its path is off limits with all it holds, however a call names a path in it (D-255). */
    @Test
    void aFolderDeniedByItsPathIsDeniedWithItsContents() throws Exception {
        Path root = ws.toRealPath();
        Files.createDirectories(root.resolve("a/vault/d"));
        Files.writeString(root.resolve("a/vault/x"), "SECRET");
        Files.writeString(root.resolve("a/vault/d/x"), "SECRET");
        Files.createDirectories(root.resolve("a/vaults"));
        Files.createDirectories(root.resolve("b/vault"));
        Files.createSymbolicLink(root.resolve("lnk"), root.resolve("a/vault"));
        Files.createSymbolicLink(root.resolve("up"), root.resolve("a"));
        Path mount = docs.toRealPath();
        Files.createDirectories(mount.resolve("a/vault/d"));
        Files.createDirectories(mount.resolve("b/vault"));
        for (String glob : List.of("a/vault", "a/vault/", "/a/vault", "./a/vault")) {
            FilePolicy p = new FilePolicy(new Workspace(root), List.of(mount), List.of(glob), null);
            for (String f : List.of(
                    "a/vault",
                    "a/vault/x",
                    "a/vault/d/x",
                    "a/vault/missing/y",
                    "./a/vault/x",
                    "a//vault/x",
                    "b/../a/vault/x",
                    root.resolve("a/vault/x").toString(),
                    root.resolve("a/vault/d/x").toString(),
                    "lnk/x",
                    "lnk/d/x",
                    "up/vault/x")) {
                String what = glob + " " + f;
                assertThrows(Workspace.PathException.class, () -> p.read(f), what);
                assertThrows(Workspace.PathException.class, () -> p.write(f), what);
                assertThrows(Workspace.PathException.class, () -> p.stage(f), what);
                assertThrows(Workspace.PathException.class, () -> p.delete(f), what);
                assertTrue(p.hidden(f), what);
            }
            assertTrue(p.hidden(root.resolve("a/vault/gone/y").toString()), glob);
            assertTrue(p.keepsFolder("a/vault/x"), glob);
            for (String f : List.of("a/vault/x", "a/vault/d/x", "a/vault/d")) {
                String m = mount.resolve(f).toString();
                assertThrows(Workspace.PathException.class, () -> p.read(m), glob + " " + m);
                assertTrue(p.hidden(m), glob + " " + m);
            }
            for (String f : List.of("a", "a/x", "a/vaults/x", "b/vault/x", "vault/x")) {
                assertDoesNotThrow(() -> p.read(f), glob + " " + f);
                assertDoesNotThrow(() -> p.write(f), glob + " " + f);
                assertFalse(p.hidden(f), glob + " " + f);
                assertFalse(p.hidden(root.resolve(f).toString()), glob + " " + f);
                assertFalse(p.hidden(mount.resolve(f).toString()), glob + " mount " + f);
            }
        }
        FilePolicy star = new FilePolicy(new Workspace(root), List.of(), List.of("a/*"), null);
        assertThrows(Workspace.PathException.class, () -> star.read("a/x/y"));
        assertDoesNotThrow(() -> star.read("a"));
    }

    /** On macOS another case of a denied folder, or a character its file system folds, is the same folder; on Linux not. */
    @Test
    void aDeniedFolderInAnotherCaseIsRefusedOnMacOs() {
        FilePolicy p = new FilePolicy(new Workspace(ws), List.of(), List.of("a/vault", "/paßwords"), null);
        for (String f : List.of("A/Vault/x", "a/VAULT/d/x", "PASSWORDS/x")) {
            if (DenyList.IGNORE_CASE) {
                assertThrows(Workspace.PathException.class, () -> p.read(f), f);
                assertTrue(p.hidden(f), f);
            } else {
                assertDoesNotThrow(() -> p.read(f), f);
                assertFalse(p.hidden(f), f);
            }
        }
    }

    @Test
    void projectConfigurationCantBeWritten() {
        assertThrows(Workspace.PathException.class, () -> policy.write(".jharness/settings.json"));
        assertThrows(Workspace.PathException.class, () -> policy.write(".jharness"));
        assertEquals(
                ".jharness/settings.json",
                policy.read(".jharness/settings.json").display());
    }

    @Test
    void hiddenResults() throws Exception {
        assertTrue(policy.hidden("config/.env"));
        assertTrue(policy.hidden(docs.toRealPath().resolve(".env").toString()));
        assertFalse(policy.hidden("src/App.java"));
        assertFalse(policy.hidden(docs.toRealPath().resolve("guide.md").toString()));
    }

    @Test
    void builtInsCantBeRemoved() {
        FilePolicy none = new FilePolicy(new Workspace(ws), List.of(), List.of(), null);
        assertThrows(Workspace.PathException.class, () -> none.read(".env"));
        assertTrue(none.denyList().globs().containsAll(DenyList.BUILT_IN));
    }

    /** Spec 080: a write under the folders the agent has its own calls for names the call. */
    @Test
    void configurationWritesNameTheCall() {
        assertTrue(
                FilePolicy.saveHint(".jharness/agents/local-agent/agent.json").contains("api.saveAgent"));
        assertTrue(FilePolicy.saveHint(".jharness/commands/review.md").contains("api.saveCommand"));
        assertTrue(FilePolicy.saveHint(".jharness/skills/review/SKILL.md").contains("api.saveSkill"), "spec 122");
        assertTrue(FilePolicy.saveHint(".jharness/functions/files.js").contains("api.saveFunction"));
        assertEquals("", FilePolicy.saveHint(".jharness/settings.json"));
    }

    /** Spec 082: a mount is kept as a real path; reading it through a link to its parent (macOS's /var) still works. */
    @Test
    void mountsAreFoundThroughLinks(@org.junit.jupiter.api.io.TempDir Path t) throws Exception {
        Path ws = Files.createDirectories(t.resolve("ws"));
        Path real = Files.createDirectories(t.resolve("real/lgateway"));
        Files.writeString(real.resolve("README.md"), "x");
        Path link = Files.createSymbolicLink(t.resolve("link"), t.resolve("real"));
        FilePolicy p = new FilePolicy(new Workspace(ws), java.util.List.of(), java.util.List.of(), null);
        assertTrue(p.addMount(real.toRealPath()));
        FilePolicy.Target via = p.read(link.resolve("lgateway/README.md").toString());
        assertTrue(via.mounted());
        assertEquals(real.toRealPath().resolve("README.md"), via.path());
        assertThrows(
                Workspace.PathException.class,
                () -> p.read(link.resolve("other.txt").toString()),
                "outside the mount");
        assertThrows(
                Workspace.PathException.class,
                () -> p.write(link.resolve("lgateway/README.md").toString()),
                "mounts stay read-only");
    }

    /** Spec 114: project configuration may be staged, since staging can't change it; denied files and mounts still can't. */
    @Test
    void projectConfigurationMayBeStaged() throws Exception {
        assertEquals(
                ".jharness/settings.json",
                policy.stage(".jharness/settings.json").relative());
        assertEquals(".jharness", policy.stage(".jharness").relative());
        assertThrows(Workspace.PathException.class, () -> policy.write(".jharness/settings.json"));
        for (String p :
                List.of(".env", "deploy.key", ".git/config", "secrets/db.txt", "../outside.txt", "/etc/passwd")) {
            assertThrows(Workspace.PathException.class, () -> policy.stage(p), p);
        }
        String guide = docs.toRealPath().resolve("guide.md").toString();
        assertTrue(assertThrows(Workspace.PathException.class, () -> policy.stage(guide))
                .getMessage()
                .contains("read-only"));
    }

    /** Spec 212 (D-248): plants a JHarness folder in {@code home} and returns it. */
    private static Path plantJharness(Path home) throws Exception {
        Files.createDirectories(home.resolve(".jharness/sessions"));
        Files.writeString(home.resolve(".jharness/secrets"), "SECRET-KEY");
        Files.writeString(home.resolve(".jharness/sessions/s-1.jsonl"), "{}");
        Files.writeString(home.resolve("notes.txt"), "n");
        return home.resolve(".jharness");
    }

    private static void refused(Runnable call, String what, String says) {
        Workspace.PathException e = assertThrows(Workspace.PathException.class, call::run, what);
        assertTrue(e.getMessage().contains(says), what + " -> " + e.getMessage());
    }

    /** Spec 212 AC-01: the workspace is the home; nothing in its .jharness is read, listed, written, staged or deleted. */
    @Test
    void theJharnessFolderIsOutOfReachWhenTheWorkspaceIsTheHome(@org.junit.jupiter.api.io.TempDir Path t)
            throws Exception {
        Path home = Files.createDirectories(t.resolve("home")).toRealPath();
        plantJharness(home);
        Files.createSymbolicLink(home.resolve("link"), home.resolve(".jharness"));
        FilePolicy p = new FilePolicy(new Workspace(home), List.of(), List.of(), home);
        for (String x : List.of(
                ".jharness",
                ".jharness/secrets",
                ".jharness/sessions/s-1.jsonl",
                ".JHarness/secrets",
                "./.jharness/../.jharness/secrets",
                home.resolve(".jharness/secrets").toString(),
                "link/secrets",
                "link",
                ".jharness/new.txt")) {
            refused(() -> p.read(x), "read " + x, "JHarness's own folder");
            refused(() -> p.write(x), "write " + x, "JHarness's own folder");
            refused(() -> p.stage(x), "stage " + x, "JHarness's own folder");
            refused(() -> p.delete(x), "delete " + x, "JHarness's own folder");
            assertTrue(p.hidden(x), "hidden " + x);
        }
        // What holds it can't be staged, written, deleted or moved: git add . at the home, the home itself.
        for (String x : List.of(".", "./", home.toString())) {
            refused(() -> p.stage(x), "stage " + x, "holds JHarness's own folder");
            assertThrows(Workspace.PathException.class, () -> p.delete(x), "delete " + x);
        }
        assertEquals("notes.txt", p.read("notes.txt").display());
        assertEquals("notes.txt", p.stage("notes.txt").display());
        assertEquals("notes.txt", p.delete("notes.txt").display());
        assertEquals(".", p.read(".").display(), "the home is listed, without its .jharness (hidden)");
        assertFalse(p.hidden("notes.txt"));
        assertFalse(p.hidden(".jharness-notes.txt"), "a sibling with the same start is not the folder");
        assertEquals("SECRET-KEY", Files.readString(home.resolve(".jharness/secrets")));
    }

    /** Spec 212 AC-02: the workspace holds the home (its parent, or a stand-in for /); nothing on the way to .jharness moves. */
    @Test
    void theJharnessFolderIsOutOfReachWhenTheWorkspaceHoldsTheHome(@org.junit.jupiter.api.io.TempDir Path t)
            throws Exception {
        Path root = Files.createDirectories(t.resolve("root")).toRealPath();
        Path home = Files.createDirectories(root.resolve("home/dev"));
        plantJharness(home);
        FilePolicy p = new FilePolicy(new Workspace(root), List.of(), List.of(), home);
        for (String x : List.of("home/dev/.jharness", "home/dev/.jharness/secrets", "HOME/DEV/.JHARNESS/secrets")) {
            refused(() -> p.read(x), "read " + x, "JHarness's own folder");
            refused(() -> p.stage(x), "stage " + x, "JHarness's own folder");
            assertTrue(p.hidden(x), x);
        }
        for (String x : List.of(".", "home", "home/dev", "home/dev/")) {
            refused(() -> p.stage(x), "stage " + x, "holds JHarness's own folder");
            refused(() -> p.write(x), "write " + x, "holds JHarness's own folder");
        }
        refused(() -> p.delete("home"), "delete home", "holds JHarness's own folder");
        assertEquals("home/dev/notes.txt", p.stage("home/dev/notes.txt").display());
        assertEquals("home", p.read("home").display(), "a folder above it is still listed");
    }

    /** Spec 212 AC-03: ~/.jharness is itself a link into the workspace; where it leads is out of reach too. */
    @Test
    void aLinkedJharnessFolderIsOutOfReachWhereItLeads(@org.junit.jupiter.api.io.TempDir Path t) throws Exception {
        Path ws = Files.createDirectories(t.resolve("ws")).toRealPath();
        Path target = Files.createDirectories(ws.resolve("dotfiles/jh"));
        Files.writeString(target.resolve("secrets"), "SECRET-KEY");
        Path home = Files.createDirectories(t.resolve("home"));
        Files.createSymbolicLink(home.resolve(".jharness"), target);
        FilePolicy p = new FilePolicy(new Workspace(ws), List.of(), List.of(), home);
        refused(() -> p.read("dotfiles/jh/secrets"), "read", "JHarness's own folder");
        refused(() -> p.write("dotfiles/jh/new"), "write", "JHarness's own folder");
        refused(() -> p.stage("dotfiles"), "stage the folder that holds it", "holds JHarness's own folder");
        refused(() -> p.delete("dotfiles"), "delete the folder that holds it", "holds JHarness's own folder");
        assertTrue(p.hidden("dotfiles/jh/secrets"));
        assertTrue(p.hidden("DOTFILES/JH/secrets"));
    }

    /** Spec 212 AC-04: a mount that holds the home reads everything there but the .jharness folder. */
    @Test
    void aMountedHomeHidesItsJharnessFolder(@org.junit.jupiter.api.io.TempDir Path t) throws Exception {
        Path ws = Files.createDirectories(t.resolve("ws"));
        Path home = Files.createDirectories(t.resolve("home")).toRealPath();
        plantJharness(home);
        FilePolicy p = new FilePolicy(new Workspace(ws), List.of(home), List.of(), home);
        assertTrue(p.read(home.resolve("notes.txt").toString()).mounted());
        refused(() -> p.read(home.resolve(".jharness/secrets").toString()), "read", "JHarness's own folder");
        refused(() -> p.read(home.resolve(".jharness").toString()), "list", "JHarness's own folder");
        assertTrue(p.hidden(home.resolve(".jharness/secrets").toString()));
        assertFalse(p.hidden(home.resolve("notes.txt").toString()));
    }

    /** Spec 212 AC-05: the real user's ~/.jharness is guarded with any session home, and with none; found by name only here. */
    @Test
    void theUsersOwnJharnessFolderIsAlwaysGuarded(@org.junit.jupiter.api.io.TempDir Path t) throws Exception {
        Path user = Path.of(System.getProperty("user.home"))
                .toAbsolutePath()
                .normalize()
                .resolve(".jharness");
        assertTrue(
                policy.jharnessFolders().contains(user),
                policy.jharnessFolders().toString());
        FilePolicy p = new FilePolicy(new Workspace(ws), List.of(), List.of(), t.resolve("other-home"));
        assertTrue(p.jharnessFolders().contains(user), p.jharnessFolders().toString());
        assertTrue(p.jharnessFolders()
                .contains(t.resolve("other-home/.jharness").toAbsolutePath().normalize()));
        assertTrue(p.jharnessFolder(user.resolve("secrets"), false).isPresent());
        assertTrue(p.jharnessFolder(user.getParent(), true).isPresent(), "the home holds it");
        assertFalse(p.jharnessFolder(user.getParent(), false).isPresent());
    }

    /**
     * {@code hidden} also checks a path's real form on disk, so a name the file system takes for a denied file (on
     * macOS {@code paßwords/x.txt} for {@code passwords/x.txt}; here a link into {@code secrets/}) is hidden; a path
     * whose real form can't be read is hidden rather than shown.
     */
    @Test
    void hiddenChecksThePathsRealFormOnDisk() throws Exception {
        Files.createDirectories(ws.resolve("secrets"));
        Files.writeString(ws.resolve("secrets/x.txt"), "SECRET");
        Files.createSymbolicLink(ws.resolve("notes"), ws.resolve("secrets"));
        Files.createSymbolicLink(ws.resolve("loop"), ws.resolve("loop"));
        assertTrue(policy.hidden("secrets/x.txt"));
        assertTrue(policy.hidden("notes/x.txt"));
        assertTrue(policy.hidden("notes/gone.txt"));
        assertTrue(policy.hidden("loop"));
        assertTrue(policy.hidden("loop/x"));
        assertFalse(policy.hidden("App.java"));
        assertFalse(policy.hidden("missing/x.txt"));
    }

    /**
     * Spec 225: a file is read for a language server only by its own name: not through a link, not denied, and, where the
     * file system finds it by other names too (macOS), in no other case or Unicode form than the one on disk.
     */
    @Test
    void readsPlainOnlyAFilesOwnName() throws Exception {
        Path root = ws.toRealPath();
        Path app = root.resolve("App.java");
        assertTrue(policy.readsPlain(app));
        Files.createSymbolicLink(root.resolve("link.java"), app);
        assertFalse(policy.readsPlain(root.resolve("link.java")));
        Files.writeString(Files.createDirectories(root.resolve("secrets")).resolve("x.txt"), "SECRET");
        for (String other : List.of("app.java", "APP.java", "secrets/x.txt", "SECRETS/x.txt", "secrets/X.txt")) {
            Path p = root.resolve(other);
            assertFalse(Files.exists(p) && policy.readsPlain(p), other);
        }
        for (String[] forms : new String[][] {{"n-\u00e9.txt", "n-e\u0301.txt"}, {"m-e\u0301.txt", "m-\u00e9.txt"}}) {
            Path own;
            try {
                own = Files.writeString(root.resolve(forms[0]), "x");
            } catch (java.nio.file.InvalidPathException e) {
                continue; // This locale can't name it.
            }
            assertTrue(policy.readsPlain(own), "as it is on disk");
            Path form = root.resolve(forms[1]);
            assertFalse(Files.exists(form) && policy.readsPlain(form), "in the other form");
        }
    }
}
