package dev.jharness.events;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.testing.EventContract;
import dev.jharness.testing.JsonSchema;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;
import org.junit.jupiter.api.Test;

/**
 * Spec 168: the event stream's contract agrees with the host's registry ({@link EventTypes}): the same types, the same
 * required fields, and an event the bus publishes fits it. The code and viewer checks are in the testkit's
 * {@code EventStreamContractTest}.
 */
class EventContractTest {

    final EventContract contract = EventContract.get();

    @Test
    void theSchemaHasEveryRegisteredTypeAndNoOther() {
        assertEquals(
                new TreeSet<>(EventTypes.hostTypes().keySet()),
                new TreeSet<>(contract.hostTypes()),
                "EventTypes and contracts/events/events.schema.json");
    }

    @Test
    void requiredFieldsAreTheRegistrys() {
        List<String> bad = new ArrayList<>();
        for (Map.Entry<String, List<String>> t : EventTypes.hostTypes().entrySet()) {
            List<String> schema = new ArrayList<>();
            contract.type(t.getKey()).path("required").forEach(r -> schema.add(r.asText()));
            if (!schema.equals(t.getValue())) {
                bad.add(t.getKey() + ": registry " + t.getValue() + ", schema " + schema);
            }
            if (!contract.fields(t.getKey()).containsAll(t.getValue())) {
                bad.add(t.getKey() + ": a required field has no type");
            }
            if (contract.fields(t.getKey()).stream().anyMatch(Event.ENVELOPE::contains)) {
                bad.add(t.getKey() + ": a body field has an envelope name, which the bus removes");
            }
        }
        assertTrue(bad.isEmpty(), String.join("\n", bad));
    }

    /** Spec 176: the envelope's fields are {@link Event#ENVELOPE}, all required, and its levels are {@link EventLevel#LEVELS}. */
    @Test
    void theEnvelopeIsTheBussAndCarriesALevel() {
        JsonNode env = contract.schema().path("definitions").path("envelope");
        List<String> required = new ArrayList<>();
        env.path("required").forEach(r -> required.add(r.asText()));
        assertEquals(new TreeSet<>(Event.ENVELOPE), new TreeSet<>(required), "the envelope's required fields");
        assertEquals(
                new TreeSet<>(Event.ENVELOPE),
                new TreeSet<>(iterable(env.path("properties").fieldNames())),
                "the envelope's fields");
        List<String> levels = new ArrayList<>();
        env.path("properties").path("level").path("enum").forEach(l -> levels.add(l.asText()));
        assertEquals(EventLevel.LEVELS, levels);
        for (String type : contract.hostTypes()) {
            assertTrue(EventLevel.LEVELS.contains(EventLevel.of("main", type, Json.object())), type + " has no level");
        }
    }

    private static List<String> iterable(java.util.Iterator<String> it) {
        List<String> out = new ArrayList<>();
        it.forEachRemaining(out::add);
        return out;
    }

    /** An event built with the registry's required fields fits; the bus's envelope fits too. */
    @Test
    void publishedEventsFit() {
        EventBus bus = new EventBus("s-contract");
        List<Event> seen = new ArrayList<>();
        bus.subscribe(seen::add);
        for (String type : contract.hostTypes()) {
            ObjectNode body = Json.object();
            contract.type(type)
                    .path("required")
                    .forEach(r -> body.set(
                            r.asText(),
                            sample(contract.type(type).path("properties").path(r.asText()))));
            bus.publish(new Origin("main", 3), type, body);
        }
        bus.publishGuest(Origin.main(1), "{\"type\":\"agent.note\",\"anything\":[1,2]}");
        bus.publishPlugin(new Origin("plugin-busy", 1), "busy", "{\"type\":\"plugin.busy.tick\",\"n\":1}");
        seen.forEach(contract::require);
        assertEquals(contract.hostTypes().size() + 2, seen.size());
    }

