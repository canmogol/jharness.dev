package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import dev.jharness.sandbox.AgentIsolate;
import dev.jharness.sandbox.ApiServices;
import dev.jharness.sandbox.RunResult;
import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Spec 167 (D-203): a rule written in an instruction file, turned into a hook the host enforces. This class finds the
 * rules, writes the model's prompt, reads its reply and runs the drafted hook against the reply's test cases; the
 * {@link Session} publishes the events, asks nothing and writes the file only after the user's yes.
 */
public final class HookFromRule {

    private HookFromRule() {}

    /** A rule found in an instruction file: its text and the file it came from. */
    public record Rule(String text, String file) {}

    /** One test case from the model: a call the hook must refuse ({@code block}) or let through ({@code allow}). */
    public record Case(String expect, String api, String kind, String summary, ObjectNode detail) {}

    /**
     * How one case went.
     *
     * @param outcome {@code block}, {@code allow}, {@code error} (the hook threw), {@code limit} (a sandbox limit) or
     *     {@code skipped} (not run after a limit)
     */
    public record CaseResult(Case c, String outcome, String reason, boolean passed) {}

    /** The model's reply, read: a hook and its cases, or why the rule can't be one, or what was wrong with the reply. */
    public record Reply(String name, String source, List<Case> cases, String cannot, String problem) {}

    /**
     * A drafted hook after its test, for the user to save or not.
     *
     * @param scope {@code user} or {@code project}
     * @param shown the path as the user reads it: {@code ~/.jharness/hooks/NAME.js} or {@code .jharness/hooks/NAME.js}
     * @param problem why it can't be saved (the reply, the hook's load, a failed case), or null when it can
     */
    public record Draft(
            String rule,
            String name,
            String source,
            String scope,
            java.nio.file.Path path,
            String shown,
            List<CaseResult> results,
            String cannot,
            String problem) {

        /** Whether the user may be asked to save it: it ran, and every case passed. */
        public boolean ready() {
            return cannot == null && problem == null;
        }

        public long passed() {
            return results.stream().filter(CaseResult::passed).count();
        }
    }

    /** At most this many rules are listed; a rule over {@link #RULE_CHARS} is cut. */
    public static final int MAX_RULES = 40;

    static final int RULE_CHARS = 300;
    /** The cases one draft may have. */
    static final int MAX_CASES = 20;

    private static final Pattern FENCE = Pattern.compile("^[ \\t]{0,3}(`{3,}|~{3,})[ \\t]*([^\\s`]*).*$");
    private static final Pattern MARKER = Pattern.compile("^\\s*(?:[-*+]|\\d{1,3}[.)])\\s+(.*)$");
    /** Words that make a sentence a rule: "never", "always", "must", "don't", "do not", "only", "avoid", "no X". */
    private static final Pattern START =
            Pattern.compile("^(?:never|always|don['’]t|do not|avoid|only|no|must)\\b", Pattern.CASE_INSENSITIVE);

