package dev.jharness.process;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.Timeouts;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.DenyList;
import dev.jharness.security.Workspace;
import java.io.BufferedWriter;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.TreeMap;
import java.util.concurrent.Callable;

/** JHarness's own answers to the questions about tools in a file made by tools.ts, one line of JSON each, in order. */
public final class ToolsAnswers {
    static final ObjectMapper JSON = new ObjectMapper().configure(com.fasterxml.jackson.core.JsonGenerator.Feature.ESCAPE_NON_ASCII, true);
    static Path ws;
    static Path home;
    static ProcessRunner runner;
    static final ChildSandbox.ProxyRoute ROUTE = new ChildSandbox.ProxyRoute(4321, Path.of("/none/p.sock"), "u", "p<&\">");
    static final Map<String, BuildOperations> OPS = new HashMap<>();

    static List<String> strings(JsonNode n) {
        List<String> out = new ArrayList<>();
        n.forEach(x -> out.add(x.asText()));
        return out;
    }

    static List<String> shown(List<Path> all) {
        return all == null ? null : all.stream().map(Path::toString).toList();
    }

    static Object tried(Callable<Object> c) {
        try {
            return c.call();
        } catch (OperationException | Workspace.PathException | ToolDefinition.DefinitionException e) {
            return "refused: " + e.getMessage();
        } catch (Exception e) {
            return "error: " + e.getMessage();
        }
    }

    static List<Object> pairs(Map<String, ?> m) {
        List<Object> out = new ArrayList<>();
        m.forEach((k, v) -> out.add(List.of(k, v)));
        return out;
    }

    static ToolDefinition parsed(JsonNode q) throws ToolDefinition.DefinitionException {
        return ToolDefinition.parse(
                q.get("name").asText(), q.get("text").asText(), q.get("source").asText().equals("user") ? ToolDefinition.Source.USER : ToolDefinition.Source.PROJECT, "f.json", "h");
    }

    static Object definition(JsonNode q) {
        return tried(() -> {
            ToolDefinition d = parsed(q);
            List<Object> fields = new ArrayList<>();
            for (ToolDefinition.Field f : d.fields().values()) {
                fields.add(Arrays.asList(f.name(), f.type().name().toLowerCase(java.util.Locale.ROOT), f.args(), f.check()));
            }
            return Arrays.asList(
                    Json.write(d.describe()), d.name(), d.executable(), d.wrapper() == null ? null : Arrays.asList(d.wrapper().file(), d.wrapper().checksum()),
                    d.proxy() == null ? null : d.proxy().name().toLowerCase(java.util.Locale.ROOT).replace('_', '-'), d.javaHome(), pairs(d.env()), d.writable(), d.reads(), d.loopback(), d.args(),
                    d.offlineArgs(), pairs(d.offlineEnv()), pairs(d.operations()), d.conflicts(), d.checks(), d.disabled(), fields);
        });
    }

    static BuildOperations ops(ToolDefinition d, boolean offline) {
        return new BuildOperations(
                runner, new Workspace(ws), Timeouts.defaults(), true, ToolDefinitions.of(Map.of(d.name(), d)), Map.of(d.name(), new Executable(d.executable(), Path.of("/opt/bin/" + d.executable()))), home,
                "/usr", offline);
    }

    static Object request(JsonNode q) throws Exception {
        ToolDefinition d = parsed(q);
        BuildOperations o = OPS.computeIfAbsent(q.get("offline") + q.get("source").asText() + q.get("name").asText() + q.get("text").asText(), x -> ops(d, q.get("offline").asBoolean()));
        ObjectNode req = (ObjectNode) q.get("req");
        Path settings = q.get("settings").isNull() ? null : Path.of(q.get("settings").asText());
        List<String> fromModel = new ArrayList<>();
        String t = d.name();
        return Arrays.asList(
                tried(() -> {
                    o.check(t, req);
                    return "ok";
                }),
                tried(() -> o.args(d, req, settings, fromModel)), fromModel, tried(() -> o.summary(t, req)), tried(() -> Json.write(o.detail(t, req))), tried(() -> o.port(t, req)), tried(() -> o.serving(t, req)),
                tried(() -> o.dir(d, req).toString()), tried(() -> pairs(new TreeMap<>(o.env(d, o.executable(d), ROUTE, Path.of("/t"))))), shown(o.caches(d)), List.of(shown(o.reads(d).home()), o.reads(d).workspace()), o.list());
    }

    static BuildOperations maven;

