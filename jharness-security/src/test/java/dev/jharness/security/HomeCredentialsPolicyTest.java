package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 216 (D-250): the home's credential files and folders ({@link HiddenHome#PATHS}) are hidden from path calls like the
 * deny list wherever the workspace or a mount reaches them: the home as the workspace, a folder above it, a mounted home,
 * a link into one, another spelling. Elsewhere a file of the same name is an ordinary file.
 */
class HomeCredentialsPolicyTest {

    @TempDir
    Path t;

    static final List<String> FILES =
            List.of(".aws/credentials", ".netrc", ".config/gh/hosts.yml", ".git-credentials", ".ssh/config");

    private static void plant(Path home) throws Exception {
        for (String f : FILES) {
            Path p = home.resolve(f);
            Files.createDirectories(p.getParent());
            Files.writeString(p, "SECRET");
        }
        Files.writeString(home.resolve(".config/other.txt"), "visible");
        Files.writeString(home.resolve("notes.txt"), "n");
    }

    private static void refused(Runnable call, String what, String says) {
        Workspace.PathException e = assertThrows(Workspace.PathException.class, call::run, what);
        assertTrue(e.getMessage().contains(says), what + " -> " + e.getMessage());
    }

    private static void outOfReach(FilePolicy p, String x) {
        refused(() -> p.read(x), "read " + x, "credential file or folder");
        refused(() -> p.write(x), "write " + x, "credential file or folder");
        refused(() -> p.stage(x), "stage " + x, "credential file or folder");
        refused(() -> p.delete(x), "delete " + x, "credential file or folder");
        assertTrue(p.hidden(x), "hidden " + x);
    }

    /** Spec 228: the macOS keychains, and where Apple's upload tools look for App Store Connect keys (plain .p8 files). */
    @Test
    void keychainsAndAppStoreKeysAreOutOfReach() throws Exception {
        Path home = Files.createDirectories(t.resolve("home")).toRealPath();
        FilePolicy p = new FilePolicy(new Workspace(home), List.of(), List.of(), home);
        for (boolean exists : new boolean[] {false, true}) {
            for (String x : List.of(
                    "Library/Keychains/made-up.keychain-db",
                    ".appstoreconnect/private_keys/AuthKey_MADEUP.p8",
                    ".private_keys/AuthKey_MADEUP.p8",
                    "private_keys/AuthKey_MADEUP.p8")) {
                if (exists) {
                    Files.createDirectories(home.resolve(x).getParent());
                    Files.writeString(home.resolve(x), "SECRET");
                    outOfReach(p, x);
                    outOfReach(p, Path.of(x).getParent().toString());
                }
                refused(() -> p.write(x), "write " + x, "credential file or folder");
            }
        }
        refused(() -> p.stage("Library"), "stage Library", "holds");
        refused(() -> p.delete("Library"), "delete Library", "holds");
        assertEquals("Library/notes.txt", p.write("Library/notes.txt").display());
    }

    /** AC-10: the workspace is the home. */
    @Test
    void credentialFilesAreOutOfReachWhenTheWorkspaceIsTheHome() throws Exception {
        Path home = Files.createDirectories(t.resolve("home")).toRealPath();
        plant(home);
        Files.createSymbolicLink(home.resolve("link"), home.resolve(".netrc"));
        FilePolicy p = new FilePolicy(new Workspace(home), List.of(), List.of(), home);
        for (String x : List.of(
                ".aws",
                ".aws/credentials",
                ".netrc",
                ".config/gh",
                ".config/gh/hosts.yml",
                ".config/gh/new.yml",
                ".git-credentials",
                ".ssh/config",
                ".AWS/credentials",
                "./.config/../.netrc",
                home.resolve(".netrc").toString(),
                "link")) {
            outOfReach(p, x);
        }
        // What holds one can't be staged, written or deleted; deleteFolder's walk is kept by it.
        refused(() -> p.stage(".config"), "stage .config", "holds");
        refused(() -> p.delete(".config"), "delete .config", "holds");
        assertTrue(p.keepsFolder(".config/gh/hosts.yml"));
        assertFalse(p.keepsFolder(".config/other.txt"));
        assertEquals(".config/other.txt", p.read(".config/other.txt").display());
        assertEquals(".config/other.txt", p.write(".config/other.txt").display());
        assertFalse(p.hidden(".config") || p.hidden(".config/other.txt") || p.hidden("notes.txt"));
    }

    /** AC-10: the workspace holds the home (its parent), and a mount is the home. */
    @Test
    void credentialFilesAreOutOfReachThroughAParentOrAMount() throws Exception {
        Path root = Files.createDirectories(t.resolve("root")).toRealPath();
        Path home = Files.createDirectories(root.resolve("dev"));
        plant(home);
        FilePolicy above = new FilePolicy(new Workspace(root), List.of(), List.of(), home);
        outOfReach(above, "dev/.netrc");
        outOfReach(above, "dev/.aws/credentials");
        refused(() -> above.stage("dev"), "stage dev", "holds");
        Path ws = Files.createDirectories(t.resolve("ws")).toRealPath();
        FilePolicy mounted = new FilePolicy(new Workspace(ws), List.of(home), List.of(), home);
        refused(() -> mounted.read(home.resolve(".netrc").toString()), "read mounted", "credential file or folder");
        assertTrue(mounted.hidden(home.resolve(".config/gh/hosts.yml").toString()));
        assertFalse(mounted.hidden(home.resolve(".config/other.txt").toString()));
    }

    /** AC-10: a credential folder that is a link (a dotfile manager's) is hidden where it leads too. */
    @Test
    void aLinkedCredentialFolderIsHiddenWhereItLeads() throws Exception {
        Path home = Files.createDirectories(t.resolve("home")).toRealPath();
        Path target = Files.createDirectories(home.resolve("dotfiles/aws"));
        Files.writeString(target.resolve("credentials"), "SECRET");
        Files.createSymbolicLink(home.resolve(".aws"), target);
        FilePolicy p = new FilePolicy(new Workspace(home), List.of(), List.of(), home);
        outOfReach(p, "dotfiles/aws/credentials");
        outOfReach(p, ".aws/credentials");
        assertFalse(p.hidden("dotfiles"));
    }

    /** AC-10: with the workspace elsewhere, a project's own file of the same name is an ordinary file. */
    @Test
    void aProjectFileOfTheSameNameIsOrdinary() throws Exception {
        Path home = Files.createDirectories(t.resolve("home")).toRealPath();
        Path ws = Files.createDirectories(home.resolve("proj"));
        Files.writeString(ws.resolve(".netrc"), "project");
        FilePolicy p = new FilePolicy(new Workspace(ws), List.of(), List.of(), home);
        assertEquals(".netrc", p.read(".netrc").display());
        assertFalse(p.hidden(".netrc"));
    }
}
