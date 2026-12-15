package dev.jharness.config;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import com.fasterxml.jackson.databind.JsonNode;

/**
 * The {@code ui} section: {@code events}, what the TUI shows of the event stream ({@code none}, {@code steps},
 * {@code details}, {@code all}; spec 176); {@code thinking}, whether it shows the model's thinking text ({@code hide}, {@code show});
 * {@code statusLine}, the status line's items in order (spec 042): {@code true} for all of them, {@code false}
 * (an empty list) for no status line, or a list of item names; {@code waitingLine}, whether the animated line that
 * says what the agent waits for shows above the status line (spec 110); {@code theme}, the colors of the TUI and the browser
 * view (spec 121): {@code default}, the terminal's own colors, one of the built-in {@link #THEMES}, or the name of a file in
 * {@code ~/.jharness/themes/} ({@link Themes}; a missing or broken one falls back to {@code default} when the session starts);
 * {@code pluginRows}, the most rows plugins show under the input, 0 to 3 (spec 128); {@code dictationKey}, the terminal's
 * dictation key (spec 147), such as {@code "Ctrl+G"}: any text here, since the TUI checks it against its key map and falls
 * back to Ctrl+G with a warning.
 */
public record UiSettings(String events, String thinking, List<String> statusLine, boolean waitingLine, String theme, int pluginRows,
        String dictationKey) {

    /** Spec 176: the host's levels, fewest events first ({@code none}, {@code steps}, {@code details}, {@code all}). */
    public static final List<String> EVENT_LEVELS = dev.jharness.events.EventLevel.LEVELS;
    public static final List<String> THINKING = List.of("hide", "show");
    /** The status line's built-in items, in their default order. */
    public static final List<String> STATUS_ITEMS = List.of("model", "context", "agent", "mode", "agents", "cache", "cost", "turn", "workspace");
    /** Spec 121 and 198: the built-in themes, the default first, then the dark ones, then the light ones. */
    public static final List<String> THEMES = List.of("default", "dracula", "night-owl", "catppuccin-mocha", "synthwave-84",
            "vue-high-contrast", "slack-dark-mode", "solarized-dark", "darcula-darker", "poimandres", "catppuccin-latte", "ayu-light",
            "solarized-light", "powershell-ise", "github-light", "gruvbox-material-light", "firefox-light");

    /** Spec 147: the default dictation key. */
    public static final String DICTATION_KEY = "Ctrl+G";

    public UiSettings {
        statusLine = List.copyOf(statusLine);
        dictationKey = dictationKey == null ? DICTATION_KEY : dictationKey;
    }

    public UiSettings(String events, String thinking, List<String> statusLine, boolean waitingLine, String theme, int pluginRows) {
        this(events, thinking, statusLine, waitingLine, theme, pluginRows, DICTATION_KEY);
    }

    /** Spec 128: the most rows plugins take under the input. */
    public static final int MAX_PLUGIN_ROWS = 3;

    public UiSettings(String events, String thinking, List<String> statusLine, boolean waitingLine, String theme) {
        this(events, thinking, statusLine, waitingLine, theme, MAX_PLUGIN_ROWS);
    }

    public UiSettings(String events, String thinking, List<String> statusLine, boolean waitingLine) {
        this(events, thinking, statusLine, waitingLine, "default");
    }

    public UiSettings(String events, String thinking, List<String> statusLine) {
        this(events, thinking, statusLine, true);
    }

    public UiSettings(String events, String thinking) {
        this(events, thinking, STATUS_ITEMS);
    }

    public static UiSettings defaults() {
        return new UiSettings("steps", "hide", STATUS_ITEMS, true, "default", MAX_PLUGIN_ROWS, DICTATION_KEY);
    }

    static UiSettings parse(JsonNode section, String source) throws ConfigException {
        if (section == null) {
            return defaults();
        }
        if (!section.isObject()) {
            throw new ConfigException(source + ": \"ui\" must be an object");
        }
        String events = defaults().events();
        String thinking = defaults().thinking();
        List<String> status = STATUS_ITEMS;
        boolean waitingLine = true;
        String theme = "default";
        int pluginRows = MAX_PLUGIN_ROWS;
        String dictationKey = DICTATION_KEY;
        for (Map.Entry<String, JsonNode> e : section.properties()) {
            JsonNode v = e.getValue();
            if (e.getKey().equals("statusLine")) {
                status = statusLine(v, source);
                continue;
            }
            if (e.getKey().equals("waitingLine")) {
                if (!v.isBoolean()) {
                    throw new ConfigException(source + ": ui.waitingLine=" + v + ": expected true or false");
                }
                waitingLine = v.asBoolean();
                continue;
            }
            if (e.getKey().equals("pluginRows")) {
                if (!v.isIntegralNumber() || v.asLong() < 0 || v.asLong() > MAX_PLUGIN_ROWS) {
                    throw new ConfigException(source + ": ui.pluginRows=" + v + ": expected a whole number from 0 to " + MAX_PLUGIN_ROWS);
                }
                pluginRows = v.asInt();
                continue;
            }
            if (e.getKey().equals("dictationKey")) {
                if (!v.isTextual() || v.asText().length() > 64) {
                    throw new ConfigException(source + ": ui.dictationKey=" + v + ": expected a key's name, such as \"Ctrl+G\"");
                }
                dictationKey = v.asText();
                continue;
            }
            if (e.getKey().equals("theme")) {
                if (!v.isTextual() || !Theme.NAME.matcher(v.asText()).matches()) {
                    throw new ConfigException(source + ": ui.theme=" + v + ": expected a theme's name (" + String.join(", ", THEMES)
                            + ", or a file's in ~/.jharness/themes/)");
                }
                theme = v.asText();
                continue;
            }
            List<String> allowed = switch (e.getKey()) {
                case "events" -> EVENT_LEVELS;
                case "thinking" -> THINKING;
                default -> throw new ConfigException(source + ": ui." + e.getKey()
                        + " is not a known setting (known: events, thinking, statusLine, waitingLine, theme, pluginRows, dictationKey)");
            };
            if (!v.isTextual() || !allowed.contains(v.asText())) {
                throw new ConfigException(source + ": ui." + e.getKey() + "=" + v + ": expected one of " + String.join(", ", allowed));
            }
            if (e.getKey().equals("events")) {
                events = v.asText();
            } else {
                thinking = v.asText();
            }
        }
        return new UiSettings(events, thinking, status, waitingLine, theme, pluginRows, dictationKey);
    }

    private static List<String> statusLine(JsonNode v, String source) throws ConfigException {
        if (v.isBoolean()) {
            return v.asBoolean() ? STATUS_ITEMS : List.of();
        }
        String expected = source + ": ui.statusLine: expected true, false or a list of items (" + String.join(", ", STATUS_ITEMS) + ")";
        if (!v.isArray()) {
            throw new ConfigException(expected);
        }
        List<String> items = new ArrayList<>();
        for (JsonNode i : v) {
            if (!i.isTextual() || !STATUS_ITEMS.contains(i.asText())) {
                throw new ConfigException(expected + "; got " + i);
            }
            if (items.contains(i.asText())) {
                throw new ConfigException(source + ": ui.statusLine lists " + i.asText() + " twice");
            }
            items.add(i.asText());
        }
        return items;
    }
}
