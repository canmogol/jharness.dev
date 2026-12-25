package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.ConfigException;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.DenyList;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.function.Supplier;

/**
 * Spec 080: {@code api.customAgents}, {@code api.saveAgent} and {@code api.deleteAgent}. A request is checked as loading
 * would, on a staged copy, so the user is asked only about an agent that loads; every change is a {@code CONFIG} change,
 * always asked. An agent can only narrow: its {@code tools} can't be wider than the saving agent's own.
 */
final class AgentStore {

    static final List<String> FILES = List.of(AgentDefinition.FILES);
    static final Set<String> FIELDS =
            Set.of("name", "description", "prompt", "helpers", "model", "tools", "maxSteps", "mode", "scope");

    /** A checked change: the folder, the new files (empty for a delete), the text the question shows and its summary. */
    record Change(Path dir, String name, String scope, Map<String, String> files, String text, String summary) {

        boolean delete() {
            return files.isEmpty();
        }

        String shown() {
            return (scope.equals("user") ? "~/.jharness/agents/" : ".jharness/agents/") + name + "/";
        }

        ObjectNode detail() {
            return Json.object()
                    .put("path", shown())
                    .put("name", name)
                    .put("scope", scope)
                    .put("text", text);
        }
    }

    private final Path home;
    private final Path workspace;
    private final boolean trusted;
    private final DenyList deny;
    private final Predicate<String> knownModel;
    /** The {@code api} methods an agent may call, by agent name; null for all. */
    private final Function<String, Set<String>> toolsOf;

    private final EventBus bus;
    private final Supplier<Origin> origin;

    AgentStore(
            Path home,
            Path workspace,
            boolean trusted,
            DenyList deny,
            Predicate<String> knownModel,
            Function<String, Set<String>> toolsOf,
            EventBus bus,
            Supplier<Origin> origin) {
        this.home = home;
        this.workspace = workspace;
        this.trusted = trusted;
        this.deny = deny;
        this.knownModel = knownModel;
        this.toolsOf = toolsOf;
        this.bus = bus;
        this.origin = origin;
    }

    static Path userFolder(Path home) {
        return home.resolve(".jharness").resolve("agents");
    }

    static Path projectFolder(Path workspace) {
        return workspace.resolve(".jharness").resolve("agents");
    }

    /** {@code api.customAgents()} (AC-01). */
    String list() {
        var o = Json.object();
        var a = o.putArray("agents");
        var e = o.putArray("errors");
        for (AgentDefinition.Found f : AgentDefinition.find(home, workspace, trusted, deny)) {
            if (f.denied()) {
                continue; // the user's list says why
            }
            String path = (f.source().equals("user") ? "~/.jharness/agents/" : ".jharness/agents/") + f.name() + "/";
            if (f.ignored()) {
                e.addObject().put("path", path).put("error", "ignored: the project isn't trusted");
                continue;
            }
            try {
                AgentDefinition d = AgentDefinition.read(f);
                var x = a.addObject()
                        .put("name", d.name())
                        .put("scope", d.source())
                        .put("description", d.description());
                if (d.model() == null) {
                    x.putNull("model");
                } else {
                    x.put("model", d.model());
                }
                if (d.tools() == null) {
                    x.putNull("tools");
                } else {
                    var t = x.putArray("tools");
                    new TreeSet<>(d.tools()).forEach(t::add);
                }
                if (d.maxSteps() == null) {
                    x.putNull("maxSteps");
                } else {
                    x.put("maxSteps", d.maxSteps());
                }
                if (d.mode() == null) {
                    x.putNull("mode");
                } else {
                    x.put("mode", d.mode());
                }
                x.put("path", path).put("prompt", d.prompt() != null).put("helpers", d.helpers() != null);
            } catch (ConfigException ex) {
                e.addObject().put("path", path).put("error", ex.getMessage());
            }
        }
        return Json.write(o);
    }

