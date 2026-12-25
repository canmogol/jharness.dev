package dev.jharness.agent;

import dev.jharness.sandbox.ApiDocs;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Finds the code to run in a model reply: the first fenced block whose info string is {@code js} or
 * {@code javascript}, with three or more backticks or tildes. Other blocks ({@code json}, {@code ts},
 * unlabelled) are ignored. {@link #find} also counts the later {@code js} blocks, which don't run, and finds code that
 * lacks only its opening line.
 */
public final class JsBlocks {

    private static final Pattern OPEN = Pattern.compile("(?m)^[ \\t]{0,3}(`{3,}|~{3,})[ \\t]*([^\\s`]*)[^\\n]*$");

    private JsBlocks() {}

    /**
     * The code to run.
     *
     * @param ignored how many later {@code js} blocks the reply had
     * @param fenceMissing the code had only its closing fence
     */
    public record Found(String code, int ignored, boolean fenceMissing) {

        Found(String code, int ignored) {
            this(code, ignored, false);
        }
    }

    public static Optional<String> first(String reply) {
        return find(reply).map(Found::code);
    }

    /** What comes before a name that is called on its own: {@code call.api} is a field, {@code [...api} isn't. */
    private static final String ALONE = "(?<![\\w$])(?<!(?<!\\.\\.)\\.)";

    /**
     * A call that does something when it runs: of a method in {@code api.d.ts}, the text the model gets (the user's own
     * project may have another "api"), or of a saved function, but not of a function that is itself called fn.
     */
    private static final String CALLED = "(?:api\\.(?:"
            + String.join("|", ApiDocs.shipped().methods())
            + ")|fn\\.(?!(?:apply|call|bind|toString)\\()\\w+)\\(";

    private static final Pattern CALL = Pattern.compile(ALONE + CALLED);

    /**
     * Labels of blocks that are about something else; {@code c} is also C++ and C#. Any other label may be the model's
     * word for code it meant to run.
     */
    private static final Set<String> OTHER_LANGUAGES = Set.of(
            ("python py python3 java kotlin kt go golang rust rs c h cpp cc cxx csharp cs ruby rb php swift scala dart lua"
                            + " perl r elixir erlang haskell clojure groovy zig julia objc diff patch json jsonc json5 jsonl"
                            + " yaml yml toml ini xml html svg css scss less sql graphql proto csv md markdown hook")
                    .split(" "));

    /**
     * Spec 083: a line that starts like code calling the api, such as {@code const r = api.readFile(...)}. Spec 160: the
     * possessive {@code [ \\t]*+} and {@code [ \\t]++} and no blanks before {@code .*} keep a long line of spaces linear.
     */
    private static final Pattern CODE_LINE = Pattern.compile("^[ \\t]*+(?:(?:const|let|var)[ \\t]++[\\w$\\[\\]{}, ]+=.*"
            + ALONE + CALLED + "|(?:await[ \\t]++)?" + CALLED + "|JSON\\.parse\\([ \\t]*+" + CALLED + ")");

    /**
     * A line that starts like a declaration, a control statement, a comment or a saved function; "let me look" and
     * "for example" don't.
     */
    private static final Pattern CODE_START = Pattern.compile("^[ \\t]*+(?://|/\\*"
            + "|(?:const|let|var)[ \\t]++(?:[\\w$]++[ \\t]*+(?:=(?!=)|;|$)|[{\\[])"
            + "|(?:async[ \\t]++)?function\\b[ \\t]*+\\*?+[ \\t]*+[\\w$]*+[ \\t]*+\\("
            + "|class[ \\t]++[\\w$]++[ \\t]*+(?:extends[ \\t]++[\\w$.]++[ \\t]*+)?\\{"
            + "|(?:if|while|switch|for(?:[ \\t]++await)?)[ \\t]*+\\(|(?:try|do)[ \\t]*+\\{"
            + "|(?:await[ \\t]++)?fn\\.)");

    /** Words and the marks of plain sentences, after a list or heading mark; no operators, braces or semicolon. */
    private static final Pattern WORDS = Pattern.compile(
            "(?:[#>*_-]++[ \\t]*+|\\d++[.)][ \\t]++)?+[*_]*+\\p{L}[\\p{L}\\p{M}\\p{N} \\t.,:!?'\"’‘“”()\\[\\]/%*_#@…–—-]*+");

    /** Marks that make a line of words code: a call, a comment or an address, a decrement. */
    private static final Pattern CODE_MARK = Pattern.compile("[\\w)\\]'\"]\\(|^\\S++[ \\t]*+\\(|//|/\\*|\\w--|--\\w");

    private static final Pattern KEYWORD =
            Pattern.compile("^(?:async|await|break|case|catch|class|const|continue|debugger"
                    + "|default|delete|do|else|export|finally|for|function|if|import|let|new|return|switch|throw|try|typeof|var|void"
                    + "|while|with|yield)\\b");

    private static final Pattern INLINE_CODE = Pattern.compile("`[^`]*+`");

    private static final Pattern CLOSING = Pattern.compile("[ \\t]{0,3}(?:`{3,}|~{3,})");

    private static final String OUTSIDE = "code outside a code block";

    /**
     * Code that ends with a bare closing fence and has no other: it lacks only its opening line. Narrow on purpose, since a
     * reminder costs one request and a wrong guess runs something. Above the code there may be only lines that read as
     * words, or a lone js: a statement there would be left out and the rest would run without it.
     */
    private static Optional<Found> withoutOpening(String reply) {
        String above = beforeOnlyFence(reply);
        if (above == null) {
            return Optional.empty();
        }
        int from = 0;
        while (from < above.length()) {
            int end = above.indexOf('\n', from);
            String line = above.substring(from, end).strip();
            if (startsCode(line)) {
                break;
            }
            if (!line.isEmpty() && !words(line) && !runs(line.toLowerCase(Locale.ROOT))) {
                return Optional.empty();
            }
            from = end + 1;
        }
        String code = above.substring(from).stripTrailing();
        return calls(code) ? Optional.of(new Found(code, 0, true)) : Optional.empty();
    }

    /** What is above a bare closing fence on the last line with text, when the reply has no other fence; else null. */
    private static String beforeOnlyFence(String reply) {
        String text = reply.stripTrailing();
        int last = text.lastIndexOf('\n') + 1;
        String above = text.substring(0, last);
        boolean only =
                CLOSING.matcher(text.substring(last)).matches() && !above.contains("```") && !above.contains("~~~");
        return only ? above : null;
    }

    private static boolean startsCode(String line) {
        return CODE_LINE.matcher(line).find() || CODE_START.matcher(line).find();
    }

    /** Whether a stripped line reads as text: at least two words, with code only in backticks. */
    private static boolean words(String line) {
        if (line.contains("${")) {
            return false;
        }
        String said = INLINE_CODE.matcher(line).replaceAll("code");
        int words = 0;
        for (String w : said.split("[ \\t]")) {
            words += w.codePoints().anyMatch(Character::isLetter) ? 1 : 0;
        }
        return words > 1
                && WORDS.matcher(said).matches()
                && !CODE_MARK.matcher(said).find()
                && !KEYWORD.matcher(said).find();
    }

    /** Whether a line calls the api or a saved function, other than in a comment or, unless it starts like code, in backticks. */
    private static boolean calls(String text) {
        boolean comment = false;
        for (String raw : text.split("\n")) {
            String line = raw.strip();
            if (!comment && line.startsWith("/*")) {
                comment = true;
            }
            if (comment) {
                int end = line.indexOf("*/");
                if (end < 0) {
                    continue;
                }
                comment = false;
                line = line.substring(end + 2).strip();
            }
            if (line.startsWith("//")) {
                continue;
            }
            boolean whole = line.contains("${") || startsCode(line);
            if (CALL.matcher(whole ? line : INLINE_CODE.matcher(line).replaceAll(" "))
                    .find()) {
                return true;
            }
        }
        return false;
    }

    private static boolean runs(String label) {
        return label.equals("js") || label.equals("javascript");
    }

    /** A label's first word: {@code js} of {@code js:a.js} and {@code {.js}}. */
    private static String label(String info) {
        return LABEL.matcher(info.toLowerCase(Locale.ROOT)).replaceFirst("$1");
    }

    private static final Pattern LABEL = Pattern.compile("^[{.]*+(\\w*+).*+$");

    /** A fence as {@link #OPEN} has it, at any depth: {@link #find} doesn't run a block indented by four or more. */
    private static final Pattern OPEN_ANYWHERE =
            Pattern.compile("(?m)^[ \\t]*+(`{3,}|~{3,})[ \\t]*+([^\\s`]*+)[^\\n]*$");

    /**
     * Spec 083: why a reply with nothing to run looks like it meant to run code, or null when it doesn't: a call in a block
     * that isn't marked as another language, or outside the blocks a line that starts like code calling the api. A bare
     * fence that closes no block may be the end of code that lost its opening line, so then any call outside counts.
     */
    public static String unrun(String reply) {
        if (reply == null || find(reply).isPresent()) {
            return null;
        }
        StringBuilder outside = new StringBuilder();
        boolean stray = false;
        Matcher m = OPEN_ANYWHERE.matcher(reply);
        int from = 0;
        while (from < reply.length() && m.find(from)) {
            outside.append(reply, from, m.start());
            String fence = m.group(1);
            String info = m.group(2);
            String opening = reply.substring(m.end(1), m.end());
            stray |= opening.isBlank();
            int bodyStart = Math.min(reply.length(), m.end() + 1);
            Pattern close = Pattern.compile("(?m)^[ \\t]*+" + Pattern.quote(String.valueOf(fence.charAt(0))) + "{"
                    + fence.length() + ",}[ \\t]*$");
            Matcher c = close.matcher(reply);
            int bodyEnd = c.find(bodyStart) ? c.start() : reply.length();
            int next = bodyEnd == reply.length() ? reply.length() : c.end();
            if (!OTHER_LANGUAGES.contains(label(info))) {
                if (calls(opening)) {
                    return "a code block with code on its opening line";
                }
                if (calls(reply.substring(bodyStart, Math.max(bodyStart, bodyEnd)))) {
                    return info.isEmpty()
                            ? "a code block with no js label"
                            : runs(info.toLowerCase(Locale.ROOT))
                                    ? "a js block indented too far"
                                    : "a code block marked " + info + ", not js";
                }
            }
            from = next;
        }
        if (from < reply.length()) {
            outside.append(reply.substring(from));
        }
        String text = outside.toString();
        for (String line : text.split("\n")) {
            if (CODE_LINE.matcher(line).find()) {
                return OUTSIDE;
            }
            stray |= endsWithFence(line.stripTrailing());
        }
        return stray && calls(text) ? OUTSIDE : null;
    }

    /** Whether the line's only fence is at its end, as in {@code api.tools()```}. */
    private static boolean endsWithFence(String line) {
        int at = line.indexOf("```");
        return at >= 0 && line.substring(at).chars().allMatch(c -> c == '`');
    }

    public static Optional<Found> find(String reply) {
        if (reply == null) {
            return Optional.empty();
        }
        String code = null;
        int ignored = 0;
        Matcher m = OPEN.matcher(reply);
        int from = 0;
        while (from < reply.length() && m.find(from)) {
            String fence = m.group(1);
            String info = m.group(2).toLowerCase(Locale.ROOT);
            int bodyStart = m.end() + 1;
            if (bodyStart > reply.length()) {
                break;
            }
            Pattern close = Pattern.compile("(?m)^[ \\t]{0,3}" + Pattern.quote(String.valueOf(fence.charAt(0))) + "{"
                    + fence.length() + ",}[ \\t]*$");
            Matcher c = close.matcher(reply);
            int bodyEnd;
            int next;
            if (c.find(bodyStart)) {
                bodyEnd = c.start();
                next = c.end();
            } else {
                // An unclosed block runs to the end of the reply (the stream may have stopped at max tokens).
                bodyEnd = reply.length();
                next = reply.length();
            }
            if (runs(info)) {
                if (code == null) {
                    String body = reply.substring(bodyStart, Math.max(bodyStart, bodyEnd));
                    code = body.endsWith("\n") ? body.substring(0, body.length() - 1) : body;
                } else {
                    ignored++;
                }
            }
            from = next;
        }
        return code == null ? withoutOpening(reply) : Optional.of(new Found(code, ignored));
    }
}
