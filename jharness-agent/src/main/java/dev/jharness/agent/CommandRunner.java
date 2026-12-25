package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.sandbox.AgentIsolate;
import dev.jharness.sandbox.ApiServices;
import dev.jharness.sandbox.IsolateManager;
import dev.jharness.sandbox.RunResult;
import dev.jharness.security.DenyList;
import dev.jharness.security.UserFiles;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Slash commands (spec 035, D-074): {@code NAME.md} prompt templates and {@code NAME.js} commands in
 * {@code ~/.jharness/commands/} and, in a trusted project, {@code .jharness/commands/}. A template's text,
 * with {@code $ARGUMENTS} replaced, becomes the prompt. A JS command's {@code run(args)} returns a prompt
 * string, {@code {prompt}}, {@code {print}} or nothing; {@code const description} or a first-line {@code //} comment
 * describes it (spec 079). It runs in its own isolate with the subagent
 * limits, and its {@code api} calls go through the gate and the hooks.
 */
public final class CommandRunner {

    static final Pattern NAME = Pattern.compile("[a-z][a-z0-9-]{0,39}");
    static final long MAX_FILE_BYTES = 64 * 1024;
    static final Pattern FRONT = Pattern.compile("\\A---\\n(.*?)\\n---\\n?", Pattern.DOTALL);

    /**
     * One command. {@code kind} is {@code md} or {@code js}.
     *
     * @param args the choices Tab offers for its argument (spec 041), from {@code args:} or a JS {@code args} array
     */
    public record Command(
            String name, String source, String kind, Path file, String description, String body, List<String> args) {

        public Command {
            args = List.copyOf(args);
        }
    }

    static final int MAX_ARGS = 50;
    static final Pattern ARG = Pattern.compile("[^\\s]{1,60}");

    /** What a command gives: a prompt to send to the agent, text to show, or nothing. */
    public record Expansion(String prompt, String print) {}

    private final Map<String, Command> commands = new TreeMap<>();
    private final Map<String, String> errors = new TreeMap<>();
    /** The files the deny list names, apart from {@link #errors}, which the agent reads too. */
    private final Map<String, String> denied = new TreeMap<>();

    private final Settings settings;
    private final EventBus bus;
    private final TurnCounter turns;
    private volatile ApiServices services;

    /** Where each isolate is while it runs, so that the session can stop it. */
    private final Set<AgentIsolate> running;

    private CommandRunner(Settings settings, EventBus bus, TurnCounter turns, Set<AgentIsolate> running) {
        this.settings = settings;
        this.bus = bus;
        this.turns = turns;
        this.running = running;
    }

    private RunResult run(AgentIsolate iso, String js) {
        running.add(iso);
        try {
            return iso.run(js, services);
        } finally {
            running.remove(iso);
        }
    }

    static Path userFolder(Path home) {
        return home.resolve(".jharness").resolve("commands");
    }

    static Path projectFolder(Path workspace) {
        return workspace.resolve(".jharness").resolve("commands");
    }

    /** Spec 069: commands are {@code /c-NAME}, so a file may take any name, a built-in's too. */
    static CommandRunner load(
            Path home,
            Path workspace,
            boolean trusted,
            DenyList deny,
            Settings settings,
            EventBus bus,
            TurnCounter turns,
            ApiServices services,
            Set<AgentIsolate> running) {
        CommandRunner r = new CommandRunner(settings, bus, turns, running);
        r.services = services;
        r.read(userFolder(home), "user", deny);
        if (trusted && dev.jharness.config.ProjectFolder.loads(home, workspace, "commands")) {
            r.read(projectFolder(workspace), "project", deny);
        }
        var e = Json.object();
        var names = e.putArray("commands");
        r.commands
                .values()
                .forEach(c -> names.addObject()
                        .put("name", c.name())
                        .put("source", c.source())
                        .put("kind", c.kind()));
        if (!r.errors.isEmpty()) {
            var errs = e.putObject("errors");
            r.errors.forEach(errs::put);
        }
        bus.publish(turns.get(), "commands.loaded", e);
        return r;
    }

    private void read(Path dir, String source, DenyList deny) {
        if (!Files.isDirectory(dir, LinkOption.NOFOLLOW_LINKS)) {
            return;
        }
        List<Path> files;
        try (var s = Files.list(dir)) {
            files = s.filter(p -> p.getFileName().toString().matches(".+\\.(md|js)"))
                    .sorted()
                    .toList();
        } catch (IOException e) {
            return;
        }
        DeniedDefinitions definitions = DeniedDefinitions.of(deny, "commands", source);
        for (Path f : files) {
            String fn = f.getFileName().toString();
            String kind = fn.endsWith(".md") ? "md" : "js";
            String name = fn.substring(0, fn.length() - kind.length() - 1);
            String shown = (source.equals("user") ? "~/.jharness/commands/" : ".jharness/commands/") + fn;
            if (definitions.names(fn)) {
                denied.put(shown, DeniedDefinitions.WHY);
                continue;
            }
            try {
                if (!NAME.matcher(name).matches()) {
                    throw new IOException(
                            "command names use lower-case letters, digits and '-', starting with a letter");
                }
                if (!Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) {
                    throw new IOException("must be a regular file, not a link");
                }
                if (Files.size(f) > MAX_FILE_BYTES) {
                    throw new IOException("is larger than 64 KB");
                }
                if (source.equals("user")) {
                    // Spec 179 (D-215): the shared check: owned by the user or root, and neither it nor its folder
                    // writable by others.
                    UserFiles.check(dir, f);
                }
                String text = Files.readString(f, StandardCharsets.UTF_8);
                Command c = kind.equals("md") ? template(name, source, f, text) : script(name, source, f, text);
                Command before = commands.get(name);
                if (before != null && before.source().equals(source)) {
                    throw new IOException(
                            "/" + name + " is defined twice (" + before.file().getFileName() + " and " + fn + ")");
                }
                commands.put(name, c);
                errors.remove(name);
            } catch (IOException | RuntimeException e) {
                errors.put(shown, e.getMessage());
            }
        }
    }

    private static Command template(String name, String source, Path f, String text) throws IOException {
        String desc = "";
        List<String> args = new ArrayList<>();
        String body = text;
        Matcher m = FRONT.matcher(text.replace("\r\n", "\n"));
        if (m.find()) {
            for (String line : m.group(1).split("\n")) {
                if (line.startsWith("description:")) {
                    desc = line.substring("description:".length()).strip();
                } else if (line.startsWith("args:")) {
                    String v = line.substring("args:".length()).strip();
                    if (v.startsWith("[") && v.endsWith("]")) {
                        v = v.substring(1, v.length() - 1);
                    }
                    for (String a : v.split(",")) {
                        String x = a.strip();
                        if (x.length() >= 2
                                && (x.startsWith("\"") && x.endsWith("\"") || x.startsWith("'") && x.endsWith("'"))) {
                            x = x.substring(1, x.length() - 1);
                        }
                        if (!x.isEmpty()) {
                            args.add(x);
                        }
                    }
                }
            }
            body = text.replace("\r\n", "\n").substring(m.end());
        } else {
            String first = text.strip().lines().findFirst().orElse("");
            desc = first.length() > 80 ? first.substring(0, 80) + "…" : first;
        }
        return new Command(name, source, "md", f, desc, body, checkArgs(args));
    }

    /** A JS command: checked once in an isolate; its {@code description} variable, if any, describes it. */
    private Command script(String name, String source, Path f, String text) throws IOException {
        try (AgentIsolate iso = isolate(name)) {
            RunResult probe = run(
                    iso,
                    text + "\n;JSON.stringify([typeof run, typeof description === 'string' ? description : '', "
                            + "typeof args !== 'undefined' && Array.isArray(args) ? args.map(String) : []])");
            if (!probe.ok()) {
                throw new IOException("doesn't run: " + (probe.error() != null ? probe.error() : probe.status()));
            }
            JsonNode v = parse(probe.value());
            if (!v.get(0).asText().equals("function")) {
                throw new IOException("defines no run(args) function");
            }
            List<String> args = new ArrayList<>();
            v.get(2).forEach(a -> args.add(a.asText()));
            String description = v.get(1).asText();
            if (description.isEmpty()) {
                // Spec 079: as for functions, a first-line // comment describes the command when no const description
                // does.
                description = commentDescription(text);
            }
            return new Command(name, source, "js", f, description, text, checkArgs(args));
        }
    }

    /** The text of a first-line {@code //} comment, cut at 80 characters; empty without one. */
    static String commentDescription(String text) {
        String first = text.strip().lines().findFirst().orElse("").strip();
        if (!first.startsWith("//") || first.startsWith("///")) {
            return "";
        }
        String d = first.substring(2).strip();
        return d.length() > 80 ? d.substring(0, 80) + "…" : d;
    }

    private AgentIsolate isolate(String name) {
        return new IsolateManager(settings.sandbox(), bus, TurnCounter.following("command-" + name, turns))
                .create("command-" + name, "subagent");
    }

    private static JsonNode parse(String value) {
        return Json.parse(value);
    }

    public Map<String, Command> commands() {
        return Map.copyOf(commands);
    }

    /**
     * Spec 069: checks a command's text before it is saved, as loading it would; throws with the reason. A JS command runs
     * once in an isolate, as at load.
     */
    void check(String name, String kind, Path file, String text, dev.jharness.security.PermissionGate gate)
            throws IOException {
        if (kind.equals("md")) {
            template(name, "check", file, text);
            return;
        }
        // The user hasn't seen this text yet: while it loads, every change is refused and no hook runs; its other calls
        // go
        // through the gate of the caller that asked to save it (a plugin's, a narrowed agent's), never the session's.
        ApiServices full = services;
        ApiServices quiet = new ApiServices(
                full.files(),
                op -> op.kind().changesState()
                        ? dev.jharness.security.Decision.deny("a command only loads to be checked; it changes nothing")
                        : gate.decide(op),
                full.bus(),
                full.origin(),
                full.search(),
                full.git(),
                null,
                null,
                full.http(),
                null,
                null,
                null,
                null);
        CommandRunner probe = new CommandRunner(settings, bus, turns, running);
        probe.services = quiet;
        probe.script(name, "check", file, text);
    }

    private static List<String> checkArgs(List<String> args) throws IOException {
        if (args.size() > MAX_ARGS) {
            throw new IOException("args lists more than " + MAX_ARGS + " choices");
        }
        for (String a : args) {
            if (!ARG.matcher(a).matches()) {
                throw new IOException("args: each choice is one word of up to 60 characters, not \"" + a + "\"");
            }
        }
        return List.copyOf(new java.util.LinkedHashSet<>(args));
    }

    /** The files that didn't load, by shown path, with the reason; not those the deny list names. */
    public Map<String, String> errors() {
        return Map.copyOf(errors);
    }

    /** As {@link #errors}, for the user: those the deny list names too. */
    public Map<String, String> allErrors() {
        Map<String, String> all = new TreeMap<>(errors);
        all.putAll(denied);
        return all;
    }

    public Command get(String name) {
        return commands.get(name);
    }

    /** Expands {@code /name args}; throws with a message the user can read when the command fails. */
    public Expansion run(String name, String args) {
        Command c = commands.get(name);
        if (c == null) {
            throw new IllegalArgumentException("no command /" + name);
        }
        long t0 = System.nanoTime();
        Expansion x;
        try {
            x = c.kind().equals("md")
                    ? new Expansion(c.body().replace("$ARGUMENTS", args).strip(), null)
                    : runScript(c, args);
        } catch (RuntimeException e) {
            bus.publish(
                    turns.get(),
                    "command.ran",
                    Json.object()
                            .put("name", name)
                            .put("from", c.source())
                            .put("kind", c.kind())
                            .put("outcome", "error")
                            .put("error", String.valueOf(e.getMessage())));
            throw e;
        }
        bus.publish(
                turns.get(),
                "command.ran",
                Json.object()
                        .put("name", name)
                        .put("from", c.source())
                        .put("kind", c.kind())
                        .put("outcome", x.prompt() != null ? "prompt" : x.print() != null ? "print" : "none")
                        .put("durationMs", (System.nanoTime() - t0) / 1_000_000));
        return x;
    }

    private Expansion runScript(Command c, String args) {
        String js = c.body() + "\n;(function () { const r = run("
                + Json.write(Json.MAPPER.getNodeFactory().textNode(args))
                + "); return r === undefined || r === null ? 'null' : JSON.stringify(r); })()";
        RunResult r;
        try (AgentIsolate iso = isolate(c.name())) {
            r = run(iso, js);
        }
        if (!r.ok()) {
            throw new IllegalStateException(
                    "/" + c.name() + " failed: " + (r.error() != null ? r.error() : r.status()));
        }
        JsonNode v = parse(r.value());
        if (v.isTextual()) {
            return new Expansion(v.asText(), null);
        }
        if (v.isObject() && v.hasNonNull("prompt")) {
            return new Expansion(v.get("prompt").asText(), null);
        }
        if (v.isObject() && v.hasNonNull("print")) {
            return new Expansion(null, v.get("print").asText());
        }
        return new Expansion(null, null);
    }

    /** {@code /commands} and {@code /help}: one line per command. */
    public List<String> describe() {
        List<String> out = new ArrayList<>();
        for (Command c : commands.values()) {
            out.add(String.format(
                    "  %-15s %s%s",
                    "/c-" + c.name(),
                    c.description().isEmpty() ? "(" + c.kind() + ")" : c.description(),
                    c.source().equals("project") ? " [project]" : ""));
        }
        return out;
    }
}
