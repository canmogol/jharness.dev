package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.CheckSettings;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.sandbox.RunResult;
import java.nio.file.FileSystems;
import java.nio.file.Path;
import java.nio.file.PathMatcher;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.regex.Pattern;

/**
 * Spec 164 (D-200): the {@code checks} setting at work. It follows the session's file changes per agent, and runs the
 * {@code afterEdit} checks after a step that changed files and the {@code beforeDone} checks when a turn would end. Each
 * check is one {@code api.tool} call run in the agent's own isolate, so the gate, the reviewer, hooks, the OS sandbox and
 * the timeouts apply as to any call the agent makes. The text it returns goes to the model.
 */
final class Checks {

    /** Lines that look like a failure: put first when output is cut. */
    static final Pattern FAILING = Pattern.compile(
            "(?i)\\b(errors?|fail(ed|ure|ures|ing)?|fatal|panic(ked)?|exception)\\b|\\[ERROR]|\\bFAIL\\b"
                    + "|✗|✘|^\\s*\\S+\\.[A-Za-z0-9]+:\\d+(:\\d+)?\\b");

    static final int LINE_CHARS = 500;
    static final String AFTER_EDIT_HEAD = "JHarness ran these checks after this step (checks.afterEdit):\n";
    static final String BEFORE_DONE_HEAD =
            "Before you finish, JHarness ran these checks (checks.beforeDone), and at least one failed. "
                    + "Fix what they report, or say why you can't, then finish again";

    /** Runs code in the agent's isolate; the agent loop passes its own. */
    interface Runner {
        RunResult run(String code);
    }

    /** One check's outcome. */
    record Result(
            String when,
            String label,
            String outcome,
            int exitCode,
            boolean timedOut,
            long durationMs,
            String summary,
            String output,
            String agent,
            java.time.Instant at) {

        boolean failed() {
            return outcome.equals("failed");
        }
    }

    /** What {@code beforeDone} found: the text for the model when one failed, and the failing checks' labels. */
    record Done(boolean ran, List<String> failing, String text) {
        boolean failed() {
            return !failing.isEmpty();
        }
    }

    private final CheckSettings settings;
    private final EventBus bus;
    /** The main agent's counter, for the switch's event. */
    private final java.util.function.Supplier<dev.jharness.events.Origin> origin;

    private volatile boolean on = true;
    /** Paths changed since the agent's step began, per bucket. */
    private final Map<String, Set<String>> stepChanges = new LinkedHashMap<>();
    /** Buckets with changes since their {@code beforeDone} checks last ran. */
    private final Set<String> dirty = new LinkedHashSet<>();

    private final Map<String, Result> last = new LinkedHashMap<>();

    Checks(CheckSettings settings, EventBus bus, java.util.function.Supplier<dev.jharness.events.Origin> origin) {
        this.settings = settings;
        this.bus = bus;
        this.origin = origin;
        bus.subscribe(this::onEvent);
    }

    CheckSettings settings() {
        return settings;
    }

    /** {@code /checks on|off}: for this session. */
    void turn(boolean value, String by) {
        on = value;
        bus.publish(
                origin.get(), "checks.toggled", Json.object().put("on", value).put("by", by));
    }

    /** Whether an agent runs checks: main always, a subagent only with {@code checks.subagents}. */
    boolean runsFor(String agent) {
        return agent.equals("main") || settings.subagents();
    }

    /** Where an agent's changes count: its own when it runs checks itself, else main's, whose checks then cover them. */
    private String bucket(String agent) {
        return runsFor(agent) ? agent : "main";
    }

    private static boolean tracked(String agent) {
        return !agent.startsWith("hook-") && !agent.startsWith("plugin-") && !agent.equals("dictation");
    }

    private void onEvent(Event e) {
        if (!(e.type().equals("file.changed") || e.type().equals("folder.deleted")) || !tracked(e.agent())) {
            return;
        }
        String path = e.body().path("path").asText("");
        if (path.isEmpty()) {
            return;
        }
        synchronized (this) {
            String b = bucket(e.agent());
            stepChanges.computeIfAbsent(b, k -> new LinkedHashSet<>()).add(path);
            dirty.add(b);
        }
    }

