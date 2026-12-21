package dev.jharness.cli;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Spec 127 (D-162): a small syntax highlighter for code blocks: JavaScript and TypeScript, Java, Python, shell, JSON and
 * diffs. It finds five kinds of token (keyword, string, number, comment, function) and, for diffs, added, removed and hunk
 * lines. The browser view's {@code highlight.js} is the same scanner written in JavaScript; both pass the test vectors in
 * {@code highlight-vectors.json}.
 *
 * <p>It is a hand-written scanner, no regular expressions: each line is read once, and a function name's look-ahead past
 * spaces reads them at most twice, so the time is linear in the text. A line is scanned with the state the previous line
 * left (inside a block comment, a template literal, a text block or a shell string), so the TUI can color a reply as it
 * streams, line by line, and get what the whole text would. Only the first {@link #MAX_CHARS} characters of a block are
 * highlighted: a line that ends past them, and every line after it, stays plain.
 */
final class Highlighter {

    /** Characters of one block that are highlighted; the rest shows plain. */
    static final int MAX_CHARS = 20_000;

    /** A token: {@code [start, end)} in the text, and its kind. */
    record Token(int start, int end, String type) {}

    static final String KEYWORD = "keyword";
    static final String STRING = "string";
    static final String NUMBER = "number";
    static final String COMMENT = "comment";
    static final String FUNCTION = "function";
    static final String ADDED = "added";
    static final String REMOVED = "removed";
    static final String HUNK = "hunk";

    /** Where a line starts: outside any multi-line token, or inside one. */
    static final int NORMAL = 0;

    private static final int BLOCK_COMMENT = 1;
    private static final int TEMPLATE = 2;
    private static final int TRIPLE_DOUBLE = 3;
    private static final int TRIPLE_SINGLE = 4;
    private static final int SHELL_SINGLE = 5;
    private static final int SHELL_DOUBLE = 6;

    /** Each language and the fence labels that name it, space-separated (no shell name as a string of its own, as ArchitectureTest asks: spec 102). */
    private static final Map<String, String> LANGS = labels(
            "js",
            "js javascript mjs cjs jsx ts typescript tsx",
            "java",
            "java",
            "python",
            "python py",
            "shell",
            "sh bash shell zsh",
            "json",
            "json",
            "diff",
            "diff patch");

    private static Map<String, String> labels(String... pairs) {
        Map<String, String> m = new java.util.HashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            for (String label : pairs[i + 1].split(" ")) {
                m.put(label, pairs[i]);
            }
        }
        return Map.copyOf(m);
    }

    private static final Map<String, Set<String>> KEYWORDS = Map.of(
            "js",
                    Set.of(
                            "abstract",
                            "as",
                            "async",
                            "await",
                            "break",
                            "case",
                            "catch",
                            "class",
                            "const",
                            "continue",
                            "debugger",
                            "declare",
                            "default",
                            "delete",
                            "do",
                            "else",
                            "enum",
                            "export",
                            "extends",
                            "false",
                            "finally",
                            "for",
                            "from",
                            "function",
                            "if",
                            "implements",
                            "import",
                            "in",
                            "instanceof",
                            "interface",
                            "keyof",
                            "let",
                            "namespace",
                            "new",
                            "null",
                            "of",
                            "private",
                            "protected",
                            "public",
                            "readonly",
                            "return",
                            "static",
                            "super",
                            "switch",
                            "this",
                            "throw",
                            "true",
                            "try",
                            "type",
                            "typeof",
                            "undefined",
                            "var",
                            "void",
                            "while",
                            "with",
                            "yield"),
            "java",
                    Set.of(
                            "abstract",
                            "assert",
                            "boolean",
                            "break",
                            "byte",
                            "case",
                            "catch",
                            "char",
                            "class",
                            "continue",
                            "default",
                            "do",
                            "double",
                            "else",
                            "enum",
                            "extends",
                            "false",
                            "final",
                            "finally",
                            "float",
                            "for",
                            "if",
                            "implements",
                            "import",
                            "instanceof",
                            "int",
                            "interface",
                            "long",
                            "native",
                            "new",
                            "null",
                            "package",
                            "permits",
                            "private",
                            "protected",
                            "public",
                            "record",
                            "return",
                            "sealed",
                            "short",
                            "static",
                            "super",
                            "switch",
                            "synchronized",
                            "this",
                            "throw",
                            "throws",
                            "transient",
                            "true",
                            "try",
                            "var",
                            "void",
                            "volatile",
                            "while",
                            "yield"),
            "python",
                    Set.of(
                            "False",
                            "None",
                            "True",
                            "and",
                            "as",
                            "assert",
                            "async",
                            "await",
                            "break",
                            "case",
                            "class",
                            "continue",
                            "def",
                            "del",
                            "elif",
                            "else",
                            "except",
                            "finally",
                            "for",
                            "from",
                            "global",
                            "if",
                            "import",
                            "in",
                            "is",
                            "lambda",
                            "match",
                            "nonlocal",
                            "not",
                            "or",
                            "pass",
                            "raise",
                            "return",
                            "try",
                            "while",
                            "with",
                            "yield"),
            "shell",
                    Set.of(
                            "break",
                            "case",
                            "continue",
                            "declare",
                            "do",
                            "done",
                            "elif",
                            "else",
                            "esac",
                            "exit",
                            "export",
                            "fi",
                            "for",
                            "function",
                            "if",
                            "in",
                            "local",
                            "readonly",
                            "return",
                            "select",
                            "shift",
                            "then",
                            "until",
                            "unset",
                            "while"),
            "json", Set.of("false", "null", "true"));

    private Highlighter() {}

    /** The language a fence's label names ({@code js}, {@code java}, {@code python}, {@code shell}, {@code json}, {@code diff}), or null. */
    static String lang(String label) {
        return label == null ? null : LANGS.get(label.toLowerCase(Locale.ROOT));
    }

    /** The tokens of {@code text} in the language {@code label} names; none for another language. */
    static List<Token> tokens(String text, String label) {
        String lang = lang(label);
        List<Token> out = new ArrayList<>();
        if (lang == null) {
            return out;
        }
        int mode = NORMAL;
        int at = 0;
        while (at <= text.length()) {
            int nl = text.indexOf('\n', at);
            int end = nl < 0 ? text.length() : nl;
            if (end > MAX_CHARS) {
                break;
            }
            mode = line(text.substring(at, end), lang, mode, at, out);
            if (nl < 0) {
                break;
            }
            at = nl + 1;
        }
        return out;
    }

    /**
     * Scans one line (without its newline) of the language {@link #lang} gave, starting in {@code mode}; adds its tokens,
     * moved by {@code offset}, to {@code out} and returns the mode the next line starts in.
     */
    static int line(String s, String lang, int mode, int offset, List<Token> out) {
        int n = s.length();
        if (lang.equals("diff")) {
            if (n > 0 && !s.startsWith("+++") && !s.startsWith("---")) {
                String t = s.charAt(0) == '+' ? ADDED : s.charAt(0) == '-' ? REMOVED : s.startsWith("@@") ? HUNK : null;
                if (t != null) {
                    out.add(new Token(offset, offset + n, t));
                }
            }
            return NORMAL;
        }
        boolean dollar = lang.equals("js") || lang.equals("java");
        Set<String> keywords = KEYWORDS.get(lang);
        int i = 0;
        if (mode != NORMAL) {
            int end = switch (mode) {
                case BLOCK_COMMENT -> closeComment(s, 0);
                case TEMPLATE -> closeQuote(s, 0, '`');
                case TRIPLE_DOUBLE -> closeTriple(s, 0, '"');
                case TRIPLE_SINGLE -> closeTriple(s, 0, '\'');
                case SHELL_SINGLE -> closeShellSingle(s, 0);
                default -> closeQuote(s, 0, '"');
            };
            String type = mode == BLOCK_COMMENT ? COMMENT : STRING;
            if (end < 0) {
                add(out, offset, 0, n, type);
                return mode;
            }
            add(out, offset, 0, end, type);
            i = end;
            mode = NORMAL;
        }
        while (i < n) {
            char c = s.charAt(i);
            boolean cLike = lang.equals("js") || lang.equals("java");
            if (cLike && c == '/' && i + 1 < n && s.charAt(i + 1) == '/'
                    || (lang.equals("python") && c == '#')
                    || (lang.equals("shell") && c == '#' && (i == 0 || " \t;|&(".indexOf(s.charAt(i - 1)) >= 0))) {
                add(out, offset, i, n, COMMENT);
                return NORMAL;
            }
            if (cLike && c == '/' && i + 1 < n && s.charAt(i + 1) == '*') {
                int end = closeComment(s, i + 2);
                if (end < 0) {
                    add(out, offset, i, n, COMMENT);
                    return BLOCK_COMMENT;
                }
                add(out, offset, i, end, COMMENT);
                i = end;
                continue;
            }
            if (c == '"' || c == '\'' || c == '`') {
                int[] r = string(s, i, lang);
                if (r != null) {
                    add(out, offset, i, r[0], STRING);
                    if (r[1] != NORMAL) {
                        return r[1];
                    }
                    i = r[0];
                    continue;
                }
                i++;
                continue;
            }
            if (c >= '0' && c <= '9') {
                int j = i + 1;
                boolean hex = c == '0' && j < n && (s.charAt(j) == 'x' || s.charAt(j) == 'X');
                while (j < n) {
                    char d = s.charAt(j);
                    if (d >= '0' && d <= '9'
                            || d >= 'a' && d <= 'z'
                            || d >= 'A' && d <= 'Z'
                            || d == '_'
                            || d == '.'
                            || (d == '+' || d == '-') && !hex && (s.charAt(j - 1) == 'e' || s.charAt(j - 1) == 'E')) {
                        j++;
                    } else {
                        break;
                    }
                }
                add(out, offset, i, j, NUMBER);
                i = j;
                continue;
            }
            if (identStart(c, dollar)) {
                int j = i + 1;
                while (j < n && (identStart(s.charAt(j), dollar) || s.charAt(j) >= '0' && s.charAt(j) <= '9')) {
                    j++;
                }
                String word = s.substring(i, j);
                if (lang.equals("python") && j < n && (s.charAt(j) == '"' || s.charAt(j) == '\'') && prefix(word)) {
                    int[] r = string(s, j, lang);
                    add(out, offset, i, r[0], STRING);
                    if (r[1] != NORMAL) {
                        return r[1];
                    }
                    i = r[0];
                    continue;
                }
                if (keywords.contains(word)) {
                    add(out, offset, i, j, KEYWORD);
                } else if (!lang.equals("json")) {
                    int k = j;
                    while (k < n && (s.charAt(k) == ' ' || s.charAt(k) == '\t')) {
                        k++;
                    }
                    if (k < n && s.charAt(k) == '(') {
                        add(out, offset, i, j, FUNCTION);
                    }
                }
                i = j;
                continue;
            }
            i++;
        }
        return NORMAL;
    }

    /**
     * A string whose quote is at {@code q}: {@code [end, mode]}, the mode
     * {@link #NORMAL} when it closes on this line; null for a quote that starts no string in this language.
     */
    private static int[] string(String s, int q, String lang) {
        char c = s.charAt(q);
        int n = s.length();
        switch (lang) {
            case "js" -> {
                if (c == '`') {
                    int end = closeQuote(s, q + 1, '`');
                    return end < 0 ? new int[] {n, TEMPLATE} : new int[] {end, NORMAL};
                }
            }
            case "java" -> {
                if (c == '`') {
                    return null;
                }
                if (s.startsWith("\"\"\"", q)) {
                    int end = closeTriple(s, q + 3, '"');
                    return end < 0 ? new int[] {n, TRIPLE_DOUBLE} : new int[] {end, NORMAL};
                }
            }
            case "python" -> {
                if (c == '`') {
                    return null;
                }
                if (s.startsWith(c == '"' ? "\"\"\"" : "'''", q)) {
                    int end = closeTriple(s, q + 3, c);
                    return end < 0 ? new int[] {n, c == '"' ? TRIPLE_DOUBLE : TRIPLE_SINGLE} : new int[] {end, NORMAL};
                }
            }
            case "shell" -> {
                if (c == '`') {
                    return null;
                }
                int end = c == '\'' ? closeShellSingle(s, q + 1) : closeQuote(s, q + 1, '"');
                return end < 0 ? new int[] {n, c == '\'' ? SHELL_SINGLE : SHELL_DOUBLE} : new int[] {end, NORMAL};
            }
            default -> {
                if (c != '"') {
                    return null;
                }
            }
        }
        int end = closeQuote(s, q + 1, c);
        return new int[] {end < 0 ? n : end, NORMAL};
    }

    /** Python's string prefixes: up to two of r, b, f and u, either case. */
    private static boolean prefix(String w) {
        if (w.length() > 2) {
            return false;
        }
        for (int i = 0; i < w.length(); i++) {
            if ("rbfuRBFU".indexOf(w.charAt(i)) < 0) {
                return false;
            }
        }
        return true;
    }

    private static boolean identStart(char c, boolean dollar) {
        return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c == '_' || c >= 0x80 || dollar && c == '$';
    }

    /** The index after the {@code *}{@code /} that closes a comment, searching from {@code i}; -1 when this line has none. */
    private static int closeComment(String s, int i) {
        int j = s.indexOf("*/", i);
        return j < 0 ? -1 : j + 2;
    }

    /** The index after the {@code quote} that closes a string, a backslash escaping the next character; -1 when none. */
    private static int closeQuote(String s, int i, char quote) {
        int n = s.length();
        while (i < n) {
            char c = s.charAt(i);
            if (c == '\\') {
                i += 2;
            } else if (c == quote) {
                return i + 1;
            } else {
                i++;
            }
        }
        return -1;
    }

    /** The index after three {@code quote}s that close a text block or a triple-quoted string; -1 when none. */
    private static int closeTriple(String s, int i, char quote) {
        int n = s.length();
        while (i < n) {
            char c = s.charAt(i);
            if (c == '\\') {
                i += 2;
            } else if (c == quote && i + 2 < n && s.charAt(i + 1) == quote && s.charAt(i + 2) == quote) {
                return i + 3;
            } else {
                i++;
            }
        }
        return -1;
    }

    /** A shell single-quoted string has no escapes. */
    private static int closeShellSingle(String s, int i) {
        int j = s.indexOf('\'', i);
        return j < 0 ? -1 : j + 1;
    }

    private static void add(List<Token> out, int offset, int start, int end, String type) {
        if (end > start) {
            out.add(new Token(offset + start, offset + end, type));
        }
    }
}
