package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.CheckSettings;
import dev.jharness.config.Settings;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.llm.ChatMessage;
import dev.jharness.sandbox.RunResult;
import dev.jharness.security.AnyCase;
import dev.jharness.security.DenyList;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.PermissionGate;
import dev.jharness.security.Workspace;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.Supplier;

/** The original's answers to compare.ts's questions. */
public final class Answers {
    static Path base;

    public static void main(String[] args) throws Exception {
        base = Path.of(args[2]).toAbsolutePath();
        try (var in = Files.newBufferedReader(Path.of(args[0]));
                var out = Files.newBufferedWriter(Path.of(args[1]))) {
            for (String line; (line = in.readLine()) != null; ) {
                JsonNode q = Json.parse(line);
                String a = tried(() -> answer(q));
                // Escaped, as half a surrogate pair can't be written.
                for (char c : Json.write(Json.object().put("a", a)).toCharArray()) {
                    out.write(c < 128 ? String.valueOf(c) : String.format("\\u%04x", (int) c));
                }
                out.write('\n');
            }
        }
    }

    interface Asked {
        String get() throws Exception;
    }

    static String tried(Asked a) {
        try {
            return a.get();
        } catch (Exception e) {
            return "E: " + e.getMessage();
        }
    }

    static String text(JsonNode n) {
        return n == null || n.isNull() ? null : n.asText();
    }

    static List<String> texts(JsonNode n) {
        List<String> l = new ArrayList<>();
        n.forEach(x -> l.add(x.asText()));
        return l;
    }

    static final Supplier<Origin> ORIGIN = () -> Origin.main(1);

    static String answer(JsonNode q) throws Exception {
        String t = text(q.get("text"));
        return switch (q.get("kind").asText()) {
            case "blocks", "replies" -> JsBlocks.find(t).map(f -> f.ignored() + "|" + f.fenceMissing() + "|" + f.code()).orElse("none") + "|" + JsBlocks.unrun(t);
            case "trouble" -> ModelTrouble.what(text(q.get("reason")), text(q.get("message"))) + "|" + ModelTrouble.retryLine(q.get("body")) + "|"
                    + ModelTrouble.failed(q.get("body")) + "|" + ModelTrouble.shortCause(q.get("body"));
            case "change" -> {
                var c = new ExtensionChange(t, "x", q.get("scope").asText(), q.get("what").asText(), "why");
                yield c.pending() + "|" + c.done();
            }
            case "front" -> tried(() -> {
                var f = SkillLibrary.front(t);
                return f.name() + "|" + f.description() + "|" + f.body();
            });
            case "function" -> tried(() -> {
                var f = FunctionLibrary.parse(q.get("name").asText(), "user", Path.of("x"), t);
                return f.description() + "|" + f.signature() + "|" + f.line() + "|" + f.code();
            });
            case "comment" -> CommandRunner.commentDescription(t);
            case "manifest" -> tried(() -> manifest(PluginLibrary.manifest(t)));
            case "result" -> tried(() -> {
                var r = PluginResult.parse("p", t);
                return r.hasState() + "|" + r.state() + "|" + r.hasDisplay() + "|" + r.display() + "|" + r.emit() + "|" + r.actions();
            });
            case "rules" -> {
                StringBuilder b = new StringBuilder();
                List<InstructionFiles.File> fs = new ArrayList<>();
                texts(q.get("texts")).forEach(x -> fs.add(new InstructionFiles.File("f" + fs.size(), x)));
                HookFromRule.rules(fs).forEach(r -> b.append(r.file()).append(": ").append(r.text()).append('\n'));
                yield b.toString();
            }
            case "draft" -> HookFromRule.prompt(t, text(q.get("file")));
            case "reply" -> {
                var r = HookFromRule.parse(t);
                StringBuilder b = new StringBuilder(r.name() + "|" + r.source() + "|" + r.cannot() + "|" + r.problem());
                r.cases().forEach(c -> b.append('\n').append(c.expect() + "|" + c.api() + "|" + c.kind() + "|" + c.summary() + "|" + Json.write(c.detail()) + "|"
                        + HookFromRule.line(new HookFromRule.CaseResult(c, "block", "why", true))));
                yield b.toString();
            }
            case "prompt" -> prompt(q);
            case "tools" -> SystemPrompt.tools(t);
            case "mcp" -> SystemPrompt.mcp(t);
            case "trim" -> Checks.trim(t, q.get("cap").asInt()) + "|" + Checks.summary(t) + "|" + Checks.seconds(q.get("ms").asLong());
            case "globs" -> String.valueOf(Checks.matches(texts(q.get("globs")), texts(q.get("paths"))));
            case "check" -> {
                var c = new CheckSettings.Check("l", q.get("tool").asText(), Json.parseObject("{\"op\":1}"), List.of());
                var r = Checks.result(c, "afterEdit", new RunResult(q.get("status").asText(), t, text(q.get("error")), 0, text(q.get("limit")), "", 5), 7, "main");
                yield Checks.code(c) + "|" + r.outcome() + "|" + r.exitCode() + "|" + r.timedOut() + "|" + r.durationMs() + "|" + r.summary() + "|" + r.output();
            }
            case "stop" -> stop(q);
            case "plan" -> plan(q);
            case "state" -> tried(() -> state(SessionState.parse(t)));
            case "names" -> FolderInstructions.names(texts(q.get("listed"))) + "|" + FolderInstructions.chain(t) + "|" + Mentions.find(t) + "|" + Mentions.fenced(t) + "|" + Mentions.cut(t, q.get("max").asInt())
                    + "|" + Mentions.budget(q.get("window").asInt());
            case "head" -> String.valueOf(GitHead.parse(t));
            case "scene" -> scene(q);
            default -> throw new IllegalStateException("what?");
        };
    }

