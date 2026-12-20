package dev.jharness.web;

import java.nio.charset.StandardCharsets;

/**
 * A QR code for a short text, such as a pairing address (spec 100): byte mode, error correction level M, versions 1 to 10
 * (up to 213 bytes), with the mask of lowest penalty, as ISO/IEC 18004 describes. Pure Java, so it builds under Native
 * Image with no dependency.
 */
public final class QrCode {

    /** Per version 1..10 at level M: error correction codewords per block, then blocks and data codewords of each group. */
    private static final int[][] BLOCKS = {
        {10, 1, 16, 0, 0}, {16, 1, 28, 0, 0}, {26, 1, 44, 0, 0}, {18, 2, 32, 0, 0}, {24, 2, 43, 0, 0},
        {16, 4, 27, 0, 0}, {18, 4, 31, 0, 0}, {22, 2, 38, 2, 39}, {22, 3, 36, 2, 37}, {26, 4, 43, 1, 44}
    };
    /** Alignment pattern centres per version 1..10. */
    private static final int[][] ALIGN = {
        {}, {6, 18}, {6, 22}, {6, 26}, {6, 30}, {6, 34}, {6, 22, 38}, {6, 24, 42}, {6, 26, 46}, {6, 28, 50}
    };

    private final int version;
    private final int size;
    private final boolean[][] dark;
    private final boolean[][] fixed;

    private QrCode(int version) {
        this.version = version;
        this.size = 17 + 4 * version;
        this.dark = new boolean[size][size];
        this.fixed = new boolean[size][size];
    }

    /**
     * @throws IllegalArgumentException for text longer than a version 10 code holds
     */
    public static QrCode of(String text) {
        byte[] data = text.getBytes(StandardCharsets.UTF_8);
        for (int v = 1; v <= 10; v++) {
            int[] b = BLOCKS[v - 1];
            int capacity = b[1] * b[2] + b[3] * b[4];
            int countBits = v < 10 ? 8 : 16;
            if (4 + countBits + 8 * data.length <= 8 * capacity) {
                QrCode q = new QrCode(v);
                q.draw(q.codewords(data, capacity, countBits));
                return q;
            }
        }
        throw new IllegalArgumentException("too long for a QR code here: " + data.length + " bytes");
    }

    public int version() {
        return version;
    }

    /** Modules per side, without the quiet zone. */
    public int size() {
        return size;
    }

    public boolean dark(int x, int y) {
        return x >= 0 && y >= 0 && x < size && y < size && dark[y][x];
    }

    // --- Data --------------------------------------------------------------------------------

    private byte[] codewords(byte[] data, int capacity, int countBits) {
        Bits bits = new Bits(capacity * 8);
        bits.add(0b0100, 4);
        bits.add(data.length, countBits);
        for (byte d : data) {
            bits.add(d & 0xFF, 8);
        }
        bits.add(0, Math.min(4, capacity * 8 - bits.length));
        bits.add(0, (8 - bits.length % 8) % 8);
        for (int pad = 0xEC; bits.length < capacity * 8; pad ^= 0xEC ^ 0x11) {
            bits.add(pad, 8);
        }
        byte[] all = bits.bytes();
        int[] b = BLOCKS[version - 1];
        int ec = b[0];
        int blocks = b[1] + b[3];
        byte[][] dataBlocks = new byte[blocks][];
        byte[][] ecBlocks = new byte[blocks][];
        int at = 0;
        for (int i = 0; i < blocks; i++) {
            int len = i < b[1] ? b[2] : b[4];
            dataBlocks[i] = java.util.Arrays.copyOfRange(all, at, at + len);
            at += len;
            ecBlocks[i] = ReedSolomon.remainder(dataBlocks[i], ec);
        }
        byte[] out = new byte[capacity + ec * blocks];
        int o = 0;
        int longest = Math.max(b[2], b[4]);
        for (int i = 0; i < longest; i++) {
            for (byte[] d : dataBlocks) {
                if (i < d.length) {
                    out[o++] = d[i];
                }
            }
        }
        for (int i = 0; i < ec; i++) {
            for (byte[] e : ecBlocks) {
                out[o++] = e[i];
            }
        }
        return out;
    }

    // --- Drawing -----------------------------------------------------------------------------

    private void draw(byte[] codewords) {
        finder(3, 3);
        finder(size - 4, 3);
        finder(3, size - 4);
        for (int i = 8; i < size - 8; i++) {
            set(6, i, i % 2 == 0);
            set(i, 6, i % 2 == 0);
        }
        int[] a = ALIGN[version - 1];
        for (int i = 0; i < a.length; i++) {
            for (int j = 0; j < a.length; j++) {
                boolean nearFinder = i == 0 && j == 0 || i == 0 && j == a.length - 1 || i == a.length - 1 && j == 0;
                if (!nearFinder) {
                    alignment(a[i], a[j]);
                }
            }
        }
        format(0);
        versionInfo();
        place(codewords);
        int best = 0;
        long lowest = Long.MAX_VALUE;
        for (int m = 0; m < 8; m++) {
            mask(m);
            format(m);
            long p = penalty();
            if (p < lowest) {
                lowest = p;
                best = m;
            }
            mask(m);
        }
        mask(best);
        format(best);
    }

