package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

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
}