    static String manifest(PluginLibrary.Manifest m) {
        return m.description() + "|" + m.events() + "|" + m.tools() + "|" + m.wants("file.changed") + m.wants("turn.completed") + m.wants("file");
    }

    static String prompt(JsonNode q) {
        List<InstructionFiles.File> fs = new ArrayList<>();
        q.get("files").forEach(f -> fs.add(new InstructionFiles.File(f.get("name").asText(), f.get("text").asText())));
        JsonNode a = q.get("agent");
        AgentDefinition d = a.isNull()
                ? null
                : new AgentDefinition("a", "user", Path.of("x"), a.get("description").asText(), null, a.get("tools").isNull() ? null : new HashSet<>(texts(a.get("tools"))), null, text(a.get("mode")),
                        text(a.get("prompt")), text(a.get("helpers")));
        return SystemPrompt.build(text(q.get("context")), fs, text(q.get("user")), d);
    }

    static String stop(JsonNode q) {
        GitSteps steps = new GitSteps("main");
        TurnStop t = new TurnStop("main", steps);
        StringBuilder b = new StringBuilder();
        for (JsonNode e : q.get("events")) {
            if (e.get("type").asText().equals("STOP")) {
                t.stopping();
            } else {
                var event = new Event("e", Instant.EPOCH, "s", e.get("agent").asText(), 1, "host", e.get("type").asText(), (ObjectNode) e.get("body"));
                steps.onEvent(event);
                t.onEvent(event);
            }
            b.append(t.where(b.length() % 2 == 0)).append('\n');
        }
        for (String a : List.of("main", "sub-1")) {
            b.append(steps.ofStoppedStep(a)).append('\n');
        }
        for (String r : List.of("interrupted", "error", "done")) {
            for (int i = 0; i < 2; i++) {
                var s = t.describe(new TurnResult("", r, i, null), i == 0, false);
                b.append(s == null ? "null" : TurnStop.forPrint(Json.write(s.fields()))).append('\n');
            }
        }
        return b.toString();
    }

