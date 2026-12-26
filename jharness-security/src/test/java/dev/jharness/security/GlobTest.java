package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Glob;
import java.nio.file.FileSystems;
import java.nio.file.Path;
import java.nio.file.PathMatcher;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.Random;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;
import java.util.stream.Collectors;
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

    /** Ignoring case, the same names match as with the JDK's matcher when both are in lower case. */
    @Test
    void ignoringCaseItAgreesWithTheJdksMatcherToo() {
        Random r = new Random(2330);
        int matched = 0;
        for (int i = 0; i < 20_000; i++) {
            String glob = random(r, GLOB_PARTS, 7);
            String rest = glob.replace("[a-c]", "").replace("[a-]", "");
            if (rest.contains("[") && rest.contains("-")) {
                continue; // a range such as [!-a] holds the capitals, and in lower case it doesn't
            }
            PathMatcher jdk;
            try {
                jdk = FileSystems.getDefault().getPathMatcher("glob:" + glob.toLowerCase(Locale.ROOT));
            } catch (PatternSyntaxException e) {
                continue;
            }
            Glob ours = Glob.of(glob, true);
            for (int j = 0; j < 20; j++) {
                Path name = Path.of(random(r, NAME_PARTS, 6));
                boolean m = jdk.matches(Path.of(name.toString().toLowerCase(Locale.ROOT)));
                assertEquals(m, ours.matches(name.toString()), glob + " on " + name);
                matched += m ? 1 : 0;
            }
        }
        assertTrue(matched > 2000, matched + " matched");
    }

    /** Letters are one with those a regular expression takes for one, and {@code ß} with its capital too. */
    @Test
    void ignoringCaseTakesTheSameLettersForOne() {
        List<String> letters = java.util.stream.IntStream.rangeClosed(0, Character.MAX_CODE_POINT)
                .filter(c -> Character.toUpperCase(c) != c || Character.toLowerCase(c) != c)
                .mapToObj(Character::toString)
                .toList();
        assertTrue(letters.size() > 2000, "" + letters.size());
        String all = String.join("", letters);
        List<String> more = new java.util.ArrayList<>();
        for (String c : letters) {
            Set<String> regex = Pattern.compile(c, Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE)
                    .matcher(all)
                    .results()
                    .map(m -> m.group())
                    .collect(Collectors.toSet());
            Glob glob = Glob.of(c, true);
            for (String d : letters) {
                boolean m = glob.matches(d);
                assertTrue(m || !regex.contains(d), c + " no longer matches " + d);
                if (m && !regex.contains(d)) {
                    more.add(c + d);
                }
            }
        }
        assertTrue(Set.of("ßẞ", "ẞß").containsAll(more), "also match: " + more);
    }
}
