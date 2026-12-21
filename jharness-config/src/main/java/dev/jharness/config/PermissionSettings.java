package dev.jharness.config;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.Map;
import java.util.Set;

/** The {@code permissions} section: {@code mode} is {@code ask} (default), {@code accept-edits}, {@code plan} or {@code bypass} (D-041). */
public record PermissionSettings(String mode) {

    /** The modes in the order the user guide and {@code --mode} list them. */
    static final java.util.List<String> MODE_ORDER = java.util.List.of("ask", "accept-edits", "plan", "auto");

    public static final Set<String> MODES = Set.copyOf(MODE_ORDER);

    public static PermissionSettings defaults() {
        return new PermissionSettings("ask");
    }

    static PermissionSettings parse(JsonNode section, String source) throws ConfigException {
        if (section == null) {
            return defaults();
        }
        if (!section.isObject()) {
            throw new ConfigException(source + ": \"permissions\" must be an object");
        }
        String mode = "ask";
        for (Map.Entry<String, JsonNode> e : section.properties()) {
            if (!e.getKey().equals("mode")) {
                throw new ConfigException(
                        source + ": permissions." + e.getKey() + " is not a known setting (known: mode)");
            }
            if (!e.getValue().isTextual() || !MODES.contains(e.getValue().asText())) {
                throw new ConfigException(
                        source + ": permissions.mode=" + e.getValue().asText() + ": expected "
                                + String.join(", ", MODE_ORDER.subList(0, MODE_ORDER.size() - 1)) + " or "
                                + MODE_ORDER.getLast());
            }
            mode = e.getValue().asText();
        }
        return new PermissionSettings(mode);
    }
}
