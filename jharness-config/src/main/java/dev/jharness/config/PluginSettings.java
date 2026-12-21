package dev.jharness.config;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * The {@code plugins} section (spec 128, D-167). Only the user's settings set it. Every limit is bounded, and 0 means
 * none allowed, never unlimited.
 *
 * @param enabled whether plugins load at all
 * @param disabled names never to load
 * @param minInterval the shortest time between two {@code onEvents} runs of one plugin (100 ms to 60 s)
 * @param apiCallsPerRun {@code api} calls one run may make (0 to 100)
 * @param apiCallsPerMinute {@code api} calls one plugin may make in a minute (0 to 600)
 * @param eventsPerMinute events one plugin may emit in a minute (0 to 600)
 * @param failuresToDisable failed runs in a row that turn a plugin off for the session (1 to 10)
 */
public record PluginSettings(
        boolean enabled,
        List<String> disabled,
        Duration minInterval,
        int apiCallsPerRun,
        int apiCallsPerMinute,
        int eventsPerMinute,
        int failuresToDisable) {

    public PluginSettings {
        disabled = List.copyOf(disabled);
    }

    public static PluginSettings defaults() {
        return new PluginSettings(true, List.of(), Duration.ofMillis(500), 20, 60, 120, 3);
    }

    static PluginSettings parse(JsonNode section, String source) throws ConfigException {
        PluginSettings d = defaults();
        if (section == null) {
            return d;
        }
        if (!section.isObject()) {
            throw new ConfigException(source + ": \"plugins\" must be an object");
        }
        boolean enabled = d.enabled;
        List<String> disabled = d.disabled;
        Duration interval = d.minInterval;
        int perRun = d.apiCallsPerRun;
        int perMinute = d.apiCallsPerMinute;
        int events = d.eventsPerMinute;
        int failures = d.failuresToDisable;
        for (Map.Entry<String, JsonNode> e : section.properties()) {
            String where = source + ": plugins." + e.getKey();
            JsonNode v = e.getValue();
            switch (e.getKey()) {
                case "enabled" -> {
                    if (!v.isBoolean()) {
                        throw new ConfigException(where + "=" + v + ": expected true or false");
                    }
                    enabled = v.asBoolean();
                }
                case "disabled" -> {
                    if (!v.isArray()) {
                        throw new ConfigException(where + ": expected a list of plugin names");
                    }
                    List<String> names = new ArrayList<>();
                    for (JsonNode n : v) {
                        if (!n.isTextual() || !n.asText().matches("[a-z0-9][a-z0-9-]{0,39}")) {
                            throw new ConfigException(where + ": " + n + " is not a plugin name");
                        }
                        names.add(n.asText());
                    }
                    disabled = names;
                }
                case "minInterval" -> {
                    String text = v.asText();
                    Duration t;
                    try {
                        t = Units.parseDuration(Units.duration(text));
                    } catch (RuntimeException ex) {
                        t = null;
                    }
                    if (!v.isTextual()
                            || t == null
                            || t.compareTo(Duration.ofMillis(100)) < 0
                            || t.compareTo(Duration.ofSeconds(60)) > 0) {
                        throw new ConfigException(where + "=" + v + ": expected a duration from 100ms to 60s");
                    }
                    interval = t;
                }
                case "apiCallsPerRun" -> perRun = whole(where, v, 0, 100);
                case "apiCallsPerMinute" -> perMinute = whole(where, v, 0, 600);
                case "eventsPerMinute" -> events = whole(where, v, 0, 600);
                case "failuresToDisable" -> failures = whole(where, v, 1, 10);
                default ->
                    throw new ConfigException(
                            where + " is not a known setting (known: enabled, disabled, minInterval, apiCallsPerRun,"
                                    + " apiCallsPerMinute, eventsPerMinute, failuresToDisable)");
            }
        }
        return new PluginSettings(enabled, disabled, interval, perRun, perMinute, events, failures);
    }

    private static int whole(String where, JsonNode v, int min, int max) throws ConfigException {
        if (!v.isIntegralNumber() || v.asLong() < min || v.asLong() > max) {
            throw new ConfigException(
                    where + "=" + v.asText() + ": expected a whole number from " + min + " to " + max);
        }
        return v.asInt();
    }
}
