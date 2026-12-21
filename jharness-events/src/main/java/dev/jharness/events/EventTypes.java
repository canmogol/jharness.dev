package dev.jharness.events;

import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Known host event types and the body fields each must carry. Guests may emit only {@code agent.*} and {@code custom.*}. */
public final class EventTypes {

    /** Maximum size of a guest event as received, in bytes of UTF-8 (D-006). */
    public static final int MAX_GUEST_EVENT_BYTES = 64 * 1024;

    private static final Map<String, List<String>> HOST = new LinkedHashMap<>();

    static {
        HOST.put("session.started", List.of("workspace"));
        HOST.put("session.crashed", List.of("exception", "report"));
        HOST.put("session.model_changed", List.of("profile", "provider", "model"));
        HOST.put("project.trusted", List.of("trusted"));
        HOST.put("checkpoint.saved", List.of("path"));
        HOST.put("checkpoint.restored", List.of("files", "turns"));
        HOST.put("file.changed", List.of("path", "diff"));
        HOST.put("folder.deleted", List.of("path", "files", "bytes"));
        HOST.put("tools.updates", List.of("missing", "differ"));
        HOST.put("conversation.cleared", List.of("messages", "clearedThrough"));
        HOST.put("checkpoints.pruned", List.of("sessions", "bytes", "days"));
        HOST.put("settings.ignored", List.of("keys"));
        // Spec 193 (review F4): secrets too short to redact, by name only, once at start.
        HOST.put("secrets.short", List.of("names", "minLength"));
        // Spec 144: the project's instruction files in the system prompt, at start and when a profile switch changes
        // them.
        HOST.put("instructions.loaded", List.of("listed", "files", "missing", "refused"));
        HOST.put("instructions.changed", List.of("profile", "before", "listed", "files", "missing", "refused"));
        HOST.put("api.call", List.of("api", "status"));
        HOST.put("github.pr_created", List.of("repository", "number", "url", "base", "head"));
        // Spec 172: a pull or merge request opened on any other host (GitHub Enterprise Server, GitLab, Gitea,
        // Forgejo).
        HOST.put("git.pr_created", List.of("provider", "host", "repository", "number", "url", "base", "head"));
        // Spec 200: pull requests listed and viewed on any host.
        HOST.put("git.pr_listed", List.of("provider", "host", "repository", "count", "truncated"));
        HOST.put("git.pr_viewed", List.of("provider", "host", "repository", "number", "state", "checks", "review"));
        // Spec 134: a git or GitHub call needed a token it didn't have, or had one refused; keys and secret names only.
        HOST.put("git.credentials_needed", List.of("op", "refused", "notice"));
        HOST.put("permission.decided", List.of("api", "kind", "allowed"));
        HOST.put("permission.asked", List.of("api", "kind", "summary"));
        HOST.put("permission.rule_added", List.of("kind"));
        HOST.put("process.started", List.of("executable", "args"));
        HOST.put("process.completed", List.of("executable", "exitCode", "durationMs", "output"));
        HOST.put("process.refused", List.of("executable", "path", "reason"));
        HOST.put("process.retried", List.of("executable", "attempt", "attempts", "reason"));
        // Spec 197: a failed run named paths its child's root (Linux) didn't hold.
        HOST.put("process.unlisted", List.of("executable", "paths", "setting"));
        HOST.put("http.request", List.of("method", "url"));
        HOST.put("http.response", List.of("method", "url", "status", "durationMs"));
        HOST.put("sandbox.run_started", List.of("profile"));
        HOST.put("sandbox.run_completed", List.of("status", "durationMs"));
        HOST.put("sandbox.limit_exceeded", List.of("limit", "message"));
        HOST.put("sandbox.watchdog", List.of("step"));
        HOST.put("sandbox.memory_protection", List.of("available"));
        HOST.put("model.request", List.of("provider", "model"));
        HOST.put("model.delta", List.of("text"));
        HOST.put("model.thinking_delta", List.of("text"));
        HOST.put("model.response", List.of("provider", "model", "attempt", "status", "durationMs"));
        HOST.put("model.completed", List.of("provider", "model", "stopReason"));
        HOST.put("model.context_window", List.of("profile", "model", "window", "from"));
        HOST.put("model.error", List.of("provider", "message"));
        // Spec 214 (D-252): a headless run's --max-cost reached, or a request it couldn't price.
        HOST.put("cost.limit_reached", List.of("limitUsd", "costUsd", "reason"));
        HOST.put("model.retry", List.of("provider", "model", "attempt", "attempts", "waitMs", "reason"));
        HOST.put("subagent.started", List.of("task", "customAgent", "maxSteps", "background"));
        HOST.put("subagent.completed", List.of("stopReason", "steps", "durationMs"));
        HOST.put("subagent.delivered", List.of("agents"));
        HOST.put("subagent.waiting", List.of("api", "summary"));
        HOST.put("subagent.wait_ended", List.of("outcome"));
        HOST.put("question.waiting", List.of("api", "summary"));
        HOST.put("dictation.started", List.of());
        HOST.put("dictation.completed", List.of("audioSeconds", "chars", "durationMs"));
        HOST.put("dictation.failed", List.of("reason"));
        HOST.put("question.wait_ended", List.of("api", "outcome"));
        HOST.put("web.control", List.of("action", "outcome"));
        HOST.put("ui.theme", List.of("theme", "before"));
        HOST.put("mcp.connected", List.of("server", "transport", "tools"));
        // Spec 175: /extensions reload stopped a server taken out of the settings or changed there.
        HOST.put("mcp.stopped", List.of("server", "reason"));
        HOST.put("mcp.called", List.of("server", "tool", "isError"));
        HOST.put("context.compacted", List.of("by", "tokensBefore", "tokensAfter", "messagesBefore", "messagesAfter"));
        HOST.put("context.compact_failed", List.of("by", "error"));
        HOST.put("prompt.attached", List.of("files", "skipped", "chars"));
        HOST.put("review.verdict", List.of("api", "kind", "confidence", "outcome", "durationMs", "inputChars"));
        HOST.put("review.failed", List.of("api", "kind", "error", "outcome", "durationMs", "inputChars"));
        HOST.put("review.check", List.of("api", "kind", "check", "outcome"));
        HOST.put("review.skipped", List.of("api", "kind", "reason"));
        HOST.put("reviewer.ready", List.of("url", "model"));
        HOST.put("reviewer.helper.started", List.of("model", "kernel", "loadMs", "rssMb"));
        HOST.put("reviewer.helper.failed", List.of("error"));
        HOST.put("reviewer.helper.restarted", List.of("reason"));
        HOST.put("reviewer.helper.calibrated", List.of("inputBudgetChars", "reached", "targetMs"));
        HOST.put("reviewer.helper.stopped", List.of("reason"));
        HOST.put("model.download.started", List.of("model", "url", "bytes"));
        HOST.put("model.download.completed", List.of("model", "path", "bytes", "sha256", "durationMs"));
        HOST.put("model.download.failed", List.of("model", "error"));
        HOST.put("model.removed", List.of("model", "path"));
        HOST.put("network.rule_added", List.of("file", "line", "reason"));
        HOST.put("todo.updated", List.of("items", "by"));
        HOST.put("plan.mode", List.of("plan", "mode"));
        HOST.put("permission.mode", List.of("mode", "before", "by"));
        HOST.put("command.changed", List.of("name", "scope", "kind", "change"));
        HOST.put("agent.changed", List.of("name", "scope", "change"));
        HOST.put("subagent.continued", List.of("message", "background"));
        HOST.put("subagent.closed", List.of("by", "reason"));
        HOST.put("files.mount_changed", List.of("path", "scope", "change", "by"));
        HOST.put("function.changed", List.of("name", "scope", "change"));
        HOST.put("skill.loaded", List.of("name", "scope"));
        HOST.put("skill.changed", List.of("name", "scope", "change"));
        HOST.put("plan.proposed", List.of("plan"));
        HOST.put("plan.decided", List.of("approved"));
        HOST.put("commands.loaded", List.of("commands"));
        HOST.put("command.shadowed", List.of("name", "file", "from"));
        HOST.put("statusline.ready", List.of("from", "items"));
        HOST.put("statusline.failed", List.of("reason", "error"));
        // Spec 175: /extensions reload read ~/.jharness/statusline.js again.
        HOST.put("statusline.reloaded", List.of("from"));
        HOST.put("session.resumed", List.of("from", "fork", "turns", "messages"));
        HOST.put("session.state_failed", List.of("error"));
        HOST.put("session.log_notice", List.of("notice"));
        HOST.put("command.ran", List.of("name", "from", "kind", "outcome"));
        HOST.put("hooks.loaded", List.of("hooks"));
        HOST.put("hook.ran", List.of("hook", "event", "outcome"));
        // Spec 164: checks after edits and before done.
        HOST.put("check.started", List.of("check", "when", "tool"));
        HOST.put(
                "check.finished",
                List.of("check", "when", "tool", "outcome", "exitCode", "timedOut", "durationMs", "summary"));
        HOST.put("checks.still_failing", List.of("checks", "tries"));
        HOST.put("checks.toggled", List.of("on", "by"));
        // Spec 167 (D-203): /hook-from-rule's steps: the model's draft, its test, then saved or not.
        HOST.put("hook.proposed", List.of("rule", "scope", "hookable"));
        HOST.put("hook.tested", List.of("name", "passed", "failed", "cases"));
        HOST.put("hook.saved", List.of("name", "scope", "path"));
        HOST.put("hook.declined", List.of("rule", "by", "reason"));
        // Spec 166: language servers and the diagnostics they give after a step.
        HOST.put("lsp.started", List.of("server", "command", "root", "durationMs"));
        HOST.put("lsp.stopped", List.of("server", "root", "reason", "message", "restarting", "disabled", "durationMs"));
        HOST.put(
                "lsp.diagnostics",
                List.of("server", "root", "step", "files", "errors", "warnings", "shown", "waitedMs", "outcome"));
        HOST.put("lsp.toggled", List.of("on", "by"));
        // Spec 180: api.code's edits through the language servers, edits refused, and server commands.
        HOST.put("code.applied", List.of("op", "server", "title", "files", "edits"));
        HOST.put("code.refused", List.of("op", "server", "via", "reason"));
        HOST.put("code.command", List.of("server", "command", "title", "applyEdits", "outcome", "durationMs"));
        HOST.put("tools.loaded", List.of("tools", "projectTools"));
        HOST.put("tools.project_ignored", List.of("tools", "reason"));
        HOST.put("turn.started", List.of("prompt"));
        HOST.put("turn.completed", List.of("steps", "stopReason"));
        HOST.put("loop.code", List.of("step", "lines"));
        HOST.put("loop.nudged", List.of("reason"));
        HOST.put("loop.result", List.of("step", "status"));
        HOST.put("network.allowed", List.of("host", "port", "reason"));
        HOST.put("network.blocked", List.of("host", "port", "reason"));
        HOST.put("network.asked", List.of("host", "port", "reason"));
        // Spec 185 (D-221): requests the proxy turned away before its rules, and allowed ones that failed upstream.
        HOST.put("network.refused", List.of("status", "reason"));
        HOST.put("network.failed", List.of("host", "port", "reason"));
        HOST.put("sandbox.os", List.of("mechanism", "available"));
        // Spec 128 (D-167): plugins.
        HOST.put("plugins.loaded", List.of("plugins", "errors"));
        HOST.put("plugins.ran", List.of("plugin", "entry", "events", "calls", "durationMs", "outcome"));
        HOST.put("plugins.failed", List.of("plugin", "entry", "reason", "error"));
        HOST.put("plugins.display", List.of("plugin", "line", "badge", "rows", "actions"));
        HOST.put("plugins.action", List.of("plugin", "action", "kind", "by", "outcome"));
        HOST.put("plugins.toggled", List.of("plugin", "on", "by", "reason"));
        HOST.put("plugins.limited", List.of("plugin", "limit"));
        // Spec 175 (D-211): /plugins reload stops a removed or changed plugin, then says what it did.
        HOST.put("plugins.unloaded", List.of("plugin", "reason", "by"));
        HOST.put("plugins.reloaded", List.of("plugins", "errors", "changes", "by"));
        HOST.put("extensions.reloaded", List.of("by", "changes", "prompt"));
        // Spec 137 (D-172): the git branch.
        HOST.put("git.branch", List.of("branch", "detached", "before"));
    }