    /** Checks a save or delete request from {@code caller}; throws {@link IllegalArgumentException} for a bad one. */
    Change check(String json, boolean delete, String caller) {
        String example = delete ? "{name: \"reviewer\"}" : "{name: \"reviewer\", description: \"…\", prompt: \"…\"}";
        JsonNode q;
        try {
            q = Json.parse(json);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("expected an object such as " + example);
        }
        if (!q.isObject()) {
            throw new IllegalArgumentException("expected an object such as " + example);
        }
        for (var it = q.fieldNames(); it.hasNext(); ) {
            String k = it.next();
            if (!(delete ? Set.of("name", "scope") : FIELDS).contains(k)) {
                throw new IllegalArgumentException("unknown field \"" + k + "\" (takes: "
                        + String.join(", ", new TreeSet<>(delete ? Set.of("name", "scope") : FIELDS)) + ")");
            }
        }
        String name = q.path("name").asText("");
        if (!AgentDefinition.NAME.matcher(name).matches()) {
            throw new IllegalArgumentException(
                    "\"name\" uses lower-case letters, digits and '-', at most 40 (it's the folder's name)");
        }
        String scope = q.path("scope").asText(defaultScope(name, delete));
        if (!scope.equals("project") && !scope.equals("user")) {
            throw new IllegalArgumentException("\"scope\" is project or user");
        }
        if (scope.equals("project") && dev.jharness.config.ProjectFolder.savesToUsers(home, workspace, "agents")) {
            // The workspace is the home folder: the file counts in every project, so the question names it as the
            // user's.
            scope = "user";
        }
        if (scope.equals("project") && !trusted) {
            throw new IllegalArgumentException(
                    "this project isn't trusted, so its agents don't load; use scope \"user\"");
        }
        Path root = scope.equals("user") ? userFolder(home) : projectFolder(workspace);
        Path dir = root.resolve(name);
        Map<String, String> files = delete ? Map.of() : files(q);
        // An agent always has an agent.json, so its name decides for a delete too.
        java.util.Set<String> touched = new java.util.HashSet<>(files.keySet());
        touched.add("agent.json");
        DeniedDefinitions.refuse(
                DeniedDefinitions.of(deny, "agents", scope).refuses(dir, name, touched, AgentDefinition.FILES),
                "agent",
                name);
        checkFolders(root, dir);
        String shown = (scope.equals("user") ? "~/.jharness/agents/" : ".jharness/agents/") + name + "/";
        boolean exists = Files.isRegularFile(dir.resolve("agent.json"), LinkOption.NOFOLLOW_LINKS);
        if (delete) {
            if (!exists) {
                throw new IllegalArgumentException(
                        "there is no " + (q.has("scope") ? scope + " " : "") + "agent " + name);
            }
            StringBuilder text = new StringBuilder();
            for (String f : FILES) {
                String t = read(dir.resolve(f));
                if (t != null) {
                    text.append(f).append(":\n").append(t.strip()).append("\n\n");
                }
            }
            return new Change(
                    dir,
                    name,
                    scope,
                    Map.of(),
                    text.toString().strip(),
                    "delete the agent " + name + " (" + shown + ")");
        }
        AgentDefinition def = stage(name, scope, files);
        if (def.model() != null && !knownModel.test(def.model())) {
            throw new IllegalArgumentException(
                    "\"model\" " + def.model() + " isn't a model profile; api.models() lists them");
        }
        Set<String> mine = toolsOf.apply(caller);
        if (mine != null) {
            if (def.tools() == null) {
                throw new IllegalArgumentException(
                        "you may use only some api methods, so the agent must list its \"tools\", within yours: "
                                + String.join(", ", new TreeSet<>(mine)));
            }
            List<String> wider = def.tools().stream()
                    .filter(t -> !t.equals("readContext") && !t.equals("help") && !mine.contains(t))
                    .sorted()
                    .toList();
            if (!wider.isEmpty()) {
                throw new IllegalArgumentException(
                        "an agent can't use api methods you can't: " + String.join(", ", wider));
            }
        }
        StringBuilder text = new StringBuilder();
        files.forEach((f, t) -> text.append(f).append(":\n").append(t.strip()).append("\n\n"));
        return new Change(
                dir,
                name,
                scope,
                files,
                text.toString().strip(),
                (exists ? "replace" : "save") + " the agent " + name + " (" + shown + ")");
    }

    /** The agent's files from the request: {@code agent.json} always, the others when given. */
    private static Map<String, String> files(JsonNode q) {
        ObjectNode a = Json.object();
        if (!q.path("description").isTextual()) {
            throw new IllegalArgumentException("\"description\" says what the agent is for, in 1 to 200 characters");
        }
        a.put("description", q.get("description").asText());
        for (String k : new String[] {"model", "mode"}) {
            if (q.hasNonNull(k)) {
                if (!q.get(k).isTextual()) {
                    throw new IllegalArgumentException("\"" + k + "\" must be a string");
                }
                a.put(k, q.get(k).asText());
            }
        }
        if (q.hasNonNull("tools")) {
            a.set("tools", q.get("tools"));
        }
        if (q.hasNonNull("maxSteps")) {
            a.set("maxSteps", q.get("maxSteps"));
        }
        Map<String, String> files = new LinkedHashMap<>();
        try {
            files.put("agent.json", Json.MAPPER.writerWithDefaultPrettyPrinter().writeValueAsString(a) + "\n");
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new IllegalArgumentException(e.getMessage());
        }
        for (String[] f : new String[][] {{"prompt", "prompt.md"}, {"helpers", "helpers.js"}}) {
            if (q.hasNonNull(f[0])) {
                if (!q.get(f[0]).isTextual()) {
                    throw new IllegalArgumentException("\"" + f[0] + "\" must be a string");
                }
                String t = q.get(f[0]).asText();
                if (!t.isBlank()) {
                    files.put(f[1], t.endsWith("\n") ? t : t + "\n");
                }
            }
        }
        return files;
    }

