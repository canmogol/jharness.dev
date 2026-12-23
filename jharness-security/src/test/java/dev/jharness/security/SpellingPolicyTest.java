package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 228: a protected name is refused in every spelling a file system may take for it, whether the folder exists yet or
 * not, and on every system, as a repository moves between them.
 */
class SpellingPolicyTest {

    /** Case, full case folding (long s, sharp s), and characters HFS+ ignores in a name. */
    static final List<String> SPELLINGS = List.of(
            ".jharness",
            ".JHARNESS",
            ".Jharness",
            ".jharne\u017fs",
            ".jharne\u00df",
            ".JHARNE\u1e9e",
            ".jhar\u200cness",
            "\ufeff.jharness",
            ".jharness\uf000",
            ".jharness\uf02a",
            ".jharness\uf000x",
            ".jharness\uf02a.txt");

    @TempDir
    Path t;

    private static void refused(Runnable call, String what, String says) {
        Workspace.PathException e = assertThrows(Workspace.PathException.class, call::run, what);
        assertTrue(e.getMessage().contains(says), what + " -> " + e.getMessage());
    }

    @Test
    void theProjectsFolderIsRefusedInEverySpellingBeforeItExists() throws Exception {
        Path ws = Files.createDirectories(t.resolve("ws")).toRealPath();
        FilePolicy p = new FilePolicy(new Workspace(ws), List.of(), List.of(), t.resolve("home"));
        for (String s : SPELLINGS) {
            for (String x : List.of(s, s + "/settings.json", "./a/../" + s + "/hooks/h.js")) {
                refused(() -> p.write(x), "write " + x, "project configuration");
                refused(() -> p.delete(x), "delete " + x, "project configuration");
            }
            refused(() -> p.write(ws + "/" + s), "absolute " + s, "project configuration");
        }
        assertFalse(Files.exists(ws.resolve(".jharness")));
        for (String x : List.of(".jharness-notes", ".jharnes", "jharness/x", "sub/.jharness-x/x", ".jhar-ness/x")) {
            assertEquals(x, p.write(x).relative(), "another name");
        }
    }

    /** A folder below the workspace may be a workspace of its own, so its {@code .jharness} is refused too. */
    @Test
    void aProjectFolderAtAnyDepthIsRefusedInEverySpelling() throws Exception {
        for (boolean exists : new boolean[] {false, true}) {
            Path ws = Files.createDirectories(t.resolve("deep-" + exists)).toRealPath();
            if (exists) {
                Files.createDirectories(ws.resolve("sub/a/.jharness"));
                Files.writeString(ws.resolve("sub/a/.jharness/settings.json"), "{}");
            }
            FilePolicy p = new FilePolicy(new Workspace(ws), List.of(), List.of(), t.resolve("home"));
            for (String s : SPELLINGS) {
                for (String in : List.of("sub/", "sub/a/", "./sub/../sub/a/", "node_modules/pkg/")) {
                    for (String x : List.of(in + s, in + s + "/settings.json", in + s + "/hooks/h.js")) {
                        refused(() -> p.write(x), "write " + x, "project configuration");
                        refused(() -> p.delete(x), "delete " + x, "project configuration");
                        assertDoesNotThrow(() -> p.read(x), "reading stays as it is");
                        assertDoesNotThrow(() -> p.stage(x), "so does staging");
                    }
                }
            }
        }
    }

    /** A name in a linked {@code .jharness} is refused as one in the folder itself is. */
    @Test
    void aLinkedProjectFolderIsRefusedByItsName() throws Exception {
        Path ws = Files.createDirectories(t.resolve("ws")).toRealPath();
        Files.createDirectories(ws.resolve("cfg"));
        Files.createDirectories(ws.resolve("sub"));
        Files.createSymbolicLink(ws.resolve(".jharness"), Path.of("cfg"));
        Files.createSymbolicLink(ws.resolve("sub/.jharness"), Path.of("../cfg"));
        FilePolicy p = new FilePolicy(new Workspace(ws), List.of(), List.of(), t.resolve("home"));
        for (String x :
                List.of(".jharness", ".jharness/settings.json", "sub/.jharness/settings.json", ws + "/.jharness/a")) {
            refused(() -> p.write(x), "write " + x, "project configuration");
            refused(() -> p.delete(x), "delete " + x, "project configuration");
        }
    }

    /** A link under another name doesn't lead into one either: the real path is checked too. */
    @Test
    void aLinkIntoAProjectFolderIsRefusedByWhereItLeads() throws Exception {
        Path ws = Files.createDirectories(t.resolve("ws")).toRealPath();
        Files.createDirectories(ws.resolve(".jharness"));
        Files.createDirectories(ws.resolve("sub/.jharness/hooks"));
        Files.writeString(ws.resolve(".jharness/settings.json"), "{}");
        Files.writeString(ws.resolve("sub/.jharness/settings.json"), "{}");
        Files.createSymbolicLink(ws.resolve("own"), Path.of(".jharness"));
        Files.createSymbolicLink(ws.resolve("nested"), Path.of("sub/.jharness"));
        Files.createSymbolicLink(ws.resolve("hooks"), Path.of("sub/.jharness/hooks"));
        Files.createSymbolicLink(ws.resolve("one.json"), Path.of("sub/.jharness/settings.json"));
        FilePolicy p = new FilePolicy(new Workspace(ws), List.of(), List.of(), t.resolve("home"));
        for (String x : List.of(
                "own",
                "nested",
                "own/settings.json",
                "own/new.json",
                "nested/settings.json",
                "nested/new.json",
                "hooks/h.js",
                "one.json")) {
            refused(() -> p.write(x), "write " + x, "project configuration");
            refused(() -> p.delete(x), "delete " + x, "project configuration");
        }
    }

