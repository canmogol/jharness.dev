package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.HttpSettings;
import dev.jharness.config.Timeouts;
import dev.jharness.events.Event;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.mcp.McpServers;
import dev.jharness.net.http.HttpOperations;
import dev.jharness.process.BuildOperations;
import dev.jharness.process.Executable;
import dev.jharness.process.ToolDefinitions;
import dev.jharness.security.Decision;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.Operation;
import dev.jharness.security.PermissionGate;
import java.lang.reflect.Method;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.concurrent.CopyOnWriteArrayList;
import org.graalvm.polyglot.HostAccess;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 193 (D-225): every method {@code api} exports, found by reflection so a new one can't be missed, called with arguments
 * that pass its own checks against a gate that denies everything. Each one asks the gate, gets an error, and runs nothing:
 * no service body, no file change, no {@code api.call} that succeeded. No method needs no permission: even the reads ask
 * the gate, which allows them in every mode but plan for the reads that change nothing (D-010).
 */
class DenyAllSweepTest {

    /** Methods that may answer without asking the gate, with the reason. None today. */
    static final Map<String, String> NO_PERMISSION_BY_DESIGN = Map.of();

    @TempDir
    Path tmp;

    final List<String> ran = new CopyOnWriteArrayList<>();
    final List<String> asked = new CopyOnWriteArrayList<>();

    /** Every call's arguments; a method can have several, one per path to its gate. */
    static Map<String, List<Object[]>> calls() {
        Map<String, List<Object[]>> m = new TreeMap<>();
        m.put("readContext", List.<Object[]>of(new Object[] {}));
        m.put("readFile", List.<Object[]>of(new Object[] {"src/App.java", null}));
        m.put("readBytes", List.<Object[]>of(new Object[] {"src/App.java", null}));
        m.put("writeFile", List.<Object[]>of(new Object[] {"new.txt", "x"}, new Object[] {"src/App.java", "overwritten"
        }));
        m.put("editFile", List.<Object[]>of(new Object[] {"src/App.java", "41", "42"}));
        m.put("help", List.<Object[]>of(new Object[] {"readFile"}));
        m.put("stat", List.<Object[]>of(new Object[] {"src/App.java"}));
        m.put("moveFile", List.<Object[]>of(new Object[] {"src/App.java", "src/B.java"}));
        m.put("deleteFile", List.<Object[]>of(new Object[] {"src/App.java"}));
        m.put("deleteFolder", List.<Object[]>of(new Object[] {"src"}));
        m.put("listFiles", List.<Object[]>of(new Object[] {"{}"}));
        m.put("grep", List.<Object[]>of(new Object[] {"{\"pattern\":\"TODO\"}"}));
        m.put(
                "git",
                List.<Object[]>of(
                        new Object[] {"{\"op\":\"status\"}"},
                        new Object[] {"{\"op\":\"add\",\"paths\":[\"src/App.java\"]}"},
                        new Object[] {"{\"op\":\"commit\",\"message\":\"m\"}"}));
        m.put("tool", List.<Object[]>of(new Object[] {"echo", "{\"op\":\"version\"}"}, new Object[] {
            "echo", "{\"op\":\"version\",\"background\":true}"
        }));
        m.put("processes", List.<Object[]>of(new Object[] {}));
        m.put("processOutput", List.<Object[]>of(new Object[] {"{\"id\":\"p1\"}"}));
        m.put("stopProcess", List.<Object[]>of(new Object[] {"p1"}));
        m.put("tools", List.<Object[]>of(new Object[] {}));
        m.put("http", List.<Object[]>of(new Object[] {"{\"url\":\"https://example.com/\"}"}, new Object[] {
            "{\"method\":\"POST\",\"url\":\"https://example.com/\",\"body\":\"x\"}"
        }));
        m.put("fetch", List.<Object[]>of(new Object[] {"{\"url\":\"https://example.com/\"}"}));
        m.put("spawnAgent", List.<Object[]>of(new Object[] {"{\"task\":\"do it\"}"}, new Object[] {
            "{\"task\":\"do it\",\"background\":true}"
        }));
        m.put("models", List.<Object[]>of(new Object[] {}));
        m.put("agents", List.<Object[]>of(new Object[] {}));
        m.put("stopAgent", List.<Object[]>of(new Object[] {"sub-1"}));
        m.put("messageAgent", List.<Object[]>of(new Object[] {"{\"agent\":\"sub-1\",\"message\":\"hi\"}"}));
        m.put("mcp", List.<Object[]>of(new Object[] {"{\"list\":true}"}, new Object[] {
            "{\"server\":\"fs\",\"tool\":\"read\",\"input\":{}}"
        }));
        m.put("code", List.<Object[]>of(new Object[] {"{\"op\":\"actions\",\"path\":\"src/App.java\",\"line\":1}"}));
        m.put("todos", List.<Object[]>of(new Object[] {null}, new Object[] {"[{\"text\":\"a\",\"status\":\"pending\"}]"
        }));
        m.put("mode", List.<Object[]>of(new Object[] {}));
        m.put("commands", List.<Object[]>of(new Object[] {}));
        m.put("saveCommand", List.<Object[]>of(new Object[] {"{}"}));
        m.put("deleteCommand", List.<Object[]>of(new Object[] {"{}"}));
        m.put("requestMount", List.<Object[]>of(new Object[] {"{}"}));
        m.put("customAgents", List.<Object[]>of(new Object[] {}));
        m.put("saveAgent", List.<Object[]>of(new Object[] {"{}"}));
        m.put("deleteAgent", List.<Object[]>of(new Object[] {"{}"}));
        m.put("functions", List.<Object[]>of(new Object[] {}));
        m.put("saveFunction", List.<Object[]>of(new Object[] {"{}"}));
        m.put("deleteFunction", List.<Object[]>of(new Object[] {"{}"}));
        m.put("skills", List.<Object[]>of(new Object[] {}));
        m.put("skill", List.<Object[]>of(new Object[] {"notes", null}, new Object[] {"notes", "{\"file\":\"a.md\"}"}));
        m.put("saveSkill", List.<Object[]>of(new Object[] {"{}"}));
        m.put("proposePlan", List.<Object[]>of(new Object[] {"the plan"}));
        m.put("emit", List.<Object[]>of(new Object[] {"{\"type\":\"note\",\"text\":\"x\"}"}));
        return m;
    }

