package dev.jharness.cli;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Event;
import dev.jharness.events.Json;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** One logged event as a line of text for {@code jharness log SESSION} (spec 021 AC-04, AC-05). */
final class LogFormat {

    /** Characters of a field value shown without {@code --full}. */
    static final int CUT = 120;

    private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("HH:mm:ss");

    /** The main fields of each type, in order; other types show their whole body. */
    private static final Map<String, List<String>> FIELDS = Map.ofEntries(
            Map.entry("session.started", List.of("workspace", "branch", "provider", "model", "trusted", "offline")),
            Map.entry("git.branch", List.of("branch", "detached", "before")),
            Map.entry("session.crashed", List.of("exception", "report")),
            Map.entry("session.resumed", List.of("from", "fork", "turns", "messages")),
            Map.entry("session.state_failed", List.of("error")),
            Map.entry("session.log_notice", List.of("notice")),
            Map.entry("session.model_changed", List.of("profile", "provider", "model", "contextWindow")),
            Map.entry("subagent.started", List.of("customAgent", "model", "modelId", "maxSteps", "background", "task")),
            Map.entry("subagent.delivered", List.of("agents")),
            Map.entry("mcp.connected", List.of("server", "transport", "tools", "error")),
            Map.entry("mcp.called", List.of("server", "tool", "isError", "error")),
            Map.entry("lsp.started", List.of("server", "command", "root", "durationMs")),
            Map.entry("lsp.stopped", List.of("server", "root", "reason", "message", "disabled")),
            Map.entry(
                    "lsp.diagnostics", List.of("server", "step", "files", "errors", "warnings", "outcome", "waitedMs")),
            Map.entry("code.applied", List.of("op", "server", "files", "edits", "unchanged", "title")),
            Map.entry("code.refused", List.of("op", "server", "via", "reason")),
            Map.entry("code.command", List.of("server", "command", "outcome", "applyEdits", "durationMs", "error")),
            Map.entry("command.shadowed", List.of("name", "file", "from")),
            Map.entry("statusline.ready", List.of("from", "items")),
            Map.entry("statusline.failed", List.of("reason", "error")),
            Map.entry("command.ran", List.of("name", "kind", "outcome", "error")),
            Map.entry("command.changed", List.of("name", "scope", "kind", "change")),
            Map.entry("agent.changed", List.of("name", "scope", "change")),
            Map.entry("subagent.continued", List.of("background", "message")),
            Map.entry("subagent.closed", List.of("by", "reason")),
            Map.entry("files.mount_changed", List.of("change", "path", "scope", "by")),
            Map.entry("function.changed", List.of("name", "scope", "change")),
            Map.entry("skill.loaded", List.of("name", "scope", "file")),
            Map.entry("skill.changed", List.of("name", "scope", "change")),
            Map.entry("permission.mode", List.of("mode", "before", "by")),
            Map.entry("hook.ran", List.of("hook", "event", "outcome", "reason")),
            Map.entry("hook.proposed", List.of("rule", "hookable", "name", "scope", "path", "cases", "reason")),
            Map.entry("hook.tested", List.of("name", "passed", "failed", "error")),
            Map.entry("hook.saved", List.of("name", "scope", "path")),
            Map.entry("hook.declined", List.of("by", "reason", "rule")),
            Map.entry("subagent.waiting", List.of("summary")),
            Map.entry("subagent.wait_ended", List.of("outcome")),
            Map.entry("question.waiting", List.of("summary")),
            Map.entry("folder.deleted", List.of("path", "files", "bytes")),
            Map.entry("tools.updates", List.of("missing", "differ")),
            Map.entry("instructions.loaded", List.of("profile", "folder", "files", "missing", "refused")),
            Map.entry("instructions.changed", List.of("profile", "before", "listed", "files", "missing", "refused")),
            Map.entry("conversation.cleared", List.of("messages", "clearedThrough")),
            Map.entry("checkpoints.pruned", List.of("sessions", "bytes", "days")),
            Map.entry("question.wait_ended", List.of("api", "outcome")),
            Map.entry("web.control", List.of("action", "outcome")),
            Map.entry("ui.theme", List.of("theme", "before")),
            Map.entry("subagent.completed", List.of("stopReason", "steps", "durationMs", "error")),
            Map.entry("context.compacted", List.of("by", "reason", "tokensBefore", "tokensAfter", "messagesAfter")),
            Map.entry(
                    "context.compact_failed",
                    List.of("by", "error", "stopReason", "outputTokens", "thinkingChars", "attempts")),
            Map.entry("model.context_window", List.of("profile", "window", "from", "server", "reported", "set")),
            Map.entry("prompt.attached", List.of("files", "skipped", "chars")),
            Map.entry(
                    "review.verdict", List.of("api", "confidence", "outcome", "durationMs", "waitedMs", "inputChars")),
            Map.entry("review.failed", List.of("api", "error", "outcome", "durationMs", "waitedMs", "inputChars")),
            Map.entry("review.check", List.of("api", "check", "outcome")),
            Map.entry("review.skipped", List.of("api", "reason")),
            Map.entry("git.credentials_needed", List.of("op", "target", "key", "secret", "refused")),
            Map.entry("turn.started", List.of("prompt")),
            Map.entry("turn.completed", List.of("steps", "stopReason", "contextTokens", "error")),
            Map.entry("model.request", List.of("profile", "model", "attempt", "messages", "cacheTtl")),
            Map.entry("model.response", List.of("status", "attempt", "durationMs", "requestId")),
            Map.entry(
                    "model.completed",
                    List.of(
                            "stopReason",
                            "inputTokens",
                            "outputTokens",
                            "cacheReadTokens",
                            "cacheWriteTokens",
                            "cacheWrite1hTokens",
                            "cacheTtl",
                            "costUsd",
                            "priceTier",
                            "answeredBy",
                            "text")),
            Map.entry("model.error", List.of("message")),
            Map.entry("model.retry", List.of("reason", "attempt", "attempts", "waitMs")),
            Map.entry("cost.limit_reached", List.of("reason", "costUsd", "limitUsd", "from")),
            Map.entry("loop.code", List.of("step", "lines", "fence")),
            Map.entry("loop.nudged", List.of("reason", "attempt")),
            Map.entry("loop.result", List.of("step", "status", "limit", "error")),
            Map.entry("api.call", List.of("api", "status", "summary")),
            Map.entry("permission.asked", List.of("api", "kind", "summary")),
            Map.entry("permission.decided", List.of("api", "allowed", "reason", "summary", "by")),
            Map.entry("permission.rule_added", List.of("kind", "path", "op")),
            Map.entry("process.started", List.of("process", "executable", "args", "serves")),
            Map.entry(
                    "process.completed",
                    List.of("process", "executable", "exitCode", "durationMs", "timedOut", "stopped")),
            Map.entry("process.refused", List.of("executable", "reason")),
            Map.entry("process.retried", List.of("executable", "attempt", "reason")),
            Map.entry("process.unlisted", List.of("executable", "paths", "setting")),
            Map.entry("file.changed", List.of("path")),
            Map.entry("checkpoint.restored", List.of("files", "turns")),
            Map.entry("network.allowed", List.of("host", "port", "reason")),
            Map.entry("network.blocked", List.of("host", "port", "reason")),
            Map.entry("network.asked", List.of("host", "port", "reason")),
            Map.entry("network.refused", List.of("status", "request", "reason", "hosts", "caller")),
            Map.entry("network.failed", List.of("host", "port", "reason")),
            Map.entry("http.request", List.of("method", "url")),
            Map.entry("http.response", List.of("method", "url", "status", "durationMs")),
            Map.entry("sandbox.run_started", List.of("profile")),
            Map.entry("sandbox.run_completed", List.of("status", "durationMs")),
            Map.entry("sandbox.limit_exceeded", List.of("limit", "message")),
            Map.entry("sandbox.os", List.of("mechanism", "available", "reason")));

