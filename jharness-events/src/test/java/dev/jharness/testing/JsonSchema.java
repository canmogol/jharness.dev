package dev.jharness.testing;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Spec 168: a JSON Schema checker for the contract tests, without a dependency. It knows the draft-07 keywords the
 * contracts and the vendored MCP schema use: {@code $ref} (a pointer into the same document), {@code type},
 * {@code properties}, {@code required}, {@code additionalProperties}, {@code items}, {@code enum}, {@code const},
 * {@code anyOf}, {@code oneOf}, {@code allOf}, {@code not}, {@code minimum}, {@code maximum}, {@code minLength},
 * {@code minItems}, {@code pattern} and {@code patternProperties}. {@code format}, {@code description}, {@code title},
 * {@code examples}, {@code default} and {@code $comment} are notes. Any other keyword is an error, so a contract never
 * relies on a check that silently doesn't run.
 */
public final class JsonSchema {

    private static final java.util.Set<String> KNOWN = java.util.Set.of(
            "$ref",
            "type",
            "properties",
            "required",
            "additionalProperties",
            "items",
            "enum",
            "const",
            "anyOf",
            "oneOf",
            "allOf",
            "not",
            "minimum",
            "maximum",
            "minLength",
            "minItems",
            "pattern",
            "patternProperties",
            "format",
            "description",
            "title",
            "examples",
            "default",
            "$comment",
            "$schema",
            "definitions",
            "$defs",
            "deprecated");

    private final JsonNode document;

    private JsonSchema(JsonNode document) {
        this.document = document;
    }

    /** A schema document; {@code $ref}s are resolved inside it. */
    public static JsonSchema of(JsonNode document) {
        return new JsonSchema(document);
    }

    /** The errors of {@code value} against the schema at {@code pointer} (such as {@code /definitions/Tool}); none when it fits. */
    public List<String> errors(String pointer, JsonNode value) {
        List<String> out = new ArrayList<>();
        check(resolve(pointer), value, "$", out);
        return out;
    }

    /** As {@link #errors}, but throws an {@link AssertionError} naming {@code what} and every error. */
    public void require(String pointer, JsonNode value, String what) {
        List<String> e = errors(pointer, value);
        if (!e.isEmpty()) {
            throw new AssertionError(
                    what + " doesn't match " + pointer + ": " + String.join("; ", e) + " in " + cut(value.toString()));
        }
    }

    /** Whether {@code value} fits the schema at {@code pointer}. */
    public boolean fits(String pointer, JsonNode value) {
        return errors(pointer, value).isEmpty();
    }

    private JsonNode resolve(String pointer) {
        if (pointer.isEmpty() || pointer.equals("#")) {
            return document;
        }
        JsonNode n = document.at(pointer.startsWith("#") ? pointer.substring(1) : pointer);
        if (n.isMissingNode()) {
            throw new IllegalArgumentException("no schema at " + pointer);
        }
        return n;
    }

    private void check(JsonNode s, JsonNode v, String at, List<String> out) {
        if (s.isBoolean()) {
            if (!s.asBoolean()) {
                out.add(at + ": nothing is allowed here");
            }
            return;
        }
        for (Iterator<String> it = s.fieldNames(); it.hasNext(); ) {
            String k = it.next();
            if (!KNOWN.contains(k)) {
                throw new IllegalArgumentException(
                        "the schema uses " + k + ", which this checker doesn't know, at " + at);
            }
        }
        if (s.has("$ref")) {
            check(resolve(s.get("$ref").asText()), v, at, out);
        }
        if (s.has("type") && !typeFits(s.get("type"), v)) {
            out.add(at + ": " + kind(v) + ", not " + s.get("type"));
            return;
        }
        if (s.has("const") && !s.get("const").equals(v)) {
            out.add(at + ": " + cut(v.toString()) + ", not " + s.get("const"));
        }
        if (s.has("enum")) {
            boolean any = false;
            for (JsonNode e : s.get("enum")) {
                any |= e.equals(v);
            }
            if (!any) {
                out.add(at + ": " + cut(v.toString()) + " is not one of " + s.get("enum"));
            }
        }
        if (v.isNumber()) {
            if (s.has("minimum") && v.asDouble() < s.get("minimum").asDouble()) {
                out.add(at + ": " + v + " < " + s.get("minimum"));
            }
            if (s.has("maximum") && v.asDouble() > s.get("maximum").asDouble()) {
                out.add(at + ": " + v + " > " + s.get("maximum"));
            }
        }
        if (v.isTextual()) {
            if (s.has("minLength") && v.asText().length() < s.get("minLength").asInt()) {
                out.add(at + ": shorter than " + s.get("minLength"));
            }
            if (s.has("pattern")
                    && !Pattern.compile(s.get("pattern").asText())
                            .matcher(v.asText())
                            .find()) {
                out.add(at + ": " + cut(v.asText()) + " doesn't match "
                        + s.get("pattern").asText());
            }
        }
        if (v.isArray()) {
            if (s.has("minItems") && v.size() < s.get("minItems").asInt()) {
                out.add(at + ": fewer than " + s.get("minItems") + " items");
            }
            if (s.has("items")) {
                for (int i = 0; i < v.size(); i++) {
                    check(s.get("items"), v.get(i), at + "[" + i + "]", out);
                }
            }
        }
        if (v.isObject()) {
            object(s, v, at, out);
        }
        if (s.has("allOf")) {
            for (JsonNode sub : s.get("allOf")) {
                check(sub, v, at, out);
            }
        }
        if (s.has("anyOf") && count(s.get("anyOf"), v, at) == 0) {
            out.add(at + ": fits none of anyOf" + closest(s.get("anyOf"), v, at));
        }
        if (s.has("oneOf")) {
            int n = count(s.get("oneOf"), v, at);
            if (n != 1) {
                out.add(at + ": fits " + n + " of oneOf, not exactly one"
                        + (n == 0 ? closest(s.get("oneOf"), v, at) : ""));
            }
        }
        if (s.has("not")) {
            List<String> sub = new ArrayList<>();
            check(s.get("not"), v, at, sub);
            if (sub.isEmpty()) {
                out.add(at + ": fits a schema it must not");
            }
        }
    }