    static List<Method> exported() {
        return Arrays.stream(HostApi.class.getDeclaredMethods())
                .filter(x -> x.isAnnotationPresent(HostAccess.Export.class))
                .sorted(java.util.Comparator.comparing(Method::getName))
                .toList();
    }

    private String record(String what) {
        ran.add(what);
        return "\"ran\"";
    }

    private Planning planning() {
        return new Planning() {
            @Override
            public String todos(String agent, String json) {
                return record("todos");
            }

            @Override
            public String proposePlan(String agent, String plan) {
                return record("proposePlan");
            }

            @Override
            public String mode(String agent) {
                return record("mode");
            }

            @Override
            public String commands() {
                return record("commands");
            }

            @Override
            public ObjectNode commandChange(String json, boolean delete, PermissionGate gate) {
                return Json.object().put("summary", "change a command");
            }

            @Override
            public String applyCommandChange(String json, boolean delete, PermissionGate gate, ObjectNode asked) {
                return record("applyCommandChange");
            }

            @Override
            public ObjectNode mountRequest(String json) {
                return Json.object().put("summary", "mount a folder");
            }

            @Override
            public String applyMount(String json, ObjectNode asked) {
                return record("applyMount");
            }

            @Override
            public String customAgents() {
                return record("customAgents");
            }

            @Override
            public ObjectNode agentChange(String json, boolean delete, String caller) {
                return Json.object().put("summary", "change an agent");
            }

            @Override
            public String applyAgentChange(String json, boolean delete, String caller, ObjectNode asked) {
                return record("applyAgentChange");
            }

            @Override
            public String functions() {
                return record("functions");
            }

            @Override
            public ObjectNode functionChange(String json, boolean delete, PermissionGate gate) {
                return Json.object().put("summary", "change a function").put("user", true);
            }

            @Override
            public String applyFunctionChange(String json, boolean delete, PermissionGate gate, ObjectNode asked) {
                return record("applyFunctionChange");
            }

            @Override
            public String skills() {
                return record("skills");
            }

            @Override
            public String skill(String agent, String name, String file) {
                return record("skill");
            }

            @Override
            public ObjectNode skillChange(String json) {
                return Json.object().put("summary", "change a skill");
            }

            @Override
            public String applySkillChange(String json, ObjectNode asked) {
                return record("applySkillChange");
            }
        };
    }

    private Subagents subagents() {
        return new Subagents() {
            @Override
            public String spawn(ObjectNode request) {
                return record("spawn");
            }

            @Override
            public String models() {
                return record("models");
            }

            @Override
            public String agents() {
                return record("agents");
            }

            @Override
            public String stopAgent(String name) {
                return record("stopAgent");
            }

            @Override
            public String message(ObjectNode request) {
                return record("message");
            }
        };
    }

    /** MCP servers with one server, {@code fs}, that has a tool {@code read} and no client: a call that ran would fail loudly. */
    private McpServers mcp(Fixture fx) throws Exception {
        var ctor = McpServers.class.getDeclaredConstructor(
                dev.jharness.events.EventBus.class, java.util.function.Supplier.class);
        ctor.setAccessible(true);
        McpServers m = ctor.newInstance(fx.bus, (java.util.function.Supplier<Origin>) () -> Origin.main(1));
        var tools = Json.array();
        tools.addObject().put("name", "read");
        var f = McpServers.class.getDeclaredField("servers");
        f.setAccessible(true);
        f.set(m, Map.of("fs", new McpServers.Server("fs", "stdio", null, tools, null, Duration.ofSeconds(5), null)));
        return m;
    }

