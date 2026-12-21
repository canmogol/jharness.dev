package dev.jharness.testing;

import java.util.ArrayList;
import java.util.List;
import java.util.SplittableRandom;
import java.util.function.Function;
import java.util.function.Supplier;

/**
 * Spec 157, AC-01: property tests as plain JUnit tests. A property runs on its edge cases first, then on {@code tries}
 * generated values from a fixed seed, so every run checks the same inputs and a failure names the try, the seed and the
 * input. {@code -Djharness.seed=N} runs the same properties from another seed. Shared from {@code jharness-events}' test
 * jar, below every module that needs it.
 */
public final class Tries {

    /** The seed every property starts from unless {@code jharness.seed} is set. */
    public static final long DEFAULT_SEED = 1_572_026_1212L;

    /** A check of one value; it fails by throwing. */
    @FunctionalInterface
    public interface Check<T> {
        void accept(T value) throws Exception;
    }

    private Tries() {}

    /** The base seed of this run: {@code jharness.seed} when set, else {@link #DEFAULT_SEED}. */
    public static long seed() {
        return Long.getLong("jharness.seed", DEFAULT_SEED);
    }

    /** {@link #forAll(String, int, List, Function, Function, Check)} showing values with {@link #show}. */
    public static <T> void forAll(
            String property, int tries, List<T> edges, Function<Gen, T> generate, Check<T> check) {
        forAll(property, tries, edges, generate, Tries::show, check);
    }

    /**
     * Checks {@code property} on every edge case and then on {@code tries} values made by {@code generate}. The first
     * failure (an assertion or any exception from {@code check}) fails the test with the try, the seed and the input.
     */
    public static <T> void forAll(
            String property,
            int tries,
            List<T> edges,
            Function<Gen, T> generate,
            Function<T, String> show,
            Check<T> check) {
        long base = seed();
        Gen gen = new Gen(new SplittableRandom(base ^ property.hashCode()));
        int total = edges.size() + tries;
        for (int i = 0; i < total; i++) {
            boolean edge = i < edges.size();
            T value = edge ? edges.get(i) : generate.apply(gen);
            try {
                check.accept(value);
            } catch (Exception | AssertionError e) {
                throw new AssertionError(
                        property + " failed on try " + (i + 1) + " of " + total + (edge ? " (an edge case)" : "")
                                + ", seed " + base + " (rerun with -Djharness.seed=" + base + "), input "
                                + show.apply(value) + ": " + e,
                        e);
            }
        }
    }

    /**
     * A string of the given UTF-16 code units. Tests write bidi and other invisible characters this way: as literals
     * they would hide code in an editor (Error Prone's {@code UnicodeDirectionalityCharacters}).
     */
    public static String chars(int... codeUnits) {
        StringBuilder b = new StringBuilder(codeUnits.length);
        for (int c : codeUnits) {
            b.append((char) c);
        }
        return b.toString();
    }

    /** A value for a failure message: strings quoted, with every character outside printable ASCII as {@code \}{@code uXXXX}. */
    public static String show(Object value) {
        if (value instanceof String s) {
            StringBuilder b = new StringBuilder("\"");
            for (int i = 0; i < s.length(); i++) {
                char c = s.charAt(i);
                if (c >= 0x20 && c < 0x7f && c != '\\' && c != '"') {
                    b.append(c);
                } else {
                    b.append(String.format("\\u%04x", (int) c));
                }
            }
            return b.append('"').toString();
        }
        return String.valueOf(value);
    }

    /** Seeded generators. */
    public static final class Gen {

        /** Characters that often break text handling: controls, bidi marks, lone and paired surrogates, the ends of the range. */
        private static final String SPECIAL = chars(
                0x0000, 0x0007, 0x0008, 0x0009, 0x000a, 0x000b, 0x000c, 0x000d, 0x001b, 0x001f, 0x007f, 0x0080, 0x0085,
                0x009b, 0x009f, 0x00a0, 0x00e9, 0x061c, 0x200b, 0x200e, 0x200f, 0x202a, 0x202e, 0x2066, 0x2069, 0x2028,
                0x2029, 0xd800, 0xdbff, 0xdc00, 0xdfff, 0xd83d, 0xde00, 0xfeff, 0xfffd, 0xfffe, 0xffff);

        private final SplittableRandom random;

        Gen(SplittableRandom random) {
            this.random = random;
        }

        /** An int from {@code min} to {@code max}, both included. */
        public int between(int min, int max) {
            return random.nextInt(min, max + 1);
        }

        /** A long from {@code min} to {@code max}, both included. */
        public long between(long min, long max) {
            return random.nextLong(min, max + 1);
        }

        /**
         * A long from {@code min} to {@code max} with a uniformly chosen bit length, so small values come up as often as
         * large ones (a uniform pick from a wide range is almost always near its top).
         */
        public long spread(long min, long max) {
            int bits = between(0, 64 - Long.numberOfLeadingZeros(max));
            long top = bits == 0 ? 0 : Math.min(max, bits == 64 ? Long.MAX_VALUE : (1L << bits) - 1);
            long bottom = bits <= 1 ? 0 : 1L << (bits - 1);
            return between(Math.max(min, Math.min(bottom, max)), Math.max(min, top));
        }

        /** One of {@code values}. */
        public <T> T of(List<T> values) {
            return values.get(random.nextInt(values.size()));
        }

        /** One of {@code values}. */
        @SafeVarargs
        public final <T> T of(T... values) {
            return values[random.nextInt(values.length)];
        }

        /** True about {@code percent} times in a hundred. */
        public boolean chance(int percent) {
            return random.nextInt(100) < percent;
        }

        /** {@code min} to {@code max} values from {@code next}. */
        public <T> List<T> list(int min, int max, Supplier<T> next) {
            int n = between(min, max);
            List<T> out = new ArrayList<>(n);
            for (int i = 0; i < n; i++) {
                out.add(next.get());
            }
            return out;
        }

        /** {@code n} random bytes. */
        public byte[] bytes(int n) {
            byte[] out = new byte[n];
            for (int i = 0; i < n; i++) {
                out[i] = (byte) random.nextInt(256);
            }
            return out;
        }

        /**
         * Any {@code char} from U+0000 to U+FFFF, lone surrogates included: a quarter printable ASCII, a quarter C0 and C1
         * controls, a quarter from {@link #SPECIAL}, a quarter from the whole range.
         */
        public char anyChar() {
            return switch (random.nextInt(4)) {
                case 0 -> (char) between(0x20, 0x7e);
                case 1 -> {
                    int c = between(0, 0x20 + 0x21 - 1);
                    yield (char) (c < 0x20 ? c : 0x7f + c - 0x20);
                }
                case 2 -> SPECIAL.charAt(random.nextInt(SPECIAL.length()));
                default -> (char) random.nextInt(0x10000);
            };
        }

        /** A string of up to {@code maxLength} {@link #anyChar}s; empty about one time in twenty. */
        public String string(int maxLength) {
            int n = chance(5) ? 0 : between(0, maxLength);
            StringBuilder b = new StringBuilder(n);
            for (int i = 0; i < n; i++) {
                b.append(anyChar());
            }
            return b.toString();
        }

        /** A string of up to {@code maxLength} characters, each one of {@code alphabet}'s. */
        public String stringOf(String alphabet, int maxLength) {
            int n = between(0, maxLength);
            StringBuilder b = new StringBuilder(n);
            for (int i = 0; i < n; i++) {
                b.append(alphabet.charAt(random.nextInt(alphabet.length())));
            }
            return b.toString();
        }
    }
}