    /** A folder that holds a project folder isn't deleted, but a build folder is, whatever a package put in it. */
    @Test
    void aFolderThatHoldsAProjectFolderIsKept() throws Exception {
        Path ws = Files.createDirectories(t.resolve("ws")).toRealPath();
        for (String d : List.of("sub/.jharness", "node_modules/pkg/.jharness", "app/target/.jharness")) {
            Files.createDirectories(ws.resolve(d));
        }
        FilePolicy p = new FilePolicy(new Workspace(ws), List.of(), List.of(), t.resolve("home"));
        assertTrue(p.keepsFolder("sub/.jharness"));
        assertTrue(p.keepsFolder("sub/.JHARNESS/settings.json"));
        assertFalse(p.keepsFolder("sub"));
        assertFalse(p.keepsFolder("node_modules/pkg/.jharness/settings.json"));
        assertFalse(p.keepsFolder("app/target/.jharness"));
    }

    @Test
    void theProjectsFolderIsRefusedWhenItIsStoredInAnotherSpelling() throws Exception {
        for (String s : SPELLINGS) {
            Path ws = Files.createDirectories(t.resolve("ws-" + SPELLINGS.indexOf(s)));
            Files.createDirectories(ws.resolve(s));
            Files.writeString(ws.resolve(s).resolve("settings.json"), "{}");
            FilePolicy p = new FilePolicy(new Workspace(ws), List.of(), List.of(), t.resolve("home"));
            refused(() -> p.write(s + "/settings.json"), "write " + s, "project configuration");
            refused(() -> p.delete(s + "/settings.json"), "delete " + s, "project configuration");
            assertEquals(s + "/settings.json", p.stage(s + "/settings.json").relative(), "staging stays allowed");
        }
    }

    @Test
    void theHomesFoldersAreRefusedInEverySpellingBeforeTheyExist() throws Exception {
        Path home = Files.createDirectories(t.resolve("home")).toRealPath();
        FilePolicy p = new FilePolicy(new Workspace(home), List.of(), List.of(), home);
        for (String s : SPELLINGS) {
            refused(() -> p.write(s + "/secrets"), "write " + s, "JHarness's own folder");
            refused(() -> p.read(s + "/secrets"), "read " + s, "JHarness's own folder");
            assertTrue(p.hidden(s + "/secrets"), s);
        }
        for (String x :
                List.of(".\u017fsh/config", ".AW\u017f/credentials", ".s\u200dsh/config", ".DOCKER/config.json")) {
            refused(() -> p.write(x), "write " + x, "credential file or folder");
            refused(() -> p.read(x), "read " + x, "credential file or folder");
            assertTrue(p.hidden(x), x);
        }
    }

    @Test
    void aMountedHomesFoldersAreRefusedInEverySpelling() throws Exception {
        Path ws = Files.createDirectories(t.resolve("ws")).toRealPath();
        Path home = Files.createDirectories(t.resolve("home")).toRealPath();
        FilePolicy p = new FilePolicy(new Workspace(ws), List.of(home), List.of(), home);
        for (String s : List.of(".JHARNESS/secrets", ".jharne\u017fs/secrets")) {
            refused(() -> p.read(home + "/" + s), "read " + s, "JHarness's own folder");
        }
        refused(() -> p.read(home + "/.\u017fsh/config"), "read ssh", "credential file or folder");
    }

    /** A character HFS+ ignores doesn't get a name past the deny list where matching ignores case (macOS). */
    @Test
    void theDenyListIgnoresTheCharactersHfsIgnores() {
        DenyList d = DenyList.withCase(List.of("vault/**"), true);
        for (String x : List.of(".e\u200cnv", ".g\u200dit/hooks/x", "va\ufeffult/x", "a.\u200epem")) {
            assertTrue(d.denied(x), x);
            assertTrue(d.deniedEntry(Path.of(x)) || x.contains("/"), x);
        }
        assertFalse(d.denied("envy\u200c.txt"));
    }

    /** The macOS keychain folder and Apple's documented places for API signing keys, like {@code ~/.ssh}. */
    @Test
    void theMacCredentialFoldersAreHidden() throws Exception {
        Path home = Files.createDirectories(t.resolve("home")).toRealPath();
        Files.createDirectories(home.resolve("Library/Keychains"));
        Files.writeString(home.resolve("Library/Keychains/made-up.keychain-db"), "MADE-UP");
        FilePolicy p = new FilePolicy(new Workspace(home), List.of(), List.of(), home);
        for (String x : List.of(
                "Library/Keychains",
                "Library/Keychains/made-up.keychain-db",
                "library/keychains/new.keychain-db",
                ".appstoreconnect/private_keys/AuthKey_X.p8",
                ".private_keys/AuthKey_X.p8",
                "private_keys/AuthKey_X.p8")) {
            refused(() -> p.read(x), "read " + x, "credential file or folder");
            refused(() -> p.write(x), "write " + x, "credential file or folder");
            refused(() -> p.stage(x), "stage " + x, "credential file or folder");
            refused(() -> p.delete(x), "delete " + x, "credential file or folder");
            assertTrue(p.hidden(x), x);
        }
        refused(() -> p.delete("Library"), "delete Library", "holds");
        assertEquals("Library/Caches/x", p.write("Library/Caches/x").relative());
    }
}
