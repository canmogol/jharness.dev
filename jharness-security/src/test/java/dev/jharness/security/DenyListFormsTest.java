package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Glob;
import java.util.List;
import java.util.Random;
import org.junit.jupiter.api.Test;

/** Spec 234: every form a deny list makes of a glob the settings accept is valid, so none is ever left out. */
class DenyListFormsTest {

    private static final List<String> PARTS = List.of(
            "a",
            "Z",
            "_",
            "ß",
            "ſ",
            "é",
            "e\u0301",
            "\u212b",
            "\u200d",
            "\uf000",
            "\uf02a",
            "*",
            "**",
            "/",
            "/**",
            "**/",
            "./",
            "?",
            "{",
            "}",
            ",",
            "[",
            "]",
            "[_-a]",
            "[a-z]",
            "[!a]",
            "[^-a]",
            "[ß-ſ]",
            "[Å-\u212b]",
            "\\",
            "\\/",
            "\\\u200d",
            "\\ß",
            "\\{",
            ".",
            "-",
            "{a,b}",
            "{a\u200d,b/**}");

    @Test
    void whatTheSettingsAcceptBuildsAList() {
        Random r = new Random(234);
        int accepted = 0;
        for (int i = 0; i < 30_000; i++) {
            StringBuilder b = new StringBuilder();
            for (int n = 1 + r.nextInt(6); n > 0; n--) {
                b.append(PARTS.get(r.nextInt(PARTS.size())));
            }
            String glob = b.toString();
            try {
                Glob.check(glob);
            } catch (java.util.regex.PatternSyntaxException e) {
                continue;
            }
            accepted++;
            for (boolean ignoreCase : new boolean[] {false, true}) {
                assertDoesNotThrow(
                        () -> {
                            DenyList d = DenyList.withCase(List.of(glob), ignoreCase);
                            d.each();
                            d.namesEntry("a/b", "c/a", true);
                            d.ripgrepGlobsInMount();
                        },
                        glob);
            }
        }
        assertTrue(accepted > 10_000, accepted + " accepted");
    }

    /** Folding the whole glob would break it here; the rest is folded all the same. */
    @Test
    void aGlobWhoseFoldBreaksIsStillFolded() {
        DenyList d = DenyList.withCase(List.of("[_-a]maß.txt", "{gruß\u200d,x\uf000y}/k"), true);
        assertTrue(d.denied("Amass.txt"));
        assertTrue(d.denied("_MASS.TXT"));
        assertFalse(d.denied("bmass.txt"));
        assertTrue(d.denied("gruss/k"));
    }

    /** A slash written as an escape is one like any other. */
    @Test
    void anEscapedSlashBeforeTheStarsIsOne() {
        DenyList d = DenyList.withCase(List.of("vault\\/**"), false);
        assertTrue(d.denied("vault/a") && d.denied("vault") && d.denied("x/vault/a"));
    }
}