    @Test
    void eventsOutsideTheContractFail() {
        JsonNode ok = new EventBus("s")
                .publish(Origin.main(1), "turn.started", Json.object().put("prompt", "hi"))
                .toJson();
        assertTrue(contract.errors(ok).isEmpty(), contract.errors(ok).toString());
        assertTrue(contract.errors(((ObjectNode) ok.deepCopy()).put("surprise", 1))
                .toString()
                .contains("\"surprise\" is not allowed"));
        assertTrue(contract.errors(((ObjectNode) ok.deepCopy()).put("prompt", 7))
                .toString()
                .contains("not \"string\""));
        assertTrue(contract.errors(((ObjectNode) ok.deepCopy()).put("type", "turn.paused"))
                .toString()
                .contains("no type turn.paused"));
        ObjectNode noId = ok.deepCopy();
        noId.remove("id");
        assertTrue(contract.errors(noId).toString().contains("no \"id\""));
        ObjectNode noLevel = ok.deepCopy();
        noLevel.remove("level");
        assertTrue(
                contract.errors(noLevel).toString().contains("no \"level\""),
                contract.errors(noLevel).toString());
        assertFalse(contract.errors(((ObjectNode) ok.deepCopy()).put("level", "loud"))
                .isEmpty());
        assertTrue(contract.errors(((ObjectNode) ok.deepCopy()).put("source", "guest"))
                .toString()
                .contains("source is guest"));
        assertTrue(contract.isGuestType("custom.x-y_z")
                && contract.isGuestType("plugin.busy.a")
                && !contract.isGuestType("plugin.Bad.a"));
    }

    /** The checker itself: each keyword the contracts use, and an unknown keyword refused. */
    @Test
    void theSchemaCheckerKnowsItsKeywords() {
        JsonSchema s = JsonSchema.of(Json.parse("""
                {"definitions": {"n": {"type": "integer", "minimum": 1, "maximum": 3}},
                 "type": "object", "required": ["a"], "additionalProperties": false,
                 "properties": {"a": {"$ref": "#/definitions/n"}, "b": {"enum": ["x", null]}, "c": {"const": true},
                   "d": {"type": "array", "minItems": 1, "items": {"type": "string", "minLength": 2, "pattern": "^q"}},
                   "e": {"anyOf": [{"type": "string"}, {"type": "null"}]}, "f": {"oneOf": [{"type": "number"}, {"type": "integer"}]},
                   "g": {"allOf": [{"type": "object"}, {"required": ["h"]}]}, "i": {"not": {"type": "string"}},
                   "j": {"type": "object", "patternProperties": {"^x-": {"type": "integer"}}, "additionalProperties": {"type": "boolean"}}}}
                """));
        assertTrue(s.fits(
                "",
                Json.parse(
                        "{\"a\": 2, \"b\": null, \"c\": true, \"d\": [\"qq\"], \"e\": null, \"g\": {\"h\": 1}, \"i\": 1,"
                                + " \"j\": {\"x-1\": 3, \"y\": false}}")));
        List<String> e = s.errors(
                "",
                Json.parse(
                        "{\"a\": 4, \"b\": \"z\", \"c\": false, \"d\": [], \"e\": 1, \"f\": 2, \"g\": {}, \"i\": \"s\","
                                + " \"j\": {\"x-1\": \"a\", \"y\": 1}, \"k\": 0}"));
        String all = e.toString();
        for (String want : List.of(
                "$.a: 4 > 3",
                "$.b",
                "$.c",
                "$.d: fewer than 1",
                "$.e: fits none",
                "$.f: fits 2 of oneOf",
                "$.g: no \"h\"",
                "$.i: fits a schema it must not",
                "$.j.x-1",
                "$.j.y",
                "\"k\" is not allowed")) {
            assertTrue(all.contains(want), want + " in " + all);
        }
        assertFalse(s.fits("", Json.parse("{\"a\": 1, \"d\": [\"x\"]}")), "pattern");
        assertFalse(s.fits("", Json.parse("{\"a\": 1.5}")), "integer");
        assertThrows(
                IllegalArgumentException.class,
                () -> JsonSchema.of(Json.parse("{\"uniqueItems\": true}")).errors("", Json.array()));
        assertThrows(IllegalArgumentException.class, () -> s.errors("/definitions/none", Json.object()));
    }

    private static JsonNode sample(JsonNode property) {
        JsonNode t = property.path("type");
        String first = t.isArray() ? t.get(0).asText() : t.asText("string");
        return switch (first) {
            case "integer" -> Json.parse("1");
            case "number" -> Json.parse("1.5");
            case "boolean" -> Json.parse("true");
            case "array" -> Json.array();
            case "object" -> Json.object();
            case "null" -> Json.parse("null");
            default -> Json.parse("\"x\"");
        };
    }
}