    private void set(int x, int y, boolean d) {
        dark[y][x] = d;
        fixed[y][x] = true;
    }

    private void finder(int cx, int cy) {
        for (int dy = -4; dy <= 4; dy++) {
            for (int dx = -4; dx <= 4; dx++) {
                int x = cx + dx;
                int y = cy + dy;
                if (x >= 0 && y >= 0 && x < size && y < size) {
                    int d = Math.max(Math.abs(dx), Math.abs(dy));
                    set(x, y, d != 2 && d != 4);
                }
            }
        }
    }

    private void alignment(int cx, int cy) {
        for (int dy = -2; dy <= 2; dy++) {
            for (int dx = -2; dx <= 2; dx++) {
                set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) != 1);
            }
        }
    }

    /** Level M is 00; the 15 bits are BCH(15,5) with generator 0x537, masked with 0x5412. */
    private void format(int mask) {
        int data = mask;
        int rem = data;
        for (int i = 0; i < 10; i++) {
            rem = rem << 1 ^ (rem >>> 9) * 0x537;
        }
        int bits = (data << 10 | rem) ^ 0x5412;
        for (int i = 0; i <= 5; i++) {
            set(8, i, bit(bits, i));
        }
        set(8, 7, bit(bits, 6));
        set(8, 8, bit(bits, 7));
        set(7, 8, bit(bits, 8));
        for (int i = 9; i < 15; i++) {
            set(14 - i, 8, bit(bits, i));
        }
        for (int i = 0; i < 8; i++) {
            set(size - 1 - i, 8, bit(bits, i));
        }
        for (int i = 8; i < 15; i++) {
            set(8, size - 15 + i, bit(bits, i));
        }
        set(8, size - 8, true);
    }

    /** Versions 7 and up: 18 bits, BCH(18,6) with generator 0x1F25, in two 6x3 blocks. */
    private void versionInfo() {
        if (version < 7) {
            return;
        }
        int rem = version;
        for (int i = 0; i < 12; i++) {
            rem = rem << 1 ^ (rem >>> 11) * 0x1F25;
        }
        int bits = version << 12 | rem;
        for (int i = 0; i < 18; i++) {
            boolean d = bit(bits, i);
            int a = size - 11 + i % 3;
            int b = i / 3;
            set(a, b, d);
            set(b, a, d);
        }
    }

    private static boolean bit(int x, int i) {
        return (x >>> i & 1) != 0;
    }

    /** The codewords' bits in the zigzag order, from the bottom right, two columns at a time, skipping the timing column. */
    private void place(byte[] codewords) {
        int i = 0;
        int total = codewords.length * 8;
        for (int right = size - 1; right >= 1; right -= 2) {
            if (right == 6) {
                right = 5;
            }
            for (int vert = 0; vert < size; vert++) {
                for (int j = 0; j < 2; j++) {
                    int x = right - j;
                    boolean upward = (right + 1 & 2) == 0;
                    int y = upward ? size - 1 - vert : vert;
                    if (!fixed[y][x] && i < total) {
                        dark[y][x] = bit(codewords[i >>> 3], 7 - (i & 7));
                        i++;
                    }
                }
            }
        }
    }

    private void mask(int m) {
        for (int y = 0; y < size; y++) {
            for (int x = 0; x < size; x++) {
                boolean flip = switch (m) {
                    case 0 -> (x + y) % 2 == 0;
                    case 1 -> y % 2 == 0;
                    case 2 -> x % 3 == 0;
                    case 3 -> (x + y) % 3 == 0;
                    case 4 -> (x / 3 + y / 2) % 2 == 0;
                    case 5 -> x * y % 2 + x * y % 3 == 0;
                    case 6 -> (x * y % 2 + x * y % 3) % 2 == 0;
                    default -> ((x + y) % 2 + x * y % 3) % 2 == 0;
                };
                if (flip && !fixed[y][x]) {
                    dark[y][x] = !dark[y][x];
                }
            }
        }
    }

    /** The four penalty rules of ISO/IEC 18004 section 7.8.3. */
    long penalty() {
        long p = 0;
        for (int pass = 0; pass < 2; pass++) {
            for (int a = 0; a < size; a++) {
                int run = 1;
                for (int b = 1; b <= size; b++) {
                    boolean same = b < size && cell(pass, a, b) == cell(pass, a, b - 1);
                    if (same) {
                        run++;
                    } else {
                        if (run >= 5) {
                            p += run - 2;
                        }
                        run = 1;
                    }
                }
                for (int b = 0; b + 7 <= size; b++) {
                    if (cell(pass, a, b)
                            && !cell(pass, a, b + 1)
                            && cell(pass, a, b + 2)
                            && cell(pass, a, b + 3)
                            && cell(pass, a, b + 4)
                            && !cell(pass, a, b + 5)
                            && cell(pass, a, b + 6)
                            && (light(pass, a, b - 4, b - 1) || light(pass, a, b + 7, b + 10))) {
                        p += 40;
                    }
                }
            }
        }
        int darkCount = 0;
        for (int y = 0; y < size; y++) {
            for (int x = 0; x < size; x++) {
                if (dark[y][x]) {
                    darkCount++;
                }
                if (x + 1 < size
                        && y + 1 < size
                        && dark[y][x] == dark[y][x + 1]
                        && dark[y][x] == dark[y + 1][x]
                        && dark[y][x] == dark[y + 1][x + 1]) {
                    p += 3;
                }
            }
        }
        int total = size * size;
        int k = (Math.abs(darkCount * 20 - total * 10) + total - 1) / total - 1;
        return p + Math.max(0, k) * 10L;
    }

    private boolean cell(int pass, int a, int b) {
        return pass == 0 ? dark[a][b] : dark[b][a];
    }

    /** Whether modules from..to of line {@code a} are light; outside the code counts as light. */
    private boolean light(int pass, int a, int from, int to) {
        for (int b = from; b <= to; b++) {
            if (b >= 0 && b < size && cell(pass, a, b)) {
                return false;
            }
        }
        return true;
    }

    // --- Text rendering ----------------------------------------------------------------------

    /**
     * The code for a terminal, two rows per line with half blocks and a quiet zone of {@code quiet} modules. With
     * {@code ansi}, each cell sets black on white itself, so it scans on a dark theme too; without it, it relies on a
     * light-on-dark terminal and draws the light modules.
     */
    public String terminal(int quiet, boolean ansi) {
        StringBuilder b = new StringBuilder();
        int from = -quiet;
        int to = size + quiet;
        for (int y = from; y < to; y += 2) {
            if (ansi) {
                b.append("\u001b[30;47m");
            }
            for (int x = from; x < to; x++) {
                boolean top = dark(x, y);
                boolean bottom = y + 1 < to && dark(x, y + 1);
                if (ansi) {
                    b.append(top ? bottom ? '█' : '▀' : bottom ? '▄' : ' ');
                } else {
                    // Light modules are drawn, so on a dark background the dark modules are the gaps.
                    b.append(!top ? !bottom ? '█' : '▀' : !bottom ? '▄' : ' ');
                }
            }
            if (ansi) {
                b.append("\u001b[0m");
            }
            b.append('\n');
        }
        return b.toString();
    }

    /** Bits written most significant first. */
    private static final class Bits {
        private final byte[] buf;
        int length;

        Bits(int max) {
            buf = new byte[(max + 7) / 8];
        }

        void add(int value, int n) {
            for (int i = n - 1; i >= 0; i--) {
                if ((value >>> i & 1) != 0) {
                    buf[length >>> 3] |= (byte) (0x80 >>> (length & 7));
                }
                length++;
            }
        }

        byte[] bytes() {
            return java.util.Arrays.copyOf(buf, length / 8);
        }
    }

    /** Reed-Solomon over GF(256) with the polynomial 0x11D, as QR codes use. */
    static final class ReedSolomon {
        private ReedSolomon() {}

        static byte[] remainder(byte[] data, int degree) {
            int[] gen = generator(degree);
            int[] rem = new int[degree];
            for (byte d : data) {
                int factor = (d & 0xFF) ^ rem[0];
                System.arraycopy(rem, 1, rem, 0, degree - 1);
                rem[degree - 1] = 0;
                for (int i = 0; i < degree; i++) {
                    rem[i] ^= multiply(gen[i], factor);
                }
            }
            byte[] out = new byte[degree];
            for (int i = 0; i < degree; i++) {
                out[i] = (byte) rem[i];
            }
            return out;
        }

        /** The generator's coefficients, highest power first, without the leading 1. */
        private static int[] generator(int degree) {
            int[] g = new int[degree];
            g[degree - 1] = 1;
            int root = 1;
            for (int i = 0; i < degree; i++) {
                for (int j = 0; j < degree; j++) {
                    g[j] = multiply(g[j], root);
                    if (j + 1 < degree) {
                        g[j] ^= g[j + 1];
                    }
                }
                root = multiply(root, 2);
            }
            return g;
        }

        static int multiply(int x, int y) {
            int z = 0;
            for (int i = 7; i >= 0; i--) {
                z = z << 1 ^ (z >>> 7) * 0x11D;
                z ^= (y >>> i & 1) * x;
            }
            return z;
        }
    }
}
