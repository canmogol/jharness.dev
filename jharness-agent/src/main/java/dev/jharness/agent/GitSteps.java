package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Event;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/**
 * What the git calls of the running turns left on disk, from the {@code git} object of their {@code api.call} events: a call
 * that the user stops gives its agent no result, and a file that git changed has no {@code file.changed}. One for a session;
 * what a foreground subagent's calls left counts for the main agent too, inside whose step it works.
 */
final class GitSteps {

    /**
     * One call.
     *
     * @param files whether it may have changed files that {@code /undo} can't bring back
     * @param left for a stopped call, what there is to say of it for the user; may be empty
     * @param leftForAgent the same for the agent
     * @param restored files it restored, which {@code /undo} can bring back
     */
    record Call(
            String agent,
            String op,
            boolean stopped,
            boolean files,
            String left,
            String leftForAgent,
            List<String> restored) {

        /** {@code git switch}, or for another agent's call {@code sub-1's git switch}. */
        String name(String reader) {
            return (agent.equals(reader) ? "" : agent + "'s ") + "git " + op;
        }
    }

    private final String main;
    private final Map<String, List<Call>> turns = new HashMap<>();
    private final Map<String, List<Call>> steps = new HashMap<>();
    private final Set<String> foreground = new HashSet<>();

    GitSteps(String main) {
        this.main = main;
    }

    synchronized void onEvent(Event e) {
        JsonNode b = e.body();
        switch (e.type()) {
            case "turn.started" -> {
                turns.remove(e.agent());
                steps.remove(e.agent());
            }
            case "loop.code" -> steps.remove(e.agent());
            case "subagent.started", "subagent.continued" -> {
                if (!b.path("background").asBoolean(false)) {
                    foreground.add(e.agent());
                }
            }
            case "subagent.completed" -> foreground.remove(e.agent());
            case "api.call" -> {
                if (b.has("git")) {
                    Call c = call(e.agent(), b.get("git"));
                    add(e.agent(), c);
                    if (foreground.contains(e.agent())) {
                        add(main, c);
                    }
                }
            }
            default -> {
                // Nothing to do with git.
            }
        }
    }

    private static Call call(String agent, JsonNode g) {
        List<String> restored = new ArrayList<>();
        g.path("restored").forEach(f -> restored.add(f.asText()));
        return new Call(
                agent,
                g.path("op").asText(),
                g.path("stopped").asBoolean(),
                g.path("files").asBoolean(),
                g.path("left").asText(""),
                g.path("leftForAgent").asText(""),
                List.copyOf(restored));
    }

    private void add(String agent, Call c) {
        turns.computeIfAbsent(agent, k -> new ArrayList<>()).add(c);
        steps.computeIfAbsent(agent, k -> new ArrayList<>()).add(c);
    }

    /** The calls of the agent's turn, the running one or the last. */
    synchronized List<Call> ofTurn(String agent) {
        return List.copyOf(turns.getOrDefault(agent, List.of()));
    }

    /** What the agent is told of the calls in the step that the user stopped: a sentence for each, after a space. */
    synchronized String ofStoppedStep(String agent) {
        List<Call> calls = steps.getOrDefault(agent, List.of());
        StringBuilder b = new StringBuilder();
        Set<String> before = new TreeSet<>();
        for (Call c : calls) {
            if (!c.stopped()) {
                before.add((c.agent().equals(agent) ? "its " : "") + c.name(agent));
            }
        }
        if (!before.isEmpty()) {
            b.append(" Before that ").append(String.join(" and ", before)).append(" had ended.");
        }
        for (Call c : calls) {
            if (c.stopped()) {
                b.append(' ')
                        .append(c.name(agent))
                        .append(" was stopped")
                        .append(c.leftForAgent().isEmpty() ? "." : ": " + c.leftForAgent());
            }
        }
        return b.toString();
    }

    /**
     * What the user is told of a turn's calls, after the line on its file changes.
     *
     * @param changed whether that line names any
     */
    static String forUser(List<Call> calls, String agent, boolean changed) {
        StringBuilder b = new StringBuilder();
        Set<String> ended = new TreeSet<>();
        for (Call c : calls) {
            if (!c.stopped() && c.files()) {
                ended.add(c.agent().equals(agent) ? "The agent's " + c.name(agent) : c.name(agent));
            }
        }
        if (!ended.isEmpty()) {
            b.append(String.join(" and ", ended).replace(" and The agent's", " and the agent's"))
                    .append(" may have changed files")
                    .append(changed ? " too" : "")
                    .append(", which /undo doesn't revert.");
        }
        for (Call c : calls) {
            if (c.stopped() && !c.left().isEmpty()) {
                b.append(b.isEmpty() ? "" : " ")
                        .append(c.agent().equals(agent) ? "" : c.name(agent) + " was stopped: ")
                        .append(c.left());
            }
        }
        return b.toString();
    }
}
