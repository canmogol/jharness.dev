package dev.jharness.config;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * The {@code checks} section (spec 164, D-200): tool calls JHarness runs by itself after a step that changed files
 * ({@code afterEdit}) and when the agent would finish its turn ({@code beforeDone}).
 *
 * @param subagents whether subagents run them too
 * @param maxContinues how many times a failing {@code beforeDone} makes the agent go on in one turn
 * @param outputChars the characters of each check's output the model gets
 */
public record CheckSettings(
        List<Check> afterEdit, List<Check> beforeDone, boolean subagents, int maxContinues, int outputChars) {

    public static final int MAX_CHECKS = 10;
    public static final int MAX_CONTINUES = 5;
    public static final int MIN_OUTPUT_CHARS = 500;
    public static final int MAX_OUTPUT_CHARS = 30_000;
    static final Pattern TOOL_NAME = Pattern.compile("[a-z][a-z0-9-]{0,31}");
    static final Pattern OP_NAME = Pattern.compile("[a-z][A-Za-z0-9:_-]{0,63}");

    /**
     * One check: an {@code api.tool(tool, request)} call.
     *
     * @param label the name shown
     * @param request the request's fields as the agent would write them, {@code op} first
     * @param paths globs; the check runs after a step only when a changed path matches one; empty for every change
     */
    public record Check(String label, String tool, ObjectNode request, List<String> paths) {

        public Check {
            request = request.deepCopy();
            paths = List.copyOf(paths);
        }

        /** A copy: the check's own request can't change. */
        @Override
        public ObjectNode request() {
            return request.deepCopy();
        }

        /** The request as JSON text. */
        public String requestJson() {
            return Json.write(request);
        }
    }

    public CheckSettings {
        afterEdit = List.copyOf(afterEdit);
        beforeDone = List.copyOf(beforeDone);
    }

    public static CheckSettings defaults() {
        return new CheckSettings(List.of(), List.of(), false, 2, 4_000);
    }

    public boolean any() {
        return !afterEdit.isEmpty() || !beforeDone.isEmpty();
    }

    static CheckSettings parse(JsonNode section, String source) throws ConfigException {
        CheckSettings d = defaults();
        if (section == null) {
            return d;
        }
        if (!section.isObject()) {
            throw new ConfigException(source + ": \"checks\" must be an object");
        }
        List<Check> after = d.afterEdit;
        List<Check> done = d.beforeDone;
        boolean subagents = d.subagents;
        int continues = d.maxContinues;
        int chars = d.outputChars;
        for (Map.Entry<String, JsonNode> e : section.properties()) {
            String where = source + ": checks." + e.getKey();
            JsonNode v = e.getValue();
            switch (e.getKey()) {
                case "afterEdit" -> after = list(where, v);
                case "beforeDone" -> done = list(where, v);
                case "subagents" -> {
                    if (!v.isBoolean()) {
                        throw new ConfigException(where + " must be true or false");
                    }
                    subagents = v.asBoolean();
                }
                case "maxContinues" -> continues = whole(where, v, 0, MAX_CONTINUES);
                case "outputChars" -> chars = whole(where, v, MIN_OUTPUT_CHARS, MAX_OUTPUT_CHARS);
                default ->
                    throw new ConfigException(
                            where + " is not a known setting (known: afterEdit, beforeDone, subagents, maxContinues,"
                                    + " outputChars)");
            }
        }
        return new CheckSettings(after, done, subagents, continues, chars);
    }

    private static List<Check> list(String where, JsonNode v) throws ConfigException {
        if (!v.isArray()) {
            throw new ConfigException(
                    where + " must be a list of checks, such as [{\"tool\": \"maven\", \"op\": \"test\"}]");
        }
        if (v.size() > MAX_CHECKS) {
            throw new ConfigException(where + " has " + v.size() + " checks; at most " + MAX_CHECKS);
        }
        List<Check> out = new ArrayList<>();
        for (int i = 0; i < v.size(); i++) {
            out.add(check(where + "[" + i + "]", v.get(i)));
        }
        return out;
    }

    private static Check check(String where, JsonNode v) throws ConfigException {
        if (!v.isObject()) {
            throw new ConfigException(where + " must be an object, such as {\"tool\": \"maven\", \"op\": \"test\"}");
        }
        JsonNode tool = v.get("tool");
        if (tool == null
                || !tool.isTextual()
                || !TOOL_NAME.matcher(tool.asText()).matches()) {
            throw new ConfigException(
                    where + ".tool must be a tool's name, such as \"maven\" (jharness tools lists them)");
        }
        JsonNode op = v.get("op");
        if (op == null || !op.isTextual() || !OP_NAME.matcher(op.asText()).matches()) {
            throw new ConfigException(where + ".op must be one of the tool's operations, such as \"test\"");
        }
        String label = null;
        JsonNode l = v.get("label");
        if (l != null) {
            if (!l.isTextual()
                    || l.asText().isBlank()
                    || l.asText().length() > 60
                    || l.asText().chars().anyMatch(Character::isISOControl)) {
                throw new ConfigException(where + ".label must be text of 1 to 60 characters on one line");
            }
            label = l.asText().strip();
        }
        List<String> paths = new ArrayList<>();
        JsonNode p = v.get("paths");
        if (p != null) {
            if (!p.isArray() || p.isEmpty() || p.size() > 20) {
                throw new ConfigException(where + ".paths must be a list of 1 to 20 globs, such as [\"web/**\"]");
            }
            for (JsonNode g : p) {
                if (!g.isTextual()
                        || g.asText().isBlank()
                        || g.asText().length() > 200
                        || g.asText().startsWith("/")) {
                    throw new ConfigException(where
                            + ".paths must hold globs relative to the workspace, such as \"web/**\" or \"*.java\"");
                }
                try {
                    java.nio.file.FileSystems.getDefault().getPathMatcher("glob:" + g.asText());
                } catch (RuntimeException e) {
                    throw new ConfigException(
                            where + ".paths: \"" + g.asText() + "\" is not a glob: " + e.getMessage());
                }
                paths.add(g.asText());
            }
        }
        ObjectNode request = Json.object();
        for (Map.Entry<String, JsonNode> f : v.properties()) {
            String k = f.getKey();
            switch (k) {
                case "tool", "label", "paths" -> {}
                case "background", "waitFor" ->
                    throw new ConfigException(where + "." + k + ": a check runs in the foreground; leave it out");
                default -> request.set(k, f.getValue().deepCopy());
            }
        }
        return new Check(
                label != null ? label : label(tool.asText(), request), tool.asText(), request, List.copyOf(paths));
    }

    /** The default name: the tool, the operation, the other text and number fields, and the folder, such as {@code npm run lint in web/}. */
    static String label(String tool, ObjectNode request) {
        StringBuilder sb = new StringBuilder(tool);
        String folder = null;
        for (Map.Entry<String, JsonNode> f : request.properties()) {
            JsonNode v = f.getValue();
            if (f.getKey().equals("folder")) {
                folder = v.asText();
            } else if (v.isTextual() || v.isNumber()) {
                sb.append(' ').append(v.asText());
            } else if (v.isBoolean() && v.asBoolean()) {
                sb.append(' ').append(f.getKey());
            }
        }
        if (folder != null && !folder.isEmpty() && !folder.equals(".")) {
            sb.append(" in ").append(folder.endsWith("/") ? folder : folder + "/");
        }
        String s = sb.toString();
        return s.length() > 80 ? s.substring(0, 79) + "…" : s;
    }

    private static int whole(String where, JsonNode v, int min, int max) throws ConfigException {
        if (!v.isIntegralNumber() || v.asLong() < min || v.asLong() > max) {
            throw new ConfigException(
                    where + "=" + v.asText() + ": expected a whole number from " + min + " to " + max);
        }
        return v.asInt();
    }
}
