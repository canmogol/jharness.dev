package dev.jharness.process;

import java.util.Comparator;
import java.util.List;

/**
 * Spec 193 (D-225): replaces secrets in a stream of output read in pieces, before anything cuts it. Every character that
 * belongs to an occurrence of any secret is replaced, a run of them by one {@code ***}; a secret split across two reads is
 * replaced once whole, since an end that a secret starts with waits for the next read. What {@link #feed} returns holds no
 * character of a secret's occurrence, so a later cut, at any place, can't leave a prefix or a suffix of one.
 *
 * <p>Not thread-safe; callers hold their own lock.
 */
final class StreamRedactor {

    static final String MASK = "***";

    private final List<String> secrets;
    private final int hold;
    private final StringBuilder pending = new StringBuilder();
    /**
     * How many leading characters of {@link #pending} belong to an occurrence that started in an earlier read, whose
     * {@link #MASK} was returned already.
     */
    private int carry;
    /** Whether the last character returned so far was part of a {@link #MASK}, so an adjacent occurrence joins it. */
    private boolean masked;

    StreamRedactor(List<String> secrets) {
        // Review F4: a secret shorter than the minimum would mask every match of it in ordinary output.
        this.secrets = secrets.stream()
                .filter(x -> x != null && x.length() >= Redaction.MIN_SECRET)
                .distinct()
                .sorted(Comparator.comparingInt(String::length).reversed())
                .toList();
        this.hold = this.secrets.isEmpty() ? 0 : this.secrets.getFirst().length() - 1;
    }

    boolean none() {
        return secrets.isEmpty();
    }

    /** The redacted text that is safe to keep now; a possible start of a secret at the end waits for the next read. */
    String feed(CharSequence text) {
        return step(text, false);
    }

    /** The rest, once the stream ended: what waited is not a secret's start after all. */
    String finish() {
        return step("", true);
    }

    private String step(CharSequence text, boolean end) {
        if (secrets.isEmpty()) {
            return text.toString();
        }
        pending.append(text);
        String p = pending.toString();
        int n = p.length();
        boolean[] covered = new boolean[n];
        for (int i = 0; i < Math.min(carry, n); i++) {
            covered[i] = true;
        }
        int h = end ? n : n - heldBack(p);
        // The furthest end of an occurrence that starts before h; the carried one counts as starting before 0.
        int reach = carry;
        for (String x : secrets) {
            int marked = 0;
            for (int i = p.indexOf(x); i >= 0; i = p.indexOf(x, i + 1)) {
                for (int k = Math.max(i, marked); k < i + x.length(); k++) {
                    covered[k] = true;
                }
                marked = i + x.length();
                if (i < h) {
                    reach = Math.max(reach, i + x.length());
                }
            }
        }
        StringBuilder out = new StringBuilder(h);
        boolean inRun = masked;
        for (int i = 0; i < h; i++) {
            if (covered[i]) {
                if (!inRun) {
                    out.append(MASK);
                    inRun = true;
                }
            } else {
                out.append(p.charAt(i));
                inRun = false;
            }
        }
        if (h > 0) {
            carry = Math.max(0, reach - h);
            masked = inRun;
        }
        pending.setLength(0);
        pending.append(p, h, n);
        return out.toString();
    }

    /**
     * The longest end of {@code p} that a secret starts with. Every occurrence that starts before it ends inside {@code p}:
     * one that didn't would make a longer end that a secret starts with.
     */
    private int heldBack(String p) {
        int n = p.length();
        for (int j = Math.max(0, n - hold); j < n; j++) {
            int k = n - j;
            for (String x : secrets) {
                if (x.length() > k && x.charAt(0) == p.charAt(j) && x.regionMatches(0, p, j, k)) {
                    return k;
                }
            }
        }
        return 0;
    }
}
