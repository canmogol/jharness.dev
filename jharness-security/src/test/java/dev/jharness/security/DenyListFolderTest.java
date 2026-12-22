package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Path;
import java.text.Normalizer;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * A deny glob that names a folder by its path denies everything in the folder, and {@code vault/}, {@code /vault},
 * {@code ./vault} and {@code **}{@code /vault} are read as in {@code .gitignore} (D-255). A tool file's {@code reads} list
 * keeps the plain reading, where a wider match would show more.
 */
class DenyListFolderTest {

    private static final List<String> PATHS = List.of(
            "vault",
            "vault/x",
            "a/vault",
            "a/vault/x",
            "a/vault/d/x",
            "a/vaults/x",
            "a/x",
            "b/vault/x",
            "b/a/vault/x",
            "a",
            "top");

    private static List<String> matched(DenyList d) {
        return PATHS.stream().filter(d::denied).toList();
    }

    private static void denies(String glob, String... paths) {
        DenyList d = new DenyList(List.of(glob));
        assertEquals(List.of(paths), matched(d), "\"" + glob + "\"");
        for (String p : PATHS) {
            assertEquals(d.denied(p), d.deniedInWorkspace(p, x -> false), glob + " " + p);
            // The walks ask about each folder on the way, then the entry itself.
            Path at = Path.of("");
            boolean walked = false;
            for (Path part : Path.of(p)) {
                at = at.resolve(part);
                walked |= d.deniedEntry(at);
            }
            assertEquals(d.denied(p), walked, "walk: " + glob + " " + p);
        }
    }

    @Test
    void aFolderNamedByItsPathIsDeniedWithItsContents() {
        denies("a/vault", "a/vault", "a/vault/x", "a/vault/d/x");
        denies("a/*", "a/vault", "a/vault/x", "a/vault/d/x", "a/vaults/x", "a/x");
        denies("{a,b}/vault", "a/vault", "a/vault/x", "a/vault/d/x", "b/vault/x");
        denies("*/vault", "a/vault", "a/vault/x", "a/vault/d/x", "b/vault/x");
    }

    @Test
    void theSpellingsAreReadAsInGitignore() {
        String[] everywhere = {"vault", "vault/x", "a/vault", "a/vault/x", "a/vault/d/x", "b/vault/x", "b/a/vault/x"};
        for (String g : List.of(
                "vault",
                "vault/",
                "vault//",
                "vault\\/",
                "**/vault",
                "**/vault/",
                "/**/vault",
                "**/vault/**",
                "vault/**")) {
            denies(g, everywhere);
        }
        for (String g : List.of("/vault", "./vault", "/vault/", "././vault", "//vault", "/vault/**", "./vault/**")) {
            denies(g, "vault", "vault/x");
        }
        for (String g : List.of("a/vault/", "/a/vault", "/a/vault/", "./a/vault", "/a/vault/**")) {
            denies(g, "a/vault", "a/vault/x", "a/vault/d/x");
        }
        denies("**/a/vault", "a/vault", "a/vault/x", "a/vault/d/x", "b/a/vault/x");
        denies("a/vault/**", "a/vault", "a/vault/x", "a/vault/d/x", "b/a/vault/x");
        denies("a/vault/**/", "a/vault", "a/vault/x", "a/vault/d/x", "b/a/vault/x");
        for (String g : List.of("./a/*", "/a/*/", "a/*/")) {
            denies(g, "a/vault", "a/vault/x", "a/vault/d/x", "a/vaults/x", "a/x");
        }
    }

    /** Globs that name nothing deny nothing; those made of wildcards alone say everything. */
    @Test
    void oddGlobs() {
        for (String g : List.of("", "/", "//", "./", ".//", ".", "/.", "..", "../vault", "a/../vault", "x{/,y}")) {
            denies(g);
        }
        String[] all = PATHS.toArray(String[]::new);
        for (String g : List.of("**", "**/", "/**", "./**", "*", "*/", "/*", "**/*", "**/**")) {
            denies(g, all);
        }
        for (String g : List.of("vault\\", "[a/b]", "{a,{b,c}}", "{a")) {
            assertThrows(RuntimeException.class, () -> new DenyList(List.of(g)), g);
        }
        DenyList escaped = new DenyList(List.of("a/\\*x/", "/\\[b\\]", "q\\\\/"));
        assertTrue(escaped.denied("a/*x/f"));
        assertFalse(escaped.denied("a/yx/f"));
        assertTrue(escaped.denied("[b]/f"));
        assertTrue(escaped.denied("d/q\\/f"));
    }

