package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.testing.Tries;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Spec 193 (D-225): {@link StreamRedactor} gives the same text however the output is split into reads. */
class StreamRedactorTest {

    /** Every character of an occurrence of any secret masked, a run of them by one mask: the text read in one piece. */
    static String reference(String text, List<String> secrets) {
        boolean[] covered = new boolean[text.length()];
        for (String x : secrets) {
            if (x.length() < Redaction.MIN_SECRET) {
                continue;
            }
            for (int i = text.indexOf(x); i >= 0; i = text.indexOf(x, i + 1)) {
                for (int k = i; k < i + x.length(); k++) {
                    covered[k] = true;
                }
            }
        }
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < text.length(); i++) {
            if (!covered[i]) {
                out.append(text.charAt(i));
            } else if (i == 0 || !covered[i - 1]) {
                out.append(StreamRedactor.MASK);
            }
        }
        return out.toString();
    }

    static String fed(List<String> secrets, List<String> reads) {
        StreamRedactor r = new StreamRedactor(secrets);
        StringBuilder out = new StringBuilder();
        reads.forEach(x -> out.append(r.feed(x)));
        return out.append(r.finish()).toString();
    }

    record Case(List<String> secrets, List<String> reads) {
        String text() {
            return String.join("", reads);
        }
    }

    /** Review F4: a secret shorter than {@link Redaction#MIN_SECRET} is left alone, or every "1" in the output would go. */
    @Test
    void secretsShorterThanTheMinimumAreLeftAlone() {
        assertEquals(4, Redaction.MIN_SECRET);
        assertEquals("1 abc *** 1", fed(List.of("1", "abc", "abcd"), List.of("1 ab", "c abcd 1")));
        assertEquals("1 abc *** 1", Redaction.redact("1 abc abcd 1", List.of("1", "abc", "abcd")));
    }

    @Test
    void examples() {
        assertEquals("a *** b", fed(List.of("tok-123"), List.of("a tok-123 b")));
        assertEquals("a *** b", fed(List.of("tok-123"), List.of("a to", "k-1", "23 b")));
        // A shorter secret inside a longer one split across reads: the longer one's ends don't show around the
        // shorter's mask.
        assertEquals("xx***yy", fed(List.of("abcdefgh", "cdef"), List.of("xxabcdef", "ghyy")));
        // Two secrets that overlap: no character of either shows.
        assertEquals("***", fed(List.of("xabc", "abcdefgh"), List.of("xabcdefgh")));
        assertEquals("***", fed(List.of("xabc", "abcdefgh"), List.of("xa", "bc", "defgh")));
        // An occurrence that starts before a held end and runs into it.
        assertEquals("x***", fed(List.of("abab"), List.of("xaba", "b")));
        assertEquals("x***b", fed(List.of("abab"), List.of("xababb")));
        // A start of a secret at the very end is output, not a secret.
        assertEquals("abc tok", fed(List.of("tok-123"), List.of("abc tok")));
        assertEquals("plain", fed(List.of(), List.of("pl", "ain")));
    }

    @Test
    void anySplitGivesTheWholeTextsResult() {
        List<Case> edges = List.of(
                new Case(List.of("aaaa"), List.of("a", "a", "a", "a", "a", "a")),
                new Case(List.of("ababab", "baba"), List.of("ab", "ab", "ab", "ab")),
                new Case(List.of("abbb", "bbbb"), List.of("a", "b", "b", "b", "b", "a")),
                new Case(List.of("wxyz", "xyzz", "yzzz"), List.of("wxy", "zzz", "wxyz")));
        Tries.forAll(
                "any split gives the whole text's result",
                5_000,
                edges,
                g -> {
                    List<String> secrets =
                            g.list(1, 3, () -> g.stringOf("ab*", g.between(Redaction.MIN_SECRET - 1, 7)));
                    List<String> reads = g.list(0, 10, () -> g.stringOf("ab.*", 8));
                    return new Case(secrets, reads);
                },
                c -> {
                    String want = reference(c.text(), c.secrets());
                    assertEquals(want, fed(c.secrets(), c.reads()));
                    List<String> chars = new ArrayList<>();
                    c.text().chars().forEach(ch -> chars.add(String.valueOf((char) ch)));
                    assertEquals(want, fed(c.secrets(), chars), "one character per read");
                });
    }
}
