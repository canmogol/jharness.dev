package dev.jharness.testing;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Event;
import dev.jharness.events.Json;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Spec 163: what a session log must still be after any fault: every line one JSON object with the whole envelope, ids
 * in order, each turn that started also completed, and (spec 168) every event fits contracts/events. In the events test jar,
 * for every module's tests.
 */
public final class LogCheck {

    private LogCheck() {}

    /** @return the events, or an {@link AssertionError} naming the first broken line */
    public static List<JsonNode> valid(Path log) throws IOException {
        List<JsonNode> out = new ArrayList<>();
        List<String> lines = Files.readAllLines(log, StandardCharsets.UTF_8);
        String lastId = "";
        Map<String, Integer> open = new HashMap<>();
        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i);
            JsonNode e;
            try {
                e = Json.parse(line);
            } catch (IllegalArgumentException x) {
                throw new AssertionError(log + " line " + (i + 1) + " is not JSON: " + cut(line), x);
            }
            for (String f : Event.ENVELOPE) {
                if (!e.has(f)) {
                    throw new AssertionError(log + " line " + (i + 1) + " has no \"" + f + "\": " + cut(line));
                }
            }
            // Spec 168: and fits the event stream's contract.
            EventContract.get().require(e, log + " line " + (i + 1));
            String id = e.get("id").asText();
            if (id.compareTo(lastId) <= 0) {
                throw new AssertionError(log + " line " + (i + 1) + ": id " + id + " is not after " + lastId);
            }
            lastId = id;
            // A subagent's turns follow the main agent's number, so a background one may end in a later turn: per
            // agent.
            String key = e.get("agent").asText();
            switch (e.get("type").asText()) {
                case "turn.started" -> open.merge(key, 1, Integer::sum);
                case "turn.completed" -> {
                    if (open.merge(key, -1, Integer::sum) < 0) {
                        throw new AssertionError(
                                log + " line " + (i + 1) + ": " + key + " completed a turn it never started");
                    }
                }
                default -> {
                    // Others need no pair.
                }
            }
            out.add(e);
        }
        open.forEach((k, n) -> {
            if (n != 0) {
                throw new AssertionError(log + ": " + k + " has " + n + " more turn.started than turn.completed");
            }
        });
        return out;
    }

    /** The events of one type. */
    public static List<JsonNode> of(List<JsonNode> events, String type) {
        return events.stream().filter(e -> e.get("type").asText().equals(type)).toList();
    }

    private static String cut(String s) {
        return s.length() > 200 ? s.substring(0, 200) + "…" : s;
    }
}
