package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Locale;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 216 (review R5-F1 of PR #348): macOS's file system ignores case, so {@code .ENV} there is the file {@code .env}. The
 * deny list ignores case on macOS, as the file system does, and keeps it on Linux. The mode is forced here, so both run on
 * either system.
 */
class DenyListCaseTest {

    @TempDir
    Path t;

    @Test
    void ignoringCaseDeniesEverySpelling() {
        DenyList d = DenyList.withCase(List.of("vault/**", "*.Clé", "[a-c]x"), true);
        for (String p : List.of(
                ".ENV",
                ".Env",
                ".ENV.LOCAL",
                "sub/SERVER.KEY",
                "X.PEM",
                "ID_RSA.pub",
                ".GIT/config",
                "sub/.Git/HEAD",
                "VAULT/notes.txt",
                "Vault",
                "a/b.CLÉ",
                "a/b.clé",
                "Bx",
                "log.BODIES.JSONL")) {
            assertTrue(d.denied(p), p);
            assertTrue(d.deniedInWorkspace(p, x -> false), p);
        }
        assertTrue(d.deniedEntry(Path.of(".ENV")));
        assertTrue(d.deniedEntry(Path.of("VAULT")));
        assertTrue(d.deniedEntry(Path.of("sub/X.PEM")));
        assertFalse(d.denied("README.md"));
        assertFalse(d.denied("dx"));
    }

    @Test
    void keepingCaseDeniesOnlyTheSpellingWritten() {
        DenyList d = DenyList.withCase(List.of("vault/**"), false);
        assertTrue(d.denied(".env"));
        assertFalse(d.denied(".ENV"));
        assertFalse(d.denied("VAULT/notes.txt"));
        assertFalse(d.deniedEntry(Path.of("X.PEM")));
    }

    @Test
    void theModeFollowsTheSystem() {
        boolean mac = System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("mac");
        assertEquals(mac, DenyList.IGNORE_CASE);
        assertEquals(mac, new DenyList(List.of()).denied(".ENV"));
        assertEquals(mac, DenyList.only(List.of("*.key")).denied("A.KEY"));
    }

    /** JHarness's own folder and the home's credential files are hidden in any spelling, on every system. */
    @Test
    void theJharnessFolderAndCredentialFilesAreHiddenInAnySpelling() throws Exception {
        Path home = Files.createDirectories(t.resolve("home")).toRealPath();
        FilePolicy p = new FilePolicy(new Workspace(home), List.of(), List.of(), home);
        for (String x : List.of(
                ".JHARNESS/settings.json",
                ".JHarness",
                ".NETRC",
                ".Aws/Credentials",
                ".CONFIG/GH/hosts.yml",
                ".Git-Credentials",
                ".SSH/config")) {
            assertTrue(p.hidden(x), x);
        }
        assertFalse(p.hidden("notes.txt"));
    }
}
