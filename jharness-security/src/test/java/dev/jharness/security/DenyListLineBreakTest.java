package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Glob;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * Spec 216 (review F1 of PR #348, round 2): a name with a line break in it is matched by the deny list's globs as any other
 * name; a glob's {@code *} used to stop at the line break.
 */
class DenyListLineBreakTest {

    @Test
    void namesWithLineBreaksAreMatched() {
        DenyList d = new DenyList(List.of("vault/**", "secret*"));
        for (String p :
                List.of("vault/a\nb", "vault/�: \nx", "vault/a\rb", "x/a\n.key", "secret\nfile", "a b/.env.local")) {
            assertTrue(d.denied(p), p.replace("\n", "\\n"));
        }
        assertTrue(d.deniedEntry(Path.of("vault")));
        assertTrue(d.deniedEntry(Path.of("x/a\n.key")));
        assertTrue(d.deniedEntry(Path.of("secret\nfile")));
        assertFalse(d.denied("notes\ntxt"));
        assertFalse(d.deniedEntry(Path.of("notes\ntxt")));
    }

    /** What a denied folder holds is denied by its full path, whatever is in the names below the folder. */
    @Test
    void contentsWithLineBreaksOfADeniedFolderAreDenied() {
        DenyList d = new DenyList(List.of("a/vault", "b/v**t"));
        for (String p : List.of("a/vault/x\ny", "a/vault/x\ny/z", "a/vault/x\r\ny", "b/v\nx/t/f", "b/vault/x\ny")) {
            assertTrue(d.denied(p), p.replace("\n", "\\n"));
        }
        assertFalse(d.denied("a/vaults/x\ny"));
    }

    /**
     * Review R3-F1 of PR #348: with a file name encoding that isn't UTF-8 ({@code LC_ALL=C} and no {@code LANG}, as in many
     * containers and ssh sessions), names with line breaks are matched without an exception, hidden or not. Surefire's JVM
     * keeps the encoding it started with, so a second JVM runs {@link Child} under {@code LC_ALL=C}; on Linux its
     * {@code sun.jnu.encoding} is then ANSI_X3.4-1968 (checked), on macOS always UTF-8 (the check runs, proving less).
     */
    @Test
    void namesWithLineBreaksAreMatchedWithAnAsciiFileNameEncoding() throws Exception {
        String javaBin = Path.of(System.getProperty("java.home"), "bin", "java").toString();
        ProcessBuilder pb = new ProcessBuilder(
                        javaBin, "-cp", System.getProperty("java.class.path"), Child.class.getName())
                .redirectErrorStream(true);
        pb.environment().remove("LANG");
        pb.environment().remove("LC_CTYPE");
        pb.environment().put("LC_ALL", "C");
        Process p = pb.start();
        String out = new String(p.getInputStream().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), out);
        assertTrue(out.contains("ok"), out);
        if (System.getProperty("os.name").toLowerCase(java.util.Locale.ROOT).contains("linux")) {
            assertFalse(
                    out.contains("encoding UTF-8"), "the child should run with an ASCII file name encoding: " + out);
        }
    }

    /** Run by the test above in a JVM of its own. */
    public static final class Child {
        public static void main(String[] args) {
            System.out.println("encoding " + System.getProperty("sun.jnu.encoding"));
            DenyList d = new DenyList(List.of("vault/**", "secret*"));
            check(d.denied("vault/a\nb"), "vault/a\\nb");
            check(d.denied("x/a\n.key"), "x/a\\n.key");
            check(d.denied("secret\nfile"), "secret\\nfile");
            check(!d.denied("notes\ntxt"), "notes\\ntxt");
            check(d.deniedEntry(Path.of("x/a\n.key")), "entry x/a\\n.key");
            check(!d.deniedEntry(Path.of("notes\ntxt")), "entry notes\\ntxt");
            System.out.println("ok");
        }

        private static void check(boolean b, String what) {
            if (!b) {
                throw new AssertionError(what);
            }
        }
    }

    /** Review R3-F1: DenyList's own glob reading agrees with the JDK's {@code glob:} matcher on names without line breaks. */
    @Test
    void theGlobReadingMatchesTheJdksMatcher() {
        List<String> globs = List.of(
                ".env",
                ".env.*",
                "*.pem",
                "id_rsa*",
                ".git/**",
                "**/.git/**",
                "*.bodies.jsonl",
                "vault/**",
                "a?c",
                "[abc]x",
                "[!a-c]x",
                "[^a]x",
                "{foo,bar}.txt",
                "x\\*y",
                "**",
                "*",
                "src/*/k.key",
                "a+b(c)|d",
                "[a-]z",
                "{a,b}/**/c.key");
        List<String> paths = List.of(
                ".env",
                ".env.local",
                "x.pem",
                "a/b.pem",
                "id_rsa.pub",
                ".git/config",
                "sub/.git/HEAD",
                "vault",
                "vault/x/y",
                "abc",
                "axc",
                "ax",
                "bx",
                "dx",
                "^x",
                "foo.txt",
                "bar.txt",
                "baz.txt",
                "x*y",
                "xay",
                "src/m/k.key",
                "src/m/n/k.key",
                "a+b(c)|d",
                "-z",
                "az",
                "a/q/r/c.key",
                "b/c.key",
                "c/c.key",
                "");
        for (String g : globs) {
            java.nio.file.PathMatcher jdk =
                    java.nio.file.FileSystems.getDefault().getPathMatcher("glob:" + g);
            Glob ours = Glob.of(g, false);
            for (String p : paths) {
                assertEquals(jdk.matches(Path.of(p)), ours.matches(p), g + " on " + p);
            }
        }
    }
}