    /** A path outside the workspace has no folders "from the top": only its whole form counts, as before. */
    @Test
    void anAbsolutePathIsNotMatchedFolderByFolder() {
        DenyList d = new DenyList(List.of("*/home", "**/home/me"));
        assertFalse(d.denied("/home/me/ws/App.java"));
        assertTrue(d.denied("/home/me"));
    }

    @Test
    void aGlobIntoABuildFolderStillHidesNothingThere() {
        DenyList d = new DenyList(List.of("target/classes", "vault/", "/app", "**/keep"));
        assertFalse(d.deniedInWorkspace("target/classes/x", p -> true));
        assertFalse(d.deniedInWorkspace("target/vault/x", p -> true));
        assertFalse(d.deniedInWorkspace("target/keep/x", p -> true));
        assertTrue(d.deniedInWorkspace("target/classes/x", p -> false));
        assertTrue(d.deniedInWorkspace("vault/target/x", p -> true));
        assertTrue(d.deniedInWorkspace("app/target/x", p -> true));
        assertTrue(d.inBuildFolder("target/classes", p -> true));
        assertFalse(d.inBuildFolder("app/target", p -> true));
        DenyList at = new DenyList(List.of("a/target/"));
        assertTrue(at.deniedInWorkspace("a/target/x", p -> true));
        assertFalse(at.deniedInWorkspace("b/target/x", p -> true));
    }

    @Test
    void foldersMatchInAnyCaseAndUnicodeFormAsPathsDo() {
        for (String g : List.of("a/vault", "/a/vault/", "**/a/vault")) {
            assertTrue(DenyList.withCase(List.of(g), true).denied("A/Vault/x"), g);
            assertFalse(DenyList.withCase(List.of(g), false).denied("A/Vault/x"), g);
        }
        assertTrue(DenyList.withCase(List.of("a/paßwords/"), true).denied("a/PASSWORDS/x"));
        String nfc = Normalizer.normalize("a/données", Normalizer.Form.NFC);
        String nfd = Normalizer.normalize("a/données", Normalizer.Form.NFD);
        assertNotEquals(nfc, nfd);
        assertTrue(new DenyList(List.of(nfc)).denied(nfd + "/x"));
        assertTrue(new DenyList(List.of("./" + nfd + "/")).denied(nfc + "/x"));
    }

    /**
     * The wider reading only adds: over many globs and paths, whatever a glob matches as written stays denied, a glob that
     * can be read as written can be read here, and the walk's check agrees with the whole path's.
     */
    @Test
    void theReadingNeverDeniesLessThanTheGlobAsWritten() {
        List<String> pieces =
                List.of("a", "b", "/", "/", "./", "**/", "/**", "*", "?", "{a,b}", "[ab]", "\\/", "..", ".");
        List<String> parts = List.of("a", "b", "ab", "a.b", "..b");
        java.util.Random random = new java.util.Random(222);
        for (int n = 0; n < 20_000; n++) {
            StringBuilder g = new StringBuilder();
            for (int i = random.nextInt(5); i >= 0; i--) {
                g.append(pieces.get(random.nextInt(pieces.size())));
            }
            StringBuilder p = new StringBuilder(parts.get(random.nextInt(parts.size())));
            for (int i = random.nextInt(4); i > 0; i--) {
                p.append('/').append(parts.get(random.nextInt(parts.size())));
            }
            String glob = g.toString();
            String path = p.toString();
            DenyList written;
            try {
                written = DenyList.only(List.of(glob));
            } catch (java.util.regex.PatternSyntaxException e) {
                continue;
            }
            DenyList list = new DenyList(List.of(glob));
            String what = "\"" + glob + "\" " + path;
            assertTrue(!written.denied(path) || list.denied(path), what);
            boolean walked = false;
            Path at = Path.of("");
            for (Path part : Path.of(path)) {
                at = at.resolve(part);
                walked |= list.deniedEntry(at);
            }
            assertEquals(list.denied(path), walked, "walk: " + what);
        }
    }

    /** What a tool may read back: exactly the globs as written, or a file next to the one named would show. */
    @Test
    void aReadBackListIsNotWidened() {
        for (String g :
                List.of("a/vault", "a/vault/", "/a/vault", "./a/vault", "vault/", "/vault", "./vault", "/", "**/")) {
            List<String> exact = g.equals("a/vault") ? List.of("a/vault") : List.of();
            assertEquals(exact, matched(DenyList.only(List.of(g))), g);
        }
        assertEquals(
                List.of("a/vault", "a/vault/x", "a/vault/d/x", "b/vault/x", "b/a/vault/x"),
                matched(DenyList.only(List.of("**/vault", "**/vault/**"))),
                "not the one at the top");
        assertEquals(List.of("a/vault", "a/x"), matched(DenyList.only(List.of("a/*"))));
        assertFalse(DenyList.only(List.of("a/vault")).denied("a/vault/.env"));
    }
}