    private static final Pattern INSIDE =
            Pattern.compile("\\b(?:must|must not|never|always|don['’]t|do not|shall not)\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern SENTENCE_END = Pattern.compile("(?<=[.!?])\\s+(?=[A-Z`*])");

    /**
     * The imperative rules in instruction files, in file order: list items and sentences that start with or contain
     * never, always, must, don't or do not (or start with only, avoid or no). Code blocks, tables, headings and HTML
     * comments are skipped; Markdown emphasis is dropped; a rule found twice is listed once.
     *
     * @param files each file's name (as {@code /context} names it) and text
     */
    public static List<Rule> rules(List<InstructionFiles.File> files) {
        List<Rule> out = new ArrayList<>();
        Set<String> seen = new LinkedHashSet<>();
        for (InstructionFiles.File f : files) {
            for (String item : items(f.text())) {
                for (String r : candidates(item)) {
                    String key = r.toLowerCase(Locale.ROOT);
                    if (seen.add(key)) {
                        out.add(new Rule(r, f.name()));
                        if (out.size() == MAX_RULES) {
                            return out;
                        }
                    }
                }
            }
        }
        return out;
    }

    /** The text as list items and paragraphs, each on one line. */
    private static List<String> items(String text) {
        List<String> out = new ArrayList<>();
        StringBuilder cur = new StringBuilder();
        boolean inList = false;
        String fence = null;
        boolean comment = false;
        for (String raw : text.split("\n", -1)) {
            String line = raw.stripTrailing();
            Matcher fm = FENCE.matcher(line);
            if (fence != null) {
                if (fm.matches()
                        && fm.group(1).charAt(0) == fence.charAt(0)
                        && fm.group(1).length() >= fence.length()
                        && fm.group(2).isEmpty()) {
                    fence = null;
                }
                continue;
            }
            if (fm.matches()) {
                flush(cur, out);
                fence = fm.group(1);
                continue;
            }
            if (comment) {
                comment = !line.contains("-->");
                continue;
            }
            String t = line.strip();
            if (t.startsWith("<!--")) {
                flush(cur, out);
                comment = !t.contains("-->");
                continue;
            }
            if (t.isEmpty() || t.startsWith("#") || t.startsWith("|") || t.matches("[-=*_]{3,}")) {
                flush(cur, out);
                inList = false;
                continue;
            }
            Matcher mm = MARKER.matcher(line);
            if (mm.matches()) {
                flush(cur, out);
                cur.append(mm.group(1).strip());
                inList = true;
                continue;
            }
            if (t.startsWith(">")) {
                t = t.replaceFirst("^>+\\s*", "");
            }
            if (inList && !Character.isWhitespace(raw.isEmpty() ? 'x' : raw.charAt(0))) {
                // A paragraph right after a list starts its own item.
                flush(cur, out);
                inList = false;
            }
            if (!cur.isEmpty()) {
                cur.append(' ');
            }
            cur.append(t);
        }
        flush(cur, out);
        return out;
    }

    private static void flush(StringBuilder cur, List<String> out) {
        if (!cur.isEmpty()) {
            out.add(cur.toString());
            cur.setLength(0);
        }
    }

    /** The rules in one item: the whole item when it has the words, else each sentence that has them. */
    private static List<String> candidates(String item) {
        String plain = plain(item);
        List<String> out = new ArrayList<>();
        for (String s : SENTENCE_END.split(plain)) {
            String t = s.strip();
            if (t.length() > 8 && (START.matcher(t).find() || INSIDE.matcher(t).find())) {
                out.add(cut(t));
            }
        }
        return out;
    }

    /** Markdown emphasis and links dropped: {@code **Never** push} reads {@code Never push}. */
    private static String plain(String s) {
        return s.replaceAll("\\*\\*|__", "")
                .replaceAll("(?<![\\w*])\\*(?=\\S)|(?<=\\S)\\*(?![\\w*])", "")
                .replaceAll("\\[([^\\]]*)]\\([^)]*\\)", "$1")
                .replaceAll("\\s+", " ")
                .strip();
    }

    private static String cut(String s) {
        return s.length() > RULE_CHARS ? s.substring(0, RULE_CHARS - 1) + "…" : s;
    }

    /** The prompt of the turn that drafts the hook. */
    public static String prompt(String rule, String file) {
        return """
                [/hook-from-rule] Turn this rule into a JHarness hook, if a program can check it:

                    %s%s

                A hook is a JavaScript file that defines preTool(call). JHarness runs it in its own sandbox before every api call of \
                every agent, with call = {agent, api, kind, summary, detail}. detail holds the call's arguments: for api.writeFile(path, \
                text) and api.editFile it is {path, diff}; for api.git({op: "push", ref: "main"}) it is that object; for api.tool it has \
                the tool and its arguments; for api.readFile it is {path}. kind is one of read, write, git-read, git-write, build, http, \
                http-write, delete, mcp, agent, session or config. preTool returns {block: "why, and what to do instead"} to refuse the \
                call, or null to let it through; it can't approve anything. The hook must decide from the call alone: don't call api in \
                it. You may read files or api.help() to learn the fields, but write nothing: JHarness tests the hook and asks the user \
                before it saves it.

                Reply with two blocks and nothing that runs:
                1. A block marked hook (```hook, not ```js, which would run) with the whole file.
                2. A ```json block: {"name": "short-lower-case-name", "cases": [{"expect": "block", "call": {"api": "git", "kind": \
                "git-write", "detail": {"op": "push", "ref": "main"}}}, {"expect": "allow", "call": {…}}]}, with at least two calls the \
                hook must block and two it must allow.

                If a program can't check the rule from a call's api, kind and arguments (style, naming taste, judgment, how to write or \
                explain things), reply only with a ```json block {"cannot": "why, in one sentence"}.
                """.formatted(
                        rule.strip().replace("\n", "\n    "),
                        file == null || file.isBlank() ? "" : "\n\n    (from " + file + ")");
    }

    /** A fenced block of a reply: its first info word and its text. */
    private record Block(String info, String body) {}

    private static List<Block> blocks(String reply) {
        List<Block> out = new ArrayList<>();
        String fence = null;
        String info = null;
        StringBuilder body = new StringBuilder();
        for (String line : reply.split("\n", -1)) {
            Matcher m = FENCE.matcher(line);
            if (fence == null) {
                if (m.matches()) {
                    fence = m.group(1);
                    info = m.group(2).toLowerCase(Locale.ROOT);
                    body.setLength(0);
                }
            } else if (m.matches()
                    && m.group(1).charAt(0) == fence.charAt(0)
                    && m.group(1).length() >= fence.length()
                    && m.group(2).isEmpty()) {
                out.add(new Block(info, body.toString()));
                fence = null;
            } else {
                body.append(line).append('\n');
            }
        }
        return out;
    }

    /** Reads the model's reply: a {@code hook} block and a {@code json} block with the name and cases, or {@code {"cannot": …}}. */
    public static Reply parse(String reply) {
        if (reply == null || reply.isBlank()) {
            return problem("the model gave no reply");
        }
        List<Block> bs = blocks(reply);
        JsonNode json = null;
        for (Block b : bs) {
            if (b.info().equals("json")) {
                try {
                    json = Json.parse(b.body());
                } catch (IllegalArgumentException e) {
                    return problem("its json block isn't JSON: " + e.getMessage());
                }
            }
        }
        if (json != null && json.isObject() && json.hasNonNull("cannot")) {
            String why = json.get("cannot").asText().strip();
            return new Reply(null, null, List.of(), why.isEmpty() ? "a program can't check it" : why, null);
        }
        String source = bs.stream()
                .filter(b -> b.info().equals("hook"))
                .map(Block::body)
                .findFirst()
                .orElse(null);
        if (source == null || source.isBlank()) {
            return problem("the reply has no block marked hook");
        }
        if (source.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > HookRunner.MAX_FILE_BYTES) {
            return problem("the hook is larger than 64 KB");
        }
        if (json == null || !json.isObject()) {
            return problem("the reply has no json block with the name and the cases");
        }
        String name = json.path("name").asText("").strip();
        if (!HookRunner.NAME.matcher(name).matches()) {
            return problem("the name \"" + name
                    + "\" isn't a hook name (lower-case letters, digits and '-', such as no-push-main)");
        }
        JsonNode cs = json.path("cases");
        if (!cs.isArray() || cs.isEmpty()) {
            return problem("the reply has no cases");
        }
        if (cs.size() > MAX_CASES) {
            return problem("the reply has " + cs.size() + " cases; at most " + MAX_CASES);
        }
        List<Case> cases = new ArrayList<>();
        for (JsonNode c : cs) {
            String expect = c.path("expect").asText("");
            JsonNode call = c.path("call");
            String api = call.path("api").asText("");
            if (!expect.equals("block") && !expect.equals("allow") || api.isEmpty()) {
                return problem("each case needs expect (block or allow) and a call with an api: " + Json.write(c));
            }
            ObjectNode detail = call.path("detail").isObject()
                    ? (ObjectNode) call.get("detail").deepCopy()
                    : Json.object();
            String kind = call.path("kind").asText(kindOf(api, detail));
            String summary = call.path("summary").asText(api + " " + Json.write(detail));
            cases.add(new Case(expect, api, kind, summary, detail));
        }
        if (cases.stream().noneMatch(c -> c.expect().equals("block"))
                || cases.stream().noneMatch(c -> c.expect().equals("allow"))) {
            return problem("the cases need at least one call to block and one to allow");
        }
        return new Reply(name, source.endsWith("\n") ? source : source + "\n", List.copyOf(cases), null, null);
    }

    private static Reply problem(String why) {
        return new Reply(null, null, List.of(), null, why);
    }

    /** The kind a call of {@code api} has when the case doesn't say. */
    static String kindOf(String api, ObjectNode detail) {
        return switch (api) {
            case "readFile", "listFiles", "search", "stat", "readContext" -> "read";
            case "writeFile", "editFile", "moveFile" -> "write";
            case "deleteFile", "deleteFolder" -> "delete";
            case "git" ->
                List.of("status", "diff", "log", "show", "branch", "blame")
                                .contains(detail.path("op").asText())
                        ? "git-read"
                        : "git-write";
            case "tool" -> "build";
            case "http" ->
                List.of("GET", "HEAD", "")
                                .contains(detail.path("method").asText("").toUpperCase(Locale.ROOT))
                        ? "http"
                        : "http-write";
            case "fetch" -> "http";
            case "mcp" -> "mcp";
            case "spawnAgent" -> "agent";
            default -> "session";
        };
    }

    /**
     * Runs the drafted hook as {@link HookRunner} would: loads it (it must define {@code preTool}), then calls
     * {@code preTool} once per case, each in a fresh context of {@code iso}. A case that hits a sandbox limit ends the
     * run; the rest are skipped.
     *
     * @return the results, or an {@link IOException} saying why the hook doesn't load
     */
    static List<CaseResult> test(String name, String source, List<Case> cases, AgentIsolate iso, ApiServices services)
            throws IOException {
        HookRunner.Hook h =
                HookRunner.check(name, "draft", null, source, iso.run(HookRunner.probeJs(source), services));
        if (!h.preTool()) {
            throw new IOException("it defines no preTool(call), so it can't refuse a call");
        }
        List<CaseResult> out = new ArrayList<>();
        boolean stopped = false;
        for (Case c : cases) {
            if (stopped) {
                out.add(new CaseResult(c, "skipped", "not run: an earlier case hit a sandbox limit", false));
                continue;
            }
            ObjectNode in = HookRunner.preToolInput("main", c.api(), c.kind(), c.summary(), c.detail());
            RunResult r = iso.run(HookRunner.callJs(source, "preTool", in), services);
            if (!r.ok()) {
                boolean limit = !r.status().equals("error");
                stopped = limit;
                String why = limit
                        ? "hit a sandbox limit" + (r.limit() != null ? " (" + r.limit() + ")" : " (" + r.status() + ")")
                        : "threw: " + r.error();
                // A pre-tool hook that fails blocks the call (fail closed), but a hook that fails isn't one to save.
                out.add(new CaseResult(c, limit ? "limit" : "error", why, false));
                continue;
            }
            JsonNode v;
            try {
                v = Json.parse(r.value());
            } catch (IllegalArgumentException e) {
                v = null;
            }
            boolean block = v != null && v.isObject() && v.hasNonNull("block");
            String outcome = block ? "block" : "allow";
            out.add(new CaseResult(c, outcome, block ? v.get("block").asText() : null, outcome.equals(c.expect())));
        }
        return out;
    }

    /** One line for a case: {@code ✓ block  git push {"op":"push","ref":"main"}  — pushing to main…}. */
    public static String line(CaseResult r) {
        String call = r.c().api() + " " + Json.write(r.c().detail());
        if (call.length() > 100) {
            call = call.substring(0, 99) + "…";
        }
        String got = switch (r.outcome()) {
            case "block" -> "blocked" + (r.reason() != null && !r.reason().isBlank() ? ": " + r.reason() : "");
            case "allow" -> "allowed";
            default -> r.reason();
        };
        return (r.passed() ? "✓ " : "✗ ") + "should " + r.c().expect() + ": " + call + " — " + got;
    }
}
