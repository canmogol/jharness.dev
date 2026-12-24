package dev.jharness.config;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * User settings from {@code ~/.jharness/settings.json}: {@code model}, {@code models}, {@code sandbox},
 * {@code timeouts}, {@code agent},
 * {@code permissions}, {@code files}, {@code ui}, {@code http}, {@code git}, {@code offline}, {@code mcp}, {@code reviewer} and
 * {@code processes} (spec 092), {@code web} (spec 100), {@code plugins} (spec 128), {@code instructions} (spec 144),
 * {@code folderInstructions} (spec 165), {@code languageServers} (spec 166) and {@code checks} (spec 164). Project and session
 * layers come with the layered-settings feature. Unknown
 * keys and bad values throw {@link ConfigException}, which stops start-up.
 */
public record Settings(
        ModelProfiles models,
        SandboxSettings sandbox,
        Timeouts timeouts,
        AgentSettings agent,
        PermissionSettings permissions,
        FileSettings files,
        UiSettings ui,
        HttpSettings http,
        GitSettings git,
        boolean offline,
        McpSettings mcp,
        ReviewerSettings reviewer,
        ProcessSettings processes,
        WebSettings web,
        PluginSettings plugins,
        boolean folderInstructions,
        LanguageServerSettings languageServers,
        CheckSettings checks) {

    /** The top-level keys; docs/user-guide.md names each one (spec 065, DocsTest). */
    public static final Set<String> TOP = Set.of(
            "model",
            "models",
            "sandbox",
            "timeouts",
            "agent",
            "permissions",
            "files",
            "ui",
            "http",
            "git",
            "offline",
            "mcp",
            "reviewer",
            "processes",
            "web",
            "plugins",
            "instructions",
            "folderInstructions",
            "languageServers",
            "checks");

    public static Settings defaults() {
        return new Settings(
                ModelProfiles.empty(),
                SandboxSettings.defaults(),
                Timeouts.defaults(),
                AgentSettings.defaults(),
                PermissionSettings.defaults(),
                FileSettings.defaults(),
                UiSettings.defaults(),
                HttpSettings.defaults(),
                GitSettings.defaults(),
                false,
                McpSettings.defaults(),
                ReviewerSettings.defaults(),
                ProcessSettings.defaults(),
                WebSettings.defaults(),
                PluginSettings.defaults(),
                true,
                LanguageServerSettings.defaults(),
                CheckSettings.defaults());
    }

    public static Path userFile(Path home) {
        return home.resolve(".jharness").resolve("settings.json");
    }

    /** Loads {@code <home>/.jharness/settings.json}; a missing file means defaults. */
    public static Settings load(Path home) throws ConfigException {
        Path f = userFile(home);
        String text;
        try {
            text = Files.readString(f, StandardCharsets.UTF_8);
        } catch (NoSuchFileException e) {
            return defaults();
        } catch (IOException e) {
            throw new ConfigException("cannot read " + f + ": " + e.getMessage());
        }
        return parse(text, f.toString());
    }

    /** Spec 175: the user's {@code mcp} section read again, for {@code /extensions reload}; only the user's settings set it (D-076). */
    public static McpSettings userMcp(Path home) throws ConfigException {
        Path f = userFile(home);
        return McpSettings.parse(read(f).get("mcp"), f.toString());
    }

    public static Settings parse(String text, String source) throws ConfigException {
        return parse(object(text, source), source, true);
    }

    private static ObjectNode object(String text, String source) throws ConfigException {
        JsonNode root;
        try {
            root = Json.parse(text);
        } catch (IllegalArgumentException e) {
            throw new ConfigException(source + ": " + e.getMessage());
        }
        if (!root.isObject()) {
            throw new ConfigException(source + ": top level must be an object");
        }
        return (ObjectNode) root;
    }

    /** @param complete false to check one layer alone (its default model may come from another layer) */
    static Settings parse(ObjectNode root, String source, boolean complete) throws ConfigException {
        for (Map.Entry<String, JsonNode> e : root.properties()) {
            if (!TOP.contains(e.getKey())) {
                throw new ConfigException(
                        source + ": unknown key \"" + e.getKey() + "\" (known: model, models, sandbox, timeouts, agent,"
                                + " permissions, files, ui, http, git, offline, mcp, reviewer, processes, web, plugins, instructions, folderInstructions,"
                                + " languageServers, checks)");
            }
        }
        JsonNode offline = root.get("offline");
        if (offline != null && !offline.isBoolean()) {
            throw new ConfigException(source + ": \"offline\" must be true or false");
        }
        JsonNode folderInstructions = root.get("folderInstructions");
        if (folderInstructions != null && !folderInstructions.isBoolean()) {
            throw new ConfigException(source + ": \"folderInstructions\" must be true or false");
        }
        return new Settings(
                ModelProfiles.parse(root.get("model"), root.get("models"), root.get("instructions"), source, complete),
                SandboxSettings.parse(root.get("sandbox"), source),
                Timeouts.parse(root.get("timeouts"), source),
                AgentSettings.parse(root.get("agent"), source),
                PermissionSettings.parse(root.get("permissions"), source),
                FileSettings.parse(root.get("files"), source),
                UiSettings.parse(root.get("ui"), source),
                HttpSettings.parse(root.get("http"), source),
                GitSettings.parse(root.get("git"), source),
                offline != null && offline.asBoolean(),
                McpSettings.parse(root.get("mcp"), source),
                ReviewerSettings.parse(root.get("reviewer"), source),
                ProcessSettings.parse(root.get("processes"), source),
                WebSettings.parse(root.get("web"), source),
                PluginSettings.parse(root.get("plugins"), source),
                folderInstructions == null || folderInstructions.asBoolean(),
                LanguageServerSettings.parse(root.get("languageServers"), source),
                CheckSettings.parse(root.get("checks"), source));
    }

    // --- Layers (D-043) ------------------------------------------------------------------------

    /** Merged settings and the project keys ignored, with why, such as that the project is not trusted. */
    public record Layered(Settings settings, List<String> ignored, String reason) {}

    public static Path projectFile(Path workspace) {
        return workspace.resolve(".jharness").resolve("settings.json");
    }

    /**
     * User, then project, then session settings, merged key by key with later layers winning;
     * {@code files.deny} lists are joined. For an untrusted project only {@code files.deny} and
     * {@code permissions.mode: plan} are taken from its file (D-011, D-043), and {@code offline: true},
     * which only tightens (D-055); the same for a trusted project's file behind a link, of which any
     * mode stricter than the user's counts too (D-263). A project
     * never sets {@code git}: tokens are mapped in the user's settings only.
     */
    public static Layered layered(Path home, Path workspace, boolean trusted, ObjectNode session)
            throws ConfigException {
        Path uf = userFile(home);
        Path pf = projectFile(workspace);
        ObjectNode user = read(uf);
        // With the home folder as the workspace this is the user's file, not a project's: read once, as theirs.
        ObjectNode project = ProjectFolder.isUsers(home, workspace, "settings.json") ? Json.object() : readProject(pf);
        PermissionSettings users = parse(user, uf.toString(), false).permissions();
        List<String> ignored = new ArrayList<>();
        // A project never sets git tokens, MCP servers or the reviewer: they start programs, send secrets
        // or send the session's context somewhere (D-055, D-076, D-031). Nor plugins' limits (spec 128).
        for (String userOnly : List.of("git", "mcp", "reviewer", "plugins")) {
            if (project.has(userOnly)) {
                project = project.deepCopy();
                project.remove(userOnly);
                ignored.add(userOnly);
            }
        }
        // Spec 197: which host folders every process may read is the user's to choose; a project could name the home's.
        if (project.path("processes").has("readable")) {
            project = project.deepCopy();
            ((ObjectNode) project.get("processes")).remove("readable");
            ignored.add("processes.readable");
        }
        // Spec 100: the names the viewer answers to are the user's to choose; a project could name a host it controls.
        if (project.path("web").has("hosts")) {
            project = project.deepCopy();
            ((ObjectNode) project.get("web")).remove("hosts");
            ignored.add("web.hosts");
        }
        // Spec 206 (D-235): only the user turns on the model body log; it can hold the user's files, so a repository
        // mustn't.
        project = withoutLogBodies(project, ignored);
        // Behind a link the file may be one the agent or a build can write, so it can't loosen anything; the user
        // trusts
        // the project, so a stricter mode it asks for isn't lost. The user's own file was left out above.
        Path link = ProjectFolder.link(pf);
        if (!trusted || link != null) {
            project = untrusted(project, trusted ? users.mode() : "plan", ignored);
        } else if (project.has("languageServers")) {
            // Spec 166 (D-202): a trusted project may only turn on or off servers the user's settings or the shipped
            // ones define.
            project = project.deepCopy();
            ObjectNode kept = LanguageServerSettings.projectLayer(
                    project.get("languageServers"),
                    LanguageServerSettings.knownNames(user.get("languageServers")),
                    ignored);
            project.set("languageServers", kept);
        }
        parse(layerCheck(project, pf.toString()), pf.toString(), false);
        ObjectNode merged = user.deepCopy();
        merge(merged, project, "");
        if (session != null) {
            merge(merged, session, "");
        }
        return new Layered(
                parse(merged, uf + " + " + pf + (session == null || session.isEmpty() ? "" : " + command line"), true),
                List.copyOf(ignored),
                !trusted
                        ? "the project is not trusted"
                        : link != null
                                ? workspace.relativize(link).toString().replace('\\', '/') + " is a link"
                                : "a project can't set these");
    }

    /** Spec 206: a project layer without any profile's {@code logBodies}; a profile left empty by that is dropped. */
    static ObjectNode withoutLogBodies(ObjectNode project, List<String> ignored) {
        JsonNode models = project.get("models");
        if (models == null || !models.isObject()) {
            return project;
        }
        ObjectNode copy = null;
        for (Map.Entry<String, JsonNode> e : models.properties()) {
            if (e.getValue().isObject() && e.getValue().has("logBodies")) {
                if (copy == null) {
                    copy = project.deepCopy();
                }
                ObjectNode m = (ObjectNode) copy.get("models");
                ObjectNode p = (ObjectNode) m.get(e.getKey());
                p.remove("logBodies");
                if (p.isEmpty()) {
                    m.remove(e.getKey());
                }
                ignored.add("models." + e.getKey() + ".logBodies");
            }
        }
        return copy == null ? project : copy;
    }

    /** Spec 206: these settings with other model profiles ({@code --log-model-bodies}). */
    public Settings withModels(ModelProfiles m) {
        return new Settings(
                m,
                sandbox,
                timeouts,
                agent,
                permissions,
                files,
                ui,
                http,
                git,
                offline,
                mcp,
                reviewer,
                processes,
                web,
                plugins,
                folderInstructions,
                languageServers,
                checks);
    }

    /**
     * Spec 144: a project may set only a profile's {@code instructions}, such as {@code "models": {"opus": {"instructions":
     * ["CLAUDE.md"]}}}, for a profile from the user's settings. Checked alone, such an entry has its list checked and is left
     * out; the merged settings check the profile as a whole.
     */
    static ObjectNode layerCheck(ObjectNode layer, String source) throws ConfigException {
        ObjectNode base = layer;
        if (layer.has("languageServers")) {
            // Spec 166: a project's entries only turn servers on or off; the merged settings check them with the
            // user's.
            base = layer.deepCopy();
            base.remove("languageServers");
        }
        JsonNode models = base.get("models");
        if (models == null || !models.isObject()) {
            return base;
        }
        ObjectNode copy = base.deepCopy();
        ObjectNode m = (ObjectNode) copy.get("models");
        for (Map.Entry<String, JsonNode> e : models.properties()) {
            JsonNode v = e.getValue();
            if (v.isObject() && v.size() == 1 && v.has("instructions")) {
                ModelProfiles.instructionList(
                        v.get("instructions"), source + ": models." + e.getKey() + ".instructions");
                m.remove(e.getKey());
            }
        }
        return copy;
    }

    private static ObjectNode read(Path f) throws ConfigException {
        try {
            return object(Files.readString(f, StandardCharsets.UTF_8), f.toString());
        } catch (NoSuchFileException e) {
            return Json.object();
        } catch (IOException e) {
            throw new ConfigException("cannot read " + f + ": " + e.getMessage());
        }
    }

    /** {@link #read} for a project's file, which may lead anywhere. */
    private static ObjectNode readProject(Path f) throws ConfigException {
        String text = ProjectFolder.read(f);
        return text == null ? Json.object() : object(text, f.toString());
    }

    /**
     * Keeps {@code files.deny}, {@code offline: true}, {@code folderInstructions: false} and a {@code permissions.mode} no
     * looser than {@code loosest}.
     */
    static ObjectNode untrusted(ObjectNode project, String loosest, List<String> ignored) {
        ObjectNode kept = Json.object();
        for (Map.Entry<String, JsonNode> top : project.properties()) {
            String k = top.getKey();
            JsonNode v = top.getValue();
            if (k.equals("offline") && v.isBoolean() && v.asBoolean()
                    // Spec 165: turning folder instruction files off only tightens.
                    || k.equals("folderInstructions") && v.isBoolean() && !v.asBoolean()) {
                kept.set(k, v);
                continue;
            }
            if (!v.isObject()) {
                ignored.add(k);
                continue;
            }
            for (Map.Entry<String, JsonNode> e : v.properties()) {
                String path = k + "." + e.getKey();
                boolean keep = path.equals("files.deny")
                        || path.equals("permissions.mode")
                                && e.getValue().isTextual()
                                && PermissionSettings.noLooser(e.getValue().asText(), loosest);
                if (keep) {
                    kept.withObjectProperty(k).set(e.getKey(), e.getValue());
                } else {
                    ignored.add(path);
                }
            }
        }
        return kept;
    }

    /** Merges {@code from} into {@code into}: objects key by key, arrays replaced, except {@code files.deny}, which is joined. */
    static void merge(ObjectNode into, ObjectNode from, String path) {
        for (Map.Entry<String, JsonNode> e : from.properties()) {
            String p = path.isEmpty() ? e.getKey() : path + "." + e.getKey();
            JsonNode cur = into.get(e.getKey());
            JsonNode v = e.getValue();
            if (cur != null && cur.isObject() && v.isObject()) {
                merge((ObjectNode) cur, (ObjectNode) v, p);
            } else if (p.equals("files.deny") && cur != null && cur.isArray() && v.isArray()) {
                ArrayNode joined = ((ArrayNode) cur).deepCopy();
                for (JsonNode x : v) {
                    if (!joined.toString().contains(x.toString())) {
                        joined.add(x);
                    }
                }
                into.set(e.getKey(), joined);
            } else {
                into.set(e.getKey(), v.deepCopy());
            }
        }
    }

    /**
     * Spec 121: sets one key of a section in {@code <home>/.jharness/settings.json}, such as {@code ui.theme}, and keeps every
     * other key. The file is written again as indented JSON, through a temporary file and a move, with the old file's
     * permissions; a file that doesn't parse, or a value the settings refuse, leaves it as it was. When settings.json is a
     * symbolic link, the file it points to is written and the link kept; a dangling link is refused.
     */
    public static void setUserValue(Path home, String section, String key, JsonNode value) throws ConfigException {
        Path f = userFile(home);
        // A settings.json that is a link (dotfiles kept in a repository) stays one: the file it points to is written,
        // with
        // the temporary file beside it so the move stays atomic. A link to nothing is refused rather than replaced.
        if (Files.isSymbolicLink(f)) {
            try {
                f = f.toRealPath();
            } catch (IOException e) {
                String to;
                try {
                    to = String.valueOf(Files.readSymbolicLink(userFile(home)));
                } catch (IOException | UnsupportedOperationException x) {
                    to = "?";
                }
                throw new ConfigException(
                        userFile(home) + " is a link to " + to + ", which doesn't exist; not written");
            }
        }
        ObjectNode root = read(f);
        JsonNode s = root.get(section);
        if (s != null && !s.isObject()) {
            throw new ConfigException(f + ": \"" + section + "\" must be an object");
        }
        root.withObjectProperty(section).set(key, value);
        parse(root, f.toString(), false);
        try {
            Files.createDirectories(f.getParent());
            Path tmp = Files.createTempFile(f.getParent(), "settings", ".tmp");
            try {
                if (Files.exists(f)) {
                    try {
                        Files.setPosixFilePermissions(tmp, Files.getPosixFilePermissions(f));
                    } catch (UnsupportedOperationException e) {
                        // Not a POSIX file system: the new file keeps the default permissions.
                    }
                }
                Files.writeString(
                        tmp,
                        Json.MAPPER.writerWithDefaultPrettyPrinter().writeValueAsString(root) + "\n",
                        StandardCharsets.UTF_8);
                Files.move(
                        tmp,
                        f,
                        java.nio.file.StandardCopyOption.REPLACE_EXISTING,
                        java.nio.file.StandardCopyOption.ATOMIC_MOVE);
            } finally {
                Files.deleteIfExists(tmp);
            }
        } catch (IOException e) {
            throw new ConfigException("cannot write " + f + ": " + e.getMessage());
        }
    }
}
