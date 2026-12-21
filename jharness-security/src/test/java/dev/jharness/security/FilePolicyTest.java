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
        policy = new FilePolicy(new Workspace(ws), List.of(docs.toRealPath()), List.of("secrets/**", "*.p12"));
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
        FilePolicy none = new FilePolicy(new Workspace(ws), List.of(), List.of());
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
        FilePolicy p = new FilePolicy(new Workspace(ws), java.util.List.of(), java.util.List.of());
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
}
