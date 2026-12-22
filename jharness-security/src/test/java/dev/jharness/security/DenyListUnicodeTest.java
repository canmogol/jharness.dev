package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Path;
import java.text.Normalizer;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * Spec 216 (review R4-F1 of PR #348): a deny glob matches a name whatever its Unicode normalization, on every platform. On
 * macOS a folder made as {@code données} can come back from git (with {@code core.precomposeunicode=false}) or from the file
 * system in decomposed form (NFD); the glob, written in composed form (NFC), still has to deny it, and the other way round.
 */
class DenyListUnicodeTest {

    private static String nfc(String s) {
        return Normalizer.normalize(s, Normalizer.Form.NFC);
    }

    private static String nfd(String s) {
        return Normalizer.normalize(s, Normalizer.Form.NFD);
    }

    @Test
    void theFormsDiffer() {
        assertNotEquals(nfc("données"), nfd("données"));
        assertNotEquals(nfc("*.clé"), nfd("*.clé"));
    }

    @Test
    void aComposedFolderGlobDeniesADecomposedName() {
        DenyList d = new DenyList(List.of(nfc("données/**")));
        for (String p : List.of(nfd("données/a.txt"), nfd("données"), nfd("sub/données/x/y"))) {
            assertTrue(d.denied(p), p);
            assertTrue(d.deniedInWorkspace(p, x -> false), p);
        }
        assertTrue(d.deniedEntry(Path.of(nfd("données"))));
        assertTrue(d.deniedEntry(Path.of(nfd("données/a.txt"))));
        assertFalse(d.denied(nfd("donnees/a.txt")));
    }

    @Test
    void aDecomposedFolderGlobDeniesAComposedName() {
        DenyList d = new DenyList(List.of(nfd("données/**")));
        for (String p : List.of(nfc("données/a.txt"), nfc("données"), nfc("sub/données/x/y"))) {
            assertTrue(d.denied(p), p);
            assertTrue(d.deniedInWorkspace(p, x -> false), p);
        }
        assertTrue(d.deniedEntry(Path.of(nfc("données"))));
        assertFalse(d.denied(nfc("donnees/a.txt")));
    }

    @Test
    void aComposedNameGlobDeniesADecomposedName() {
        DenyList d = new DenyList(List.of(nfc("*.clé")));
        for (String p : List.of(nfd("a.clé"), nfd("x/y/b.clé"))) {
            assertTrue(d.denied(p), p);
            assertTrue(d.deniedInWorkspace(p, x -> false), p);
            assertTrue(d.deniedEntry(Path.of(p)), p);
        }
        assertFalse(d.denied(nfd("a.cle")));
    }

    @Test
    void aDecomposedNameGlobDeniesAComposedName() {
        DenyList d = new DenyList(List.of(nfd("*.clé")));
        for (String p : List.of(nfc("a.clé"), nfc("x/y/b.clé"))) {
            assertTrue(d.denied(p), p);
            assertTrue(d.deniedEntry(Path.of(p)), p);
        }
        assertFalse(d.denied(nfc("a.cle")));
    }

    @Test
    void aCharacterClassMatchesEitherForm() {
        DenyList d = new DenyList(List.of(nfc("[é]tat"), nfd("caf[é]")));
        assertTrue(d.denied(nfd("état")));
        assertTrue(d.denied(nfc("état")));
        assertTrue(d.denied(nfc("café")));
        assertTrue(d.denied(nfd("café")));
    }

    @Test
    void aDecomposedBuildFolderAboveADeniedNameStillDenies() {
        DenyList d = new DenyList(List.of(nfc("données/**")));
        assertTrue(d.deniedInWorkspace(nfd("données/target/x"), x -> true));
    }

    /**
     * Review R5-F2 of PR #348: NFC lengthens a composition exclusion (U+0958 becomes U+0915 U+093C), so a {@code ?} or a
     * character class written with one matches the raw name, as the JDK's glob does; NFC never narrows what is denied.
     */
    @Test
    void compositionExclusionsMatchAsWritten() {
        for (String c : List.of("\u0958", "\u0344", "\uFB2A")) {
            assertNotEquals(c, nfc(c), c);
            DenyList d = new DenyList(List.of("secret-?.txt", "key[" + c + "]", "dir" + c + "/**"));
            for (String p : List.of("secret-" + c + ".txt", "key" + c, "a/key" + c, "dir" + c + "/x", "dir" + c)) {
                assertTrue(d.denied(p), p);
                assertTrue(d.deniedEntry(Path.of(p)), p);
                assertTrue(d.deniedInWorkspace(p, x -> false), p);
                java.nio.file.PathMatcher jdk = java.nio.file.FileSystems.getDefault()
                        .getPathMatcher("glob:" + (p.startsWith("secret") ? "secret-?.txt" : "key[" + c + "]"));
                // The JDK's Linux matcher agrees; its macOS one (CANON_EQ) misses the class, one of the gaps R4-F1
                // names.
                if (!p.startsWith("dir") && !p.contains("/") && !DenyList.IGNORE_CASE) {
                    assertTrue(jdk.matches(Path.of(p)), "the JDK matches " + p);
                }
            }
            // The NFC forms still match each other.
            assertTrue(d.denied(nfc("dir" + c) + "/x"), c);
        }
    }
}