    private EventTypes() {}

    /** Spec 168: every host type and its required fields, in order, for the event contract's tests. */
    static Map<String, List<String>> hostTypes() {
        return java.util.Collections.unmodifiableMap(HOST);
    }

    /** {@code agent.*} or {@code custom.*} with a non-empty name of letters, digits, '.', '_' or '-'. */
    public static boolean isGuestType(String type) {
        return type != null && type.matches("(agent|custom)\\.[A-Za-z0-9_.-]+");
    }

    /**
     * Spec 128: a type plugin {@code plugin} may emit: {@code plugin.PLUGIN.} and a non-empty name of letters, digits, '.',
     * '_' or '-'. Nothing else, so a plugin can't emit agent, permission, process or another plugin's events.
     */
    public static boolean isPluginType(String plugin, String type) {
        if (plugin == null || type == null || !plugin.matches("[a-z0-9][a-z0-9-]{0,39}")) {
            return false;
        }
        String prefix = "plugin." + plugin + ".";
        return type.startsWith(prefix) && type.substring(prefix.length()).matches("[A-Za-z0-9_-][A-Za-z0-9_.-]*");
    }

    /** Throws if a host event of this type lacks a required field. */
    static void validateHost(String type, ObjectNode body) {
        List<String> required = HOST.get(type);
        if (required == null) {
            throw new EventException("unknown host event type " + type);
        }
        for (String f : required) {
            if (!body.has(f)) {
                throw new EventException(type + " is missing field " + f);
            }
        }
    }
}
