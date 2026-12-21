package dev.jharness.events;

import com.fasterxml.jackson.databind.node.ObjectNode;
import java.time.Instant;

/**
 * One event: the host-stamped envelope plus the type's body fields (D-006, constitution Article VIII).
 *
 * @param source {@code host} or {@code guest}
 * @param body the type's fields; never contains envelope names
 * @param level spec 176: the lowest {@code /events} choice that shows it ({@link EventLevel})
 */
public record Event(
        String id,
        Instant ts,
        String session,
        String agent,
        int turn,
        String source,
        String type,
        ObjectNode body,
        String level) {

    public static final java.util.Set<String> ENVELOPE =
            java.util.Set.of("id", "ts", "session", "agent", "turn", "source", "type", "level");

    /** The event with the level {@link EventLevel#of} gives it. */
    public Event(
            String id,
            Instant ts,
            String session,
            String agent,
            int turn,
            String source,
            String type,
            ObjectNode body) {
        this(id, ts, session, agent, turn, source, type, body, EventLevel.of(agent, type, body));
    }

    /** The event as one JSON object, envelope first. */
    public ObjectNode toJson() {
        ObjectNode o = Json.object();
        o.put("id", id);
        o.put("ts", ts.toString());
        o.put("session", session);
        o.put("agent", agent);
        o.put("turn", turn);
        o.put("source", source);
        o.put("type", type);
        o.put("level", level);
        o.setAll(body);
        return o;
    }

    public String toJsonLine() {
        return Json.write(toJson());
    }
}
