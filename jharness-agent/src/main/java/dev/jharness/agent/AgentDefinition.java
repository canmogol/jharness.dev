package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.ConfigException;
import dev.jharness.events.Json;
import dev.jharness.security.DenyList;
import dev.jharness.security.UserFiles;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * A custom agent (spec 025, D-017, D-063): a folder {@code .jharness/agents/NAME/} in the project or
 * {@code ~/.jharness/agents/NAME/} with {@code agent.json}, an optional {@code prompt.md} added to the
 * system prompt and an optional {@code helpers.js} defined before every block. An agent can only narrow
 * what the session may do: fewer {@code api} methods, plan mode, fewer steps.
 *
 * @param tools the {@code api} methods it may call, or null for all
 * @param maxSteps its step limit, or null for the session's
 * @param mode its permission mode (spec 069), or null for the session's; it only makes the session stricter
 */
public record AgentDefinition(
        String name,
        String source,
        Path dir,
        String description,
        String model,
        Set<String> tools,
        Integer maxSteps,
        String mode,
        String prompt,
        String helpers) {

    /** Whether it runs in plan mode ({@code "plan": true} or {@code "mode": "plan"}). */
    public boolean plan() {
        return "plan".equals(mode);
    }

    /** Agent folder names. */
    public static final Pattern NAME = Pattern.compile("[a-z0-9][a-z0-9-]{0,39}");

    /** The {@code api} methods an agent may list in {@code tools}; {@code readContext} and {@code help} are always allowed. */
    public static final Set<String> API = Set.of(
            "readContext",
            "help",
            "readFile",
            "readBytes",
            "writeFile",
            "editFile",
            "deleteFile",
            "deleteFolder",
            "listFiles",
            "grep",
            "git",
            "tool",
            "tools",
            "processes",
            "processOutput",
            "stopProcess",
            "mcp",
            "code",
            "todos",
            "proposePlan",
            "http",
            "fetch",
            "emit",
            "spawnAgent",
            "models",
            "agents",
            "stopAgent",
            "mode",
            "commands",
            "saveCommand",
            "deleteCommand",
            "functions",
            "saveFunction",
            "deleteFunction",
            "stat",
            "moveFile",
            "customAgents",
            "saveAgent",
            "deleteAgent",
            "messageAgent",
            "requestMount",
            "skills",
            "skill",
            "saveSkill");

    static final Set<String> KEYS = Set.of("description", "model", "tools", "maxSteps", "plan", "mode");

    /** Largest {@code prompt.md} or {@code helpers.js}. */
    public static final int MAX_FILE_BYTES = 32 * 1024;

    /** The files an agent is made of. */
    static final String[] FILES = {"agent.json", "prompt.md", "helpers.js"};

    /**
     * An agent folder found on disk; {@code ignored} when it is in a project that isn't trusted, {@code denied} when the deny
     * list names it, so it doesn't load.
     */
    public record Found(String name, String source, Path dir, boolean ignored, boolean denied) {
        public Found(String name, String source, Path dir, boolean ignored) {
            this(name, source, dir, ignored, false);
        }

        /** Whether it is one to start. */
        boolean loads() {
            return !ignored && !denied;
        }
    }

    /**
     * The agents in {@code ~/.jharness/agents} and the project's {@code .jharness/agents}, by name. A
     * project agent replaces a user agent of the same name, unless it or a file of it is a link, as it doesn't load then
     * (D-263). Project agents of an untrusted project are
     * listed as ignored: their prompt and helpers come from the repository, and their model could send
     * the code to another server (D-011).
     */
    public static List<Found> find(Path home, Path workspace, boolean trusted) {
        return find(home, workspace, trusted, new DenyList(List.of()));
    }

    /** As above, with those {@code deny} names marked; such a project agent stands beside the user's own. */
    public static List<Found> find(Path home, Path workspace, boolean trusted, DenyList deny) {
        Map<String, Found> m = new java.util.TreeMap<>();
        for (Found f : folders(home.resolve(".jharness").resolve("agents"), "user", false, deny)) {
            m.put(f.name(), f);
        }
        if (!dev.jharness.config.ProjectFolder.loads(home, workspace, "agents")) {
            return List.copyOf(m.values());
        }
        List<Found> hidden = new ArrayList<>();
        for (Found f : folders(workspace.resolve(".jharness").resolve("agents"), "project", !trusted, deny)) {
            if (!m.containsKey(f.name()) || f.loads() && !linked(f.dir())) {
                m.put(f.name(), f);
            } else if (f.denied() && !f.ignored()) {
                hidden.add(f);
            }
        }
        List<Found> all = new ArrayList<>(m.values());
        all.addAll(hidden);
        all.sort(Comparator.comparing(Found::name));
        return List.copyOf(all);
    }

    private static boolean linked(Path dir) {
        return Files.isSymbolicLink(dir) || Stream.of(FILES).anyMatch(f -> Files.isSymbolicLink(dir.resolve(f)));
    }

    private static List<Found> folders(Path root, String source, boolean ignored, DenyList deny) {
        if (!Files.isDirectory(root)) {
            return List.of();
        }
        List<Found> out = new ArrayList<>();
        try (Stream<Path> s = Files.list(root)) {
            for (Path d : s.sorted(Comparator.comparing(Path::toString)).toList()) {
                String n = d.getFileName().toString();
                if (NAME.matcher(n).matches() && Files.isDirectory(d) && Files.isRegularFile(d.resolve("agent.json"))) {
                    out.add(new Found(
                            n,
                            source,
                            d,
                            ignored,
                            DeniedDefinitions.of(deny, "agents", source).names(d, n, FILES)));
                }
            }
        } catch (IOException e) {
            return List.of();
        }
        return out;
    }

    /** The agent named {@code name}, read and checked; unknown, ignored or invalid agents stop start-up. */
    public static AgentDefinition resolve(Path home, Path workspace, boolean trusted, String name)
            throws ConfigException {
        return resolve(home, workspace, trusted, name, new DenyList(List.of()));
    }

    /** As above, for the user: of one that {@code deny} names the reason is given. */
    public static AgentDefinition resolve(Path home, Path workspace, boolean trusted, String name, DenyList deny)
            throws ConfigException {
        return resolve(home, workspace, trusted, name, deny, true);
    }

    /**
     * @param user whether the user asked. The model learns only what the name itself tells: an agent hidden for one of its
     *     files is unknown to it
     */
    static AgentDefinition resolve(Path home, Path workspace, boolean trusted, String name, DenyList deny, boolean user)
            throws ConfigException {
        List<Found> all = find(home, workspace, trusted, deny);
        for (Found f : all) {
            if (f.name().equals(name) && !f.denied()) {
                if (f.ignored()) {
                    throw new ConfigException(
                            "agent \"" + name + "\" is in .jharness/agents of a project you haven't trusted;"
                                    + " trust the project to use it");
                }
                return read(f);
            }
        }
        DeniedDefinitions denied = DeniedDefinitions.of(deny, "agents", "project");
        if (NAME.matcher(name).matches() && (denied.names(name) || denied.names(name + "/agent.json"))
                || user && all.stream().anyMatch(f -> f.name().equals(name) && f.denied())) {
            throw new ConfigException("agent \"" + name + "\" " + DeniedDefinitions.WHY);
        }
        List<String> known = all.stream().filter(Found::loads).map(Found::name).toList();
        throw new ConfigException("unknown agent \"" + name + "\""
                + (known.isEmpty()
                        ? " (no agents in ~/.jharness/agents or .jharness/agents)"
                        : " (agents: " + String.join(", ", known) + ")"));
    }

    /** Reads and checks one agent folder. */
    public static AgentDefinition read(Found f) throws ConfigException {
        Path file = f.dir().resolve("agent.json");
        String where = f.source().equals("user")
                ? "~/.jharness/agents/" + f.name() + "/agent.json"
                : ".jharness/agents/" + f.name() + "/agent.json";
        if (f.source().equals("user")) {
            // Spec 177, F-03: another user's change to an agent would set its prompt, helpers and model.
            try {
                UserFiles.check(
                        f.dir().getParent(),
                        f.dir(),
                        file,
                        f.dir().resolve("prompt.md"),
                        f.dir().resolve("helpers.js"));
            } catch (IOException e) {
                throw new ConfigException(where + ": " + e.getMessage());
            }
        }
        if (f.source().equals("project") && dev.jharness.config.ProjectFolder.link(file) != null) {
            throw new ConfigException(
                    where + ": is behind a link; a project's agents load only from real folders and files");
        }
        JsonNode root;
        try {
            root = Json.parse(Files.readString(file, StandardCharsets.UTF_8));
        } catch (IOException | IllegalArgumentException e) {
            throw new ConfigException(where + ": " + e.getMessage());
        }
        if (!root.isObject()) {
            throw new ConfigException(where + ": top level must be an object");
        }
        for (var e : root.properties()) {
            if (!KEYS.contains(e.getKey())) {
                throw new ConfigException(where + ": unknown key \"" + e.getKey() + "\" (known: "
                        + String.join(", ", new TreeSet<>(KEYS)) + ")");
            }
        }
        String description = text(root, "description", where);
        if (description == null || description.isBlank() || description.length() > 200) {
            throw new ConfigException(where + ": \"description\" must be a string of 1 to 200 characters");
        }
        String model = text(root, "model", where);
        Set<String> tools = null;
        JsonNode t = root.get("tools");
        if (t != null) {
            if (!t.isArray()) {
                throw new ConfigException(where + ": \"tools\" must be a list of api methods");
            }
            tools = new LinkedHashSet<>();
            tools.add("readContext");
            tools.add("help");
            for (JsonNode x : t) {
                if (!x.isTextual() || !API.contains(x.asText()) && !x.asText().matches("tool:[a-z][a-z0-9-]{0,31}")) {
                    throw new ConfigException(where + ": \"tools\" entry " + x + " is not an api method ("
                            + String.join(", ", new TreeSet<>(API)) + ") or tool:NAME, such as tool:maven");
                }
                tools.add(x.asText());
            }
            tools = Set.copyOf(tools);
        }
        Integer maxSteps = null;
        JsonNode ms = root.get("maxSteps");
        if (ms != null) {
            if (!ms.isInt() || ms.asInt() < 1 || ms.asInt() > 500) {
                throw new ConfigException(where + ": \"maxSteps\" must be a whole number from 1 to 500");
            }
            maxSteps = ms.asInt();
        }
        JsonNode p = root.get("plan");
        if (p != null && !p.isBoolean()) {
            throw new ConfigException(where + ": \"plan\" must be true or false");
        }
        String mode = text(root, "mode", where);
        if (mode != null && !dev.jharness.config.PermissionSettings.MODES.contains(mode)) {
            throw new ConfigException(where + ": \"mode\" must be ask, accept-edits, plan or auto");
        }
        if (p != null && p.asBoolean()) {
            if (mode != null && !mode.equals("plan")) {
                throw new ConfigException(where + ": \"plan\": true and \"mode\": \"" + mode + "\" disagree");
            }
            mode = "plan";
        }
        return new AgentDefinition(
                f.name(),
                f.source(),
                f.dir(),
                description.strip(),
                model,
                tools,
                maxSteps,
                mode,
                optional(f.dir().resolve("prompt.md"), where),
                optional(f.dir().resolve("helpers.js"), where));
    }

    private static String text(JsonNode root, String key, String where) throws ConfigException {
        JsonNode n = root.get(key);
        if (n == null || n.isNull()) {
            return null;
        }
        if (!n.isTextual()) {
            throw new ConfigException(where + ": \"" + key + "\" must be a string");
        }
        return n.asText();
    }

    /** A regular file next to {@code agent.json}, at most {@value #MAX_FILE_BYTES} bytes, or null. Symlinks are not followed. */
    private static String optional(Path f, String where) throws ConfigException {
        if (!Files.exists(f, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
            return null;
        }
        String name = f.getFileName().toString();
        try {
            if (!Files.isRegularFile(f, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                throw new ConfigException(
                        where.replace("agent.json", name) + ": must be a regular file, not a link or folder");
            }
            if (Files.size(f) > MAX_FILE_BYTES) {
                throw new ConfigException(
                        where.replace("agent.json", name) + ": larger than " + MAX_FILE_BYTES / 1024 + " KB");
            }
            String s = Files.readString(f, StandardCharsets.UTF_8);
            return s.isBlank() ? null : s;
        } catch (IOException e) {
            throw new ConfigException(where.replace("agent.json", name) + ": " + e.getMessage());
        }
    }

    /** {@code /agent}: one line per agent, the current one marked. */
    public static List<String> describe(Path home, Path workspace, boolean trusted, String current) {
        List<String> out = new ArrayList<>();
        out.add((current == null ? "* " : "  ") + "default  the built-in agent");
        for (Found f : find(home, workspace, trusted)) {
            String mark = f.name().equals(current) ? "* " : "  ";
            if (f.ignored()) {
                out.add(mark + f.name() + "  (project, ignored: the project isn't trusted)");
                continue;
            }
            try {
                AgentDefinition d = read(f);
                out.add(mark + f.name() + "  (" + f.source() + ") " + d.description());
            } catch (ConfigException e) {
                out.add(mark + f.name() + "  (" + f.source() + ", invalid) " + e.getMessage());
            }
        }
        return out;
    }
}
