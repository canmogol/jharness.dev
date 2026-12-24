package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Json;
import dev.jharness.security.UserFiles;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Pattern;

/**
 * Plugin folders (spec 128, D-167): {@code ~/.jharness/plugins/NAME/} and, in a trusted project,
 * {@code .jharness/plugins/NAME/}, each with {@code plugin.json} and {@code plugin.js}. This class reads and checks the
 * files; {@link PluginRunner} runs them.
 */
final class PluginLibrary {

    static final Pattern NAME = Pattern.compile("[a-z0-9][a-z0-9-]{0,39}");
    static final long MAX_MANIFEST_BYTES = 8 * 1024;
    static final long MAX_CODE_BYTES = 64 * 1024;
    static final int MAX_PLUGINS = 10;
    static final int MAX_EVENT_PATTERNS = 50;
    static final int MAX_TOOLS = 60;
    /** The methods a plugin never calls (P-03): messages to agents go only through the user's pick. */
    static final Set<String> BARRED = Set.of("spawnAgent", "messageAgent", "stopAgent");

    private static final Pattern EVENT = Pattern.compile("\\*|[A-Za-z0-9_-]+(\\.[A-Za-z0-9_-]+)*(\\.\\*)?");
    private static final Pattern TOOL = Pattern.compile("[a-zA-Z][a-zA-Z0-9]{0,39}|tool:[a-z0-9][a-z0-9_-]{0,39}");

    /** What {@code plugin.json} says. */
    record Manifest(String description, List<String> events, Set<String> tools) {

        /** Whether an event of this type is one the plugin named. */
        boolean wants(String type) {
            for (String p : events) {
                if (p.equals("*")
                        || p.equals(type)
                        || p.endsWith(".*") && type.startsWith(p.substring(0, p.length() - 1))) {
                    return true;
                }
            }
            return false;
        }
    }

    /** One plugin's checked files; {@code json} is {@code plugin.json} as read, so a reload sees a change (spec 175). */
    record Plugin(String name, String scope, Path folder, Manifest manifest, String json, String code) {
        String shown() {
            return shown(scope, name);
        }

        /** Whether the other has the same files: same scope, same {@code plugin.json} and {@code plugin.js}. */
        boolean sameFiles(Plugin o) {
            return scope.equals(o.scope) && json.equals(o.json) && code.equals(o.code);
        }

        static String shown(String scope, String name) {
            return (scope.equals("user") ? "~/.jharness/plugins/" : ".jharness/plugins/") + name + "/";
        }
    }

    /** The plugins that may run, and the folders that may not, with why. */
    record Loaded(List<Plugin> plugins, Map<String, String> errors) {}

    private PluginLibrary() {}

    static Path userFolder(Path home) {
        return home.resolve(".jharness").resolve("plugins");
    }

    static Path projectFolder(Path workspace) {
        return workspace.resolve(".jharness").resolve("plugins");
    }

    /**
     * The project's plugins for the trust question, read before the project is trusted: each as {@code NAME} and the
     * {@code api} methods its manifest asks for; nothing runs.
     */
    static List<String> projectPlugins(Path home, Path workspace) {
        List<String> out = new ArrayList<>();
        if (!dev.jharness.config.ProjectFolder.loads(home, workspace, "plugins")) {
            return out;
        }
        for (Path dir : folders(projectFolder(workspace))) {
            String name = dir.getFileName().toString();
            try {
                if (!Files.isDirectory(dir, LinkOption.NOFOLLOW_LINKS)) {
                    throw new IOException("must be a folder, not a link");
                }
                Manifest m = manifest(read(dir.resolve("plugin.json"), MAX_MANIFEST_BYTES, false));
                out.add(name + (m.tools().isEmpty() ? " (no api)" : " (api: " + String.join(", ", m.tools()) + ")"));
            } catch (IOException | RuntimeException e) {
                out.add(name + " (broken: " + e.getMessage() + ")");
            }
        }
        return out;
    }

    /** Reads both folders; the project's only when {@code trusted}. Names in {@code disabled} are skipped. */
    static Loaded load(Path home, Path workspace, boolean trusted, List<String> disabled) {
        List<Plugin> plugins = new ArrayList<>();
        Map<String, String> errors = new TreeMap<>();
        read(userFolder(home), "user", disabled, plugins, errors);
        if (trusted && dev.jharness.config.ProjectFolder.loads(home, workspace, "plugins")) {
            read(projectFolder(workspace), "project", disabled, plugins, errors);
        }
        return new Loaded(plugins, errors);
    }

