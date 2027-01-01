// Known host event types and the body fields each must carry. Guests may emit only agent.* and custom.*, a plugin only its own.
import type { Fields } from "./json.ts";

/** An event was rejected: too large, not JSON, an unknown or forbidden type, or a missing field. */
export class EventError extends Error {}

/** Maximum size of a guest event as received, in bytes of UTF-8 (D-006). */
export const MAX_GUEST_EVENT_BYTES = 64 * 1024;

/** Every host type and its required fields; contracts/events/events.schema.json lists the same. */
export const HOST_TYPES = {
  "session.started": ["workspace"],
  "session.crashed": ["exception", "report"],
  "session.model_changed": ["profile", "provider", "model"],
  "project.trusted": ["trusted"],
  "checkpoint.saved": ["path"],
  "checkpoint.restored": ["files", "turns"],
  "file.changed": ["path", "diff"],
  "folder.deleted": ["path", "files", "bytes"],
  "tools.updates": ["missing", "differ"],
  // Spec 258: how much the user's files of protected files say, at the start and at each reload.
  "files.protected": ["by", "path", "patterns", "projectPath", "projectPatterns"],
  "conversation.cleared": ["messages", "clearedThrough"],
  "checkpoints.pruned": ["sessions", "bytes", "days"],
  "settings.ignored": ["keys"],
  // Spec 193 (review F4): secrets too short to redact, by name only, once at start.
  "secrets.short": ["names", "minLength"],
  // Spec 144: the project's instruction files in the system prompt, at start and when a profile switch changes them.
  "instructions.loaded": ["listed", "files", "missing", "refused"],
  "instructions.changed": ["profile", "before", "listed", "files", "missing", "refused"],
  "api.call": ["api", "status"],
  "github.pr_created": ["repository", "number", "url", "base", "head"],
  // Spec 172: a pull or merge request opened on any other host (GitHub Enterprise Server, GitLab, Gitea, Forgejo).
  "git.pr_created": ["provider", "host", "repository", "number", "url", "base", "head"],
  // Spec 200: pull requests listed and viewed on any host.
  "git.pr_listed": ["provider", "host", "repository", "count", "truncated"],
  "git.pr_viewed": ["provider", "host", "repository", "number", "state", "checks", "review"],
  // Spec 134: a git or GitHub call needed a token it didn't have, or had one refused; keys and secret names only.
  "git.credentials_needed": ["op", "refused", "notice"],
  "permission.decided": ["api", "kind", "allowed"],
  "permission.asked": ["api", "kind", "summary"],
  "permission.rule_added": ["kind"],
  "process.started": ["executable", "args"],
  "process.completed": ["executable", "exitCode", "durationMs", "output"],
  "process.refused": ["executable", "path", "reason"],
  "process.retried": ["executable", "attempt", "attempts", "reason"],
  // Spec 197: a failed run named paths its child's root (Linux) didn't hold.
  "process.unlisted": ["executable", "paths", "setting"],
  "http.request": ["method", "url"],
  "http.response": ["method", "url", "status", "durationMs"],
  "sandbox.run_started": ["profile"],
  "sandbox.run_completed": ["status", "durationMs"],
  "sandbox.limit_exceeded": ["limit", "message"],
  "sandbox.watchdog": ["step"],
  "sandbox.memory_protection": ["available"],
  "model.request": ["provider", "model"],
  "model.delta": ["text"],
  "model.thinking_delta": ["text"],
  "model.response": ["provider", "model", "attempt", "status", "durationMs"],
  "model.completed": ["provider", "model", "stopReason"],
  "model.context_window": ["profile", "model", "window", "from"],
  "model.error": ["provider", "message"],
  // Spec 214 (D-252): a headless run's --max-cost reached, or a request it couldn't price.
  "cost.limit_reached": ["limitUsd", "costUsd", "reason"],
  // Spec 223: a headless run's --max-time is up, but for the time that its ending takes.
  "time.limit_reached": ["limitMs", "elapsedMs"],
  "model.retry": ["provider", "model", "attempt", "attempts", "waitMs", "reason"],
  "subagent.started": ["task", "customAgent", "maxSteps", "background"],
  "subagent.completed": ["stopReason", "steps", "durationMs"],
  "subagent.delivered": ["agents"],
  "subagent.waiting": ["api", "summary"],
  "subagent.wait_ended": ["outcome"],
  "question.waiting": ["api", "summary"],
  "dictation.started": [],
  "dictation.completed": ["audioSeconds", "chars", "durationMs"],
  "dictation.failed": ["reason"],
  "question.wait_ended": ["api", "outcome"],
  "web.control": ["action", "outcome"],
  "ui.theme": ["theme", "before"],
  "mcp.connected": ["server", "transport", "tools"],
  // Spec 175: /extensions reload stopped a server taken out of the settings or changed there.
  "mcp.stopped": ["server", "reason"],
  "mcp.called": ["server", "tool", "isError"],
  "context.compacted": ["by", "tokensBefore", "tokensAfter", "messagesBefore", "messagesAfter"],
  "context.compact_failed": ["by", "error"],
  "context.let_go": ["results", "tokensBefore", "tokensAfter", "reason"],
  "prompt.attached": ["files", "skipped", "chars"],
  "review.verdict": ["api", "kind", "confidence", "outcome", "durationMs", "inputChars"],
  "review.failed": ["api", "kind", "error", "outcome", "durationMs", "inputChars"],
  "review.check": ["api", "kind", "check", "outcome"],
  "review.skipped": ["api", "kind", "reason"],
  "reviewer.ready": ["url", "model"],
  "reviewer.toggled": ["on", "by", "checks"],
  "reviewer.helper.started": ["model", "kernel", "loadMs", "rssMb"],
  "reviewer.helper.failed": ["error"],
  "reviewer.helper.restarted": ["reason"],
  "reviewer.helper.calibrated": ["inputBudgetChars", "reached", "targetMs"],
  "reviewer.helper.stopped": ["reason"],
  "model.download.started": ["model", "url", "bytes"],
  "model.download.completed": ["model", "path", "bytes", "sha256", "durationMs"],
  "model.download.failed": ["model", "error"],
  "model.removed": ["model", "path"],
  // Spec 218 (D-253): jharness update.
  "update.checked": ["current", "latest", "key"],
  "update.downloaded": ["file", "bytes", "sha256"],
  "update.installed": ["from", "to", "path"],
  "update.rolled_back": ["from", "path"],
  "update.refused": ["reason"],
  "network.rule_added": ["file", "line", "reason"],
  "todo.updated": ["items", "by"],
  "plan.mode": ["plan", "mode"],
  "permission.mode": ["mode", "before", "by"],
  "command.changed": ["name", "scope", "kind", "change"],
  "agent.changed": ["name", "scope", "change"],
  "subagent.continued": ["message", "background"],
  "subagent.closed": ["by", "reason"],
  "files.mount_changed": ["path", "scope", "change", "by"],
  "function.changed": ["name", "scope", "change"],
  "skill.loaded": ["name", "scope"],
  "skill.changed": ["name", "scope", "change"],
  "plan.proposed": ["plan"],
  "plan.decided": ["approved"],
  "commands.loaded": ["commands"],
  "command.shadowed": ["name", "file", "from"],
  "statusline.ready": ["from", "items"],
  "statusline.failed": ["reason", "error"],
  // Spec 175: /extensions reload read ~/.jharness/statusline.js again.
  "statusline.reloaded": ["from"],
  "session.resumed": ["from", "fork", "turns", "messages"],
  "session.state_failed": ["error"],
  "session.log_notice": ["notice"],
  "command.ran": ["name", "from", "kind", "outcome"],
  "hooks.loaded": ["hooks"],
  "hook.ran": ["hook", "event", "outcome"],
  // Spec 164: checks after edits and before done.
  "check.started": ["check", "when", "tool"],
  "check.finished": ["check", "when", "tool", "outcome", "exitCode", "timedOut", "durationMs", "summary"],
  "checks.still_failing": ["checks", "tries"],
  "checks.toggled": ["on", "by"],
  // Spec 167 (D-203): /hook-from-rule's steps: the model's draft, its test, then saved or not.
  "hook.proposed": ["rule", "scope", "hookable"],
  "hook.tested": ["name", "passed", "failed", "cases"],
  "hook.saved": ["name", "scope", "path"],
  "hook.declined": ["rule", "by", "reason"],
  // Spec 166: language servers and the diagnostics they give after a step.
  "lsp.started": ["server", "command", "root", "durationMs"],
  "lsp.stopped": ["server", "root", "reason", "message", "restarting", "disabled", "durationMs"],
  "lsp.diagnostics": ["server", "root", "step", "files", "errors", "warnings", "shown", "waitedMs", "outcome"],
  "lsp.toggled": ["on", "by"],
  // Spec 180: api.code's edits through the language servers, edits refused, and server commands.
  "code.applied": ["op", "server", "title", "files", "edits"],
  "code.refused": ["op", "server", "via", "reason"],
  "code.command": ["server", "command", "title", "applyEdits", "outcome", "durationMs"],
  "tools.loaded": ["tools", "projectTools"],
  "tools.project_ignored": ["tools", "reason"],
  "turn.started": ["prompt"],
  "turn.completed": ["steps", "stopReason"],
  "loop.code": ["step", "lines"],
  "loop.nudged": ["reason"],
  "loop.result": ["step", "status"],
  "network.allowed": ["host", "port", "reason"],
  "network.blocked": ["host", "port", "reason"],
  "network.asked": ["host", "port", "reason"],
  // Spec 185 (D-221): requests the proxy turned away before its rules, and allowed ones that failed upstream.
  "network.refused": ["status", "reason"],
  "network.failed": ["host", "port", "reason"],
  "sandbox.os": ["mechanism", "available"],
  // Spec 247: what limits the memory here, and what was ended as it ran short.
  "memory.limit": ["limitBytes", "heapBytes", "cgroup"],
  "memory.stopped": ["what", "reason", "heldBytes", "usedBytes", "limitBytes"],
  // Spec 128 (D-167): plugins.
  "plugins.loaded": ["plugins", "errors"],
  "plugins.ran": ["plugin", "entry", "events", "calls", "durationMs", "outcome"],
  "plugins.failed": ["plugin", "entry", "reason", "error"],
  "plugins.display": ["plugin", "line", "badge", "rows", "actions"],
  "plugins.action": ["plugin", "action", "kind", "by", "outcome"],
  "plugins.toggled": ["plugin", "on", "by", "reason"],
  "plugins.limited": ["plugin", "limit"],
  // Spec 175 (D-211): /plugins reload stops a removed or changed plugin, then says what it did.
  "plugins.saved": ["name", "scope", "change"],
  "plugins.unloaded": ["plugin", "reason", "by"],
  "plugins.reloaded": ["plugins", "errors", "changes", "by"],
  "extensions.reloaded": ["by", "changes", "prompt"],
  // Spec 137 (D-172): the git branch.
  "git.branch": ["branch", "detached", "before"],
} as const satisfies Record<string, readonly string[]>;
export type HostType = keyof typeof HOST_TYPES;

