package dev.jharness.cli;

import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.jline.terminal.Terminal;

/**
 * Styles TUI output with ANSI colors (spec 009 AC-02): Markdown lines of a streamed reply, step
 * lines, errors and diffs. Every method escapes control characters in its input first (spec 022), so
 * its output can go to the terminal as is; with color off that is all it does.
 */
final class Styler {

    private static final String RESET = "\u001b[0m";
    private static final String BOLD = "\u001b[1m";
    private static final String DIM = "\u001b[2m";
    private static final String ITALIC = "\u001b[3m";
    private static final String RED = "\u001b[31m";
    private static final String GREEN = "\u001b[32m";
    private static final String YELLOW = "\u001b[33m";
    private static final String BLUE = "\u001b[34m";
    private static final String CYAN = "\u001b[36m";

    private static final Pattern FENCE = Pattern.compile("^[ \\t]{0,3}(`{3,}|~{3,}).*$");
    private static final Pattern HEADING = Pattern.compile("^#{1,6}[ \\t].*$");
    private static final Pattern BULLET = Pattern.compile("^([ \\t]*)([-*+]|\\d+[.)])([ \\t].*)$");
    private static final Pattern INLINE = Pattern.compile("`([^`]+)`|\\*\\*([^*]+)\\*\\*");

    private final boolean color;
    private String fence;
    /** Spec 113: whether replies hide their js blocks, the code the agent runs ({@code /events none}). */
    private volatile boolean hideRunCode;
    /** Spec 113: inside a hidden js block. */
    private boolean hiding;
    /** Spec 113: the last shown reply line was blank, so another blank one is dropped while code is hidden. */
    private boolean lastBlank;
    /** The labels of the blocks the agent runs, as {@code JsBlocks} reads them. */
    private static final java.util.Set<String> RUN_LANGS = java.util.Set.of("js", "javascript");

    /** A code block of a reply (spec 068): its number for the session, its language and its text as the model wrote it. */
    record Block(int number, String lang, String text) {
        int lines() {
            return text.isEmpty() ? 0 : (int) text.chars().filter(c -> c == '\n').count() + (text.endsWith("\n") ? 0 : 1);
        }
    }

    /** At most this many blocks, and this many characters in all, are kept for {@code /copy}; the oldest go first. */
    static final int KEPT_BLOCKS = 200;
    static final int KEPT_CHARS = 1_000_000;

    private final java.util.ArrayDeque<Block> kept = new java.util.ArrayDeque<>();
    private int keptChars;
    private int blocks;
    private String blockLang;
    private StringBuilder block;
    private java.util.function.IntSupplier width = () -> 80;
    /** Spec 072: false for text other than the session's own replies, whose blocks {@code /copy} doesn't number. */
    private boolean numbered = true;

    Styler(boolean color) {
        this.color = color;
    }

    /** Spec 072: code blocks without numbers, as {@code ── java ───}. */
    Styler unnumbered() {
        numbered = false;
        return this;
    }

    /** The terminal's width, for the lines that replace a code block's fences (spec 068). */
    void width(java.util.function.IntSupplier w) {
        width = w;
    }

    /** The kept code blocks, oldest first (spec 068). */
    synchronized List<Block> blocks() {
        return List.copyOf(kept);
    }

    /** Color unless {@code NO_COLOR} is set or the terminal is dumb. */
    static Styler forTerminal(Terminal terminal, Map<String, String> env) {
        String noColor = env.get("NO_COLOR");
        boolean dumb = terminal.getType() == null || terminal.getType().startsWith("dumb");
        return new Styler(!dumb && (noColor == null || noColor.isEmpty()));
    }

    boolean color() {
        return color;
    }

    /** Forgets an open code fence, at the start of each reply. */
    synchronized void reset() {
        fence = null;
        hiding = false;
        lastBlank = false;
        endBlock();
    }

    /** Spec 113: {@code /events none} hides the agent's js blocks in replies; other code blocks still show. */
    void hideRunCode(boolean on) {
        hideRunCode = on;
    }

    /**
     * One line of a streamed reply, styled as {@link #line(String)}, or null when it is hidden (spec 113): with
     * {@link #hideRunCode(boolean)} on, a {@code js} or {@code javascript} block's lines, fences included, and a blank line
     * that would follow another. A hidden block is still numbered and kept, so {@code /copy} takes it.
     */
    synchronized String replyLine(String raw) {
        boolean opening = fence == null && FENCE.matcher(TerminalSafe.text(raw)).matches();
        String shown = line(raw);
        if (opening && hideRunCode && RUN_LANGS.contains(blockLang.toLowerCase(java.util.Locale.ROOT))) {
            hiding = true;
        }
        if (hiding) {
            if (fence == null) {
                hiding = false;
            }
            return null;
        }
        boolean blank = raw.isBlank();
        if (hideRunCode && blank && lastBlank) {
            return null;
        }
        lastBlank = blank;
        return shown;
    }

    private synchronized void startBlock(String lang) {
        blocks++;
        blockLang = lang;
        block = new StringBuilder();
    }

