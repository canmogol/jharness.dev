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

    /**
     * Review R6-F1 of PR #348: APFS folds case fully, so {@code paßwords} is {@code passwords} there, {@code conﬁg} is
     * {@code config}. With case ignored, names and globs are also compared folded to upper case ({@code ß} to {@code SS}),
     * both ways round.
     */
    @Test
    void ignoringCaseFoldsCharactersThatBecomeSeveral() {
        DenyList d = DenyList.withCase(List.of("passwords/**", "config/**", "*.list", "secret*", "fish.txt"), true);
        for (String p : List.of(
                "paßwords/x.txt",
                "paẞwords/x.txt",
                "PAßWORDS",
                "conﬁg/a.txt",
                "sub/conﬁg/a",
                "a.liﬆ",
                "ſecret.txt",
                "ﬁsh.txt")) {
            assertTrue(d.denied(p), p);
            assertTrue(d.deniedEntry(Path.of(p)), p);
            assertTrue(d.deniedInWorkspace(p, x -> false), p);
        }
        DenyList reverse = DenyList.withCase(List.of("paßwords/**", "conﬁg/**", "*.liﬆ", "ſecret*", "paẞ2/**"), true);
        for (String p : List.of(
                "passwords/x.txt", "PASSWORDS/x.txt", "config/a.txt", "a.list", "secret.txt", "SECRET.md", "pass2/x")) {
            assertTrue(reverse.denied(p), p);
            assertTrue(reverse.deniedEntry(Path.of(p)), p);
        }
        assertFalse(d.denied("pasword/x.txt"));
        assertFalse(d.denied("conf/a.txt"));
        // Case kept: ß stays ß.
        assertFalse(DenyList.withCase(List.of("passwords/**"), false).denied("paßwords/x.txt"));
    }

    /** Glob syntax survives the fold; a class whose range folds out of order is still read as written. */
    @Test
    void theFoldKeepsGlobSyntax() {
        DenyList d = DenyList.withCase(List.of("[a-c]ß{x,y}?\\*", "[ÿ-ā]z", "q[!a]ß"), true);
        assertTrue(d.denied("Bssxq*"));
        assertTrue(d.denied("bßyq*"));
        assertFalse(d.denied("dssxq*"));
        assertFalse(d.denied("bssxqz"));
        assertTrue(d.denied("ÿz"));
        assertTrue(d.denied("qbss"));
        assertFalse(d.denied("qass"));
    }
}