    /** Called before a step's code runs: its changes start from nothing. */
    synchronized void beginStep(String agent) {
        stepChanges.remove(bucket(agent));
    }

    synchronized List<String> stepChanged(String agent) {
        return List.copyOf(stepChanges.getOrDefault(bucket(agent), Set.of()));
    }

    synchronized boolean dirty(String agent) {
        return dirty.contains(bucket(agent));
    }

    /**
     * After a step: the {@code afterEdit} checks whose globs match a path the step changed, each once. Returns the text to
     * add to the step's result, or "" when none ran.
     */
    String afterStep(
            String agent, int step, TurnCounter turns, Runner run, java.util.function.BooleanSupplier stopped) {
        if (!on || !runsFor(agent) || settings.afterEdit().isEmpty()) {
            return "";
        }
        List<String> changed;
        synchronized (this) {
            Set<String> s = stepChanges.remove(bucket(agent));
            changed = s == null ? List.of() : List.copyOf(s);
        }
        if (changed.isEmpty()) {
            return "";
        }
        StringBuilder sb = new StringBuilder();
        for (CheckSettings.Check c : settings.afterEdit()) {
            if (!matches(c.paths(), changed)) {
                continue;
            }
            if (stopped.getAsBoolean()) {
                break;
            }
            sb.append(line(runOne(c, "afterEdit", step, agent, turns, run)));
        }
        return sb.isEmpty() ? "" : "\n\n" + AFTER_EDIT_HEAD + sb.toString().stripTrailing();
    }

    /** Spec 164 on spec 166's seam: one loop's afterEdit checks, run with {@code run} in that loop's isolate. */
    AgentLoop.StepFeedback feedback(TurnCounter turns, Runner run) {
        return new AgentLoop.StepFeedback() {
            @Override
            public void beginStep(String agent) {
                Checks.this.beginStep(agent);
            }

            @Override
            public String afterStep(dev.jharness.events.Origin who, int step, java.util.function.BooleanSupplier stop) {
                return Checks.this.afterStep(turns.agent(), step, turns, run, stop);
            }
        };
    }

    /**
     * When a turn would end done: every {@code beforeDone} check, if the agent's files changed since they last ran or
     * {@code again} (an earlier run in this turn failed).
     *
     * @param tries how many times this turn already went on for them
     */
    Done beforeDone(
            String agent,
            TurnCounter turns,
            Runner run,
            boolean again,
            int tries,
            java.util.function.BooleanSupplier stopped) {
        if (!on || !runsFor(agent) || settings.beforeDone().isEmpty()) {
            return new Done(false, List.of(), "");
        }
        synchronized (this) {
            if (!dirty.remove(bucket(agent)) && !again) {
                return new Done(false, List.of(), "");
            }
        }
        List<String> failing = new ArrayList<>();
        StringBuilder sb = new StringBuilder();
        for (CheckSettings.Check c : settings.beforeDone()) {
            if (stopped.getAsBoolean()) {
                break;
            }
            Result r = runOne(c, "beforeDone", 0, agent, turns, run);
            if (r.failed()) {
                failing.add(r.label());
            }
            sb.append(line(r));
        }
        String text = BEFORE_DONE_HEAD + " (" + (tries + 1) + " of " + settings.maxContinues() + "):\n"
                + sb.toString().stripTrailing();
        return new Done(true, List.copyOf(failing), text);
    }

    /** The turn ends with checks still failing: the user is told. */
    void stillFailing(TurnCounter turns, List<String> failing, int tries) {
        var names = Json.array();
        failing.forEach(names::add);
        var ev = Json.object().put("tries", tries);
        ev.set("checks", names);
        bus.publish(turns.get(), "checks.still_failing", ev);
    }