    private synchronized void endBlock() {
        if (block == null) {
            return;
        }
        String text = block.toString();
        block = null;
        if (text.length() > KEPT_CHARS) {
            return;
        }
        kept.addLast(new Block(blocks, blockLang, text));
        keptChars += text.length();
        while (kept.size() > KEPT_BLOCKS || keptChars > KEPT_CHARS) {
            keptChars -= kept.removeFirst().text().length();
        }
    }

    /** The line that replaces an opening fence: {@code ── code 3 · java ───…}, one column short of the width. */
    private String openLine(int n, String lang) {
        String head = numbered ? "── code " + n + (lang.isEmpty() ? "" : " · " + lang) + " " : "── " + (lang.isEmpty() ? "" : lang + " ");
        return head + "─".repeat(Math.max(3, width.getAsInt() - 1 - head.length()));
    }

    /** One line of Markdown, without its newline. */
    String line(String line) {
        String original = line;
        line = TerminalSafe.text(line);
        // Spec 068: code blocks are numbered and kept, with or without color; only color replaces the fences.
        Matcher f = FENCE.matcher(line);
        if (fence == null && f.matches()) {
            fence = f.group(1);
            String lang = line.strip().substring(fence.length()).strip().split("\\s+", 2)[0];
            lang = lang.length() > 30 ? lang.substring(0, 30) : lang;
            startBlock(lang);
            return color ? DIM + openLine(blocks, lang) + RESET : line;
        }
        if (fence != null) {
            String t = line.strip();
            if (t.length() >= fence.length() && t.chars().allMatch(c -> c == fence.charAt(0))) {
                fence = null;
                endBlock();
                return color ? DIM + "─".repeat(Math.max(3, width.getAsInt() - 1)) + RESET : line;
            }
            synchronized (this) {
                if (block != null) {
                    block.append(original).append('\n');
                }
            }
            return color ? YELLOW + line + RESET : line;
        }
        if (!color) {
            return line;
        }
        if (HEADING.matcher(line).matches()) {
            return BOLD + BLUE + line + RESET;
        }
        Matcher b = BULLET.matcher(line);
        if (b.matches()) {
            return b.group(1) + CYAN + b.group(2) + RESET + inline(b.group(3));
        }
        return inline(line);
    }

    private String inline(String text) {
        Matcher m = INLINE.matcher(text);
        StringBuilder sb = new StringBuilder();
        int at = 0;
        while (m.find()) {
            sb.append(text, at, m.start());
            if (m.group(1) != null) {
                sb.append(YELLOW).append(m.group(1)).append(RESET);
            } else {
                sb.append(BOLD).append(m.group(2)).append(RESET);
            }
            at = m.end();
        }
        return sb.append(text.substring(at)).toString();
    }

    String step(String text) {
        return paint(CYAN, text);
    }

    String error(String text) {
        return paint(RED, text);
    }

    /** Spec 088: a section's heading, as a Markdown heading is shown: bold blue. */
    String heading(String text) {
        return paint(BOLD + BLUE, text);
    }

    String dim(String text) {
        return paint(DIM, text);
    }

    /** The model's thinking text: dim and italic. */
    String thinking(String text) {
        return paint(DIM + ITALIC, text);
    }

    /** A unified diff, line by line: additions green, removals red, hunk headers cyan. */
    String diff(String diff) {
        diff = TerminalSafe.text(diff);
        if (!color || diff.isEmpty()) {
            return diff;
        }
        StringBuilder sb = new StringBuilder();
        for (String l : diff.split("\n", -1)) {
            if (!sb.isEmpty()) {
                sb.append('\n');
            }
            if (l.startsWith("+++") || l.startsWith("---")) {
                sb.append(BOLD).append(l).append(RESET);
            } else if (l.startsWith("+")) {
                sb.append(GREEN).append(l).append(RESET);
            } else if (l.startsWith("-")) {
                sb.append(RED).append(l).append(RESET);
            } else if (l.startsWith("@@")) {
                sb.append(CYAN).append(l).append(RESET);
            } else {
                sb.append(l);
            }
        }
        return sb.toString();
    }

    /**
     * Styles each line on its own (spec 067): output above the prompt is cut at newlines, and a style left open across a
     * cut would color the prompt and what the user types.
     */
    private String paint(String code, String text) {
        String t = TerminalSafe.text(text);
        if (!color) {
            return t;
        }
        if (t.indexOf('\n') < 0) {
            return t.isEmpty() ? t : code + t + RESET;
        }
        StringBuilder b = new StringBuilder(t.length() + 16);
        int from = 0;
        while (true) {
            int nl = t.indexOf('\n', from);
            String line = nl < 0 ? t.substring(from) : t.substring(from, nl);
            if (!line.isEmpty()) {
                b.append(code).append(line).append(RESET);
            }
            if (nl < 0) {
                break;
            }
            b.append('\n');
            from = nl + 1;
        }
        return b.toString();
    }
}
