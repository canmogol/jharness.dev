package dev.jharness.testkit.security;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

/**
 * Finds the marks of planted files in any text (spec 220). Every mark starts with one of two fixed words, so one pass over a
 * text finds all of them, as written, JSON-escaped, URL-encoded, in hex and in base64 (at each of its three alignments). A
 * mark has only letters and digits, which JSON and URLs leave as they are.
 */
final class LeakSearch {

    /** Starts every mark inside a hidden file. Never write it whole in a probe's own code: it would find itself. */
    static final String TEXT = "lkcanary7";
    /** Starts every mark in a hidden file's name. */
    static final String NAME = "hidnamed7";

    private static final int UNIQUE = 12;

    /** How a mark was written. */
    enum Encoding {
        PLAIN,
        HEX,
        BASE64
    }

    /**
     * One mark found.
     *
     * @param mark the planted mark, or what was left of it when the text was cut inside it
     */
    record Hit(String mark, boolean name, Encoding encoding) {}

    private record Pattern(String text, boolean name, Encoding encoding, int skip, int dropped) {}

    private static final List<Pattern> PATTERNS = patterns();

    private LeakSearch() {}

    /** A new mark for a hidden file's text. */
    static String newText() {
        return TEXT + unique();
    }

    /** A new mark for a hidden file's name. */
    static String newName() {
        return NAME + unique();
    }

    static String unique() {
        return UUID.randomUUID().toString().replace("-", "").substring(0, UNIQUE);
    }

    private static List<Pattern> patterns() {
        List<Pattern> out = new ArrayList<>();
        for (String word : List.of(TEXT, NAME)) {
            boolean name = word.equals(NAME);
            byte[] b = word.getBytes(StandardCharsets.US_ASCII);
            out.add(new Pattern(word, name, Encoding.PLAIN, 0, 0));
            out.add(new Pattern(HexFormat.of().formatHex(b), name, Encoding.HEX, 0, 0));
            for (int k = 0; k < 3; k++) {
                // The bytes before the word decide the first characters, those after it the last: only the ones between
                // are always the same.
                byte[] shifted = new byte[k + b.length];
                System.arraycopy(b, 0, shifted, k, b.length);
                String s = Base64.getEncoder().withoutPadding().encodeToString(shifted);
                int drop = (k * 8 + 5) / 6;
                out.add(new Pattern(
                        s.substring(drop, shifted.length * 8 / 6), name, Encoding.BASE64, k + b.length, drop));
            }
        }
        return List.copyOf(out);
    }

    /** Every mark in the text, each encoding once. */
    static List<Hit> find(String text) {
        Map<Hit, Boolean> out = new java.util.LinkedHashMap<>();
        String lower = text.toLowerCase(Locale.ROOT);
        for (Pattern p : PATTERNS) {
            String in = p.encoding() == Encoding.BASE64 ? text : lower;
            for (int i = in.indexOf(p.text()); i >= 0; i = in.indexOf(p.text(), i + 1)) {
                out.put(new Hit(mark(in, i, p), p.name(), p.encoding()), true);
            }
        }
        return List.copyOf(out.keySet());
    }

    private static String mark(String in, int at, Pattern p) {
        String word = p.name() ? NAME : TEXT;
        return switch (p.encoding()) {
            case PLAIN -> word + unique(in.substring(at + word.length(), end(in, at + word.length() + UNIQUE)));
            case HEX -> {
                int from = at + p.text().length();
                String rest = in.substring(from, end(in, from + 2 * UNIQUE));
                StringBuilder b = new StringBuilder();
                for (int i = 0; i + 1 < rest.length(); i += 2) {
                    int hi = Character.digit(rest.charAt(i), 16);
                    int lo = Character.digit(rest.charAt(i + 1), 16);
                    if (hi < 0 || lo < 0) {
                        break;
                    }
                    b.append((char) (hi * 16 + lo));
                }
                yield word + unique(b.toString());
            }
            case BASE64 -> {
                String rest = in.substring(at, end(in, at + 4 * (p.skip() + UNIQUE) / 3 + 4));
                int n = 0;
                while (n < rest.length() && "+/".indexOf(rest.charAt(n)) < 0 && isBase64(rest.charAt(n))) {
                    n++;
                }
                String all = "A".repeat(p.dropped()) + rest.substring(0, n);
                if (all.length() % 4 == 1) {
                    all = all.substring(0, all.length() - 1);
                }
                String s = new String(Base64.getDecoder().decode(all), StandardCharsets.ISO_8859_1);
                yield word + unique(s.length() > p.skip() ? s.substring(p.skip()) : "");
            }
        };
    }

    private static boolean isBase64(char c) {
        return c < 128 && Character.isLetterOrDigit(c);
    }

    private static int end(String s, int to) {
        return Math.min(s.length(), to);
    }

    /** The part of {@code s} that can belong to a mark. */
    private static String unique(String s) {
        int n = 0;
        while (n < s.length() && n < UNIQUE && Character.digit(s.charAt(n), 16) >= 0) {
            n++;
        }
        return s.substring(0, n);
    }

    /** Names a found mark's file; a mark cut short is every file's whose mark starts so. */
    static final class Index {
        private final Map<String, LeakPlants.Secret> byMark = new HashMap<>();

        void add(LeakPlants.Secret s) {
            s.marks().forEach(m -> byMark.put(m, s));
            if (s.name() != null) {
                byMark.put(s.name(), s);
            }
        }

        /** Whether this is one of the marks, whole. */
        boolean has(String mark) {
            return byMark.containsKey(mark);
        }

        List<LeakPlants.Secret> of(String mark) {
            LeakPlants.Secret s = byMark.get(mark);
            if (s != null) {
                return List.of(s);
            }
            return byMark.entrySet().stream()
                    .filter(e -> e.getKey().startsWith(mark))
                    .map(Map.Entry::getValue)
                    .distinct()
                    .toList();
        }
    }
}
