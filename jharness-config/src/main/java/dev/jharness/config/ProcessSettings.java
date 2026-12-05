package dev.jharness.config;

import java.util.Map;

import com.fasterxml.jackson.databind.JsonNode;

/**
 * The {@code processes} section (spec 092): background processes, such as a dev server started with
 * {@code api.tool(name, {op, background: true})}.
 *
 * @param max how many may run at once in a session (at most {@link #MAX_RUNNING})
 * @param outputChars the characters of each one's output kept, the latest (at most {@link #MAX_OUTPUT_CHARS})
 */
public record ProcessSettings(int max, int outputChars) {

    public static final int MAX_RUNNING = 16;
    public static final int MAX_OUTPUT_CHARS = 2_000_000;

    public static ProcessSettings defaults() {
        return new ProcessSettings(4, 200_000);
    }

    static ProcessSettings parse(JsonNode section, String source) throws ConfigException {
        ProcessSettings d = defaults();
        if (section == null) {
            return d;
        }
        if (!section.isObject()) {
            throw new ConfigException(source + ": \"processes\" must be an object");
        }
        int max = d.max;
        int chars = d.outputChars;
        for (Map.Entry<String, JsonNode> e : section.properties()) {
            String where = source + ": processes." + e.getKey();
            JsonNode v = e.getValue();
            switch (e.getKey()) {
                case "max" -> max = whole(where, v, 0, MAX_RUNNING);
                case "outputChars" -> chars = whole(where, v, 1_000, MAX_OUTPUT_CHARS);
                default -> throw new ConfigException(where + " is not a known setting (known: max, outputChars)");
            }
        }
        return new ProcessSettings(max, chars);
    }

    private static int whole(String where, JsonNode v, int min, int max) throws ConfigException {
        if (!v.isIntegralNumber() || v.asLong() < min || v.asLong() > max) {
            throw new ConfigException(where + "=" + v.asText() + ": expected a whole number from " + min + " to " + max);
        }
        return v.asInt();
    }
}