    private Result runOne(CheckSettings.Check c, String when, int step, String agent, TurnCounter turns, Runner run) {
        var started = Json.object().put("check", c.label()).put("when", when).put("tool", c.tool());
        if (step > 0) {
            started.put("step", step);
        }
        bus.publish(turns.get(), "check.started", started);
        long t0 = System.nanoTime();
        RunResult rr = run.run(code(c));
        long ms = (System.nanoTime() - t0) / 1_000_000;
        Result r = result(c, when, rr, ms, agent);
        var done = Json.object()
                .put("check", c.label())
                .put("when", when)
                .put("tool", c.tool())
                .put("outcome", r.outcome())
                .put("exitCode", r.exitCode())
                .put("timedOut", r.timedOut())
                .put("durationMs", r.durationMs())
                .put("summary", r.summary());
        if (step > 0) {
            done.put("step", step);
        }
        bus.publish(turns.get(), "check.finished", done);
        synchronized (this) {
            last.put(when + "\u0000" + c.label(), r);
        }
        return r;
    }

    /** The code a check runs: one {@code api.tool} call; the name and the request are JSON literals, nothing else is put in. */
    static String code(CheckSettings.Check c) {
        return "(function () { try { return JSON.stringify({ok: true, result: JSON.parse(api.tool("
                + Json.write(Json.MAPPER.getNodeFactory().textNode(c.tool())) + ", " + c.requestJson()
                + "))}); } catch (e) { return JSON.stringify({ok: false, error: String(e && e.message || e)}); } })()";
    }

    static Result result(CheckSettings.Check c, String when, RunResult rr, long ms, String agent) {
        java.time.Instant now = java.time.Instant.now();
        if (!rr.ok() || rr.value() == null) {
            String err =
                    rr.error() != null ? rr.error() : rr.status() + (rr.limit() != null ? " (" + rr.limit() + ")" : "");
            return new Result(when, c.label(), "error", -1, false, ms, cut(err, 300), "", agent, now);
        }
        JsonNode v;
        try {
            v = Json.parse(rr.value());
        } catch (RuntimeException e) {
            return new Result(
                    when, c.label(), "error", -1, false, ms, "the check's result didn't parse", "", agent, now);
        }
        if (!v.path("ok").asBoolean(false)) {
            return new Result(
                    when,
                    c.label(),
                    "error",
                    -1,
                    false,
                    ms,
                    cut(v.path("error").asText("it failed"), 300),
                    "",
                    agent,
                    now);
        }
        JsonNode res = v.path("result");
        int exit = res.path("exitCode").asInt(-1);
        boolean timedOut = res.path("timedOut").asBoolean(false);
        long took = res.has("durationMs") ? res.path("durationMs").asLong() : ms;
        String output = res.path("output").asText("");
        boolean passed = exit == 0 && !timedOut;
        return new Result(
                when,
                c.label(),
                passed ? "passed" : "failed",
                exit,
                timedOut,
                took,
                passed ? "" : summary(output),
                output,
                agent,
                now);
    }

    /** The first line that looks like a failure, else the last line that isn't blank. */
    static String summary(String output) {
        String lastLine = "";
        for (String l : output.split("\n")) {
            String s = l.strip();
            if (s.isEmpty()) {
                continue;
            }
            if (FAILING.matcher(s).find()) {
                return cut(s, 200);
            }
            lastLine = s;
        }
        return cut(lastLine, 200);
    }

    private String line(Result r) {
        String time = seconds(r.durationMs());
        return switch (r.outcome()) {
            case "passed" -> "- " + r.label() + ": passed (" + time + ")\n";
            case "failed" ->
                "- " + r.label() + ": FAILED (" + (r.timedOut() ? "timed out" : "exit " + r.exitCode()) + ", " + time
                        + ")\n" + indent(trim(r.output(), settings.outputChars())) + "\n";
            default -> "- " + r.label() + ": could not run: " + r.summary() + "\n";
        };
    }

    static String seconds(long ms) {
        return String.format(java.util.Locale.ROOT, "%.1f s", ms / 1000.0);
    }

    private static String indent(String text) {
        if (text.isEmpty()) {
            return "  (no output)";
        }
        return "  " + text.replace("\n", "\n  ");
    }

