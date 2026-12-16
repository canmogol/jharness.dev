package dev.jharness.process;

import java.util.List;

/** Spec 193 (review F1): secrets replaced in one whole text, as {@link StreamRedactor} does for a stream. */
public final class Redaction {

    /** Review F4: shorter secrets aren't redacted (Session names them at start); a 1-character one would mask every match. */
    public static final int MIN_SECRET = 4;

    private Redaction() {
    }

    /** {@code text} with every occurrence of each secret replaced by {@code ***}; secrets shorter than the minimum stay. */
    public static String redact(String text, List<String> secrets) {
        if (text == null || text.isEmpty()) {
            return text;
        }
        StreamRedactor r = new StreamRedactor(secrets);
        if (r.none()) {
            return text;
        }
        return r.feed(text) + r.finish();
    }
}