    private void object(JsonNode s, JsonNode v, String at, List<String> out) {
        if (s.has("required")) {
            for (JsonNode r : s.get("required")) {
                if (!v.has(r.asText())) {
                    out.add(at + ": no \"" + r.asText() + "\"");
                }
            }
        }
        JsonNode props = s.path("properties");
        JsonNode patterns = s.path("patternProperties");
        for (Map.Entry<String, JsonNode> f : v.properties()) {
            String where = at + "." + f.getKey();
            boolean matched = false;
            if (props.has(f.getKey())) {
                check(props.get(f.getKey()), f.getValue(), where, out);
                matched = true;
            }
            for (Map.Entry<String, JsonNode> pp : patterns.properties()) {
                if (Pattern.compile(pp.getKey()).matcher(f.getKey()).find()) {
                    check(pp.getValue(), f.getValue(), where, out);
                    matched = true;
                }
            }
            if (!matched && s.has("additionalProperties")) {
                JsonNode extra = s.get("additionalProperties");
                if (extra.isBoolean() && !extra.asBoolean()) {
                    out.add(at + ": \"" + f.getKey() + "\" is not allowed");
                } else if (extra.isObject()) {
                    check(extra, f.getValue(), where, out);
                }
            }
        }
    }

    private int count(JsonNode options, JsonNode v, String at) {
        int n = 0;
        for (JsonNode o : options) {
            List<String> sub = new ArrayList<>();
            check(o, v, at, sub);
            if (sub.isEmpty()) {
                n++;
            }
        }
        return n;
    }

    /** The errors of the option with the fewest, so a failed anyOf says what was closest. */
    private String closest(JsonNode options, JsonNode v, String at) {
        List<String> best = null;
        for (JsonNode o : options) {
            List<String> sub = new ArrayList<>();
            check(o, v, at, sub);
            if (best == null || sub.size() < best.size()) {
                best = sub;
            }
        }
        return best == null || best.isEmpty() ? "" : " (closest: " + String.join("; ", best) + ")";
    }

    private static boolean typeFits(JsonNode type, JsonNode v) {
        if (type.isArray()) {
            for (JsonNode t : type) {
                if (typeFits(t, v)) {
                    return true;
                }
            }
            return false;
        }
        return switch (type.asText()) {
            case "object" -> v.isObject();
            case "array" -> v.isArray();
            case "string" -> v.isTextual();
            case "boolean" -> v.isBoolean();
            case "null" -> v.isNull();
            case "number" -> v.isNumber();
            case "integer" -> v.isIntegralNumber() || v.isNumber() && v.asDouble() == Math.rint(v.asDouble());
            default -> throw new IllegalArgumentException("unknown type " + type);
        };
    }

    private static String kind(JsonNode v) {
        return v.isObject()
                ? "an object"
                : v.isArray()
                        ? "an array"
                        : v.isTextual()
                                ? "a string"
                                : v.isBoolean()
                                        ? "a boolean"
                                        : v.isNull() ? "null" : v.isIntegralNumber() ? "an integer" : "a number";
    }

    private static String cut(String s) {
        return s.length() > 300 ? s.substring(0, 300) + "…" : s;
    }
}
