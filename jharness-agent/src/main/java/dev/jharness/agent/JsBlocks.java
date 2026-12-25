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

    /** A call of a method in {@code api.d.ts}, the text the model gets; the user's own project may have another "api". */
    private static final String METHOD =
            "api\\.(?:" + String.join("|", ApiDocs.shipped().methods()) + ")\\(";

    private static final Pattern API_CALL = Pattern.compile(ALONE + METHOD);

    /** A call that does something when it runs: the api's, or a saved function's. */
    private static final Pattern CALL = Pattern.compile(ALONE + "(?:" + METHOD + "|fn\\.\\w+\\()");

    /** The labels of a block that could be meant to run. A block in another language is about something else. */
    private static final Set<String> LIKE_JS = Set.of(
            "",
            "js",
            "javascript",
            "ts",
            "typescript",
            "jsx",
            "tsx",
            "mjs",
            "cjs",
            "mts",
            "cts",
            "node",
            "nodejs",
            "es6");

    /**
     * Spec 083: a line that starts like code calling the api, such as {@code const r = api.readFile(...)}. Spec 160: the
     * possessive {@code [ \\t]*+} and {@code [ \\t]++} and no blanks before {@code .*} keep a long line of spaces linear.
     */
    private static final Pattern CODE_LINE = Pattern.compile("^[ \\t]*+(?:(?:const|let|var)[ \\t]++[\\w$\\[\\]{}, ]+=.*"
            + ALONE + METHOD + "|(?:await[ \\t]++)?" + METHOD + "|JSON\\.parse\\([ \\t]*+" + METHOD + ")");

    /**
     * A line that starts like a declaration, a control statement, a comment or a saved function's call; "let me look" and
     * "for example" don't.
     */
    private static final Pattern CODE_START = Pattern.compile("^[ \\t]*+(?://|/\\*"
            + "|(?:const|let|var)[ \\t]++(?:[\\w$]++[ \\t]*+(?:=(?!=)|;|$)|[{\\[])"
            + "|(?:async[ \\t]++)?function\\b[ \\t]*+\\*?+[ \\t]*+[\\w$]*+[ \\t]*+\\("
            + "|class[ \\t]++[\\w$]++[ \\t]*+(?:extends[ \\t]++[\\w$.]++[ \\t]*+)?\\{"
            + "|(?:if|while|switch|for(?:[ \\t]++await)?)[ \\t]*+\\(|(?:try|do)[ \\t]*+\\{"
            + "|(?:await[ \\t]++)?fn\\.\\w+\\()");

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
            if (CODE_LINE.matcher(line).find() || CODE_START.matcher(line).find()) {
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

    /** Whether a line calls the api or a saved function, other than in a comment or in backticks in a line of words. */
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
            if (!line.startsWith("//") && CALL.matcher(line).find() && !words(line)) {
                return true;
            }
        }
        return false;
    }

    private static boolean runs(String label) {
        return label.equals("js") || label.equals("javascript");
    }

    /** Whether a block's label, such as {@code ts}, {@code js:a.js} or {@code {.js}}, could be meant to run, or is missing. */
    private static boolean likeJs(String info) {
        return LIKE_JS.contains(
                LABEL_MARKS.matcher(info.toLowerCase(Locale.ROOT)).replaceFirst("$1"));
    }

    private static final Pattern LABEL_MARKS = Pattern.compile("^[{.]*+(\\w*+).*+$");

    /**
     * Spec 083: why a reply with nothing to run looks like it meant to run code, or null when it doesn't. Two cases: a
     * fenced block without a label, or with one for a kind of JavaScript, that calls the api, and lines outside any block
     * that start like code calling the api. Prose that only names a call doesn't count. Above a lone closing fence any call
     * counts, in whatever form, so code too unclear to run is never taken for the answer.
     */
    public static String unrun(String reply) {
        if (reply == null || find(reply).isPresent()) {
            return null;
        }
        StringBuilder outside = new StringBuilder();
        Matcher m = OPEN.matcher(reply);
        int from = 0;
        while (from < reply.length() && m.find(from)) {
            outside.append(reply, from, m.start());
            String fence = m.group(1);
            String info = m.group(2);
            int bodyStart = Math.min(reply.length(), m.end() + 1);
            Pattern close = Pattern.compile("(?m)^[ \\t]{0,3}" + Pattern.quote(String.valueOf(fence.charAt(0))) + "{"
                    + fence.length() + ",}[ \\t]*$");
            Matcher c = close.matcher(reply);
            int bodyEnd = c.find(bodyStart) ? c.start() : reply.length();
            int next = bodyEnd == reply.length() ? reply.length() : c.end();
            String body = reply.substring(bodyStart, Math.max(bodyStart, bodyEnd));
            if (likeJs(info) && API_CALL.matcher(body).find()) {
                return info.isEmpty() ? "a code block with no js label" : "a code block marked " + info + ", not js";
            }
            from = next;
        }
        if (from < reply.length()) {
            outside.append(reply.substring(from));
        }
        for (String line : outside.toString().split("\n")) {
            if (CODE_LINE.matcher(line).find()) {
                return OUTSIDE;
            }
        }
        String above = beforeOnlyFence(reply);
        return above != null && calls(above) ? OUTSIDE : null;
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