    /**
     * Output that fits in {@code cap} characters as it is; else the lines that look like failures, up to half the cap,
     * then the last lines up to the cap, with how much was left out.
     */
    static String trim(String output, int cap) {
        String out = output.strip();
        if (out.length() <= cap) {
            return out;
        }
        String[] lines = out.split("\n", -1);
        StringBuilder fail = new StringBuilder();
        Set<String> seen = new java.util.HashSet<>();
        for (String l : lines) {
            String s = cut(l.stripTrailing(), LINE_CHARS);
            if (!FAILING.matcher(s).find() || !seen.add(s)) {
                continue;
            }
            if (fail.length() + s.length() + 1 > cap / 2) {
                break;
            }
            fail.append(s).append('\n');
        }
        int room = cap - fail.length();
        List<String> tail = new ArrayList<>();
        int used = 0;
        for (int i = lines.length - 1; i >= 0; i--) {
            String s = cut(lines[i].stripTrailing(), LINE_CHARS);
            if (used + s.length() + 1 > room) {
                if (tail.isEmpty()) {
                    tail.add(s.substring(Math.max(0, s.length() - room)));
                    used = room;
                }
                break;
            }
            tail.addFirst(s);
            used += s.length() + 1;
        }
        int shown = fail.length() + used;
        StringBuilder sb = new StringBuilder();
        if (!fail.isEmpty()) {
            sb.append("Failing lines:\n").append(fail);
        }
        sb.append("Last lines:\n").append(String.join("\n", tail));
        sb.append("\n[")
                .append(String.format(java.util.Locale.ROOT, "%,d", Math.max(0, out.length() - shown)))
                .append(" characters left out]");
        return sb.toString();
    }

    /**
     * Whether a changed path matches one of the globs (none: every path). A glob without '/' matches the file name at any
     * depth; one with '/' the path from the workspace root; {@code **}{@code /} at its start also matches at the root.
     */
    static boolean matches(List<String> globs, List<String> changed) {
        if (globs.isEmpty()) {
            return true;
        }
        List<Function<Path, Boolean>> ms = new ArrayList<>();
        for (String g : globs) {
            PathMatcher m = FileSystems.getDefault().getPathMatcher("glob:" + g);
            if (!g.contains("/")) {
                ms.add(p -> p.getFileName() != null && m.matches(p.getFileName()));
            } else {
                ms.add(m::matches);
                if (g.startsWith("**/")) {
                    PathMatcher root = FileSystems.getDefault().getPathMatcher("glob:" + g.substring(3));
                    ms.add(root::matches);
                }
            }
        }
        for (String c : changed) {
            Path p = Path.of(c);
            for (var m : ms) {
                if (m.apply(p)) {
                    return true;
                }
            }
        }
        return false;
    }

    private static String cut(String s, int max) {
        return s.length() <= max ? s : s.substring(0, max) + "…";
    }

    /** For {@code /checks}: each configured check, when it runs, and its last result. */
    synchronized List<String> describe() {
        List<String> out = new ArrayList<>();
        out.add("Checks are " + (on ? "on" : "off for this session (/checks on starts them again)") + "; subagents "
                + (settings.subagents() ? "run them too" : "leave them to the main agent")
                + "; a failing beforeDone makes the agent go on up to "
                + settings.maxContinues() + " times a turn.");
        section(out, "After a step that changed files (checks.afterEdit):", settings.afterEdit(), "afterEdit", true);
        section(out, "Before the turn ends (checks.beforeDone):", settings.beforeDone(), "beforeDone", false);
        return out;
    }

    private void section(List<String> out, String head, List<CheckSettings.Check> list, String when, boolean paths) {
        if (list.isEmpty()) {
            return;
        }
        out.add(head);
        for (CheckSettings.Check c : list) {
            Result r = last.get(when + "\u0000" + c.label());
            String status = r == null
                    ? "not run yet"
                    : r.outcome() + " in " + seconds(r.durationMs()) + " at "
                            + java.time.LocalTime.ofInstant(r.at(), java.time.ZoneId.systemDefault())
                                    .withNano(0) + (r.summary().isEmpty() ? "" : ": " + r.summary());
            out.add("  " + c.label() + (paths && !c.paths().isEmpty() ? " (" + String.join(", ", c.paths()) + ")" : "")
                    + " · " + status);
        }
    }
}
