package dev.jharness.events;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.List;

/**
 * Spec 176 (D-212): an event's level, the lowest {@code /events} choice that shows it. The host stamps it on every event's
 * envelope here, in one place; the terminal and the browser view only compare it with their choice ({@link #shows}).
 * {@code none} means shown at every choice: replies and what needs the user.
 */
public final class EventLevel {

    private EventLevel() {}

    /** The choices and levels, fewest events first. */
    public static final List<String> LEVELS = List.of("none", "steps", "details", "all");

    /** Spec 176: whether a view set to {@code choice} shows an event of {@code level}; an unknown level counts as {@code all}. */
    public static boolean shows(String choice, String level) {
        int c = choice == null ? -1 : LEVELS.indexOf(choice);
        int l = level == null ? -1 : LEVELS.indexOf(level);
        return (l < 0 ? LEVELS.size() - 1 : l) <= (c < 0 ? 1 : c);
    }

    /** The level of an event from {@code agent} of {@code type} with these body fields (the envelope's may be there too). */
    public static String of(String agent, String type, JsonNode body) {
        String a = agent == null ? "" : agent;
        String t = type == null ? "" : type;
        JsonNode b = body == null ? Json.object() : body;
        if (a.equals("dictation")) {
            // Spec 145: its whisper-cli runs and notices; the status area and the browser's strip show what it does.
            return "all";
        }
        if (a.startsWith("plugin-") || t.startsWith("plugins.")) {
            // Spec 128: a plugin's steps stay in its pane; its failures, limits, a turn-off by the host and its
            // questions show.
            return switch (t) {
                case "plugins.failed", "plugins.limited", "subagent.waiting" -> "none";
                case "plugins.toggled" ->
                    !b.path("on").asBoolean(false) && b.path("by").asText().equals("host") ? "none" : "all";
                case "subagent.wait_ended" -> b.path("outcome").asText().equals("timeout") ? "none" : "all";
                default -> "all";
            };
        }
        return switch (t) {
            case "model.delta",
                    "model.thinking_delta",
                    "model.completed",
                    "model.error",
                    "model.retry",
                    "cost.limit_reached",
                    "turn.started",
                    "question.waiting",
                    "permission.asked",
                    "subagent.waiting",
                    "file.changed",
                    "folder.deleted",
                    "todo.updated",
                    "plan.proposed",
                    "plan.mode",
                    "permission.mode",
                    "instructions.changed",
                    "prompt.attached",
                    "git.credentials_needed",
                    "review.failed",
                    "review.check",
                    "context.compact_failed",
                    "session.log_notice",
                    "session.state_failed",
                    "session.crashed",
                    "secrets.short",
                    "process.unlisted",
                    "result" -> "none";
            case "subagent.wait_ended" -> b.path("outcome").asText().equals("timeout") ? "none" : "all";
            case "question.wait_ended" -> b.path("outcome").asText().equals("stopped") ? "none" : "all";
            case "hook.ran" -> b.path("outcome").asText().equals("ok") ? "all" : "none";
            case "review.verdict" -> b.path("outcome").asText().equals("deny") ? "none" : "all";
            case "context.compacted" -> b.path("by").asText().equals("auto") ? "none" : "steps";
            case "process.completed" -> b.hasNonNull("process") ? "none" : "details";
            case "process.started" -> b.path("background").asBoolean(false) ? "steps" : "all";
            case "turn.completed" ->
                b.path("stopReason").asText().equals("done") && !b.hasNonNull("notice") ? "steps" : "none";
            case "subagent.started",
                    "subagent.continued",
                    "subagent.completed",
                    "subagent.closed",
                    "loop.code",
                    "loop.result",
                    "loop.nudged",
                    "review.skipped",
                    "session.model_changed",
                    "session.resumed",
                    "ui.theme",
                    "git.branch" -> "steps";
            case "api.call", "permission.decided" -> "details";
            case "instructions.loaded" -> b.hasNonNull("folder") ? "steps" : "all";
            case "lsp.diagnostics", "lsp.started" -> "steps";
            // Spec 180: an applied api.code edit is a step; a refused one needs the user to see it.
            case "code.applied", "code.command" -> "steps";
            case "code.refused" -> "none";
            case "hook.proposed", "hook.tested", "hook.saved", "hook.declined" -> "steps";
            // Spec 164: the checks' lines are steps; checks still failing when the turn ends need you.
            case "check.started", "check.finished", "checks.toggled" -> "steps";
            case "checks.still_failing" -> "none";
            case "lsp.stopped" ->
                switch (b.path("reason").asText()) {
                    case "crashed", "limit", "start_failed" -> "none";
                    case "idle" -> "steps";
                    default -> "all";
                };
            default -> "all";
        };
    }

    /**
     * Spec 176: the event with its level: as it is when it has one of the four, else with the level {@link #of} gives it
     * (a line from a log written before spec 176), placed after {@code type}. An object without a {@code type} isn't an
     * event and stays as it is.
     */
    public static ObjectNode stamp(ObjectNode event) {
        if (stamped(event) || !event.path("type").isTextual()) {
            return event;
        }
        String level = of(event.path("agent").asText(""), event.path("type").asText(""), event);
        ObjectNode o = Json.object();
        event.properties().forEach(f -> {
            if (!f.getKey().equals("level")) {
                o.set(f.getKey(), f.getValue());
                if (f.getKey().equals("type")) {
                    o.put("level", level);
                }
            }
        });
        if (!o.has("level")) {
            o.put("level", level);
        }
        return o;
    }

    /** Spec 176: {@link #stamp} for one JSON line; a line that isn't a JSON object is returned as it is. */
    public static String stampLine(String line) {
        ObjectNode o;
        try {
            o = Json.parseObject(line);
        } catch (RuntimeException e) {
            return line;
        }
        ObjectNode s = stamp(o);
        return s.equals(o) ? line : Json.write(s);
    }

    private static boolean stamped(ObjectNode event) {
        JsonNode l = event.get("level");
        return l != null && l.isTextual() && LEVELS.contains(l.asText());
    }
}