    private BuildOperations builds(Fixture fx) throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path dir = Files.createDirectories(ToolDefinitions.userFolder(home));
        Files.writeString(dir.resolve("echo.json"), """
                {"description": "A tool for the sweep", "executable": "java", "proxy": "env", "operations": {"version": {"args": ["-version"]}}, "fields": {}}
                """);
        ToolDefinitions defs = ToolDefinitions.load(home, fx.root, false);
        Map<String, Executable> onPath = BuildOperations.findOnPath(defs, fx.root);
        assertTrue(
                onPath.containsKey("echo"),
                "the echo tool loaded and java is on PATH: " + defs.tools().keySet() + " " + defs.errors());
        return new BuildOperations(fx.runner, fx.ws, Timeouts.defaults(), true, defs, onPath, home, null, false);
    }

    private static String snapshot(Path root) throws Exception {
        StringBuilder b = new StringBuilder();
        try (var files = Files.walk(root)) {
            for (Path p : files.filter(Files::isRegularFile)
                    .filter(p -> !root.relativize(p).startsWith(".git"))
                    .sorted()
                    .toList()) {
                b.append(root.relativize(p))
                        .append('=')
                        .append(Files.readString(p))
                        .append('\n');
            }
        }
        return b.toString();
    }

    @Test
    void everyExportedMethodIsRefusedByADenyAllGateAndRunsNothing() throws Exception {
        Fixture fx = new Fixture(tmp);
        PermissionGate denyAll = new PermissionGate() {
            @Override
            public Decision decide(Operation op) {
                asked.add(op.api());
                return Decision.deny("deny-all test gate");
            }

            @Override
            public Decision precheck(Operation op) {
                return null;
            }
        };
        HttpOperations http =
                new HttpOperations(fx.bus, () -> Origin.main(1), HttpSettings.defaults(), Timeouts.defaults());
        // Spec 180: language servers that never start, since every call is refused before a server is asked.
        var lsp = new dev.jharness.lsp.LanguageServers(
                dev.jharness.config.LanguageServerSettings.defaults(),
                fx.runner,
                fx.ws.root(),
                Files.createDirectories(tmp.resolve("lsp-home")),
                true,
                fx.bus,
                () -> Origin.main(1),
                FilePolicy.workspaceOnly(fx.ws)::readsPlain);
        ApiServices services = new ApiServices(
                FilePolicy.workspaceOnly(fx.ws),
                denyAll,
                fx.bus,
                () -> Origin.main(1),
                fx.search,
                fx.git,
                null,
                builds(fx),
                http,
                subagents(),
                null,
                planning(),
                mcp(fx),
                lsp.code());
        HostApi api = new HostApi(services, new RunClock());

        Map<String, List<Object[]>> calls = calls();
        Set<String> names = new TreeSet<>();
        exported().forEach(x -> names.add(x.getName()));
        assertEquals(names, new TreeSet<>(calls.keySet()), "every exported method has its calls here, and only those");

        String before = snapshot(fx.root);
        List<String> failures = new ArrayList<>();
        for (Method m : exported()) {
            for (Object[] args : calls.get(m.getName())) {
                asked.clear();
                int from = fx.events.size();
                String out = (String) m.invoke(api, args);
                JsonNode r = Json.parse(out);
                String where = m.getName() + Arrays.toString(args) + " -> " + out;
                boolean exempt = NO_PERMISSION_BY_DESIGN.containsKey(m.getName());
                if (!exempt && !asked.contains(m.getName())) {
                    failures.add(where + ": the gate wasn't asked");
                    continue;
                }
                if (!exempt && !r.path("error").asText().startsWith("permission denied: deny-all test gate")) {
                    failures.add(where + ": not refused by the gate");
                }
                List<Event> after = fx.events.subList(from, fx.events.size());
                if (after.stream()
                        .anyMatch(e -> e.type().equals("file.changed")
                                || e.type().equals("api.call")
                                        && e.body().path("status").asText().equals("ok"))) {
                    failures.add(where + ": something ran");
                }
                if (!exempt
                        && after.stream()
                                .noneMatch(e -> e.type().equals("permission.decided")
                                        && e.body().path("api").asText().equals(m.getName())
                                        && !e.body().path("allowed").asBoolean(true))) {
                    failures.add(where + ": no permission.decided denial");
                }
            }
        }
        assertEquals(List.of(), failures);
        assertEquals(List.of(), ran, "a service body ran");
        assertEquals(before, snapshot(fx.root), "the workspace changed");
        lsp.close();
    }
}