    /** Writes the files to a temporary folder and reads them as loading would; throws why they wouldn't load. */
    private static AgentDefinition stage(String name, String scope, Map<String, String> files) {
        Path tmp = null;
        try {
            tmp = Files.createTempDirectory("jharness-agent-");
            Path d = Files.createDirectory(tmp.resolve(name));
            for (var f : files.entrySet()) {
                Files.writeString(d.resolve(f.getKey()), f.getValue(), StandardCharsets.UTF_8);
            }
            return AgentDefinition.read(new AgentDefinition.Found(name, scope, d, false));
        } catch (ConfigException e) {
            throw new IllegalArgumentException("the agent wouldn't load: " + e.getMessage());
        } catch (IOException e) {
            throw new IllegalArgumentException("the agent can't be checked: " + e.getMessage());
        } finally {
            if (tmp != null) {
                dev.jharness.lsp.NonBlockingFolder.deleteTree(tmp);
            }
        }
    }

    /** After the user's yes: writes or removes the files, and says what happened, as JSON. */
    String apply(Change c) throws IOException {
        checkFolders(c.dir().getParent(), c.dir());
        String change;
        if (c.delete()) {
            for (String f : FILES) {
                Files.deleteIfExists(c.dir().resolve(f));
            }
            try (var s = Files.list(c.dir())) {
                if (s.findAny().isEmpty()) {
                    Files.delete(c.dir());
                }
            }
            change = "deleted";
        } else {
            change = Files.exists(c.dir().resolve("agent.json"), LinkOption.NOFOLLOW_LINKS) ? "replaced" : "saved";
            Files.createDirectories(c.dir());
            checkFolders(c.dir().getParent(), c.dir());
            for (String f : FILES) {
                String text = c.files().get(f);
                if (text == null) {
                    Files.deleteIfExists(c.dir().resolve(f));
                } else {
                    write(c.dir().resolve(f), text);
                }
            }
        }
        bus.publish(
                origin.get(),
                "agent.changed",
                Json.object().put("name", c.name()).put("scope", c.scope()).put("change", change));
        return Json.write(
                Json.object().put("agent", c.name()).put("change", change).put("path", c.shown()));
    }

    private static void write(Path f, String text) throws IOException {
        if (Files.exists(f, LinkOption.NOFOLLOW_LINKS) && !Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) {
            throw new IllegalArgumentException(f.getFileName() + " isn't a regular file");
        }
        Path tmp = Files.createTempFile(f.getParent(), "." + f.getFileName(), ".tmp");
        try {
            Files.writeString(tmp, text, StandardCharsets.UTF_8);
            try {
                Files.setPosixFilePermissions(tmp, PosixFilePermissions.fromString("rw-r--r--"));
            } catch (UnsupportedOperationException e) {
                // Not a POSIX file system.
            }
            Files.move(tmp, f, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } finally {
            Files.deleteIfExists(tmp);
        }
    }

    /**
     * The scope of a call that gives none: the project, but for a delete where only the user has one. A project's own on the
     * deny list is left out, so that the user's of the same name can be saved and deleted.
     */
    private String defaultScope(String name, boolean delete) {
        Path project = projectFolder(workspace).resolve(name);
        boolean hidden = DeniedDefinitions.of(deny, "agents", "project")
                .refuses(project, name, Set.of("agent.json"), AgentDefinition.FILES);
        if (!hidden
                && (!delete
                        || trusted && Files.isRegularFile(project.resolve("agent.json"), LinkOption.NOFOLLOW_LINKS))) {
            return "project";
        }
        if (Files.isRegularFile(userFolder(home).resolve(name).resolve("agent.json"), LinkOption.NOFOLLOW_LINKS)) {
            return "user";
        }
        return trusted || !delete ? "project" : "user";
    }

    private static String read(Path f) {
        if (!Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) {
            return null;
        }
        try {
            return Files.readString(f, StandardCharsets.UTF_8);
        } catch (IOException e) {
            return null;
        }
    }

    /** The agents folder, its parent and the agent's folder must not be links, so a write can't land elsewhere. */
    private static void checkFolders(Path root, Path dir) {
        for (Path p : new Path[] {root.getParent(), root, dir}) {
            if (Files.isSymbolicLink(p)) {
                throw new IllegalArgumentException(p + " is a link; JHarness doesn't write through it");
            }
            if (Files.exists(p, LinkOption.NOFOLLOW_LINKS) && !Files.isDirectory(p, LinkOption.NOFOLLOW_LINKS)) {
                throw new IllegalArgumentException(p + " isn't a folder");
            }
        }
    }
}
