package dev.jharness.security;

import java.text.Normalizer;
import java.util.Locale;

/**
 * Spec 228: names compared as the file systems that ignore case compare them. APFS folds case fully ({@code ſ} is
 * {@code s}, {@code ß} is {@code ss}) and ignores normalization; HFS+ also ignores some invisible characters, and exFAT on
 * macOS ends a name at either of two of the private use area. Two names with one {@link #key} may be one file there, whether or not it exists yet, so a protected name is refused in every
 * spelling, and on every system: a repository made on one is checked out on another.
 */
public final class Spelling {

    private Spelling() {}

    /** The one form that every spelling of a name, or of a path's names, has. */
    public static String key(String name) {
        boolean ascii = true;
        for (int i = 0; i < name.length() && ascii; i++) {
            ascii = name.charAt(i) < 0x80;
        }
        if (ascii) {
            return name.toUpperCase(Locale.ROOT);
        }
        String s = Normalizer.normalize(withoutIgnored(name), Normalizer.Form.NFD);
        return Normalizer.normalize(fold(s), Normalizer.Form.NFC);
    }

    /** Case folded fully, one character to several where Unicode says so ({@code ß} and {@code ẞ} to {@code SS}). */
    static String fold(String s) {
        return s.toLowerCase(Locale.ROOT).toUpperCase(Locale.ROOT);
    }

    /**
     * {@code s} without the characters HFS+ ignores in a name (joiners, direction marks, the byte order mark), and
     * each name cut at the first of the two that end one on exFAT.
     */
    static String withoutIgnored(String s) {
        StringBuilder b = null;
        boolean cut = false;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            boolean ignored = c >= 0x200c && c <= 0x200f
                    || c >= 0x202a && c <= 0x202e
                    || c >= 0x206a && c <= 0x206f
                    || c == 0xfeff
                    || cut && c != '/'
                    || c == 0xf000
                    || c == 0xf02a;
            // exFAT on macOS ends the name at either of these two.
            cut = c != '/' && (cut || c == 0xf000 || c == 0xf02a);
            if (ignored && b == null) {
                b = new StringBuilder(s.substring(0, i));
            } else if (!ignored && b != null) {
                b.append(c);
            }
        }
        return b == null ? s : b.toString();
    }

    public static boolean same(String a, String b) {
        return key(a).equals(key(b));
    }

    /** Whether a '/'-separated workspace path is the project's {@code .jharness} folder or lies in it, in any spelling. */
    public static boolean inProjectFolder(String relative) {
        int slash = relative.indexOf('/');
        return same(slash < 0 ? relative : relative.substring(0, slash), ".jharness");
    }

    /**
     * Whether the path is or lies in a {@code .jharness} folder at any depth. A folder of the workspace may be a workspace of
     * its own, one the user trusts, so the agent changes none of them.
     */
    public static boolean inAnyProjectFolder(String relative) {
        for (String name : relative.split("/")) {
            if (same(name, ".jharness")) {
                return true;
            }
        }
        return false;
    }
}
