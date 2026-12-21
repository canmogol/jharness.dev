package dev.jharness.config;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * The {@code web} section (spec 100, D-133): how {@code /view} is reached from other devices through Tailscale Serve.
 * {@code port}, the viewer's port on {@code 127.0.0.1} (0, the default, for any free port; a fixed port keeps a
 * {@code tailscale serve} mapping valid across runs); {@code path}, the path the session is served at, such as
 * {@code /my-website} (null, the default, for one made from the workspace folder's name); {@code hosts}, the host names
 * the viewer answers besides {@code 127.0.0.1}, such as {@code mac-mini.tail1a2b3.ts.net}. Only the user's own settings
 * set {@code hosts}; a project's are ignored.
 */
public record WebSettings(int port, String path, List<String> hosts) {

    static final Pattern HOST =
            Pattern.compile("[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+");
    static final Pattern PATH = Pattern.compile("(/[A-Za-z0-9._~-]+){1,8}");
    /** The most host names. */
    static final int MAX_HOSTS = 8;

    public WebSettings {
        hosts = List.copyOf(hosts);
    }

    public static WebSettings defaults() {
        return new WebSettings(0, null, List.of());
    }

    /** Whether the viewer is reached from other devices: some host names are set. */
    public boolean remote() {
        return !hosts.isEmpty();
    }

    /**
     * The path the session is served at: {@code path}, or {@code /} and the workspace folder's name with every character
     * a path can't carry as {@code -}, such as {@code /my-website}.
     */
    public String pathFor(String folderName) {
        if (path != null) {
            return path;
        }
        String s = folderName
                .toLowerCase(Locale.ROOT)
                .replaceAll("[^a-z0-9._~-]+", "-")
                .replaceAll("^[-.]+|[-.]+$", "");
        return "/" + (s.isEmpty() ? "jharness" : s.length() > 60 ? s.substring(0, 60) : s);
    }

    static WebSettings parse(JsonNode section, String source) throws ConfigException {
        if (section == null) {
            return defaults();
        }
        if (!section.isObject()) {
            throw new ConfigException(source + ": \"web\" must be an object");
        }
        int port = 0;
        String path = null;
        List<String> hosts = new ArrayList<>();
        for (Map.Entry<String, JsonNode> e : section.properties()) {
            JsonNode v = e.getValue();
            switch (e.getKey()) {
                case "port" -> {
                    if (!v.isInt() || v.asInt() != 0 && (v.asInt() < 1024 || v.asInt() > 65535)) {
                        throw new ConfigException(
                                source + ": web.port=" + v + ": expected 0 (any free port) or 1024 to 65535");
                    }
                    port = v.asInt();
                }
                case "path" -> {
                    if (!v.isTextual() || !PATH.matcher(v.asText()).matches()) {
                        throw new ConfigException(source + ": web.path=" + v
                                + ": expected a path such as \"/my-website\" (letters, digits, . _ ~ -;"
                                + " no trailing /)");
                    }
                    path = v.asText();
                }
                case "hosts" -> {
                    if (!v.isArray() || v.size() > MAX_HOSTS) {
                        throw new ConfigException(
                                source + ": web.hosts: expected a list of at most " + MAX_HOSTS + " host names");
                    }
                    for (JsonNode h : v) {
                        String n = h.isTextual() ? h.asText().toLowerCase(Locale.ROOT) : "";
                        if (!HOST.matcher(n).matches()
                                || n.length() > 253
                                || n.equals("localhost")
                                || n.endsWith(".localhost")) {
                            throw new ConfigException(source + ": web.hosts: " + h
                                    + " is not a host name such as \"mac-mini.tail1a2b3.ts.net\"");
                        }
                        if (!hosts.contains(n)) {
                            hosts.add(n);
                        }
                    }
                }
                default ->
                    throw new ConfigException(
                            source + ": web." + e.getKey() + " is not a known setting (known: port, path, hosts)");
            }
        }
        return new WebSettings(port, path, hosts);
    }
}