    private static final String DIM = "\u001b[2m";
    private static final String CYAN = "\u001b[36m";
    private static final String RED = "\u001b[31m";

    private final ZoneId zone;
    private final boolean full;
    private LocalDate day;
    /** Spec 072: dim time and turn, a cyan agent, the rest in the terminal's own color. */
    private boolean color;

    LogFormat(ZoneId zone, boolean full) {
        this.zone = zone;
        this.full = full;
    }

    /** Spec 072: colors on or off (the TUI's {@code /agents NAME}); off by default, so piped output stays plain. */
    LogFormat colored(boolean on) {
        color = on;
        return this;
    }

    private String paint(String code, String text) {
        return color ? code + text + "\u001b[0m" : text;
    }

    /** A date line when the day changes, then {@code HH:mm:ss  t1  type  fields}. */
    String line(JsonNode e) {
        StringBuilder b = new StringBuilder();
        Instant ts = null;
        try {
            ts = Instant.parse(e.path("ts").asText());
        } catch (RuntimeException ignored) {
            // A line without a time still prints.
        }
        if (ts != null) {
            LocalDate d = ts.atZone(zone).toLocalDate();
            if (!d.equals(day)) {
                day = d;
                b.append(paint(DIM, "── " + d + " ──")).append("\n");
            }
        }
        String type = e.path("type").asText("?");
        b.append(paint(
                DIM,
                (ts != null ? TIME.format(ts.atZone(zone)) : "--:--:--") + "  t"
                        + e.path("turn").asInt()));
        String agent = e.path("agent").asText("main");
        if (!agent.equals("main")) {
            b.append(" ").append(paint(CYAN, "[" + TerminalSafe.escape(agent) + "]"));
        }
        b.append("  ").append(failed(type, e) ? paint(RED, TerminalSafe.escape(type)) : TerminalSafe.escape(type));
        String body = fields(type, e);
        if (!body.isEmpty()) {
            b.append("  ").append(body);
        }
        return b.toString();
    }

