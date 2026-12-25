package dev.jharness.agent;

import java.util.Locale;
import java.util.Optional;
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

    /** A call of the api. In a hook, {@code call.api.startsWith(} is a field's; {@code [...api.tools()]} is a call. */
    private static final String API = "(?<![\\w$])(?<!(?<!\\.\\.)\\.)api\\.\\w+\\(";

    private static final Pattern API_CALL = Pattern.compile(API);

    /**
     * Spec 083: a line that starts like code calling the api, such as {@code const r = api.readFile(...)}. Spec 160: the
     * possessive {@code [ \\t]*+} and {@code [ \\t]++} and no blanks before {@code .*} keep a long line of spaces linear.
     */
    private static final Pattern CODE_LINE = Pattern.compile("^[ \\t]*+(?:(?:const|let|var)[ \\t]++[\\w$\\[\\]{}, ]+=.*"
            + API + "|(?:await[ \\t]++)?api\\.\\w+\\(|JSON\\.parse\\([ \\t]*+api\\.\\w+\\()");

    /** A line that starts like a declaration, a control statement or a comment; "let me look" and "for example" don't. */
    private static final Pattern CODE_START = Pattern.compile("^[ \\t]*+(?://|/\\*"
            + "|(?:const|let|var)[ \\t]++(?:[\\w$]++[ \\t]*+(?:=(?!=)|;|$)|[{\\[])"
            + "|(?:async[ \\t]++)?function\\b[ \\t]*+\\*?+[ \\t]*+[\\w$]*+[ \\t]*+\\("
            + "|class[ \\t]++[\\w$]++[ \\t]*+(?:extends[ \\t]++[\\w$.]++[ \\t]*+)?\\{"
            + "|(?:if|while|switch|for(?:[ \\t]++await)?)[ \\t]*+\\(|(?:try|do)[ \\t]*+\\{)");

    /** A line, stripped, that is code of another form: an assignment, a declaration with a type, a call on its own. */
    private static final Pattern OTHER_CODE = Pattern.compile(
            "^(?:(?:const|let|var)[ \\t]++[\\w$]++[ \\t]*+[:,]|[\\w$][\\w$.\\[\\]]*+[ \\t]*+[-+*/%|&?]{0,2}+="
                    + "|(?:await[ \\t]++)?[\\w$.]++\\(.*\\)$)");

    private static final Pattern INLINE_CODE = Pattern.compile("`[^`]*+`");

    private static final Pattern CLOSING = Pattern.compile("[ \\t]{0,3}(?:`{3,}|~{3,})");

    private static final String OUTSIDE = "code outside a code block";

    private static final Pattern ONE_WORD = Pattern.compile("\\w++");

    /**
     * Code that ends with a bare closing fence and has no other: it lacks only its opening line. Narrow on purpose, since a
     * reminder costs one request and a wrong guess runs something: a fence anywhere above, a line above the code that may be
     * code too (the rest alone would do half of it), a lone word that may be another language's label, or code that never
     * calls the api, and it doesn't run.
     */
    private static Optional<Found> withoutOpening(String reply) {
        String above = beforeOnlyFence(reply);
        if (above == null) {
            return Optional.empty();
        }
        String before = "";
        int from = 0;
        while (from < above.length()) {
            int end = above.indexOf('\n', from);
            String line = above.substring(from, end).strip();
            if (startsCode(line)) {
                break;
            }
            if (!prose(line)) {
                return Optional.empty();
            }
            before = line.isEmpty() ? before : line;
            from = end + 1;
        }
        boolean label = ONE_WORD.matcher(before).matches() && !runs(before.toLowerCase(Locale.ROOT));
        String code = above.substring(from).stripTrailing();
        return label || !callsApi(code) ? Optional.empty() : Optional.of(new Found(code, 0, true));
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

    /** Whether a stripped line can only be text: it doesn't end or go on like code, and names a call at most in backticks. */
    private static boolean prose(String line) {
        if (line.isEmpty()) {
            return true;
        }
        if (")}].".indexOf(line.charAt(0)) >= 0
                || ";{}([".indexOf(line.charAt(line.length() - 1)) >= 0
                || line.endsWith("=>")
                || OTHER_CODE.matcher(line).find()) {
            return false;
        }
        String said = line.contains("${") ? line : INLINE_CODE.matcher(line).replaceAll("");
        return !API_CALL.matcher(said).find();
    }

    /** Whether the code calls the api on a line that isn't a comment. */
    private static boolean callsApi(String code) {
        for (String line : code.split("\n")) {
            String l = line.strip();
            boolean comment = l.startsWith("//") || l.startsWith("*") || (l.startsWith("/*") && !l.contains("*/"));
            if (!comment && API_CALL.matcher(l).find()) {
                return true;
            }
        }
        return false;
    }

    private static boolean runs(String label) {
        return label.equals("js") || label.equals("javascript");
    }

    /**
     * Spec 083: why a reply with nothing to run looks like it meant to run code, or null when it doesn't. Two cases: a
     * fenced block with another label or none that calls the api, and lines outside any block that start like code calling
     * the api. Prose that only names a call doesn't count. Code that ends with a lone closing fence and was too unclear to
     * run counts as the second case, however its api calls are written.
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
            if (API_CALL.matcher(body).find()) {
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
        if (above != null && callsApi(above)) {
            for (String line : above.split("\n")) {
                if (startsCode(line) || OTHER_CODE.matcher(line.strip()).find()) {
                    return OUTSIDE;
                }
            }
        }
        return null;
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