    static String plan(JsonNode q) {
        EventBus bus = new EventBus("s");
        StringBuilder b = new StringBuilder();
        bus.subscribe(e -> b.append(e.agent() + " " + e.type() + " " + e.body()).append('\n'));
        PlanState p = new PlanState(bus, null, null, false);
        for (JsonNode s : q.get("steps")) {
            String agent = s.get("agent").asText();
            String arg = text(s.get("arg"));
            String said = tried(() -> switch (s.get("do").asText()) {
                case "set" -> p.todos(agent, arg);
                case "clear" -> {
                    p.clearTodos(agent);
                    yield "";
                }
                case "note" -> {
                    p.addNote(String.valueOf(arg));
                    yield p.drainAgentNotes(agent);
                }
                case "take" -> p.note() + p.mode(agent);
                default -> p.userTodo(agent, s.get("do").asText(), arg);
            });
            b.append(said).append('\n');
        }
        return b.toString();
    }

    static String state(SessionState s) {
        return s.session() + "|" + s.workspace() + "|" + s.profile() + "|" + s.model() + "|" + s.turn() + "|" + s.compactedThrough() + "|" + s.forkedFrom() + "|" + s.updated() + "|" + s.firstPrompt() + "|"
                + s.conversation().stream().map(m -> m.role() + ":" + m.content()).toList();
    }

    // ---- Trees of files

    static void make(JsonNode tree) throws Exception {
        for (JsonNode e : tree) {
            Path p = base.resolve(e.get("p").asText());
            Files.createDirectories(p.getParent());
            if (e.has("link")) {
                Files.createSymbolicLink(p, Path.of(e.get("link").asText().replace("BASE", base.toString())));
            } else if (e.has("dir")) {
                Files.createDirectories(p);
            } else {
                Files.write(p, e.has("data") ? Base64.getDecoder().decode(e.get("data").asText()) : e.get("t").asText().replace("BASE", base.toString()).getBytes(StandardCharsets.UTF_8));
            }
            if (e.has("mode")) {
                Files.setPosixFilePermissions(p, PosixFilePermissions.fromString(e.get("mode").asText()));
            }
        }
    }

    /** Every name below, with what it is, its permission bits and its text. */
    static void show(Path p, StringBuilder b) throws IOException {
        List<Path> all = new ArrayList<>();
        try (var s = Files.list(p)) {
            s.forEach(all::add);
        }
        all.sort(null);
        for (Path x : all) {
            b.append('\n').append(base.relativize(x));
            if (Files.isSymbolicLink(x)) {
                b.append(" -> ").append(Files.readSymbolicLink(x));
            } else if (Files.isDirectory(x)) {
                show(x, b.append('/'));
            } else {
                b.append(' ')
                        .append(PosixFilePermissions.toString(Files.getPosixFilePermissions(x)))
                        .append(' ')
                        .append(new String(Files.readAllBytes(x), StandardCharsets.UTF_8));
            }
        }
    }

    static String scene(JsonNode q) throws Exception {
        if (Files.exists(base, LinkOption.NOFOLLOW_LINKS)) {
            dev.jharness.lsp.NonBlockingFolder.deleteTree(base);
        }
        Path home = Files.createDirectories(base.resolve("home"));
        Files.createDirectories(base.resolve("ws"));
        make(q.get("tree"));
        Path ws = base.resolve(q.get("ws").asText());
        StringBuilder b = new StringBuilder();
        EventBus bus = new EventBus("s");
        bus.subscribe(e -> b.append("event ").append(e.type()).append(' ').append(e.body()).append('\n'));
        for (JsonNode s : q.get("steps")) {
            // What it publishes comes first.
            String said = tried(() -> step(s, home, ws, q.get("trusted").asBoolean(), bus));
            b.append("# ").append(said).append('\n');
        }
        if (q.path("after").asBoolean()) {
            show(base, b);
        }
        return b.toString();
    }

