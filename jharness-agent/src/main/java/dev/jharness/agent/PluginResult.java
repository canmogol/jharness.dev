package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.EventBus;
import dev.jharness.events.EventException;
import dev.jharness.events.Json;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * What one plugin run returned (spec 128, D-167): {@code {state, display, emit, actions}}, checked against the caps as a
 * whole, so a result that breaks one changes nothing. Text for the display is made one line without control or format
 * characters; the TUI escapes it again and the browser sets it with {@code textContent}.
 *
 * @param hasState whether {@code state} was given ({@code null} clears it)
 * @param state the new state as JSON text, or null to clear it
 * @param hasDisplay whether {@code display} was given
 * @param display the new display ({@code line}, {@code badge}, {@code rows}), or null to clear it
 * @param emit the events to publish, each checked for this plugin's {@code plugin.NAME.*} type
 * @param actions the new actions, or null to keep the last ones
 */
record PluginResult(
        boolean hasState, String state, boolean hasDisplay, ObjectNode display, List<String> emit, ArrayNode actions) {

    static final int MAX_STATE_BYTES = 64 * 1024;
    static final int MAX_LINE = 200;
    static final int MAX_BADGE = 20;
    static final int MAX_ROWS = 20;
    static final int MAX_ROW = 300;
    static final int MAX_EMIT = 10;
    static final int MAX_ACTIONS = 5;
    static final int MAX_LABEL = 40;
    static final int MAX_SEND = 4000;
    static final Set<String> TONES = Set.of("normal", "dim", "accent", "ok", "warn", "error");
    static final Pattern ACTION_ID = Pattern.compile("[a-z0-9][a-z0-9-]{0,39}");

    static final PluginResult NOTHING = new PluginResult(false, null, false, null, List.of(), null);

    /** Parses a run's value: {@code null} (nothing returned) or an object. Throws {@link IllegalArgumentException} with why. */
    static PluginResult parse(String plugin, String json) {
        JsonNode root;
        try {
            root = Json.parse(json);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("the result is not JSON");
        }
        if (root == null || root.isNull()) {
            return NOTHING;
        }
        if (!root.isObject()) {
            throw new IllegalArgumentException("the result must be an object such as {display: {line: '...'}}, not "
                    + root.getNodeType().name().toLowerCase(java.util.Locale.ROOT));
        }
        for (var e : root.properties()) {
            if (!Set.of("state", "display", "emit", "actions").contains(e.getKey())) {
                throw new IllegalArgumentException(
                        "unknown result field \"" + e.getKey() + "\" (known: state, display, emit, actions)");
            }
        }
        boolean hasState = root.has("state");
        String state = null;
        if (hasState && !root.get("state").isNull()) {
            state = Json.write(root.get("state"));
            if (state.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > MAX_STATE_BYTES) {
                throw new IllegalArgumentException("state is larger than 64 KB as JSON");
            }
        }
        boolean hasDisplay = root.has("display");
        ObjectNode display = null;
        if (hasDisplay && !root.get("display").isNull()) {
            display = display(root.get("display"));
        }
        List<String> emit = new ArrayList<>();
        JsonNode em = root.get("emit");
        if (em != null && !em.isNull()) {
            if (!em.isArray() || em.size() > MAX_EMIT) {
                throw new IllegalArgumentException("emit must be a list of at most " + MAX_EMIT + " events");
            }
            for (JsonNode ev : em) {
                String raw = Json.write(ev);
                try {
                    var _ = EventBus.pluginEvent(plugin, raw);
                } catch (EventException e) {
                    throw new IllegalArgumentException(e.getMessage());
                }
                emit.add(raw);
            }
        }
        ArrayNode actions = null;
        JsonNode ac = root.get("actions");
        if (ac != null && !ac.isNull()) {
            actions = actions(ac);
        }
        return new PluginResult(hasState, state, hasDisplay, display, List.copyOf(emit), actions);
    }

    private static ObjectNode display(JsonNode d) {
        if (!d.isObject()) {
            throw new IllegalArgumentException("display must be an object: {line, badge, rows}");
        }
        for (var e : d.properties()) {
            if (!Set.of("line", "badge", "rows").contains(e.getKey())) {
                throw new IllegalArgumentException(
                        "unknown display field \"" + e.getKey() + "\" (known: line, badge, rows)");
            }
        }
        ObjectNode out = Json.object();
        out.put("line", text(d.get("line"), MAX_LINE, "display.line"));
        out.put("badge", text(d.get("badge"), MAX_BADGE, "display.badge"));
        ArrayNode rows = out.putArray("rows");
        JsonNode r = d.get("rows");
        if (r != null && !r.isNull()) {
            if (!r.isArray() || r.size() > MAX_ROWS) {
                throw new IllegalArgumentException("display.rows must be a list of at most " + MAX_ROWS + " rows");
            }
            for (JsonNode row : r) {
                String text;
                String tone = "normal";
                if (row.isTextual()) {
                    text = text(row, MAX_ROW, "a row");
                } else if (row.isObject()) {
                    for (var e : row.properties()) {
                        if (!Set.of("text", "tone").contains(e.getKey())) {
                            throw new IllegalArgumentException(
                                    "unknown row field \"" + e.getKey() + "\" (known: text, tone)");
                        }
                    }
                    text = text(row.get("text"), MAX_ROW, "a row's text");
                    JsonNode t = row.get("tone");
                    if (t != null && !t.isNull()) {
                        if (!t.isTextual() || !TONES.contains(t.asText())) {
                            throw new IllegalArgumentException(
                                    "a row's tone is one of normal, dim, accent, ok, warn, error");
                        }
                        tone = t.asText();
                    }
                } else {
                    throw new IllegalArgumentException("a row is a string or {text, tone}");
                }
                rows.addObject().put("text", text).put("tone", tone);
            }
        }
        return out;
    }

    private static ArrayNode actions(JsonNode ac) {
        if (!ac.isArray() || ac.size() > MAX_ACTIONS) {
            throw new IllegalArgumentException("actions must be a list of at most " + MAX_ACTIONS + " actions");
        }
        ArrayNode out = Json.array();
        Set<String> ids = new HashSet<>();
        for (JsonNode a : ac) {
            if (!a.isObject()) {
                throw new IllegalArgumentException(
                        "an action is {id, label} plus send for a message the user may send");
            }
            for (var e : a.properties()) {
                if (!Set.of("id", "label", "send").contains(e.getKey())) {
                    throw new IllegalArgumentException(
                            "unknown action field \"" + e.getKey() + "\" (known: id, label, send)");
                }
            }
            JsonNode id = a.get("id");
            if (id == null || !id.isTextual() || !ACTION_ID.matcher(id.asText()).matches() || !ids.add(id.asText())) {
                throw new IllegalArgumentException(
                        "each action needs its own id of lower-case letters, digits and '-'");
            }
            String label = text(a.get("label"), MAX_LABEL, "an action's label");
            if (label.isEmpty()) {
                throw new IllegalArgumentException("each action needs a label");
            }
            ObjectNode o = out.addObject().put("id", id.asText()).put("label", label);
            JsonNode send = a.get("send");
            if (send != null && !send.isNull()) {
                if (!send.isTextual()
                        || send.asText().isBlank()
                        || send.asText().length() > MAX_SEND) {
                    throw new IllegalArgumentException(
                            "an action's send is a message of 1 to " + MAX_SEND + " characters");
                }
                o.put("kind", "send").put("send", send.asText());
            } else {
                o.put("kind", "run");
            }
        }
        return out;
    }

    /** One line without control or format characters, at most {@code max} characters; missing is empty. */
    private static String text(JsonNode n, int max, String what) {
        if (n == null || n.isNull()) {
            return "";
        }
        if (!n.isTextual() && !n.isNumber() && !n.isBoolean()) {
            throw new IllegalArgumentException(what + " must be text");
        }
        String s = clean(n.asText());
        if (s.length() > max) {
            throw new IllegalArgumentException(what + " is longer than " + max + " characters");
        }
        return s;
    }

    /** Whitespace runs become one space; control and format characters (bidi controls too) go. */
    static String clean(String s) {
        StringBuilder b = new StringBuilder(s.length());
        boolean space = false;
        for (int i = 0; i < s.length(); ) {
            int c = s.codePointAt(i);
            i += Character.charCount(c);
            if (Character.isWhitespace(c) || Character.isSpaceChar(c)) {
                space = b.length() > 0;
                continue;
            }
            int t = Character.getType(c);
            if (t == Character.CONTROL
                    || t == Character.FORMAT
                    || t == Character.UNASSIGNED
                    || t == Character.PRIVATE_USE
                    || t == Character.SURROGATE) {
                continue;
            }
            if (space) {
                b.append(' ');
                space = false;
            }
            b.appendCodePoint(c);
        }
        return b.toString();
    }
}