    static Object hint(JsonNode q) {
        if (maven == null) {
            maven = ops(ToolDefinitions.defaults().get("maven"), false);
        }
        String s = q.get("output").asText();
        ProcessResult r = new ProcessResult(q.get("exitCode").asInt(), s, false, s, false, q.get("timedOut").asBoolean(), 5, strings(q.get("unlisted")));
        ChildSandbox.Mechanism m = q.get("mac").asBoolean() ? ChildSandbox.Mechanism.SEATBELT : ChildSandbox.Mechanism.BUBBLEWRAP;
        return Arrays.asList(maven.hint("maven", r, m), BuildOperations.keychainHint("t", r, m), maven.toJson("maven", r));
    }

    static Object property(String text) {
        List<Object> out = new ArrayList<>();
        Properties p = new Properties();
        try {
            p.load(new StringReader(text));
        } catch (Exception e) {
            return List.of("malformed", "malformed", "malformed");
        }
        for (String k : List.of("key", "a", "")) {
            out.add(p.getProperty(k));
        }
        return out;
    }

    static Object update(JsonNode q) throws Exception {
        Path at = Files.createTempDirectory("jh-tools-");
        String name = q.get("name").asText();
        Path file = Files.createDirectories(at.resolve(".jharness/tools")).resolve(name + ".json");
        if (!q.get("text").isNull()) {
            Files.writeString(file, q.get("text").asText());
        }
        try {
            Object lines = tried(() -> ToolDefinitions.updates(at).lines());
            Object again = tried(() -> ToolDefinitions.updates(at).lines());
            Object u = tried(() -> {
                ToolDefinitions.Update x = ToolDefinitions.update(at, name);
                return Arrays.asList(x.added(), x.replaced(), x.error());
            });
            return Arrays.asList(lines, again, u, tried(() -> Files.readString(file)));
        } finally {
            try (var w = Files.walk(at)) {
                w.sorted(java.util.Comparator.reverseOrder()).forEach(p -> p.toFile().delete());
            }
        }
    }

    static Object place(JsonNode q) throws Exception {
        ToolDefinition d = ToolDefinition.parse(
                "r", "{\"executable\":\"x\",\"proxy\":\"none\",\"reads\":[" + JSON.writeValueAsString(q.get("reads").asText()) + "],\"operations\":{\"x\":{\"args\":[\"x\"]}}}", ToolDefinition.Source.USER, "f", "h");
        List<ToolDefinitions.Writes> writes = new ArrayList<>();
        q.get("writes").forEach(w -> writes.add(new ToolDefinitions.Writes(w.get("who").asText(), w.get("folder").asText())));
        return Arrays.asList(
                tried(() -> shown(ToolDefinitions.forms(Path.of(q.get("p").asText())))), tried(() -> ToolDefinitions.readsConflict(d, Path.of(q.get("home").asText()), writes)));
    }

    static Object helper(JsonNode q) {
        ReviewBudget b = ReviewBudget.of(q.get("short").asLong(), q.get("long").asLong());
        return Arrays.asList(
                b.chars(), b.reached(), b.fixedMs(), ModelHelper.lastLines(q.get("stderr").asText()), ModelHelper.signal(q.get("code").asInt()), ModelHelper.calibrationRequest(q.get("chars").asInt()));
    }

    public static void main(String[] args) throws Exception {
        JsonNode in = JSON.readTree(Path.of(args[0]).toFile());
        ws = Path.of(in.get("ws").asText());
        home = Path.of(in.get("home").asText());
        runner = new ProcessRunner(
                new EventBus("s"), () -> Origin.main(1), 30_000, ChildSandbox.detect(new ChildSandbox.Policy(ws, Path.of(in.get("tmp").asText()), List.of(), new DenyList(List.of()))));
        try (BufferedWriter out = Files.newBufferedWriter(Path.of(args[1]), StandardCharsets.UTF_8)) {
            for (JsonNode q : in.get("questions")) {
                Object a = tried(() -> switch (q.get("kind").asText()) {
                    case "definition" -> definition(q);
                    case "request" -> request(q);
                    case "hint" -> hint(q);
                    case "requirements" -> ProjectChecks.requirementsError(q.get("text").asText());
                    case "yarn" -> {
                        Path yarns = ws.resolveSibling("yarns");
                        ProjectChecks.yarnPlugins(new Workspace(yarns), yarns.resolve(q.get("at").asText()));
                        yield "ok";
                    }
                    case "property" -> property(q.get("text").asText());
                    case "update" -> update(q);
                    case "place" -> place(q);
                    case "helper" -> helper(q);
                    default -> List.of(BuildOperations.javaToolOptions(ROUTE, Path.of("/t")), BuildOperations.mavenSettings(ROUTE));
                });
                out.write(JSON.writeValueAsString(a) + "\n");
            }
        }
        System.exit(0);
    }
}
