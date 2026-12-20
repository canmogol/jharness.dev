package dev.jharness.testing;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Event;
import dev.jharness.events.Json;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Spec 168: the event stream's contract, {@code contracts/events/events.schema.json}. An event fits when its envelope
 * does and, for a host type, its body has the type's required fields and no field the schema doesn't list; a guest or
 * plugin type matches one of {@code guestTypes} and may carry anything. {@link LogCheck} checks every logged event with it.
 */
public final class EventContract {

    private static volatile EventContract loaded;

    private final JsonNode doc;
    private final JsonSchema schema;
    private final List<Pattern> guest = new ArrayList<>();

    private EventContract(JsonNode doc) {
        this.doc = doc;
        this.schema = JsonSchema.of(doc);
        doc.path("guestTypes")
                .forEach(g -> guest.add(Pattern.compile(g.get("pattern").asText())));
    }

    /** The checked-in contract, read once. */
    public static EventContract get() {
        EventContract c = loaded;
        if (c == null) {
            c = new EventContract(Contracts.json(Contracts.path("events", "events.schema.json")));
            loaded = c;
        }
        return c;
    }

    /** The whole schema document ({@code contracts/events/events.schema.json}). */
    public JsonNode schema() {
        return doc;
    }

    /** Every host type the schema lists. */
    public Set<String> hostTypes() {
        Set<String> out = new LinkedHashSet<>();
        doc.path("types").fieldNames().forEachRemaining(out::add);
        return out;
    }

    /** The schema of a host type's body: {@code required} and {@code properties}; a missing node when it has none. */
    public JsonNode type(String type) {
        return doc.path("types").path(type);
    }

    /** The fields a host type's body may have. */
    public Set<String> fields(String type) {
        Set<String> out = new LinkedHashSet<>();
        type(type).path("properties").fieldNames().forEachRemaining(out::add);
        return out;
    }

    /** A record that isn't an event but shares the stream, such as {@code result}; a missing node when there is none. */
    public JsonNode record(String type) {
        return doc.path("records").path(type);
    }

    public boolean isGuestType(String type) {
        return guest.stream().anyMatch(p -> p.matcher(type).matches());
    }

    /** What in {@code event} (a whole event line, envelope and body) breaks the contract; empty when nothing. */
    public List<String> errors(JsonNode event) {
        List<String> out = new ArrayList<>(schema.errors("/definitions/envelope", event));
        String type = event.path("type").asText();
        ObjectNode body = event.isObject() ? ((ObjectNode) event).deepCopy() : Json.object();
        Event.ENVELOPE.forEach(body::remove);
        if (doc.path("types").has(type)) {
            if (!event.path("source").asText().equals("host")) {
                out.add(type + " is a host type but its source is "
                        + event.path("source").asText());
            }
            ObjectNode s = Json.object().put("type", "object").put("additionalProperties", false);
            s.set("required", type(type).path("required"));
            s.set("properties", type(type).path("properties"));
            for (String e : JsonSchema.of(s).errors("", body)) {
                out.add(type + " " + e);
            }
        } else if (isGuestType(type)) {
            if (!event.path("source").asText().equals("guest")) {
                out.add(type + " is a guest type but its source is "
                        + event.path("source").asText());
            }
        } else {
            out.add("no type " + type + " in contracts/events/events.schema.json");
        }
        return out;
    }

    /** Throws an {@link AssertionError} naming {@code what} when the event breaks the contract. */
    public void require(JsonNode event, String what) {
        List<String> e = errors(event);
        if (!e.isEmpty()) {
            String line = Json.write(event);
            throw new AssertionError(what + ": " + String.join("; ", e) + " in "
                    + (line.length() > 300 ? line.substring(0, 300) + "…" : line));
        }
    }

    /** As {@link #require(JsonNode, String)} for an {@link Event}. */
    public void require(Event e) {
        require(e.toJson(), "event " + e.type());
    }

    /** Fields every event has. */
    public static Set<String> envelope() {
        return Event.ENVELOPE;
    }

    /** Host types and their fields, for messages. */
    public Map<String, Set<String>> allFields() {
        Map<String, Set<String>> out = new java.util.TreeMap<>();
        hostTypes().forEach(t -> out.put(t, fields(t)));
        return out;
    }
}