/** Fields that are doubles in the original, which writes a whole one as 1.0. */
export const DOUBLES: ReadonlySet<string> = new Set(["costUsd", "limitUsd", "audioSeconds", "confidence", "askBelow", "denyBelow"]);

/** agent.* or custom.* with a non-empty name of letters, digits, '.', '_' or '-'. */
export const isGuestType = (type: string): boolean => /^(agent|custom)\.[A-Za-z0-9_.-]+$/.test(type);
/**
 * Spec 128: a type that a plugin may emit: plugin.PLUGIN. and a non-empty name that doesn't start with '.'. Nothing else, so a
 * plugin can't emit agent, permission, process or another plugin's events.
 */
export const isPluginType = (plugin: string, type: string): boolean =>
  /^[a-z0-9][a-z0-9-]{0,39}$/.test(plugin) && type.startsWith(`plugin.${plugin}.`) && /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(type.slice(plugin.length + 8));

/** Throws if a host event of this type lacks a required field. */
export function checkHost(type: string, body: Fields): void {
  if (!Object.hasOwn(HOST_TYPES, type)) throw new EventError("unknown host event type " + type);
  for (const f of HOST_TYPES[type as HostType]) if (!Object.hasOwn(body, f)) throw new EventError(`${type} is missing field ${f}`);
}
