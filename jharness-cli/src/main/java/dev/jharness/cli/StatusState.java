package dev.jharness.cli;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Event;
import dev.jharness.events.Json;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The status line's values (spec 042, D-080), kept on the host from events so a refresh reads only these
 * fields: no lock on the agent loop, no process, no file. {@link #apply} says whether an event changed them.
 */
final class StatusState {

    volatile String profile;
    String provider;
    String model;
    int contextTokens;
    int contextWindow;
    boolean contextEstimated = true;
    int compactAt;
    /** Spec 204: the first price tier's {@code above}, or 0 when the profile's price has no tiers. */
    long priceTier;

    String mode = "ask";
    /** The agent the prompt talks to (spec 067): main, or a subagent after /switch. */
    volatile String agent = "main";
    /** Spec 152: the name {@link #agent} goes by in the line (a named subagent's), or null to show {@link #agent}. */
    volatile String agentLabel;

    boolean plan;
    volatile int turn;
    boolean busy;
    /** Spec 078: when the main turn started, and when its model request went out with no reply yet (0: none waits). */
    long busySince;

    long waitingSince;
    /** The clock for the seconds shown; tests set it. */
    volatile java.util.function.LongSupplier clock = System::currentTimeMillis;

    int cacheRead;
    int cacheWrite;
    int inputTokens;
    long cacheReadTotal;
    /** Every agent's cost so far (spec 049), and whether any request had a price. */
    double cost;

    boolean priced;
    String workspace = "";
    /** Spec 137: the workspace's branch, or the short commit id of a detached HEAD; null outside git. */
    String branch;

    boolean detached;
    /** Spec 137: the most of a branch name the line shows; a longer one ends in "…". */
    static final int BRANCH_MAX = 32;
    /** Background subagents and whether each is held on a question. */
    final Map<String, Boolean> agents = new LinkedHashMap<>();
    /** The main agent's questions held during a background turn (spec 055). */
    int mainHeld;
    /** Spec 068: each agent with a question waiting for an answer, oldest first, and the question's summary. */
    final Map<String, String> waiting = new LinkedHashMap<>();

    /** Updates the values from one event; true when the line may look different. */
    synchronized boolean apply(Event e) {
        var b = e.body();
        boolean main = e.agent().equals("main");
        switch (e.type()) {
            case "turn.started" -> {
                if (!main) {
                    return false;
                }
                turn = e.turn();
                busy = true;
                busySince = clock.getAsLong();
                waitingSince = 0;
            }
            case "turn.completed" -> {
                if (!main) {
                    return false;
                }
                busy = false;
                waitingSince = 0;
                if (b.has("contextTokens")) {
                    contextTokens = b.get("contextTokens").asInt();
                    contextEstimated = false;
                }
                if (b.has("contextWindow")) {
                    contextWindow = b.get("contextWindow").asInt();
                }
            }
            case "model.request" -> {
                // Spec 078: the main agent's request is out; the line says so until the first chunk comes back.
                if (!main || !busy) {
                    return false;
                }
                waitingSince = clock.getAsLong();
            }
            case "model.delta", "model.thinking_delta" -> {
                // Streamed chunks never refresh the line, except the first of a request, which ends the wait.
                if (!main || waitingSince == 0) {
                    return false;
                }
                waitingSince = 0;
            }
            case "model.completed" -> {
                if (main) {
                    waitingSince = 0;
                }
                boolean costed = b.has("costUsd");
                if (costed) {
                    cost += b.get("costUsd").asDouble();
                    priced = true;
                }
                if (!main) {
                    return costed;
                }
                int in = b.path("inputTokens").asInt();
                if (in > 0) {
                    inputTokens = in;
                    contextTokens = in + b.path("outputTokens").asInt();
                    contextEstimated = false;
                }
                cacheRead = b.path("cacheReadTokens").asInt();
                cacheWrite = b.path("cacheWriteTokens").asInt();
                cacheReadTotal += cacheRead;
            }
            case "conversation.cleared" -> {
                if (!main) {
                    return false;
                }
                contextTokens = 0;
                contextEstimated = true;
            }
            case "context.compacted" -> {
                if (!main) {
                    return false;
                }
                contextTokens = b.path("tokensAfter").asInt(contextTokens);
                contextEstimated = true;
            }
            case "session.model_changed" -> {
                profile = b.path("profile").asText(profile);
                provider = b.path("provider").asText(provider);
                model = b.path("model").asText(model);
                // Spec 085: the context item follows the new model's window.
                contextWindow = b.path("contextWindow").asInt(contextWindow);
                // Spec 204: and where it compacts, which a profile's own compactAt or price tier may move.
                compactAt = b.path("compactAtTokens").asInt(compactAt);
                if (b.has("priceTier")) {
                    priceTier = b.path("priceTier").asLong(0);
                }
            }
            case "permission.mode" -> {
                mode = b.path("mode").asText(mode);
                plan = mode.equals("plan");
            }
            case "plan.mode" -> {
                // The mode itself is read from the session at each refresh.
                plan = b.path("plan").asBoolean();
            }
            case "subagent.started" -> {
                if (!b.path("background").asBoolean(false)) {
                    return false;
                }
                agents.put(e.agent(), false);
            }
            case "subagent.continued" -> {
                // Spec 080: a background subagent given a follow-up runs again.
                if (!b.path("background").asBoolean(false)) {
                    return false;
                }
                agents.put(e.agent(), false);
            }
            case "subagent.waiting" -> {
                waiting.put(e.agent(), b.path("summary").asText(""));
                if (agents.containsKey(e.agent())) {
                    agents.put(e.agent(), true);
                }
            }
            case "subagent.wait_ended" -> {
                waiting.remove(e.agent());
                if (agents.containsKey(e.agent())) {
                    agents.put(e.agent(), false);
                }
            }
            case "subagent.completed" -> {
                boolean was = waiting.remove(e.agent()) != null;
                return agents.remove(e.agent()) != null || was;
            }
            case "git.branch" -> {
                // Spec 137: published only when HEAD changed.
                branch = b.path("branch").isTextual() ? b.get("branch").asText() : null;
                detached = b.path("detached").asBoolean(false);
            }
            case "question.waiting" -> {
                mainHeld++;
                waiting.put("main", b.path("summary").asText(""));
            }
            case "question.wait_ended" -> {
                mainHeld = Math.max(0, mainHeld - 1);
                if (mainHeld == 0) {
                    waiting.remove("main");
                }
            }
            default -> {
                return false;
            }
        }
        return true;
    }

    /** The JSON a {@code statusline.js} gets (D-080). */
    synchronized ObjectNode snapshot(List<String> items) {
        ObjectNode o = Json.object();
        o.put("profile", profile).put("provider", provider).put("model", model);
        int percent = contextWindow > 0 ? (int) Math.round(100.0 * contextTokens / contextWindow) : 0;
        o.putObject("context")
                .put("tokens", contextTokens)
                .put("window", contextWindow)
                .put("percent", percent)
                .put("estimated", contextEstimated)
                .put("compactAt", compactAt);
        if (priceTier > 0) {
            ((ObjectNode) o.get("context")).put("priceTier", priceTier);
        } else {
            ((ObjectNode) o.get("context")).putNull("priceTier");
        }
        o.put("mode", mode).put("plan", plan).put("agent", agent);
        long held = agents.values().stream().filter(x -> x).count();
        var a = o.putObject("agents").put("running", agents.size() - held).put("held", held + mainHeld);
        var names = a.putArray("names");
        agents.keySet().forEach(names::add);
        o.putObject("cache")
                .put("readTokens", cacheRead)
                .put("writeTokens", cacheWrite)
                .put("inputTokens", inputTokens)
                .put("readTotal", cacheReadTotal);
        if (priced) {
            o.put("costUsd", Math.round(cost * 1e6) / 1e6);
        } else {
            o.putNull("costUsd");
        }
        o.put("turn", turn)
                .put("busy", busy)
                .put("waiting", busy && waitingSince != 0)
                .put("busySeconds", busy ? seconds(busySince) : 0)
                .put("workspace", workspace);
        o.put("branch", branch).put("detached", branch != null && detached);
        o.put("line", line(items));
        return o;
    }

    /**
     * Spec 068: the row of waiting questions, {@code ? 2 waiting: main (SUMMARY) · sub-3 (SUMMARY)  /answer NAME}, cut to
     * {@code width} with {@code +K more}; null when none waits for an agent other than the one the prompt talks to.
     */
    synchronized String waitingRow(int width) {
        List<String> parts = new ArrayList<>();
        waiting.forEach((who, summary) -> {
            if (!who.equals(agent)) {
                String s = summary.strip().replaceAll("\\s+", " ");
                parts.add(who + (s.isEmpty() ? "" : " (" + (s.length() > 60 ? s.substring(0, 60) + "…" : s) + ")"));
            }
        });
        if (parts.isEmpty()) {
            return null;
        }
        String head = "? " + parts.size() + " waiting: ";
        String tail = "  /answer " + (parts.size() == 1 ? parts.getFirst().split(" ", 2)[0] : "NAME");
        int room = Math.max(20, width) - 1;
        StringBuilder b = new StringBuilder(head);
        for (int i = 0; i < parts.size(); i++) {
            String sep = i == 0 ? "" : " · ";
            int left = parts.size() - i - 1;
            String more = left > 0 ? " · +" + left + " more" : "";
            if (b.length() + sep.length() + parts.get(i).length() + more.length() + tail.length() > room && i > 0) {
                b.append(" · +").append(parts.size() - i).append(" more");
                break;
            }
            b.append(sep).append(parts.get(i));
        }
        b.append(tail);
        return b.length() > room ? b.substring(0, room - 1) + "…" : b.toString();
    }

    /** The built-in line: the chosen items, those with something to say, joined by " · ". */
    synchronized String line(List<String> items) {
        List<String> parts = new ArrayList<>();
        for (String i : items) {
            String p = switch (i) {
                case "model" -> profile == null || profile.equals(model) ? model : profile + " (" + model + ")";
                case "context" ->
                    contextWindow <= 0
                            ? null
                            : (contextEstimated ? "~" : "") + Math.round(100.0 * contextTokens / contextWindow)
                                    + "% of " + kilo(contextWindow);
                case "agent" -> agentLabel != null && !agent.equals("main") ? agentLabel : agent;
                case "mode" -> plan ? "plan" : mode;
                case "agents" -> {
                    long subHeld = agents.values().stream().filter(x -> x).count();
                    long running = agents.size() - subHeld;
                    long held = subHeld + mainHeld;
                    if (running == 0 && held == 0) {
                        yield null;
                    }
                    yield (running > 0 ? running + " running" : "")
                            + (running > 0 && held > 0 ? ", " : "")
                            + (held > 0 ? held + " held" : "");
                }
                case "cache" -> cacheRead > 0 ? "cache " + kilo(cacheRead) + " read" : null;
                case "cost" -> priced ? Usage.dollars(cost) : null;
                case "turn" -> turn > 0 ? "turn " + turn + (busy ? " · " + busyText() : "") : busy ? busyText() : null;
                case "workspace" ->
                    workspace.isEmpty()
                            ? null
                            : branch == null || branch.isEmpty() ? workspace : workspace + " (" + cut(branch) + ")";
                default -> null;
            };
            if (p != null && !p.isEmpty()) {
                parts.add(p);
            }
        }
        return String.join(" · ", parts);
    }

    /** Spec 137: a branch name of at most {@link #BRANCH_MAX} characters, with "…" when it was cut. */
    static String cut(String name) {
        if (name.length() <= BRANCH_MAX) {
            return name;
        }
        int end = BRANCH_MAX - 1;
        // Never half of a surrogate pair.
        return name.substring(0, Character.isHighSurrogate(name.charAt(end - 1)) ? end - 1 : end) + "…";
    }

    /** Spec 078: "waiting for the model 4s" from a request to its first chunk, else "working 12s" since the turn began. */
    private String busyText() {
        return waitingSince != 0
                ? "waiting for the model " + elapsed(seconds(waitingSince))
                : "working " + elapsed(seconds(busySince));
    }

    /** Whether a main turn runs, so the line's seconds need a redraw each second. */
    synchronized boolean busy() {
        return busy;
    }

    private long seconds(long since) {
        return since <= 0 ? 0 : Math.max(0, (clock.getAsLong() - since) / 1000);
    }

    /** 4 → 4s, 65 → 1m 05s, 3700 → 1h 01m. */
    static String elapsed(long s) {
        if (s < 60) {
            return s + "s";
        }
        if (s < 3600) {
            return s / 60 + "m " + String.format(java.util.Locale.ROOT, "%02d", s % 60) + "s";
        }
        return s / 3600 + "h " + String.format(java.util.Locale.ROOT, "%02d", s / 60 % 60) + "m";
    }

    /** 200,000 → 200K, 1,500 → 1.5K, 1,000,000 → 1M. */
    static String kilo(long n) {
        if (n >= 1_000_000) {
            return trim(n / 1_000_000.0) + "M";
        }
        if (n >= 1_000) {
            return trim(n / 1_000.0) + "K";
        }
        return Long.toString(n);
    }

    private static String trim(double v) {
        return v >= 10 || Math.abs(v - Math.round(v)) < 0.05
                ? Long.toString(Math.round(v))
                : String.format(java.util.Locale.ROOT, "%.1f", v);
    }
}