    static String step(JsonNode s, Path home, Path ws, boolean trusted, EventBus bus) throws Exception {
        String arg = text(s.get("arg"));
        String full = arg == null ? null : arg.replace("BASE", base.toString());
        boolean delete = s.path("remove").asBoolean();
        List<String> deny = texts(s.path("deny"));
        DenyList list = AnyCase.deny(deny);
        return switch (s.get("do").asText()) {
            case "agents" -> {
                StringBuilder b = new StringBuilder(agents(home, ws, trusted, list, bus).list());
                AgentDefinition.describe(home, ws, trusted, "a").forEach(l -> b.append('\n').append(l));
                for (String n : List.of("a", "b", "none")) {
                    b.append('\n').append(tried(() -> SystemPrompt.agent(AgentDefinition.resolve(home, ws, trusted, n))));
                }
                AgentDefinition.find(home, ws, trusted, list)
                        .forEach(f -> b.append('\n').append(f.name() + " " + f.source() + " " + f.ignored() + " " + f.denied()));
                for (String n : List.of("a", "b", "none")) {
                    for (boolean user : new boolean[] {true, false}) {
                        b.append('\n').append(tried(() -> AgentDefinition.resolve(home, ws, trusted, n, list, user).source()));
                    }
                }
                yield b.toString();
            }
            case "agent" -> {
                var st = agents(home, ws, trusted, list, bus);
                var c = st.check(full, delete, s.path("narrow").asBoolean() ? "narrow" : "main");
                yield Json.write(c.detail()) + c.summary() + st.apply(c);
            }
            case "skills" -> {
                var l = new SkillLibrary(home, ws, trusted, list, bus, ORIGIN);
                StringBuilder b = new StringBuilder(l.list() + l.prompt() + SkillLibrary.projectSkills(home, ws));
                for (String n : List.of("a", "b")) {
                    b.append('\n').append(tried(() -> l.load("main", n, null)));
                    for (String f : texts(s.get("files"))) {
                        b.append('\n').append(tried(() -> l.load("main", n, f)));
                    }
                    b.append('\n').append(tried(() -> l.invoke(n, " x ")));
                }
                l.helpers("main").forEach(h -> b.append('\n').append(h.name()).append(h.code()));
                yield b.toString() + l.allErrors();
            }
            case "skill" -> {
                var st = new SkillStore(home, ws, trusted, list, bus, ORIGIN);
                var c = st.check(full);
                yield Json.write(c.detail()) + c.summary() + st.apply(c);
            }
            case "functions" -> {
                var l = new FunctionLibrary(home, ws, trusted, list);
                yield new FunctionStore(home, ws, trusted, list, l, (n, c, g) -> "function", bus, ORIGIN).list() + l.prompt() + l.describe() + l.allErrors();
            }
            case "function" -> {
                var st = new FunctionStore(home, ws, trusted, list, new FunctionLibrary(home, ws, trusted, list), (n, c, g) -> "function", bus, ORIGIN);
                var c = st.check(full, delete, PermissionGate.allowAll());
                yield Json.write(c.detail()) + c.summary() + st.apply(c);
            }
            case "commands" -> {
                var r = commands(home, ws, trusted, list, bus);
                StringBuilder b = new StringBuilder();
                new TreeMap<>(r.commands())
                        .values()
                        .forEach(c -> b.append(c.name() + "|" + c.source() + "|" + c.description() + "|" + c.args() + "|" + r.run(c.name(), "x $1").prompt() + "\n"));
                yield b + String.join("\n", r.describe()) + new TreeMap<>(r.errors()) + r.allErrors();
            }
            case "command" -> {
                CommandRunner[] r = {commands(home, ws, trusted, list, bus)};
                var st = new CommandStore(home, ws, trusted, list, () -> r[0], () -> r[0] = commands(home, ws, trusted, list, bus), bus, ORIGIN);
                var c = st.check(full, delete, PermissionGate.allowAll());
                yield Json.write(c.detail()) + c.summary() + st.apply(c);
            }
            case "plugins" -> {
                var l = PluginLibrary.load(home, ws, trusted, List.of("off"));
                StringBuilder b = new StringBuilder();
                l.plugins().forEach(p -> b.append(p.shown() + "|" + manifest(p.manifest()) + "|" + p.code() + "\n"));
                yield b + l.errors().toString() + PluginLibrary.projectPlugins(home, ws) + PluginLibrary.projectNames(home, ws);
            }
            case "instructions" -> {
                var l = InstructionFiles.read(new Workspace(ws), home, deny, texts(s.get("listed")));
                yield l.files() + "|" + l.missing() + "|" + l.refused();
            }
            case "folders" -> {
                var f = new FolderInstructions(new Workspace(ws), home, deny, true);
                f.register("main", () -> texts(s.get("listed")));
                StringBuilder b = new StringBuilder();
                f.restored("main", List.of(ChatMessage.user(text(s.get("restored")))));
                for (JsonNode marks : s.get("marks")) {
                    texts(marks).forEach(m -> f.touched("main", m));
                    var t = f.take("main");
                    b.append(t.text());
                    t.found().forEach(x -> b.append('\n').append(x.event()));
                    b.append('\n').append(f.used("main")).append(f.loaded("main"));
                }
                yield b.toString();
            }
            case "mentions" -> {
                var p = AnyCase.policy(new Workspace(ws), List.of(base.resolve("mount")), deny, home);
                var r = Mentions.attach(full, p, s.get("budget").asInt());
                StringBuilder b = new StringBuilder(r.text() + "|" + r.event());
                texts(s.get("words")).forEach(w -> b.append('\n').append(Mentions.complete(w.replace("BASE", base.toString()), p)));
                yield b.toString();
            }
            case "head" -> String.valueOf(GitHead.read(base.resolve(full)));
            case "mount" -> {
                var p = new FilePolicy(new Workspace(ws), List.of(), List.of(), home);
                StringBuilder notes = new StringBuilder();
                var m = new MountStore(home, ws, trusted, p, bus, ORIGIN, notes::append);
                StringBuilder b = new StringBuilder(m.defaultScope().wire() + m.notSavedWhy());
                for (String x : texts(s.get("paths"))) {
                    String path = x.replace("BASE", base.toString());
                    b.append('\n').append(tried(() -> {
                        Path real = m.check(path);
                        var a = m.add(real, MountStore.Scope.valueOf(s.get("scope").asText()), "user");
                        return a.scope().wire() + a.said() + mounts(m);
                    }));
                }
                for (String x : texts(s.get("gone"))) {
                    b.append('\n').append(tried(() -> m.remove(x.replace("BASE", base.toString()), "user") + mounts(m)));
                }
                yield b.toString() + notes;
            }
            case "sessions" -> {
                StringBuilder b = new StringBuilder();
                for (JsonNode x : s.get("states")) {
                    SessionState st = SessionState.parse(Json.write(x));
                    st.save(home, ws);
                }
                for (String ref : texts(s.get("refs"))) {
                    b.append(tried(() -> state(SessionState.find(home, ws, ref)))).append('\n');
                }
                yield b.toString();
            }
            default -> throw new IllegalStateException("what?");
        };
    }

    static String mounts(MountStore m) {
        return m.list().stream().map(x -> x.path() + "=" + x.scope().wire()).toList().toString();
    }

    static AgentStore agents(Path home, Path ws, boolean trusted, DenyList list, EventBus bus) {
        return new AgentStore(home, ws, trusted, list, m -> m.equals("m"), a -> a.equals("narrow") ? Set.of("readFile", "grep") : null, bus, ORIGIN);
    }

    static CommandRunner commands(Path home, Path ws, boolean trusted, DenyList list, EventBus bus) {
        return CommandRunner.load(home, ws, trusted, list, Settings.defaults(), new EventBus("quiet"), new TurnCounter("main"), null, new HashSet<>());
    }
}