    /**
     * Spec 073: whether an event reports a failure, shown in red: a type ending in {@code .error}, {@code _failed} or
     * {@code .blocked}; a {@code status} of error, denied or blocked; an {@code outcome} of deny, block, error or timeout; a
     * {@code stopReason} of error; or a permission decision that refused.
     */
    static boolean failed(String type, JsonNode body) {
        if (type.endsWith(".error")
                || type.endsWith("_failed")
                || type.endsWith(".failed")
                || type.endsWith(".blocked")) {
            return true;
        }
        String status = body.path("status").asText("");
        String outcome = body.path("outcome").asText("");
        return status.equals("error")
                || status.equals("denied")
                || status.equals("blocked")
                || outcome.equals("deny")
                || outcome.equals("block")
                || outcome.equals("error")
                || outcome.equals("timeout")
                || body.path("stopReason").asText("").equals("error")
                || type.equals("permission.decided")
                        && body.has("allowed")
                        && !body.path("allowed").asBoolean(true)
                || type.equals("git.credentials_needed");
    }

    private String fields(String type, JsonNode e) {
        var body = Json.object();
        e.properties().forEach(f -> {
            if (!Event.ENVELOPE.contains(f.getKey())) {
                body.set(f.getKey(), f.getValue());
            }
        });
        List<String> names = full ? null : FIELDS.get(type);
        if (names == null) {
            if (body.isEmpty()) {
                return "";
            }
            String all = Json.write(body);
            return TerminalSafe.escape(full ? all : cut(all, CUT * 2));
        }
        StringBuilder b = new StringBuilder();
        for (String n : names) {
            JsonNode v = body.get(n);
            if (v == null || v.isNull()) {
                continue;
            }
            if (!b.isEmpty()) {
                b.append(' ');
            }
            b.append(n).append('=').append(TerminalSafe.escape(cut(v.isTextual() ? v.asText() : Json.write(v), CUT)));
        }
        return b.toString();
    }

    static String cut(String s, int max) {
        return s.length() <= max ? s : s.substring(0, max) + "…";
    }

    /** Types that count as errors in the session list. */
    static boolean error(JsonNode e) {
        String t = e.path("type").asText();
        return ERRORS.contains(t)
                || t.equals("turn.completed") && e.path("stopReason").asText().equals("error");
    }

    private static final Set<String> ERRORS = Set.of("model.error", "session.crashed");
}
