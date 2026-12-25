package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.FileSystems;
import java.nio.file.Path;
import java.nio.file.PathMatcher;
import java.time.Duration;
import java.util.List;
import java.util.Random;
import java.util.regex.PatternSyntaxException;
import org.junit.jupiter.api.Test;

/** Spec 233: how deny globs are matched. */
class GlobTest {

    private static void quick(String glob, String name, boolean denied) {
        String what = glob.length() > 40 ? glob.substring(0, 40) + "…" : glob;
        for (boolean ignoreCase : new boolean[] {false, true}) {
            // Far more than a match takes, for slow machines.
            assertTimeoutPreemptively(
                    Duration.ofSeconds(10),
                    () -> assertEquals(
                            denied, DenyList.withCase(List.of(glob), ignoreCase).denied(name), what),
                    what);
        }
    }

    /** With many ways to match, a name that doesn't is told at once, and one that does is still denied. */
    @Test
    void aGlobWithManyWaysToMatchIsQuick() {
        String a200 = "a".repeat(200);
        for (String choices : List.of("{a,a}", "{a,?}", "{a,[a-c]}", "{*,a}", "{a,aa,}")) {
            quick(choices.repeat(200) + "b", a200 + "c", false);
            quick(choices.repeat(200) + "b", a200 + "b", true);
        }
        quick("*a".repeat(60) + "b", a200 + "c", false);
        quick("*a".repeat(60) + "b", a200 + "b", true);
        quick("**a".repeat(60) + "b", "a/".repeat(200) + "c", false);
        quick("**/a".repeat(60) + "/b", "a/".repeat(200) + "b", true);
        quick("x/" + "{a,a}".repeat(200) + "/**", "x/" + a200 + "/y", true);
        // Longer than a regular expression can be matched without running out of stack.
        quick("{a,b}".repeat(20_000), "a".repeat(20_000), true);
    }

    private static final List<String> GLOB_PARTS = List.of(
            "a", "b", "A", "é", "😀", "*", "**", "/", "?", "{", "}", ",", "[", "]", "[a-c]", "[!a]", "[^a]", "[!-a]",
            "[a-]", "\\", "\\*", ".", "-", "(", "|", "$", "^", "+", "{a,b}", "{a,ab,}", "{*,b/c}");
    private static final List<String> NAME_PARTS =
            List.of("a", "b", "A", "c", "é", "😀", "/", ".", "-", "*", "^", "{", "}", ",", "]", "[", "(", "|", "$");

    private static String random(Random r, List<String> parts, int most) {
        StringBuilder b = new StringBuilder();
        for (int n = 1 + r.nextInt(most); n > 0; n--) {
            b.append(parts.get(r.nextInt(parts.size())));
        }
        return b.toString();
    }

    /** The same names match as with the JDK's own matcher, and the same globs are errors. */
    @Test
    void itAgreesWithTheJdksMatcher() {
        Random r = new Random(233);
        int matched = 0;
        int refused = 0;
        for (int i = 0; i < 20_000; i++) {
            String glob = random(r, GLOB_PARTS, 7);
            PathMatcher jdk;
            try {
                jdk = FileSystems.getDefault().getPathMatcher("glob:" + glob);
            } catch (PatternSyntaxException e) {
                assertThrows(PatternSyntaxException.class, () -> Glob.of(glob, false), glob);
                refused++;
                continue;
            }
            Glob ours = Glob.of(glob, false);
            for (int j = 0; j < 20; j++) {
                Path name = Path.of(random(r, NAME_PARTS, 6));
                boolean m = jdk.matches(name);
                assertEquals(m, ours.matches(name.toString()), glob + " on " + name);
                matched += m ? 1 : 0;
            }
        }
        assertTrue(matched > 2000 && refused > 1000, matched + " matched, " + refused + " refused");
    }
}