    private static void read(
            Path dir, String scope, List<String> disabled, List<Plugin> into, Map<String, String> errors) {
        for (Path f : folders(dir)) {
            String name = f.getFileName().toString();
            String shown = Plugin.shown(scope, name);
            if (disabled.contains(name)) {
                continue;
            }
            try {
                if (!NAME.matcher(name).matches()) {
                    throw new IOException("plugin names use lower-case letters, digits and '-', such as changes");
                }
                if (!Files.isDirectory(f, LinkOption.NOFOLLOW_LINKS)) {
                    throw new IOException("must be a folder, not a link");
                }
                if (into.stream().anyMatch(p -> p.name().equals(name))) {
                    // P-11: a repository can't stand in for the user's own plugin.
                    throw new IOException("a plugin of yours has this name, so the project's isn't used");
                }
                if (into.size() >= MAX_PLUGINS) {
                    throw new IOException("at most " + MAX_PLUGINS + " plugins load");
                }
                boolean user = scope.equals("user");
                String json = read(f.resolve("plugin.json"), MAX_MANIFEST_BYTES, user);
                Manifest m = manifest(json);
                String code = read(f.resolve("plugin.js"), MAX_CODE_BYTES, user);
                into.add(new Plugin(name, scope, f, m, json, code));
            } catch (IOException | RuntimeException e) {
                errors.put(shown, e.getMessage());
            }
        }
    }

    /** The project's plugin folder names on disk; none when the folder is the user's own. */
    static List<String> projectNames(Path home, Path workspace) {
        return dev.jharness.config.ProjectFolder.loads(home, workspace, "plugins")
                ? names(projectFolder(workspace))
                : List.of();
    }

    /** Spec 175: the plugin folder names on disk in {@code dir}, read before anything is trusted; nothing runs. */
    static List<String> names(Path dir) {
        return folders(dir).stream().map(p -> String.valueOf(p.getFileName())).toList();
    }

    private static String read(Path f, long max, boolean user) throws IOException {
        String fn = f.getFileName().toString();
        if (!Files.exists(f, LinkOption.NOFOLLOW_LINKS)) {
            throw new IOException(fn + " is missing");
        }
        if (!Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) {
            throw new IOException(fn + " must be a regular file, not a link");
        }
        if (Files.size(f) > max) {
            throw new IOException(fn + " is larger than " + max / 1024 + " KB");
        }
        if (user) {
            // Spec 179 (D-215): the shared check for the file, the plugin's folder and ~/.jharness/plugins.
            try {
                UserFiles.check(f.getParent().getParent(), f.getParent(), f);
            } catch (IOException e) {
                throw new IOException(fn + ": " + e.getMessage(), e);
            }
        }
        return Files.readString(f, StandardCharsets.UTF_8);
    }

    /** Parses and checks {@code plugin.json}. */
    static Manifest manifest(String json) throws IOException {
        JsonNode root;
        try {
            root = Json.parse(json);
        } catch (IllegalArgumentException e) {
            throw new IOException("plugin.json is not JSON: " + e.getMessage());
        }
        if (!root.isObject()) {
            throw new IOException("plugin.json must be an object");
        }
        for (var e : root.properties()) {
            if (!Set.of("description", "events", "tools").contains(e.getKey())) {
                throw new IOException(
                        "plugin.json: unknown field \"" + e.getKey() + "\" (known: description, events, tools)");
            }
        }
        JsonNode d = root.get("description");
        if (d == null
                || !d.isTextual()
                || d.asText().isBlank()
                || d.asText().length() > 200
                || d.asText().contains("\n")) {
            throw new IOException("plugin.json needs a \"description\": one line of 1 to 200 characters");
        }
        JsonNode ev = root.get("events");
        if (ev == null || !ev.isArray() || ev.isEmpty() || ev.size() > MAX_EVENT_PATTERNS) {
            throw new IOException("plugin.json needs \"events\": a list of 1 to " + MAX_EVENT_PATTERNS
                    + " event types, such as turn.completed or file.*");
        }
        List<String> events = new ArrayList<>();
        for (JsonNode n : ev) {
            if (!n.isTextual() || !EVENT.matcher(n.asText()).matches()) {
                throw new IOException("plugin.json: " + n + " is not an event type, a prefix such as file.*, or *");
            }
            events.add(n.asText());
        }
        Set<String> tools = new LinkedHashSet<>();
        JsonNode t = root.get("tools");
        if (t != null) {
            if (!t.isArray() || t.size() > MAX_TOOLS) {
                throw new IOException("plugin.json: \"tools\" must be a list of at most " + MAX_TOOLS + " api methods");
            }
            for (JsonNode n : t) {
                if (!n.isTextual() || !TOOL.matcher(n.asText()).matches()) {
                    throw new IOException("plugin.json: " + n + " is not an api method name");
                }
                if (BARRED.contains(n.asText())) {
                    throw new IOException("plugin.json: plugins can't use api." + n.asText()
                            + " (messages to agents go only through the user)");
                }
                tools.add(n.asText());
            }
        }
        return new Manifest(d.asText().strip(), List.copyOf(events), java.util.Collections.unmodifiableSet(tools));
    }

    private static List<Path> folders(Path dir) {
        if (!Files.isDirectory(dir, LinkOption.NOFOLLOW_LINKS)) {
            return List.of();
        }
        try (var s = Files.list(dir)) {
            return s.filter(p -> !p.getFileName().toString().startsWith("."))
                    .sorted()
                    .toList();
        } catch (IOException e) {
            return List.of();
        }
    }
}
